"""账号级任务完成：勾选、合并、替换，PVP/PVE 互不影响。"""

from __future__ import annotations

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.core.database import Base
from app.core.timeutil import now_naive
from app.models.user import User, UserRole
from app.services.tarkov import task_dones as dones
from app.services.tarkov.game_mode import game_mode_scope


def _session() -> Session:
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, autoflush=False)()


def _user(db: Session, username: str, display: str) -> User:
    row = User(
        username=username,
        display_name=display,
        password_hash="x",
        role=UserRole.user,
    )
    db.add(row)
    db.flush()
    return row


def test_add_remove_and_reject_blank() -> None:
    db = _session()
    user = _user(db, "a", "甲")
    with game_mode_scope("pvp"):
        ids, added = dones.add_done(db, user, "task-1")
        assert added is True
        assert ids == ["task-1"]
        again, added_again = dones.add_done(db, user, "task-1")
        assert added_again is False
        assert again == ["task-1"]
        left, removed = dones.remove_done(db, user, "task-1")
        assert removed is True
        assert left == []
        with pytest.raises(dones.TarkovTaskDonesError):
            dones.add_done(db, user, "  ")


def test_remove_done_clears_started_and_failed() -> None:
    db = _session()
    user = _user(db, "a", "甲")
    dones.merge_starteds(db, user, ["live"], game_mode="pvp")
    dones.merge_faileds(db, user, ["dead"], game_mode="pvp")
    dones.add_done(db, user, "done", game_mode="pvp")
    _, dropped_live = dones.remove_done(db, user, "live", game_mode="pvp")
    _, dropped_dead = dones.remove_done(db, user, "dead", game_mode="pvp")
    _, dropped_done = dones.remove_done(db, user, "done", game_mode="pvp")
    assert dropped_live is True
    assert dropped_dead is True
    assert dropped_done is True
    done, started, failed = dones.list_progress(db, user.id, game_mode="pvp")
    assert done == []
    assert started == []
    assert failed == []


def test_modes_are_isolated() -> None:
    db = _session()
    user = _user(db, "a", "甲")
    now = now_naive()
    dones.add_done(db, user, "pvp-only", game_mode="pvp", now=now)
    dones.add_done(db, user, "pve-only", game_mode="pve", now=now)
    assert dones.list_task_ids(db, user.id, game_mode="pvp") == ["pvp-only"]
    assert dones.list_task_ids(db, user.id, game_mode="pve") == ["pve-only"]


def test_merge_skips_dupes_and_junk() -> None:
    db = _session()
    user = _user(db, "a", "甲")
    with game_mode_scope("pve"):
        dones.add_done(db, user, "keep")
        ids = dones.merge_dones(db, user, ["keep", "new", "", "new", None, "x" * 80])
        assert ids == ["keep", "new"]


def test_replace_rewrites_the_mode_set() -> None:
    db = _session()
    user = _user(db, "a", "甲")
    dones.merge_dones(db, user, ["a", "b"], game_mode="pvp")
    dones.merge_dones(db, user, ["keep-pve"], game_mode="pve")
    ids = dones.replace_dones(db, user, ["b", "c", ""], game_mode="pvp")
    assert ids == ["b", "c"]
    assert dones.list_task_ids(db, user.id, game_mode="pve") == ["keep-pve"]


def test_merge_progress_keeps_account_rows() -> None:
    db = _session()
    user = _user(db, "a", "甲")
    dones.write_progress(
        db,
        user,
        ["old-done", "shared"],
        ["old-start"],
        replace=True,
        game_mode="pvp",
    )
    done, started, _failed = dones.write_progress(
        db,
        user,
        ["raid-done"],
        ["raid-start"],
        replace=False,
        game_mode="pvp",
    )
    assert done == ["old-done", "shared", "raid-done"]
    assert started == ["old-start", "raid-start"]


