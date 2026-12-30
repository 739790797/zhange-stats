"""塔科夫用户进度与偏好路由（藏身处等级、资料、地图筛选、钥匙、收集、任务账、战局日志）。"""

from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.api.guides.schemas import (
    TarkovCollectionLayoutIn,
    TarkovCollectionLayoutOut,
    TarkovCollectionOwnsIn,
    TarkovCollectionOwnsOut,
    TarkovHideoutLevelSetIn,
    TarkovHideoutLevelsOut,
    TarkovKeyOwnsIn,
    TarkovKeyOwnsOut,
    TarkovMapFiltersIn,
    TarkovMapFiltersOut,
    TarkovPeerPrestigeObservationsIn,
    TarkovPeerPrestigeObservationsOut,
    TarkovProfileIn,
    TarkovProfileOut,
    TarkovRaidLogsImportOut,
    TarkovRaidLogsIn,
    TarkovRaidLogsOut,
    TarkovTaskDonesIn,
    TarkovTaskDonesOut,
    TarkovTaskProfileIn,
    TarkovTaskResetIn,
)
from app.api.guides.tarkov_shared import _TarkovRoute, build_responses, hit_owns_write
from app.core.database import get_db
from app.core.deps import get_current_user
from app.core.platform_deps import require_feature
from app.models.user import User
from app.services.tarkov import collection_layout as collection_layout_svc
from app.services.tarkov import collection_owns as collection_owns_svc
from app.services.tarkov import guides as guides_svc
from app.services.tarkov import hideout_levels as hideout_levels_svc
from app.services.tarkov import key_owns as key_owns_svc
from app.services.tarkov import map_filters as map_filters_svc
from app.services.tarkov import profile as profile_svc
from app.services.tarkov import raid_logs as raid_logs_svc
from app.services.tarkov import raid_rooms as rooms_svc
from app.services.tarkov import task_dones as task_dones_svc
from app.services.tarkov import tasks as tasks_svc
from app.services.tarkov.game_mode import parse_game_mode

router = APIRouter(route_class=_TarkovRoute)
logger = logging.getLogger(__name__)


def _hideout_stations(db: Session) -> list:
    try:
        _source, parsed, _synced, _note = guides_svc.load_parsed_guides(db)
    except guides_svc.TarkovGuidesError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = parsed.get("stations") or []
    return [row for row in rows if isinstance(row, dict)]


def _hideout_levels_error(exc: hideout_levels_svc.TarkovHideoutLevelsError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=str(exc))


