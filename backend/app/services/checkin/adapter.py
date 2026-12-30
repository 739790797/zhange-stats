"""签到平台 Adapter 契约：会话 / 查今日 / 执行签到；HTTP 细节留在 *_attendance。"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Protocol, runtime_checkable

from sqlalchemy.orm import Session

from app.services.checkin.common import CheckinResult
from app.services.checkin.role_prefs import RoleKey


class SkipPolicy(str, Enum):
    """执行签到前是否用今日 logs 跳过。"""

    LOGS_AUTHORITY = "logs_authority"
    ALWAYS_RUN = "always_run"


@dataclass
class CheckinRunOutcome:
    """run_checkins 出口；early_response 非空时编排层只写回 session 就返回，不落签到记录。"""

    session: Any
    results: list[CheckinResult] = field(default_factory=list)
    early_response: dict[str, Any] | None = None


@runtime_checkable
class CheckinPlatformAdapter(Protocol):
    platform: str
    job_key: str
    bind_model: type
    log_model: type
    member_raw_models: tuple[type, ...]
    api_error_cls: type[Exception]
    empty_message: str
    skip_policy: SkipPolicy

    def get_bind(self, db: Session, member_id: int) -> Any | None: ...

    def load_session(self, db: Session, bind: Any) -> Any:
        """解密/登录得到可喂给 attendance 的 session/creds。"""

    def account_key_from_bind(self, db: Session, bind: Any) -> str | None:
        """返回当前凭证的稳定账号身份；未知时返回 None。"""

    def account_key_from_session(self, session: Any) -> str | None:
        """返回已加载会话的稳定账号身份；未知时返回 None。"""

    def save_session(self, db: Session, bind: Any, session: Any) -> None:
        """刷新后的凭证回写；无刷新则 no-op。须容忍期间被重新绑定（不得覆盖新凭证）。"""

    def query_today_all(self, session: Any) -> tuple[Any, list[CheckinResult]]:
        """统一出口：(session, results)。"""

    def run_checkins(
        self,
        session: Any,
        *,
        force: bool,
        role_keys: set[RoleKey] | None,
    ) -> CheckinRunOutcome:
        """含 probe-before-post / 每日任务等平台策略。"""

    def after_checkin(self, db: Session, bind: Any, results: list[CheckinResult]) -> None:
        """签到动作后副作用（invalidate raw 等）；默认 no-op。"""

    def friendly_error(self, message: str) -> str: ...

    def prepare_cached_results(self, results: list[CheckinResult]) -> list[CheckinResult] | None:
        """今日 logs 命中时加工；返回 None 表示放弃缓存、强制回源。"""

    def normalize_results(self, results: list[CheckinResult]) -> list[CheckinResult]:
        """落库前后排序/本地化等。"""

    def enrich_summary(self, summary: str, results: list[CheckinResult]) -> str: ...

    def mark_as_skipped(
        self,
        bind: Any,
        results: list[CheckinResult],
        *,
        force: bool,
        checkin_date: Any,
    ) -> bool:
        """ALWAYS_RUN 等：是否把本次响应标为 skipped（仍已执行上游）。"""

    def reraise_api_error(self, exc: Exception) -> None:
        """换上友好文案后原样 raise（子类型与 code / data 都保留）。"""

    def renew_session_after_auth_error(self, db: Session, bind: Any, exc: Exception) -> bool:
        """上游鉴权失败：作废缓存凭证并返回 True 时，编排层重新 load_session 再试一次。"""


class CheckinAdapterBase:
    """可选基类：为钩子提供默认实现。"""

    skip_policy: SkipPolicy = SkipPolicy.LOGS_AUTHORITY
    # 只按 member_id 存的读库优先 raw（盒子 / 日历等）：解绑时一并删除，换号后不能还展示旧账号
    member_raw_models: tuple[type, ...] = ()

    def save_session(self, db: Session, bind: Any, session: Any) -> None:
        return None

    def account_key_from_bind(self, db: Session, bind: Any) -> str | None:
        return None

    def account_key_from_session(self, session: Any) -> str | None:
        return None

    def after_checkin(self, db: Session, bind: Any, results: list[CheckinResult]) -> None:
        return None

    def prepare_cached_results(self, results: list[CheckinResult]) -> list[CheckinResult] | None:
        return results

    def normalize_results(self, results: list[CheckinResult]) -> list[CheckinResult]:
        return results

    def enrich_summary(self, summary: str, results: list[CheckinResult]) -> str:
        return summary

    def mark_as_skipped(
        self,
        bind: Any,
        results: list[CheckinResult],
        *,
        force: bool,
        checkin_date: Any,
    ) -> bool:
        return False

    def renew_session_after_auth_error(self, db: Session, bind: Any, exc: Exception) -> bool:
        return False

    def reraise_api_error(self, exc: Exception) -> None:
        msg = getattr(exc, "message", None) or str(exc)
        friendly = self.friendly_error(msg)
        if isinstance(exc, self.api_error_cls):
            # 不新建异常：图形验证码 / 极验等子类带的 data 路由层还要用
            exc.message = friendly  # type: ignore[attr-defined]
            exc.args = (friendly, *exc.args[1:])
            raise exc
        raise self.api_error_cls(friendly) from exc
