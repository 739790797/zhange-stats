from __future__ import annotations

from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.moyu import MOYU_GAME_CSP, router as moyu_router
from app.core.database import get_db
from app.core.deps import get_current_user
from app.core.http_headers import SecurityHeadersMiddleware
from app.models.job_run import JobRun
from app.models.moyu import MoyuGameSave
from app.models.user import User
from app.services import job_run_progress, scheduler_config, upstream_repos
from app.services.moyu import bridge as moyu_bridge
from app.services.moyu import catalog as moyu_catalog
from app.services.moyu import saves as moyu_saves
from app.services.moyu.catalog import (
    MOYU_GAMES,
    MoyuGameNotFoundError,
    RepoNotSyncedError,
    RepoPathError,
    build_play_url,
    get_game_spec,
    list_games_payload,
    resolve_game_asset,
)


def _setup_fake_repo(tmp_path: Path, monkeypatch, repo_id: str, files: dict[str, str], head: str) -> Path:
    monkeypatch.setattr(upstream_repos, "resolve_install_dir", lambda configured=None: tmp_path)
    repo_root = tmp_path / "data" / "repos" / repo_id
    git_dir = repo_root / ".git"
    (git_dir / "refs" / "heads").mkdir(parents=True, exist_ok=True)
    (git_dir / "HEAD").write_text("ref: refs/heads/main\n", encoding="utf-8")
    (git_dir / "refs" / "heads" / "main").write_text(f"{head}\n", encoding="utf-8")
    for rel, content in files.items():
        target = repo_root / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
    return repo_root


def test_moyu_catalog_registers_all_four_games_in_upstream_repos() -> None:
    assert [g.id for g in MOYU_GAMES] == [
        "adarkroom",
        "kittens",
        "evolve",
        "paperclips",
    ]
    for game in MOYU_GAMES:
        spec = upstream_repos.get_repo(game.repo_id)
        assert spec.url.startswith("https://github.com/")
        assert game.repo_id in upstream_repos.MOYU_REPO_IDS
    assert build_play_url(get_game_spec("adarkroom")) == "/api/moyu/play/adarkroom/index.html?lang=zh_cn"
    assert build_play_url(get_game_spec("evolve")) == "/api/moyu/play/evolve/index.html"
    assert build_play_url(get_game_spec("paperclips")) == "/api/moyu/play/paperclips/public/index.html"
    assert get_game_spec("paperclips").entry_path == "public/index.html"
    assert upstream_repos.get_repo(upstream_repos.REPO_MOYU_KITTENS).url == "https://github.com/g8hh/cat-zh.git"
    assert get_game_spec("kittens").language_status == "社区汉化"
    with pytest.raises(MoyuGameNotFoundError):
        get_game_spec("nonexistent")


def test_list_games_payload_reads_local_head_without_git(tmp_path: Path, monkeypatch) -> None:
    commit = "abcdef1234567890abcdef1234567890abcdef12"
    _setup_fake_repo(
        tmp_path,
        monkeypatch,
        upstream_repos.REPO_MOYU_ADARKROOM,
        {"index.html": "<!doctype html><title>ADR</title>"},
        head=commit,
    )

    payload = list_games_payload()
    assert payload["total_count"] == 4
    assert payload["synced_count"] == 1
    assert payload["sync_job_id"] == upstream_repos.MOYU_REPOS_JOB_ID

    by_id = {item["id"]: item for item in payload["games"]}
    assert by_id["adarkroom"]["synced"] is True
    assert by_id["adarkroom"]["commit"] == commit[:12]
    assert by_id["adarkroom"]["logo_url"] is None
    assert by_id["adarkroom"]["logo_pixelated"] is False
    assert by_id["evolve"]["synced"] is False
    assert by_id["evolve"]["commit"] is None
    assert by_id["evolve"]["logo_url"] is None


