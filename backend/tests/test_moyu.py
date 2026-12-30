from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, select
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


@pytest.fixture
def save_sessions():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    User.__table__.create(bind=engine)
    MoyuGameSave.__table__.create(bind=engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False, autoflush=False)

    try:
        yield factory
    finally:
        engine.dispose()


@pytest.fixture
def moyu_client(tmp_path: Path, monkeypatch, save_sessions):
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

    def _override_db():
        with save_sessions() as session:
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

    return TestClient(app)


def test_moyu_play_endpoint_sets_game_csp_and_sameorigin_frame_header(tmp_path: Path, monkeypatch, moyu_client) -> None:
    client = moyu_client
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


def test_moyu_cloud_save_crud_and_html_escaping(moyu_client) -> None:
    client = moyu_client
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

    del_resp = client.delete("/api/moyu/saves/adarkroom?expected_revision=1")
    assert del_resp.status_code == 200
    assert del_resp.json() == {"ok": True, "deleted": True, "revision": 2}

    empty_save = client.get("/api/moyu/saves/adarkroom")
    assert empty_save.status_code == 200
    assert empty_save.headers["cache-control"] == "private, no-store"
    assert empty_save.json() == {
        "game_id": "adarkroom",
        "exists": False,
        "revision": 2,
        "storage": {},
        "indexeddb": None,
        "save_bytes": 0,
        "updated_at": None,
    }
    game = client.get("/api/moyu/games/adarkroom").json()
    assert (game["has_save"], game["save_revision"], game["save_updated_at"]) == (False, 2, None)
    assert '"revision":2,"exists":false' in client.get("/api/moyu/play/adarkroom/").text


def test_game_list_and_detail_only_load_relevant_save_metadata(moyu_client, save_sessions) -> None:
    with save_sessions() as db:
        engine = db.get_bind()
        payload = "x" * (1024 * 1024)
        for spec in MOYU_GAMES:
            moyu_saves.upsert_game_save(
                db, 1, spec.id, storage={"k": payload}, indexeddb={"db": {"s": [{"key": 0, "value": payload}]}}
            )

    statements = []

    def capture(_conn, _cursor, statement, params, _context, _many):
        if "FROM moyu_game_saves" in statement:
            statements.append((statement, params))

    event.listen(engine, "before_cursor_execute", capture)
    try:
        games = moyu_client.get("/api/moyu/games").json()["games"]
        detail = moyu_client.get("/api/moyu/games/evolve").json()
    finally:
        event.remove(engine, "before_cursor_execute", capture)
    assert all(g["has_save"] and g["save_bytes"] > 2 * 1024 * 1024 for g in games)
    assert detail == next(g for g in games if g["id"] == "evolve")
    assert len(statements) == 2
    for sql, _ in statements:
        assert "storage_json" not in sql and "indexeddb_json" not in sql
    assert "evolve" in statements[1][1]


def test_reset_and_recreate_never_accept_the_old_tabs_revision(moyu_client) -> None:
    url = "/api/moyu/saves/adarkroom"
    client = moyu_client
    assert client.put(url, json={"storage": {"k": "old"}}).json()["revision"] == 1
    assert client.delete(url, params={"expected_revision": 1}).status_code == 200
    for baseline in (None, 0, 1):
        stale = {"storage": {"k": "stale"}, "expected_revision": baseline}
        assert client.put(url, json=stale).status_code == 409
    assert client.delete(url, params={"expected_revision": 2}).status_code == 409
    new = {"storage": {"k": "new"}, "expected_revision": 2}
    assert client.put(url, json=new).json()["revision"] == 3
    for baseline in (0, 1, 2):
        assert client.put(url, json={"storage": {"k": "stale"}, "expected_revision": baseline}).status_code == 409
        assert client.delete(url, params={"expected_revision": baseline}).status_code == 409
    saved = client.get(url).json()
    assert (saved["storage"], saved["revision"]) == ({"k": "new"}, 3)


def test_save_mutations_reject_missing_delete_baseline_and_invalid_revisions(moyu_client) -> None:
    url = "/api/moyu/saves/adarkroom"
    assert moyu_client.put(url, json={"storage": {"k": "keep"}}).status_code == 200
    assert moyu_client.delete(url).status_code == 422
    assert moyu_client.delete(url, params={"expected_revision": -1}).status_code == 422
    for invalid in (-1, True, 2**64):
        assert moyu_client.put(url, json={"expected_revision": invalid}).status_code == 422
    assert moyu_client.get(url).json()["storage"] == {"k": "keep"}


