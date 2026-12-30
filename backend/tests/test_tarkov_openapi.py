"""OpenAPI：塔科夫图鉴 / 工具公开，个人数据与出图须登录。"""

from __future__ import annotations

import ast
from pathlib import Path

from fastapi.testclient import TestClient
from pydantic import ValidationError
import pytest

from app.api.guides.schemas import (
    TarkovCollectionPlacementIn,
    TarkovRaidRoomCreateIn,
)
from app.main import app
from app.services.tarkov import (
    bosses as bosses_svc,
    catalog as catalog_svc,
    guides as guides_svc,
    items as items_svc,
    raw_validation,
    tasks as tasks_svc,
    tasks_enrich,
    traders as traders_svc,
    upstream as upstream_svc,
)

_PUBLIC_GETS = (
    "/api/guides/tarkov/items",
    "/api/guides/tarkov/items/{item_id}",
    "/api/guides/tarkov/search",
    "/api/guides/tarkov/ammo",
    "/api/guides/tarkov/guns",
    "/api/guides/tarkov/tasks",
    "/api/guides/tarkov/tasks/{task_id}",
    "/api/guides/tarkov/raid-prep",
    "/api/guides/tarkov/traders",
    "/api/guides/tarkov/traders/restock",
    "/api/guides/tarkov/online-players",
    "/api/guides/tarkov/bosses",
    "/api/guides/tarkov/maps",
    "/api/guides/tarkov/maps/{map_slug}",
    "/api/guides/tarkov/maps/{map_slug}/places",
    "/api/guides/tarkov/hideout",
    "/api/guides/tarkov/key-packs",
    "/api/guides/tarkov/collection",
    "/api/guides/tarkov/workbench/guns/{gun_id}",
    "/api/guides/tarkov/workbench/community-builds",
    "/api/guides/tarkov/workbench/gunsmith-tasks",
    "/api/guides/tarkov/workbench/build-image/status",
    "/api/guides/tarkov/goons",
    "/api/guides/tarkov/raid-rooms",
    "/api/guides/tarkov/raid-rooms/{public_id}",
)

_PUBLIC_POSTS = (
    "/api/guides/tarkov/workbench/slots/allowed-items",
    "/api/guides/tarkov/workbench/calculate",
    "/api/guides/tarkov/workbench/gunsmith-solve",
)

_PROTECTED_GETS = (
    "/api/guides/tarkov/profile",
    "/api/guides/tarkov/map-filters",
    "/api/guides/tarkov/hideout-levels",
    "/api/guides/tarkov/key-owns",
    "/api/guides/tarkov/collection-owns",
    "/api/guides/tarkov/collection-layout",
    "/api/guides/tarkov/task-dones",
    "/api/guides/tarkov/raid-logs",
    "/api/guides/tarkov/raid-prep/state",
    "/api/guides/tarkov/raid-rooms/mine",
)

_PROTECTED_POSTS = (
    "/api/guides/tarkov/workbench/build-image",
    "/api/guides/tarkov/raid-rooms/{public_id}/keep",
    "/api/guides/tarkov/raid-rooms",
)


def test_tarkov_catalog_gets_have_no_security() -> None:
    schema = app.openapi()
    paths = schema.get("paths") or {}
    for path in _PUBLIC_GETS:
        op = (paths.get(path) or {}).get("get")
        assert op is not None, f"missing GET {path}"
        security = op.get("security")
        assert not security, f"{path} should be public, got security={security}"


def test_tarkov_tool_posts_have_no_security() -> None:
    schema = app.openapi()
    paths = schema.get("paths") or {}
    for path in _PUBLIC_POSTS:
        op = (paths.get(path) or {}).get("post")
        assert op is not None, f"missing POST {path}"
        security = op.get("security")
        assert not security, f"{path} should be public, got security={security}"


