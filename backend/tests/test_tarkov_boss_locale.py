"""只更新 maps_zh 时，BOSS 列表与物品掉落必须使用同一版译名。"""

from datetime import datetime

import pytest
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session

from app.models.tarkov import TarkovHideoutRaw, TarkovMapsRaw, TarkovTasksRaw
from app.services.tarkov import bosses, item_sources, maps, upstream
from app.services.tarkov.game_mode import game_mode_scope


@pytest.fixture
def db(monkeypatch):
    engine = create_engine("sqlite://")
    for model in (TarkovMapsRaw, TarkovHideoutRaw, TarkovTasksRaw):
        model.__table__.create(engine)
    bosses._parsed_cache.clear()
    try:
        with Session(engine, autoflush=False) as session:
            # 两个模式故意用相同时间戳，只有模式能区分它们。
            monkeypatch.setattr(upstream, "now_naive", lambda: datetime(2026, 1, 1))
            for mode in ("pvp", "pve"):
                with game_mode_scope(mode):
                    payload = {
                        "maps": {"port": {"id": "port", "normalizedName": "port", "bosses": [{"mob": "bossTest"}]}},
                        "mobs": {"bossTest": {"id": "bossTest", "normalizedName": "test", "items": ["key"]}},
                    }
                    upstream.persist_raw(session, "maps", payload, source="test", note="main")
                    _translate(session, mode)
            monkeypatch.setattr(upstream, "now_naive", lambda: datetime(2026, 1, 2))
            yield session
    finally:
        bosses._parsed_cache.clear()
        engine.dispose()


def _translate(db, name):
    locale = {"data": {"bossTest": name, "port Name": f"{name}码头"}}
    upstream.persist_raw(db, "maps", locale, lang="zh", source="test", note="locale")


def _drop(db):
    detail = {"id": "key"}
    item_sources.attach_item_sources(db, detail)
    (drop,) = detail["sources"]["drops"]
    return drop


@pytest.mark.parametrize("read", [lambda db: bosses.list_bosses(db)["items"][0], _drop], ids=["catalog", "drop"])
def test_maps_locale_update_refreshes_warm_boss_rows(db, read):
    with game_mode_scope("pvp"):
        before = maps.maps_cache_token(db)
        main = bosses.list_bosses(db)["synced_at"]
        assert read(db)["name"] == "pvp"
        _translate(db, "新译名")
        assert maps.maps_cache_token(db) != before
        result = read(db)
        assert bosses.list_bosses(db)["synced_at"] == main
        assert result["name"] == "新译名"
        assert "新译名码头" in result["maps_label"]


def test_each_mode_reuses_warm_boss_rows_without_fetching_raw_json(db):
    with game_mode_scope("pvp"):
        assert bosses.list_bosses(db)["items"][0]["name"] == "pvp"
    with game_mode_scope("pve"):
        assert bosses.list_bosses(db)["items"][0]["name"] == "pve"
    statements = []

    @event.listens_for(db.get_bind(), "before_cursor_execute")
    def record(_conn, _cursor, statement, *_args):
        statements.append(statement)

    for mode in ("pvp", "pve"):
        with game_mode_scope(mode):
            assert bosses.list_bosses(db)["items"][0]["name"] == mode
    assert all("raw_json" not in statement.lower() for statement in statements)
