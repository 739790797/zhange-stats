"""塔吉多社区签到：query / list targets / checkin_target / 每日任务 / 商城。"""

from __future__ import annotations

from unittest.mock import MagicMock, patch

import pytest

# 先加载 client，避免 attendance↔client 循环导入
import app.services.taygedo.client  # noqa: F401
from app.services.taygedo.attendance import (
    COMMUNITY_ID,
    LEGACY_APP_COMMUNITY_ID,
    _parse_shop_goods,
    _tasks_extra_text,
    checkin_target,
    ensure_session,
    exchange_shop_goods,
    list_checkin_targets,
    list_recommend_posts,
    list_shop_goods,
    query_app_today,
    query_today_all,
)
from app.services.taygedo.client import (
    GAME_APP,
    GAME_APP_NAME,
    GAME_NTE,
    GAME_NTE_NAME,
    TAYGEDO_APP_VER,
    TaygedoApiError,
    TaygedoCredentials,
    TaygedoRole,
)


def _creds() -> TaygedoCredentials:
    return TaygedoCredentials(
        uid="u100",
        device_id="dev",
        access_token="atok",
        refresh_token="rtok",
    )


def test_query_app_today_pending() -> None:
    with patch("app.services.taygedo.attendance._get_app_sign_state", return_value=False):
        r = query_app_today(_creds())
    assert r.game_code == GAME_APP
    assert r.channel_name == "社区"
    assert r.role_uid == "u100"
    assert r.role_name == "社区账号"
    assert r.status == "pending"
    assert r.awards_text is None


def test_query_app_today_already_with_awards() -> None:
    with (
        patch("app.services.taygedo.attendance._get_app_sign_state", return_value=True),
        patch(
            "app.services.taygedo.attendance._app_signin_awards_from_tasks",
            return_value=("塔塔币+40", [{"name": "塔塔币", "count": 40, "resource_type": "gold"}]),
        ),
        patch(
            "app.services.taygedo.attendance.complete_daily_tasks",
            return_value={
                "text": "每日任务：浏览 5/5(+5) · 点赞 5/5(+5) · 分享 1/1(+20)",
                "all_done": True,
            },
        ) as tasks,
    ):
        r = query_app_today(_creds())
    assert r.status == "already"
    assert r.channel_name == "社区"
    assert r.awards_text == "塔塔币+40"
    assert "获得" in (r.message or "")
    assert r.extra_text and "每日任务" in r.extra_text
    tasks.assert_called_once()


def test_query_app_today_state_unavailable() -> None:
    with patch("app.services.taygedo.attendance._app_signed_today", return_value=None):
        r = query_app_today(_creds())
    assert r.status == "error"
    assert "查询社区签到状态失败" in (r.message or "")


def test_query_app_today_already_if_legacy_community_signed() -> None:
    def _state(_creds, *, community_id=COMMUNITY_ID):
        return True if community_id == LEGACY_APP_COMMUNITY_ID else False

    with (
        patch(
            "app.services.taygedo.attendance._get_app_sign_state",
            side_effect=_state,
        ),
        patch(
            "app.services.taygedo.attendance._app_signin_awards_from_tasks",
            return_value=("塔塔币+40", [{"name": "塔塔币", "count": 40}]),
        ),
        patch(
            "app.services.taygedo.attendance.complete_daily_tasks",
            return_value={"text": "每日任务：浏览 5/5", "all_done": True},
        ),
    ):
        r = query_app_today(_creds())
    assert r.status == "already"


def test_list_checkin_targets_includes_app_first() -> None:
    role = TaygedoRole(
        game_code=GAME_NTE,
        game_name=GAME_NTE_NAME,
        role_id="r1",
        role_name="主角",
    )
    with (
        patch(
            "app.services.taygedo.attendance.ensure_session",
            return_value=_creds(),
        ),
        patch(
            "app.services.taygedo.attendance.list_all_game_roles",
            return_value=[role],
        ),
    ):
        working, targets = list_checkin_targets(_creds())
    assert working.uid == "u100"
    assert targets[0] == (GAME_APP, None)
    assert targets[1] == (GAME_NTE, role)


