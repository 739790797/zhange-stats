"""Keep Stronghold resource history by source and share compressed catalogs by content hash."""

from __future__ import annotations

import gzip
import json
import logging
import os
import re
import tempfile
from collections.abc import Iterator
from datetime import datetime, timedelta
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
from typing import NamedTuple
from zlib import error as ZlibError

from app.core.biz_logging import clear_log_until_change, log_until_change
from app.core.paths import resolve_install_dir
from app.core.timeutil import to_naive
from app.models.arknights_stronghold import StrongholdVersion

logger = logging.getLogger(__name__)
_MAX_CATALOG_BYTES = 16 * 1024 * 1024
_DIGEST = re.compile(r"[0-9a-f]{64}\Z")
# The CN maintenance announcement (news/6239) gives a window, not a confirmed reopening time.
_V31 = ("act3autochess", "V3_1")
_V31_START = datetime(2026, 11, 8, 16)
_V31_MAINTENANCE = datetime(2026, 12, 2, 6)
_V31_PLANNED_OPENING = datetime(2026, 12, 2, 12)
_V31_OLD_MEMBERSHIP = "c4fe6833b88cc9a6fb52d987bc697d5f5d871022725ade920e639362eae28a35"
_V31_BASELINE_FILE = "act3autochess-V3_1-18e73996a5a1.json.gz"
_V31_BASELINE_SHA256 = "2ae92559ff050a00dce9761ed2e1d8dedef5acb5302ace2716d04fb7041f160a"


class CatalogRevision(NamedTuple):
    starts_at: datetime
    observed: bool = False


class CatalogSnapshot(NamedTuple):
    catalog: dict
    revision: CatalogRevision | None = None


class CatalogPeriod(NamedTuple):
    snapshot: CatalogSnapshot
    complete: bool


def _encoded(payload: dict) -> bytes:
    return json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def _directory() -> Path:
    return resolve_install_dir() / "data" / "runtime" / "stronghold"


def _archive_path(digest: str) -> Path:
    return _directory() / "catalogs" / f"{digest}.json.gz"


@lru_cache(maxsize=12)
def _read_archive(path: Path, digest: str) -> dict:
    with gzip.open(path, "rb") as archive:
        raw = archive.read(_MAX_CATALOG_BYTES + 1)
    if len(raw) > _MAX_CATALOG_BYTES or sha256(raw).hexdigest() != digest:
        raise ValueError("Stronghold archive digest mismatch")
    return json.loads(raw)


def _read_sealed(path: Path, digest: str) -> dict:
    try:
        return _read_archive(path, digest)
    except (OSError, ValueError, EOFError, ZlibError):
        return {}


def read_catalog_revision(digest: str) -> dict:
    return _read_sealed(_archive_path(digest), digest) if _DIGEST.fullmatch(digest) else {}


def sealed_game_baseline(row: StrongholdVersion) -> dict:
    if not _v31(row):
        return {}
    path = _directory() / "source-archives" / _V31_BASELINE_FILE
    return _read_sealed(path, _V31_BASELINE_SHA256).get("catalog") or {}


def archive_catalog(catalog: dict) -> str:
    payload = _encoded(catalog)
    if len(payload) > _MAX_CATALOG_BYTES:
        raise ValueError("Stronghold catalog exceeds archive limit")
    digest = sha256(payload).hexdigest()
    path = _archive_path(digest)
    if path.is_file() and _read_sealed(path, digest):
        return digest
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as target:
        temporary = Path(target.name)
        try:
            target.write(gzip.compress(payload, compresslevel=6, mtime=0))
            target.flush()
            os.fsync(target.fileno())
            target.close()
            temporary.replace(path)
        finally:
            target.close()
            temporary.unlink(missing_ok=True)
    return digest


def _old_v31_game(catalog: dict) -> bool:
    memberships = {
        key: sorted(item["id"] for item in row["operators"])
        for key, row in catalog.get("bond", {}).items()
        if row.get("operators") is not None
    }
    return sha256(_encoded(memberships)).hexdigest() == _V31_OLD_MEMBERSHIP


@lru_cache(maxsize=1)
def _v31_affiliation_catalog() -> dict:
    path = Path(__file__).resolve().parents[2] / "resources" / "stronghold_v3_1_affiliations.json"
    try:
        with path.open(encoding="utf-8") as packed:
            return json.load(packed)["catalog"]
    except (OSError, ValueError, KeyError) as exc:
        logger.warning("Could not load bundled V3_1 Stronghold affiliations: %s", type(exc).__name__)
        return {}


def _v31(row: StrongholdVersion) -> bool:
    return (row.season_id, row.version_id) == _V31


