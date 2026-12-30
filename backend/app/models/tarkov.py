from datetime import datetime
from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.sqltypes import LongText
from app.core.timeutil import now_naive


class TarkovCatalogRawMixin:
    """图鉴 raw 同构列：一张上游文件一张表，locale 用 lang。"""

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    mode_id: Mapped[int] = mapped_column(Integer, nullable=False)
    lang: Mapped[str] = mapped_column(String(8), nullable=False, default="")
    source: Mapped[str] = mapped_column(String(64), nullable=False)
    # 整站 dump 动辄几十 MB：默认只读表头，要解码时由 upstream.load_raw_row(with_json=True) 显式带上。
    raw_json: Mapped[str] = mapped_column(LongText, nullable=False, deferred=True)
    # 部分 raw 表在迁移里有 CURRENT_TIMESTAMP 默认、部分没有，只在 Python 侧给值
    synced_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
    )
    note: Mapped[str | None] = mapped_column(Text, nullable=True)


class TarkovItemsRaw(TarkovCatalogRawMixin, Base):
    """json.tarkov.dev items / items_zh。"""

    __tablename__ = "tarkov_items_raws"
    __table_args__ = (UniqueConstraint("mode_id", "lang", name="uq_tarkov_items_raws_mode_lang"),)


class TarkovMapsRaw(TarkovCatalogRawMixin, Base):
    """json.tarkov.dev maps / maps_zh。"""

    __tablename__ = "tarkov_maps_raws"
    __table_args__ = (UniqueConstraint("mode_id", "lang", name="uq_tarkov_maps_raws_mode_lang"),)


class TarkovTasksRaw(TarkovCatalogRawMixin, Base):
    """json.tarkov.dev tasks / tasks_zh。"""

    __tablename__ = "tarkov_tasks_raws"
    __table_args__ = (UniqueConstraint("mode_id", "lang", name="uq_tarkov_tasks_raws_mode_lang"),)


class TarkovTradersRaw(TarkovCatalogRawMixin, Base):
    """json.tarkov.dev traders / traders_zh。"""

    __tablename__ = "tarkov_traders_raws"
    __table_args__ = (UniqueConstraint("mode_id", "lang", name="uq_tarkov_traders_raws_mode_lang"),)


class TarkovHideoutRaw(TarkovCatalogRawMixin, Base):
    """json.tarkov.dev hideout / hideout_zh。"""

    __tablename__ = "tarkov_hideout_raws"
    __table_args__ = (UniqueConstraint("mode_id", "lang", name="uq_tarkov_hideout_raws_mode_lang"),)


class TarkovBartersRaw(TarkovCatalogRawMixin, Base):
    """json.tarkov.dev barters。"""

    __tablename__ = "tarkov_barters_raws"
    __table_args__ = (UniqueConstraint("mode_id", "lang", name="uq_tarkov_barters_raws_mode_lang"),)


class TarkovCraftsRaw(TarkovCatalogRawMixin, Base):
    """json.tarkov.dev crafts。"""

    __tablename__ = "tarkov_crafts_raws"
    __table_args__ = (UniqueConstraint("mode_id", "lang", name="uq_tarkov_crafts_raws_mode_lang"),)


class TarkovAmmo(Base):
    """逃离塔科夫弹药（由 items raw 二次解析的派生读模型）。"""

    __tablename__ = "tarkov_ammo"

    mode_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    item_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    short_name: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    caliber: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    # 上游 properties.ammoType：bullet / buckshot / grenade / flashbang 等
    ammo_type: Mapped[str] = mapped_column(String(32), nullable=False, default="", index=True)
    damage: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    projectile_count: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    penetration: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    armor_damage: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    initial_speed: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    accuracy_modifier: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    recoil_modifier: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    light_bleed_modifier: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    heavy_bleed_modifier: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    tracer: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    tracer_color: Mapped[str] = mapped_column(String(32), nullable=False, default="")
    fragmentation_chance: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    ricochet_chance: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    icon_link: Mapped[str] = mapped_column(String(512), nullable=False, default="")
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
        server_default=text("CURRENT_TIMESTAMP"),
        onupdate=now_naive,
    )


