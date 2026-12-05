from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from app.api.guides import (
    tarkov_goons,
    tarkov_maps_places,
    tarkov_progress,
    tarkov_raid_rooms,
    tarkov_workbench,
)
from app.api.guides.schemas import (
    TarkovAmmoCatalogOut,
    TarkovAmmoDetailOut,
    TarkovAmmoItemOut,
    TarkovBarterCatalogOut,
    TarkovBossCatalogOut,
    TarkovBossDetailOut,
    TarkovBossesSyncOut,
    TarkovCatalogItemOut,
    TarkovCatalogOut,
    TarkovCollectionOut,
    TarkovCraftCatalogOut,
    TarkovFullSyncStartOut,
    TarkovGunCatalogOut,
    TarkovGunItemOut,
    TarkovHideoutCatalogOut,
    TarkovHideoutDetailOut,
    TarkovItemDetailOut,
    TarkovItemsSyncOut,
    TarkovKeyPacksOut,
    TarkovRaidPrepOut,
    TarkovSiteSearchOut,
    TarkovTaskCatalogOut,
    TarkovTaskDetailOut,
    TarkovTasksSyncOut,
    TarkovTraderCatalogOut,
    TarkovTraderDetailOut,
    TarkovTradersSyncOut,
    TarkovUserRaidPrepStateIn,
    TarkovUserRaidPrepStateOut,
)
from app.api.guides.tarkov_shared import (
    SYNC_BUSY_RETRY_AFTER_SEC as SYNC_BUSY_RETRY_AFTER_SEC,
    _TarkovRoute,
    _catalog_fresh,
    _catalog_ok,
    _hit_ip,
    _hit_owns_write,
    _parse_csv_ids,
    _parse_str_list,
    _raw_synced,
    _sync_conflict,
    tarkov_game_mode,
)
from app.api.upstream_repo_errors import upstream_repo_not_synced_http_error
from app.core.database import get_db
from app.core.deps import get_current_user, require_admin
from app.core.platform_deps import require_feature
from app.models.user import User
from app.services.tarkov import ammo as ammo_svc
from app.services.tarkov import bosses as bosses_svc
from app.services.tarkov import catalog as catalog_svc
from app.services.tarkov import collection as collection_svc
from app.services.tarkov import guides as guides_svc
from app.services.tarkov import guns as gun_svc
from app.services.tarkov import items as items_svc
from app.services.tarkov import key_packs as key_packs_svc
from app.services.tarkov import maps as maps_svc
from app.services.tarkov import overlay as overlay_svc
from app.services.tarkov import raid_prep_state as raid_prep_state_svc
from app.services.tarkov import search as search_svc
from app.services.tarkov import sync as full_sync_svc
from app.services.tarkov import sync_lock
from app.services.tarkov import tasks as tasks_svc
from app.services.tarkov import traders as traders_svc
from app.services.tarkov import upstream as upstream_svc

router = APIRouter(prefix="/tarkov", route_class=_TarkovRoute)
router.dependencies.append(Depends(tarkov_game_mode))


_MAP_SVG_HEADERS = {
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    "X-Content-Type-Options": "nosniff",
}