def test_tarkov_personal_gets_require_security() -> None:
    schema = app.openapi()
    paths = schema.get("paths") or {}
    for path in _PROTECTED_GETS:
        op = (paths.get(path) or {}).get("get")
        assert op is not None, f"missing GET {path}"
        assert op.get("security"), f"{path} must require auth"


def test_tarkov_mutating_personal_posts_require_security() -> None:
    schema = app.openapi()
    paths = schema.get("paths") or {}
    for path in _PROTECTED_POSTS:
        op = (paths.get(path) or {}).get("post")
        assert op is not None, f"missing POST {path}"
        assert op.get("security"), f"{path} must require auth"


def test_rf128_raw_validation_has_no_domain_imports_and_matches_parsers() -> None:
    tarkov_dir = Path(__file__).resolve().parents[1] / "app" / "services" / "tarkov"
    raw_val_tree = ast.parse((tarkov_dir / "raw_validation.py").read_text(encoding="utf-8"))
    for node in ast.walk(raw_val_tree):
        if isinstance(node, ast.ImportFrom) and node.module:
            assert not node.module.startswith("app.services.tarkov")
        elif isinstance(node, ast.Import):
            for alias in node.names:
                assert not alias.name.startswith("app.services.tarkov")

    upstream_tree = ast.parse((tarkov_dir / "upstream.py").read_text(encoding="utf-8"))
    raw_complete_fn = next(
        node
        for node in ast.walk(upstream_tree)
        if isinstance(node, ast.FunctionDef) and node.name == "_raw_is_complete"
    )
    assert not [node for node in ast.walk(raw_complete_fn) if isinstance(node, (ast.Import, ast.ImportFrom))]

    tasks_enrich_src = (tarkov_dir / "tasks_enrich.py").read_text(encoding="utf-8")
    assert "_row_from_raw" not in tasks_enrich_src

    fixtures = {
        "items": [
            {},
            {"data": {}},
            {"items": {"data": {"i1": {"name": "A"}}}},
            {"data": {"items": {"i1": {"name": "A"}}}},
            {"data": {"i1": {"name": "A"}}},
        ],
        "maps": [
            {},
            {"data": {"maps": {"m1": {}}}},
            {"data": {"maps": {"m1": {}}, "mobs": {"b1": {}}}},
            {"maps": {"m1": {}}, "mobs": {"b1": {}}},
        ],
        "tasks": [
            {},
            {"data": {"tasks": []}},
            {"data": {"tasks": [{"id": "   "}]}},
            {"data": {"tasks": [{"id": "t1"}]}},
            {"tasks": {"t1": {"name": "T"}}},
        ],
        "traders": [
            {},
            {"data": {"x": {"name": "no-marker"}}},
            {"data": {"prapor": {"normalizedName": "prapor"}}},
            {"traders": {"therapist": {"levels": []}}},
        ],
        "hideout": [
            {},
            {"data": {}},
            {"data": {"s1": "not-a-dict"}},
            {"data": {"s1": {"id": "s1"}}},
        ],
    }
    checkers = {
        "items": lambda p: bool(items_svc.items_container(p)),
        "maps": lambda p: bool(bosses_svc._maps_blob(p)) and bool(bosses_svc._mobs_blob(p)),
        "tasks": lambda p: bool(tasks_svc._tasks_map(p)),
        "traders": lambda p: bool(traders_svc._traders_map(p)),
        "hideout": lambda p: bool(guides_svc.parse_hideout_stations({"hideout": upstream_svc.unwrap_json_blob(p)})),
    }
    for resource, payloads in fixtures.items():
        for payload in payloads:
            expected = checkers[resource](payload)
            assert raw_validation.raw_is_complete(resource, payload) is expected, (resource, payload)
            assert upstream_svc._raw_is_complete(resource, payload) is expected, (resource, payload)

    assert raw_validation.raw_is_complete("barters", {"data": []}) is True
    assert raw_validation.raw_is_complete("barters", {"data": {}}) is False
    assert raw_validation.raw_is_complete("crafts", {"data": []}) is True
    assert raw_validation.locale_complete({"data": {"k": "v"}}) is True
    assert raw_validation.locale_complete({"data": {"k": "  "}}) is False
    assert raw_validation.locale_complete({"k": "v"}) is False