class TarkovGun(Base):
    """逃离塔科夫枪械（由 items raw 二次解析的派生读模型）。"""

    __tablename__ = "tarkov_guns"

    mode_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    item_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    short_name: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    caliber: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    weapon_class: Mapped[str] = mapped_column(String(64), nullable=False, default="", index=True)
    fire_rate: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    ergonomics: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    recoil_vertical: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    recoil_horizontal: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    effective_distance: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    fire_modes_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    default_ammo_id: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    allowed_ammo_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    icon_link: Mapped[str] = mapped_column(String(512), nullable=False, default="")
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
        server_default=text("CURRENT_TIMESTAMP"),
        onupdate=now_naive,
    )


class TarkovRaidRoom(Base):
    """联机大厅房间：登录用户创建；空房删除不留档。"""

    __tablename__ = "tarkov_raid_rooms"
    __table_args__ = (
        # 大厅列表：listed + 当前模式 + 按创建时间倒序翻页。
        Index("ix_tarkov_raid_rooms_lobby", "listed", "game_mode", "created_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    public_id: Mapped[str] = mapped_column(String(16), nullable=False, unique=True)
    title: Mapped[str] = mapped_column(String(40), nullable=False, default="")
    map_slug: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    game_mode: Mapped[str] = mapped_column(String(8), nullable=False, default="pvp")
    listed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    password_hash: Mapped[str | None] = mapped_column(String(255), nullable=True)
    host_user_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    host_display_name: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
    )


class TarkovRaidRoomMember(Base):
    """进过房间的人；离开删行。空桌无成员。"""

    __tablename__ = "tarkov_raid_room_members"

    room_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("tarkov_raid_rooms.id", ondelete="CASCADE"),
        primary_key=True,
    )
    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
        index=True,
    )
    display_name: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    joined_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
    )
    last_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
        server_default=text("CURRENT_TIMESTAMP"),
        index=True,
    )
    started_task_ids_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    task_progress_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class TarkovRaidRoomTaskClaim(Base):
    """房间任务勾选：同一任务多人署名（并集）。"""

    __tablename__ = "tarkov_raid_room_task_claims"

    room_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("tarkov_raid_rooms.id", ondelete="CASCADE"),
        primary_key=True,
    )
    task_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
        index=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
    )


class TarkovUserTaskDone(Base):
    """用户任务完成：按 PVP/PVE 分开勾选，供个人中心任务树。"""

    __tablename__ = "tarkov_user_task_dones"

    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    game_mode: Mapped[str] = mapped_column(String(8), primary_key=True)
    task_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
    )


class TarkovUserTaskFailed(Base):
    """用户任务失败：按 PVP/PVE 分开。永久失败（互斥/不可重开）；可重开失败仍记进行中。"""

    __tablename__ = "tarkov_user_task_faileds"

    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    game_mode: Mapped[str] = mapped_column(String(8), primary_key=True)
    task_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
    )


class TarkovUserTaskStarted(Base):
    """用户任务进行中：按 PVP/PVE 分开，与完成集合一起构成账号进度账。"""

    __tablename__ = "tarkov_user_task_starteds"

    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    game_mode: Mapped[str] = mapped_column(String(8), primary_key=True)
    task_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
    )


class TarkovUserTaskObjectiveDone(Base):
    """用户任务小步骤勾选：按 PVP/PVE 分开，与完成/进行中一起构成账号进度账。"""

    __tablename__ = "tarkov_user_task_objective_dones"

    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    game_mode: Mapped[str] = mapped_column(String(8), primary_key=True)
    task_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    objective_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
    )


class TarkovUserTaskReset(Base):
    """任务账的清空边界：清空进度 / 转生之后，早于 reset_at 的游戏日志不得再写回。

    按 PVP/PVE 分开。reset_at 在同步时只增不减，取消归档可以清掉；profile_id 记下边界所属的游戏角色。
    pending_clear_at：玩家点了清空、还没被带日志的设备定下边界的时刻。
    epoch：每次清空、推进边界或取消归档加 1；带旧 epoch 的批量写入被拒，挡住别的标签页 / 设备把旧进度并回来。
    """

    __tablename__ = "tarkov_user_task_resets"

    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    game_mode: Mapped[str] = mapped_column(String(8), primary_key=True)
    reset_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    pending_clear_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    profile_id: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    reason: Mapped[str] = mapped_column(String(16), nullable=False, default="")
    epoch: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # 同一 epoch 的已接受写入也占用一个版本，包括内容不变的写入。
    ledger_seq: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
        onupdate=now_naive,
    )


