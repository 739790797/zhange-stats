"""森空岛：明日方舟盒子与图鉴。"""

from __future__ import annotations

import re

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy.orm import Session

from app.api.skland.helpers import _member_or_404
from app.api.upstream_repo_errors import upstream_repo_not_synced_http_error
from app.core.database import get_db
from app.core.deps import get_current_user, require_admin
from app.core.platform_deps import require_feature
from app.core.rate_limit import platform_limiter
from app.models.user import User
from app.schemas import (
    ArknightsAttendanceCalendarOut,
    ArknightsAttendanceDayOut,
    ArknightsBoxCompareOut,
    ArknightsCatalogOut,
    ArknightsCatalogSyncOut,
    ArknightsCompareCandidateOut,
    ArknightsCompareRoleOut,
    ArknightsCompareRowOut,
    ArknightsOperatorOut,
    ArknightsOwnedCharOut,
    SklandRoleOut,
)
from app.schemas.arknights_releases import ArknightsOperatorOwnershipOut, ArknightsOperatorReleasesOut
from app.schemas.checkin import CheckinAwardItem
from app.services.skland.arknights_assets import operator_avatar_url, read_asset_with_meta
from app.services.skland.arknights_box_compare import (
    build_box_compare,
    list_compare_candidates,
)
from app.services.skland.arknights_catalog import (
    ArknightsCatalogError,
    ensure_catalog,
    get_catalog_meta,
    sync_from_upstream,
)
from app.services.skland.arknights_operator_ownership import ArknightsOwnershipRoleError, get_operator_ownership
from app.services.skland.arknights_releases import ArknightsReleaseError, list_operator_releases
from app.services.skland.awards import decorate_arknights_awards
from app.services.skland.checkin import (
    get_arknights_attendance_calendar_for_member,
)
from app.services.skland.client import SklandApiError
from app.services.upstream_repos import RepoError, RepoFileNotFound, RepoPathError

router = APIRouter(tags=["skland"])


_MEMBER_ID_RE = re.compile(r"[0-9]{1,12}")
_ROLE_UID_RE = re.compile(r"[0-9A-Za-z_-]{1,32}")


_ASSET_CACHE_CONTROL = "public, max-age=86400, stale-while-revalidate=604800"


def _asset_response(kind: str, name: str, *, request: Request, head_only: bool = False) -> Response:
    if_none_match = request.headers.get("if-none-match")
    try:
        content, size, etag, not_modified = read_asset_with_meta(
            kind,
            name,
            head_only=head_only,
            if_none_match=if_none_match,
        )
    except (RepoFileNotFound, RepoPathError, FileNotFoundError) as exc:
        raise HTTPException(status_code=404, detail="文件不存在") from exc
    except (RepoError, OSError) as exc:
        not_synced = upstream_repo_not_synced_http_error(exc)
        if not_synced is not None:
            raise not_synced from exc
        raise HTTPException(status_code=503, detail="方舟图片仓暂不可用") from exc
    headers = {
        "Cache-Control": _ASSET_CACHE_CONTROL,
        "ETag": etag,
    }
    if not_modified:
        return Response(status_code=304, headers=headers)
    headers["Content-Length"] = str(size)
    return Response(content, media_type="image/png", headers=headers)


@router.get(
    "/arknights/assets/{kind}/{name}",
    response_class=Response,
    responses={200: {"content": {"image/png": {}}, "description": "PNG 图片"}},
)
def skland_arknights_asset(kind: str, name: str, request: Request) -> Response:
    """从本地图片资源仓提供明日方舟 PNG。"""
    return _asset_response(kind, name, request=request)


@router.head("/arknights/assets/{kind}/{name}", include_in_schema=False)
def skland_arknights_asset_head(kind: str, name: str, request: Request) -> Response:
    return _asset_response(kind, name, request=request, head_only=True)