def test_started_is_account_ledger_and_done_wins() -> None:
    db = _session()
    user = _user(db, "a", "甲")
    dones.merge_starteds(db, user, ["s1", "s2", "done-later"], game_mode="pvp")
    dones.merge_starteds(db, user, ["pve-s"], game_mode="pve")
    assert dones.list_started_ids(db, user.id, game_mode="pvp") == [
        "done-later",
        "s1",
        "s2",
    ]
    dones.add_done(db, user, "done-later", game_mode="pvp")
    done, started, failed = dones.list_progress(db, user.id, game_mode="pvp")
    assert done == ["done-later"]
    assert started == ["s1", "s2"]
    assert failed == []
    assert dones.list_started_ids(db, user.id, game_mode="pve") == ["pve-s"]


def test_write_progress_replace_and_merge_started() -> None:
    db = _session()
    user = _user(db, "a", "甲")
    done, started, _failed = dones.write_progress(
        db,
        user,
        ["d1"],
        ["s1", "d1"],
        replace=True,
        game_mode="pvp",
    )
    assert done == ["d1"]
    assert started == ["s1"]
    done, started, _failed = dones.write_progress(
        db,
        user,
        ["d2"],
        ["s2"],
        replace=False,
        game_mode="pvp",
    )
    assert done == ["d1", "d2"]
    assert started == ["s1", "s2"]
    done, started, _failed = dones.write_progress(
        db,
        user,
        ["d2"],
        None,
        replace=True,
        game_mode="pvp",
    )
    assert done == ["d2"]
    assert started == ["s1", "s2"]
    done, started, _failed = dones.write_progress(
        db,
        user,
        ["d2"],
        [],
        replace=True,
        game_mode="pvp",
    )
    assert done == ["d2"]
    assert started == []


def test_filter_visible_progress_hides_unknown_keeps_order() -> None:
    done, started, failed = dones.filter_visible_progress(
        ["gone", "keep", "also-gone"],
        ["keep-start", "gone-start"],
        {"keep", "keep-start", "keep-fail"},
        ["keep-fail", "gone-fail"],
    )
    assert done == ["keep"]
    assert started == ["keep-start"]
    assert failed == ["keep-fail"]
    raw_done, raw_started, raw_failed = dones.filter_visible_progress(
        ["gone"],
        ["gone-start"],
        None,
        ["gone-fail"],
    )
    assert raw_done == ["gone"]
    assert raw_started == ["gone-start"]
    assert raw_failed == ["gone-fail"]


def test_objective_dones_merge_replace_and_toggle() -> None:
    db = _session()
    user = _user(db, "a", "甲")
    dones.merge_objective_dones(
        db,
        user,
        [
            {"task_id": "t1", "objective_id": "o1"},
            {"task_id": "t1", "objective_id": "o1"},
            {"task_id": "", "objective_id": "x"},
            {"task_id": "t1", "objective_id": "o2"},
        ],
        game_mode="pvp",
    )
    dones.merge_objective_dones(
        db,
        user,
        [{"task_id": "t9", "objective_id": "pve-o"}],
        game_mode="pve",
    )
    assert dones.list_objective_dones(db, user.id, game_mode="pvp") == [
        {"task_id": "t1", "objective_id": "o1"},
        {"task_id": "t1", "objective_id": "o2"},
    ]
    assert dones.list_objective_dones(db, user.id, game_mode="pve") == [
        {"task_id": "t9", "objective_id": "pve-o"},
    ]
    rows, added = dones.add_objective(db, user, "t1", "o3", game_mode="pvp")
    assert added is True
    assert len(rows) == 3
    _, added_again = dones.add_objective(db, user, "t1", "o3", game_mode="pvp")
    assert added_again is False
    left, removed = dones.remove_objective(db, user, "t1", "o1", game_mode="pvp")
    assert removed is True
    assert left == [
        {"task_id": "t1", "objective_id": "o2"},
        {"task_id": "t1", "objective_id": "o3"},
    ]
    dones.replace_objective_dones(
        db,
        user,
        [{"task_id": "t2", "objective_id": "x"}],
        game_mode="pvp",
    )
    assert dones.list_objective_dones(db, user.id, game_mode="pvp") == [
        {"task_id": "t2", "objective_id": "x"},
    ]
    assert dones.list_objective_dones(db, user.id, game_mode="pve") == [
        {"task_id": "t9", "objective_id": "pve-o"},
    ]


