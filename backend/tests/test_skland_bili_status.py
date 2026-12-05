"""B服 query_role_today：records 空不得误判未签；签到只信 POST awards。"""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import app.services.skland.client  # noqa: F401 — 解开 attendance↔client 环依赖
from app.services.checkin.common import STATUS_ERROR, STATUS_UNKNOWN, CheckinResult
from app.services.skland.attendance import (
    _arknights_game_ids,
    checkin_arknights,
    query_role_today,
)
from app.services.skland.awards import arknights_result_needs_awards
from app.services.skland.client import GAME_ARKNIGHTS


def _bili_role(**kwargs: object) -> SimpleNamespace:
    base = dict(
        game_code=GAME_ARKNIGHTS,
        game_name="明日方舟",
        uid="52430798",
        role_name="白衣#0719",
        channel_name="B服",
        channel_master_id="2",
        role_id=None,
        server_id=None,
    )
    base.update(kwargs)
    return SimpleNamespace(**base)


def test_bilibili_empty_records_is_unknown_not_pending() -> None:
    role = _bili_role()
    empty = {"code": 0, "data": {"records": [], "calendar": [{"done": False}]}}

    with patch(
        "app.services.skland.attendance._attendance_get",
        return_value=empty,
    ):
        result = query_role_today(SimpleNamespace(), role)  # type: ignore[arg-type]

    assert result.status == STATUS_UNKNOWN
    assert "领取记录" in (result.message or "")


def test_bilibili_checkin_ok_trusts_post_awards_only() -> None:
    """B 服签到成功：gameId=channelMasterId，奖励来自 POST data.awards。"""
    role = _bili_role()
    post_resp = {
        "code": 0,
        "message": "OK",
        "data": {
            "awards": [
                {
                    "resource": {
                        "id": "4003",
                        "type": "DIAMOND_SHD",
                        "name": "合成玉",
                    },
                    "count": 80,
                }
            ]
        },
    }
    fetch_mock = MagicMock(return_value=("不应调用", []))

    with (
        patch(
            "app.services.skland.attendance._signed_headers",
            return_value={},
        ),
        patch(
            "app.services.skland.attendance._http_json",
            return_value=post_resp,
        ) as http,
        patch(
            "app.services.skland.attendance.fetch_today_awards",
            fetch_mock,
        ),
    ):
        result = checkin_arknights(SimpleNamespace(), role)  # type: ignore[arg-type]

    assert result.status == "ok"
    assert result.awards_text == "合成玉x80"
    assert result.awards and result.awards[0]["name"] == "合成玉"
    assert http.call_args.kwargs["body"]["gameId"] == "2"
    fetch_mock.assert_not_called()


def test_bilibili_already_does_not_fetch_get_awards() -> None:
    """B 服「请勿重复签到」：不 GET 补奖。"""
    role = _bili_role()
    already_resp = {"code": 10001, "message": "请勿重复签到", "data": {}}
    fetch_mock = MagicMock(return_value=("合成玉x80", [{"name": "合成玉"}]))

    with (
        patch(
            "app.services.skland.attendance._signed_headers",
            return_value={},
        ),
        patch(
            "app.services.skland.attendance._http_json",
            return_value=already_resp,
        ),
        patch(
            "app.services.skland.attendance.fetch_today_awards",
            fetch_mock,
        ),
    ):
        result = checkin_arknights(SimpleNamespace(), role)  # type: ignore[arg-type]

    assert result.status == "already"
    assert not result.awards_text
    fetch_mock.assert_not_called()


def test_official_already_still_fetches_get_awards() -> None:
    """官服「已签」无 POST awards 时仍可 GET records 补奖。"""
    role = _bili_role(channel_name="官服", channel_master_id="1")
    already_resp = {"code": 10001, "message": "请勿重复签到", "data": {}}
    fetch_mock = MagicMock(
        return_value=(
            "合成玉x80",
            [{"name": "合成玉", "count": 80, "resource_type": "DIAMOND_SHD"}],
        )
    )

    with (
        patch(
            "app.services.skland.attendance._signed_headers",
            return_value={},
        ),
        patch(
            "app.services.skland.attendance._http_json",
            return_value=already_resp,
        ),
        patch(
            "app.services.skland.attendance.fetch_today_awards",
            fetch_mock,
        ),
    ):
        result = checkin_arknights(SimpleNamespace(), role)  # type: ignore[arg-type]

    assert result.status == "already"
    assert result.awards_text == "合成玉x80"
    fetch_mock.assert_called_once()


