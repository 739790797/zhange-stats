"""Unit tests for Tarkov Goon Tracker parse / projection."""

from __future__ import annotations

import json

from app.services.tarkov import goon_tracker as goons


def test_normalize_goon_map_slug() -> None:
    assert goons.normalize_goon_map_slug("Customs") == "customs"
    assert goons.normalize_goon_map_slug("bigmap") == "customs"
    assert goons.normalize_goon_map_slug("factory") == ""
    assert goons.normalize_goon_map_slug("Invalid Date") == ""


def test_project_status_uses_chinese_map_name() -> None:
    status = goons.project_status(
        {
            "id": "2026-09-01T06:17:18Z|lighthouse|goon-tracker.com",
            "currentDate": "2026-09-01T06:17:18.000Z",
            "map": {"name": "Lighthouse", "slug": "lighthouse"},
        },
        "pve",
    )
    assert status["game_mode"] == "pve"
    assert status["map_slug"] == "lighthouse"
    assert status["map_name"] == "灯塔"
    assert status["seen_at"] == "2026-09-01T06:17:18Z"
    assert status["source"] == "tarkov-stammtisch"


def test_project_status_rejects_junk() -> None:
    status = goons.project_status(
        {
            "id": "Invalid Date",
            "currentDate": "Invalid Date",
            "map": {"slug": "alli8080-watch"},
        },
        "pvp",
    )
    assert status["map_slug"] == ""
    assert status["seen_at"] is None


def test_parse_stammtisch_bundle_picks_each_mode() -> None:
    payload = {
        "pvp": [
            {
                "map": {"name": "Customs", "normalizedName": "customs"},
                "timestamp": "2026-09-01T05:27:51.000Z",
                "source": "external",
                "externalSource": "tarkov-goon-tracker.com",
            }
        ],
        "pve": [
            {
                "map": {"name": "Lighthouse", "normalizedName": "lighthouse"},
                "timestamp": "2026-09-01T06:17:18.000Z",
                "source": "external",
                "externalSource": "goon-tracker.com",
            },
            {
                "map": {"name": "Customs", "normalizedName": "customs"},
                "timestamp": "2026-08-31T18:25:28.671Z",
                "username": "tassenklon",
                "source": "killcounter",
            },
        ],
        "source": "merged",
    }
    bundle = goons.parse_stammtisch_bundle(payload)
    pve = goons.pick_latest_tracking(bundle["pve"])
    pvp = goons.pick_latest_tracking(bundle["pvp"])
    assert pve is not None
    assert pve["map"]["slug"] == "lighthouse"
    assert goons.project_status(pve, "pve")["map_name"] == "灯塔"
    assert pvp is not None
    assert goons.project_status(pvp, "pvp")["map_slug"] == "customs"


def test_pick_latest_skips_invalid_then_takes_newest() -> None:
    picked = goons.pick_latest_tracking(
        [
            {
                "id": "Invalid Date",
                "currentDate": "Invalid Date",
                "map": {"slug": "woods"},
            },
            {
                "id": "2026-09-01T04:00:00Z",
                "currentDate": "2026-09-01T04:00:00Z",
                "map": {"slug": "woods"},
            },
            {
                "id": "2026-09-01T06:00:00Z",
                "currentDate": "2026-09-01T06:00:00Z",
                "map": {"slug": "customs"},
            },
        ]
    )
    assert picked is not None
    assert picked["map"]["slug"] == "customs"


def test_refresh_all_publishes_on_change(monkeypatch) -> None:
    goons.reset_cache_for_tests()
    published: list[dict] = []
    monkeypatch.setattr(goons.hub, "publish", lambda payload: published.append(payload))
    monkeypatch.setattr(
        goons,
        "_fetch_bundle",
        lambda: {
            "pvp": [
                {
                    "id": "pvp-1",
                    "currentDate": "2026-09-01T06:00:00Z",
                    "map": {"slug": "customs"},
                }
            ],
            "pve": [
                {
                    "id": "pve-1",
                    "currentDate": "2026-09-01T06:10:00Z",
                    "map": {"slug": "lighthouse"},
                }
            ],
        },
    )
    changed = goons.refresh_all()
    assert changed == ["pvp", "pve"]
    assert len(published) == 1
    assert published[0]["event"] == "goons"
    assert published[0]["pve"]["map_slug"] == "lighthouse"
    assert published[0]["pvp"]["map_slug"] == "customs"
    assert goons.refresh_all() == []
    assert len(published) == 1


