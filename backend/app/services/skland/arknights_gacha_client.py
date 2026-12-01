"""Authorized Arknights user-center recruitment history client (CN)."""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal

import httpx

from app.core.http_client import HttpRequestError, http_request

_ACCOUNT = "https://as.hypergryph.com"
_BINDING = "https://binding-api-account-prod.hypergryph.com"
_GAME = "https://ak.hypergryph.com"
_REFERER = f"{_GAME}/user/headhunting"
_PAGE_SIZE = 10
_MAX_RESPONSE_BYTES = 256 * 1024
_IDENTIFIER = re.compile(r"[a-zA-Z0-9_-]{1,64}")

ErrorKind = Literal["retry", "reauth", "not_bound", "limited"]
Cursor = tuple[int, int]


class OfficialGachaError(RuntimeError):
    def __init__(self, kind: ErrorKind, stage: str):
        self.kind = kind
        self.stage = stage
        super().__init__(f"arknights user center: {stage} ({kind})")


@dataclass(frozen=True)
class OfficialGachaRole:
    uid: str
    name: str
    channel_name: str


@dataclass(frozen=True, repr=False)
class OfficialGachaSession:
    role: OfficialGachaRole
    headers: dict[str, str]


@dataclass(frozen=True)
class OfficialGachaPull:
    gacha_ts_ms: int
    position: int
    pool_id: str
    pool_name: str
    operator_id: str
    operator_name: str
    rarity: int
    is_new: bool

    @property
    def cursor(self) -> Cursor:
        return self.gacha_ts_ms, self.position

    @property
    def key(self) -> str:
        return f"{self.gacha_ts_ms}:{self.position}:{self.pool_id}:{self.operator_id}"


@dataclass(frozen=True)
class OfficialGachaPage:
    pulls: list[OfficialGachaPull]
    has_more: bool


def _identifier(value: object) -> str:
    if not isinstance(value, str) or not _IDENTIFIER.fullmatch(value):
        raise ValueError("invalid identifier")
    return value


def _name(value: object) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > 128:
        raise ValueError("invalid name")
    return value.strip()


def _parse_pull(raw: Any) -> OfficialGachaPull:
    timestamp, position, rarity, is_new = raw["gachaTs"], raw["pos"], raw["rarity"], raw["isNew"]
    if isinstance(timestamp, str) and re.fullmatch(r"[0-9]{13}", timestamp):
        timestamp = int(timestamp)
    if (
        type(timestamp) is not int
        or not 1_000_000_000_000 <= timestamp < 4_102_444_800_000
        or type(position) is not int
        or not 0 <= position <= 2_147_483_647
        or type(rarity) is not int
        or not 0 <= rarity <= 5
        or type(is_new) is not bool
    ):
        raise ValueError("invalid recruitment record")
    return OfficialGachaPull(
        timestamp,
        position,
        _identifier(raw["poolId"]),
        _name(raw["poolName"]),
        _identifier(raw["charId"]),
        _name(raw["charName"]),
        rarity + 1,
        is_new,
    )


