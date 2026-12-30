"""No Session is required to project a Steam timeline from loaded fields."""

from datetime import datetime, timedelta

import pytest

from app.core.timeutil import BEIJING
from app.models.member import Member
from app.models.play_session import PlaySession
from app.services.steam.timeline import TimelineWindow, project_sessions, project_timeline

START = datetime(2026, 9, 1, tzinfo=BEIJING)
WINDOW = TimelineWindow(START, START + timedelta(days=1), START + timedelta(hours=1))


@pytest.mark.parametrize(
    ("lo", "hi", "expected"),
    [(-60, 0, None), (-60, 1, (0, 1)), (86399, 86500, (86399, 86400)), (86400, 86460, None), (10, 10, None)],
)
def test_timeline_uses_half_open_window(lo, hi, expected):
    assert WINDOW.clip(START + timedelta(seconds=lo), START + timedelta(seconds=hi)) == expected


def test_open_session_and_legend_share_one_snapshot_and_do_not_require_lazy_loading():
    members = {n: Member(id=n, steam_id=str(n), steam_persona_name=f"p{n}") for n in (1, 2)}
    sessions = [
        PlaySession(
            id=1,
            member_id=1,
            steam_app_id="730",
            game_name="Counter-Strike",
            started_at=START - timedelta(minutes=5),
            last_seen_at=START,
        )
    ]
    options = dict(name_map={"730": "CS2"}, icon_map={"730": "icon"}, self_id=2)
    items, summaries, seconds = project_sessions(sessions, members, WINDOW, **options)
    timeline, legend = project_timeline(sessions, [], members, WINDOW, **options)
    assert [r["member_id"] for r in timeline] == [2, 1]
    assert seconds == items[0]["duration_seconds"] == summaries[0]["total_seconds"] == 3600
    assert timeline[1]["segments"][0]["end_sec"] == seconds
    assert legend == [{"steam_app_id": "730", "game_name": items[0]["game_name"], "icon_url": "icon"}]