def test_list_games_payload_resolves_repo_logos_and_fallbacks(tmp_path: Path, monkeypatch) -> None:
    commit = "fedcba9876543210fedcba9876543210fedcba98"
    _setup_fake_repo(
        tmp_path,
        monkeypatch,
        upstream_repos.REPO_MOYU_ADARKROOM,
        {"index.html": "<title>ADR</title>", "img/adr.png": "png", "favicon.ico": "ico"},
        head=commit,
    )
    _setup_fake_repo(
        tmp_path,
        monkeypatch,
        upstream_repos.REPO_MOYU_KITTENS,
        {"index.html": "<title>Kittens</title>", "icon.png": "robot-unused"},
        head=commit,
    )
    _setup_fake_repo(
        tmp_path,
        monkeypatch,
        upstream_repos.REPO_MOYU_EVOLVE,
        {"index.html": "<title>Evolve</title>", "evolved.ico": "ico"},
        head=commit,
    )
    _setup_fake_repo(
        tmp_path,
        monkeypatch,
        upstream_repos.REPO_MOYU_PAPERCLIPS,
        {
            "index.html": '<meta http-equiv="refresh" content="0; url=public/index.html">',
            "public/index.html": "<title>Paperclips</title>",
            "public/favicon.png": "png",
        },
        head=commit,
    )

    by_id = {item["id"]: item for item in list_games_payload()["games"]}
    short = commit[:12]
    assert by_id["adarkroom"]["logo_url"] == f"/api/moyu/play/adarkroom/favicon.ico?v={short}"
    assert by_id["adarkroom"]["logo_surface"] == "dark"
    assert by_id["adarkroom"]["logo_pixelated"] is True
    # Unreferenced icon.png in kittens repo must not be picked as fallback logo
    assert by_id["kittens"]["logo_url"] is None
    assert by_id["kittens"]["logo_pixelated"] is False
    assert by_id["evolve"]["logo_url"] == f"/api/moyu/play/evolve/evolved.ico?v={short}"
    assert by_id["evolve"]["logo_surface"] == "light"
    # Standard public/favicon.png fallback works if paperclips upstream adds one later
    assert by_id["paperclips"]["logo_url"] == f"/api/moyu/play/paperclips/public/favicon.png?v={short}"
    assert by_id["paperclips"]["logo_surface"] == "light"


def test_list_games_payload_prefers_kittens_res_favicon_gif(tmp_path: Path, monkeypatch) -> None:
    commit = "123456abcdef123456abcdef123456abcdef1234"
    _setup_fake_repo(
        tmp_path,
        monkeypatch,
        upstream_repos.REPO_MOYU_KITTENS,
        {"index.html": "<title>Kittens</title>", "res/favicon.gif": "gif", "icon.png": "robot-unused"},
        head=commit,
    )
    by_id = {item["id"]: item for item in list_games_payload()["games"]}
    assert by_id["kittens"]["logo_url"] == f"/api/moyu/play/kittens/res/favicon.gif?v={commit[:12]}"
    assert by_id["kittens"]["logo_pixelated"] is True
    assert by_id["kittens"]["logo_surface"] == "light"


@pytest.mark.parametrize("bad_path", ["../secret", ".git/config", "script/.hidden.js", "/etc/passwd"])
def test_resolve_game_asset_blocks_traversal_and_dotfiles(tmp_path: Path, monkeypatch, bad_path: str) -> None:
    _setup_fake_repo(
        tmp_path,
        monkeypatch,
        upstream_repos.REPO_MOYU_ADARKROOM,
        {"index.html": "ok", "script/app.js": "console.log(1)"},
        head="1234567890abcdef1234567890abcdef12345678",
    )

    with pytest.raises(RepoPathError):
        resolve_game_asset("adarkroom", bad_path)


