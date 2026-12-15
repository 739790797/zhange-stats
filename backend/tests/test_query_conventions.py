"""SQLAlchemy 2.0 query convention guard: forbid legacy `Session.query()` calls."""

from __future__ import annotations

import ast
from pathlib import Path

from app.core.migrate import _BACKEND_ROOT


def _count_legacy_query_calls(source: str) -> int:
    tree = ast.parse(source)
    return sum(
        1
        for node in ast.walk(tree)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "query"
    )


_TRACKED_LOCAL_DEV_FILES: tuple[str, ...] = (
    "__init__.py",
    "seed_local.py",
    "seed_now_playing.py",
    "seed_tavern.py",
    "steam_fake.py",
)


def _scan_legacy_query_calls(paths: list[Path], *, root: Path) -> dict[str, int]:
    counts: dict[str, int] = {}
    for path in paths:
        rel = path.relative_to(root).as_posix()
        n = _count_legacy_query_calls(path.read_text(encoding="utf-8"))
        if n:
            counts[rel] = n
    return counts


def test_no_legacy_session_query_calls() -> None:
    root = Path(_BACKEND_ROOT)
    targets = sorted((root / "app").rglob("*.py")) + [root / "local_dev" / name for name in _TRACKED_LOCAL_DEV_FILES]
    actual = _scan_legacy_query_calls(targets, root=root)
    assert actual == {}, (
        "Legacy Session.query() calls are forbidden under backend/app/ and tracked backend/local_dev/; "
        f"use SQLAlchemy 2.0 select()/update()/delete() instead: {actual}"
    )


def test_legacy_query_ast_counter_detects_synthetic_calls() -> None:
    sample = """
def fetch(db):
    a = db.query(User).filter(User.id == 1).first()
    b = select(User).where(User.id == 1)
    # db.query(User) in comments is ignored
    return a, b
"""
    assert _count_legacy_query_calls(sample) == 1
