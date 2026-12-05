from __future__ import annotations

import asyncio
import json
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import app.models  # noqa: F401
from app.api.guides.tarkov import tarkov_map_svg
from app.api.skland.arknights import router as arknights_router
from app.core.database import Base
from app.models.arknights import ArknightsOperator
from app.services import upstream_repos
from app.services.skland import arknights_catalog
from app.services.skland.arknights_icon_ids import ITEM_TABLE_REL
from app.services.skland.awards import decorate_arknights_awards


def _local_repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, repo_id: str) -> Path:
    monkeypatch.setattr(upstream_repos, "resolve_install_dir", lambda: tmp_path)
    root = tmp_path / "data" / "repos" / repo_id
    (root / ".git").mkdir(parents=True)
    return root


@pytest.fixture
def local_arknights_catalog(tmp_path, monkeypatch):
    root = _local_repo(tmp_path, monkeypatch, "arknights-game-data")
    table_path = root / "zh_CN/gamedata/excel/character_table.json"
    table_path.parent.mkdir(parents=True)
    table_path.write_text(
        json.dumps(
            {
                "char_fixture": {
                    "name": "Fixture",
                    "profession": "CASTER",
                    "rarity": 5,
                    "displayNumber": "001",
                }
            }
        ),
        encoding="utf-8",
    )
    (table_path.parent / "data_version.txt").write_text(
        "Stream://fixture\nChange:100 on 2026/12/01\nVersionControl:fixture-version\n", encoding="utf-8"
    )

    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    try:
        with sessionmaker(bind=engine, autoflush=False)() as db:
            yield root, db
    finally:
        engine.dispose()


def test_arknights_catalog_reads_local_files(local_arknights_catalog) -> None:
    _root, db = local_arknights_catalog
    result = arknights_catalog.sync_from_upstream(db)
    operators = arknights_catalog.list_operators(db)

    assert result["source_version"] == "fixture-version"
    assert result["operator_count"] == 1
    assert operators[0].name == "Fixture"
    assert operators[0].avatar_url is None


def test_arknights_catalog_preserves_sync_time_when_resources_are_unchanged(local_arknights_catalog) -> None:
    root, db = local_arknights_catalog
    first = arknights_catalog.refresh_catalog(db)
    assert first["updated"] is True

    unchanged = arknights_catalog.refresh_catalog(db)
    assert unchanged == {**first, "updated": False}
    assert arknights_catalog.get_catalog_meta(db).synced_at.isoformat() == first["synced_at"]

    version_path = root / arknights_catalog.VERSION_REL
    version_path.write_text(
        version_path.read_text(encoding="utf-8").replace("Change:100", "Change:101"), encoding="utf-8"
    )
    changed = arknights_catalog.refresh_catalog(db)
    assert changed["updated"] is True
    assert changed["source_version"] == first["source_version"]


@pytest.mark.parametrize("existing", ["legacy_metadata", "empty_operators"])
def test_arknights_catalog_repairs_old_or_missing_projection(local_arknights_catalog, existing) -> None:
    _root, db = local_arknights_catalog
    arknights_catalog.refresh_catalog(db)
    if existing == "legacy_metadata":
        meta = arknights_catalog.get_catalog_meta(db)
        meta.note = "yuanyan3060/ArknightsGameResource character_table"
        old_operator = db.get(ArknightsOperator, "char_fixture")
        old_operator.name = "Old projection"
        old_operator.avatar_url = "/api/skland/arknights/assets/avatar/char_fixture.png"
    else:
        db.query(ArknightsOperator).delete()
    db.commit()

    assert arknights_catalog.refresh_catalog(db)["updated"] is True
    assert [(op.name, op.avatar_url) for op in arknights_catalog.list_operators(db)] == [("Fixture", None)]


def test_arknights_catalog_keeps_previous_projection_when_local_json_is_invalid(local_arknights_catalog) -> None:
    root, db = local_arknights_catalog
    first = arknights_catalog.refresh_catalog(db)
    (root / arknights_catalog.CHARACTER_TABLE_REL).write_text("{", encoding="utf-8")

    with pytest.raises(arknights_catalog.ArknightsCatalogError, match="character_table.json 解析失败"):
        arknights_catalog.refresh_catalog(db)

    assert [op.name for op in arknights_catalog.ensure_catalog(db)] == ["Fixture"]
    assert arknights_catalog.get_catalog_meta(db).synced_at.isoformat() == first["synced_at"]


def test_arknights_catalog_does_not_read_image_checkout(tmp_path: Path, monkeypatch, local_arknights_catalog) -> None:
    root, db = local_arknights_catalog
    legacy = _local_repo(tmp_path, monkeypatch, "arknights-game-resource")
    legacy_table = legacy / arknights_catalog.CHARACTER_TABLE_REL
    legacy_table.parent.mkdir(parents=True)
    legacy_table.write_text('{"char_asset_repo":{"profession":"CASTER","name":"Wrong"}}', encoding="utf-8")
    arknights_catalog.refresh_catalog(db)
    assert [op.name for op in arknights_catalog.list_operators(db)] == ["Fixture"]

    # Image files can still be served while the game data checkout is missing.
    root.rename(root.with_suffix(".unavailable"))
    with pytest.raises(arknights_catalog.ArknightsCatalogError) as exc:
        arknights_catalog.refresh_catalog(db)
    cause = exc.value.__cause__
    assert isinstance(cause, upstream_repos.RepoNotSyncedError)
    assert cause.repo_id == "arknights-game-data"
    assert legacy_table.is_file()