def test_completing_task_fills_catalog_objectives(monkeypatch: pytest.MonkeyPatch) -> None:
    db = _session()
    user = _user(db, "a", "甲")

    def fake_catalog(_db, task_ids):
        return {ident: [f"{ident}-a", f"{ident}-b"] for ident in task_ids if ident}

    monkeypatch.setattr(
        "app.services.tarkov.tasks.catalog_objective_ids",
        fake_catalog,
    )
    dones.add_done(db, user, "quest-1", game_mode="pvp")
    assert dones.list_objective_dones(db, user.id, game_mode="pvp") == [
        {"task_id": "quest-1", "objective_id": "quest-1-a"},
        {"task_id": "quest-1", "objective_id": "quest-1-b"},
    ]
    dones.merge_objective_dones(
        db,
        user,
        [{"task_id": "quest-2", "objective_id": "manual"}],
        game_mode="pvp",
    )
    dones.write_progress(
        db,
        user,
        ["quest-2"],
        None,
        replace=False,
        game_mode="pvp",
        objective_dones=None,
    )
    pairs = {(row["task_id"], row["objective_id"]) for row in dones.list_objective_dones(db, user.id, game_mode="pvp")}
    assert ("quest-1", "quest-1-a") in pairs
    assert ("quest-2", "manual") in pairs
    assert ("quest-2", "quest-2-a") in pairs
    assert ("quest-2", "quest-2-b") in pairs
    dones.write_progress(
        db,
        user,
        ["quest-2"],
        None,
        replace=False,
        game_mode="pvp",
        objective_dones=[{"task_id": "keep", "objective_id": "step"}],
    )
    later = {(row["task_id"], row["objective_id"]) for row in dones.list_objective_dones(db, user.id, game_mode="pvp")}
    assert ("keep", "step") in later
    assert ("quest-2", "manual") in later


def test_write_progress_fill_only_new_done_tasks(monkeypatch: pytest.MonkeyPatch) -> None:
    db = _session()
    user = _user(db, "a", "甲")
    calls: list[list[str]] = []

    def fake_catalog(_db, task_ids):
        idents = [ident for ident in task_ids if ident]
        calls.append(idents)
        return {ident: [f"{ident}-x"] for ident in idents}

    monkeypatch.setattr(
        "app.services.tarkov.tasks.catalog_objective_ids",
        fake_catalog,
    )
    dones.add_done(db, user, "quest-1", game_mode="pvp")
    assert calls == [["quest-1"]]
    dones.write_progress(
        db,
        user,
        ["quest-1", "quest-2"],
        None,
        replace=False,
        game_mode="pvp",
        objective_dones=None,
    )
    assert calls == [["quest-1"], ["quest-2"]]
    pairs = {(row["task_id"], row["objective_id"]) for row in dones.list_objective_dones(db, user.id, game_mode="pvp")}
    assert ("quest-1", "quest-1-x") in pairs
    assert ("quest-2", "quest-2-x") in pairs


def test_write_progress_omitting_objectives_keeps_rows() -> None:
    db = _session()
    user = _user(db, "a", "甲")
    dones.merge_objective_dones(
        db,
        user,
        [{"task_id": "t1", "objective_id": "o1"}],
        game_mode="pvp",
    )
    dones.write_progress(
        db,
        user,
        ["t1"],
        ["s1"],
        replace=True,
        game_mode="pvp",
        objective_dones=None,
    )
    assert dones.list_objective_dones(db, user.id, game_mode="pvp") == [
        {"task_id": "t1", "objective_id": "o1"},
    ]
    dones.write_progress(
        db,
        user,
        ["t1"],
        ["s1"],
        replace=True,
        game_mode="pvp",
        objective_dones=[],
    )
    assert dones.list_objective_dones(db, user.id, game_mode="pvp") == []


