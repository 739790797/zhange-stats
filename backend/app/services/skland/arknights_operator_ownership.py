"""Private, single-role ownership and training for the Arknights operator catalog."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.timeutil import ensure
from app.models.member import Member
from app.models.skland import SklandBind
from app.schemas.arknights_releases import (
    ArknightsOperatorOwnershipOut,
    ArknightsOperatorProgressOut,
    ArknightsOwnershipRoleOut,
)
from app.services.skland.arknights_box_compare import fetch_member_owned_chars, load_latest_box_snapshot
from app.services.skland.checkin import NO_ARKNIGHTS_BOX_ROLE


class ArknightsOwnershipRoleError(Exception):
    """Requested role is outside this member's synchronized binding list."""


def _roles(payload: dict[str, Any]) -> list[ArknightsOwnershipRoleOut]:
    result: dict[str, ArknightsOwnershipRoleOut] = {}
    raw_roles = payload.get("roles")
    for role in raw_roles if isinstance(raw_roles, list) else []:
        if not isinstance(role, dict) or not (uid := str(role.get("uid") or "").strip()):
            continue
        result.setdefault(
            uid,
            ArknightsOwnershipRoleOut(
                uid=uid, role_name=str(role.get("role_name") or uid), channel_name=str(role.get("channel_name") or "")
            ),
        )
    if not result and (uid := payload.get("uid")):
        # Older snapshots can still identify the data's own role.
        result[uid] = ArknightsOwnershipRoleOut(
            uid=uid, role_name=str(payload.get("role_name") or uid), channel_name=str(payload.get("channel_name") or "")
        )
    return list(result.values())


def _owned(payload: dict[str, Any]) -> dict[str, ArknightsOperatorProgressOut]:
    result = {}
    for char_id, progress in payload["owned"].items():
        if not char_id.startswith("char_") or not isinstance(progress, dict):
            continue
        try:
            result[char_id] = ArknightsOperatorProgressOut.model_validate(progress)
        except ValidationError:
            # A legacy entry can establish ownership even if its training fields are invalid.
            result[char_id] = ArknightsOperatorProgressOut()
    return result


def get_operator_ownership(db: Session, user_id: int, uid: str | None) -> ArknightsOperatorOwnershipOut:
    member = db.scalar(
        select(Member).join(SklandBind, SklandBind.member_id == Member.id).where(Member.user_id == user_id)
    )
    if member is None:
        return ArknightsOperatorOwnershipOut(status="unbound")

    latest = load_latest_box_snapshot(db, member.id, None)
    roles = _roles(latest or {})
    if uid is not None and uid not in {role.uid for role in roles}:
        raise ArknightsOwnershipRoleError()
    selected = uid or (roles[0].uid if roles else None)
    payload = latest if latest and latest["uid"] == selected else None
    if payload is None and selected is not None:
        payload = load_latest_box_snapshot(db, member.id, selected)
    if payload is None:
        # The request can get the first snapshot of this role. Failures here must not fall back to a different UID.
        payload = fetch_member_owned_chars(db, member, uid=selected, force_refresh=True)
        if payload["status"] != "ok":
            status = "no_role" if payload.get("message") == NO_ARKNIGHTS_BOX_ROLE else "unavailable"
            if payload["status"] == "unbound":
                return ArknightsOperatorOwnershipOut(status="unbound")
            return ArknightsOperatorOwnershipOut(status=status, roles=roles, uid=selected)
        roles = _roles(payload)

    synced_at = payload.get("synced_at")
    return ArknightsOperatorOwnershipOut(
        status="ok",
        uid=payload["uid"],
        roles=roles,
        synced_at=ensure(datetime.fromisoformat(synced_at)) if synced_at else None,
        owned=_owned(payload),
    )
