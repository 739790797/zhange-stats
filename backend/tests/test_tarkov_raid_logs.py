"""本机解析战局摘要落库：去重、更新、丢弃空行。"""

from __future__ import annotations

import pytest
from pydantic import ValidationError
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.api.guides.schemas import TarkovRaidLogsImportOut, TarkovRaidLogsIn, TarkovRaidLogsOut
from app.core.database import Base
from app.core.timeutil import now_naive
from app.models.tarkov import TarkovUserRaidLog
from app.models.user import User, UserRole
from app.services.tarkov import raid_logs as logs


def _session() -> Session:
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, autoflush=False)()


def _user(db: Session) -> User:
    row = User(
        username="a",
        display_name="甲",
        password_hash="x",
        role=UserRole.user,
    )
    db.add(row)
    db.flush()
    return row


def test_dedupe_key_prefers_raid_id() -> None:
    assert logs.raid_dedupe_key("log_a", "PQXKR6", "t", "woods", False) == logs.raid_dedupe_key(
        "log_a", "PQXKR6", "t2", "other", True
    )
    assert logs.raid_dedupe_key("log_a", "", "t1", "woods", True) != logs.raid_dedupe_key(
        "log_a", "", "t1", "woods", False
    )


def test_upsert_inserts_then_updates_same_raid() -> None:
    db = _session()
    user = _user(db)
    now = now_naive()
    first = logs.upsert_raids(
        db,
        user,
        [
            {
                "folder": "log_2026.08.30_20-00-00",
                "raid_id": "pqxkr6",
                "location": "Shoreline",
                "map_id": "shoreline",
                "map_label": "海岸线",
                "raid_mode": "Online",
                "session_mode": "regular",
                "started_at": "2026-08-30 20:10:00.000",
                "ended_at": "",
                "reconnected": False,
                "aborted": False,
            },
            {"folder": "log_x", "raid_id": "", "aborted": True},
        ],
        now=now,
    )
    assert first == {
        "inserted": 1,
        "updated": 0,
        "unchanged": 0,
        "skipped": 1,
        "total": 1,
        "pruned": 0,
        "retained": 1,
        "retention_limit": logs.KEEP_MAX,
        "location_cleared": 0,
        "map_id_cleared": 0,
    }

    again = logs.upsert_raids(
        db,
        user,
        [
            {
                "folder": "log_2026.08.30_20-00-00",
                "raid_id": "PQXKR6",
                "location": "Shoreline",
                "map_id": "shoreline",
                "map_label": "海岸线",
                "raid_mode": "online",
                "session_mode": "regular",
                "started_at": "2026-08-30 20:10:00.000",
                "ended_at": "2026-08-30 20:40:00.000",
                "reconnected": True,
                "aborted": False,
            }
        ],
        now=now,
    )
    assert again["inserted"] == 0
    assert again["updated"] == 1
    row = db.query(TarkovUserRaidLog).one()
    assert row.ended_at == "2026-08-30 20:40:00.000"
    assert row.reconnected is True
    assert row.raid_id == "PQXKR6"


def test_list_raids_filters_map_and_orders() -> None:
    db = _session()
    user = _user(db)
    logs.upsert_raids(
        db,
        user,
        [
            {
                "folder": "a",
                "raid_id": "AAAAAA",
                "map_id": "woods",
                "started_at": "2026-08-30 10:00:00.000",
                "ended_at": "2026-08-30 10:20:00.000",
            },
            {
                "folder": "b",
                "raid_id": "BBBBBB",
                "map_id": "customs",
                "started_at": "2026-08-31 10:00:00.000",
                "aborted": True,
            },
        ],
    )
    woods = logs.list_raids(db, user, map_id="woods")
    assert [row["raid_id"] for row in woods["items"]] == ["AAAAAA"]
    recent = logs.list_raids(db, user, limit=1)
    assert recent["items"][0]["raid_id"] == "BBBBBB"


def _core_counts(result: dict) -> dict:
    assert set(result) == {
        "inserted",
        "updated",
        "unchanged",
        "skipped",
        "total",
        "pruned",
        "retained",
        "retention_limit",
        "location_cleared",
        "map_id_cleared",
    }
    return {k: result[k] for k in ("inserted", "updated", "unchanged", "skipped", "total")}


def _import(db, user, rows, *, replace: bool = False):
    body = TarkovRaidLogsIn(raids=rows, replace=replace)
    result = logs.upsert_raids(
        db,
        user,
        [item.model_dump(exclude_unset=True) for item in body.raids],
        replace=body.replace,
    )
    return _core_counts(TarkovRaidLogsImportOut.model_validate(result).model_dump())


