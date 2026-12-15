"""local_dev 种子脚本：生产环境一律拒绝执行（任何参数或默认入口）。"""

from __future__ import annotations

from contextlib import contextmanager
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import app.models  # noqa: F401
from app.core.database import Base
from app.core.timeutil import now_naive
from app.models.member import Member
from app.models.play_session import PlaySession
from app.models.user import User, UserRole
from local_dev import seed_local, seed_now_playing, seed_tavern, steam_fake


def _production(monkeypatch: pytest.MonkeyPatch, module) -> None:
    monkeypatch.setattr(module, "get_settings", lambda: SimpleNamespace(is_production=True))


def test_wipe_non_admin_users_refuses_in_production(monkeypatch: pytest.MonkeyPatch) -> None:
    _production(monkeypatch, steam_fake)
    with pytest.raises(RuntimeError, match="APP_ENV=production"):
        steam_fake.wipe_non_admin_users(None)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "argv",
    [[], ["--wipe"], ["--reseed-history"], ["--purge-fake"]],
)
def test_seed_local_refuses_all_modes_in_production_before_opening_db(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    argv: list[str],
) -> None:
    _production(monkeypatch, seed_local)

    def no_session():
        raise AssertionError("must not open a DB session")

    monkeypatch.setattr(seed_local, "SessionLocal", no_session)
    assert seed_local.main(argv) == 2
    assert "production" in capsys.readouterr().err


@pytest.mark.parametrize("module", [seed_now_playing, seed_tavern])
def test_other_seed_scripts_refuse_in_production_before_opening_db(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    module,
) -> None:
    _production(monkeypatch, module)

    def no_session():
        raise AssertionError("must not open a DB session")

    monkeypatch.setattr(module, "SessionLocal", no_session)
    assert module.main() == 2
    assert "production" in capsys.readouterr().err


def test_local_dev_seed_and_wipe_helpers_run_cleanly_on_sqlite(monkeypatch: pytest.MonkeyPatch) -> None:
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    SessionLocal = sessionmaker(bind=engine, autoflush=False)
    monkeypatch.setattr(
        steam_fake, "get_settings", lambda: SimpleNamespace(is_production=False, ADMIN_USERNAME="admin")
    )
    monkeypatch.setattr(
        seed_now_playing, "get_settings", lambda: SimpleNamespace(is_production=False, ADMIN_USERNAME="admin")
    )
    monkeypatch.setattr(seed_now_playing, "SessionLocal", SessionLocal)
    monkeypatch.setattr(steam_fake, "hash_password", lambda p: f"test-hash:{p}")
    monkeypatch.setattr(seed_now_playing, "hash_password", lambda p: f"test-hash:{p}")
    monkeypatch.setattr(
        seed_now_playing,
        "display_name_for",
        lambda _db, app_id, fallback=None: fallback or f"Game {app_id}",
    )

    @contextmanager
    def _db():
        s = SessionLocal()
        try:
            yield s
        finally:
            s.close()

    try:
        with _db() as db:
            admin = User(
                username="admin",
                email="admin@example.com",
                display_name="Admin",
                password_hash="x",
                role=UserRole.admin,
                email_verified=True,
            )
            db.add(admin)
            db.flush()
            db.add(Member(nickname="Admin", user_id=admin.id))
            db.commit()

            seeded = steam_fake.ensure_local_fake_data(db)
            assert seeded["users"] == len(steam_fake.FAKE_USERS)
            assert seeded["history_sessions"] > 0

            wiped_fake = steam_fake.wipe_fake_users(db)
            assert wiped_fake["users"] == len(steam_fake.FAKE_USERS)
            assert db.scalars(select(User).where(User.username == "admin")).first() is not None

            steam_fake.ensure_local_fake_data(db)
            wiped_non_admin = steam_fake.wipe_non_admin_users(db)
            assert wiped_non_admin["users"] == len(steam_fake.FAKE_USERS)
            assert db.scalars(select(User).where(User.username == "admin")).first() is not None

        assert seed_now_playing.main() == 0
        with _db() as db:
            assert (
                db.scalars(select(PlaySession).where(PlaySession.source == seed_now_playing.DEMO_SOURCE)).first()
                is not None
            )
            seed_now_playing.close_demo_opens(db, {m.id for m in db.scalars(select(Member)).all()}, now_naive())
            db.commit()
    finally:
        engine.dispose()