def test_get_status_fetches_when_empty(monkeypatch) -> None:
    goons.reset_cache_for_tests()
    monkeypatch.setattr(
        goons,
        "_fetch_bundle",
        lambda: {
            "pvp": [
                {
                    "id": "a",
                    "currentDate": "2026-09-01T01:00:00Z",
                    "map": {"slug": "woods"},
                }
            ],
            "pve": [],
        },
    )
    status = goons.get_status("pvp")
    assert status["map_name"] == "森林"


def test_refresh_keeps_previous_when_bundle_empty(monkeypatch) -> None:
    goons.reset_cache_for_tests()
    monkeypatch.setattr(goons.hub, "publish", lambda payload: None)
    monkeypatch.setattr(
        goons,
        "_fetch_bundle",
        lambda: {
            "pvp": [
                {
                    "id": "a",
                    "currentDate": "2026-09-01T01:00:00Z",
                    "map": {"slug": "woods"},
                }
            ],
            "pve": [
                {
                    "id": "b",
                    "currentDate": "2026-09-01T01:00:00Z",
                    "map": {"slug": "customs"},
                }
            ],
        },
    )
    goons.refresh_all()
    monkeypatch.setattr(goons, "_fetch_bundle", lambda: {"pvp": [], "pve": []})
    assert goons.refresh_all() == []
    assert goons.get_cached("pvp")["map_slug"] == "woods"


def test_status_fingerprint() -> None:
    a = goons.project_status(
        {
            "id": "1",
            "currentDate": "2026-09-01T06:00:00Z",
            "map": {"slug": "customs"},
        },
        "pve",
    )
    b = json.loads(json.dumps(a))
    assert goons.status_fingerprint(a) == goons.status_fingerprint(b)
    b["map_slug"] = "woods"
    assert goons.status_fingerprint(a) != goons.status_fingerprint(b)


def test_rf124_preserves_fractional_seconds_and_rejects_regression(monkeypatch) -> None:
    goons.reset_cache_for_tests()
    published: list[dict] = []
    monkeypatch.setattr(goons.hub, "publish", lambda payload: published.append(payload))

    # Same-second milliseconds must preserve precision and pick the newer sighting.
    picked = goons.pick_latest_tracking(
        [
            {
                "id": "older-ms",
                "currentDate": "2026-09-01T06:10:00.120Z",
                "map": {"slug": "woods"},
            },
            {
                "id": "newer-ms",
                "currentDate": "2026-09-01T06:10:00.680Z",
                "map": {"slug": "customs"},
            },
        ]
    )
    assert picked is not None
    assert picked["map"]["slug"] == "customs"

    # Zero-fractional timestamp vs non-zero fractional timestamp in the same second.
    picked_vs_whole = goons.pick_latest_tracking(
        [
            {
                "id": "whole",
                "currentDate": "2026-09-01T06:10:00Z",
                "map": {"slug": "woods"},
            },
            {
                "id": "frac",
                "currentDate": "2026-09-01T06:10:00.250Z",
                "map": {"slug": "shoreline"},
            },
        ]
    )
    assert picked_vs_whole is not None
    assert picked_vs_whole["map"]["slug"] == "shoreline"

    # Batch 1: newer status (06:10:00.680Z customs).
    monkeypatch.setattr(
        goons,
        "_fetch_bundle",
        lambda: {
            "pvp": [
                {
                    "id": "new",
                    "currentDate": "2026-09-01T06:10:00.680Z",
                    "map": {"slug": "customs"},
                }
            ],
            "pve": [],
        },
    )
    assert goons.refresh_all() == ["pvp"]
    assert goons.get_cached("pvp")["seen_at"] == "2026-09-01T06:10:00.68Z"
    assert published[0]["epoch"]
    assert published[0]["revisions"]["pvp"] == 1

    # Batch 2: out-of-order older sighting (06:10:00.120Z woods) must NOT regress cache.
    monkeypatch.setattr(
        goons,
        "_fetch_bundle",
        lambda: {
            "pvp": [
                {
                    "id": "old",
                    "currentDate": "2026-09-01T06:10:00.120Z",
                    "map": {"slug": "woods"},
                }
            ],
            "pve": [],
        },
    )
    assert goons.refresh_all() == []
    assert goons.get_cached("pvp")["map_slug"] == "customs"
    assert goons.get_cached("pvp")["seen_at"] == "2026-09-01T06:10:00.68Z"
    assert len(published) == 1

    # Batch 3: same timestamp correction (different map) MUST be accepted and bump revision.
    monkeypatch.setattr(
        goons,
        "_fetch_bundle",
        lambda: {
            "pvp": [
                {
                    "id": "corrected",
                    "currentDate": "2026-09-01T06:10:00.680Z",
                    "map": {"slug": "lighthouse"},
                }
            ],
            "pve": [],
        },
    )
    assert goons.refresh_all() == ["pvp"]
    assert goons.get_cached("pvp")["map_slug"] == "lighthouse"
    assert published[-1]["revisions"]["pvp"] == 2