def test_first_valid_summary_wins_even_when_another_one_has_more_fields() -> None:
    with _session() as db:
        user = _user(db)
        first = {"folder": "log_a", "raid_id": "ABC123", "ended_at": "2026-01-01 12:00:04.000"}
        second = dict(first, started_at="2026-01-01 12:00:02.000", raid_mode="online")
        assert _import(db, user, [first, second])["skipped"] == 1
        (saved,) = logs.list_raids(db, user)["items"]
        assert saved["started_at"] == ""


def test_replaying_a_complete_raid_preserves_the_first_summary_and_counts() -> None:
    with _session() as db:
        user = _user(db)
        complete = {
            "folder": "log_a",
            "raid_id": "ABC123",
            "location": "Woods",
            "map_id": "woods",
            "map_label": "森林",
            "raid_mode": "online",
            "started_at": "2026-01-01 12:00:02.000",
            "ended_at": "2026-01-01 12:00:03.000",
        }
        late = dict(complete, started_at="", ended_at="2026-01-01 12:00:04.000", raid_mode="unknown")
        assert _import(db, user, [complete, late]) == {
            "inserted": 1,
            "updated": 0,
            "unchanged": 0,
            "skipped": 1,
            "total": 1,
        }
        assert _import(db, user, [complete]) == {
            "inserted": 0,
            "updated": 0,
            "unchanged": 1,
            "skipped": 0,
            "total": 0,
        }
        (saved,) = logs.list_raids(db, user)["items"]
        assert {key: saved[key] for key in complete} == complete


@pytest.mark.parametrize(
    ("a", "b"),
    [
        *[({"raid_id": "A" * (n - 1) + "X"}, {"raid_id": "A" * (n - 1) + "Y"}) for n in (16, 17, 64)],
        ({"folder": "目录" + "x" * 253 + "a", "raid_id": "ID"}, {"folder": "目录" + "x" * 253 + "b", "raid_id": "ID"}),
        ({"folder": "a|B", "raid_id": "C"}, {"folder": "a", "raid_id": "B|C"}),
        ({"started_at": "s" * 63 + "A"}, {"started_at": "s" * 63 + "B"}),
        ({"started_at": "s", "map_id": "m" * 63 + "a"}, {"started_at": "s", "map_id": "m" * 63 + "b"}),
    ],
)
def test_full_identity_survives_batch_and_later_updates(a, b) -> None:
    with _session() as db:
        user = _user(db)
        assert _import(db, user, [a, b])["inserted"] == 2
        assert _import(db, user, [dict(b, map_label="新")])["updated"] == 1
        rows = db.query(TarkovUserRaidLog).order_by(TarkovUserRaidLog.id).all()
        assert [r.map_label for r in rows] == ["", "新"]
        for row, original in zip(rows, (a, b), strict=True):
            assert all(getattr(row, k) == v for k, v in original.items())


@pytest.mark.parametrize("size", [0, 2, 500])
def test_empty_or_all_invalid(size) -> None:
    with _session() as db:
        assert _import(db, _user(db), [{}] * size) == {
            "inserted": 0,
            "updated": 0,
            "unchanged": 0,
            "skipped": size,
            "total": 0,
        }


def test_mixed_batch_counts_each_input_once() -> None:
    with _session() as db:
        user = _user(db)
        rows = [{"raid_id": str(i)} for i in range(500)]
        assert _import(db, user, rows)["inserted"] == 500
        assert _import(db, user, rows)["unchanged"] == 500
        assert _import(
            db, user, [{}, rows[0], dict(rows[1], aborted=True), {"raid_id": "new"}, {"raid_id": "NEW"}]
        ) == {
            "inserted": 1,
            "updated": 1,
            "unchanged": 1,
            "skipped": 2,
            "total": 2,
        }
        with pytest.raises(ValidationError):
            TarkovRaidLogsIn(raids=rows + [{}])


@pytest.mark.parametrize("field,width", [("folder", 256), ("raid_id", 64)])
def test_overlong_identity_cannot_update_valid_prefix(field, width):
    with _session() as db:
        user = _user(db)
        row = {"raid_id": "id", field: "a" * width}
        assert _import(db, user, [row])["inserted"] == 1
        too_long = {**row, field: row[field] + "x", "map_label": "not saved"}
        with pytest.raises(ValidationError):
            _import(db, user, [too_long])
        assert logs.upsert_raids(db, user, [too_long])["skipped"] == 1
        assert db.query(TarkovUserRaidLog).one().map_label == ""