@router.get(
    "/arknights/attendance-calendar",
    response_model=ArknightsAttendanceCalendarOut,
    dependencies=[Depends(require_feature("skland.checkin"))],
)
def skland_arknights_attendance_calendar(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
    uid: str | None = Query(default=None, max_length=32),
    force: bool = Query(default=False),
):
    """明日方舟签到周期日历（第 N 天奖励，非公历日期）；默认读库，force 回源。"""
    member = _member_or_404(db, user)
    try:
        parsed, role, roles, synced_at, stale = get_arknights_attendance_calendar_for_member(
            db, member, uid, force=force
        )
    except SklandApiError as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc

    days = [
        ArknightsAttendanceDayOut(
            day=int(d["day"]),
            claimed=bool(d["claimed"]),
            awards=[CheckinAwardItem(**a) for a in decorate_arknights_awards(d.get("awards") or [])],
        )
        for d in (parsed.get("days") or [])
        if isinstance(d, dict)
    ]
    return ArknightsAttendanceCalendarOut(
        uid=role.uid,
        role_name=role.role_name,
        channel_name=role.channel_name,
        claimed_days=int(parsed.get("claimed_days") or 0),
        total_days=int(parsed.get("total_days") or 0),
        has_today_claim=bool(parsed.get("has_today_claim")),
        progress_reliable=bool(parsed.get("progress_reliable", True)),
        days=days,
        roles=[
            SklandRoleOut(
                game_code=r.game_code,
                game_name=r.game_name,
                uid=r.uid,
                role_name=r.role_name,
                channel_name=r.channel_name,
            )
            for r in roles
        ],
        synced_at=synced_at.isoformat() if synced_at else None,
        stale=stale,
    )


