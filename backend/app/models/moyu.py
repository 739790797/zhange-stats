"""摸鱼合集云端游戏存档模型。"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.sqltypes import PortableJSON
from app.core.timeutil import now_naive


class MoyuGameSave(Base):
    """每名用户每款摸鱼游戏一条云端存档记录（localStorage / IndexedDB 快照）。"""

    __tablename__ = "moyu_game_saves"
    __table_args__ = (UniqueConstraint("user_id", "game_id", name="uq_moyu_game_saves_user_game"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", name="fk_moyu_game_saves_user_id", ondelete="CASCADE"),
        nullable=False,
    )
    game_id: Mapped[str] = mapped_column(String(64), nullable=False)
    storage_json: Mapped[dict[str, str]] = mapped_column(PortableJSON, default=dict, nullable=False)
    indexeddb_json: Mapped[dict[str, Any] | None] = mapped_column(PortableJSON, nullable=True)
    save_bytes: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    revision: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now_naive, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=now_naive, onupdate=now_naive, nullable=False
    )
