"""物品详情的条件请求应随实际关联译文刷新。"""

from __future__ import annotations

import asyncio
from datetime import datetime

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.api.guides import tarkov as tarkov_api
from app.core.database import get_db
from app.services.tarkov import bosses, catalog, item_sources, items, maps, upstream
from app.services.tarkov.ammo import SOURCE_JSON_API
from app.services.tarkov.game_mode import game_mode_scope


def _write(db, resource, payload, *, lang=None):
    upstream.persist_raw(db, resource, payload, lang=lang, source=SOURCE_JSON_API, note="fixture")


def _seed(db, mode):
    key = {"id": "key1", "name": "Key", "types": ["key"]}
    task = {"id": "task1", "finishRewards": {"items": [{"item": "key1", "count": 1}]}}
    port = {
        "id": "port",
        "normalizedName": "port",
        "locks": [{"id": "door1", "key": "key1", "position": {"x": 1, "y": 2, "z": 3}}],
        "bosses": [{"mob": "bossTest"}],
    }
    mob = {"id": "bossTest", "normalizedName": "test", "items": ["key1"]}
    with game_mode_scope(mode):
        _write(db, "items", {"data": {"items": {"key1": key}}})
        _write(db, "tasks", {"tasks": {"task1": task}})
        _write(db, "maps", {"maps": {"port": port}, "mobs": {"bossTest": mob}})
        _write(db, "tasks", {"data": {"task1 Name": f"{mode}任务"}}, lang="zh")
        _write(db, "maps", {"data": {"port Name": f"{mode}码头", "bossTest": f"{mode}首领"}}, lang="zh")
        _write(db, "traders", {"data": {"trader1 Name": "商人"}}, lang="zh")


def _clear_caches():
    catalog._items_index_cache.clear()
    item_sources._task_source_cache.clear()
    bosses._parsed_cache.clear()
    maps.clear_maps_caches()


@pytest.fixture
def db(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'item-detail.db'}")
    for model in upstream.RAW_MODELS.values():
        model.__table__.create(engine)
    # 合成的钥匙 dump 没有枪械和弹药，跳过无关派生表的冷启动回源。
    monkeypatch.setattr(items, "ensure_items", lambda _db: None)
    _clear_caches()
    try:
        with Session(engine) as session:
            # 两个模式的表头时间相同，正文和 ETag 仍须隔离。
            monkeypatch.setattr(upstream, "now_naive", lambda: datetime(2026, 1, 1))
            for mode in ("pvp", "pve"):
                _seed(session, mode)
            monkeypatch.setattr(upstream, "now_naive", lambda: datetime(2026, 1, 2))
            yield session
    finally:
        _clear_caches()
        engine.dispose()


@pytest.fixture
def app(db, monkeypatch):
    engine = db.get_bind()

    def request_db():
        with Session(engine) as session:
            yield session

    monkeypatch.setattr("app.core.platform_deps.is_feature_enabled", lambda _db, _feature: True)
    target = FastAPI()
    target.include_router(tarkov_api.router)
    target.dependency_overrides[get_db] = request_db
    return target


async def _get(client, mode, etag=None):
    headers = {"If-None-Match": etag} if etag else {}
    return await client.get("/tarkov/items/key1", params={"game_mode": mode}, headers=headers)


def _names(response):
    assert response.status_code == 200
    body = response.json()
    (reward,) = body["sources"]["quest_rewards"]
    (drop,) = body["sources"]["drops"]
    (port,) = body["locks"]
    assert reward["id"] == "task1"
    assert port["locks"][0]["id"] == "door1"
    assert port["name"] in drop["maps_label"]
    return reward["name"], port["name"], drop["name"]


@pytest.mark.parametrize(
    ("resource", "locale", "expected"),
    [
        ("tasks", {"task1 Name": "新任务"}, ("新任务", "pvp码头", "pvp首领")),
        ("maps", {"port Name": "新码头", "bossTest": "新首领"}, ("pvp任务", "新码头", "新首领")),
    ],
)
def test_item_detail_etag_refreshes_after_locale_only_update(app, db, resource, locale, expected):
    async def run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            first = await _get(client, "pvp")
            assert _names(first) == ("pvp任务", "pvp码头", "pvp首领")
            old = first.headers["etag"]
            assert (await _get(client, "pvp", old)).status_code == 304

            with game_mode_scope("pvp"):
                _write(db, resource, {"data": locale}, lang="zh")
            fresh = await _get(client, "pvp", old)
            assert _names(fresh) == expected
            assert fresh.headers["etag"] != old
            assert (await _get(client, "pvp", fresh.headers["etag"])).status_code == 304

    asyncio.run(asyncio.wait_for(run(), timeout=10))


def test_item_detail_etag_ignores_unrelated_locale_and_other_mode(app, db):
    async def run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            pvp = await _get(client, "pvp")
            assert _names(pvp) == ("pvp任务", "pvp码头", "pvp首领")
            etag = pvp.headers["etag"]
            pve = await _get(client, "pve", etag)
            assert _names(pve) == ("pve任务", "pve码头", "pve首领")
            assert pve.headers["etag"] != etag

            with game_mode_scope("pvp"):
                _write(db, "traders", {"data": {"trader1 Name": "新商人"}}, lang="zh")
            assert (await _get(client, "pvp", etag)).status_code == 304
            with game_mode_scope("pve"):
                _write(db, "tasks", {"data": {"task1 Name": "新任务"}}, lang="zh")
            assert (await _get(client, "pvp", etag)).status_code == 304
            assert _names(await _get(client, "pve", pve.headers["etag"])) == ("新任务", "pve码头", "pve首领")

    asyncio.run(asyncio.wait_for(run(), timeout=10))