def test_user_scope_and_expanding_uppercase_do_not_merge_distinct_ids():
    with _session() as db:
        first = _user(db)
        second = User(username="b", display_name="乙", password_hash="x", role=UserRole.user)
        db.add(second)
        db.flush()
        rows = [{"raid_id": "ß" * 63 + suffix} for suffix in ("x", "y")]
        for user in [first, second]:
            assert _import(db, user, rows)["inserted"] == 2
            assert _import(db, user, rows)["unchanged"] == 2
            assert {r["raid_id"] for r in logs.list_raids(db, user)["items"]} == {r["raid_id"] for r in rows}


def test_raid_map_filter_accepts_the_full_imported_map_id():
    from app.main import app

    schema = app.openapi()
    operation = schema["paths"]["/api/guides/tarkov/raid-logs"]["get"]
    param = next(p for p in operation["parameters"] if p["name"] == "map_id")
    query = next(v for v in param["schema"]["anyOf"] if v["type"] == "string")
    assert query["maxLength"] == schema["components"]["schemas"]["TarkovRaidLogIn"]["properties"]["map_id"]["maxLength"]


@pytest.mark.parametrize("field", ["raid_mode", "session_mode"])
@pytest.mark.parametrize("value", [" Online ", "Regular", "A" * 31, "B" * 32, "İ" * 16])
def test_raid_mode_round_trip(field, value):
    with _session() as db:
        user = _user(db)
        row = {"raid_id": "A", field: value}
        assert _import(db, user, [row])["inserted"] == 1
        assert _import(db, user, [row])["unchanged"] == 1
        (saved,) = TarkovRaidLogsOut.model_validate(logs.list_raids(db, user)).items
        assert getattr(saved, field) == value.strip().lower()


@pytest.mark.parametrize("field", ["raid_mode", "session_mode"])
@pytest.mark.parametrize("value", ["A" * 30 + "İB", "İ" * 32, "X" * 33])
def test_oversize_mode_cannot_replace_a_valid_raid(field, value):
    with _session() as db:
        user = _user(db)
        valid = {"raid_id": "A", field: "Online"}
        assert _import(db, user, [valid])["inserted"] == 1
        bad = {**valid, field: value}
        if len(value) > 32:
            with pytest.raises(ValidationError) as exc:
                TarkovRaidLogsIn(raids=[bad])
            assert exc.value.errors()[0]["loc"] == ("raids", 0, field)
            assert logs.upsert_raids(db, user, [bad])["skipped"] == 1
        else:
            result = _import(db, user, [bad, valid, {"raid_id": "B"}])
            assert result == {"inserted": 1, "updated": 0, "unchanged": 1, "skipped": 1, "total": 1}
        saved = TarkovRaidLogsOut.model_validate(logs.list_raids(db, user))
        assert getattr(next(item for item in saved.items if item.raid_id == "A"), field) == "online"


@pytest.mark.parametrize("field", ["raid_mode", "session_mode"])
def test_oversize_historical_mode_reads_as_unknown_without_rewriting_storage(field):
    with _session() as db:
        user = _user(db)
        assert _import(db, user, [{"raid_id": "A"}, {"raid_id": "B", field: "PVE"}])["inserted"] == 2
        row = db.query(TarkovUserRaidLog).filter_by(raid_id="A").one()
        original = "İ".lower() * 32
        setattr(row, field, original)
        db.commit()
        result = TarkovRaidLogsOut.model_validate(logs.list_raids(db, user))
        assert {item.raid_id: getattr(item, field) for item in result.items} == {"A": "", "B": "pve"}
        assert not db.dirty
        db.refresh(row)
        assert getattr(row, field) == original


@pytest.mark.parametrize("query", ["woods", "Woods", " WOODS "])
def test_map_id_saved_lowercase_and_queried_case_insensitively(query):
    with _session() as db:
        user = _user(db)
        assert _import(
            db,
            user,
            [
                {"folder": "a", "raid_id": "R1", "map_id": " Woods ", "started_at": "2026-08-30 10:00:00.000"},
                {"folder": "b", "raid_id": "", "map_id": "WOODS", "started_at": "2026-08-30 11:00:00.000"},
                {"folder": "b", "raid_id": "", "map_id": " woods ", "started_at": "2026-08-30 11:00:00.000"},
                {"folder": "c", "raid_id": "R2", "map_id": " CUSTOMS ", "started_at": "2026-08-30 12:00:00.000"},
            ],
        ) == {"inserted": 3, "updated": 0, "unchanged": 0, "skipped": 1, "total": 3}
        rows = db.query(TarkovUserRaidLog).order_by(TarkovUserRaidLog.id).all()
        assert [r.map_id for r in rows] == ["woods", "woods", "customs"]
        filtered = logs.list_raids(db, user, map_id=query)["items"]
        assert [(r["folder"], r["raid_id"], r["map_id"]) for r in filtered] == [
            ("b", "", "woods"),
            ("a", "R1", "woods"),
        ]
        assert len(logs.list_raids(db, user, map_id="   ")["items"]) == 3