class TarkovUserTaskCleared(Base):
    """手动从已完成改走的任务：日志里早于 cleared_at 的完成事件不得再把它粘回去。按 PVP/PVE 分开。"""

    __tablename__ = "tarkov_user_task_cleareds"

    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    game_mode: Mapped[str] = mapped_column(String(8), primary_key=True)
    task_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    cleared_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class TarkovUserKeyOwn(Base):
    """用户仓库钥匙拥有：账号级，钥匙分类速查勾选，准备总结展示谁有。"""

    __tablename__ = "tarkov_user_key_owns"

    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    item_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
    )


class TarkovUserCollectionOwn(Base):
    """用户 3×4 收集勾选：按 PVP/PVE 分开，个人中心收集者道具清单。"""

    __tablename__ = "tarkov_user_collection_owns"

    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    game_mode: Mapped[str] = mapped_column(String(8), primary_key=True)
    item_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
    )


class TarkovUserCollectionLayout(Base):
    """按账号和模式记录布局版本。空布局也保留标记，旧标记从版本 0 起算。"""

    __tablename__ = "tarkov_user_collection_layouts"

    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    game_mode: Mapped[str] = mapped_column(String(8), primary_key=True)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
        onupdate=now_naive,
    )


class TarkovUserCollectionPlacement(Base):
    """用户 3×4 收集摆放：按 PVP/PVE 分开，格子坐标跟账号走。"""

    __tablename__ = "tarkov_user_collection_placements"

    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    game_mode: Mapped[str] = mapped_column(String(8), primary_key=True)
    item_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    col: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    row: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    rotated: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
        onupdate=now_naive,
    )


class TarkovUserProfile(Base):
    """用户个人资料：阵营 / 版本 / 等级 / 商人好感 / 账号 ID 与转生，按 PVP/PVE 分开。"""

    __tablename__ = "tarkov_user_profiles"
    __table_args__ = (Index("ix_tarkov_user_profiles_mode_account", "game_mode", "account_id"),)

    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    game_mode: Mapped[str] = mapped_column(String(8), primary_key=True)
    pmc_faction: Mapped[str] = mapped_column(String(8), nullable=False, default="")
    game_edition: Mapped[str] = mapped_column(String(16), nullable=False, default="standard")
    player_level: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    trader_levels: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    account_id: Mapped[str] = mapped_column(String(32), nullable=False, default="")
    prestige_level: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    prestige_source: Mapped[str] = mapped_column(String(16), nullable=False, default="")
    prestige_observed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
        onupdate=now_naive,
    )


class TarkovUserMapFilter(Base):
    """用户地图筛选喜好：网页和 App 共用一份，不按 PVP/PVE 拆开。"""

    __tablename__ = "tarkov_user_map_filters"

    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    prefs: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
        onupdate=now_naive,
    )


class TarkovUserHideoutLevel(Base):
    """用户藏身处模块等级：按 PVP/PVE 分开；缺行则仓库 1（蓝边 4）/ 其余 0。"""

    __tablename__ = "tarkov_user_hideout_levels"

    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    game_mode: Mapped[str] = mapped_column(String(8), primary_key=True)
    station_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    level: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
        onupdate=now_naive,
    )


class TarkovUserRaidLog(Base):
    """用户从本机游戏日志导入的战局摘要（不含原文）。"""

    __tablename__ = "tarkov_user_raid_logs"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "dedupe_key",
            name="uq_tarkov_user_raid_logs_user_dedupe",
        ),
        Index("ix_tarkov_user_raid_logs_user_started", "user_id", "started_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    dedupe_key: Mapped[str] = mapped_column(String(220), nullable=False)
    folder: Mapped[str] = mapped_column(String(256), nullable=False, default="")
    raid_id: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    location: Mapped[str] = mapped_column(String(128), nullable=False, default="")
    map_id: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    map_label: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    raid_mode: Mapped[str] = mapped_column(String(32), nullable=False, default="")
    session_mode: Mapped[str] = mapped_column(String(32), nullable=False, default="")
    started_at: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    ended_at: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    reconnected: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    aborted: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
        onupdate=now_naive,
    )


