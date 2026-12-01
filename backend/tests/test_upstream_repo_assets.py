from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import app.models  # noqa: F401
from app.api.guides.tarkov import tarkov_map_svg
from app.api.skland.arknights import skland_arknights_asset
from app.core.database import Base
from app.models.arknights import ArknightsOperator
from app.services import upstream_repos
from app.services.skland import arknights_assets, arknights_catalog


def _local_repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, repo_id: str) -> Path:
    monkeypatch.setattr(upstream_repos, "resolve_install_dir", lambda: tmp_path)
    root = tmp_path / "data" / "repos" / repo_id
    (root / ".git").mkdir(parents=True)
    return root


@pytest.fixture
def local_arknights_catalog(tmp_path, monkeypatch):
    root = _local_repo(tmp_path, monkeypatch, upstream_repos.REPO_ARKNIGHTS)
    table_path = root / arknights_catalog.CHARACTER_TABLE_REL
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
    (root / arknights_catalog.VERSION_REL).write_text("fixture-version", encoding="utf-8")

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
    assert operators[0].avatar_url == "/api/skland/arknights/assets/avatar/char_fixture.png"


def test_arknights_catalog_preserves_sync_time_when_resources_are_unchanged(local_arknights_catalog) -> None:
    root, db = local_arknights_catalog
    first = arknights_catalog.refresh_catalog(db)
    assert first["updated"] is True

    unchanged = arknights_catalog.refresh_catalog(db)
    assert unchanged == {**first, "updated": False}
    assert arknights_catalog.get_catalog_meta(db).synced_at.isoformat() == first["synced_at"]

    (root / arknights_catalog.VERSION_REL).write_text("new-version", encoding="utf-8")
    changed = arknights_catalog.refresh_catalog(db)
    assert changed["updated"] is True
    assert changed["source_version"] == "new-version"


@pytest.mark.parametrize("existing", ["legacy_metadata", "empty_operators"])
def test_arknights_catalog_repairs_old_or_missing_projection(local_arknights_catalog, existing) -> None:
    _root, db = local_arknights_catalog
    arknights_catalog.refresh_catalog(db)
    if existing == "legacy_metadata":
        meta = arknights_catalog.get_catalog_meta(db)
        meta.note = "yuanyan3060/ArknightsGameResource character_table"
        db.get(ArknightsOperator, "char_fixture").name = "Old projection"
    else:
        db.query(ArknightsOperator).delete()
    db.commit()

    assert arknights_catalog.refresh_catalog(db)["updated"] is True
    assert [op.name for op in arknights_catalog.list_operators(db)] == ["Fixture"]


def test_arknights_catalog_keeps_previous_projection_when_local_json_is_invalid(local_arknights_catalog) -> None:
    root, db = local_arknights_catalog
    first = arknights_catalog.refresh_catalog(db)
    (root / arknights_catalog.CHARACTER_TABLE_REL).write_text("{", encoding="utf-8")

    with pytest.raises(arknights_catalog.ArknightsCatalogError, match="character_table.json 解析失败"):
        arknights_catalog.refresh_catalog(db)

    assert [op.name for op in arknights_catalog.ensure_catalog(db)] == ["Fixture"]
    assert arknights_catalog.get_catalog_meta(db).synced_at.isoformat() == first["synced_at"]


@pytest.mark.parametrize(("kind", "filename"), [("avatar", "char_fixture.png"), ("skin", "char_fixture_2b.png")])
def test_arknights_asset_route_distinguishes_missing_and_unavailable(
    tmp_path: Path, monkeypatch, kind: str, filename: str
) -> None:
    root = _local_repo(tmp_path, monkeypatch, upstream_repos.REPO_ARKNIGHTS)
    image = root / kind / filename
    image.parent.mkdir()
    image.write_bytes(b"png")

    response = skland_arknights_asset(kind, filename)
    assert Path(response.path) == image
    with pytest.raises(HTTPException) as missing:
        skland_arknights_asset(kind, "missing.png")
    assert missing.value.status_code == 404
    with pytest.raises(HTTPException) as illegal:
        skland_arknights_asset(kind, "../private.png")
    assert illegal.value.status_code == 404

    monkeypatch.setattr(
        arknights_assets,
        "ensure_repo",
        lambda _repo: (_ for _ in ()).throw(upstream_repos.RepoError("clone failed")),
    )
    with pytest.raises(HTTPException) as unavailable:
        skland_arknights_asset(kind, filename)
    assert unavailable.value.status_code == 503


def test_tarkov_svg_route_reads_local_clone_and_maps_errors(tmp_path: Path, monkeypatch) -> None:
    root = _local_repo(tmp_path, monkeypatch, upstream_repos.REPO_TARKOV_SVG)
    svg = root / "custom.svg"
    svg.write_text("<svg/>", encoding="utf-8")

    response = tarkov_map_svg("custom.svg")
    assert Path(response.path) == svg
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