def test_rf124_pick_latest_is_order_independent_on_tie() -> None:
    a = {
        "id": "a",
        "currentDate": "2026-09-01T06:00:00Z",
        "map": {"slug": "woods"},
        "origin": "src-a",
    }
    b = {
        "id": "b",
        "currentDate": "2026-09-01T06:00:00Z",
        "map": {"slug": "customs"},
        "origin": "src-b",
    }
    first = goons.pick_latest_tracking([a, b])
    second = goons.pick_latest_tracking([b, a])
    assert first is not None and second is not None
    assert first["map"]["slug"] == second["map"]["slug"]


def test_rf124_handles_negative_utc_offset() -> None:
    picked = goons.pick_latest_tracking(
        [
            {
                "id": "neg",
                "currentDate": "2026-09-01T02:00:00-05:00",  # 07:00:00Z
                "map": {"slug": "lighthouse"},
            },
            {
                "id": "utc",
                "currentDate": "2026-09-01T06:30:00Z",
                "map": {"slug": "woods"},
            },
        ]
    )
    assert picked is not None
    assert picked["map"]["slug"] == "lighthouse"
    assert goons.project_status(picked, "pvp")["seen_at"] == "2026-09-01T07:00:00Z"


def test_rf126_report_id_excludes_reporter_username() -> None:
    secret_user = "fictional_reporter_alice_99"
    payload = {
        "pvp": [
            {
                "map": {"name": "Customs", "normalizedName": "customs"},
                "timestamp": "2026-09-01T05:27:51.000Z",
                "source": "killcounter",
                "username": secret_user,
            }
        ],
        "pve": [
            {
                "map": {"name": "Lighthouse", "normalizedName": "lighthouse"},
                "timestamp": "2026-09-01T06:17:18.000Z",
                "source": "external",
                "externalSource": "goon-tracker.com",
                "username": "fictional_reporter_bob_42",
            }
        ],
    }
    bundle = goons.parse_stammtisch_bundle(payload)
    pvp_row = goons.pick_latest_tracking(bundle["pvp"])
    pve_row = goons.pick_latest_tracking(bundle["pve"])
    assert pvp_row is not None and pve_row is not None

    pvp_status = goons.project_status(pvp_row, "pvp")
    pve_status = goons.project_status(pve_row, "pve")
    assert secret_user not in json.dumps(pvp_status)
    assert "fictional_reporter_bob_42" not in json.dumps(pve_status)
    assert "_dedupe_key" not in pvp_status
    assert "_dedupe_key" not in pve_status
    assert pvp_status["report_id"].startswith("goon-")
    assert pve_status["report_id"].startswith("goon-")

    # Changing only username must NOT change the public report_id,
    # while internal dedupe keys remain distinct.
    other_user_bundle = goons.parse_stammtisch_bundle(
        {
            "pvp": [
                {
                    "map": {"name": "Customs", "normalizedName": "customs"},
                    "timestamp": "2026-09-01T05:27:51.000Z",
                    "source": "killcounter",
                    "username": "another_reporter_charlie",
                }
            ],
            "pve": [],
        }
    )
    other_row = goons.pick_latest_tracking(other_user_bundle["pvp"])
    assert other_row is not None
    assert goons.project_status(other_row, "pvp")["report_id"] == pvp_status["report_id"]
    assert other_row.get("_dedupe_key") != pvp_row.get("_dedupe_key")

    # Changing origin at same map & timestamp MUST change the public report_id.
    other_origin_bundle = goons.parse_stammtisch_bundle(
        {
            "pvp": [
                {
                    "map": {"name": "Customs", "normalizedName": "customs"},
                    "timestamp": "2026-09-01T05:27:51.000Z",
                    "source": "external",
                    "externalSource": "other-source.example",
                }
            ],
            "pve": [],
        }
    )
    origin_row = goons.pick_latest_tracking(other_origin_bundle["pvp"])
    assert origin_row is not None
    assert goons.project_status(origin_row, "pvp")["report_id"] != pvp_status["report_id"]

    # Legacy raw id containing username passed directly to project_status must not leak.
    leaked_status = goons.project_status(
        {
            "id": f"2026-09-01T05:27:51Z|customs|killcounter|{secret_user}",
            "currentDate": "2026-09-01T05:27:51Z",
            "map": {"slug": "customs"},
            "origin": "killcounter",
        },
        "pvp",
    )
    assert secret_user not in json.dumps(leaked_status)
    assert leaked_status["report_id"].startswith("goon-")