def test_legacy_mixed_case_map_id_matches_without_mutating_storage():
    with _session() as db:
        user = _user(db)
        legacy_with_id = TarkovUserRaidLog(
            user_id=user.id,
            folder="f1",
            raid_id="LEG1",
            map_id="Woods",
            started_at="2026-08-30 10:00:00.000",
            dedupe_key=logs.raid_dedupe_key("f1", "LEG1", "2026-08-30 10:00:00.000", "Woods", False),
        )
        legacy_no_id = TarkovUserRaidLog(
            user_id=user.id,
            folder="f2",
            raid_id="",
            map_id=" Woods ",
            started_at="2026-08-30 11:00:00.000",
            dedupe_key=logs.raid_dedupe_key("f2", "", "2026-08-30 11:00:00.000", " Woods ", False),
        )
        db.add_all([legacy_with_id, legacy_no_id])
        db.commit()
        keys_before = (legacy_with_id.dedupe_key, legacy_no_id.dedupe_key)
        for query in ("woods", "Woods", "  WOODS  "):
            items = logs.list_raids(db, user, map_id=query)["items"]
            assert [item["folder"] for item in items] == ["f2", "f1"]
        assert not db.dirty
        db.refresh(legacy_with_id)
        db.refresh(legacy_no_id)
        assert legacy_with_id.map_id == "Woods"
        assert legacy_no_id.map_id == " Woods "
        assert (legacy_with_id.dedupe_key, legacy_no_id.dedupe_key) == keys_before


@pytest.mark.parametrize("value", ["İ" * 33, "a" * 62 + "İb"])
def test_oversize_lowercased_map_id_is_skipped_without_truncation(value):
    with _session() as db:
        user = _user(db)
        valid = {"folder": "f", "raid_id": "R1", "map_id": "woods"}
        assert _import(db, user, [valid])["inserted"] == 1
        bad = {"folder": "f", "raid_id": "R1", "map_id": value}
        assert _import(db, user, [bad, {"folder": "f", "raid_id": "R2", "map_id": "customs"}]) == {
            "inserted": 1,
            "updated": 0,
            "unchanged": 0,
            "skipped": 1,
            "total": 1,
        }
        items = {item["raid_id"]: item["map_id"] for item in logs.list_raids(db, user)["items"]}
        assert items == {"R1": "woods", "R2": "customs"}


def test_sparse_and_default_reupload_do_not_wipe_existing_summary(monkeypatch):
    from app.api.guides import tarkov_progress

    monkeypatch.setattr(tarkov_progress, "hit_owns_write", lambda *args, **kwargs: None)
    with _session() as db:
        user = _user(db)
        complete = {
            "folder": "log_a",
            "raid_id": "PQXKR6",
            "location": "Shoreline",
            "map_id": "shoreline",
            "map_label": "海岸线",
            "raid_mode": "online",
            "session_mode": "regular",
            "started_at": "2026-08-30 20:10:00.000",
            "ended_at": "2026-08-30 20:40:00.000",
            "reconnected": True,
            "aborted": True,
        }
        res1 = _core_counts(
            tarkov_progress.guides_tarkov_raid_logs_import(
                body=TarkovRaidLogsIn(raids=[complete]), db=db, user=user
            ).model_dump()
        )
        assert res1 == {"inserted": 1, "updated": 0, "unchanged": 0, "skipped": 0, "total": 1}

        sparse_res = _core_counts(
            tarkov_progress.guides_tarkov_raid_logs_import(
                body=TarkovRaidLogsIn(raids=[{"folder": "log_a", "raid_id": "PQXKR6"}]), db=db, user=user
            ).model_dump()
        )
        assert sparse_res == {"inserted": 0, "updated": 0, "unchanged": 1, "skipped": 0, "total": 0}

        defaults_res = _core_counts(
            tarkov_progress.guides_tarkov_raid_logs_import(
                body=TarkovRaidLogsIn(
                    raids=[
                        {
                            "folder": "log_a",
                            "raid_id": "PQXKR6",
                            "location": "",
                            "map_id": "",
                            "map_label": "",
                            "raid_mode": "",
                            "session_mode": "",
                            "started_at": "",
                            "ended_at": "",
                            "reconnected": False,
                            "aborted": False,
                        }
                    ]
                ),
                db=db,
                user=user,
            ).model_dump()
        )
        assert defaults_res == {"inserted": 0, "updated": 0, "unchanged": 1, "skipped": 0, "total": 0}

        (saved,) = logs.list_raids(db, user)["items"]
        assert {key: saved[key] for key in complete} == complete


