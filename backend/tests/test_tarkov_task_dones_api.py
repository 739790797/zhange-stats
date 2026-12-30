"""任务进度账接口：单任务 / 小步骤写入和批量写入一样，清空 / 转生之后不认旧 epoch。"""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import app.models  # noqa: F401
from app.api.guides import tarkov as tarkov_api
from app.core import platform_deps
from app.core.database import Base, get_db
from app.core.security import create_user_access_token
from app.models.tarkov import TarkovUserTaskCleared, TarkovUserTaskDone, TarkovUserTaskStarted
from app.models.user import User, UserRole

BASE = "/api/guides/tarkov/task-dones"


@pytest.fixture
def ctx(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    SessionLocal = sessionmaker(bind=engine, autoflush=False)

    def _db():
        db = SessionLocal()
        try:
            yield db
        finally:
            db.close()

    monkeypatch.setattr(platform_deps, "is_feature_enabled", lambda *_a: True)
    api = FastAPI()
    api.include_router(tarkov_api.router, prefix="/api/guides")
    api.dependency_overrides[get_db] = _db
    with SessionLocal() as db:
        user = User(
            username="alice",
            email="alice@example.com",
            display_name="alice",
            password_hash="unused",
            role=UserRole.user,
            email_verified=True,
        )
        db.add(user)
        db.commit()
        token = create_user_access_token(user)
    client = TestClient(api)
    client.headers["Authorization"] = f"Bearer {token}"
    yield client, SessionLocal
    engine.dispose()


def _epoch(client) -> int:
    return client.get(BASE, params={"game_mode": "pvp"}).json()["reset_epoch"]


def _confirmation(client, mode="pvp"):
    snapshot = client.get(BASE, params={"game_mode": mode}).json()
    return {
        "game_mode": mode,
        "expect_epoch": snapshot["reset_epoch"],
        "expect_revision": snapshot["ledger_revision"],
    }


def _version(client):
    params = _confirmation(client)
    return {key: params[key] for key in ("expect_epoch", "expect_revision")}


@pytest.mark.parametrize("reset", [False, True], ids=["same-epoch", "new-epoch"])
def test_stale_clear_preserves_new_progress_until_reconfirmed(ctx, reset) -> None:
    client, _ = ctx
    pvp = {"game_mode": "pvp"}
    assert client.put(f"{BASE}/first", params=_confirmation(client)).status_code == 200
    old = _confirmation(client)
    if reset:
        res = client.post(
            f"{BASE}/reset",
            params=pvp,
            json={
                "reset_at": "2026-01-01 00:00:00",
                "profile_id": "aa11",
                "reason": "prestige",
                "expect_epoch": 0,
                "task_ids": [],
                "started_ids": [],
                "failed_ids": [],
                "objective_dones": [],
            },
        )
        assert res.status_code == 200
    assert client.put(f"{BASE}/new", params=_confirmation(client)).status_code == 200
    before = client.get(BASE, params=pvp).json()
    assert "new" in before["task_ids"]
    stale = client.post(f"{BASE}/clear", params=old)
    after = client.get(BASE, params=pvp).json()
    assert (stale.status_code, after["task_ids"]) == (409, before["task_ids"])
    assert after == before
    fresh = _confirmation(client)
    cleared = client.post(f"{BASE}/clear", params=fresh)
    assert cleared.status_code == 200
    assert cleared.json()["task_ids"] == []
    assert cleared.json()["pending_clear_at"]
    assert client.post(f"{BASE}/clear", params=fresh).status_code == 409
    assert _epoch(client) == int(reset) + 1


@pytest.mark.parametrize("missing", [("expect_epoch", "expect_revision"), ("expect_epoch",), ("expect_revision",)])
def test_legacy_clear_requires_upgrade_even_before_first_reset(ctx, missing) -> None:
    client, _ = ctx
    params = _confirmation(client)
    for key in missing:
        del params[key]
    res = client.post(f"{BASE}/clear", params=params)
    assert res.status_code == 409
    assert "升级" in res.json()["detail"]
    assert _epoch(client) == 0


@pytest.mark.parametrize(
    "change",
    [
        {"started_ids": ["started"]},
        {"failed_ids": ["failed"]},
        {"objective_dones": [{"task_id": "task", "objective_id": "step"}]},
    ],
)
def test_clear_detects_each_same_epoch_ledger_change(ctx, change) -> None:
    client, _ = ctx
    old = _confirmation(client)
    pvp = {"game_mode": "pvp"}
    written = client.put(BASE, params=pvp, json={**_version(client), "task_ids": [], **change})
    assert written.status_code == 200
    assert written.json()[next(iter(change))]
    assert client.post(f"{BASE}/clear", params=old).status_code == 409
    assert client.get(BASE, params=pvp).json() == written.json()


def test_clear_detects_cancellation_even_when_done_list_is_empty_again(ctx) -> None:
    client, _ = ctx
    old = _confirmation(client)
    pvp = {"game_mode": "pvp"}
    assert client.put(f"{BASE}/task", params=_confirmation(client)).status_code == 200
    cancelled = client.delete(f"{BASE}/task", params=_confirmation(client)).json()
    assert cancelled["task_ids"] == []
    assert cancelled["cleared"][0]["task_id"] == "task"
    assert client.post(f"{BASE}/clear", params=old).status_code == 409
    assert client.get(BASE, params=pvp).json() == cancelled


def test_clear_confirmation_bound_to_mode_and_authenticated_account(ctx) -> None:
    client, session = ctx
    old = _confirmation(client)
    assert client.post(f"{BASE}/clear", params={**old, "game_mode": "pve"}).status_code == 409
    client.headers.pop("Authorization")
    assert client.post(f"{BASE}/clear", params=old).status_code == 401
    with session() as db:
        other = User(
            username="bob", display_name="bob", password_hash="unused", role=UserRole.user, email_verified=True
        )
        db.add(other)
        db.commit()
        client.headers["Authorization"] = f"Bearer {create_user_access_token(other)}"
    assert client.post(f"{BASE}/clear", params=old).status_code == 409
    assert _epoch(client) == 0


def test_clear_rejects_changed_hidden_ledger_and_preserves_replayed_logs(ctx, monkeypatch) -> None:
    from app.api.guides import tarkov_progress

    client, _ = ctx
    pvp = {"game_mode": "pvp"}
    monkeypatch.setattr(tarkov_progress.tasks_svc, "catalog_task_id_set", lambda db: {"log"})
    old = _confirmation(client)
    assert client.put(f"{BASE}/hidden", params=_confirmation(client)).status_code == 200
    assert client.get(BASE, params=pvp).json()["task_ids"] == []
    assert client.post(f"{BASE}/clear", params=old).status_code == 409
    confirmed = _confirmation(client)
    assert client.post(f"{BASE}/clear", params=confirmed).status_code == 200
    replay = client.post(
        f"{BASE}/reset",
        params=pvp,
        json={
            "reset_at": "2026-01-01 00:00:00",
            "profile_id": "aa11",
            "reason": "clear",
            "expect_epoch": 1,
            "task_ids": ["log"],
            "started_ids": [],
            "failed_ids": [],
            "objective_dones": [],
        },
    )
    assert replay.status_code == 200
    assert replay.json()["pending_clear_at"] is None
    assert client.post(f"{BASE}/clear", params=confirmed).status_code == 409
    assert client.get(BASE, params=pvp).json()["task_ids"] == ["log"]


def test_single_task_writes_need_the_current_epoch_after_a_clear(ctx) -> None:
    client, SessionLocal = ctx
    pvp = {"game_mode": "pvp"}
    # 第一次写入也要先读取一份版本。
    assert client.put(f"{BASE}/t1", params=_confirmation(client)).status_code == 200
    assert client.post(f"{BASE}/clear", params=_confirmation(client)).status_code == 200
    assert _epoch(client) == 1

    stale = {**_confirmation(client), "expect_epoch": 0}
    for method, path in (
        ("put", f"{BASE}/t1"),
        ("delete", f"{BASE}/t1"),
        ("put", f"{BASE}/t1/objectives/o1"),
        ("delete", f"{BASE}/t1/objectives/o1"),
    ):
        # 清空之前的旧页面：旧 epoch 与不带 epoch 都回 409，账上不留任何痕迹
        assert getattr(client, method)(path, params=stale).status_code == 409, path
        assert getattr(client, method)(path, params=pvp).status_code == 409, path
    with SessionLocal() as db:
        assert db.query(TarkovUserTaskDone).count() == 0
        assert db.query(TarkovUserTaskCleared).count() == 0

    assert client.put(f"{BASE}/t1", params=_confirmation(client)).status_code == 200
    assert client.delete(f"{BASE}/t1", params=_confirmation(client)).status_code == 200
    with SessionLocal() as db:
        assert [row.task_id for row in db.query(TarkovUserTaskCleared)] == ["t1"]


def test_stale_bulk_write_leaves_no_partial_state(ctx) -> None:
    client, SessionLocal = ctx
    pvp = {"game_mode": "pvp"}
    assert client.post(f"{BASE}/clear", params=_confirmation(client)).status_code == 200
    res = client.put(
        BASE, params=pvp, json={**_version(client), "task_ids": ["old"], "replace": False, "expect_epoch": 0}
    )
    assert res.status_code == 409
    with SessionLocal() as db:
        assert db.query(TarkovUserTaskDone).count() == 0


def test_reset_rejects_a_floor_in_the_future(ctx) -> None:
    client, _ = ctx
    res = client.post(
        f"{BASE}/reset",
        params={"game_mode": "pvp"},
        json={
            "reset_at": "2099-01-01 00:00:00",
            "profile_id": "aa11",
            "reason": "prestige",
            "expect_epoch": 0,
            "task_ids": [],
            "started_ids": [],
            "failed_ids": [],
            "objective_dones": [],
        },
    )
    assert res.status_code == 400
    assert _epoch(client) == 0


def test_contended_boundary_is_a_409_not_a_500(ctx, monkeypatch) -> None:
    """MariaDB 1020 / 1213：另一台设备正在清空同一账号。按过期账回 409，前端会重拉账号。"""
    from sqlalchemy.exc import OperationalError

    from app.services.tarkov import task_dones as dones

    client, _ = ctx

    class _Orig(Exception):
        pass

    def _boom(*_a, **_k):
        raise OperationalError("SELECT ...", {}, _Orig(1020, "Record has changed since last read"))

    monkeypatch.setattr(dones, "clear_progress", _boom)
    res = client.post(f"{BASE}/clear", params={"game_mode": "pvp"})
    assert res.status_code == 409

    def _other(*_a, **_k):
        raise OperationalError("SELECT ...", {}, _Orig(2006, "MySQL server has gone away"))

    monkeypatch.setattr(dones, "clear_progress", _other)
    with pytest.raises(OperationalError):
        client.post(f"{BASE}/clear", params={"game_mode": "pvp"})


def test_task_dones_write_endpoints_are_rate_limited(ctx, monkeypatch) -> None:
    client, _ = ctx
    hits: list[tuple[str, int, int]] = []
    from app.api.guides import tarkov as tarkov_api_mod

    def spy_hit(user, kind: str, *, limit: int, window_sec: int) -> None:
        hits.append((kind, limit, window_sec))

    monkeypatch.setattr(tarkov_api_mod, "_hit_owns_write", spy_hit)
    pvp = {"game_mode": "pvp"}
    assert (
        client.put(BASE, params=pvp, json={**_version(client), "task_ids": ["t1"], "replace": False}).status_code == 200
    )
    assert client.put(f"{BASE}/profile", params=pvp, json={"profile_id": "p1"}).status_code == 200
    assert client.put(f"{BASE}/t2", params=_confirmation(client)).status_code == 200
    assert client.delete(f"{BASE}/t2", params=_confirmation(client)).status_code == 200
    assert client.put(f"{BASE}/t1/objectives/o1", params=_confirmation(client)).status_code == 200
    assert client.delete(f"{BASE}/t1/objectives/o1", params=_confirmation(client)).status_code == 200
    assert client.post(f"{BASE}/clear", params=_confirmation(client)).status_code == 200
    epoch = _epoch(client)
    assert (
        client.post(
            f"{BASE}/reset",
            params=pvp,
            json={
                "reset_at": "2026-01-01 00:00:00",
                "profile_id": "p1",
                "reason": "clear",
                "expect_epoch": epoch,
                "task_ids": [],
                "started_ids": [],
                "failed_ids": [],
                "objective_dones": [],
            },
        ).status_code
        == 200
    )
    epoch = _epoch(client)
    assert client.post(f"{BASE}/reset/release", params={**pvp, "expect_epoch": epoch}).status_code == 200
    assert [kind for kind, _lim, _win in hits] == [
        "task-dones-write",
        "task-dones-profile",
        "task-dones-item",
        "task-dones-item",
        "task-dones-obj",
        "task-dones-obj",
        "task-dones-clear",
        "task-dones-reset",
        "task-dones-reset",
    ]


@pytest.mark.parametrize("late", [False, True], ids=["normal", "late"])
def test_same_epoch_command_order(ctx, late):
    client, sessions = ctx
    mode = {"game_mode": "pvp"}
    initial = _version(client)
    old = {"task_ids": ["q"], "started_ids": [], "failed_ids": [], **initial}
    if not late:
        assert client.put(BASE, params=mode, json=old).status_code == 200
    removed = client.delete(f"{BASE}/q", params=_confirmation(client))
    assert removed.status_code == 200
    new = {"task_ids": [], "started_ids": ["q"], "failed_ids": [], **_version(client)}
    assert client.put(BASE, params=mode, json=new).status_code == 200
    if late:
        assert client.put(BASE, params=mode, json=old).status_code == 409
    data = client.get(BASE, params=mode).json()
    with sessions() as db:
        done = list(db.scalars(select(TarkovUserTaskDone.task_id)))
        started = list(db.scalars(select(TarkovUserTaskStarted.task_id)))
    assert data["reset_epoch"] == initial["expect_epoch"]
    assert (data["task_ids"], data["started_ids"]) == (done, started) == ([], ["q"])


@pytest.mark.parametrize(
    "method,path",
    [("put", ""), ("put", "/q"), ("delete", "/q"), ("put", "/q/objectives/o"), ("delete", "/q/objectives/o")],
)
def test_all_task_commands_require_read_version_and_reject_replay(ctx, method, path):
    client, _ = ctx
    version = _version(client)

    def send(params):
        if not path:
            return client.put(BASE, json={"task_ids": ["q"], **params})
        return client.request(method, BASE + path, params=params)

    for missing in version:
        rejected = send({k: v for k, v in version.items() if k != missing})
        assert rejected.status_code == 409 and "升级" in rejected.json()["detail"]
    winner = send(version)
    assert winner.status_code == 200
    assert winner.json()["ledger_revision"] != version["expect_revision"]
    assert send(version).status_code == 409
    assert client.get(BASE).json() == winner.json()


def test_stale_delete_and_log_merge_preserve_current_task_and_omitted_objectives(ctx):
    client, _ = ctx
    start = _confirmation(client)
    assert client.put(f"{BASE}/q/objectives/o", params=start).status_code == 200
    task = client.put(BASE, json={**_version(client), "task_ids": ["q"]}).json()
    assert task["objective_dones"] == [{"task_id": "q", "objective_id": "o"}]
    assert client.delete(f"{BASE}/q", params=start).status_code == 409
    before_cancel = _version(client)
    cancelled = client.delete(f"{BASE}/q", params=_confirmation(client)).json()
    assert cancelled["cleared"][0]["task_id"] == "q"
    assert client.put(BASE, json={**before_cancel, "task_ids": ["q"]}).status_code == 409
    assert client.get(BASE).json() == cancelled
    assert (
        client.put(BASE, json={**_version(client), "task_ids": ["other"]}).json()["objective_dones"]
        == task["objective_dones"]
    )


def test_old_epoch_rejected_even_with_fresh_revision_and_mode(ctx):
    client, _ = ctx
    initial = _version(client)
    assert client.put(BASE, params={"game_mode": "pve"}, json=initial).status_code == 409
    assert client.post(f"{BASE}/clear", params=_confirmation(client)).status_code == 200
    assert client.put(BASE, json={**_version(client), "expect_epoch": 0, "task_ids": ["old"]}).status_code == 409
    assert client.get(BASE).json()["task_ids"] == []


def test_ledger_aba_cannot_reuse_first_revision(ctx):
    client, _ = ctx
    first = _confirmation(client)
    assert client.put(f"{BASE}/q/objectives/o", params=first).status_code == 200
    assert client.delete(f"{BASE}/q/objectives/o", params=_confirmation(client)).status_code == 200
    assert client.get(BASE).json()["objective_dones"] == []
    assert client.put(f"{BASE}/q", params=first).status_code == 409


def test_failed_command_rolls_back_revision_and_progress(ctx, monkeypatch):
    from app.services.tarkov import task_dones

    client, _ = ctx
    old = client.get(BASE).json()
    original = task_dones.write_progress

    def fail(*args, **kwargs):
        original(*args, **kwargs)
        raise task_dones.TarkovTaskDonesError("模拟写入失败")

    monkeypatch.setattr(task_dones, "write_progress", fail)
    assert client.put(BASE, json={**_version(client), "task_ids": ["q"]}).status_code == 400
    assert client.get(BASE).json() == old


def test_atomic_remove_ids_in_put_marks_cleared_and_keeps_explicit_task_ids(ctx) -> None:
    client, _ = ctx
    pvp = {"game_mode": "pvp"}
    assert client.put(f"{BASE}/q", params=_confirmation(client)).status_code == 200
    assert client.put(f"{BASE}/keep", params=_confirmation(client)).status_code == 200
    before = _version(client)
    res = client.put(
        BASE,
        params=pvp,
        json={
            **before,
            "task_ids": ["keep"],
            "started_ids": ["q"],
            "failed_ids": [],
            "remove_ids": ["q", "keep"],
            "replace": False,
        },
    )
    assert res.status_code == 200
    data = res.json()
    assert data["task_ids"] == ["keep"]
    assert data["started_ids"] == ["q"]
    assert [row["task_id"] for row in data["cleared"]] == ["q"]
    assert data["ledger_revision"] != before["expect_revision"]


def test_atomic_reopen_and_remove_objective_is_all_or_nothing(ctx, monkeypatch) -> None:
    from app.services.tarkov import task_dones

    client, _ = ctx
    pvp = {"game_mode": "pvp"}
    assert (
        client.put(
            BASE,
            params=pvp,
            json={
                **_version(client),
                "task_ids": ["q"],
                "objective_dones": [
                    {"task_id": "q", "objective_id": "o1"},
                    {"task_id": "q", "objective_id": "o2"},
                ],
            },
        ).status_code
        == 200
    )
    before = client.get(BASE, params=pvp).json()
    payload = {
        "expect_epoch": before["reset_epoch"],
        "expect_revision": before["ledger_revision"],
        "task_ids": [],
        "remove_ids": ["q"],
        "remove_objectives": [{"task_id": "q", "objective_id": "o1"}],
        "replace": False,
    }
    original = task_dones.write_progress

    def fail_midway(*args, **kwargs):
        original(*args, **kwargs)
        raise task_dones.TarkovTaskDonesError("模拟中途失败")

    monkeypatch.setattr(task_dones, "write_progress", fail_midway)
    assert client.put(BASE, params=pvp, json=payload).status_code == 400
    assert client.get(BASE, params=pvp).json() == before

    monkeypatch.setattr(task_dones, "write_progress", original)
    ok = client.put(BASE, params=pvp, json=payload)
    assert ok.status_code == 200
    after = ok.json()
    assert after["task_ids"] == []
    assert after["objective_dones"] == [{"task_id": "q", "objective_id": "o2"}]
    assert [row["task_id"] for row in after["cleared"]] == ["q"]
    assert after["ledger_revision"] != before["ledger_revision"]


def test_profile_write_enforces_expect_epoch_when_supplied(ctx) -> None:
    client, _ = ctx
    pvp = {"game_mode": "pvp"}
    assert client.put(f"{BASE}/profile", params=pvp, json={"profile_id": "p1", "expect_epoch": 0}).status_code == 200
    assert client.post(f"{BASE}/clear", params=_confirmation(client)).status_code == 200
    assert _epoch(client) == 1
    stale = client.put(f"{BASE}/profile", params=pvp, json={"profile_id": "stale-p", "expect_epoch": 0})
    assert stale.status_code == 409
    assert client.get(BASE, params=pvp).json()["reset_profile_id"] == "p1"
    # 省略 expect_epoch 仍保持向后兼容
    assert client.put(f"{BASE}/profile", params=pvp, json={"profile_id": "compat"}).status_code == 200
    assert client.get(BASE, params=pvp).json()["reset_profile_id"] == "compat"
    assert client.put(f"{BASE}/profile", params=pvp, json={"profile_id": "p2", "expect_epoch": 1}).status_code == 200
    assert client.get(BASE, params=pvp).json()["reset_profile_id"] == "p2"


def test_rf067_api_preserves_unknown_ids_and_diagnoses_direct_mutex(ctx, monkeypatch) -> None:
    from app.api.guides import tarkov_progress
    from app.services.tarkov import tasks as tasks_svc
    from app.services.tarkov import upstream as upstream_svc
    from app.services.tarkov.game_mode import game_mode_scope

    client, SessionLocal = ctx
    pvp = {"game_mode": "pvp"}
    tasks_svc._parsed_cache.clear()

    with SessionLocal() as db, game_mode_scope("pvp"):
        upstream_svc.persist_raw(
            db,
            "tasks",
            {
                "tasks": {
                    "price1": {
                        "id": "price1",
                        "name": "独立的代价",
                        "trader": "btr",
                        "failConditions": [{"type": "taskStatus", "task": "choose", "status": ["complete"]}],
                    },
                    "price2": {
                        "id": "price2",
                        "name": "独立的代价",
                        "trader": "btr",
                        "failConditions": [{"type": "taskStatus", "task": "choose", "status": ["complete"]}],
                    },
                    "choose": {
                        "id": "choose",
                        "name": "识时务者为俊杰",
                        "trader": "btr",
                        "failConditions": [{"type": "taskStatus", "task": "price1", "status": ["complete"]}],
                    },
                }
            },
            source="test",
            note="rf067",
            commit=True,
        )

    # Without blocking or deleting unknown/out-of-order IDs, writes succeed cleanly.
    res = client.put(
        BASE,
        params=pvp,
        json={**_version(client), "task_ids": ["price1", "price2", "legacy-disabled"], "replace": False},
    )
    assert res.status_code == 200
    assert res.json()["task_ids"] == ["price1", "price2"]
    with SessionLocal() as db:
        assert "legacy-disabled" in [r.task_id for r in db.query(TarkovUserTaskDone).all()]
        mutex_idx = tarkov_progress._catalog_mutex_index(db)
        assert mutex_idx is not None
        assert tarkov_progress.task_dones_svc.diagnose_mutex_conflicts(["price1", "price2"], mutex_idx) == []

    # Direct conflict with choose is diagnosed without breaking existing clients.
    res2 = client.put(
        BASE,
        params=pvp,
        json={**_version(client), "task_ids": ["choose"], "replace": False},
    )
    assert res2.status_code == 200
    assert set(res2.json()["task_ids"]) == {"price1", "price2", "choose"}
    with SessionLocal() as db:
        mutex_idx = tarkov_progress._catalog_mutex_index(db)
        assert tarkov_progress.task_dones_svc.diagnose_mutex_conflicts(res2.json()["task_ids"], mutex_idx) == [
            {"task_id": "choose", "conflicting_task_id": "price1"},
            {"task_id": "choose", "conflicting_task_id": "price2"},
        ]

    # When catalog raw is absent, _catalog_mutex_index returns None without syncing.
    monkeypatch.setattr(tarkov_progress.tasks_svc, "get_tasks_raw", lambda _db: None)
    with SessionLocal() as db:
        assert tarkov_progress._catalog_mutex_index(db) is None
