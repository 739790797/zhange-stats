"""战鸽自走棋 API 路由（强制站内登录 + guides.autochess 总开关）。"""

from __future__ import annotations

from typing import NoReturn

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy.orm import Session

from app.api.autochess.schemas import (
    AutochessActiveRunOut,
    AutochessActiveRunResponse,
    AutochessFinishRunIn,
    AutochessLeaderboardOut,
    AutochessMatchIn,
    AutochessMatchOut,
    AutochessRunDetailOut,
    AutochessRunSummaryOut,
    AutochessSaveStateIn,
    AutochessStartRunIn,
)
from app.core.database import get_db
from app.core.deps import get_current_user
from app.core.platform_deps import require_feature
from app.core.rate_limit import client_ip, platform_limiter
from app.models.user import User
from app.services.autochess import service as autochess_svc
from app.services.autochess.service import AutochessError

router = APIRouter(
    prefix="/autochess",
    tags=["autochess"],
    dependencies=[Depends(require_feature("guides.autochess")), Depends(get_current_user)],
)


def _raise(exc: AutochessError) -> NoReturn:
    raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc


def _hit_write_limit(
    request: Request,
    user: User,
    bucket: str,
    *,
    ip_limit: int = 120,
    uid_limit: int = 90,
    window_sec: int = 60,
) -> None:
    ip = client_ip(request)
    try:
        platform_limiter.hit(f"autochess-{bucket}:ip:{ip}", limit=ip_limit, window_sec=window_sec)
        platform_limiter.hit(f"autochess-{bucket}:uid:{user.id}", limit=uid_limit, window_sec=window_sec)
    except HTTPException as exc:
        if exc.status_code == 429:
            exc.headers = {"Retry-After": str(window_sec), **(exc.headers or {})}
        raise


@router.post("/runs", response_model=AutochessActiveRunOut)
def start_run(
    body: AutochessStartRunIn,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    _hit_write_limit(request, user, "start", ip_limit=60, uid_limit=30, window_sec=60)
    try:
        return autochess_svc.start_run(
            db,
            user,
            run_id=body.run_id,
            initial_state=body.initial_state,
            abandon_previous=body.abandon_previous,
            resume_if_active=body.resume_if_active,
        )
    except AutochessError as exc:
        _raise(exc)


@router.get("/runs/active", response_model=AutochessActiveRunResponse)
def get_active_run(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    return {"run": autochess_svc.get_active_run(db, user)}


@router.put("/runs/{run_id}/state", response_model=AutochessRunSummaryOut)
def save_run_state(
    run_id: str,
    body: AutochessSaveStateIn,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    _hit_write_limit(request, user, "state", ip_limit=360, uid_limit=180, window_sec=60)
    try:
        return autochess_svc.save_run_state(
            db,
            user,
            run_id,
            round_reached=body.round_reached,
            hp_remaining=body.hp_remaining,
            cleared=body.cleared,
            is_endless=body.is_endless,
            act=body.act,
            state=body.state,
            expected_revision=body.expected_revision,
            revision=body.revision,
            round_results=[r.model_dump() for r in body.round_results],
        )
    except AutochessError as exc:
        _raise(exc)


@router.post("/match", response_model=AutochessMatchOut)
def match_opponent(
    body: AutochessMatchIn,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    _hit_write_limit(request, user, "match", ip_limit=240, uid_limit=120, window_sec=60)
    try:
        return autochess_svc.match_opponent(
            db,
            user,
            run_id=body.run_id,
            round_num=body.round_num,
            node_kind=body.node_kind,
            pool_version=body.pool_version,
            action=body.action,
            combat_context=body.combat_context.model_dump(exclude_none=True) if body.combat_context else None,
            battle_save=body.battle_save.model_dump() if body.battle_save else None,
            power_rating=body.power_rating,
            board=[u.model_dump() for u in body.board],
            items=body.items,
            last_snapshot_id=body.last_snapshot_id,
            last_battle_winner=body.last_battle_winner,
        )
    except AutochessError as exc:
        _raise(exc)


@router.post("/runs/{run_id}/finish", response_model=AutochessRunSummaryOut)
def finish_run(
    run_id: str,
    body: AutochessFinishRunIn,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    _hit_write_limit(request, user, "finish", ip_limit=60, uid_limit=30, window_sec=60)
    try:
        return autochess_svc.finish_run(
            db,
            user,
            run_id,
            round_reached=body.round_reached,
            hp_remaining=body.hp_remaining,
            cleared=body.cleared,
            is_endless=body.is_endless,
            act=body.act,
            expected_revision=body.expected_revision,
            final_board=[u.model_dump() for u in body.final_board],
            final_items=body.final_items,
            final_context=body.final_context.model_dump(exclude_none=True) if body.final_context else None,
            round_results=[r.model_dump() for r in body.round_results],
            last_snapshot_id=body.last_snapshot_id,
            last_battle_winner=body.last_battle_winner,
        )
    except AutochessError as exc:
        _raise(exc)


@router.get("/leaderboard", response_model=AutochessLeaderboardOut)
def get_leaderboard(
    limit: int = Query(30, ge=1, le=100),
    version: str = Query(autochess_svc.CURRENT_GAME_VERSION, min_length=1, max_length=16),
    db: Session = Depends(get_db),
) -> dict:
    return autochess_svc.get_leaderboard(db, limit=limit, version=version)


@router.get("/runs/{run_id}", response_model=AutochessRunDetailOut)
def get_run_detail(
    run_id: str,
    db: Session = Depends(get_db),
) -> dict:
    try:
        return autochess_svc.get_run_detail(db, run_id)
    except AutochessError as exc:
        _raise(exc)
