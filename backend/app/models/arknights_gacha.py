"""Private, normalized Arknights gacha history imported by account owners."""

from datetime import datetime

from sqlalchemy import BigInteger, Boolean, DateTime, ForeignKey, Index, Integer, JSON, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.timeutil import now_naive


class ArknightsGachaProfile(Base):
    __tablename__ = "arknights_gacha_profiles"
    __table_args__ = (UniqueConstraint("user_id", "uid", name="uq_arknights_gacha_profile_user_uid"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    uid: Mapped[str] = mapped_column(String(32), nullable=False)
    role_name: Mapped[str] = mapped_column(String(128), nullable=False, default="")
    channel_name: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=now_naive)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime,
        nullable=False,
        default=now_naive,
        onupdate=now_naive,
    )


class ArknightsGachaPull(Base):
    __tablename__ = "arknights_gacha_pulls"
    __table_args__ = (
        UniqueConstraint("profile_id", "gacha_ts", "position", name="uq_arknights_gacha_pull_identity"),
        Index("ix_arknights_gacha_pull_profile_ts", "profile_id", "gacha_ts"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    profile_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("arknights_gacha_profiles.id", ondelete="CASCADE"), nullable=False
    )
    gacha_ts: Mapped[int] = mapped_column(BigInteger, nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    pool_name: Mapped[str] = mapped_column(String(128), nullable=False)
    operator_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    operator_name: Mapped[str] = mapped_column(String(128), nullable=False)
    rarity: Mapped[int] = mapped_column(Integer, nullable=False)
    is_new: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)


class ArknightsGachaOfficialPull(Base):
    __tablename__ = "arknights_gacha_official_pulls"
    __table_args__ = (
        UniqueConstraint("profile_id", "record_key", name="uq_arknights_gacha_official_key"),
        Index("ix_arknights_gacha_official_profile_ts", "profile_id", "gacha_ts_ms"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    profile_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("arknights_gacha_profiles.id", ondelete="CASCADE"), nullable=False
    )
    record_key: Mapped[str] = mapped_column(String(160), nullable=False)
    gacha_ts_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    pool_id: Mapped[str] = mapped_column(String(64), nullable=False)
    pool_name: Mapped[str] = mapped_column(String(128), nullable=False)
    operator_id: Mapped[str] = mapped_column(String(64), nullable=False)
    operator_name: Mapped[str] = mapped_column(String(128), nullable=False)
    rarity: Mapped[int] = mapped_column(Integer, nullable=False)
    is_new: Mapped[bool] = mapped_column(Boolean, nullable=False)


class ArknightsGachaSyncState(Base):
    __tablename__ = "arknights_gacha_sync_states"

    profile_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("arknights_gacha_profiles.id", ondelete="CASCADE"), primary_key=True
    )
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    next_attempt_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    last_synced_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    progress: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