class TarkovUserRaidPrep(Base):
    """联机大厅单人准备：按账号 / 模式 / 地图保存勾选、目标完成、钥匙声明。"""

    __tablename__ = "tarkov_user_raid_preps"

    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    game_mode: Mapped[str] = mapped_column(String(8), primary_key=True)
    map_slug: Mapped[str] = mapped_column(String(64), primary_key=True)
    selected_json: Mapped[list[Any]] = mapped_column(JSON, nullable=False, default=list)
    objective_dones_json: Mapped[list[Any]] = mapped_column(JSON, nullable=False, default=list)
    key_brings_json: Mapped[list[Any]] = mapped_column(JSON, nullable=False, default=list)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
        onupdate=now_naive,
    )


class TarkovRaidRoomKeyBring(Base):
    """房间钥匙声明：同一把钥匙可多人署名（备份），展示「谁带了」。"""

    __tablename__ = "tarkov_raid_room_key_brings"

    room_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("tarkov_raid_rooms.id", ondelete="CASCADE"),
        primary_key=True,
    )
    item_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
        index=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
    )


class TarkovRaidRoomObjectiveDone(Base):
    """房间目标完成：同一目标可多人署名，准备总结列出已完成用户。"""

    __tablename__ = "tarkov_raid_room_objective_dones"

    room_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("tarkov_raid_rooms.id", ondelete="CASCADE"),
        primary_key=True,
    )
    task_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    objective_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
        index=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
    )


class TarkovRaidRoomMark(Base):
    """房间画板：钉点 / 直线 / 自由笔画 / 文字，坐标为地图 x/z。"""

    __tablename__ = "tarkov_raid_room_marks"
    __table_args__ = (Index("ix_tarkov_raid_room_marks_room", "room_id", "created_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    room_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("tarkov_raid_rooms.id", ondelete="CASCADE"),
        nullable=False,
    )
    author_user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    kind: Mapped[str] = mapped_column(String(8), nullable=False)
    map_slug: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    floor: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    x: Mapped[float] = mapped_column(Float, nullable=False)
    z: Mapped[float] = mapped_column(Float, nullable=False)
    x2: Mapped[float | None] = mapped_column(Float, nullable=True)
    z2: Mapped[float | None] = mapped_column(Float, nullable=True)
    points_json: Mapped[list[Any] | None] = mapped_column(JSON, nullable=True)
    label: Mapped[str] = mapped_column(String(40), nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
    )


class TarkovMapPlace(Base):
    """管理员维护的全站地图地名（点 / 框），按互动图 normalizedName 共用。"""

    __tablename__ = "tarkov_map_places"
    __table_args__ = (Index("ix_tarkov_map_places_map_key", "map_key", "sort_order"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    map_key: Mapped[str] = mapped_column(String(64), nullable=False)
    kind: Mapped[str] = mapped_column(String(8), nullable=False, default="point")
    name: Mapped[str] = mapped_column(String(64), nullable=False)
    x: Mapped[float] = mapped_column(Float, nullable=False)
    z: Mapped[float] = mapped_column(Float, nullable=False)
    x2: Mapped[float | None] = mapped_column(Float, nullable=True)
    z2: Mapped[float | None] = mapped_column(Float, nullable=True)
    label_x: Mapped[float | None] = mapped_column(Float, nullable=True)
    label_z: Mapped[float | None] = mapped_column(Float, nullable=True)
    size: Mapped[int] = mapped_column(Integer, nullable=False, default=80)
    floor: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    top: Mapped[float | None] = mapped_column(Float, nullable=True)
    bottom: Mapped[float | None] = mapped_column(Float, nullable=True)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    source: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        default="unknown",
        server_default="unknown",
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
        onupdate=now_naive,
    )


class TarkovOnlinePlayerSample(Base):
    """塔科夫 Steam 实时在线人数轻量时序样本（全服模式无关，自动清理 7 天前历史）。"""

    __tablename__ = "tarkov_online_player_samples"
    __table_args__ = (Index("ix_tarkov_online_player_samples_sampled_at", "sampled_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    sampled_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_naive,
    )
    player_count: Mapped[int] = mapped_column(Integer, nullable=False)
