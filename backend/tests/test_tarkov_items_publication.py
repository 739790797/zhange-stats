"""全量物品发布必须对读者同时切换原文、语言和两份派生。"""

import pytest
from sqlalchemy import create_engine, event, select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.models.tarkov import TarkovAmmo, TarkovGun
from app.services.tarkov import items, sync, upstream
from app.services.tarkov.game_mode import game_mode_scope, raw_row_id
from tests.test_tarkov_items import _json_envelope


@pytest.fixture
def db(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'catalog.db'}")
    for model in (*upstream.RAW_MODELS.values(), TarkovAmmo, TarkovGun):
        model.__table__.create(engine)
    with game_mode_scope("pvp"), Session(engine, autoflush=False) as session:
        yield session
    engine.dispose()


def _dump(version):
    sample = _json_envelope()
    sample["items"]["data"]["items"]["ammo1"]["properties"]["damage"] = version
    sample["items"]["data"]["items"]["gun1"]["properties"]["fireRate"] = version * 10
    return {
        "items": sample["items"],
        "items_zh": {"data": {"ammo1 Name": f"弹{version}", "gun1 Name": f"枪{version}"}},
    }


def _snapshot(db):
    with Session(db.get_bind()) as reader:
        raw = []
        for lang in (None, "zh"):
            row = upstream.load_raw_row(reader, "items", lang=lang, with_json=True)
            raw.append((row.raw_json, row.note, row.source, row.synced_at) if row else None)
        ammo = reader.scalar(select(TarkovAmmo).where(TarkovAmmo.mode_id == raw_row_id()))
        gun = reader.scalar(select(TarkovGun).where(TarkovGun.mode_id == raw_row_id()))
        return (
            *raw,
            (ammo.item_id, ammo.name, ammo.damage, ammo.updated_at) if ammo else None,
            (gun.item_id, gun.name, gun.fire_rate, gun.updated_at) if gun else None,
        )


def _seed(db):
    dump = _dump(40)
    items.persist_items_bundle(
        db,
        items.ItemsUpstreamBundle(
            items.SOURCE_JSON_API, {"items": dump["items"], "locale": dump["items_zh"]["data"]}, "old"
        ),
    )
    return _snapshot(db)


def _sync(db, monkeypatch, dump, unchanged=()):
    site = upstream.SiteDump(
        files=dump,
        upstream_times={key: "2026-08-26T09:01:54+00:00" for key in dump},
        changed=frozenset(dump),
        unchanged=frozenset(unchanged),
    )
    monkeypatch.setattr(upstream, "download_site_json", lambda **kw: site)
    out = sync.sync_all_from_upstream(db, game_mode="pvp")
    return {row["id"]: row for row in out["domains"]}


@pytest.mark.parametrize(("missing", "error"), [("gun1", "枪械"), ("ammo1", "弹药")])
def test_partial_candidate_cannot_replace_either_generation(db, monkeypatch, missing, error):
    before = _seed(db)
    dump = _dump(60)
    del dump["items"]["data"]["items"][missing]
    dump["crafts"] = {"data": []}
    rows = _sync(db, monkeypatch, dump)
    assert _snapshot(db) == before
    for key in ("dump:items", "dump:items_zh", "items"):
        assert not rows[key]["ok"] and error in rows[key]["error"]
    assert rows["dump:crafts"]["ok"] and upstream.load_raw(db, "crafts") == {"data": []}
    assert "items" not in upstream.stored_dump_validators(db)
    retry = _sync(db, monkeypatch, _dump(60))
    assert retry["items"]["ok"]
    assert _snapshot(db)[2][:3] == ("ammo1", "弹60", 60)


def test_reader_never_sees_half_published_items(db, monkeypatch):
    before = _seed(db)
    seen = []
    event.listen(db, "after_commit", lambda _: seen.append(_snapshot(db)))
    rows = _sync(db, monkeypatch, _dump(60))
    assert rows["items"]["ok"]
    final = _snapshot(db)
    assert final[2][:3] == ("ammo1", "弹60", 60)
    assert final[3][:3] == ("gun1", "枪60", 600)
    assert final[0] != before[0] and final[1] != before[1]
    assert seen and all(state in (before, final) for state in seen)
    assert upstream.stored_dump_validators(db)["items_zh"] == "2026-08-26T09:01:54+00:00"


