"""塔科夫改枪工作台与枪匠路由。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy.orm import Session

from app.api.guides.schemas import (
    TarkovWorkbenchAllowedIn,
    TarkovWorkbenchAllowedOut,
    TarkovWorkbenchCalculateIn,
    TarkovWorkbenchCalculateOut,
    TarkovWorkbenchCommunityBuildsOut,
    TarkovWorkbenchGunOut,
    TarkovWorkbenchGunsmithSolveIn,
    TarkovWorkbenchGunsmithSolveOut,
    TarkovWorkbenchGunsmithTasksOut,
    TarkovWorkbenchImageOut,
    TarkovWorkbenchImageStatusOut,
)
from app.api.guides.tarkov_shared import _TarkovRoute, _hit_ip
from app.core.database import get_db
from app.core.deps import get_current_user
from app.core.platform_deps import require_feature
from app.core.rate_limit import client_ip, platform_limiter
from app.models.user import User
from app.services.tarkov import community as community_svc
from app.services.tarkov import items as items_svc
from app.services.tarkov import tasks as tasks_svc
from app.services.tarkov import workbench as workbench_svc
from app.services.tarkov import workbench_gunsmith as gunsmith_svc
from app.services.tarkov import workbench_image as workbench_image_svc

router = APIRouter(route_class=_TarkovRoute)


def _workbench_http(exc: Exception) -> HTTPException:
    msg = str(exc)
    code = getattr(exc, "status_code", None)
    if isinstance(code, int) and code != 502:
        return HTTPException(status_code=code, detail=msg)
    if msg.startswith("未找到"):
        return HTTPException(status_code=404, detail=msg)
    return HTTPException(status_code=502, detail=msg)


@router.get(
    "/workbench/guns/{gun_id}",
    response_model=TarkovWorkbenchGunOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_workbench_gun(
    gun_id: str,
    db: Session = Depends(get_db),
):
    """工作台：枪槽位树、工厂预设 pairs、弹药候选与当前属性。"""
    try:
        data = workbench_svc.get_gun(db, gun_id)
    except (workbench_svc.TarkovWorkbenchError, items_svc.TarkovItemsError) as exc:
        raise _workbench_http(exc) from exc
    return TarkovWorkbenchGunOut.model_validate(data)


@router.post(
    "/workbench/slots/allowed-items",
    response_model=TarkovWorkbenchAllowedOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_workbench_allowed(
    request: Request,
    body: TarkovWorkbenchAllowedIn,
    db: Session = Depends(get_db),
):
    """工作台：批量解析槽位允许配件。"""
    _hit_ip(request, "tarkov-workbench-allowed", limit=60, window_sec=60)
    try:
        slots = workbench_svc.allowed_items_for_slots(db, body.slot_ids)
    except (workbench_svc.TarkovWorkbenchError, items_svc.TarkovItemsError) as exc:
        raise _workbench_http(exc) from exc
    return TarkovWorkbenchAllowedOut(slots=slots)


@router.post(
    "/workbench/calculate",
    response_model=TarkovWorkbenchCalculateOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_workbench_calculate(
    request: Request,
    body: TarkovWorkbenchCalculateIn,
    db: Session = Depends(get_db),
):
    """工作台：按已装 pairs 算属性与槽位树。"""
    _hit_ip(request, "tarkov-workbench-calc", limit=60, window_sec=60)
    pairs = [(row.slot_id, row.item_id) for row in body.pairs]
    try:
        data = workbench_svc.calculate(db, body.gun_id, pairs, body.ammo_id)
    except (workbench_svc.TarkovWorkbenchError, items_svc.TarkovItemsError) as exc:
        raise _workbench_http(exc) from exc
    return TarkovWorkbenchCalculateOut.model_validate(data)


@router.get(
    "/workbench/build-image/status",
    response_model=TarkovWorkbenchImageStatusOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_workbench_image_status():
    """工作台出图代理是否开启、是否正在生成。"""
    return TarkovWorkbenchImageStatusOut.model_validate(workbench_image_svc.image_status())


@router.post(
    "/workbench/build-image",
    response_model=TarkovWorkbenchImageOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_workbench_build_image(
    request: Request,
    body: TarkovWorkbenchCalculateIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """改装预览图：工厂/裸枪回 dump 静图；自定义组合代理第三方出图。"""
    ip = client_ip(request)
    platform_limiter.hit(f"tarkov-workbench-img:ip:{ip}", limit=40, window_sec=600)
    platform_limiter.hit(f"tarkov-workbench-img:uid:{user.id}", limit=20, window_sec=600)
    pairs = [(row.slot_id, row.item_id) for row in body.pairs]
    try:
        data = workbench_image_svc.render_build_image(db, body.gun_id, pairs)
    except (workbench_svc.TarkovWorkbenchError, items_svc.TarkovItemsError) as exc:
        raise _workbench_http(exc) from exc
    return TarkovWorkbenchImageOut.model_validate(data)


@router.get(
    "/workbench/community-builds",
    response_model=TarkovWorkbenchCommunityBuildsOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_workbench_community_builds(
    request: Request,
    gun_id: str = Query(..., min_length=1, max_length=64),
    db: Session = Depends(get_db),
):
    """工作台：按枪读取 EFTForge 公开社区方案（不落库、不代投票）。"""
    _hit_ip(request, "tarkov-community", limit=30, window_sec=600)
    try:
        data = community_svc.list_public_builds(db, gun_id)
    except (
        workbench_svc.TarkovWorkbenchError,
        items_svc.TarkovItemsError,
        community_svc.TarkovCommunityError,
    ) as exc:
        raise _workbench_http(exc) from exc
    return TarkovWorkbenchCommunityBuildsOut.model_validate(data)


@router.get(
    "/workbench/gunsmith-tasks",
    response_model=TarkovWorkbenchGunsmithTasksOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_workbench_gunsmith_tasks(
    request: Request,
    db: Session = Depends(get_db),
):
    """工作台：从 tasks dump 投影枪匠改装目标（不 vendor 第三方任务包）。"""
    _hit_ip(request, "tarkov-gunsmith-tasks", limit=30, window_sec=60)
    try:
        data = gunsmith_svc.list_gunsmith_tasks(db)
    except (workbench_svc.TarkovWorkbenchError, tasks_svc.TarkovTasksError) as exc:
        raise _workbench_http(exc) from exc
    return TarkovWorkbenchGunsmithTasksOut.model_validate(data)


@router.post(
    "/workbench/gunsmith-solve",
    response_model=TarkovWorkbenchGunsmithSolveOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_workbench_gunsmith_solve(
    request: Request,
    body: TarkovWorkbenchGunsmithSolveIn,
    db: Session = Depends(get_db),
):
    """工作台：为一条枪匠目标求一套可交任务的改装。"""
    _hit_ip(request, "tarkov-gunsmith-solve", limit=20, window_sec=60)
    try:
        data = gunsmith_svc.solve_gunsmith_task(
            db,
            body.task_id,
            body.objective_id,
            body.ammo_id,
        )
    except (workbench_svc.TarkovWorkbenchError, tasks_svc.TarkovTasksError) as exc:
        raise _workbench_http(exc) from exc
    return TarkovWorkbenchGunsmithSolveOut.model_validate(data)