@router.get(
    "/map-svg/{name}",
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def tarkov_map_svg(name: str) -> FileResponse:
    """互动地图 SVG，从本地 tarkov-dev-svg-maps 克隆读取。"""
    path = _resolve_tarkov_map_svg(name)
    return FileResponse(path, media_type="image/svg+xml", headers=_MAP_SVG_HEADERS)


@router.head(
    "/map-svg/{name}",
    dependencies=[Depends(require_feature("guides.tarkov"))],
    include_in_schema=False,
)
def tarkov_map_svg_head(name: str) -> Response:
    """图片加载失败时供浏览器轻量确认资源仓状态。"""
    _resolve_tarkov_map_svg(name)
    return Response(headers={"Content-Type": "image/svg+xml", **_MAP_SVG_HEADERS})


def _resolve_tarkov_map_svg(name: str):
    from app.services.upstream_repos import (
        REPO_TARKOV_SVG,
        RepoError,
        RepoFileNotFound,
        RepoPathError,
        ensure_repo,
        resolve_repo_file,
    )

    if "/" in name or "\\" in name or ".." in name or not name.endswith(".svg"):
        raise HTTPException(status_code=404, detail="文件不存在")
    try:
        ensure_repo(REPO_TARKOV_SVG)
        path = resolve_repo_file(REPO_TARKOV_SVG, name)
    except RepoFileNotFound as exc:
        raise HTTPException(status_code=404, detail="文件不存在") from exc
    except RepoPathError as exc:
        raise HTTPException(status_code=404, detail="文件不存在") from exc
    except RepoError as exc:
        not_synced = upstream_repo_not_synced_http_error(exc)
        if not_synced is not None:
            raise not_synced from exc
        raise HTTPException(status_code=503, detail="地图 SVG 仓暂不可用") from exc
    return path


# include 会把当时的父级 deps 拍进子路由；须先 append 再 include，
# 否则 GET /raid-rooms 等子路由吃不到 game_mode，大厅会按默认 PVP 列公开房。
router.include_router(tarkov_raid_rooms.router)
router.include_router(tarkov_goons.router)
router.include_router(tarkov_workbench.router)
router.include_router(tarkov_maps_places.router)
router.include_router(tarkov_progress.router)


def _sync_items(db: Session) -> dict:
    try:
        return items_svc.sync_from_upstream(db)
    except sync_lock.TarkovSyncBusy as exc:
        raise _sync_conflict(exc) from exc
    except items_svc.TarkovItemsError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post(
    "/sync",
    status_code=202,
    response_model=TarkovFullSyncStartOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_full_sync(_: User = Depends(require_admin)):
    """管理员：后台回源 json.tarkov.dev 全文件再投影各栏目，立即返回执行记录；已有回源在跑时 409。"""
    try:
        run_id = full_sync_svc.start_full_sync()
    except sync_lock.TarkovSyncBusy as exc:
        raise _sync_conflict(exc) from exc
    return TarkovFullSyncStartOut(
        job_id=full_sync_svc.FULL_SYNC_JOB_KEY,
        run_id=run_id,
        message=full_sync_svc.FULL_SYNC_STARTED_MESSAGE,
    )


@router.post(
    "/items/sync",
    response_model=TarkovItemsSyncOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_items_sync(
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    """管理员：回源同步物品（一次写入 ammo+guns 派生）。"""
    result = _sync_items(db)
    return TarkovItemsSyncOut(
        ammo_count=int(result.get("ammo_count") or 0),
        gun_count=int(result.get("gun_count") or 0),
        source=result.get("source"),
        synced_at=result.get("synced_at"),
        message="ok",
    )


@router.get(
    "/items",
    response_model=TarkovCatalogOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_item_catalog(
    request: Request,
    response: Response,
    category_ids: str | None = None,
    types: str | None = None,
    q: str | None = Query(default=None, max_length=80),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=100),
    layout: str | None = Query(default="table", max_length=16),
    db: Session = Depends(get_db),
):
    """手册物品目录：按 handbook 分类 / types 过滤，分页返回（读 raw）。

    `layout=all` 不分页，一次返回筛选后的全量（供前端本地排序用，别再并发拉几十页）。
    """
    try:
        items_svc.ensure_items(db)
    except items_svc.TarkovItemsError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    all_rows = layout == "all"
    etag, hit = _catalog_fresh(
        request,
        "items",
        _raw_synced(items_svc.get_items_raw(db)),
        # 只翻中文不改结构时主文件字节不变，只有 locale 行会动。
        upstream_svc.locale_synced(db, "items"),
        # 物品正文合 overlay：overlay 变了 ETag 就得变，否则浏览器一直吃旧 304。
        overlay_svc.overlay_cache_token(db),
        category_ids,
        types,
        q,
        page,
        page_size,
        layout,
    )
    if hit is not None:
        return hit
    try:
        result = catalog_svc.list_catalog(
            db,
            category_ids=_parse_csv_ids(category_ids),
            types=_parse_csv_ids(types),
            q=q,
            page=page,
            page_size=page_size,
            all_rows=all_rows,
        )
    except items_svc.TarkovItemsError as exc:
        msg = str(exc)
        if msg.startswith("请指定"):
            raise HTTPException(status_code=400, detail=msg) from exc
        raise HTTPException(status_code=502, detail=msg) from exc
    return _catalog_ok(
        response,
        etag,
        TarkovCatalogOut(
            items=[TarkovCatalogItemOut(**row) for row in result["items"]],
            item_count=int(result.get("item_count") or 0),
            page=int(result.get("page") or page),
            page_size=int(result.get("page_size") or page_size),
            source=result.get("source"),
            synced_at=result.get("synced_at"),
            note=result.get("note"),
        ),
    )


@router.get(
    "/search",
    response_model=TarkovSiteSearchOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_site_search(
    request: Request,
    q: str = Query(default="", max_length=80),
    faction: str | None = Query(default=None, max_length=8),
    db: Session = Depends(get_db),
):
    """攻略站全站搜索：物品 / 任务 / 商人 / BOSS（有 raw 才查，不回源）。"""
    _hit_ip(request, "tarkov-search", limit=40, window_sec=60)
    return TarkovSiteSearchOut.model_validate(search_svc.search_site(db, q, faction=faction))


@router.get(
    "/items/{item_id}",
    response_model=TarkovItemDetailOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_item_detail(
    item_id: str,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    """通用物品详情：从 items raw 返回完整 item / properties；相关 raw 表头未变时 304。"""
    try:
        etag, hit = _catalog_fresh(
            request,
            "item-detail",
            item_id,
            *catalog_svc.item_detail_cache_parts(db),
        )
        if hit is not None:
            return hit
        detail = catalog_svc.get_item_detail(db, item_id)
    except items_svc.TarkovItemsError as exc:
        msg = str(exc)
        if msg.startswith("未找到物品") or msg.startswith("物品 id"):
            raise HTTPException(status_code=404, detail=msg) from exc
        raise HTTPException(status_code=502, detail=msg) from exc
    return _catalog_ok(
        response,
        etag,
        TarkovItemDetailOut(
            id=str(detail.get("id") or item_id),
            name=str(detail.get("name") or item_id),
            short_name=str(detail.get("short_name") or ""),
            description=str(detail.get("description") or ""),
            source=detail.get("source"),
            item=detail.get("item") if isinstance(detail.get("item"), dict) else {},
            properties=(detail.get("properties") if isinstance(detail.get("properties"), dict) else {}),
            locks=detail.get("locks") if isinstance(detail.get("locks"), list) else [],
            sources=(detail.get("sources") if isinstance(detail.get("sources"), dict) else {}),
            uses=detail.get("uses") if isinstance(detail.get("uses"), dict) else {},
        ),
    )


@router.get(
    "/ammo",
    response_model=TarkovAmmoCatalogOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_ammo(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    """弹药穿透/伤害表（派生读模型）。空库时走共享 items 同步。"""
    try:
        ammo_svc.ensure_ammo(db)
    except ammo_svc.TarkovAmmoError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    source, synced_at, note = items_svc.items_raw_header(db)
    etag, hit = _catalog_fresh(
        request,
        "ammo",
        synced_at,
        upstream_svc.locale_synced(db, "items"),
        overlay_svc.overlay_cache_token(db),
    )
    if hit is not None:
        return hit
    items = [TarkovAmmoItemOut(**row) for row in ammo_svc.ammo_catalog_rows(db)]
    return _catalog_ok(
        response,
        etag,
        TarkovAmmoCatalogOut(
            items=items,
            ammo_count=len(items),
            source=source,
            synced_at=synced_at,
            note=note,
        ),
    )


@router.get(
    "/ammo/{item_id}",
    response_model=TarkovAmmoDetailOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_ammo_detail(
    item_id: str,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    """弹药详情：从 items raw 返回完整 item / properties；items / overlay 表头未变时 304。"""
    try:
        items_svc.ensure_items(db)
        _source, synced_at, _note = items_svc.items_raw_header(db)
        etag, hit = _catalog_fresh(
            request,
            "ammo-detail",
            item_id,
            synced_at,
            upstream_svc.locale_synced(db, "items"),
            overlay_svc.overlay_cache_token(db),
        )
        if hit is not None:
            return hit
        detail = items_svc.get_ammo_item_detail(db, item_id)
    except items_svc.TarkovItemsError as exc:
        msg = str(exc)
        if msg.startswith("未找到弹药"):
            raise HTTPException(status_code=404, detail=msg) from exc
        raise HTTPException(status_code=502, detail=msg) from exc
    return _catalog_ok(
        response,
        etag,
        TarkovAmmoDetailOut(
            id=str(detail.get("id") or item_id),
            name=str(detail.get("name") or item_id),
            short_name=str(detail.get("short_name") or ""),
            description=str(detail.get("description") or ""),
            source=detail.get("source"),
            item=detail.get("item") if isinstance(detail.get("item"), dict) else {},
            properties=(detail.get("properties") if isinstance(detail.get("properties"), dict) else {}),
        ),
    )


@router.get(
    "/guns",
    response_model=TarkovGunCatalogOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_guns(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    """枪械总表（派生读模型）。空库时走共享 items 同步。"""
    try:
        gun_svc.ensure_guns(db)
    except gun_svc.TarkovGunError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    source, synced_at, note = items_svc.items_raw_header(db)
    etag, hit = _catalog_fresh(
        request,
        "guns",
        synced_at,
        upstream_svc.locale_synced(db, "items"),
        overlay_svc.overlay_cache_token(db),
    )
    if hit is not None:
        return hit
    items = [
        TarkovGunItemOut(
            id=row.item_id,
            name=row.name,
            short_name=row.short_name,
            caliber=row.caliber,
            weapon_class=row.weapon_class,
            fire_rate=row.fire_rate,
            ergonomics=row.ergonomics,
            recoil_vertical=row.recoil_vertical,
            recoil_horizontal=row.recoil_horizontal,
            effective_distance=row.effective_distance,
            fire_modes=_parse_str_list(row.fire_modes_json),
            default_ammo_id=row.default_ammo_id,
            allowed_ammo_ids=_parse_str_list(row.allowed_ammo_json),
            icon_link=row.icon_link,
        )
        for row in gun_svc.list_guns(db)
    ]
    return _catalog_ok(
        response,
        etag,
        TarkovGunCatalogOut(
            items=items,
            gun_count=len(items),
            source=source,
            synced_at=synced_at,
            note=note,
        ),
    )


def _sync_tasks(db: Session) -> dict:
    try:
        return tasks_svc.sync_from_upstream(db)
    except sync_lock.TarkovSyncBusy as exc:
        raise _sync_conflict(exc) from exc
    except tasks_svc.TarkovTasksError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post(
    "/tasks/sync",
    response_model=TarkovTasksSyncOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_tasks_sync(
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    """管理员：回源同步任务（json.tarkov.dev）。"""
    result = _sync_tasks(db)
    return TarkovTasksSyncOut(
        task_count=int(result.get("task_count") or 0),
        source=result.get("source"),
        synced_at=result.get("synced_at"),
        message="ok",
    )


@router.get(
    "/tasks",
    response_model=TarkovTaskCatalogOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_task_catalog(
    request: Request,
    response: Response,
    q: str | None = Query(default=None, max_length=80),
    trader: str | None = Query(default=None, max_length=64),
    map_slug: str | None = Query(default=None, max_length=64, alias="map"),
    faction: str | None = Query(default=None, max_length=8),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=100),
    layout: str | None = Query(default="table", max_length=16),
    db: Session = Depends(get_db),
):
    """任务目录：商人 / 地图 / 关键词过滤。layout=all 时不分页，返回筛选后的全量。"""
    try:
        tasks_svc.ensure_tasks(db)
    except tasks_svc.TarkovTasksError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    etag, hit = _catalog_fresh(
        request,
        "tasks",
        "trader-en",
        tasks_svc.TASK_CATALOG_FRESHNESS,
        overlay_svc.overlay_cache_token(db),
        _raw_synced(tasks_svc.get_tasks_raw(db)),
        upstream_svc.locale_synced(db, "tasks"),
        q,
        trader,
        map_slug,
        faction,
        page,
        page_size,
        layout,
    )
    if hit is not None:
        return hit
    try:
        result = tasks_svc.list_tasks(
            db,
            trader=trader,
            map_slug=map_slug,
            q=q,
            faction=faction,
            page=page,
            page_size=page_size,
            layout=layout,
        )
    except tasks_svc.TarkovTasksError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return _catalog_ok(response, etag, TarkovTaskCatalogOut.model_validate(result))


@router.get(
    "/raid-prep",
    response_model=TarkovRaidPrepOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_raid_prep(
    request: Request,
    response: Response,
    map_slug: str = Query(..., alias="map", max_length=64),
    q: str | None = Query(default=None, max_length=80),
    trader: str | None = Query(default=None, max_length=64),
    types: str | None = Query(default=None, max_length=200),
    geometry: bool = Query(default=False),
    ids: str | None = Query(default=None, max_length=1200),
    db: Session = Depends(get_db),
):
    """联机大厅：列出全部任务。当前图有标点的排前；geometry+ids 才返回点位。"""
    type_list = _parse_csv_ids(types)
    id_list = _parse_csv_ids(ids)[:40]
    try:
        tasks_svc.ensure_tasks(db)
    except tasks_svc.TarkovTasksError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    etag, hit = _catalog_fresh(
        request,
        "raid-prep",
        "trader-en",
        tasks_svc.TASK_CATALOG_FRESHNESS,
        overlay_svc.overlay_cache_token(db),
        _raw_synced(tasks_svc.get_tasks_raw(db)),
        upstream_svc.locale_synced(db, "tasks"),
        map_slug,
        q,
        trader,
        types,
        int(geometry),
        ids,
    )
    if hit is not None:
        return hit
    try:
        result = tasks_svc.list_raid_prep(
            db,
            map_slug,
            trader=trader,
            q=q,
            types=type_list or None,
            geometry=bool(geometry),
            task_ids=id_list or None,
        )
    except tasks_svc.TarkovTasksError as exc:
        msg = str(exc)
        if msg.startswith("地图无效"):
            raise HTTPException(status_code=400, detail=msg) from exc
        raise HTTPException(status_code=502, detail=msg) from exc
    return _catalog_ok(response, etag, TarkovRaidPrepOut.model_validate(result))


@router.get(
    "/raid-prep/state",
    response_model=TarkovUserRaidPrepStateOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_raid_prep_state_get(
    map_slug: str = Query(..., alias="map", max_length=64),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """联机大厅单人准备：当前模式/地图的勾选、目标完成、钥匙声明。"""
    try:
        data = raid_prep_state_svc.get_state(db, user, map_slug)
    except raid_prep_state_svc.TarkovRaidPrepStateError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
    return TarkovUserRaidPrepStateOut.model_validate(data)


@router.put(
    "/raid-prep/state",
    response_model=TarkovUserRaidPrepStateOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_raid_prep_state_put(
    body: TarkovUserRaidPrepStateIn,
    map_slug: str = Query(..., alias="map", max_length=64),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    _hit_owns_write(user, "raid-prep-state", limit=120, window_sec=60)
    try:
        data = raid_prep_state_svc.put_state(
            db,
            user,
            map_slug,
            selected=body.selected,
            objective_dones=[item.model_dump() for item in body.objective_dones],
            key_brings=body.key_brings,
        )
    except raid_prep_state_svc.TarkovRaidPrepStateError as exc:
        db.rollback()
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
    db.commit()
    return TarkovUserRaidPrepStateOut.model_validate(data)


@router.get(
    "/tasks/{task_id}",
    response_model=TarkovTaskDetailOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_task_detail(
    task_id: str,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    """任务详情：目标、奖励（投影，不含多边形）。相关 raw 表头未变时 304。"""
    try:
        etag, hit = _catalog_fresh(
            request,
            "task-detail",
            task_id,
            *tasks_svc.task_detail_cache_parts(db),
        )
        if hit is not None:
            return hit
        detail = tasks_svc.get_task_detail(db, task_id)
    except tasks_svc.TarkovTasksError as exc:
        msg = str(exc)
        if msg.startswith("未找到任务") or msg.startswith("任务 id"):
            raise HTTPException(status_code=404, detail=msg) from exc
        raise HTTPException(status_code=502, detail=msg) from exc
    return _catalog_ok(response, etag, TarkovTaskDetailOut.model_validate(detail))


def _sync_traders(db: Session) -> dict:
    try:
        return traders_svc.sync_from_upstream(db)
    except sync_lock.TarkovSyncBusy as exc:
        raise _sync_conflict(exc) from exc
    except traders_svc.TarkovTradersError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post(
    "/traders/sync",
    response_model=TarkovTradersSyncOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_traders_sync(
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    """管理员：回源同步商人元数据与现金报价（json.tarkov.dev + 物品 buyFromTrader）。"""
    result = _sync_traders(db)
    return TarkovTradersSyncOut(
        trader_count=int(result.get("trader_count") or 0),
        offer_count=int(result.get("offer_count") or 0),
        source=result.get("source"),
        synced_at=result.get("synced_at"),
        message="ok",
    )


@router.get(
    "/traders",
    response_model=TarkovTraderCatalogOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_trader_catalog(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    """商人目录：头像 / 英文名 / 报价数量。"""
    try:
        traders_svc.ensure_traders(db)
    except traders_svc.TarkovTradersError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    etag, hit = _catalog_fresh(
        request,
        "traders",
        "trader-en",
        traders_svc.traders_cache_token(db),
    )
    if hit is not None:
        return hit
    try:
        result = traders_svc.list_traders(db)
    except traders_svc.TarkovTradersError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return _catalog_ok(response, etag, TarkovTraderCatalogOut.model_validate(result))


@router.get(
    "/traders/{trader_slug}",
    response_model=TarkovTraderDetailOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_trader_detail(
    trader_slug: str,
    level: int | None = Query(default=None, ge=1, le=4),
    q: str | None = Query(default=None, max_length=80),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=100),
    db: Session = Depends(get_db),
):
    """商人详情：简介、补货时间、忠诚等级现金报价。"""
    try:
        detail = traders_svc.get_trader_detail(
            db,
            trader_slug,
            level=level,
            q=q,
            page=page,
            page_size=page_size,
        )
    except traders_svc.TarkovTradersError as exc:
        msg = str(exc)
        if msg.startswith("未找到商人") or msg.startswith("商人 slug"):
            raise HTTPException(status_code=404, detail=msg) from exc
        raise HTTPException(status_code=502, detail=msg) from exc
    return TarkovTraderDetailOut.model_validate(detail)


def _sync_bosses(db: Session) -> dict:
    try:
        return bosses_svc.sync_from_upstream(db)
    except sync_lock.TarkovSyncBusy as exc:
        raise _sync_conflict(exc) from exc
    except bosses_svc.TarkovBossesError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post(
    "/bosses/sync",
    response_model=TarkovBossesSyncOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_bosses_sync(
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    """管理员：回源同步 BOSS 出生率 / 生命值 / 护卫（json.tarkov.dev maps）。"""
    result = _sync_bosses(db)
    return TarkovBossesSyncOut(
        boss_count=int(result.get("boss_count") or 0),
        source=result.get("source"),
        synced_at=result.get("synced_at"),
        message="ok",
    )


@router.get(
    "/bosses",
    response_model=TarkovBossCatalogOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_boss_catalog(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    """BOSS 目录：头像 / 英文名 / 出生地图。"""
    try:
        bosses_svc.ensure_maps(db)
    except bosses_svc.TarkovBossesError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    etag, hit = _catalog_fresh(
        request,
        "bosses",
        bosses_svc.CATALOG_PROJECTION_REV,
        maps_svc.maps_cache_token(db),
    )
    if hit is not None:
        return hit
    try:
        result = bosses_svc.list_bosses(db)
    except bosses_svc.TarkovBossesError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return _catalog_ok(response, etag, TarkovBossCatalogOut.model_validate(result))


@router.get(
    "/bosses/{boss_slug}",
    response_model=TarkovBossDetailOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_boss_detail(
    boss_slug: str,
    db: Session = Depends(get_db),
):
    """BOSS 详情：行为、地图、刷新概率、生命值、配装。"""
    try:
        detail = bosses_svc.get_boss_detail(db, boss_slug)
    except bosses_svc.TarkovBossesError as exc:
        msg = str(exc)
        if msg.startswith("未找到 BOSS") or msg.startswith("BOSS slug"):
            raise HTTPException(status_code=404, detail=msg) from exc
        raise HTTPException(status_code=502, detail=msg) from exc
    return TarkovBossDetailOut.model_validate(detail)


@router.get(
    "/hideout",
    response_model=TarkovHideoutCatalogOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_hideout_catalog(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    """藏身处模块与升级材料。"""
    try:
        guides_svc.ensure_guides(db)
    except guides_svc.TarkovGuidesError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    etag, hit = _catalog_fresh(request, "hideout", "trader-en", guides_svc.guides_cache_token(db))
    if hit is not None:
        return hit
    try:
        result = guides_svc.list_hideout(db)
    except guides_svc.TarkovGuidesError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return _catalog_ok(response, etag, TarkovHideoutCatalogOut.model_validate(result))


@router.get(
    "/hideout/{station_slug}",
    response_model=TarkovHideoutDetailOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_hideout_detail(
    station_slug: str,
    db: Session = Depends(get_db),
):
    """单个藏身处模块的全部等级。"""
    try:
        detail = guides_svc.get_hideout_station(db, station_slug)
    except guides_svc.TarkovGuidesError as exc:
        msg = str(exc)
        if msg.startswith("未找到") or "slug 无效" in msg:
            raise HTTPException(status_code=404, detail=msg) from exc
        raise HTTPException(status_code=502, detail=msg) from exc
    return TarkovHideoutDetailOut.model_validate(detail)


@router.get(
    "/barters",
    response_model=TarkovBarterCatalogOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_barter_catalog(
    request: Request,
    response: Response,
    q: str | None = Query(default=None, max_length=80),
    trader: str | None = Query(default=None, max_length=64),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=100),
    db: Session = Depends(get_db),
):
    """商人以物易物。"""
    try:
        guides_svc.ensure_guides(db)
    except guides_svc.TarkovGuidesError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    etag, hit = _catalog_fresh(
        request,
        "barters",
        "trader-en",
        guides_svc.guides_cache_token(db),
        q,
        trader,
        page,
        page_size,
    )
    if hit is not None:
        return hit
    try:
        result = guides_svc.list_barters(db, trader=trader, q=q, page=page, page_size=page_size)
    except guides_svc.TarkovGuidesError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return _catalog_ok(response, etag, TarkovBarterCatalogOut.model_validate(result))


@router.get(
    "/crafts",
    response_model=TarkovCraftCatalogOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_craft_catalog(
    request: Request,
    response: Response,
    q: str | None = Query(default=None, max_length=80),
    station: str | None = Query(default=None, max_length=64),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=100),
    db: Session = Depends(get_db),
):
    """藏身处制作。"""
    try:
        guides_svc.ensure_guides(db)
    except guides_svc.TarkovGuidesError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    etag, hit = _catalog_fresh(
        request,
        "crafts",
        guides_svc.guides_cache_token(db),
        q,
        station,
        page,
        page_size,
    )
    if hit is not None:
        return hit
    try:
        result = guides_svc.list_crafts(db, station=station, q=q, page=page, page_size=page_size)
    except guides_svc.TarkovGuidesError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return _catalog_ok(response, etag, TarkovCraftCatalogOut.model_validate(result))


@router.get(
    "/key-packs",
    response_model=TarkovKeyPacksOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_key_packs(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    """钥匙分类速查：门锁 / 入场钥按地图分包；附带用途（任务需要 / 门锁类型）。"""
    try:
        items_svc.ensure_items(db)
        if maps_svc.get_maps_raw(db) is None:
            maps_svc.ensure_maps(db)
        tasks_svc.ensure_tasks(db)
    except (
        items_svc.TarkovItemsError,
        bosses_svc.TarkovBossesError,
        tasks_svc.TarkovTasksError,
    ) as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    etag, hit = _catalog_fresh(
        request,
        "key-packs",
        "trader-en",
        _raw_synced(items_svc.get_items_raw(db)),
        upstream_svc.locale_synced(db, "items"),
        maps_svc.maps_cache_token(db),
        _raw_synced(tasks_svc.get_tasks_raw(db)),
        upstream_svc.locale_synced(db, "tasks"),
        overlay_svc.overlay_cache_token(db),
    )
    if hit is not None:
        return hit
    try:
        result = key_packs_svc.list_key_packs(db)
    except key_packs_svc.TarkovKeyPacksError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return _catalog_ok(response, etag, TarkovKeyPacksOut.model_validate(result))


@router.get(
    "/collection",
    response_model=TarkovCollectionOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_collection(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    """3×4 收集：收集者任务需上交的道具，按目标顺序。"""
    try:
        items_svc.ensure_items(db)
        tasks_svc.ensure_tasks(db)
    except (items_svc.TarkovItemsError, tasks_svc.TarkovTasksError) as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    etag, hit = _catalog_fresh(
        request,
        "collection",
        _raw_synced(items_svc.get_items_raw(db)),
        upstream_svc.locale_synced(db, "items"),
        _raw_synced(tasks_svc.get_tasks_raw(db)),
        upstream_svc.locale_synced(db, "tasks"),
        # 3×4 的货物名与任务目标都合过 overlay。
        overlay_svc.overlay_cache_token(db),
    )
    if hit is not None:
        return hit
    try:
        result = collection_svc.list_collection(db)
    except collection_svc.TarkovCollectionError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    return _catalog_ok(response, etag, TarkovCollectionOut.model_validate(result))