def test_sparse_to_complete_and_explicit_replace_and_out_of_order_devices(monkeypatch):
    from app.api.guides import tarkov_progress

    monkeypatch.setattr(tarkov_progress, "hit_owns_write", lambda *args, **kwargs: None)
    with _session() as db:
        user = _user(db)
        # 1) 设备 B 先传稀疏记录，再由设备 A 补齐完整记录
        assert _import(db, user, [{"folder": "log_b", "raid_id": "SP1", "location": "Woods", "map_id": "woods"}]) == {
            "inserted": 1,
            "updated": 0,
            "unchanged": 0,
            "skipped": 0,
            "total": 1,
        }
        assert _import(
            db,
            user,
            [
                {
                    "folder": "log_b",
                    "raid_id": "SP1",
                    "map_label": "森林",
                    "ended_at": "2026-08-30 21:00:00.000",
                    "reconnected": True,
                }
            ],
        ) == {"inserted": 0, "updated": 1, "unchanged": 0, "skipped": 0, "total": 1}
        (row,) = logs.list_raids(db, user)["items"]
        assert row["location"] == "Woods"
        assert row["map_id"] == "woods"
        assert row["map_label"] == "森林"
        assert row["ended_at"] == "2026-08-30 21:00:00.000"
        assert row["reconnected"] is True

        # 2) 乱序设备重复传部分默认值不覆盖已有内容
        assert _import(
            db,
            user,
            [{"folder": "log_b", "raid_id": "SP1", "location": "", "reconnected": False, "aborted": False}],
        ) == {"inserted": 0, "updated": 0, "unchanged": 1, "skipped": 0, "total": 0}
        # 3) 显式 replace=True 仅改动请求中明确给出的字段，未给出的字段仍保留
        replaced = _core_counts(
            tarkov_progress.guides_tarkov_raid_logs_import(
                body=TarkovRaidLogsIn(
                    replace=True,
                    raids=[
                        {
                            "folder": "log_b",
                            "raid_id": "SP1",
                            "location": "",
                            "reconnected": False,
                        }
                    ],
                ),
                db=db,
                user=user,
            ).model_dump()
        )
        assert replaced == {"inserted": 0, "updated": 1, "unchanged": 0, "skipped": 0, "total": 1}
        (after,) = logs.list_raids(db, user)["items"]
        assert after["location"] == ""
        assert after["reconnected"] is False
        assert after["map_id"] == "woods"
        assert after["map_label"] == "森林"
        assert after["ended_at"] == "2026-08-30 21:00:00.000"
        # 幂等重放
        assert _import(
            db,
            user,
            [{"folder": "log_b", "raid_id": "SP1", "location": "", "reconnected": False}],
            replace=True,
        ) == {"inserted": 0, "updated": 0, "unchanged": 1, "skipped": 0, "total": 0}


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("PQXKR6", "PQXKR6"),
        ("  pqxkr6  ", "PQXKR6"),
        ("ab12c", "AB12C"),
        ("ab1234c", "AB1234C"),
        ("B|C", "B|C"),
        ("a-12_3", "A-12_3"),
        ("   ", ""),
        (None, ""),
        ("ß" * 63 + "x", "ß" * 63 + "x"),
        ("a" * 65, None),
    ],
)
def test_normalize_raid_id_bounded_alignment(raw, expected):
    assert logs.normalize_raid_id(raw) == expected


# ---- RF-044 (DEC-021 Option C): weak-identity v2w: dedupe key ----


def test_rf044_legacy_v2_keys_unchanged_and_weak_identity_uses_v2w():
    # 有 raid_id 或 started_at 时保持 v2: 公式不变（忽略 ended_at）。
    assert logs.raid_dedupe_key("f", "ABC123", "", "woods", False, ended_at="t1").startswith("v2:")
    assert logs.raid_dedupe_key("f", "ABC123", "", "woods", False, ended_at="t1") == logs.raid_dedupe_key(
        "f", "ABC123", "", "woods", False, ended_at="t2"
    )
    assert logs.raid_dedupe_key("f", "", "2026-01-01 10:00:00.000", "woods", False, ended_at="t1").startswith("v2:")
    assert logs.raid_dedupe_key(
        "f", "", "2026-01-01 10:00:00.000", "woods", False, ended_at="t1"
    ) == logs.raid_dedupe_key("f", "", "2026-01-01 10:00:00.000", "woods", False, ended_at="t2")

    # 既无 raid_id 又无 started_at 时使用 v2w: 并纳入 ended_at。
    w1 = logs.raid_dedupe_key("f", "", "", "woods", False, ended_at="2026-01-01 10:10:00.000")
    w2 = logs.raid_dedupe_key("f", "", "", "woods", False, ended_at="2026-01-01 10:20:00.000")
    assert w1.startswith("v2w:")
    assert w2.startswith("v2w:")
    assert w1 != w2


