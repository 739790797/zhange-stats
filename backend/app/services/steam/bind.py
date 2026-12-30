"""Steam 账号绑定：解析标识、拉取资料并校验公开状态。"""

from __future__ import annotations

from dataclasses import asdict

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.models.member import Member
from app.models.play_session import PlaySession
from app.models.presence_segment import PresenceSegment
from app.services.adapters.steam import SteamAdapter, SteamPlayerProfile
from app.services.steam.resolve import resolve_steam_input
from app.services.steam.segments import close_superseded, open_steam_rows

PRIVACY_HINT = (
    "请在 Steam → 个人资料 → 编辑个人资料 → 隐私设置 中，将「我的个人资料」设为公开，并将「游戏详情」设为公开后重试"
)


def lookup_steam_profile(raw_input: str) -> SteamPlayerProfile:
    from app.services.integrations_config import get_steam_api_key

    api_key = get_steam_api_key()
    if not api_key:
        raise RuntimeError("未配置 STEAM_API_KEY，无法验证 Steam 账号")

    steam_id = resolve_steam_input(raw_input, api_key)
    adapter = SteamAdapter(api_key)
    return adapter.fetch_player_profile(steam_id)


def require_public_steam_profile(raw_input: str) -> SteamPlayerProfile:
    profile = lookup_steam_profile(raw_input)
    if not profile.is_public:
        raise ValueError("该 Steam 个人资料未公开，无法获取游戏与在线信息。" + PRIVACY_HINT)
    return profile


def steam_profile_public_dict(profile: SteamPlayerProfile) -> dict:
    data = asdict(profile)
    data["is_public"] = profile.is_public
    data["privacy_label"] = "公开" if profile.is_public else "未公开（私密或仅好友可见）"
    return data


def lock_steam_member(db: Session, member_id: int) -> Member | None:
    """轮询和换绑按相同顺序先锁成员，再动开放段；不能复用取样前的 ORM 快照。"""
    if db.get_bind().dialect.name == "sqlite":
        # SQLite 忽略 FOR UPDATE；在读取绑定前先取得写事务。
        db.execute(
            update(Member)
            .where(Member.id == member_id)
            .values(steam_id=Member.steam_id)
            .execution_options(synchronize_session=False)
        )
    return db.scalar(
        select(Member).where(Member.id == member_id).with_for_update().execution_options(populate_existing=True)
    )


def change_steam_binding(db: Session, member: Member, steam_id: str | None) -> None:
    """由调用方提交；只计入旧账号各段实际观测到的时间，不推算解绑前的空白。"""
    db.flush()  # 同一次资料更新可能已经改过 nickname，刷新前先保留。
    if lock_steam_member(db, member.id) is None:
        raise ValueError("成员不存在")
    if member.steam_id == steam_id:
        return
    for model in (PresenceSegment, PlaySession):
        rows = open_steam_rows(db, model, member.id)
        if rows:
            close_superseded(rows)
            rows[0].ended_at = rows[0].last_seen_at
    member.steam_id = steam_id