def test_sort_taygedo_results_community_first() -> None:
    from app.services.checkin.common import CheckinResult
    from app.services.taygedo.attendance import sort_taygedo_results

    rows = [
        CheckinResult(
            game_code=GAME_NTE,
            game_name=GAME_NTE_NAME,
            role_uid="r1",
            role_name="主角",
            channel_name="异环",
            status="already",
            message="ok",
        ),
        CheckinResult(
            game_code=GAME_APP,
            game_name=GAME_APP_NAME,
            role_uid="u100",
            role_name="社区账号",
            channel_name="社区",
            status="pending",
            message="ok",
        ),
    ]
    ordered = sort_taygedo_results(rows)
    assert [r.game_code for r in ordered] == [GAME_APP, GAME_NTE]


def test_app_signin_awards_from_tasks_defaults() -> None:
    from app.services.taygedo.attendance import _app_signin_awards_from_tasks

    with patch(
        "app.services.taygedo.attendance.get_user_tasks",
        return_value={
            "signin_c": {
                "taskKey": "signin_c",
                "completeTimes": 1,
                "limitTimes": 1,
                "goldCoin": 40,
            }
        },
    ):
        text, items = _app_signin_awards_from_tasks(_creds())
    assert text == "塔塔币+40"
    assert items[0]["name"] == "塔塔币"
    assert items[0]["count"] == 40


def test_query_today_all_community_first() -> None:
    role = TaygedoRole(
        game_code=GAME_NTE,
        game_name=GAME_NTE_NAME,
        role_id="r1",
        role_name="主角",
    )
    community = MagicMock(game_code=GAME_APP, role_uid="u100", role_name="社区账号")
    game = MagicMock(game_code=GAME_NTE, role_uid="r1", role_name="主角")
    with (
        patch(
            "app.services.taygedo.attendance.list_checkin_targets",
            return_value=(_creds(), [(GAME_APP, None), (GAME_NTE, role)]),
        ),
        patch(
            "app.services.taygedo.attendance.query_app_today",
            return_value=community,
        ) as q_app,
        patch(
            "app.services.taygedo.attendance.query_game_today",
            return_value=game,
        ) as q_game,
    ):
        _, results = query_today_all(_creds())
    assert [r.game_code for r in results] == [GAME_APP, GAME_NTE]
    assert results[0] is community
    assert results[1] is game
    q_app.assert_called_once()
    q_game.assert_called_once_with(_creds(), role)


def test_checkin_target_app_calls_signin() -> None:
    expected = MagicMock(game_code=GAME_APP, channel_name="社区")
    with patch("app.services.taygedo.attendance.app_signin", return_value=expected) as sign:
        out = checkin_target(_creds(), game_code=GAME_APP, role=None)
    assert out is expected
    sign.assert_called_once()


def test_app_signin_channel_name_is_community() -> None:
    from app.services.taygedo.attendance import app_signin

    with (
        patch(
            "app.services.taygedo.attendance._http",
            return_value=(
                200,
                {"code": 0, "data": {"exp": 10, "goldCoin": 40}},
            ),
        ),
        patch(
            "app.services.taygedo.attendance.complete_daily_tasks",
            return_value={"text": "每日任务：浏览 5/5 · 点赞 5/5 · 分享 1/1"},
        ),
    ):
        r = app_signin(_creds())
    assert r.status == "ok"
    assert r.game_name == GAME_APP_NAME
    assert r.channel_name == "社区"
    assert r.role_uid == "u100"
    assert r.awards_text is not None
    assert "塔塔币+40" in r.awards_text or "经验+10" in r.awards_text
    assert r.extra_text and "每日任务" in r.extra_text


def test_app_signin_posts_current_community_first() -> None:
    from app.services.taygedo.attendance import app_signin

    bodies: list[str] = []

    def _fake_http(method, url, *, headers=None, body=None):
        bodies.append(body or "")
        return 200, {"code": 0, "data": {"exp": 10, "goldCoin": 40}}

    with (
        patch("app.services.taygedo.attendance._http", side_effect=_fake_http),
        patch(
            "app.services.taygedo.attendance.complete_daily_tasks",
            return_value={"text": "每日任务：浏览 5/5 · 点赞 5/5 · 分享 1/1"},
        ),
    ):
        r = app_signin(_creds())
    assert r.status == "ok"
    assert bodies
    assert f"communityId={COMMUNITY_ID}" in bodies[0]
    assert any(f"communityId={LEGACY_APP_COMMUNITY_ID}" in body for body in bodies)


