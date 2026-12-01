from fastapi import APIRouter, Depends

from app.api.skland import arknights, arknights_gacha, checkin, endfield, game_events, stronghold
from app.core.platform_deps import require_feature

router = APIRouter(
    prefix="/skland",
    tags=["skland"],
    dependencies=[Depends(require_feature("skland"))],
)
for _sub in (checkin, arknights, arknights_gacha, endfield, game_events, stronghold):
    router.include_router(_sub.router)

__all__ = ["router"]