def test_rf044_weak_identity_contrast_scenarios():
    # 1) 同夹不同 ended_at（单批 + 双批均保留 2 行）
    with _session() as db:
        user = _user(db)
        r1 = {"folder": "log_same", "map_id": "woods", "ended_at": "2026-08-30 10:10:00.000"}
        r2 = {"folder": "log_same", "map_id": "woods", "ended_at": "2026-08-30 10:25:00.000"}
        res_single = logs.upsert_raids(db, user, [r1, r2])
        assert (res_single["inserted"], res_single["skipped"]) == (2, 0)
        # 5) 完全一致重放幂等
        res_replay = logs.upsert_raids(db, user, [r1, r2])
        assert (res_replay["inserted"], res_replay["updated"], res_replay["unchanged"]) == (0, 0, 2)
        items = logs.list_raids(db, user)["items"]
        assert len(items) == 2
        assert all(item["weak_identity"] is True for item in items)

    with _session() as db:
        user = _user(db)
        r1 = {"folder": "log_same", "map_id": "woods", "ended_at": "2026-08-30 10:10:00.000"}
        r2 = {"folder": "log_same", "map_id": "woods", "ended_at": "2026-08-30 10:25:00.000"}
        assert logs.upsert_raids(db, user, [r1])["inserted"] == 1
        assert logs.upsert_raids(db, user, [r2])["inserted"] == 1
        assert len(logs.list_raids(db, user)["items"]) == 2

    # 2) 空 map_id 不同 ended_at
    with _session() as db:
        user = _user(db)
        e1 = {"folder": "log_empty_map", "ended_at": "2026-08-30 11:00:00.000"}
        e2 = {"folder": "log_empty_map", "ended_at": "2026-08-30 11:30:00.000"}
        assert logs.upsert_raids(db, user, [e1, e2])["inserted"] == 2
        assert {r["ended_at"] for r in logs.list_raids(db, user)["items"]} == {e1["ended_at"], e2["ended_at"]}

    # 3) 缺 started_at 后补齐 started_at（v2w: -> v2:，不改写旧行）
    with _session() as db:
        user = _user(db)
        weak = {"folder": "log_fill_start", "map_id": "woods", "ended_at": "2026-08-30 12:20:00.000"}
        filled = {**weak, "started_at": "2026-08-30 12:00:00.000"}
        assert logs.upsert_raids(db, user, [weak])["inserted"] == 1
        assert logs.upsert_raids(db, user, [filled])["inserted"] == 1
        rows = db.query(TarkovUserRaidLog).order_by(TarkovUserRaidLog.id).all()
        assert len(rows) == 2
        assert rows[0].dedupe_key.startswith("v2w:")
        assert rows[1].dedupe_key.startswith("v2:")

    # 4) 弱记录后补齐 raid_id（v2w: -> v2:，不改写旧行）
    with _session() as db:
        user = _user(db)
        weak = {"folder": "log_fill_id", "map_id": "woods", "ended_at": "2026-08-30 13:20:00.000"}
        filled = {**weak, "raid_id": "NEWID1"}
        assert logs.upsert_raids(db, user, [weak])["inserted"] == 1
        assert logs.upsert_raids(db, user, [filled])["inserted"] == 1
        rows = db.query(TarkovUserRaidLog).order_by(TarkovUserRaidLog.id).all()
        assert len(rows) == 2
        assert rows[0].dedupe_key.startswith("v2w:")
        assert rows[1].dedupe_key.startswith("v2:")
        assert logs.list_raids(db, user)["items"][0]["weak_identity"] is True or (
            {i["weak_identity"] for i in logs.list_raids(db, user)["items"]} == {True, False}
        )

    # 6) aborted 翻转区分
    with _session() as db:
        user = _user(db)
        ok_row = {"folder": "log_abort", "map_id": "woods", "ended_at": "2026-08-30 14:00:00.000", "aborted": False}
        aborted_row = {**ok_row, "aborted": True}
        assert logs.upsert_raids(db, user, [ok_row, aborted_row])["inserted"] == 2
        assert {r["aborted"] for r in logs.list_raids(db, user)["items"]} == {False, True}