def test_app_signin_falls_back_to_legacy_community() -> None:
    from app.services.taygedo.attendance import app_signin

    def _fake_http(method, url, *, headers=None, body=None):
        text = body or ""
        if f"communityId={COMMUNITY_ID}" in text:
            return 200, {"code": 1, "msg": "社区不存在"}
        return 200, {"code": 0, "data": {"exp": 5, "goldCoin": 20}}

    with (
        patch("app.services.taygedo.attendance._http", side_effect=_fake_http),
        patch(
            "app.services.taygedo.attendance.complete_daily_tasks",
            return_value={"text": "每日任务：浏览 5/5 · 点赞 5/5 · 分享 1/1"},
        ),
    ):
        r = app_signin(_creds())
    assert r.status == "ok"
    assert r.awards_text is not None
    assert "塔塔币+20" in r.awards_text


def test_list_recommend_posts_uses_current_community() -> None:
    captured: dict = {}

    def _fake_http(method, url, *, headers=None, body=None):
        captured["url"] = url
        return 200, {"code": 0, "data": {"posts": []}}

    with patch("app.services.taygedo.attendance._http", side_effect=_fake_http):
        list_recommend_posts(_creds())
    assert f"communityId={COMMUNITY_ID}" in captured["url"]


def test_tasks_extra_text_format() -> None:
    text = _tasks_extra_text(
        browse=3,
        browse_need=5,
        like=5,
        like_need=5,
        share=1,
        share_need=1,
        browse_gold=5,
        like_gold=5,
        share_gold=20,
        gold=40,
        today_get=40,
        today_total=80,
    )
    assert "浏览 3/5(+5)" in text
    assert "点赞 5/5(+5)" in text
    assert "分享 1/1(+20)" in text
    assert "塔塔币+40" in text
    assert "今日 40/80" in text


def test_parse_shop_goods_flexible_fields() -> None:
    item = _parse_shop_goods(
        {
            "id": "g1",
            "name": "测试道具",
            "icon": "https://example.com/a.png",
            "price": 100,
            "exchangeNum": 1,
            "cycleLimit": 2,
            "cycleType": 1,
            "stock": 9,
            "limit": 1,
            "tab": "ht",
            "state": 1,
            "gameId": 1256,
        }
    )
    assert item is not None
    assert item.goods_id == "g1"
    assert item.cover.startswith("https://")
    assert item.price == 100
    assert item.game_id == "1256"
    assert item.stock_limited is True
    assert item.can_exchange is True
    d = item.to_dict()
    assert d["goods_id"] == "g1"
    assert d["can_exchange"] is True


def test_parse_shop_goods_unlimited_stock_not_sold_out() -> None:
    """limit=0 且 stock=0：官方不限库存，仍可兑换。"""
    item = _parse_shop_goods(
        {
            "id": 12,
            "name": "游戏名片",
            "price": 40,
            "exchangeNum": 0,
            "cycleLimit": 1,
            "cycleType": 0,
            "stock": 0,
            "limit": 0,
            "state": 1,
            "gameId": 1289,
        }
    )
    assert item is not None
    assert item.stock_limited is False
    assert item.stock == -1
    assert item.can_exchange is True


def test_parse_shop_goods_zero_game_id_uses_tab() -> None:
    """listGoods 常给 gameId=0，需从 tab 推断（yh→异环 / ht→幻塔）。"""
    yh = _parse_shop_goods(
        {
            "id": 12,
            "name": "游戏名片",
            "price": 40,
            "exchangeNum": 0,
            "cycleLimit": 1,
            "stock": 0,
            "limit": 0,
            "state": 1,
            "tab": "yh",
            "gameId": 0,
        }
    )
    assert yh is not None
    assert yh.game_id == "1289"
    ht = _parse_shop_goods(
        {
            "id": 10,
            "name": "金币*1000",
            "price": 300,
            "exchangeNum": 0,
            "cycleLimit": 1,
            "stock": 0,
            "limit": 0,
            "state": 1,
            "tab": "ht",
            "gameId": 0,
        }
    )
    assert ht is not None
    assert ht.game_id == "1256"