def test_replace_empty_objectives_refills_done_tasks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db = _session()
    user = _user(db, "a", "甲")

    def fake_catalog(_db, task_ids):
        return {ident: [f"{ident}-step"] for ident in task_ids if ident}

    monkeypatch.setattr(
        "app.services.tarkov.tasks.catalog_objective_ids",
        fake_catalog,
    )
    dones.merge_objective_dones(
        db,
        user,
        [{"task_id": "old", "objective_id": "kept"}],
        game_mode="pvp",
    )
    dones.write_progress(
        db,
        user,
        ["fresh"],
        [],
        replace=True,
        game_mode="pvp",
        failed_ids=[],
        objective_dones=[],
    )
    assert dones.list_objective_dones(db, user.id, game_mode="pvp") == [
        {"task_id": "fresh", "objective_id": "fresh-step"},
    ]


def test_failed_merge_replace_and_done_wins() -> None:
    db = _session()
    user = _user(db, "a", "甲")
    dones.write_progress(
        db,
        user,
        ["keep-done"],
        ["live"],
        replace=True,
        game_mode="pvp",
        failed_ids=["dead", "keep-done"],
    )
    done, started, failed = dones.list_progress(db, user.id, game_mode="pvp")
    assert done == ["keep-done"]
    assert started == ["live"]
    assert failed == ["dead"]
    dones.write_progress(
        db,
        user,
        [],
        ["revived"],
        replace=False,
        game_mode="pvp",
        failed_ids=["dead", "revived"],
    )
    done, started, failed = dones.list_progress(db, user.id, game_mode="pvp")
    assert "revived" not in started
    assert "dead" in failed
    assert "revived" in failed
    dones.add_done(db, user, "dead", game_mode="pvp")
    done, started, failed = dones.list_progress(db, user.id, game_mode="pvp")
    assert "dead" in done
    assert "dead" not in failed
    dones.write_progress(
        db,
        user,
        ["keep-done", "dead"],
        ["live"],
        replace=True,
        game_mode="pvp",
        failed_ids=["only-fail"],
    )
    done, started, failed = dones.list_progress(db, user.id, game_mode="pvp")
    assert done == ["keep-done", "dead"]
    assert started == ["live"]
    assert failed == ["only-fail"]


def test_task_dones_enforces_per_mode_row_caps(monkeypatch: pytest.MonkeyPatch) -> None:
    db = _session()
    user = _user(db, "cap", "上限")
    monkeypatch.setattr(dones, "MERGE_MAX", 2)
    monkeypatch.setattr(dones, "OBJECTIVE_MERGE_MAX", 2)

    assert dones.merge_dones(db, user, ["a", "b"], game_mode="pvp") == ["a", "b"]
    # 再合并新任务不得突破总量封顶
    assert dones.merge_dones(db, user, ["c"], game_mode="pvp") == ["a", "b"]
    with pytest.raises(dones.TarkovTaskDonesError, match="最多记录"):
        dones.add_done(db, user, "c", game_mode="pvp")

    dones.merge_objective_dones(
        db,
        user,
        [{"task_id": "a", "objective_id": "o1"}, {"task_id": "a", "objective_id": "o2"}],
        game_mode="pvp",
    )
    assert len(dones.merge_objective_dones(db, user, [{"task_id": "a", "objective_id": "o3"}], game_mode="pvp")) == 2
    with pytest.raises(dones.TarkovTaskDonesError, match="最多记录"):
        dones.add_objective(db, user, "a", "o3", game_mode="pvp")


def test_write_progress_atomic_remove_ids_and_precedence() -> None:
    db = _session()
    user = _user(db, "rm", "删除")
    t_clear = now_naive()
    dones.write_progress(
        db,
        user,
        ["done-to-active", "done-keep", "done-only"],
        ["started-only"],
        replace=True,
        game_mode="pvp",
        failed_ids=["failed-only"],
        now=t_clear,
    )
    done, started, failed = dones.write_progress(
        db,
        user,
        ["done-keep", "new-done"],
        ["done-to-active"],
        replace=False,
        game_mode="pvp",
        remove_ids=["done-to-active", "done-keep", "done-only", "started-only", "failed-only"],
        now=t_clear,
    )
    assert done == ["done-keep", "new-done"]
    assert started == ["done-to-active"]
    assert failed == []
    cleared_ids = [row["task_id"] for row in dones.list_cleared(db, user.id, game_mode="pvp")]
    assert cleared_ids == ["done-only", "done-to-active"]