@pytest.mark.parametrize("only_locale", [False, True])
def test_commit_interruption_rolls_back_pending_items(db, only_locale):
    before = _seed(db)
    dump = _dump(60)
    if only_locale:
        del dump["items"]

    def interrupt(session):
        session.flush()
        if session.scalar(select(TarkovGun.name)) == "枪60":
            raise OperationalError("COMMIT", {}, RuntimeError("interrupted"))

    event.listen(db, "before_commit", interrupt)
    with pytest.raises(upstream.TarkovUpstreamError, match="连接被断开"):
        upstream.persist_site_json(db, dump, unchanged={"items"} if only_locale else set())
    assert not db.in_transaction()
    assert _snapshot(db) == before
    event.remove(db, "before_commit", interrupt)
    upstream.persist_site_json(db, dump, unchanged={"items"} if only_locale else set())
    assert _snapshot(db)[3][:3] == ("gun1", "枪60", 400 if only_locale else 600)


def test_304_language_refresh_and_invalid_language_fallback(db, monkeypatch):
    before = _seed(db)
    rows = _sync(db, monkeypatch, {"items_zh": _dump(50)["items_zh"]}, ["items"])
    assert rows["dump:items"]["status"] == "unchanged" and rows["items"]["ok"]
    after = _snapshot(db)
    assert after[0] == before[0] and after[1] != before[1]
    assert after[2][:3] == ("ammo1", "弹50", 40)
    assert after[3][:3] == ("gun1", "枪50", 400)
    rows = _sync(db, monkeypatch, {"items": _dump(60)["items"], "items_zh": {"data": []}})
    assert rows["items"]["ok"] and not rows["dump:items_zh"]["ok"]
    last = _snapshot(db)
    assert last[1] == after[1]
    assert last[2][:3] == ("ammo1", "弹50", 60)
    assert last[3][:3] == ("gun1", "枪50", 600)


def test_mode_scope_and_missing_304_body(db, monkeypatch):
    with game_mode_scope("pve"):
        other = _seed(db)
    with pytest.raises(sync.TarkovFullSyncError) as exc_info:
        _sync(db, monkeypatch, {"items_zh": _dump(55)["items_zh"]}, ["items"])
    rows = {row["id"]: row for row in exc_info.value.domains}
    assert not rows["dump:items"]["ok"] and not rows["items"]["ok"]
    assert _snapshot(db) == (None, None, None, None)
    _sync(db, monkeypatch, _dump(60))
    assert _snapshot(db)[2][:3] == ("ammo1", "弹60", 60)
    with game_mode_scope("pve"):
        assert _snapshot(db) == other


def test_gun_write_failure_cannot_leak_pending_ammo(db, monkeypatch):
    before = _seed(db)

    def stop(session, *args, **kwargs):
        session.flush()
        assert session.scalar(select(TarkovAmmo.damage)) == 60
        raise OperationalError("INSERT", {}, RuntimeError("interrupted"))

    monkeypatch.setattr(items.gun_svc, "replace_derived_gun_rows", stop)
    with pytest.raises(upstream.TarkovUpstreamError, match="连接被断开"):
        upstream.persist_site_json(db, _dump(60))
    db.commit()
    assert _snapshot(db) == before


def test_locale_packet_failure_preserves_pair_and_allows_other_files(db, monkeypatch):
    before = _seed(db)
    real = upstream._pack_raw_json

    def pack(text):
        if "弹60" in text:
            raise upstream.TarkovUpstreamError("单包上限")
        return real(text)

    monkeypatch.setattr(upstream, "_pack_raw_json", pack)
    rows = _sync(db, monkeypatch, {**_dump(60), "barters": {"data": []}})
    assert _snapshot(db) == before
    assert rows["dump:barters"]["ok"] and upstream.load_raw(db, "barters") == {"data": []}
    for key in ("items", "dump:items", "dump:items_zh"):
        assert not rows[key]["ok"] and "单包上限" in rows[key]["error"]


def test_repeated_304_keeps_raw_and_uses_stored_language(db, monkeypatch):
    initial = _seed(db)
    rows = _sync(db, monkeypatch, {}, ["items", "items_zh"])
    assert rows["dump:items"]["status"] == rows["dump:items_zh"]["status"] == "unchanged"
    assert rows["items"]["ok"]
    current = _snapshot(db)
    assert current[:2] == initial[:2]
    assert current[2][:3] == initial[2][:3] and current[3][:3] == initial[3][:3]