def test_parse_shop_goods_tracked_stock_zero_sold_out() -> None:
    item = _parse_shop_goods(
        {
            "id": 9,
            "name": "墨晶*150",
            "price": 4500,
            "exchangeNum": 0,
            "cycleLimit": 1,
            "cycleType": 1,
            "stock": 0,
            "limit": 1,
            "state": 1,
            "gameId": 1289,
        }
    )
    assert item is not None
    assert item.stock_limited is True
    assert item.stock == 0
    assert item.can_exchange is False


def test_list_shop_goods_parses_payload() -> None:
    payload = {
        "code": 0,
        "data": {
            "goods": [
                {
                    "goodsId": "1001",
                    "goodsName": "幻塔礼包",
                    "cover": "https://cdn/x.png",
                    "price": 200,
                    "exchangeNum": 0,
                    "cycleLimit": 1,
                    "cycleType": 1,
                    "remainStock": 3,
                    "tab": "ht",
                    "state": 1,
                    "gameId": "1256",
                }
            ],
            "tabs": [{"tab": "all", "name": "全部"}, {"tab": "ht", "name": "幻塔"}],
            "more": False,
            "version": 1,
        },
    }
    with patch(
        "app.services.taygedo.attendance._http",
        return_value=(200, payload),
    ):
        items, tabs = list_shop_goods(_creds(), tab="all")
    assert len(items) == 1
    assert items[0].goods_id == "1001"
    assert items[0].name == "幻塔礼包"
    assert items[0].stock == 3
    assert [t["tab"] for t in tabs] == ["all", "ht"]


def test_exchange_shop_goods_uses_app_headers_and_count() -> None:
    """官方兑换需 App 头 + count；纯 H5 会 invalid request。"""
    captured: dict = {}

    def _fake_http(method, url, *, headers=None, body=None):
        captured["method"] = method
        captured["url"] = url
        captured["headers"] = headers or {}
        captured["body"] = body or ""
        return 200, {"code": 0, "data": {"ok": True}}

    with patch("app.services.taygedo.attendance._http", side_effect=_fake_http):
        out = exchange_shop_goods(_creds(), goods_id="12", game_id="1289", role_id="219000995082")
    assert out.get("ok") is True
    assert captured["method"] == "POST"
    assert captured["url"].endswith("/apihub/api/shop/exchange")
    assert captured["headers"].get("Authorization") == "atok"
    assert captured["headers"].get("appversion") == TAYGEDO_APP_VER
    assert captured["headers"].get("platform") == "android"
    assert "ds" in captured["headers"]
    assert "Origin" not in captured["headers"]
    assert "goodsId=12" in captured["body"]
    assert "gameId=1289" in captured["body"]
    assert "roleId=219000995082" in captured["body"]
    assert "count=1" in captured["body"]


def test_ensure_session_refreshes_on_auth_failure() -> None:
    fresh = TaygedoCredentials(
        uid="u100",
        device_id="dev",
        access_token="fresh",
        refresh_token="new-r",
    )
    with (
        patch(
            "app.services.taygedo.attendance._get_app_sign_state",
            side_effect=[TaygedoApiError("过期", code=401), True],
        ),
        patch(
            "app.services.taygedo.attendance.refresh_access_token",
            return_value=fresh,
        ) as refresh,
        patch(
            "app.services.taygedo.attendance.relogin_with_laohu",
            return_value=None,
        ) as relogin,
    ):
        out = ensure_session(_creds())
    refresh.assert_called_once()
    relogin.assert_not_called()
    assert out.access_token == "fresh"


def test_ensure_session_falls_back_to_laohu_after_refresh_fails() -> None:
    recovered = TaygedoCredentials(
        uid="u100",
        device_id="dev",
        access_token="via-laohu",
        refresh_token="r2",
        phone="13800000000",
        laohu_token="ltok",
        laohu_user_id="42",
    )
    with (
        patch(
            "app.services.taygedo.attendance._get_app_sign_state",
            side_effect=[TaygedoApiError("过期", code=401), True],
        ),
        patch(
            "app.services.taygedo.attendance.refresh_access_token",
            side_effect=TaygedoApiError("refreshToken 已失效", code=402),
        ),
        patch(
            "app.services.taygedo.attendance.relogin_with_laohu",
            return_value=recovered,
        ) as relogin,
    ):
        out = ensure_session(
            TaygedoCredentials(
                uid="u100",
                device_id="dev",
                access_token="atok",
                refresh_token="rtok",
                laohu_token="ltok",
                laohu_user_id="42",
            )
        )
    relogin.assert_called_once()
    assert out.access_token == "via-laohu"


