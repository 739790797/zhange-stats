"""塔科夫地图目录、散落物图层、自定义地名与攻略同步路由。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy.orm import Session

from app.api.guides.schemas import (
    TarkovGuidesSyncOut,
    TarkovMapCatalogOut,
    TarkovMapDetailOut,
    TarkovMapLootOut,
    TarkovMapPlaceImportIn,
    TarkovMapPlaceIn,
    TarkovMapPlaceOut,
    TarkovMapPlacePatchIn,
    TarkovMapPlaceSeedIn,
    TarkovMapPlaceSeedOut,
    TarkovMapPlaceSeedPreviewOut,
    TarkovMapPlacesOut,
)
from app.api.guides.tarkov_shared import (
    _TarkovRoute,
    _catalog_fresh,
    _catalog_ok,
    _sync_conflict,
    build_responses,
)
from app.core.database import get_db
from app.core.deps import require_admin
from app.core.platform_deps import require_feature
from app.models.user import User
from app.services.tarkov import bosses as bosses_svc
from app.services.tarkov import guides as guides_svc
from app.services.tarkov import maps as maps_svc
from app.services.tarkov import places as places_svc
from app.services.tarkov import sync_lock

router = APIRouter(route_class=_TarkovRoute)


def _sync_guides(db: Session) -> dict:
    try:
        return guides_svc.sync_from_upstream(db)
    except sync_lock.TarkovSyncBusy as exc:
        raise _sync_conflict(exc) from exc
    except guides_svc.TarkovGuidesError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.get(
    "/maps",
    response_model=TarkovMapCatalogOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_map_catalog(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    """地图目录：时长 / 人数 / 缩略图（读 bosses maps raw）。"""
    try:
        if maps_svc.get_maps_raw(db) is None:
            maps_svc.ensure_maps(db)
    except bosses_svc.TarkovBossesError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    etag, hit = _catalog_fresh(request, "maps", maps_svc.maps_cache_token(db))
    if hit is not None:
        return hit
    try:
        result = maps_svc.list_maps(db)
    except bosses_svc.TarkovBossesError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return _catalog_ok(response, etag, TarkovMapCatalogOut.model_validate(result))


@router.get(
    "/maps/places/seed-preview",
    response_model=TarkovMapPlaceSeedPreviewOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
    responses=build_responses(401, 403),
)
def guides_tarkov_map_places_seed_preview(
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    """管理员只读：预览本地地名快照指纹与各图空表保护状态（不写库）。"""
    items = places_svc.preview_seed_snapshots(db)
    return TarkovMapPlaceSeedPreviewOut(items=items)


@router.get(
    "/maps/{map_slug}",
    response_model=TarkovMapDetailOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_map_detail(
    request: Request,
    response: Response,
    map_slug: str,
    loot_loose: bool = Query(default=False),
    loot_containers: bool = Query(default=False),
    db: Session = Depends(get_db),
):
    """地图详情：撤离点/BOSS/门锁等坐标与底图信息；散落物/容器默认不下发。"""
    try:
        if maps_svc.get_maps_raw(db) is None:
            maps_svc.ensure_maps(db)
    except bosses_svc.TarkovBossesError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    try:
        places_token = places_svc.places_cache_token(db, map_slug)
    except places_svc.TarkovMapPlacesError:
        places_token = ""
    etag, hit = _catalog_fresh(
        request,
        "map-detail",
        bosses_svc.CATALOG_PROJECTION_REV,
        map_slug,
        int(loot_loose),
        int(loot_containers),
        maps_svc.maps_items_cache_token(db),
        places_token,
    )
    if hit is not None:
        return hit
    try:
        detail = maps_svc.get_map_detail(
            db,
            map_slug,
            loot_loose=loot_loose,
            loot_containers=loot_containers,
        )
    except bosses_svc.TarkovBossesError as exc:
        msg = str(exc)
        if msg.startswith("未找到地图") or "slug 无效" in msg:
            raise HTTPException(status_code=404, detail=msg) from exc
        raise HTTPException(status_code=502, detail=msg) from exc
    try:
        detail["places"] = places_svc.list_places(db, map_slug)
    except places_svc.TarkovMapPlacesError as exc:
        raise _places_error(exc) from exc
    return _catalog_ok(response, etag, TarkovMapDetailOut.model_validate(detail))


@router.get(
    "/maps/{map_slug}/loot",
    response_model=TarkovMapLootOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_map_loot(
    request: Request,
    response: Response,
    map_slug: str,
    loot_loose: bool = Query(default=False),
    loot_containers: bool = Query(default=False),
    db: Session = Depends(get_db),
):
    """地图散落物/容器图层；只解析当前 slug。"""
    try:
        if maps_svc.get_maps_raw(db) is None:
            maps_svc.ensure_maps(db)
    except bosses_svc.TarkovBossesError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    etag, hit = _catalog_fresh(
        request,
        "map-loot",
        map_slug,
        int(loot_loose),
        int(loot_containers),
        maps_svc.maps_items_cache_token(db),
    )
    if hit is not None:
        return hit
    try:
        layers = maps_svc.get_map_loot_layers(
            db,
            map_slug,
            loot_loose=loot_loose,
            loot_containers=loot_containers,
        )
    except bosses_svc.TarkovBossesError as exc:
        msg = str(exc)
        if msg.startswith("未找到地图") or "slug 无效" in msg:
            raise HTTPException(status_code=404, detail=msg) from exc
        raise HTTPException(status_code=502, detail=msg) from exc
    return _catalog_ok(response, etag, TarkovMapLootOut.model_validate(layers))


def _places_error(exc: places_svc.TarkovMapPlacesError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=str(exc))


@router.get(
    "/maps/{map_slug}/places",
    response_model=TarkovMapPlacesOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_map_places(
    map_slug: str,
    db: Session = Depends(get_db),
):
    """某图自定义地名（变体与父图共用）。"""
    try:
        key = places_svc.place_map_key(map_slug)
        items = places_svc.list_places(db, map_slug)
    except places_svc.TarkovMapPlacesError as exc:
        raise _places_error(exc) from exc
    return TarkovMapPlacesOut(map_key=key, items=items)


@router.post(
    "/maps/{map_slug}/places",
    response_model=TarkovMapPlaceOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_map_place_create(
    map_slug: str,
    body: TarkovMapPlaceIn,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    """管理员：新增一个点或框。"""
    try:
        row = places_svc.create_place(db, map_slug, body.model_dump())
    except places_svc.TarkovMapPlacesError as exc:
        raise _places_error(exc) from exc
    db.commit()
    return TarkovMapPlaceOut.model_validate(row)


@router.post(
    "/maps/{map_slug}/places/import",
    response_model=TarkovMapPlacesOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_map_places_import(
    map_slug: str,
    body: TarkovMapPlaceImportIn,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    """管理员：空图批量写入地名。"""
    try:
        key = places_svc.place_map_key(map_slug)
        items = places_svc.import_places(
            db,
            map_slug,
            [item.model_dump() for item in body.items],
        )
    except places_svc.TarkovMapPlacesError as exc:
        raise _places_error(exc) from exc
    db.commit()
    return TarkovMapPlacesOut(map_key=key, items=items)


@router.post(
    "/maps/{map_key}/places/seed",
    response_model=TarkovMapPlaceSeedOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
    responses=build_responses(400, 401, 403, 404, 409),
)
def guides_tarkov_map_places_seed(
    map_key: str,
    body: TarkovMapPlaceSeedIn,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    """管理员：按快照指纹显式确认导入空图地名，拒绝覆盖非空图。"""
    try:
        result = places_svc.seed_map_places(
            db,
            map_key,
            snapshot_version=body.snapshot_version,
            confirm=body.confirm,
        )
    except places_svc.TarkovMapPlacesError as exc:
        db.rollback()
        raise _places_error(exc) from exc
    db.commit()
    return TarkovMapPlaceSeedOut.model_validate(result)


@router.patch(
    "/maps/{map_slug}/places/{place_id}",
    response_model=TarkovMapPlaceOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_map_place_update(
    map_slug: str,
    place_id: int,
    body: TarkovMapPlacePatchIn,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    """管理员：改名、移位或改框。"""
    try:
        row = places_svc.update_place(
            db,
            map_slug,
            place_id,
            body.model_dump(exclude_unset=True),
        )
    except places_svc.TarkovMapPlacesError as exc:
        raise _places_error(exc) from exc
    db.commit()
    return TarkovMapPlaceOut.model_validate(row)


@router.delete(
    "/maps/{map_slug}/places/{place_id}",
    response_model=TarkovMapPlacesOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_map_place_delete(
    map_slug: str,
    place_id: int,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    """管理员：删除一个地点。"""
    try:
        places_svc.delete_place(db, map_slug, place_id)
        key = places_svc.place_map_key(map_slug)
        items = places_svc.list_places(db, map_slug)
    except places_svc.TarkovMapPlacesError as exc:
        raise _places_error(exc) from exc
    db.commit()
    return TarkovMapPlacesOut(map_key=key, items=items)


@router.post(
    "/guides/sync",
    response_model=TarkovGuidesSyncOut,
    dependencies=[Depends(require_feature("guides.tarkov"))],
)
def guides_tarkov_guides_sync(
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    """管理员：回源同步藏身处 / 以物易物 / 制作。"""
    result = _sync_guides(db)
    return TarkovGuidesSyncOut.model_validate(result)