def test_rf127_rf160_freshness_thresholds_and_future_isolation(monkeypatch) -> None:
    from datetime import datetime, timedelta, timezone

    assert goons.GOON_ACTIVE_TTL_SEC == 3 * 3600
    assert goons.GOON_FUTURE_SKEW_SEC == 5 * 60

    now = datetime(2026, 12, 30, 12, 0, 0, tzinfo=timezone.utc)
    monkeypatch.setattr(goons, "_utc_now", lambda: now)

    def iso_at(offset_sec: int) -> str:
        return (now - timedelta(seconds=offset_sec)).strftime("%Y-%m-%dT%H:%M:%SZ")

    # Boundaries around 3h TTL and 5m future skew
    assert goons._evaluate_freshness(iso_at(44), now=now) == (False, False)
    assert goons._evaluate_freshness(iso_at(45), now=now) == (False, False)
    assert goons._evaluate_freshness(iso_at(59), now=now) == (False, False)
    assert goons._evaluate_freshness(iso_at(60), now=now) == (False, False)
    assert goons._evaluate_freshness(iso_at(-300), now=now) == (False, False)
    assert goons._evaluate_freshness(iso_at(-301), now=now) == (False, True)
    assert goons._evaluate_freshness(iso_at(-3600), now=now) == (False, True)
    assert goons._evaluate_freshness(iso_at(goons.GOON_ACTIVE_TTL_SEC - 1), now=now) == (False, False)
    assert goons._evaluate_freshness(iso_at(goons.GOON_ACTIVE_TTL_SEC), now=now) == (False, False)
    assert goons._evaluate_freshness(iso_at(goons.GOON_ACTIVE_TTL_SEC + 1), now=now) == (True, False)

    # project_status surfaces future_skew / stale when called directly
    skew_proj = goons.project_status(
        {"currentDate": iso_at(-301), "map": {"slug": "woods"}},
        "pvp",
        now=now,
    )
    assert skew_proj["future_skew"] is True
    assert skew_proj["stale"] is False

    stale_proj = goons.project_status(
        {"currentDate": iso_at(goons.GOON_ACTIVE_TTL_SEC + 1), "map": {"slug": "woods"}},
        "pvp",
        now=now,
    )
    assert stale_proj["stale"] is True
    assert stale_proj["future_skew"] is False

    # pick_latest_tracking isolates >5m future reports and keeps valid -300s / past reports
    picked = goons.pick_latest_tracking(
        [
            {"currentDate": iso_at(-3600), "map": {"slug": "lighthouse"}},
            {"currentDate": iso_at(-301), "map": {"slug": "shoreline"}},
            {"currentDate": iso_at(-300), "map": {"slug": "customs"}},
            {"currentDate": iso_at(60), "map": {"slug": "woods"}},
        ],
        now=now,
    )
    assert picked is not None
    assert picked["map"]["slug"] == "customs"