def test_ensure_session_raises_when_refresh_and_laohu_fail() -> None:
    with (
        patch(
            "app.services.taygedo.attendance._get_app_sign_state",
            side_effect=TaygedoApiError("过期", code=401),
        ),
        patch(
            "app.services.taygedo.attendance.refresh_access_token",
            side_effect=TaygedoApiError("refreshToken 已失效", code=402),
        ),
        patch(
            "app.services.taygedo.attendance.relogin_with_laohu",
            return_value=None,
        ),
    ):
        with pytest.raises(TaygedoApiError, match="refreshToken"):
            ensure_session(_creds())


@pytest.fixture
def taygedo_db(monkeypatch):
    import json
    from types import SimpleNamespace

    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from app.core import crypto_secret
    from app.core.database import Base
    from app.models.member import Member
    from app.models.taygedo import TaygedoBind

    holder = SimpleNamespace(SECRET_KEY="unit-test-secret-key-0123456789abcdef")
    monkeypatch.setattr(crypto_secret, "get_settings", lambda: holder)
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    db = sessionmaker(bind=engine, autoflush=False)()
    db.add(Member(id=1, nickname="m1"))
    bind = TaygedoBind(
        member_id=1,
        credentials_enc=crypto_secret.encrypt_secret(json.dumps(_creds().to_dict())),
    )
    db.add(bind)
    db.commit()
    yield db, bind
    db.close()


def test_adapter_load_session_persists_rotated_tokens(taygedo_db) -> None:
    from app.services.taygedo.checkin import TaygedoCheckinAdapter, _load_creds

    db, bind = taygedo_db
    fresh = TaygedoCredentials(
        uid="u100",
        device_id="dev",
        access_token="fresh",
        refresh_token="new-r",
        phone="13800001234",
    )
    with patch("app.services.taygedo.attendance.ensure_session", return_value=fresh):
        out = TaygedoCheckinAdapter().load_session(db, bind)

    assert out.creds.access_token == "fresh"
    db.expire_all()
    assert _load_creds(bind).refresh_token == "new-r"
    assert bind.phone_mask == "138****1234"


def test_checkin_probes_session_and_lists_roles_once(taygedo_db) -> None:
    from app.services.checkin.common import CheckinResult
    from app.services.taygedo.checkin import run_checkin_for_bind

    db, bind = taygedo_db
    role = TaygedoRole(game_code=GAME_NTE, game_name=GAME_NTE_NAME, role_id="r1", role_name="主角")

    def result(game_code: str, role_uid: str, status: str) -> CheckinResult:
        return CheckinResult(
            game_code=game_code,
            game_name=game_code,
            role_uid=role_uid,
            role_name="-",
            channel_name="-",
            status=status,
            message=status,
        )

    with (
        patch("app.services.taygedo.attendance.ensure_session", side_effect=lambda c: c) as ensure,
        patch("app.services.taygedo.attendance.list_all_game_roles", return_value=[role]) as list_roles,
        patch(
            "app.services.taygedo.attendance.query_app_today",
            return_value=result(GAME_APP, "u100", "already"),
        ) as app_probe,
        patch(
            "app.services.taygedo.attendance.query_game_today",
            return_value=result(GAME_NTE, "r1", "already"),
        ),
        patch(
            "app.services.taygedo.checkin.checkin_target",
            return_value=result(GAME_APP, "u100", "ok"),
        ) as sign,
    ):
        out = run_checkin_for_bind(db, bind, force=False)

    assert ensure.call_count == 1
    assert list_roles.call_count == 1
    # 社区已签时查询也会跑每日任务；签到本来就会跑，不再先查一遍
    app_probe.assert_not_called()
    sign.assert_called_once()
    assert {(r["game_code"], r["status"]) for r in out["results"]} == {
        (GAME_APP, "ok"),
        (GAME_NTE, "already"),
    }


