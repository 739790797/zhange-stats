"""Preserve complete raid summaries and version their per-user identity."""

from __future__ import annotations

import hashlib
import json

import sqlalchemy as sa
from alembic import op

revision = "20261225_0147"
down_revision = "20261225_0146"
branch_labels = None
depends_on = None

_TABLE = "tarkov_user_raid_logs"
_WIDTHS = {
    "folder": (128, 256),
    "raid_id": (16, 64),
    "location": (64, 128),
    "map_id": (32, 64),
    "map_label": (32, 64),
    "raid_mode": (16, 32),
    "session_mode": (16, 32),
    "started_at": (32, 64),
    "ended_at": (32, 64),
}


def _keys(row) -> tuple[str, str, str | None]:
    # Frozen v2/v2w format aligned with raid_logs.raid_dedupe_key.
    # Only the fields actually saved are known, never infer a missing suffix.
    if row.raid_id:
        identity = [row.folder, row.raid_id]
        prefix = "v2:"
        alt = None
    elif row.started_at:
        identity = [row.folder, row.started_at, row.map_id, bool(row.aborted)]
        prefix = "v2:"
        alt = None
    else:
        identity = [row.folder, "", row.map_id, bool(row.aborted), row.ended_at]
        prefix = "v2w:"
        legacy_weak = [row.folder, "", row.map_id, bool(row.aborted)]
        alt = "v2:" + hashlib.sha256(json.dumps(legacy_weak, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
    legacy_parts = [row.folder, row.raid_id] if row.raid_id else [row.folder, row.started_at, row.map_id, bool(row.aborted)]
    legacy = "|".join(str(int(part)) if isinstance(part, bool) else part for part in legacy_parts)
    payload = json.dumps(identity, ensure_ascii=False, separators=(",", ":")).encode()
    return legacy, prefix + hashlib.sha256(payload).hexdigest(), alt


def _check_keys(conn, table, *, reverse: bool) -> None:
    """Read-only pass before any DDL. Report row IDs, never local paths or game IDs."""
    seen: dict[str, int] = {}
    conflicts: list[str] = []
    previous_user = None
    ci_reverse = reverse and conn.dialect.name in ("mysql", "mariadb")
    stmt = sa.select(table).order_by(table.c.user_id, table.c.id).execution_options(yield_per=500)
    with conn.execute(stmt) as rows:
        for row in rows:
            if previous_user != row.user_id:
                seen.clear()
                previous_user = row.user_id
            old, new, alt = _keys(row)
            target = old if reverse else new
            seen_key = target.casefold() if ci_reverse else target
            accepted = (old, new) if alt is None else (old, new, alt)
            if seen_key in seen:
                conflicts.append(f"duplicate ids={seen[seen_key]},{row.id}")
            elif row.dedupe_key not in accepted:
                conflicts.append(f"inconsistent key id={row.id}")
            elif any(len(row._mapping[name]) > widths[0 if reverse else 1] for name, widths in _WIDTHS.items()):
                conflicts.append(f"oversize id={row.id}")
            seen[seen_key] = row.id
            if len(conflicts) >= 20:
                break
    if conflicts:
        raise RuntimeError("raid identity preflight failed (first 20): " + "; ".join(conflicts))


def _resize(conn, reverse: bool) -> None:
    types = {col["name"]: col["type"] for col in sa.inspect(conn).get_columns(_TABLE)}
    with op.batch_alter_table(_TABLE) as batch:
        for name, widths in _WIDTHS.items():
            size = widths[0 if reverse else 1]
            if types[name].length != size:
                batch.alter_column(name, existing_type=types[name], existing_nullable=False, type_=sa.String(size))


def _migrate(*, reverse: bool) -> None:
    conn = op.get_bind()
    table = sa.Table(_TABLE, sa.MetaData(), autoload_with=conn)
    _check_keys(conn, table, reverse=reverse)
    if not reverse:
        _resize(conn, reverse)
    # All legacy keys contain a pipe and no v2/v2w keys do. Interrupted conversions can resume.
    stmt = sa.update(table).where(table.c.id == sa.bindparam("row_id")).values(dedupe_key=sa.bindparam("new_key"))
    page = sa.select(table).order_by(table.c.id).limit(500)
    while rows := conn.execute(page).all():
        updates = []
        for row in rows:
            old, new, _alt = _keys(row)
            key = old if reverse else new
            if row.dedupe_key != key:
                updates.append({"row_id": row.id, "new_key": key})
        if updates:
            conn.execute(stmt, updates)
        page = sa.select(table).where(table.c.id > rows[-1].id).order_by(table.c.id).limit(500)
    if reverse:
        _resize(conn, reverse)


def upgrade() -> None:
    _migrate(reverse=False)


def downgrade() -> None:
    _migrate(reverse=True)
