from __future__ import annotations

import json
from datetime import date, datetime, timedelta
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import skland
from app.core import platform_deps, timeutil
from app.core.database import get_db
from app.core.deps import get_current_user
from app.services.skland import endfield_catalog as catalog
from app.services.skland.endfield_releases import OFFICIAL_AVATAR_BASE, OperatorRelease, VersionRelease
from app.services.upstream_repos import REPO_ENDFIELD, RepoNotSyncedError

_URL = "/api/skland/endfield/catalog"
_MIMINO_OPENS = datetime(2026, 12, 16, 12, tzinfo=timeutil.BEIJING)


@pytest.fixture
def endfield_repo(tmp_path: Path) -> Path:
    table_dir = tmp_path / "TableCfg"
    table_dir.mkdir()
    names = {
        "chr_0002_endminm": "管理员",
        "chr_0003_endminf": "管理员",
        "chr_0004_pelica": "佩丽卡",
        "chr_0028_wulfa": "洛茜",
        "chr_0038_purrche": "噗切娜",
        "chr_0040_sweetpie": "小刻",
        "chr_fixture_preload": "预载干员",
    }
    tables = {
        "CharacterTable": {
            char_id: {"name": {"id": str(i)}, "rarity": 5, "profession": 3, "sortOrder": i}
            for i, char_id in enumerate(names, start=1)
        },
        "GachaCharInfoTable": {char_id: {} for char_id in [*names, "chr_0039_mimino"] if "endmin" not in char_id},
        "CharProfessionTable": {},
        "I18nTextTable_CN": {str(i): name for i, name in enumerate(names.values(), start=1)},
    }
    for name, payload in tables.items():
        (table_dir / f"{name}.json").write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    return tmp_path


def test_catalog_uses_release_index_and_local_names(endfield_repo: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(timeutil, "now", lambda: datetime(2026, 12, 1, tzinfo=timeutil.BEIJING))
    groups = catalog.list_version_catalog(root=endfield_repo)

    assert [group["version"] for group in groups] == ["1.7", "1.5", "1.1", "1.0"]
    assert groups[0]["released_on"] == date(2026, 11, 25)
    assert [[op["name"] for op in group["operators"]] for group in groups] == [
        ["小刻", "米米诺"],
        ["噗切娜"],
        ["洛茜"],
        ["管理员", "佩丽卡"],
    ]
    assert groups[1]["operators"][0]["status"] == "released"
    assert groups[0]["operators"][1] == {
        "char_id": "chr_0039_mimino",
        "name": "米米诺",
        "avatar_url": f"{OFFICIAL_AVATAR_BASE}mimino.ccea0d7a.png",
        "status": "upcoming",
        "available_at": _MIMINO_OPENS,
    }


@pytest.mark.parametrize(
    ("now", "expected"),
    [(_MIMINO_OPENS - timedelta(seconds=1), "upcoming"), (_MIMINO_OPENS, "released")],
)
def test_announced_operator_switches_at_release_time(
    monkeypatch: pytest.MonkeyPatch, endfield_repo: Path, now: datetime, expected: str
) -> None:
    monkeypatch.setattr(timeutil, "now", lambda: now)
    assert catalog.list_version_catalog(root=endfield_repo)[0]["operators"][1]["status"] == expected


def test_operator_in_a_rerun_stays_in_the_first_version() -> None:
    old = VersionRelease("1.9", "首发", date(2026, 1, 1), (OperatorRelease("first", None),))
    new = VersionRelease(
        "1.10", "复刻", date(2026, 2, 1), (OperatorRelease("first", None), OperatorRelease("new", None))
    )
    parsed = [{"char_id": key, "name": key} for key in ("first", "new")]
    groups = catalog.build_version_catalog(parsed, now=datetime(2026, 2, 2), releases=(new, old))
    assert [(group["version"], [op["char_id"] for op in group["operators"]]) for group in groups] == [
        ("1.10", ["new"]),
        ("1.9", ["first"]),
    ]
    assert groups[0]["operators"][0]["avatar_url"] is None


@pytest.fixture
def api_app(monkeypatch: pytest.MonkeyPatch) -> FastAPI:
    app = FastAPI()
    app.include_router(skland.router, prefix="/api")
    app.dependency_overrides[get_db] = lambda: None
    monkeypatch.setattr(platform_deps, "is_feature_enabled", lambda _db, _feature: True)
    return app


def test_catalog_requires_site_login_and_endfield_feature(api_app: FastAPI, monkeypatch: pytest.MonkeyPatch) -> None:
    with TestClient(api_app) as client:
        assert client.get(_URL).status_code == 401
        api_app.dependency_overrides[get_current_user] = lambda: object()
        monkeypatch.setattr(platform_deps, "is_feature_enabled", lambda _db, feature: feature != "skland.endfield")
        assert client.get(_URL).status_code == 403


def test_catalog_is_identical_without_binding_or_member_data(
    api_app: FastAPI, monkeypatch: pytest.MonkeyPatch, endfield_repo: Path
) -> None:
    monkeypatch.setattr(catalog, "repo_dir", lambda _repo: endfield_repo)
    monkeypatch.setattr(catalog, "ensure_repo", lambda _repo: endfield_repo)
    monkeypatch.setattr(timeutil, "now", lambda: datetime(2026, 12, 1, tzinfo=timeutil.BEIJING))

    with TestClient(api_app) as client:
        api_app.dependency_overrides[get_current_user] = lambda: {"id": 10}
        first = client.get(_URL)
        api_app.dependency_overrides[get_current_user] = lambda: {"id": 11}
        second = client.get(_URL)
    assert first.status_code == second.status_code == 200
    assert first.json() == second.json()
    group = first.json()[0]
    assert group.keys() == {"version", "name", "released_on", "operators"}
    assert group["released_on"] == "2026-11-25"
    assert group["operators"][1]["available_at"] == "2026-12-16T12:00:00+08:00"
    schema = api_app.openapi()["paths"][_URL]["get"]
    assert schema["security"]
    assert schema["responses"]["200"]["content"]["application/json"]["schema"]["items"]["$ref"].endswith(
        "EndfieldCatalogVersionOut"
    )


def test_catalog_reports_unsynced_repo(api_app: FastAPI, monkeypatch: pytest.MonkeyPatch) -> None:
    api_app.dependency_overrides[get_current_user] = lambda: object()

    def absent(repo_id: str) -> Path:
        raise RepoNotSyncedError(repo_id)

    monkeypatch.setattr(catalog, "ensure_repo", absent)
    with TestClient(api_app) as client:
        response = client.get(_URL)
    assert response.status_code == 503
    assert response.headers["X-Upstream-Repo-State"] == "not-synced"
    assert response.json()["detail"]["code"] == "UPSTREAM_REPO_NOT_SYNCED"
    assert response.json()["detail"]["repo_id"] == REPO_ENDFIELD