def test_resolve_game_asset_requires_synced_repo(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(upstream_repos, "resolve_install_dir", lambda configured=None: tmp_path)
    with pytest.raises(RepoNotSyncedError):
        resolve_game_asset("adarkroom", "index.html")


def test_moyu_play_endpoint_sets_game_csp_and_sameorigin_frame_header(tmp_path: Path, monkeypatch) -> None:
    _setup_fake_repo(
        tmp_path,
        monkeypatch,
        upstream_repos.REPO_MOYU_ADARKROOM,
        {
            "index.html": "<!doctype html><html><head><title>ADR</title></head><body>hi</body></html>",
            "script/app.js": "window.__ok = true;",
            "favicon.ico": "ico",
            "img/adr.png": "png",
        },
        head="1111111111111111111111111111111111111111",
    )

    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    User.__table__.create(bind=engine)
    MoyuGameSave.__table__.create(bind=engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False, autoflush=False)

    def _override_db():
        with factory() as session:
            yield session

    app = FastAPI()
    app.add_middleware(SecurityHeadersMiddleware)
    app.include_router(moyu_router, prefix="/api")

    def _fake_user() -> User:
        return User(id=1, username="tester")

    app.dependency_overrides[get_current_user] = _fake_user
    app.dependency_overrides[get_db] = _override_db
    # FastAPI caches dependency objects by callable identity, so override the router-level dependency directly.
    for dep in moyu_router.dependencies:
        if dep.dependency is not None and dep.dependency is not get_current_user:
            app.dependency_overrides[dep.dependency] = lambda: None

    client = TestClient(app)
    html_resp = client.get("/api/moyu/play/adarkroom/")
    assert html_resp.status_code == 200
    assert html_resp.headers["x-frame-options"] == "SAMEORIGIN"
    assert html_resp.headers["content-security-policy"] == MOYU_GAME_CSP
    assert "content-security-policy-report-only" not in html_resp.headers
    assert html_resp.headers["cache-control"] == "private, no-store"
    assert "text/html" in html_resp.headers["content-type"]
    assert "window.__ZHANGE_MOYU_BOOTSTRAP__" in html_resp.text
    assert "/api/moyu/bridge.js" in html_resp.text

    bridge_resp = client.get("/api/moyu/bridge.js")
    assert bridge_resp.status_code == 200
    assert "javascript" in bridge_resp.headers["content-type"]
    assert "var SAVE_INTERVAL_MS = 60000;" in bridge_resp.text
    assert "autoSaveEnabled" in bridge_resp.text
    assert "zhange-moyu-pause-sync" in bridge_resp.text
    assert "zhange-moyu-force-upload" in bridge_resp.text
    assert "zhange-moyu-retry-sync" in bridge_resp.text
    assert "cleanupLegacyServiceWorkers" in bridge_resp.text
    assert "nextSaveAt" in bridge_resp.text
    assert "retryAt" in bridge_resp.text
    assert "clearPendingSaveTimer" in bridge_resp.text
    assert "clearRetryTimer" in bridge_resp.text
    assert "unchanged: true" in bridge_resp.text
    assert "重试上传" in bridge_resp.text

    sw_resp = client.get("/api/moyu/play/adarkroom/serviceWorker.js")
    assert sw_resp.status_code == 200
    assert sw_resp.headers["cache-control"] == "private, no-store"
    assert sw_resp.headers["service-worker-allowed"] == "/api/moyu/play/"
    assert "registration.unregister()" in sw_resp.text
    assert "likexiaCat" in sw_resp.text

    _setup_fake_repo(
        tmp_path,
        monkeypatch,
        upstream_repos.REPO_MOYU_PAPERCLIPS,
        {
            "index.html": '<!doctype html><head><meta http-equiv="refresh" content="0; url=public/index.html"></head>',
            "public/index.html": "<!doctype html><html><head><title>Paperclips</title></head><body>ok</body></html>",
            "public/interface.css": "body { color: #000; }",
        },
        head="2222222222222222222222222222222222222222",
    )
    for legacy_url in (
        "/api/moyu/play/paperclips?_r=9&_expected_rev=3",
        "/api/moyu/play/paperclips/?_r=9&_expected_rev=3",
        "/api/moyu/play/paperclips/index.html?_r=9&_expected_rev=3",
    ):
        redir = client.get(legacy_url, follow_redirects=False)
        assert redir.status_code == 307
        assert redir.headers["location"] == "/api/moyu/play/paperclips/public/index.html?_r=9&_expected_rev=3"

    pc_html = client.get("/api/moyu/play/paperclips/public/index.html?_r=9&_expected_rev=3")
    assert pc_html.status_code == 200
    assert pc_html.headers["cache-control"] == "private, no-store"
    assert "window.__ZHANGE_MOYU_BOOTSTRAP__" in pc_html.text
    assert "/api/moyu/bridge.js" in pc_html.text

    pc_css = client.get("/api/moyu/play/paperclips/public/interface.css")
    assert pc_css.status_code == 200
    assert "text/css" in pc_css.headers["content-type"]

    js_resp = client.get("/api/moyu/play/adarkroom/script/app.js")
    assert js_resp.status_code == 200
    assert "javascript" in js_resp.headers["content-type"]
    assert js_resp.headers["cache-control"] == "public, max-age=300"

    ico_resp = client.get("/api/moyu/play/adarkroom/favicon.ico")
    assert ico_resp.status_code == 200
    assert ico_resp.headers["content-type"] == "image/x-icon"

    png_resp = client.get("/api/moyu/play/adarkroom/img/adr.png?v=111111111111")
    assert png_resp.status_code == 200
    assert png_resp.headers["content-type"] == "image/png"

    blocked_resp = client.get("/api/moyu/play/adarkroom/.git/HEAD")
    assert blocked_resp.status_code == 404

    unsynced_html = client.get("/api/moyu/play/evolve/", headers={"accept": "text/html"})
    assert unsynced_html.status_code == 503
    assert unsynced_html.headers["x-frame-options"] == "SAMEORIGIN"
    assert "尚未同步到本地" in unsynced_html.text

    unsynced_json = client.get("/api/moyu/play/evolve/index.html", headers={"accept": "application/json"})
    assert unsynced_json.status_code == 503
    assert unsynced_json.json()["detail"]["code"] == "UPSTREAM_REPO_NOT_SYNCED"

    # Cloud save CRUD + optimistic lock + HTML escaping
    put_resp = client.put(
        "/api/moyu/saves/adarkroom",
        json={"storage": {"gameState": '{"wood":42,"evil":"</script><x>"}'}, "expected_revision": 0},
    )
    assert put_resp.status_code == 200
    assert put_resp.json()["revision"] == 1

    conflict_resp = client.put(
        "/api/moyu/saves/adarkroom",
        json={"storage": {"gameState": "stale"}, "expected_revision": 0},
    )
    assert conflict_resp.status_code == 409

    injected_resp = client.get("/api/moyu/play/adarkroom/")
    assert "</script><x>" not in injected_resp.text
    assert "\\u003c/script\\u003e\\u003cx\\u003e" in injected_resp.text

    games_resp = client.get("/api/moyu/games")
    assert games_resp.status_code == 200
    assert games_resp.headers["cache-control"] == "private, no-store"
    adr_item = next(g for g in games_resp.json()["games"] if g["id"] == "adarkroom")
    assert adr_item["has_save"] is True
    assert adr_item["save_revision"] == 1
    assert adr_item["save_bytes"] > 0

    game_resp = client.get("/api/moyu/games/adarkroom")
    assert game_resp.status_code == 200
    assert game_resp.headers["cache-control"] == "private, no-store"

    save_resp = client.get("/api/moyu/saves/adarkroom")
    assert save_resp.status_code == 200
    assert save_resp.headers["cache-control"] == "private, no-store"

    del_resp = client.delete("/api/moyu/saves/adarkroom")
    assert del_resp.status_code == 200
    assert del_resp.json() == {"ok": True, "deleted": True}

    empty_save = client.get("/api/moyu/saves/adarkroom")
    assert empty_save.status_code == 200
    assert empty_save.headers["cache-control"] == "private, no-store"
    assert empty_save.json()["exists"] is False

    engine.dispose()


def test_moyu_saves_enforce_user_isolation_and_size_limit(monkeypatch) -> None:
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    User.__table__.create(bind=engine)
    MoyuGameSave.__table__.create(bind=engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False, autoflush=False)

    with factory() as db:
        moyu_saves.upsert_game_save(db, 1, "evolve", storage={"k": "user1"})
        moyu_saves.upsert_game_save(db, 2, "evolve", storage={"k": "user2"})
        assert moyu_saves.get_game_save(db, 1, "evolve")["storage"] == {"k": "user1"}
        assert moyu_saves.get_game_save(db, 2, "evolve")["storage"] == {"k": "user2"}

        monkeypatch.setattr(moyu_saves, "MAX_SAVE_BYTES", 32)
        with pytest.raises(moyu_saves.MoyuSaveError) as exc_info:
            moyu_saves.upsert_game_save(db, 1, "evolve", storage={"big": "x" * 100})
        assert exc_info.value.status_code == 413

    assert "window.__ZHANGE_MOYU_BOOTSTRAP__" in moyu_bridge.inject_save_bridge(
        "<body>hi</body>",
        game_id="evolve",
        save_snapshot={"exists": False, "revision": 0, "storage": {}},
    )
    default_lang_html = moyu_bridge.inject_save_bridge(
        "<head></head><body></body>",
        game_id="kittens",
        save_snapshot={"exists": False, "revision": 0, "storage": {}},
        default_storage={"com.nuclearunicorn.kittengame.language": "zh"},
    )
    assert '"com.nuclearunicorn.kittengame.language":"zh"' in default_lang_html
    keep_user_lang_html = moyu_bridge.inject_save_bridge(
        "<head></head><body></body>",
        game_id="kittens",
        save_snapshot={"exists": True, "revision": 1, "storage": {"com.nuclearunicorn.kittengame.language": "en"}},
        default_storage={"com.nuclearunicorn.kittengame.language": "zh"},
    )
    assert '"com.nuclearunicorn.kittengame.language":"en"' in keep_user_lang_html
    engine.dispose()


def test_moyu_sync_replaces_repo_when_origin_url_changes_and_preserves_old_on_failure(
    tmp_path: Path, monkeypatch
) -> None:
    repo_root = _setup_fake_repo(
        tmp_path,
        monkeypatch,
        upstream_repos.REPO_MOYU_KITTENS,
        {"index.html": "old"},
        head="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    )
    spec = upstream_repos.get_repo(upstream_repos.REPO_MOYU_KITTENS)

    def fail_clone_runner(args: list[str]) -> upstream_repos.GitResult:
        if "config" in args:
            return upstream_repos.GitResult(0, "https://github.com/old/repo.git\n", "")
        if "clone" in args:
            return upstream_repos.GitResult(128, "", "fatal: network failed")
        return upstream_repos.GitResult(0, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n", "")

    fail_res = upstream_repos.sync_repo(spec.repo_id, run=fail_clone_runner)
    assert fail_res["ok"] is False
    assert (repo_root / "index.html").read_text(encoding="utf-8") == "old"

    new_sha = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

    def ok_clone_runner(args: list[str]) -> upstream_repos.GitResult:
        if "config" in args:
            return upstream_repos.GitResult(0, "https://github.com/old/repo.git\n", "")
        if "clone" in args:
            staging = Path(args[-1])
            (staging / ".git").mkdir(parents=True, exist_ok=True)
            (staging / "index.html").write_text("new-zh", encoding="utf-8")
            return upstream_repos.GitResult(0, "", "")
        if "rev-parse" in args:
            return upstream_repos.GitResult(0, f"{new_sha}\n", "")
        return upstream_repos.GitResult(0, "", "")

    ok_res = upstream_repos.sync_repo(spec.repo_id, run=ok_clone_runner)
    assert ok_res == {"repo_id": spec.repo_id, "ok": True, "commit": new_sha, "updated": True, "error": None}
    assert (repo_root / "index.html").read_text(encoding="utf-8") == "new-zh"


def test_moyu_repos_sync_job_aggregates_partial_failure_without_git(monkeypatch) -> None:
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    JobRun.__table__.create(bind=engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False, autoflush=False)

    monkeypatch.setattr("app.core.database.SessionLocal", factory)
    monkeypatch.setattr(job_run_progress, "SessionLocal", factory)
    monkeypatch.setattr(
        scheduler_config,
        "load_scheduler_config",
        lambda _db=None: {upstream_repos.MOYU_REPOS_JOB_ID: {"enabled": True, "timeout_minutes": 15}},
    )

    seen: list[str] = []

    def fake_sync(repo_id: str, **_kwargs):
        seen.append(repo_id)
        if repo_id == upstream_repos.REPO_MOYU_EVOLVE:
            return {"repo_id": repo_id, "ok": False, "commit": "", "error": "network timeout"}
        return {"repo_id": repo_id, "ok": True, "commit": "deadbeef1234567890"}

    monkeypatch.setattr(upstream_repos, "sync_repo", fake_sync)

    upstream_repos.moyu_repos_sync_job()
    assert seen == [spec.repo_id for spec in upstream_repos.MOYU_REPOS]

    with factory() as db:
        row = db.query(JobRun).filter_by(job_key=upstream_repos.MOYU_REPOS_JOB_ID).one()
        assert row.status == "warning"
        assert row.stats["result"]["counts"] == {"ok": 3, "failed": 1}

    engine.dispose()


def test_moyu_module_export_guard() -> None:
    # Ensure public symbols stay exported for router reuse
    assert callable(moyu_catalog.list_games_payload)