@router.get(
    "/hideout-levels",
    response_model=TarkovHideoutLevelsOut,
    responses=build_responses(401, 502, 503),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_hideout_levels_list(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """个人中心藏身处规划等级。"""
    stations = _hideout_stations(db)
    return TarkovHideoutLevelsOut(
        levels=hideout_levels_svc.list_levels(db, user.id, stations),
        game_mode=parse_game_mode(),
    )


@router.put(
    "/hideout-levels",
    response_model=TarkovHideoutLevelsOut,
    responses=build_responses(400, 401, 429, 502, 503),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_hideout_levels_set(
    body: TarkovHideoutLevelSetIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """升级或降级一个模块；降级会级联压低依赖它的模块。"""
    hit_owns_write(user, "hideout-levels", limit=60, window_sec=60)
    stations = _hideout_stations(db)
    try:
        rows = hideout_levels_svc.set_level(db, user, stations, body.station_id, body.level)
    except hideout_levels_svc.TarkovHideoutLevelsError as exc:
        raise _hideout_levels_error(exc) from exc
    db.commit()
    return TarkovHideoutLevelsOut(levels=rows, game_mode=parse_game_mode())


def _profile_error(exc: profile_svc.TarkovProfileError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=str(exc))


@router.get(
    "/profile",
    response_model=TarkovProfileOut,
    responses=build_responses(401),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_profile_get(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """个人中心资料：阵营、版本、角色等级、商人好感。"""
    return TarkovProfileOut.model_validate(profile_svc.get_profile(db, user.id))


@router.put(
    "/profile",
    response_model=TarkovProfileOut,
    responses=build_responses(400, 401, 429),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_profile_put(
    body: TarkovProfileIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """保存个人资料；蓝边会把仓库抬到 4 级。"""
    hit_owns_write(user, "profile", limit=30, window_sec=60)
    try:
        stations = _hideout_stations(db)
    except HTTPException:
        stations = []
    patch = body.model_dump(exclude_unset=True)
    try:
        row = profile_svc.update_profile(db, user, patch, stations)
    except profile_svc.TarkovProfileError as exc:
        raise _profile_error(exc) from exc
    db.commit()
    return TarkovProfileOut.model_validate(row)


@router.post(
    "/prestige/observations",
    response_model=TarkovPeerPrestigeObservationsOut,
    responses=build_responses(400, 401, 429),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_prestige_observations_post(
    body: TarkovPeerPrestigeObservationsIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """上报队友 push-notifications 中的公开转生观测，按 account_id + game_mode 只升不降更新。"""
    hit_owns_write(user, "prestige-observations", limit=30, window_sec=600)
    result = profile_svc.apply_peer_prestige_observations(
        db,
        user,
        [item.model_dump() for item in body.observations],
    )
    db.commit()
    return TarkovPeerPrestigeObservationsOut.model_validate(result)


def _map_filters_error(exc: map_filters_svc.TarkovMapFiltersError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=str(exc))


@router.get(
    "/map-filters",
    response_model=TarkovMapFiltersOut,
    responses=build_responses(401),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_map_filters_get(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """地图筛选喜好。没有存过时 saved 为 false，客户端继续用本机记录。"""
    return TarkovMapFiltersOut.model_validate(map_filters_svc.get_map_filters(db, user.id))


@router.put(
    "/map-filters",
    response_model=TarkovMapFiltersOut,
    responses=build_responses(400, 401, 429),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_map_filters_put(
    body: TarkovMapFiltersIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """保存地图筛选喜好，网页和 App 共用。"""
    hit_owns_write(user, "map-filters", limit=30, window_sec=60)
    try:
        saved = map_filters_svc.save_map_filters(db, user, body.prefs)
    except map_filters_svc.TarkovMapFiltersError as exc:
        raise _map_filters_error(exc) from exc
    db.commit()
    return TarkovMapFiltersOut.model_validate(saved)


def _key_owns_error(exc: key_owns_svc.TarkovKeyOwnsError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=str(exc))


@router.get(
    "/key-owns",
    response_model=TarkovKeyOwnsOut,
    responses=build_responses(401),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_key_owns_list(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """当前用户仓库里勾选的钥匙。"""
    return TarkovKeyOwnsOut(item_ids=key_owns_svc.list_item_ids(db, user.id))


@router.put(
    "/key-owns",
    response_model=TarkovKeyOwnsOut,
    responses=build_responses(400, 401, 429),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_key_owns_merge(
    body: TarkovKeyOwnsIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """合并写入一批「我有」（本机勾选迁到账号）。"""
    hit_owns_write(user, "key-owns-merge", limit=20, window_sec=600)
    try:
        ids = key_owns_svc.merge_owns(db, user, body.item_ids)
    except key_owns_svc.TarkovKeyOwnsError as exc:
        raise _key_owns_error(exc) from exc
    db.commit()
    rooms_svc.publish_occupant_key_owns(db, user)
    return TarkovKeyOwnsOut(item_ids=ids)


@router.put(
    "/key-owns/{item_id}",
    response_model=TarkovKeyOwnsOut,
    responses=build_responses(400, 401, 409, 429, 503),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_key_owns_add(
    item_id: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    hit_owns_write(user, "key-owns", limit=120, window_sec=60)
    try:
        ids, _added = key_owns_svc.add_own(db, user, item_id)
    except key_owns_svc.TarkovKeyOwnsError as exc:
        raise _key_owns_error(exc) from exc
    db.commit()
    rooms_svc.publish_occupant_key_owns(db, user)
    return TarkovKeyOwnsOut(item_ids=ids)


@router.delete(
    "/key-owns/{item_id}",
    response_model=TarkovKeyOwnsOut,
    responses=build_responses(400, 401, 429),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_key_owns_remove(
    item_id: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    hit_owns_write(user, "key-owns", limit=120, window_sec=60)
    try:
        ids, _removed = key_owns_svc.remove_own(db, user, item_id)
    except key_owns_svc.TarkovKeyOwnsError as exc:
        raise _key_owns_error(exc) from exc
    db.commit()
    rooms_svc.publish_occupant_key_owns(db, user)
    return TarkovKeyOwnsOut(item_ids=ids)


def _collection_owns_error(
    exc: collection_owns_svc.TarkovCollectionOwnsError,
) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=str(exc))


def _collection_layout_error(
    exc: collection_layout_svc.TarkovCollectionLayoutError,
) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=str(exc))


@router.get(
    "/collection-owns",
    response_model=TarkovCollectionOwnsOut,
    responses=build_responses(401),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_collection_owns_list(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    return TarkovCollectionOwnsOut(item_ids=collection_owns_svc.list_item_ids(db, user.id))


@router.put(
    "/collection-owns",
    response_model=TarkovCollectionOwnsOut,
    responses=build_responses(401, 409, 429),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_collection_owns_merge(
    body: TarkovCollectionOwnsIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    hit_owns_write(user, "collection-owns-merge", limit=20, window_sec=600)
    ids = collection_owns_svc.merge_owns(db, user, body.item_ids)
    db.commit()
    return TarkovCollectionOwnsOut(item_ids=ids)


@router.put(
    "/collection-owns/{item_id}",
    response_model=TarkovCollectionOwnsOut,
    responses=build_responses(400, 401, 409, 429),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_collection_owns_add(
    item_id: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    hit_owns_write(user, "collection-owns", limit=120, window_sec=60)
    try:
        ids, _added = collection_owns_svc.add_own(db, user, item_id)
    except collection_owns_svc.TarkovCollectionOwnsError as exc:
        raise _collection_owns_error(exc) from exc
    db.commit()
    return TarkovCollectionOwnsOut(item_ids=ids)


@router.delete(
    "/collection-owns/{item_id}",
    response_model=TarkovCollectionOwnsOut,
    responses=build_responses(400, 401, 429),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_collection_owns_remove(
    item_id: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    hit_owns_write(user, "collection-owns", limit=120, window_sec=60)
    try:
        ids, _removed = collection_owns_svc.remove_own(db, user, item_id)
    except collection_owns_svc.TarkovCollectionOwnsError as exc:
        raise _collection_owns_error(exc) from exc
    db.commit()
    return TarkovCollectionOwnsOut(item_ids=ids)


@router.get(
    "/collection-layout",
    response_model=TarkovCollectionLayoutOut,
    response_model_exclude_none=True,
    responses=build_responses(401),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_collection_layout_get(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    return TarkovCollectionLayoutOut.model_validate(collection_layout_svc.get_layout(db, user.id))


@router.put(
    "/collection-layout",
    response_model=TarkovCollectionLayoutOut,
    response_model_exclude_none=True,
    responses=build_responses(
        400,
        401,
        429,
        503,
        overrides={409: {"description": "布局版本缺失、过期或历史记录冲突，保留草稿并重新核对"}},
    ),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_collection_layout_put(
    body: TarkovCollectionLayoutIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    hit_owns_write(user, "collection-layout", limit=30, window_sec=60)
    try:
        payload = collection_layout_svc.replace_layout(
            db,
            user,
            [item.model_dump() for item in body.placements],
            expected_revision=body.expected_revision,
            confirmed_remove_item_ids=body.confirmed_remove_item_ids,
        )
        db.commit()
    except collection_layout_svc.TarkovCollectionLayoutError as exc:
        db.rollback()
        raise _collection_layout_error(exc) from exc
    except OperationalError as exc:
        db.rollback()
        if not task_dones_svc.is_contended(exc):
            raise
        raise HTTPException(status_code=409, detail="收集记录已被其他页面更新，请刷新后核对草稿") from exc
    return TarkovCollectionLayoutOut.model_validate(payload)


def _task_dones_error(exc: task_dones_svc.TarkovTaskDonesError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=str(exc))


def _catalog_mutex_index(db: Session) -> dict[str, list[str]] | None:
    """仅在任务目录 raw 已落库且解析成功时返回直接互斥边表（不触发上游同步）。"""
    if tasks_svc.get_tasks_raw(db) is None:
        return None
    try:
        _source, rows, _locale, _synced, _note = tasks_svc.load_parsed_tasks(db, ensure=False)
    except tasks_svc.TarkovTasksError:
        return None
    out: dict[str, list[str]] = {}
    for row in rows:
        ident = str(row.get("id") or "").strip().lower()
        if not ident:
            continue
        out[ident] = [str(peer).strip().lower() for peer in (row.get("mutex_ids") or []) if str(peer).strip()]
    return out


def _task_progress_out(db: Session, user: User) -> TarkovTaskDonesOut:
    boundary, ledger = task_dones_svc.read_task_ledger(db, user.id)
    objectives = ledger.objectives
    catalog = tasks_svc.catalog_task_id_set(db)
    done, started, failed = task_dones_svc.filter_visible_progress(
        ledger.done,
        ledger.started,
        catalog,
        ledger.failed,
    )
    if catalog is not None:
        norm_catalog = {str(ident).strip().lower() for ident in catalog if str(ident).strip()}
        objectives = [item for item in objectives if str(item["task_id"]).strip().lower() in norm_catalog]
    conflicts = task_dones_svc.diagnose_mutex_conflicts(done, _catalog_mutex_index(db))
    if conflicts:
        logger.warning(
            "tarkov task ledger direct mutex conflicts user_id=%s count=%d",
            user.id,
            len(conflicts),
        )
    extra: dict[str, Any] = {}
    if "mutex_conflicts" in TarkovTaskDonesOut.model_fields:
        extra["mutex_conflicts"] = conflicts
    return TarkovTaskDonesOut(
        task_ids=done,
        started_ids=started,
        failed_ids=failed,
        objective_dones=objectives,
        reset_at=boundary["reset_at"],
        pending_clear_at=boundary["pending_clear_at"],
        reset_profile_id=boundary["profile_id"],
        reset_epoch=boundary["epoch"],
        cleared=ledger.cleared,
        ledger_revision=ledger.revision,
        **extra,
    )


@router.get(
    "/task-dones",
    response_model=TarkovTaskDonesOut,
    responses=build_responses(401),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_task_dones_list(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """当前模式的账号进度账：已完成、进行中、小步骤，以及日志回放下限。"""
    return _task_progress_out(db, user)


@router.put(
    "/task-dones",
    response_model=TarkovTaskDonesOut,
    responses=build_responses(
        400,
        401,
        429,
        overrides={409: {"description": "任务版本缺失或过期，需刷新后核对"}},
    ),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_task_dones_write(
    body: TarkovTaskDonesIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """合并或整表替换当前模式的完成 / 进行中 / 失败 / 小步骤。省略 started_ids、failed_ids 或 objective_dones 则不改对应集合。

    必须回传读到的 reset_epoch 和 ledger_revision。缺失或版本不匹配时返回 409。
    """
    hit_owns_write(user, "task-dones-write", limit=60, window_sec=60)
    try:
        task_dones_svc.claim_ledger_write(db, user.id, body.expect_epoch, body.expect_revision)
        task_dones_svc.write_progress(
            db,
            user,
            body.task_ids,
            body.started_ids,
            replace=body.replace,
            failed_ids=body.failed_ids,
            objective_dones=(
                [item.model_dump() for item in body.objective_dones] if body.objective_dones is not None else None
            ),
            remove_ids=body.remove_ids,
            remove_objectives=(
                [item.model_dump() for item in body.remove_objectives] if body.remove_objectives is not None else None
            ),
        )
    except task_dones_svc.TarkovTaskDonesError as exc:
        db.rollback()
        raise _task_dones_error(exc) from exc
    # 在释放写锁前取得本次提交的准确版本，不能把另一写者的后续提交当成本次确认。
    result = _task_progress_out(db, user)
    db.commit()
    return result


@router.post(
    "/task-dones/clear",
    response_model=TarkovTaskDonesOut,
    responses=build_responses(
        400,
        401,
        429,
        overrides={409: {"description": "确认版本缺失或过期，需刷新后重新确认清空"}},
    ),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_task_dones_clear(
    expect_epoch: int | None = Query(default=None, ge=0, description="打开确认时的 reset_epoch，缺失回 409"),
    expect_revision: str | None = Query(default=None, description="打开确认时的 ledger_revision，缺失回 409"),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """清空进度：清掉当前模式的任务账，并记下这次清空还没被同步定下来。

    下一次带日志的同步会按日志把任务补回来，不把点击时刻当成回放下限。
    要丢掉更早的日志，在同步日历里对某一局点「转生归档」。
    """
    hit_owns_write(user, "task-dones-clear", limit=20, window_sec=600)
    try:
        task_dones_svc.clear_progress(db, user, expect_epoch=expect_epoch, expect_revision=expect_revision)
    except task_dones_svc.TarkovTaskDonesError as exc:
        db.rollback()
        raise _task_dones_error(exc) from exc
    result = _task_progress_out(db, user)
    db.commit()
    return result


@router.put(
    "/task-dones/profile",
    response_model=TarkovTaskDonesOut,
    responses=build_responses(
        400,
        401,
        429,
        overrides={409: {"description": "任务边界 epoch 已变化，需刷新后重试"}},
    ),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_task_dones_profile(
    body: TarkovTaskProfileIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """记下日志里当前模式的游戏 ProfileId。不动回放下限、不加 reset_epoch。"""
    hit_owns_write(user, "task-dones-profile", limit=30, window_sec=600)
    try:
        task_dones_svc.record_profile(
            db,
            user,
            body.profile_id,
            expect_epoch=body.expect_epoch,
        )
    except task_dones_svc.TarkovTaskDonesError as exc:
        db.rollback()
        raise _task_dones_error(exc) from exc
    result = _task_progress_out(db, user)
    db.commit()
    return result


@router.post(
    "/task-dones/reset/release",
    response_model=TarkovTaskDonesOut,
    responses=build_responses(401, 409, 429),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_task_dones_reset_release(
    expect_epoch: int | None = Query(
        None,
        ge=0,
        description="本页任务账基于的 reset_epoch；账号还有回放下限时必带，对不上回 409",
    ),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """取消转生归档：清掉回放下限，任务进度保留。之后同步可以再读下限之前的日志。"""
    hit_owns_write(user, "task-dones-reset", limit=20, window_sec=600)
    try:
        task_dones_svc.release_reset_floor(db, user, epoch=expect_epoch)
    except task_dones_svc.TarkovTaskDonesError as exc:
        db.rollback()
        raise _task_dones_error(exc) from exc
    result = _task_progress_out(db, user)
    db.commit()
    return result


@router.post(
    "/task-dones/reset",
    response_model=TarkovTaskDonesOut,
    responses=build_responses(400, 401, 409, 429),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_task_dones_reset(
    body: TarkovTaskResetIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """带日志的同步定下回放下限（只增不减），并用回放结果整表替换当前模式进度账。

    reason：clear 兑现玩家的清空（下限由这次同步给定，不抬到点击时刻）；prestige 玩家选定的启动断点；profile 日志里换了 ProfileId。
    """
    hit_owns_write(user, "task-dones-reset", limit=20, window_sec=600)
    try:
        task_dones_svc.apply_reset(
            db,
            user,
            reset_at=body.reset_at,
            profile_id=body.profile_id,
            reason=body.reason,
            epoch=body.expect_epoch,
            task_ids=body.task_ids,
            started_ids=body.started_ids,
            failed_ids=body.failed_ids,
            objective_dones=[item.model_dump() for item in body.objective_dones],
        )
    except task_dones_svc.TarkovTaskDonesError as exc:
        db.rollback()
        raise _task_dones_error(exc) from exc
    result = _task_progress_out(db, user)
    db.commit()
    return result


@router.put(
    "/task-dones/{task_id}",
    response_model=TarkovTaskDonesOut,
    responses=build_responses(
        400,
        401,
        429,
        overrides={409: {"description": "任务版本缺失或过期，需刷新后核对"}},
    ),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_task_dones_add(
    task_id: str,
    expect_epoch: int | None = Query(None, ge=0, description="操作基于的 reset_epoch，缺失或过期回 409"),
    expect_revision: str | None = Query(None, description="操作基于的 ledger_revision，缺失或过期回 409"),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    hit_owns_write(user, "task-dones-item", limit=120, window_sec=60)
    try:
        task_dones_svc.claim_ledger_write(db, user.id, expect_epoch, expect_revision)
        task_dones_svc.add_done(db, user, task_id)
    except task_dones_svc.TarkovTaskDonesError as exc:
        db.rollback()
        raise _task_dones_error(exc) from exc
    # 在释放写锁前取得本次提交的准确版本，不能把另一写者的后续提交当成本次确认。
    result = _task_progress_out(db, user)
    db.commit()
    return result


@router.delete(
    "/task-dones/{task_id}",
    response_model=TarkovTaskDonesOut,
    responses=build_responses(
        400,
        401,
        429,
        overrides={409: {"description": "任务版本缺失或过期，需刷新后核对"}},
    ),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_task_dones_remove(
    task_id: str,
    expect_epoch: int | None = Query(None, ge=0, description="操作基于的 reset_epoch，缺失或过期回 409"),
    expect_revision: str | None = Query(None, description="操作基于的 ledger_revision，缺失或过期回 409"),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """取消完成会记一笔清除时刻：清空之前的旧页面发来的取消同样要被 409 挡住。"""
    hit_owns_write(user, "task-dones-item", limit=120, window_sec=60)
    try:
        task_dones_svc.claim_ledger_write(db, user.id, expect_epoch, expect_revision)
        task_dones_svc.remove_done(db, user, task_id)
    except task_dones_svc.TarkovTaskDonesError as exc:
        db.rollback()
        raise _task_dones_error(exc) from exc
    # 在释放写锁前取得本次提交的准确版本，不能把另一写者的后续提交当成本次确认。
    result = _task_progress_out(db, user)
    db.commit()
    return result


@router.put(
    "/task-dones/{task_id}/objectives/{objective_id}",
    response_model=TarkovTaskDonesOut,
    responses=build_responses(
        400,
        401,
        429,
        overrides={409: {"description": "任务版本缺失或过期，需刷新后核对"}},
    ),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_task_objective_add(
    task_id: str,
    objective_id: str,
    expect_epoch: int | None = Query(None, ge=0, description="操作基于的 reset_epoch，缺失或过期回 409"),
    expect_revision: str | None = Query(None, description="操作基于的 ledger_revision，缺失或过期回 409"),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    hit_owns_write(user, "task-dones-obj", limit=180, window_sec=60)
    try:
        task_dones_svc.claim_ledger_write(db, user.id, expect_epoch, expect_revision)
        task_dones_svc.add_objective(db, user, task_id, objective_id)
    except task_dones_svc.TarkovTaskDonesError as exc:
        db.rollback()
        raise _task_dones_error(exc) from exc
    # 在释放写锁前取得本次提交的准确版本，不能把另一写者的后续提交当成本次确认。
    result = _task_progress_out(db, user)
    db.commit()
    return result


@router.delete(
    "/task-dones/{task_id}/objectives/{objective_id}",
    response_model=TarkovTaskDonesOut,
    responses=build_responses(
        400,
        401,
        429,
        overrides={409: {"description": "任务版本缺失或过期，需刷新后核对"}},
    ),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_task_objective_remove(
    task_id: str,
    objective_id: str,
    expect_epoch: int | None = Query(None, ge=0, description="操作基于的 reset_epoch，缺失或过期回 409"),
    expect_revision: str | None = Query(None, description="操作基于的 ledger_revision，缺失或过期回 409"),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    hit_owns_write(user, "task-dones-obj", limit=180, window_sec=60)
    try:
        task_dones_svc.claim_ledger_write(db, user.id, expect_epoch, expect_revision)
        task_dones_svc.remove_objective(db, user, task_id, objective_id)
    except task_dones_svc.TarkovTaskDonesError as exc:
        db.rollback()
        raise _task_dones_error(exc) from exc
    # 在释放写锁前取得本次提交的准确版本，不能把另一写者的后续提交当成本次确认。
    result = _task_progress_out(db, user)
    db.commit()
    return result


@router.post(
    "/raid-logs",
    response_model=TarkovRaidLogsImportOut,
    responses=build_responses(401, 409, 429),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_raid_logs_import(
    body: TarkovRaidLogsIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """本机解析后的战局摘要落库；不接收日志原文。"""
    hit_owns_write(user, "raid-logs", limit=30, window_sec=600)
    try:
        result = raid_logs_svc.import_raids(
            db,
            user,
            [item.model_dump(exclude_unset=True) for item in body.raids],
            replace=body.replace,
        )
    except raid_logs_svc.TarkovRaidLogsError as exc:
        db.rollback()
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
    return TarkovRaidLogsImportOut.model_validate(result)


@router.get(
    "/raid-logs",
    response_model=TarkovRaidLogsOut,
    responses=build_responses(401),
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_raid_logs_list(
    map_id: str | None = Query(default=None, max_length=raid_logs_svc.MAP_ID_MAX),
    limit: int = Query(default=30, ge=1, le=100),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """最近导入的战局摘要，可供联机大厅战后结算。"""
    data = raid_logs_svc.list_raids(db, user, map_id=map_id or "", limit=limit)
    return TarkovRaidLogsOut.model_validate(data)
