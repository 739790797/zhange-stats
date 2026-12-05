"""local_dev 种子脚本：生产环境一律拒绝执行（任何参数或默认入口）。"""

from __future__ import annotations

from types import SimpleNamespace

import pytest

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