# ---- RF-045 (TK-API-202): retention pruning observability ----


def test_rf045_prune_1999_2000_2001_boundary_and_empty_batch():
    with _session() as db:
        user = _user(db)
        # 1999 rows in 4 batches of <= 500
        for start in (0, 500, 1000, 1500):
            count = 499 if start == 1500 else 500
            batch = [
                {"raid_id": f"B{start + i:04d}", "started_at": f"2026-01-01 {start + i:06d}"} for i in range(count)
            ]
            res = logs.upsert_raids(db, user, batch)
            assert res["pruned"] == 0
            assert res["retention_limit"] == 2000
            assert res["total"] == count
        assert res["retained"] == 1999

        # +1 -> 2000 (no prune yet)
        res_2000 = logs.upsert_raids(db, user, [{"raid_id": "R2000", "started_at": "2026-01-02 000001"}])
        assert (res_2000["inserted"], res_2000["total"], res_2000["pruned"], res_2000["retained"]) == (1, 1, 0, 2000)

        # +1 -> 2001 (prunes oldest 1)
        res_2001 = logs.upsert_raids(db, user, [{"raid_id": "R2001", "started_at": "2026-01-02 000002"}])
        assert (res_2001["inserted"], res_2001["total"], res_2001["pruned"], res_2001["retained"]) == (1, 1, 1, 2000)
        assert db.query(TarkovUserRaidLog).filter_by(raid_id="B0000").count() == 0

        # Empty / all-invalid batch reports current retained without pruning
        res_empty = logs.upsert_raids(db, user, [{}, {}])
        assert res_empty == {
            "inserted": 0,
            "updated": 0,
            "unchanged": 0,
            "skipped": 2,
            "total": 0,
            "pruned": 0,
            "retained": 2000,
            "retention_limit": 2000,
            "location_cleared": 0,
            "map_id_cleared": 0,
        }


def test_rf045_tie_break_empty_started_at_old_backfill_and_cross_batch(monkeypatch):
    monkeypatch.setattr(logs, "KEEP_MAX", 3)
    with _session() as db:
        user = _user(db)
        # Same timestamp tie-break: higher id retained; empty started_at pruned first.
        res1 = logs.upsert_raids(
            db,
            user,
            [
                {"raid_id": "EMPTY", "started_at": "", "ended_at": "2026-01-01 10:00:00.000"},
                {"raid_id": "TIE1", "started_at": "2026-01-01 10:00:00.000"},
                {"raid_id": "TIE2", "started_at": "2026-01-01 10:00:00.000"},
                {"raid_id": "NEW1", "started_at": "2026-01-01 11:00:00.000"},
            ],
        )
        assert (res1["inserted"], res1["total"], res1["pruned"], res1["retained"], res1["retention_limit"]) == (
            4,
            4,
            1,
            3,
            3,
        )
        assert {r.raid_id for r in db.query(TarkovUserRaidLog).all()} == {"TIE1", "TIE2", "NEW1"}

        # Cross-batch pruning breaks tie by highest id
        res2 = logs.upsert_raids(db, user, [{"raid_id": "NEW2", "started_at": "2026-01-01 12:00:00.000"}])
        assert (res2["inserted"], res2["total"], res2["pruned"], res2["retained"]) == (1, 1, 1, 3)
        assert {r.raid_id for r in db.query(TarkovUserRaidLog).all()} == {"TIE2", "NEW1", "NEW2"}

        # Repeated old backfill: inserted=1, pruned=1, retained stays KEEP_MAX
        old = {"raid_id": "OLD99", "started_at": "2025-01-01 00:00:00.000"}
        bf1 = logs.upsert_raids(db, user, [old])
        bf2 = logs.upsert_raids(db, user, [old])
        assert (bf1["inserted"], bf1["pruned"], bf1["retained"], bf1["total"]) == (1, 1, 3, 1)
        assert (bf2["inserted"], bf2["pruned"], bf2["retained"], bf2["total"]) == (1, 1, 3, 1)
        assert {r.raid_id for r in db.query(TarkovUserRaidLog).all()} == {"TIE2", "NEW1", "NEW2"}


# ---- RF-046 (TK-DATA-193): outbound location / map_id validation ----