@router.get(
    "/arknights/catalog",
    response_model=ArknightsCatalogOut,
    dependencies=[Depends(require_feature("skland.arknights"))],
)
def skland_arknights_catalog(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """干员图鉴（可招募干员全集）。空库时自动从上游同步一次。"""
    _ = user
    try:
        catalog = ensure_catalog(db)
    except ArknightsCatalogError as exc:
        not_synced = upstream_repo_not_synced_http_error(exc)
        if not_synced is not None:
            raise not_synced from exc
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    operators = [
        ArknightsOperatorOut(
            char_id=op.char_id,
            name=op.name,
            rarity=op.rarity,
            profession=op.profession,
            profession_label=op.profession_label,
            avatar_url=operator_avatar_url(op.char_id, op.avatar_url),
        )
        for op in catalog
    ]
    meta = get_catalog_meta(db)
    return ArknightsCatalogOut(
        operators=operators,
        operator_count=len(operators),
        source_version=meta.source_version if meta else None,
        synced_at=meta.synced_at.isoformat() if meta and meta.synced_at else None,
    )


@router.post(
    "/arknights/catalog/sync",
    response_model=ArknightsCatalogSyncOut,
    dependencies=[Depends(require_feature("skland.arknights"))],
)
def skland_arknights_catalog_sync(
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    """管理员：从 ArknightsGameData 同步国服 character_table。"""
    try:
        result = sync_from_upstream(db)
    except ArknightsCatalogError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return ArknightsCatalogSyncOut(
        operator_count=int(result["operator_count"]),
        source_version=result.get("source_version"),
        synced_at=result.get("synced_at"),
    )


@router.get(
    "/arknights/operator-releases",
    response_model=ArknightsOperatorReleasesOut,
    dependencies=[Depends(require_feature("skland.arknights"))],
)
def skland_arknights_operator_releases(
    db: Session = Depends(get_db),
    _: User = Depends(get_current_user),
) -> ArknightsOperatorReleasesOut:
    """读取明日方舟国服干员上线快照，无需绑定森空岛。"""
    try:
        return ArknightsOperatorReleasesOut(**list_operator_releases(db))
    except ArknightsReleaseError as exc:
        raise HTTPException(status_code=503, detail="干员上线时间缓存不可用") from exc


@router.get(
    "/arknights/operator-ownership",
    response_model=ArknightsOperatorOwnershipOut,
    dependencies=[Depends(require_feature("skland.arknights"))],
)
def skland_arknights_operator_ownership(
    response: Response,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
    uid: str | None = Query(default=None, max_length=32),
) -> ArknightsOperatorOwnershipOut:
    """读取当前用户所选明日方舟角色的获得状态和练度。"""
    response.headers["Cache-Control"] = "private, no-store"
    if uid is not None and not _ROLE_UID_RE.fullmatch(uid):
        raise HTTPException(status_code=400, detail="无效的角色 UID")
    platform_limiter.hit(f"arknights-operator-ownership:uid:{user.id}", limit=60, window_sec=600)
    try:
        return get_operator_ownership(db, user.id, uid)
    except ArknightsOwnershipRoleError as exc:
        raise HTTPException(status_code=400, detail="该角色不在已同步的绑定列表中") from exc


@router.get(
    "/arknights/box/compare-candidates",
    response_model=list[ArknightsCompareCandidateOut],
    dependencies=[Depends(require_feature("skland.arknights"))],
)
def skland_arknights_compare_candidates(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """盒子对比可选成员（站内有明日方舟账号的用户）。"""
    _member_or_404(db, user)
    rows = list_compare_candidates(db, user)
    return [ArknightsCompareCandidateOut(**r) for r in rows]


@router.get(
    "/arknights/box/compare",
    response_model=ArknightsBoxCompareOut,
    dependencies=[Depends(require_feature("skland.arknights"))],
)
def skland_arknights_box_compare(
    member_ids: str = Query(..., max_length=256, description="逗号分隔的成员 id，最多 5 人"),
    role_uids: str | None = Query(
        default=None,
        max_length=256,
        description="可选，格式 memberId:uid,memberId:uid，指定各成员渠道服角色",
    ),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """多用户盒子对比：统一图鉴顺序，未拥有不在 owned 中。

    只有自己的那一行会回源森空岛；别人的盒子只读每日同步的快照。
    """
    platform_limiter.hit(f"arknights-box-compare:uid:{user.id}", limit=60, window_sec=600)
    _member_or_404(db, user)
    ids: list[int] = []
    for part in member_ids.split(","):
        part = part.strip()
        if not part:
            continue
        if not _MEMBER_ID_RE.fullmatch(part):
            raise HTTPException(status_code=400, detail=f"无效的 member_id: {part}")
        ids.append(int(part))

    uid_map: dict[int, str] = {}
    if role_uids:
        for part in role_uids.split(","):
            part = part.strip()
            if not part:
                continue
            mid_raw, sep, uid_raw = part.partition(":")
            mid_raw, uid_raw = mid_raw.strip(), uid_raw.strip()
            if not sep or not _MEMBER_ID_RE.fullmatch(mid_raw) or not _ROLE_UID_RE.fullmatch(uid_raw):
                raise HTTPException(status_code=400, detail=f"无效的 role_uids: {part}")
            uid_map[int(mid_raw)] = uid_raw

    try:
        data = build_box_compare(db, user, ids, role_uids=uid_map)
    except ArknightsCatalogError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return ArknightsBoxCompareOut(
        catalog=[ArknightsOperatorOut(**c) for c in data["catalog"]],
        catalog_version=data.get("catalog_version"),
        catalog_synced_at=data.get("catalog_synced_at"),
        rows=[
            ArknightsCompareRowOut(
                member_id=r["member_id"],
                nickname=r["nickname"],
                avatar_url=r.get("avatar_url"),
                status=r["status"],
                message=r.get("message"),
                uid=r.get("uid"),
                role_name=r.get("role_name"),
                channel_name=r.get("channel_name"),
                player_name=r.get("player_name"),
                player_level=r.get("player_level"),
                char_count=r.get("char_count") or 0,
                owned={cid: ArknightsOwnedCharOut(**owned) for cid, owned in (r.get("owned") or {}).items()},
                roles=[ArknightsCompareRoleOut(**role) for role in (r.get("roles") or [])],
            )
            for r in data["rows"]
        ],
    )
