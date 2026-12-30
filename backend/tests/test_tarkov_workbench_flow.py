"""用页面回放的同一份合成样本核验工作台 HTTP 响应。"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.guides import tarkov_workbench
from app.core import platform_deps
from app.core.database import get_db
from app.services.tarkov import community
from app.services.tarkov import workbench as wb
from app.services.tarkov import workbench_gunsmith as gs
from tests.test_tarkov_community import _settings
from tests.test_tarkov_workbench import _payload
from tests.test_tarkov_workbench_gunsmith import _gunsmith_payload

BASE = "/api/guides/tarkov/workbench"
SAMPLE = Path(__file__).resolve().parents[2] / "frontend/src/features/guides/tarkov/pages/tarkovWorkbench.fixture.json"


def _index() -> wb.WorkbenchIndex:
    payload = _payload()
    items = payload["data"]["items"]
    gun = items["gun1"]["properties"]
    # 只保留两棵分支。两槽都可选，裸枪是合法的重量见证。
    gun["slots"] = gun["slots"][:2]
    gun["slots"][0]["required"] = False
    gun["allowedAmmo"].append("ammo2")
    items["ammo2"] = {
        **items["ammo1"],
        "id": "ammo2",
        "name": "备选弹",
        "properties": {**items["ammo1"]["properties"], "initialSpeed": 700},
    }
    return wb.build_index("json.tarkov.dev", payload)


def _tasks():
    payload = _gunsmith_payload()
    task = payload["tasks"]["gs"]
    task["objectives"] = [
        {
            "id": objective,
            "type": "buildWeapon",
            "item": "gun1",
            "containsAll": required,
            "buildAttributes": {
                "weight": {"compareMethod": "<=", "value": weight},
                "ergonomics": {"compareMethod": ">=", "value": ergo},
                "durability": {"compareMethod": ">=", "value": 60},
            },
        }
        for objective, required, weight, ergo in [
            ("grip", ["grip2"], 1.2, 45),
            ("bare", [], 1, 40),
            ("short", ["grip2"], 1.2, 90),
        ]
    ]
    return gs.collect_gunsmith_tasks(payload)


@pytest.fixture
def client(monkeypatch):
    index = _index()
    builds = [
        {
            "id": "partial",
            "gun_id": "gun1",
            "build_name": "轻装",
            "ammo_id": "ammo2",
            "pairs": [["slot-grip", "grip2"], ["slot-rail", "rail1"]],
            "stats": {"ergo": 99, "weight": 7},
        },
        {"id": "orphan", "gun_id": "gun1", "build_name": "孤件", "pairs": [["slot-rail", "rail1"]]},
    ]
    monkeypatch.setattr(platform_deps, "is_feature_enabled", lambda *_: True)
    monkeypatch.setattr(wb, "load_index", lambda _: index)
    monkeypatch.setattr(wb.items_svc, "items_raw_header", lambda _: ("fixture", None, None))
    monkeypatch.setattr(community, "get_settings", _settings)
    monkeypatch.setattr(community, "fetch_public_raw", lambda _: builds)
    monkeypatch.setattr(gs, "collect_gunsmith_tasks_cached", lambda _: ("fixture", None, None, _tasks()))
    api = FastAPI()
    api.include_router(tarkov_workbench.router, prefix="/api/guides/tarkov")
    api.dependency_overrides[get_db] = lambda: None
    http = TestClient(api)
    yield http
    http.close()


@pytest.fixture
def sample():
    return json.loads(SAMPLE.read_text(encoding="utf-8"))


def _assert_fields(actual, expected):
    """省略页面未用的响应字段，数组则逐项检查，不能漏掉多余的子槽或配件。"""
    if isinstance(expected, dict):
        for key, value in expected.items():
            _assert_fields(actual[key], value)
    elif isinstance(expected, list):
        assert len(actual) == len(expected)
        for row, wanted in zip(actual, expected, strict=True):
            _assert_fields(row, wanted)
    else:
        assert actual == expected


def _calculate(client, pairs, ammo="ammo1"):
    response = client.post(f"{BASE}/calculate", json={"gun_id": "gun1", "pairs": pairs, "ammo_id": ammo})
    assert response.status_code == 200, response.text
    return response.json()


def test_tarkov_workbench_factory_edit_clear_restore(client, sample):
    gun = client.get(f"{BASE}/guns/gun1").raise_for_status().json()
    _assert_fields(gun, sample["gun"])
    slots = ["slot-grip", "slot-rail", "slot-stock"]
    allowed = client.post(f"{BASE}/slots/allowed-items", json={"slot_ids": slots}).raise_for_status().json()
    _assert_fields(allowed, sample["allowed"])
    factory = gun["factory_pairs"]
    unloaded = [pair for pair in factory if pair["slot_id"] != "slot-stock"]
    _assert_fields(_calculate(client, unloaded), sample["calc"]["unloaded"])
    _assert_fields(_calculate(client, unloaded, "ammo2"), sample["calc"]["unloadedAlt"])
    replacement = [{"slot_id": "slot-grip", "item_id": "grip2"}]
    _assert_fields(_calculate(client, replacement), sample["calc"]["replaced"])
    _assert_fields(_calculate(client, []), sample["calc"]["clear"])
    restored = _calculate(client, factory)
    assert restored["slots"] == gun["slots"]
    assert restored["stats"] == gun["stats"]
    assert restored["diagnostics"] == {
        "complete": True,
        "duplicate_slots": [],
        "missing_required_slots": [],
        "rejected_pairs": [],
        "truncated": False,
    }


def test_tarkov_workbench_community_recalculates_reachable_parts(client, sample):
    response = client.get(f"{BASE}/community-builds", params={"gun_id": "gun1"})
    data = response.raise_for_status().json()
    _assert_fields(data, sample["community"])
    build = data["builds"][0]
    _assert_fields(_calculate(client, build["pairs"], build["ammo_id"]), sample["calc"]["imported"])
    _assert_fields(_calculate(client, [], build["ammo_id"]), sample["calc"]["clearAlt"])


def test_tarkov_workbench_rejected_install_allows_retry(client, sample):
    wrong = {"gun_id": "gun1", "pairs": [{"slot_id": "slot-grip", "item_id": "stock1"}]}
    rejected = client.post(f"{BASE}/calculate", json=wrong)
    assert rejected.status_code == 400
    assert rejected.json() == {"detail": "配件不属于该槽位"}
    _assert_fields(_calculate(client, sample["gun"]["factory_pairs"][:2]), sample["calc"]["unloaded"])


@pytest.mark.parametrize(("objective", "state"), [("grip", "replaced"), ("bare", "clear"), ("short", "replaced")])
def test_tarkov_workbench_solve_replays_exact_candidate(client, sample, objective, state):
    tasks = client.get(f"{BASE}/gunsmith-tasks").raise_for_status().json()
    _assert_fields(tasks, sample["tasks"])
    request = {"task_id": "gs", "objective_id": objective, "ammo_id": "ammo1"}
    solution = client.post(f"{BASE}/gunsmith-solve", json=request).raise_for_status().json()
    _assert_fields(solution, sample["solutions"][objective])
    actual = _calculate(client, solution["pairs"], solution["ammo_id"])
    _assert_fields(actual, sample["calc"][state])
    assert actual["stats"] == solution["stats"] == solution["checklist"]["stats"]
