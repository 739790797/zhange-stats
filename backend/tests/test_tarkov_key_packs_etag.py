"""钥匙分类的条件响应与实际来源一起更新。"""

from __future__ import annotations

import asyncio
from datetime import datetime

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.api.guides import tarkov
from app.core.database import get_db
from app.services.tarkov import catalog, guides, item_sources, items, key_packs, tasks, upstream
from app.services.tarkov.ammo import SOURCE_JSON_API
from app.services.tarkov.game_mode import game_mode_scope


def _write(db, resource, data):
    name, _, lang = resource.partition("_")
    upstream.persist_raw(db, name, {"data": data}, lang=lang, source=SOURCE_JSON_API, note="fixture")


def _craft(level):
    return {"id": f"c{level}", "station": "s", "level": level, "productItem": {"item": "key1"}}


def _barter(level):
    return {"id": "b", "trader": "dealer", "minTraderLevel": level, "offeredItem": {"item": "key1"}}


def _seed(db, mode):
    with game_mode_scope(mode):
        _write(db, "items", {"items": {"key1": {"id": "key1", "name": mode, "types": ["key"]}}})
        _write(db, "maps", {"maps": {"m": {"normalizedName": "customs", "locks": [{"key": "key1"}]}}})
        _write(db, "tasks", {"tasks": {"q": {"id": "q", "name": "Quest"}}})
        _write(db, "hideout", {"s": {"normalizedName": "bench", "name": "station"}})
        _write(db, "crafts", [_craft(1)])
        _write(db, "barters", [_barter(1)])


def _clear_caches():
    for cache in (
        catalog._parsed_cache,
        catalog._items_index_cache,
        item_sources._task_source_cache,
        key_packs._locks_cache,
        guides._parsed_cache,
        tasks._parsed_cache,
    ):
        cache.clear()


@pytest.fixture
def catalog_app(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'keys.db'}")
    for model in upstream.RAW_MODELS.values():
        model.__table__.create(engine)

    def request_db():
        with Session(engine) as session:
            yield session

    # 只准备钥匙相关数据，绕开枪弹派生表的冷启动。
    monkeypatch.setattr(items, "ensure_items", lambda _db: None)
    monkeypatch.setattr("app.core.platform_deps.is_feature_enabled", lambda _db, _feature: True)
    app = FastAPI()
    app.include_router(tarkov.router)
    app.dependency_overrides[get_db] = request_db
    _clear_caches()
    try:
        with Session(engine) as db:
            monkeypatch.setattr(upstream, "now_naive", lambda: datetime(2026, 1, 1))
            for mode in ("pvp", "pve"):
                _seed(db, mode)
            monkeypatch.setattr(upstream, "now_naive", lambda: datetime(2026, 1, 2))
            yield app, db
    finally:
        _clear_caches()
        engine.dispose()


async def _get(client, mode, etag=None):
    headers = {"If-None-Match": etag} if etag else {}
    return await client.get("/tarkov/key-packs", params={"game_mode": mode}, headers=headers)


def _details(response):
    assert response.status_code == 200, response.text
    (pack,) = response.json()["maps"]
    (key,) = pack["keys"]
    assert key["id"] == "key1"
    sources = key["sources"]
    return {
        "key": key["name"],
        "access": key["access"],
        "crafts": [(c["station_name"], c["level"]) for c in sources["crafts"]],
        "barters": [b["min_trader_level"] for b in sources["barters"]],
        "tasks": [q["id"] for q in sources["tasks"]],
    }


@pytest.mark.parametrize(
    ("resource", "data", "updated"),
    [
        ("crafts", [_craft(2)], {"crafts": [("bench", 2)]}),
        ("barters", [_barter(2)], {"barters": [2]}),
        ("hideout", {"s": {"normalizedName": "lab"}}, {"crafts": [("lab", 1)]}),
        ("hideout_zh", {"station": "工作台"}, {"crafts": [("工作台", 1)]}),
        ("items", {"items": {"key1": {"id": "key1", "name": "New"}}}, {"key": "New"}),
        ("maps", {"maps": {"m": {"normalizedName": "customs", "accessKeys": ["key1"]}}}, {"access": True}),
        ("tasks", {"tasks": {"q": {"id": "q", "finishRewards": {"items": [{"item": "key1"}]}}}}, {"tasks": ["q"]}),
    ],
)
def test_key_pack_sources_follow_single_update(catalog_app, resource, data, updated):
    app, db = catalog_app

    async def run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            first = await _get(client, "pvp")
            original = _details(first)
            assert original == {"key": "pvp", "access": False, "crafts": [("bench", 1)], "barters": [1], "tasks": []}
            old = first.headers["etag"]
            assert (await _get(client, "pvp", old)).status_code == 304
            other = await _get(client, "pve", old)
            assert _details(other) == {**original, "key": "pve"}
            assert other.headers["etag"] != old

            with game_mode_scope("pvp"):
                _write(db, resource, data)
            fresh = await _get(client, "pvp", old)
            assert _details(fresh) == {**original, **updated}
            assert fresh.headers["etag"] != old
            assert (await _get(client, "pve", other.headers["etag"])).status_code == 304
            with game_mode_scope("pvp"):
                _write(db, "traders_zh", {"t Name": "无关译文"})
            hit = await _get(client, "pvp", fresh.headers["etag"])
            assert hit.status_code == 304
            assert hit.content == b""

    asyncio.run(asyncio.wait_for(run(), timeout=10))
