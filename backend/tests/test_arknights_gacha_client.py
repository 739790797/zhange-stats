from __future__ import annotations

import json

import httpx
import pytest

from app.services.skland.arknights_gacha_client import OfficialGachaClient, OfficialGachaError


def _row(ts=1_750_000_000_123, position=2):
    return {
        "gachaTs": str(ts),
        "pos": position,
        "poolId": "test_pool",
        "poolName": "Pool",
        "charId": "char_1",
        "charName": "Operator",
        "rarity": 5,
        "isNew": False,
    }


def _json(data=None, *, headers=None):
    return httpx.Response(200, json={"code": 0, "data": data}, headers=headers)


def _login_response(request: httpx.Request):
    if request.url.host == "as.hypergryph.com":
        assert request.url.path == "/user/oauth2/v2/grant" and request.method == "POST"
        assert json.loads(request.content)["token"] == "account-test-token"
        return _json({"token": "test-grant"})
    if request.url.path.endswith("/binding_list"):
        assert request.url.host == "binding-api-account-prod.hypergryph.com"
        assert request.url.params["token"] == "test-grant"
        return _json({"list": [{"appCode": "arknights", "bindingList": [{"uid": "101", "nickName": "Doctor"}]}]})
    if request.url.path.endswith("/u8_token_by_uid"):
        assert request.url.host == "binding-api-account-prod.hypergryph.com"
        assert json.loads(request.content) == {"uid": "101", "token": "test-grant"}
        return _json({"token": "test-role"})
    if request.url.path == "/user/api/role/login":
        assert request.url.host == "ak.hypergryph.com"
        assert json.loads(request.content)["token"] == "test-role"
        return _json({}, headers={"set-cookie": "ak-user-center=test-cookie; Path=/; Secure; HttpOnly"})
    return None


def _request_with(http):
    def request(method, url, *, connect, deadline, max_bytes, **kwargs):
        assert connect == 4 and deadline == 8 and max_bytes == 256 * 1024
        return http.request(method, url, **kwargs)

    return request


def test_official_roles_and_ten_pull_cursor_contract():
    calls = []

    def fixture(request):
        calls.append(request.url.path)
        login_response = _login_response(request)
        if login_response is not None:
            return login_response
        assert request.url.host == "ak.hypergryph.com"
        assert request.headers["X-Role-Token"] == "test-role"
        assert request.headers["X-Account-Token"] == "account-test-token"
        assert request.headers["Cookie"] == "ak-user-center=test-cookie"
        assert request.url.params["uid"] == "101"
        if request.url.path.endswith("/cate"):
            return _json([{"id": "normal"}])
        assert request.url.path.endswith("/history")
        assert request.url.params["category"] == "normal" and request.url.params["size"] == "10"
        if "gachaTs" in request.url.params:
            assert request.url.params["gachaTs"] == "1750000000123"
            assert request.url.params["pos"] == "2"
            return _json({"list": [_row(1_750_000_000_123, 1)], "hasMore": False})
        return _json({"list": [_row()], "hasMore": True})

    with httpx.Client(transport=httpx.MockTransport(fixture)) as http:
        client = OfficialGachaClient(request=_request_with(http))
        session = client.login("account-test-token", "101")
        assert session.role.name == "Doctor"
        assert client.categories(session) == ["normal"]
        first = client.page(session, "normal", None)
        assert first.has_more and first.pulls[0].rarity == 6
        second = client.page(session, "normal", first.pulls[-1].cursor)
        assert not second.has_more and second.pulls[0].key.endswith(":1:test_pool:char_1")
    assert len(calls) == 7


def test_unbound_role_never_requests_a_role_token():
    calls = []

    def fixture(request):
        calls.append(request.url.path)
        return _login_response(request)

    with httpx.Client(transport=httpx.MockTransport(fixture)) as http:
        with pytest.raises(OfficialGachaError) as raised:
            OfficialGachaClient(request=_request_with(http)).login("account-test-token", "999")
    assert raised.value.kind == "not_bound"
    assert len(calls) == 2


@pytest.mark.parametrize(
    "status,body,kind",
    [
        (429, {"reason": "secret-server-text"}, "limited"),
        (401, {"reason": "secret-server-text"}, "reauth"),
        (200, {"code": 0, "data": {"list": [_row()], "hasMore": True}}, "retry"),
    ],
)
def test_rate_limit_auth_failure_and_stalled_cursor_are_sanitized(status, body, kind):
    def fixture(request):
        return _login_response(request) or httpx.Response(status, json=body)

    with httpx.Client(transport=httpx.MockTransport(fixture)) as http:
        client = OfficialGachaClient(request=_request_with(http))
        session = client.login("account-test-token", "101")
        with pytest.raises(OfficialGachaError) as raised:
            client.page(session, "normal", (1_750_000_000_123, 2))
    assert raised.value.kind == kind
    assert "secret-server-text" not in str(raised.value)
    assert "account-test-token" not in str(raised.value)