def source_catalog(catalog: dict, source: str) -> dict:
    if source == "game":
        return catalog.get("game", {})
    return {key: value for key, value in catalog.items() if key != "game"}


def _period_end(
    row: StrongholdVersion, source: str, catalog: dict, now: datetime, unchanged: bool, current: dict | None
) -> datetime | None:
    if not _v31(row):
        return None
    if source == "game":
        is_original = _old_v31_game(catalog)
    else:
        is_original = now < _V31_MAINTENANCE or (unchanged and current is not None and "until" in current)
    return _V31_MAINTENANCE if is_original else None


def remember_catalog(
    row: StrongholdVersion,
    source: str,
    catalog: dict,
    now: datetime,
    *,
    period_start: datetime | None = None,
    frozen: bool = False,
) -> bool:
    """Save one nonempty source. A failed archive write leaves the live and historical resources intact."""
    previous = source_catalog(row.catalog, source)
    history = dict(row.catalog_history or {})
    revisions = list(history.get(source, []))
    current = dict(revisions[-1]) if revisions else None
    now = to_naive(now)
    changed = catalog != previous
    period_end = _period_end(row, source, catalog, now, not changed, current)
    if period_start and period_start > now:
        return False
    if current and period_start and current["from"]:
        if period_start <= datetime.fromisoformat(current["from"]):
            period_start = None
    if _v31(row):
        if period_start and period_start < _V31_MAINTENANCE and not period_end:
            period_start = None
        if period_end is None and now < _V31_PLANNED_OPENING and not period_start:
            return False  # The predownload can expose a configuration before it applies.
        if period_end and current and "until" not in current:
            return False  # An outdated checkout cannot roll the current catalog back.
    if current and frozen and not changed:
        return True

    if changed and previous and not frozen:
        key = f"stronghold.archive.{source}"
        try:
            digest = archive_catalog(previous)
        except (OSError, ValueError) as exc:
            log_until_change(logger, key, "Stronghold %s catalog archive failed: %s", source, type(exc).__name__)
            return False
        clear_log_until_change(key)
        if current:
            current["digest"] = digest
            if period_start and ("until" not in current or period_start < datetime.fromisoformat(current["until"])):
                current["until"] = period_start.isoformat()
            revisions[-1] = current
        else:
            # Preserve pre-migration data even if its last observation cannot be established.
            start, end = row.starts_at, period_start
            if _v31(row):
                start, end = None, None
                if source == "game" and _old_v31_game(previous):
                    start, end = _V31_START, _V31_MAINTENANCE
            legacy = {"from": start.isoformat() if start else None, "digest": digest}
            if end:
                legacy["until"] = end.isoformat()
            revisions.append(legacy)
        current = None

    if current is None:
        observed = False
        if period_end and not revisions:
            start = _V31_START
        elif not _v31(row) and not revisions and (not previous or not changed or frozen):
            start = row.starts_at
        else:
            # Without an effective timestamp, the new contents are confirmed from observation onwards.
            start = period_start or now
            observed = period_start is None
        current = {"from": start.isoformat() if start else None, "observed": observed}
        if source == "game":
            current["first_seen"] = now.isoformat()
        revisions.append(current)
    else:
        revisions[-1] = current
    if source == "game" and frozen and changed and previous:
        # In-place enrichment of a finished version cannot establish a configuration change.
        current.setdefault("changelog", None)
    current["seen"] = now.isoformat()
    if period_end:
        current["until"] = period_end.isoformat()
    history[source] = revisions

    row.catalog_history = history
    if changed:
        if source == "game":
            row.catalog = {**row.catalog, "game": catalog}
        elif "game" in row.catalog:
            row.catalog = {**catalog, "game": row.catalog["game"]}
        else:
            row.catalog = catalog
    return True


def _revision_stamp(row: StrongholdVersion, entry: dict | None = None) -> CatalogRevision | None:
    if entry is None:
        return CatalogRevision(to_naive(row.starts_at)) if row.starts_at else None
    if not (start := entry.get("from")):
        return None
    boundary = datetime.fromisoformat(start)
    initial = _V31_START if _v31(row) else (to_naive(row.starts_at) if row.starts_at else None)
    return CatalogRevision(boundary, entry.get("observed", boundary != initial))


def _newest_stamp(*revisions: CatalogRevision | None) -> CatalogRevision | None:
    # The combined configuration cannot start before either of its two sources.
    return max((stamp for stamp in revisions if stamp), default=None)


def current_catalog_revision(row: StrongholdVersion) -> CatalogRevision | None:
    history = row.catalog_history or {}
    return _newest_stamp(*(_revision_stamp(row, entries[-1]) for entries in history.values() if entries)) or (
        _revision_stamp(row) if not history else None
    )