def test_rf127_rf160_per_mode_source_status_empty_error_and_recovery(monkeypatch) -> None:
    from datetime import datetime, timedelta, timezone

    goons.reset_cache_for_tests()
    monkeypatch.setattr(goons.hub, "publish", lambda _payload: None)

    t0 = datetime(2026, 12, 30, 12, 0, 0, tzinfo=timezone.utc)
    clock = {"now": t0}
    monkeypatch.setattr(goons, "_utc_now", lambda: clock["now"])

    # Unsynced initial state
    assert goons.get_cached("pvp")["source_status"] == "unsynced"
    assert goons.get_cached("pvp")["last_attempt_at"] is None
    assert goons.get_cached("pvp")["last_success_at"] is None

    # Fetch 1: pvp has valid sighting, pve is empty (per-mode independent!)
    monkeypatch.setattr(
        goons,
        "_fetch_bundle",
        lambda: {
            "pvp": [{"currentDate": "2026-12-30T11:55:00Z", "map": {"slug": "woods"}}],
            "pve": [],
        },
    )
    assert goons.refresh_all() == ["pvp"]
    pvp = goons.get_cached("pvp")
    pve = goons.get_cached("pve")
    assert pvp["source_status"] == "ok"
    assert pvp["last_attempt_at"] == "2026-12-30T12:00:00Z"
    assert pvp["last_success_at"] == "2026-12-30T12:00:00Z"
    assert pvp["stale"] is False
    assert pvp["future_skew"] is False
    assert pve["source_status"] == "empty"
    assert pve["last_attempt_at"] == "2026-12-30T12:00:00Z"
    assert pve["last_success_at"] == "2026-12-30T12:00:00Z"
    assert pve["map_slug"] == ""

    # Fetch 2: error upstream preserves last_success_at and previous sighting
    clock["now"] = t0 + timedelta(minutes=2)

    def boom():
        raise goons.GoonTrackerError("upstream down")

    monkeypatch.setattr(goons, "_fetch_bundle", boom)
    assert goons.refresh_all() == []
    pvp_err = goons.get_cached("pvp")
    assert pvp_err["source_status"] == "error"
    assert pvp_err["last_attempt_at"] == "2026-12-30T12:02:00Z"
    assert pvp_err["last_success_at"] == "2026-12-30T12:00:00Z"
    assert pvp_err["map_slug"] == "woods"

    # Fetch 3: recovery + future-skew isolation
    clock["now"] = t0 + timedelta(minutes=5)
    monkeypatch.setattr(
        goons,
        "_fetch_bundle",
        lambda: {
            "pvp": [
                {"currentDate": "2026-12-30T13:05:00Z", "map": {"slug": "lighthouse"}},
                {"currentDate": "2026-12-30T12:04:00Z", "map": {"slug": "customs"}},
            ],
            "pve": [{"currentDate": "2026-12-30T12:03:00Z", "map": {"slug": "shoreline"}}],
        },
    )
    assert goons.refresh_all() == ["pvp", "pve"]
    pvp_ok = goons.get_cached("pvp")
    pve_ok = goons.get_cached("pve")
    assert pvp_ok["source_status"] == "ok"
    assert pvp_ok["map_slug"] == "customs"
    assert pvp_ok["future_skew"] is False
    assert pvp_ok["last_success_at"] == "2026-12-30T12:05:00Z"
    assert pve_ok["source_status"] == "ok"
    assert pve_ok["map_slug"] == "shoreline"

    # Advance past 3h TTL without polling: dynamic stale flip!
    clock["now"] = datetime(2026, 12, 30, 15, 4, 1, tzinfo=timezone.utc)
    assert goons.get_cached("pvp")["stale"] is True
    assert goons.get_cached("pve")["stale"] is True


def test_cold_cache_failure_respects_cooldown(monkeypatch) -> None:
    from datetime import datetime, timedelta, timezone

    goons.reset_cache_for_tests()
    t0 = datetime(2026, 12, 30, 12, 0, 0, tzinfo=timezone.utc)
    clock = {"now": t0}
    calls = 0

    def boom():
        nonlocal calls
        calls += 1
        raise goons.GoonTrackerError("upstream down")

    monkeypatch.setattr(goons, "_utc_now", lambda: clock["now"])
    monkeypatch.setattr(goons, "_fetch_bundle", boom)
    try:
        first = goons.get_status("pvp")
        clock["now"] = t0 + timedelta(seconds=5)
        second = goons.get_status("pvp")
        assert first["source_status"] == "error"
        assert second["source_status"] == "error"
        assert calls == 1

        clock["now"] = t0 + timedelta(seconds=goons.COLD_RETRY_COOLDOWN_SEC + 1)
        goons.get_status("pvp")
        assert calls == 2
    finally:
        goons.reset_cache_for_tests()