def test_write_progress_atomic_remove_objectives() -> None:
    db = _session()
    user = _user(db, "rmo", "去步骤")
    dones.write_progress(
        db,
        user,
        ["q1"],
        [],
        replace=True,
        game_mode="pvp",
        objective_dones=[
            {"task_id": "q1", "objective_id": "o1"},
            {"task_id": "q1", "objective_id": "o2"},
        ],
    )
    done, started, failed = dones.write_progress(
        db,
        user,
        [],
        None,
        replace=False,
        game_mode="pvp",
        remove_ids=["q1"],
        remove_objectives=[{"task_id": "q1", "objective_id": "o1"}],
    )
    assert (done, started, failed) == ([], [], [])
    assert dones.list_objective_dones(db, user.id, game_mode="pvp") == [
        {"task_id": "q1", "objective_id": "o2"},
    ]
    assert [row["task_id"] for row in dones.list_cleared(db, user.id, game_mode="pvp")] == ["q1"]
    # 若同时显式出现在 objective_dones 与 remove_objectives 中，保留显式写入项
    dones.write_progress(
        db,
        user,
        [],
        None,
        replace=False,
        game_mode="pvp",
        objective_dones=[{"task_id": "q1", "objective_id": "o2"}],
        remove_objectives=[{"task_id": "q1", "objective_id": "o2"}],
    )
    assert dones.list_objective_dones(db, user.id, game_mode="pvp") == [
        {"task_id": "q1", "objective_id": "o2"},
    ]


def test_rf067_diagnose_mutex_conflicts_and_preserve_unknown_or_out_of_order_ids() -> None:
    db = _session()
    user = _user(db, "g", "守卫")
    # Unknown / disabled / out-of-order prereq IDs are preserved without hard-blocking.
    done, started, failed = dones.write_progress(
        db,
        user,
        ["child-without-prereq", "disabled-legacy", "price1", "price2"],
        ["unknown-started"],
        replace=True,
        game_mode="pvp",
    )
    assert set(done) == {"child-without-prereq", "disabled-legacy", "price1", "price2"}
    assert started == ["unknown-started"]
    assert failed == []

    # Hidden-not-deleted with case-insensitive catalog match.
    shown_done, shown_started, shown_failed = dones.filter_visible_progress(
        done,
        started,
        {"CHILD-WITHOUT-PREREQ", "price1", "price2"},
        failed,
    )
    assert shown_done == ["child-without-prereq", "price1", "price2"]
    assert shown_started == []
    assert shown_failed == []
    assert "disabled-legacy" in dones.list_task_ids(db, user.id, game_mode="pvp")

    # Direct mutex diagnostics only flag direct edges, never non-conflicting BTR siblings.
    btr_mutex = {"price1": ["choose"], "price2": ["choose"], "choose": ["price1", "price2"]}
    assert dones.diagnose_mutex_conflicts(done, None) == []
    assert dones.diagnose_mutex_conflicts(done, {}) == []
    assert dones.diagnose_mutex_conflicts(["price1", "price2"], btr_mutex) == []
    assert dones.diagnose_mutex_conflicts(["price1", "choose", "price2"], btr_mutex) == [
        {"task_id": "choose", "conflicting_task_id": "price1"},
        {"task_id": "choose", "conflicting_task_id": "price2"},
    ]


def test_is_contended_recognizes_sqlite_busy_errors() -> None:
    import sqlite3

    from sqlalchemy.exc import OperationalError

    busy = OperationalError("UPDATE ...", {}, sqlite3.OperationalError("database is locked"))
    table_locked = OperationalError("UPDATE ...", {}, sqlite3.OperationalError("database table is locked"))
    other = OperationalError("SELECT ...", {}, sqlite3.OperationalError("no such table: x"))
    assert dones.is_contended(busy) is True
    assert dones.is_contended(table_locked) is True
    assert dones.is_contended(other) is False