def test_forced_checkin_signs_every_target_without_probing(taygedo_db) -> None:
    from app.services.checkin.common import CheckinResult
    from app.services.taygedo.checkin import run_checkin_for_bind

    db, bind = taygedo_db
    role = TaygedoRole(game_code=GAME_NTE, game_name=GAME_NTE_NAME, role_id="r1", role_name="主角")

    def sign(creds, *, game_code, role):
        return CheckinResult(
            game_code=game_code,
            game_name=game_code,
            role_uid=role.role_id if role else "u100",
            role_name="-",
            channel_name="-",
            status="already",
            message="already",
        )

    with (
        patch("app.services.taygedo.attendance.ensure_session", side_effect=lambda c: c),
        patch("app.services.taygedo.attendance.list_all_game_roles", return_value=[role]),
        patch("app.services.taygedo.attendance.query_app_today") as app_probe,
        patch("app.services.taygedo.attendance.query_game_today") as game_probe,
        patch("app.services.taygedo.checkin.checkin_target", side_effect=sign) as signer,
    ):
        out = run_checkin_for_bind(db, bind, force=True)

    app_probe.assert_not_called()
    game_probe.assert_not_called()
    assert [c.kwargs["game_code"] for c in signer.call_args_list] == [GAME_APP, GAME_NTE]
    assert len(out["results"]) == 2


def test_query_game_today_returns_unknown_on_empty_state_and_raises_on_auth() -> None:
    from app.services.checkin.common import STATUS_UNKNOWN
    from app.services.taygedo.attendance import query_game_today

    role = TaygedoRole(game_code=GAME_NTE, game_name=GAME_NTE_NAME, role_id="r1", role_name="主角")
    with patch("app.services.taygedo.attendance._http", return_value=(500, {"code": 500, "msg": "服务繁忙"})):
        res = query_game_today(_creds(), role)
    assert res.status == STATUS_UNKNOWN

    with patch("app.services.taygedo.attendance._http", return_value=(401, {"code": 401, "msg": "登录过期"})):
        with pytest.raises(TaygedoApiError):
            query_game_today(_creds(), role)


def test_app_and_game_signin_propagate_auth_failure() -> None:
    from app.services.taygedo.attendance import app_signin, game_signin

    role = TaygedoRole(game_code=GAME_NTE, game_name=GAME_NTE_NAME, role_id="r1", role_name="主角")
    with patch("app.services.taygedo.attendance._http", return_value=(401, {"code": 401, "msg": "token过期"})):
        with pytest.raises(TaygedoApiError):
            app_signin(_creds())
        with pytest.raises(TaygedoApiError):
            game_signin(_creds(), role)


def test_adapter_renews_rotated_session_under_lock_after_midflight_auth_error(taygedo_db) -> None:
    from app.services.checkin.common import CheckinResult
    from app.services.taygedo.checkin import _load_creds, run_checkin_for_bind

    db, bind = taygedo_db
    rotated = TaygedoCredentials(
        uid="u100",
        device_id="dev",
        access_token="fresh-access",
        refresh_token="fresh-refresh",
    )
    seen_tokens: list[str] = []

    def fake_checkin(creds, *, game_code, role):
        seen_tokens.append(creds.access_token)
        if creds.access_token == "atok":
            raise TaygedoApiError("登录已过期", code=401)
        return CheckinResult(
            game_code=game_code,
            game_name=GAME_APP_NAME,
            role_uid=creds.uid,
            role_name="社区账号",
            channel_name="社区",
            status="ok",
            message="签到成功",
        )

    with (
        patch("app.services.taygedo.attendance.ensure_session", side_effect=lambda c: c),
        patch("app.services.taygedo.attendance.list_all_game_roles", return_value=[]),
        patch("app.services.taygedo.checkin.recover_session_tokens", return_value=rotated) as recover,
        patch("app.services.taygedo.checkin.checkin_target", side_effect=fake_checkin),
    ):
        out = run_checkin_for_bind(db, bind, force=True)

    recover.assert_called_once()
    assert seen_tokens == ["atok", "fresh-access"]
    assert out["ok"] is True
    db.expire_all()
    assert _load_creds(bind).refresh_token == "fresh-refresh"
