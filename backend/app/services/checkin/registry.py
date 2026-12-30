"""签到平台 Adapter 注册表。"""

from __future__ import annotations

from typing import Any

from sqlalchemy import select, tuple_
from sqlalchemy.orm import Session

from app.services.checkin.adapter import CheckinPlatformAdapter
from app.services.checkin.role_prefs import (
    PLATFORM_EXILIUM,
    PLATFORM_KUJIEQU,
    PLATFORM_MIHOYO,
    PLATFORM_SKLAND,
    PLATFORM_TAYGEDO,
)


def _load_adapters() -> dict[str, CheckinPlatformAdapter]:
    # 延迟导入，避免环依赖（各 *_checkin 已依赖 orchestrator）
    from app.services.exilium.checkin import exilium_adapter
    from app.services.kujiequ.checkin import kujiequ_adapter
    from app.services.mihoyo.checkin import mihoyo_adapter
    from app.services.skland.checkin import skland_adapter
    from app.services.taygedo.checkin import taygedo_adapter

    return {
        PLATFORM_SKLAND: skland_adapter,
        PLATFORM_TAYGEDO: taygedo_adapter,
        PLATFORM_EXILIUM: exilium_adapter,
        PLATFORM_KUJIEQU: kujiequ_adapter,
        PLATFORM_MIHOYO: mihoyo_adapter,
    }


ADAPTERS: dict[str, CheckinPlatformAdapter] | None = None


def get_checkin_adapters() -> dict[str, CheckinPlatformAdapter]:
    global ADAPTERS
    if ADAPTERS is None:
        ADAPTERS = _load_adapters()
    return ADAPTERS


def current_log_scope(db: Session, platform: str, log_model: Any, member_ids: list[int]):
    """任务与调度共用当前绑定的日志范围。按批读取凭证，不把旧账号或未知身份算作当前账号。"""
    if not hasattr(log_model, "account_key"):
        return log_model.member_id.in_(member_ids)
    adapter = get_checkin_adapters()[platform]
    model = adapter.bind_model
    binds = db.scalars(select(model).where(model.member_id.in_(member_ids)))
    identities = [(b.member_id, key) for b in binds if (key := adapter.account_key_from_bind(db, b))]
    return tuple_(log_model.member_id, log_model.account_key).in_(identities)