def test_bilibili_cached_awards_do_not_force_icon_refresh() -> None:
    bare = CheckinResult(
        game_code="arknights",
        game_name="明日方舟",
        role_uid="1",
        role_name="a",
        channel_name="B服",
        status="already",
        message="合成玉x80",
        awards_text="合成玉x80",
        awards=None,
    )
    assert arknights_result_needs_awards(bare) is False


def test_bilibili_missing_channel_master_id_no_game_id_fallback() -> None:
    """B 服缺 channelMasterId 时不得回退官服 gameId=1。"""
    role = _bili_role(channel_master_id="")
    assert _arknights_game_ids(role) == []


def test_bilibili_checkin_missing_channel_master_id_fails() -> None:
    role = _bili_role(channel_master_id="")
    result = checkin_arknights(SimpleNamespace(), role)  # type: ignore[arg-type]
    assert result.status == STATUS_ERROR
    assert "channelMasterId" in (result.message or "")


def test_unknown_channel_does_not_guess_official_game_id() -> None:
    role = _bili_role(channel_name="", channel_master_id="")
    assert _arknights_game_ids(role) == []
    official = _bili_role(channel_name="官服", channel_master_id="")
    assert _arknights_game_ids(official) == ["1"]


def test_query_role_today_never_marks_missing_params_or_nonzero_code_as_pending() -> None:
    import pytest

    from app.services.skland.client import GAME_ENDFIELD, SklandApiError

    missing_mid = _bili_role(channel_master_id="")
    res = query_role_today(SimpleNamespace(), missing_mid)  # type: ignore[arg-type]
    assert res.status == STATUS_ERROR

    missing_ef = _bili_role(game_code=GAME_ENDFIELD, game_name="终末地", role_id=None, server_id=None)
    res_ef = query_role_today(SimpleNamespace(), missing_ef)  # type: ignore[arg-type]
    assert res_ef.status == STATUS_ERROR

    role = _bili_role()
    with patch(
        "app.services.skland.attendance._attendance_get",
        return_value={"code": 5000, "message": "服务维护中", "data": {}},
    ):
        res_err = query_role_today(SimpleNamespace(), role)  # type: ignore[arg-type]
    assert res_err.status == STATUS_ERROR
    assert "服务维护中" in res_err.message

    with patch(
        "app.services.skland.attendance._attendance_get",
        return_value={"code": 10001, "message": "用户未登录", "data": {}},
    ):
        with pytest.raises(SklandApiError, match="用户未登录"):
            query_role_today(SimpleNamespace(), role)  # type: ignore[arg-type]


def test_fetch_arknights_attendance_raises_on_nonzero_code_and_preserves_cache() -> None:
    import json
    from datetime import datetime

    import pytest
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from app.core.database import Base
    from app.models.member import Member
    from app.models.skland import SklandAttendanceRaw, SklandBind
    from app.services.skland.attendance import fetch_arknights_attendance
    from app.services.skland.checkin import get_arknights_attendance_calendar_for_member
    from app.services.skland.client import SklandApiError, SklandSession

    role = _bili_role()
    with patch(
        "app.services.skland.attendance._attendance_get",
        return_value={"code": 10001, "message": "用户未登录", "data": {}},
    ):
        with pytest.raises(SklandApiError, match="用户未登录"):
            fetch_arknights_attendance(SklandSession(cred="c", sign_token="s"), role)  # type: ignore[arg-type]

    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    db = sessionmaker(bind=engine, autoflush=False)()
    member = Member(id=1, nickname="m1")
    db.add(member)
    db.add(SklandBind(member_id=1, token_enc="enc"))
    valid_raw = {
        "code": 0,
        "data": {
            "calendar": [{"resource": {"name": "合成玉", "type": "DIAMOND_SHD"}, "count": 80, "done": True}],
            "records": [],
        },
    }
    db.add(
        SklandAttendanceRaw(
            member_id=1,
            uid="52430798",
            channel_name="B服",
            role_name="白衣#0719",
            raw_json=json.dumps(valid_raw),
            synced_at=datetime(2026, 1, 1, 8, 0),
        )
    )
    db.commit()

    with (
        patch(
            "app.services.skland.checkin._session_for_bind",
            return_value=SklandSession(cred="c", sign_token="s"),
        ),
        patch(
            "app.services.skland.attendance._attendance_get",
            return_value={"code": 10001, "message": "服务暂不可用", "data": {}},
        ),
    ):
        parsed, _role, _roles, _synced_at, stale = get_arknights_attendance_calendar_for_member(
            db, member, uid="52430798", force=False
        )
    assert stale is True
    assert parsed["total_days"] == 1
    row = db.query(SklandAttendanceRaw).one()
    assert json.loads(row.raw_json)["code"] == 0
    db.close()