class OfficialGachaClient:
    def __init__(
        self,
        *,
        before_request: Callable[[], None] | None = None,
        request: Callable[..., httpx.Response] = http_request,
    ):
        self.request = request
        self.before_request = before_request

    def _request(self, stage: str, method: str, url: str, **kwargs) -> tuple[Any, httpx.Cookies]:
        if self.before_request is not None:
            self.before_request()
        try:
            response = self.request(
                method,
                url,
                follow_redirects=False,
                timeout=8,
                connect=4,
                deadline=8,
                max_bytes=_MAX_RESPONSE_BYTES,
                **kwargs,
            )
            status = response.status_code
            if status == 429:
                raise OfficialGachaError("limited", stage)
            if status in (401, 403):
                raise OfficialGachaError("reauth", stage)
            if status >= 500 or response.is_redirect:
                raise OfficialGachaError("retry", stage)
            result = response.json()
        except (HttpRequestError, httpx.RequestError, ValueError) as exc:
            raise OfficialGachaError("retry", stage) from exc
        if not isinstance(result, dict):
            raise OfficialGachaError("retry", stage)
        code = result.get("code", result.get("status"))
        if code == 429:
            raise OfficialGachaError("limited", stage)
        if code != 0 or status != 200:
            reason = result.get("reason")
            if (
                code in (401, 403, 10002)
                or reason in ("MissingCookie", "InvalidToken")
                or (status == 200 and stage == "grant" and type(code) is int)
            ):
                raise OfficialGachaError("reauth", stage)
            raise OfficialGachaError("retry", stage)
        return result.get("data"), response.cookies

    @staticmethod
    def _token(data: object, stage: str) -> str:
        token = data.get("token") if isinstance(data, dict) else None
        if not isinstance(token, str) or not token or not token.isascii() or any(c.isspace() for c in token):
            raise OfficialGachaError("retry", stage)
        return token

    def login(self, account_token: str, uid: str) -> OfficialGachaSession:
        if not account_token:
            raise OfficialGachaError("reauth", "grant")
        data, _ = self._request(
            "grant",
            "POST",
            f"{_ACCOUNT}/user/oauth2/v2/grant",
            json={"token": account_token, "appCode": "be36d44aa36bfb5b", "type": 1},
        )
        oauth = self._token(data, "grant")
        bindings, _ = self._request(
            "bindings",
            "GET",
            f"{_BINDING}/account/binding/v1/binding_list",
            params={"token": oauth, "appCode": "arknights"},
        )
        try:
            role = next(
                (
                    binding
                    for game in bindings["list"]
                    if game["appCode"] == "arknights"
                    for binding in game["bindingList"]
                    if str(binding["uid"]) == uid
                ),
                None,
            )
        except (KeyError, TypeError) as exc:
            raise OfficialGachaError("retry", "bindings") from exc
        if role is None:
            raise OfficialGachaError("not_bound", "bindings")
        role_name = str(role.get("nickName") or role.get("nickname") or uid)[:128]
        channel_name = str(role.get("channelName") or "")[:64]
        if not channel_name:
            channel_name = {"1": "官服", "2": "B服"}.get(str(role.get("channelMasterId")), "")

        data, _ = self._request(
            "role_token",
            "POST",
            f"{_BINDING}/account/binding/v1/u8_token_by_uid",
            json={"token": oauth, "uid": uid},
        )
        role_token = self._token(data, "role_token")
        _, cookies = self._request(
            "role_login",
            "POST",
            f"{_GAME}/user/api/role/login",
            headers={"Referer": _REFERER},
            json={"token": role_token, "source_from": "", "share_type": "", "share_by": ""},
        )
        cookie = cookies.get("ak-user-center")
        if not cookie:
            raise OfficialGachaError("reauth", "role_login")
        return OfficialGachaSession(
            OfficialGachaRole(uid, role_name, channel_name),
            {
                "X-Role-Token": role_token,
                "X-Account-Token": account_token,
                "Cookie": f"ak-user-center={cookie}",
                "Referer": _REFERER,
            },
        )

    def categories(self, session: OfficialGachaSession) -> list[str]:
        data, _ = self._request(
            "categories",
            "GET",
            f"{_GAME}/user/api/inquiry/gacha/cate",
            headers=session.headers,
            params={"uid": session.role.uid},
        )
        try:
            if not isinstance(data, list) or len(data) > 64:
                raise ValueError("invalid categories")
            return list(dict.fromkeys(_identifier(item["id"]) for item in data))
        except (KeyError, TypeError, ValueError) as exc:
            raise OfficialGachaError("retry", "categories") from exc

    def page(self, session: OfficialGachaSession, category: str, cursor: Cursor | None) -> OfficialGachaPage:
        params = {"uid": session.role.uid, "category": category, "size": _PAGE_SIZE}
        if cursor is not None:
            params.update(gachaTs=cursor[0], pos=cursor[1])
        data, _ = self._request(
            "history",
            "GET",
            f"{_GAME}/user/api/inquiry/gacha/history",
            headers=session.headers,
            params=params,
        )
        try:
            if not isinstance(data["list"], list) or len(data["list"]) > _PAGE_SIZE:
                raise ValueError("invalid history list")
            has_more = data["hasMore"]
            pulls = [_parse_pull(raw) for raw in data["list"]]
            if (
                type(has_more) is not bool
                or (has_more and not pulls)
                or any(current.gacha_ts_ms < following.gacha_ts_ms for current, following in zip(pulls, pulls[1:]))
                or (cursor and pulls and pulls[0].gacha_ts_ms > cursor[0])
                or (cursor and has_more and pulls[-1].cursor == cursor)
            ):
                raise ValueError("history cursor did not advance")
        except (KeyError, TypeError, ValueError) as exc:
            raise OfficialGachaError("retry", "history") from exc
        return OfficialGachaPage(pulls, has_more)
