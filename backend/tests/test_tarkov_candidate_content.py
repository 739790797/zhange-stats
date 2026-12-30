"""新候选必须能被图鉴消费，拒收时保留上一份 raw 与同步时间。"""

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.services.tarkov import upstream
from app.services.tarkov.game_mode import game_mode_scope


@pytest.fixture
def db():
    engine = create_engine("sqlite:///:memory:")
    for resource in ("items", "barters", "crafts"):
        upstream.raw_model(resource).__table__.create(engine)
    with game_mode_scope("pvp"), Session(engine) as session:
        yield session
    engine.dispose()


def _stored(db, resource, lang=None):
    row = upstream.load_raw_row(db, resource, lang=lang, with_json=True)
    return row.raw_json, row.synced_at, row.note


@pytest.mark.parametrize(
    "candidate",
    [
        {},
        {"error": "missing data"},
        {"data": {" ": "无键"}},
        {"data": None},
        {"data": {}},
        {"data": []},
        {"data": ["x"]},
        {"data": {"i Name": " "}},
        {"data": {"i Name": {}}},
    ],
)
def test_full_sync_reports_unusable_locale_and_keeps_previous(db, candidate):
    previous = {"i Name": "旧译文"}
    upstream.persist_site_json(db, {"items_zh": {"data": previous}})
    before = _stored(db, "items", "zh")
    rows = upstream.persist_site_json(db, {"items_zh": candidate}, changed={"items_zh"})
    row = next(row for row in rows if row["id"] == "dump:items_zh")
    assert _stored(db, "items", "zh") == before
    assert upstream.load_locale_map(db, "items") == previous
    assert not row["ok"] and "无可用内容" in row["error"]


def test_single_resource_invalid_locale_does_not_replace_good_row(db, monkeypatch, caplog):
    source = {"source": "fixture", "note": "locale"}
    previous = {"i Name": "旧译文"}
    upstream.persist_locale_if_present(db, "items", {"locale": previous}, **source)
    db.commit()
    responses = iter([b'{"data":{"items":{"i":{}}}}', b'{"data":["x"]}'])
    monkeypatch.setattr(upstream, "download_dump", lambda *a, **kw: (next(responses), None))
    main = upstream.download_resource_with_locale("items")
    assert main == {"data": {"items": {"i": {}}}}
    assert "无可用内容" in caplog.text
    upstream.persist_locale_if_present(db, "items", {"locale": {"data": ["x"]}}, **source)
    db.commit()
    assert upstream.load_locale_map(db, "items") == previous


def test_new_locale_and_explicit_empty_recipe_lists_are_published(db):
    dump = {"items_zh": {"data": {"i Name": "新译文"}}, "crafts": {"data": []}, "barters": {"data": []}}
    rows = upstream.persist_site_json(db, dump)
    assert {row["id"] for row in rows if row["ok"]} == {"dump:items_zh", "dump:crafts", "dump:barters"}
    assert upstream.load_locale_map(db, "items") == {"i Name": "新译文"}
    for resource in ("crafts", "barters"):
        assert upstream.load_raw(db, resource) == {"data": []}


@pytest.mark.parametrize("mode", ["pvp", "pve"])
def test_old_bare_locale_remains_readable_until_valid_retry(db, mode):
    with game_mode_scope(mode):
        old = {"i Name": "旧译文"}
        upstream.persist_raw(db, "items", old, lang="zh", source="fixture", note="legacy")
        before = _stored(db, "items", "zh")
        upstream.persist_site_json(db, {"items_zh": {"data": []}})
        assert _stored(db, "items", "zh") == before
        assert upstream.load_locale_map(db, "items") == old
        upstream.persist_site_json(db, {"items_zh": {"data": {"i Name": "新译文"}}})
        assert upstream.load_locale_map(db, "items") == {"i Name": "新译文"}