def _arknights_image_responses(paths: list[tuple[str, str]]) -> list[httpx.Response]:
    app = FastAPI()
    app.include_router(arknights_router, prefix="/api/skland")

    async def request_all() -> list[httpx.Response]:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            return [await client.request(method, f"/api/skland/arknights/assets/{path}") for method, path in paths]

    return asyncio.run(request_all())


@pytest.mark.parametrize("kind", ["avatar", "enemy", "item", "portrait", "skill", "skin"])
def test_png_get_and_head_use_only_image_repo(tmp_path: Path, monkeypatch, kind: str) -> None:
    data = _local_repo(tmp_path, monkeypatch, upstream_repos.REPO_ARKNIGHTS)
    images = _local_repo(tmp_path, monkeypatch, upstream_repos.REPO_ARKNIGHTS_ASSETS)
    png = b"\x89PNG\r\n\x1a\nfixture"
    for checkout, content in [(data, b"wrong checkout"), (images, png)]:
        (checkout / kind).mkdir()
        (checkout / kind / "fixture#1.png").write_bytes(content)

    path = f"{kind}/fixture%231.png"
    response, head = _arknights_image_responses([("GET", path), ("HEAD", path)])

    assert response.status_code == head.status_code == 200
    assert response.headers["content-type"] == head.headers["content-type"] == "image/png"
    assert response.headers["content-length"] == head.headers["content-length"] == str(len(png))
    assert response.content == png
    assert head.content == b""


def test_png_route_distinguishes_unsynced_repo_from_missing_or_rejected_files(tmp_path: Path, monkeypatch) -> None:
    _local_repo(tmp_path, monkeypatch, upstream_repos.REPO_ARKNIGHTS)
    (unsynced, head) = _arknights_image_responses([("GET", "item/example.png"), ("HEAD", "item/example.png")])
    assert unsynced.status_code == head.status_code == 503
    assert unsynced.json()["detail"]["repo_id"] == upstream_repos.REPO_ARKNIGHTS_ASSETS
    assert head.headers["x-upstream-repo-state"] == "not-synced"

    images = _local_repo(tmp_path, monkeypatch, upstream_repos.REPO_ARKNIGHTS_ASSETS)
    (images / "item").mkdir()
    (images / "item" / "private.json").write_text("{}", encoding="utf-8")
    (images / "gamedata").mkdir()
    (images / "gamedata" / "table.png").write_bytes(b"outside allowlist")
    paths = ["item/missing.png", "item/private.json", "gamedata/table.png", "item/..%2fprivate.png", "item/a%5cb.png"]
    assert [r.status_code for r in _arknights_image_responses([("GET", path) for path in paths])] == [404] * len(paths)


def test_item_icon_uses_exact_game_table_mapping_and_requires_local_png(tmp_path: Path, monkeypatch) -> None:
    data = _local_repo(tmp_path, monkeypatch, upstream_repos.REPO_ARKNIGHTS)
    images = _local_repo(tmp_path, monkeypatch, upstream_repos.REPO_ARKNIGHTS_ASSETS)
    for checkout, icon_id in [(data, "actual"), (images, "wrong")]:
        table = checkout / ITEM_TABLE_REL
        table.parent.mkdir(parents=True)
        table.write_text(json.dumps({"items": {"42": {"iconId": icon_id}}}), encoding="utf-8")
    (images / "item").mkdir()
    (images / "item" / "wrong.png").write_bytes(b"wrong")
    awards = [{"name": "合成玉", "resource_id": "42", "icon_url": "/api/skland/arknights/assets/item/wrong.png"}]

    assert decorate_arknights_awards(awards) == [{"name": "合成玉", "resource_id": "42"}]

    (images / "item" / "actual.png").write_bytes(b"good")
    assert decorate_arknights_awards(awards) == [
        {**awards[0], "icon_url": "/api/skland/arknights/assets/item/actual.png"}
    ]
    assert awards[0]["icon_url"].endswith("wrong.png")

    official = {**awards[0], "icon_url": "https://official.example/icon.png"}
    assert decorate_arknights_awards([official]) == [official]


def test_tarkov_svg_route_reads_local_clone_and_maps_errors(tmp_path: Path, monkeypatch) -> None:
    root = _local_repo(tmp_path, monkeypatch, upstream_repos.REPO_TARKOV_SVG)
    svg = root / "custom.svg"
    svg.write_text("<svg/>", encoding="utf-8")

    response = tarkov_map_svg("custom.svg")
    assert Path(response.path) == svg
    assert "sandbox" in response.headers.get("content-security-policy", "")
    assert "default-src 'none'" in response.headers.get("content-security-policy", "")
    assert response.headers.get("x-content-type-options") == "nosniff"
    with pytest.raises(HTTPException) as missing:
        tarkov_map_svg("missing.svg")
    assert missing.value.status_code == 404
    with pytest.raises(HTTPException) as illegal:
        tarkov_map_svg("../custom.svg")
    assert illegal.value.status_code == 404

    monkeypatch.setattr(
        upstream_repos,
        "ensure_repo",
        lambda _repo: (_ for _ in ()).throw(upstream_repos.RepoError("clone failed")),
    )
    with pytest.raises(HTTPException) as unavailable:
        tarkov_map_svg("custom.svg")
    assert unavailable.value.status_code == 503