def test_rf128_tasks_enrich_uses_public_catalog_peek_interface(monkeypatch: pytest.MonkeyPatch) -> None:
    class _FakeIndex:
        locale = {"item-1 Name": "物品甲"}

        def get(self, ident: str):
            return {"name": "k1", "types": ["keys"]} if ident == "item-1" else None

    monkeypatch.setattr(catalog_svc, "peek_items_index", lambda _db: _FakeIndex())
    expected = catalog_svc.lookup_peek_item_rows(None, {"item-1", "missing"})  # type: ignore[arg-type]
    actual = tasks_enrich._read_item_hits(None, {"item-1", "missing"})  # type: ignore[arg-type]
    assert actual == expected
    assert actual is not None and actual["item-1"]["name"] == "物品甲"
    assert tasks_enrich._read_item_hits(None, set()) == {}  # type: ignore[arg-type]


@pytest.mark.parametrize(
    ("code", "message", "expected_status"),
    [
        (tasks_svc.TASK_ERROR_NOT_FOUND, "完全不带前缀的文案", 404),
        (tasks_svc.TASK_ERROR_INVALID_ID, "任意错误提示", 404),
        (tasks_svc.TASK_ERROR_UPSTREAM, "未找到任务: 假装前缀实为上游失败", 502),
    ],
)
def test_rf129_task_detail_maps_status_by_error_code_not_message(
    monkeypatch: pytest.MonkeyPatch,
    code: str,
    message: str,
    expected_status: int,
) -> None:
    def _boom(_db, _task_id):
        raise tasks_svc.TarkovTasksError(message, code=code)

    from app.core.database import get_db

    monkeypatch.setattr(tasks_svc, "load_task_detail", _boom)
    monkeypatch.setattr("app.core.setup_middleware.is_setup_complete_cached", lambda: True)
    monkeypatch.setattr("app.core.platform_deps.is_feature_enabled", lambda *_a, **_k: True)
    app.dependency_overrides[get_db] = lambda: None
    try:
        client = TestClient(app)
        resp = client.get("/api/guides/tarkov/tasks/demo")
    finally:
        app.dependency_overrides.pop(get_db, None)
    assert resp.status_code == expected_status
    assert resp.json()["detail"] == message