def test_reset_clears_both_snapshots_and_preserves_other_saves(save_sessions) -> None:
    with save_sessions() as db:
        for uid, game in [(1, "evolve"), (2, "evolve"), (1, "adarkroom")]:
            moyu_saves.upsert_game_save(
                db, uid, game, storage={"k": "private"}, indexeddb={"db": {"s": [{"key": 0, "value": "payload"}]}}
            )
        moyu_saves.delete_game_save(db, 1, "evolve", expected_revision=1)
    with save_sessions() as db:
        row = db.scalars(select(MoyuGameSave).filter_by(user_id=1, game_id="evolve")).one()
        assert (row.storage_json, row.indexeddb_json, row.save_bytes, row.revision) == ({}, None, 0, 2)
        assert moyu_saves.get_game_save(db, 2, "evolve")["storage"] == {"k": "private"}
        assert moyu_saves.get_game_save(db, 1, "adarkroom")["storage"] == {"k": "private"}


def test_moyu_saves_enforce_user_isolation_and_size_limit(monkeypatch, save_sessions) -> None:
    with save_sessions() as db:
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


@pytest.mark.parametrize("baseline,second", [(0, "b"), (1, "b"), (1, "reset"), (2, "b")])
def test_concurrent_save_accepts_only_one_writer_per_revision(tmp_path: Path, baseline: int, second: str) -> None:
    engine = create_engine(f"sqlite:///{(tmp_path / 'saves.sqlite').as_posix()}", connect_args={"timeout": 5})
    try:
        User.__table__.create(engine)
        MoyuGameSave.__table__.create(engine)
        assert_save_race(engine, baseline, second)
    finally:
        engine.dispose()


def assert_save_race(engine, baseline: int, second: str) -> None:
    factory = sessionmaker(bind=engine)
    with factory() as db:
        db.add(User(id=1, username="tester", display_name="tester", password_hash="x"))
        db.commit()
        if baseline:
            moyu_saves.upsert_game_save(db, 1, "evolve", storage={"k": "original"}, expected_revision=0)
        if baseline == 2:
            moyu_saves.delete_game_save(db, 1, "evolve", expected_revision=1)

    # 在各自连接第一次真正写入前会合，避免把两个已串行完成的请求误当成竞争。
    barrier = Barrier(2, timeout=5)

    def before_write(_conn, _cursor, _statement, _params, context, _many):
        if context.isinsert or context.isupdate:
            barrier.wait()

    def write(name: str) -> tuple[str, int]:
        with factory() as db:
            try:
                if name == "reset":
                    saved = moyu_saves.delete_game_save(db, 1, "evolve", expected_revision=baseline)
                else:
                    saved = moyu_saves.upsert_game_save(
                        db, 1, "evolve", storage={"k": name}, expected_revision=baseline
                    )
                return name, saved["revision"]
            except moyu_saves.MoyuSaveError as exc:
                return name, exc.status_code

    event.listen(engine, "before_cursor_execute", before_write)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(write, ["a", second], timeout=15))
    finally:
        event.remove(engine, "before_cursor_execute", before_write)
    assert sorted(code for _, code in results) == [baseline + 1, 409]
    winner = next(name for name, code in results if code != 409)
    with factory() as db:
        saved = moyu_saves.get_game_save(db, 1, "evolve")
        assert saved["exists"] == (winner != "reset")
        assert saved["storage"] == ({} if winner == "reset" else {"k": winner})
        assert saved["revision"] == baseline + 1


def test_retry_after_lost_response_and_unversioned_write_do_not_overwrite_newer_save(save_sessions) -> None:
    with save_sessions() as db:
        moyu_saves.upsert_game_save(db, 1, "evolve", storage={"k": "start"}, expected_revision=0)
        moyu_saves.upsert_game_save(db, 1, "evolve", storage={"k": "lost"}, expected_revision=1)
        moyu_saves.upsert_game_save(db, 1, "evolve", storage={"k": "newer"}, expected_revision=2)
        for baseline in (1, None):
            with pytest.raises(moyu_saves.MoyuSaveError) as exc:
                moyu_saves.upsert_game_save(db, 1, "evolve", storage={"k": "lost"}, expected_revision=baseline)
            assert exc.value.status_code == 409
        assert moyu_saves.get_game_save(db, 1, "evolve")["storage"] == {"k": "newer"}