@pytest.mark.parametrize(
    ("raw", "expected_value", "expected_reason"),
    [
        ("Shoreline", "Shoreline", None),
        ("Factory (Night)", "Factory (Night)", None),
        ("Streets of Tarkov", "Streets of Tarkov", None),
        ("A" * 128, "A" * 128, None),
        ("A" * 129, "", "too_long"),
        ("../etc/passwd", "", "path_like"),
        ("maps/woods", "", "path_like"),
        ("maps\\woods", "", "path_like"),
        ("Woods\x00", "", "control_char"),
        ("Woods\n", "", "control_char"),
        ("海岸线", "", "invalid_charset"),
        ("Woods, east", "", "invalid_charset"),
        (123, "", "non_string"),
        (["Woods"], "", "non_string"),
        (None, "", None),
    ],
)
def test_rf046_validate_outbound_location(raw, expected_value, expected_reason):
    assert logs.validate_outbound_location(raw) == (expected_value, expected_reason)


@pytest.mark.parametrize(
    ("raw", "expected_value", "expected_reason"),
    [
        ("woods", "woods", None),
        ("  Ground-Zero  ", "ground-zero", None),
        ("m" * 64, "m" * 64, None),
        ("m" * 65, "", "too_long"),
        ("../woods", "", "path_like"),
        ("森林", "", "invalid_charset"),
        ("woods,night", "", "invalid_charset"),
        ("woods\t", "", "control_char"),
        (42, "", "non_string"),
        (None, "", None),
    ],
)
def test_rf046_validate_outbound_map_id(raw, expected_value, expected_reason):
    assert logs.validate_outbound_map_id(raw) == (expected_value, expected_reason)


def test_rf046_mixed_batch_clears_invalid_location_without_dropping_siblings():
    with _session() as db:
        user = _user(db)
        res = logs.upsert_raids(
            db,
            user,
            [
                {
                    "folder": "f",
                    "raid_id": "OK1",
                    "location": "Shoreline",
                    "map_id": "shoreline",
                    "map_label": "海岸线",
                },
                {
                    "folder": "f",
                    "raid_id": "BADLOC",
                    "location": "../etc/passwd",
                    "map_id": "woods",
                    "map_label": "森林",
                },
                {
                    "folder": "f",
                    "raid_id": "LONG129",
                    "location": "X" * 129,
                    "map_id": "customs",
                    "map_label": "海关",
                },
                {
                    "folder": "f",
                    "raid_id": "COMMA",
                    "location": "Woods, east",
                    "map_id": "woods",
                    "map_label": "森林",
                },
                {
                    "folder": "f",
                    "raid_id": "NONSTR",
                    "location": 999,
                    "map_id": "reserve",
                    "map_label": "储备站",
                },
                {
                    "folder": "f",
                    "raid_id": "BADMAP",
                    "location": "Woods",
                    "map_id": "../woods",
                    "map_label": "本地展示名",
                },
                {
                    "folder": "f",
                    "raid_id": "MAP65",
                    "location": "Woods",
                    "map_id": "m" * 65,
                    "map_label": "超长地图",
                },
            ],
        )
        assert res["inserted"] == 6
        assert res["skipped"] == 1  # MAP65 skipped to avoid truncating identity
        assert res["location_cleared"] == 4
        assert res["map_id_cleared"] == 1
        by_id = {row["raid_id"]: row for row in logs.list_raids(db, user)["items"]}
        assert by_id["OK1"]["location"] == "Shoreline"
        assert by_id["BADLOC"]["location"] == ""
        assert by_id["BADLOC"]["map_id"] == "woods"
        assert by_id["BADLOC"]["map_label"] == "森林"
        assert by_id["LONG129"]["location"] == ""
        assert by_id["COMMA"]["location"] == ""
        assert by_id["NONSTR"]["location"] == ""
        assert by_id["BADMAP"]["map_id"] == ""
        assert by_id["BADMAP"]["map_label"] == "本地展示名"
        assert "MAP65" not in by_id

    diag = logs.normalize_raid({"folder": "f", "raid_id": "DIAG1", "location": "../etc/passwd"})
    assert diag is not None
    assert diag["location"] == ""
    assert diag["location_invalid"] is True
    assert diag["location_invalid_reason"] == "path_like"


def test_import_raids_clears_overlong_location_instead_of_422() -> None:
    with _session() as db:
        user = _user(db)
        payload = TarkovRaidLogsIn(raids=[{"folder": "f", "raid_id": "LONG129", "location": "A" * 129}])
        res = logs.import_raids(db, user, [item.model_dump(exclude_unset=True) for item in payload.raids])
        assert res["inserted"] == 1
        assert res["location_cleared"] == 1
        saved = db.query(TarkovUserRaidLog).one()
        assert saved.location == ""
