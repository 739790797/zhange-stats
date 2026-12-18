"""战鸽自走棋数据模型：单局主表与异步 PVP 镜像池。"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.sqltypes import PortableJSON
from app.core.timeutil import now_naive


class AutochessRun(Base):
    """单局主表：记录对局状态、自动续玩存档与结算排行快照。"""

    __tablename__ = "autochess_runs"
    __table_args__ = (
        UniqueConstraint("run_id", name="uq_autochess_runs_run_id"),
        Index("ix_autochess_runs_user_status", "user_id", "status"),
        Index("ix_autochess_runs_leaderboard", "status", "game_version", "score", "finished_at"),
        {"sqlite_autoincrement": True},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    run_id: Mapped[str] = mapped_column(String(64), nullable=False)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    game_version: Mapped[str] = mapped_column(String(16), default="v0.2", nullable=False)
    status: Mapped[str] = mapped_column(String(24), default="active", nullable=False)
    round_reached: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    hp_remaining: Mapped[int] = mapped_column(Integer, default=100, nullable=False)
    cleared: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_endless: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    score: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    final_board_json: Mapped[list[dict[str, Any]] | None] = mapped_column(PortableJSON, nullable=True)
    final_items_json: Mapped[list[str] | None] = mapped_column(PortableJSON, nullable=True)
    final_context_json: Mapped[dict[str, Any] | None] = mapped_column(PortableJSON, nullable=True)
    revision: Mapped[str | None] = mapped_column(String(32), nullable=True)
    active_state_json: Mapped[dict[str, Any] | None] = mapped_column(PortableJSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now_naive, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=now_naive, onupdate=now_naive, nullable=False
    )
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class AutochessSnapshot(Base):
    """异步 PVP 镜像池：按回合与战力匹配真实群友备战阵容。"""

    __tablename__ = "autochess_snapshots"
    __table_args__ = (
        Index("ix_autochess_snapshots_pool_round_power", "pool_version", "round_num", "power_rating"),
        Index("ix_autochess_snapshots_round_power", "round_num", "power_rating"),
        Index("ix_autochess_snapshots_user_id", "user_id"),
        Index("ix_autochess_snapshots_run_id", "run_id"),
        {"sqlite_autoincrement": True},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    # 仅作索引/去重键，故意不建指向 autochess_runs.run_id 的外键：
    # 异步 PVP 镜像池生命周期与单局存档解耦（账号注销随 user_id 级联清理）。
    run_id: Mapped[str] = mapped_column(String(64), nullable=False)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    pool_version: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    round_num: Mapped[int] = mapped_column(Integer, nullable=False)
    power_rating: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    board_json: Mapped[list[dict[str, Any]]] = mapped_column(PortableJSON, nullable=False)
    items_json: Mapped[list[str]] = mapped_column(PortableJSON, nullable=False)
    combat_context_json: Mapped[dict[str, Any] | None] = mapped_column(PortableJSON, nullable=True)
    defender_wins: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    defender_losses: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now_naive, nullable=False)


class AutochessRound(Base):
    """每轮只分配一次；复制战斗数据而不冻结成员昵称和头像。"""

    __tablename__ = "autochess_rounds"

    run_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("autochess_runs.run_id", ondelete="CASCADE"), primary_key=True
    )
    round_num: Mapped[int] = mapped_column(Integer, primary_key=True)
    seed: Mapped[int] = mapped_column(Integer, nullable=False)
    opponent_json: Mapped[dict[str, Any] | None] = mapped_column(PortableJSON, nullable=True)
    published: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    winner: Mapped[str | None] = mapped_column(String(8), nullable=True)