def test_rf130_map_svg_contract_and_http_responses(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    schema = app.openapi()
    op = schema["paths"]["/api/guides/tarkov/map-svg/{name}"]["get"]
    responses = op["responses"]
    assert "200" in responses and "404" in responses and "503" in responses
    content = responses["200"]["content"]
    assert list(content.keys()) == ["image/svg+xml"]
    assert content["image/svg+xml"]["schema"] == {"type": "string"}

    svg_file = tmp_path / "customs.svg"
    svg_body = '<svg xmlns="http://www.w3.org/2000/svg"></svg>'
    svg_file.write_text(svg_body, encoding="utf-8")

    from app.core.database import get_db
    from app.services import upstream_repos

    monkeypatch.setattr("app.core.setup_middleware.is_setup_complete_cached", lambda: True)
    monkeypatch.setattr("app.core.platform_deps.is_feature_enabled", lambda *_a, **_k: True)
    monkeypatch.setattr(upstream_repos, "ensure_repo", lambda _repo: tmp_path)
    monkeypatch.setattr(
        upstream_repos,
        "resolve_repo_file",
        lambda _repo, name: (
            svg_file if name == "customs.svg" else (_ for _ in ()).throw(upstream_repos.RepoFileNotFound("missing"))
        ),
    )
    app.dependency_overrides[get_db] = lambda: None
    try:
        client = TestClient(app)
        r_get = client.get("/api/guides/tarkov/map-svg/customs.svg")
        assert r_get.status_code == 200
        assert r_get.headers["content-type"].startswith("image/svg+xml")
        assert r_get.headers["x-content-type-options"] == "nosniff"
        assert "sandbox" in r_get.headers["content-security-policy"]
        assert r_get.text == svg_body

        r_head = client.head("/api/guides/tarkov/map-svg/customs.svg")
        assert r_head.status_code == 200
        assert r_head.headers["content-type"].startswith("image/svg+xml")
        assert r_head.content == b""

        assert client.get("/api/guides/tarkov/map-svg/missing.svg").status_code == 404

        monkeypatch.setattr(
            upstream_repos,
            "ensure_repo",
            lambda _repo: (_ for _ in ()).throw(upstream_repos.RepoError("boom")),
        )
        assert client.get("/api/guides/tarkov/map-svg/customs.svg").status_code == 503
    finally:
        app.dependency_overrides.pop(get_db, None)


def test_rf131_route_responses_are_accurate_per_endpoint() -> None:
    paths = app.openapi()["paths"]

    items_res = paths["/api/guides/tarkov/items"]["get"]["responses"]
    assert {"200", "304", "400", "422", "502", "503"}.issubset(items_res)
    assert {"ETag", "Cache-Control"}.issubset(items_res["200"]["headers"])
    assert {"ETag", "Cache-Control"}.issubset(items_res["304"]["headers"])
    assert "Retry-After" in items_res["503"]["headers"]

    search_res = paths["/api/guides/tarkov/search"]["get"]["responses"]
    assert "429" in search_res
    assert "304" not in search_res and "502" not in search_res and "503" not in search_res

    sync_res = paths["/api/guides/tarkov/sync"]["post"]["responses"]
    assert {"202", "403", "409"}.issubset(sync_res)
    assert "304" not in sync_res and "502" not in sync_res

    layout_res = paths["/api/guides/tarkov/collection-layout"]["put"]["responses"]
    assert {"400", "401", "409", "429", "503"}.issubset(layout_res)
    assert "304" not in layout_res

    mine_res = paths["/api/guides/tarkov/raid-rooms/mine"]["get"]["responses"]
    assert "401" in mine_res
    assert "409" not in mine_res and "429" not in mine_res and "503" not in mine_res

    create_room_res = paths["/api/guides/tarkov/raid-rooms"]["post"]["responses"]
    assert {"400", "401", "409", "429", "503"}.issubset(create_room_res)
    assert "headers" not in create_room_res["503"]


def test_rf132_input_defaults_omitted_without_affecting_output_schemas() -> None:
    comps = app.openapi()["components"]["schemas"]

    create_in = comps["TarkovRaidRoomCreateIn"]
    assert "listed" not in (create_in.get("required") or [])
    assert "default" not in create_in["properties"]["listed"]
    assert TarkovRaidRoomCreateIn().listed is True
    with pytest.raises(ValidationError):
        TarkovRaidRoomCreateIn.model_validate({"listed": None})

    place_in = comps["TarkovCollectionPlacementIn"]
    assert "rotated" not in (place_in.get("required") or [])
    assert "default" not in place_in["properties"]["rotated"]
    assert TarkovCollectionPlacementIn(item_id="a", col=0, row=0).rotated is False
    with pytest.raises(ValidationError):
        TarkovCollectionPlacementIn.model_validate({"item_id": "a", "col": 0, "row": 0, "rotated": None})

    place_out = comps["TarkovCollectionPlacementOut"]
    assert place_out["properties"]["rotated"]["default"] is False

    raid_log_in = comps["TarkovRaidLogIn"]
    assert "default" not in raid_log_in["properties"]["reconnected"]
    raid_log_out = comps["TarkovRaidLogOut"]
    assert raid_log_out["properties"]["reconnected"]["default"] is False