def _catalog_at(row: StrongholdVersion, source: str, started: datetime | None, ended: datetime) -> CatalogSnapshot:
    revisions = (row.catalog_history or {}).get(source, [])
    selected = started if started is not None else ended
    for revision in reversed(revisions):
        if started is None and revision is not revisions[0]:
            continue
        if started is None and _v31(row) and selected >= _V31_MAINTENANCE:
            return CatalogSnapshot({})
        if (start := revision["from"]) and selected < datetime.fromisoformat(start):
            continue
        if (until := revision.get("until")) and selected >= datetime.fromisoformat(until):
            continue
        if digest := revision.get("digest"):
            seen = revision.get("seen")
            if not until and (not seen or selected > datetime.fromisoformat(seen)):
                continue
            if saved := read_catalog_revision(digest):
                return CatalogSnapshot(saved, _revision_stamp(row, revision))
            break
        return CatalogSnapshot(source_catalog(row.catalog, source), _revision_stamp(row, revision))
    if _v31(row):
        if source == "game" and _V31_START <= selected < _V31_MAINTENANCE:
            game = source_catalog(row.catalog, "game")
            if not _old_v31_game(game):
                game = sealed_game_baseline(row) or _v31_affiliation_catalog()
            return CatalogSnapshot(game, CatalogRevision(_V31_START) if game else None)
        return CatalogSnapshot({})
    if revisions:
        return CatalogSnapshot({})
    catalog = source_catalog(row.catalog, source)
    stamp = _revision_stamp(row) if catalog else None
    if stamp and selected < stamp.starts_at:
        return CatalogSnapshot({})
    return CatalogSnapshot(catalog, stamp)


def snapshot_for_battle(row: StrongholdVersion, started: datetime | None, ended: datetime) -> CatalogSnapshot:
    """Resolve each source separately because the game checkout and Skland refresh independently."""
    end = to_naive(ended)
    start = to_naive(started) if started is not None else None
    if start and start > end:
        start = None
    return _combine_catalogs(_catalog_at(row, "game", start, end), _catalog_at(row, "official", start, end))


def _combine_catalogs(game_snapshot: CatalogSnapshot, official_snapshot: CatalogSnapshot) -> CatalogSnapshot:
    game, game_stamp = game_snapshot
    official, official_stamp = official_snapshot
    return CatalogSnapshot({**official, "game": game} if game else official, _newest_stamp(game_stamp, official_stamp))


def catalog_periods(row: StrongholdVersion, start: datetime, end: datetime) -> Iterator[CatalogPeriod]:
    """Resolve the source intervals overlapping [start, end) within the native version's lifetime."""
    start, end = to_naive(start), to_naive(end)
    if row.starts_at:
        start = max(start, to_naive(row.starts_at))
    if row.ends_at:
        end = min(end, to_naive(row.ends_at))
    if _v31(row) and row.ends_at is not None and to_naive(row.ends_at) <= _V31_PLANNED_OPENING:
        # V3_1 closed at the Dec 2 maintenance window before V3_1_1 opened; don't emit a bogus trailing empty period.
        end = min(end, _V31_MAINTENANCE)
    if start >= end:
        return

    expected = set()
    history = row.catalog_history or {}
    boundaries = {start}
    for source in ("game", "official"):
        revisions = history.get(source, [])
        if revisions or source_catalog(row.catalog, source):
            expected.add(source)
        for revision in revisions:
            boundaries.update(datetime.fromisoformat(revision[key]) for key in ("from", "until") if revision.get(key))
            if revision.get("digest") and not revision.get("until") and revision.get("seen"):
                boundaries.add(datetime.fromisoformat(revision["seen"]) + timedelta(microseconds=1))
    if _v31(row):
        expected.add("game")
        boundaries.update((_V31_START, _V31_MAINTENANCE))

    previous = None
    for point in sorted(boundary for boundary in boundaries if start <= boundary < end):
        game = _catalog_at(row, "game", point, point)
        official = _catalog_at(row, "official", point, point)
        if (game, official) == previous:
            continue
        previous = (game, official)
        snapshot = _combine_catalogs(game, official)
        available = {source for source, value in (("game", game), ("official", official)) if value.catalog}
        affiliations_only = _v31(row) and game.catalog is _v31_affiliation_catalog()
        yield CatalogPeriod(snapshot, bool(snapshot.catalog) and expected <= available and not affiliations_only)


def catalog_for_battle(row: StrongholdVersion, started: datetime | None, ended: datetime) -> dict:
    return snapshot_for_battle(row, started, ended).catalog
