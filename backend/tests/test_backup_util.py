"""scripts/common/backup_util.py: DB resolution, consistent SQLite copy, manifest checks, safe restore."""

from __future__ import annotations

import importlib.util
import io
import json
import os
import sqlite3
import stat
import sys
import tarfile
from pathlib import Path

import pytest

_SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "common" / "backup_util.py"


def _load():
    spec = importlib.util.spec_from_file_location("backup_util", _SCRIPT)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


bu = _load()


def _write_revision(versions: Path, rev: str, down: object) -> None:
    versions.mkdir(parents=True, exist_ok=True)
    (versions / f"{rev}.py").write_text(
        "from typing import Sequence, Union\n"
        f"revision: str = {rev!r}\n"
        f"down_revision: Union[str, Sequence[str], None] = {down!r}\n",
        encoding="utf-8",
    )


def _install(tmp_path: Path, *, version: str = "0.6.0", db: dict | None = None) -> Path:
    root = tmp_path / "install"
    (root / "config").mkdir(parents=True)
    (root / "VERSION").write_text(version + "\n", encoding="utf-8")
    (root / "config" / "app.json").write_text('{"APP_ENV": "production"}', encoding="utf-8")
    if db is not None:
        (root / "config" / "database.json").write_text(json.dumps(db), encoding="utf-8")
    versions = root / "backend" / "alembic" / "versions"
    _write_revision(versions, "r1", None)
    _write_revision(versions, "r2", "r1")
    return root


def _wal_db(path: Path, revision: str = "r2") -> sqlite3.Connection:
    """Live database whose newest rows sit only in the -wal file (connection kept open)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path))
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA wal_autocheckpoint=0")
    conn.execute("CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL)")
    conn.execute("INSERT INTO alembic_version VALUES (?)", (revision,))
    conn.execute("CREATE TABLE users (name TEXT)")
    conn.executemany("INSERT INTO users VALUES (?)", [("a",), ("b",), ("c",)])
    conn.commit()
    return conn


def _names(archive: Path) -> set[str]:
    with tarfile.open(archive) as tf:
        return set(tf.getnames())


def _manifest(archive: Path) -> dict:
    with tarfile.open(archive) as tf:
        fh = tf.extractfile("manifest.json")
        assert fh is not None
        return json.loads(fh.read().decode("utf-8"))


@pytest.fixture(autouse=True)
def _no_env_database_url(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("DATABASE_URL", raising=False)


def test_resolve_db_follows_app_precedence(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = tmp_path
    cfg = tmp_path / "config"
    cfg.mkdir()
    assert bu.resolve_db(cfg, root).engine == ""

    (cfg / "database.json").write_text('{"engine": "sqlite", "path": "", "url": ""}', encoding="utf-8")
    t = bu.resolve_db(cfg, root)
    assert (t.engine, t.sqlite_path) == ("sqlite", root / "data" / "runtime" / "zhange.sqlite")

    (cfg / "database.json").write_text('{"engine": "sqlite", "path": "db/x.sqlite"}', encoding="utf-8")
    assert bu.resolve_db(cfg, root).sqlite_path == root / "db" / "x.sqlite"

    url = "mysql+pymysql://u:p@db:3307/zh?charset=utf8mb4"
    (cfg / "database.json").write_text(json.dumps({"engine": "mysql", "url": url}), encoding="utf-8")
    assert bu.resolve_db(cfg, root) == bu.DbTarget("mysql", url=url)

    monkeypatch.setenv("DATABASE_URL", "sqlite:////srv/zhange.sqlite")
    t = bu.resolve_db(cfg, root)
    expected_absolute_path = Path("/srv/zhange.sqlite")
    if os.name == "nt":
        expected_absolute_path = Path(Path.cwd().anchor) / "srv" / "zhange.sqlite"
    assert (t.engine, t.sqlite_path) == ("sqlite", expected_absolute_path)


def test_sqlite_url_paths(tmp_path: Path) -> None:
    expected_absolute_path = Path("/abs/z.db")
    if os.name == "nt":
        expected_absolute_path = Path(Path.cwd().anchor) / "abs" / "z.db"
    assert bu.sqlite_path_from_url("sqlite:////abs/z.db", tmp_path) == expected_absolute_path
    assert bu.sqlite_path_from_url("sqlite:///rel.db?x=1", tmp_path) == tmp_path / "backend" / "rel.db"
    assert bu.sqlite_path_from_url("sqlite://", tmp_path) is None
    assert bu.sqlite_path_from_url("sqlite:///:memory:", tmp_path) is None


def test_parse_mysql_url_and_client_args() -> None:
    conn = bu.parse_mysql_url("mysql+pymysql://zh%40ng:p%24%28x%29%22%27@db.local:3307/zhange_stats?charset=utf8mb4")
    assert (conn.user, conn.password, conn.host, conn.port, conn.database) == (
        "zh@ng",
        "p$(x)\"'",
        "db.local",
        3307,
        "zhange_stats",
    )
    args = conn.client_args()
    assert args[0] == "--default-character-set=utf8mb4"
    assert "--protocol=TCP" in args and "db.local" in args and "3307" in args
    assert all(conn.password not in a for a in args)
    assert conn.env()["MYSQL_PWD"] == "p$(x)\"'"

    sock = bu.parse_mysql_url("mysql+pymysql://root@localhost/zh?unix_socket=/run/mysqld/mysqld.sock")
    assert "--socket=/run/mysqld/mysqld.sock" in sock.client_args()
    assert "MYSQL_PWD" not in sock.env()

    with pytest.raises(bu.BackupError):
        bu.parse_mysql_url("mysql+pymysql://u:p@db:3306/")


def test_code_revisions_heads_handle_merges(tmp_path: Path) -> None:
    versions = tmp_path / "backend" / "alembic" / "versions"
    _write_revision(versions, "a", None)
    _write_revision(versions, "b", "a")
    _write_revision(versions, "c", "a")
    known, heads = bu.code_revisions(tmp_path)
    assert known == {"a", "b", "c"} and heads == {"b", "c"}
    _write_revision(versions, "m", ("b", "c"))
    assert bu.code_revisions(tmp_path)[1] == {"m"}


def test_dump_revisions(tmp_path: Path) -> None:
    dump = tmp_path / "zhange.sql"
    dump.write_bytes(
        b"-- dump\nINSERT INTO `users` VALUES ('x');\nINSERT INTO `alembic_version` VALUES ('20261010_0119');\n"
    )
    assert bu.dump_revisions(dump) == ["20261010_0119"]
    assert bu.dump_revisions(tmp_path / "missing.sql") == []


def test_sqlite_backup_is_consistent_and_skips_transient_files(tmp_path: Path) -> None:
    root = _install(tmp_path, db={"engine": "sqlite", "path": "data/runtime/zhange.sqlite", "url": ""})
    runtime = root / "data" / "runtime"
    live = _wal_db(runtime / "zhange.sqlite")
    try:
        assert (runtime / "zhange.sqlite-wal").stat().st_size > 0
        (runtime / ".secret_key").write_text("k", encoding="utf-8")
        (runtime / "logs").mkdir()
        (runtime / "logs" / "app.jsonl").write_text("{}\n", encoding="utf-8")
        (runtime / "update-tmp" / "rollback-src").mkdir(parents=True)
        (runtime / "update-tmp" / "rollback-src" / "big").write_text("x", encoding="utf-8")
        (runtime / "update.lock").write_text("1", encoding="utf-8")
        (runtime / "setup-token").write_text("tok", encoding="utf-8")
        (root / "data" / "uploads" / "avatars").mkdir(parents=True)
        (root / "data" / "uploads" / "avatars" / "1.jpg").write_bytes(b"jpg")
        (root / "data" / "models" / "texteller").mkdir(parents=True)
        (root / "data" / "models" / "texteller" / "m.pth").write_bytes(b"m")
        (root / "data" / "models" / "texteller" / "m.pth.part").write_bytes(b"partial")
        (root / "data" / "cache").mkdir()
        (root / "data" / "cache" / "junk").write_text("x", encoding="utf-8")

        archive = tmp_path / "backups" / "zhange-1.tar.gz"
        rc = bu.main(["backup", "--root", str(root), "--out", str(archive), "--work", str(tmp_path / "w")])
    finally:
        live.close()

    assert rc == 0
    if os.name != "nt":
        assert stat.S_IMODE(archive.stat().st_mode) == 0o600
    assert not archive.with_name(archive.name + ".part").exists()
    names = _names(archive)
    assert {
        "manifest.json",
        "config/app.json",
        "config/database.json",
        "data/runtime/.secret_key",
        "data/runtime/logs/app.jsonl",
        "data/runtime/zhange.sqlite",
        "data/uploads/avatars/1.jpg",
        "data/models/texteller/m.pth",
    } <= names
    for gone in (
        "data/runtime/zhange.sqlite-wal",
        "data/runtime/zhange.sqlite-shm",
        "data/runtime/update-tmp",
        "data/runtime/update.lock",
        "data/runtime/setup-token",
        "data/models/texteller/m.pth.part",
        "data/cache/junk",
    ):
        assert gone not in names
    assert sum(1 for n in names if n == "data/runtime/zhange.sqlite") == 1

    manifest = _manifest(archive)
    assert manifest["version"] == "0.6.0"
    assert manifest["engine"] == "sqlite"
    assert manifest["alembic_revisions"] == ["r2"]
    assert manifest["code_heads"] == ["r2"]
    assert manifest["sqlite"] == {"arcname": "data/runtime/zhange.sqlite"}

    copied = tmp_path / "copy.sqlite"
    with tarfile.open(archive) as tf:
        fh = tf.extractfile("data/runtime/zhange.sqlite")
        assert fh is not None
        copied.write_bytes(fh.read())
    copy = sqlite3.connect(str(copied))
    try:
        assert copy.execute("SELECT COUNT(*) FROM users").fetchone() == (3,)
        assert copy.execute("PRAGMA journal_mode").fetchone() == ("delete",)
    finally:
        copy.close()


def test_restore_flow_for_sqlite_kept_outside_data(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    src_root = _install(tmp_path / "a", db={"engine": "sqlite", "path": "db/custom.sqlite"})
    _wal_db(src_root / "db" / "custom.sqlite").close()
    archive = tmp_path / "b.tar.gz"
    assert bu.main(["backup", "--root", str(src_root), "--out", str(archive), "--work", str(tmp_path / "w")]) == 0
    assert _manifest(archive)["sqlite"] == {"arcname": "db/custom.sqlite"}

    dest_root = _install(tmp_path / "b", version="0.6.1")
    stale = dest_root / "db" / "custom.sqlite-wal"
    stale.parent.mkdir(parents=True)
    stale.write_bytes(b"stale wal from the old database")
    work = tmp_path / "restore"
    assert bu.main(["unpack", "--archive", str(archive), "--dest", str(work)]) == 0
    assert bu.main(["inspect", "--root", str(dest_root), "--dir", str(work)]) == 0
    assert "备份来自 v0.6.0，当前代码是 v0.6.1" in capsys.readouterr().out
    assert bu.main(["load-db", "--root", str(dest_root), "--dir", str(work)]) == 0

    restored = dest_root / "db" / "custom.sqlite"
    assert not stale.exists()
    conn = sqlite3.connect(str(restored))
    try:
        assert conn.execute("SELECT COUNT(*) FROM users").fetchone() == (3,)
    finally:
        conn.close()


def test_inspect_warns_when_backup_is_newer_than_code(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    root = _install(tmp_path, db={"url": "mysql://localhost/test"})
    work = tmp_path / "w"
    work.mkdir()
    (work / "zhange.sql").write_bytes(b"SELECT 1;")
    (work / "manifest.json").write_text(
        json.dumps({"format": 1, "version": "0.7.0", "engine": "mysql", "alembic_revisions": ["r9"]}),
        encoding="utf-8",
    )
    assert bu.main(["inspect", "--root", str(root), "--dir", str(work)]) == 0
    out = capsys.readouterr().out
    assert "WARN: 备份来自 v0.7.0" in out
    assert "r9 不在当前代码里" in out

    (work / "manifest.json").write_text(
        json.dumps({"format": 1, "version": "0.6.0", "engine": "mysql", "alembic_revisions": ["r1"]}), encoding="utf-8"
    )
    assert bu.main(["inspect", "--root", str(root), "--dir", str(work)]) == 0
    assert "启动时会自动迁移到 r2" in capsys.readouterr().out

    (work / "manifest.json").unlink()
    assert bu.main(["inspect", "--root", str(root), "--dir", str(work)]) == 0
    assert "旧格式备份" in capsys.readouterr().out


def _tar_with(path: Path, members: dict[str, bytes]) -> None:
    with tarfile.open(path, "w:gz") as tf:
        for name, data in members.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tf.addfile(info, io.BytesIO(data))


def test_unpack_refuses_traversal_and_foreign_archives(tmp_path: Path) -> None:
    evil = tmp_path / "evil.tar.gz"
    _tar_with(evil, {"config/app.json": b"{}", "../escaped.txt": b"x"})
    assert bu.main(["unpack", "--archive", str(evil), "--dest", str(tmp_path / "d1")]) == 1
    assert not (tmp_path / "escaped.txt").exists()

    foreign = tmp_path / "foreign.tar.gz"
    _tar_with(foreign, {"README.md": b"hi"})
    assert bu.main(["unpack", "--archive", str(foreign), "--dest", str(tmp_path / "d2")]) == 3

    legacy = tmp_path / "legacy.tar.gz"
    _tar_with(legacy, {"var/data/.secret_key": b"k", "config/app.json": b"{}"})
    assert bu.main(["unpack", "--archive", str(legacy), "--dest", str(tmp_path / "d3")]) == 0


@pytest.mark.filterwarnings("ignore::DeprecationWarning")
def test_unpack_without_tarfile_data_filter(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Python builds without PEP 706 (e.g. Debian 12's 3.11.2) take the manual checks."""
    monkeypatch.delattr(bu.tarfile, "data_filter", raising=False)
    evil = tmp_path / "evil.tar.gz"
    _tar_with(evil, {"config/app.json": b"{}", "../escaped.txt": b"x"})
    assert bu.main(["unpack", "--archive", str(evil), "--dest", str(tmp_path / "d1")]) == 1
    assert not (tmp_path / "escaped.txt").exists()

    ok = tmp_path / "ok.tar.gz"
    with tarfile.open(ok, "w:gz") as tf:
        info = tarfile.TarInfo("config/app.json")
        info.size = 2
        info.mode = 0o4777
        tf.addfile(info, io.BytesIO(b"{}"))
        link = tarfile.TarInfo("data/runtime/link")
        link.type = tarfile.SYMTYPE
        link.linkname = "/etc/passwd"
        tf.addfile(link)
    dest = tmp_path / "d2"
    assert bu.main(["unpack", "--archive", str(ok), "--dest", str(dest)]) == 0
    assert (dest / "config" / "app.json").read_bytes() == b"{}"
    if os.name != "nt":
        assert stat.S_IMODE((dest / "config" / "app.json").stat().st_mode) & 0o7022 == 0
    assert not (dest / "data" / "runtime" / "link").is_symlink()


_FAKE_CLIENT = """#!{python}
import json, os, sys
args = sys.argv[1:]
result = [a.split("=", 1)[1] for a in args if a.startswith("--result-file=")]
if result:
    with open(result[0], "wb") as fh:
        fh.write(b"INSERT INTO `alembic_version` VALUES ('r2');\\n")
    data = b""
else:
    data = sys.stdin.buffer.read()
with open({record!r}, "w") as fh:
    json.dump({{"args": args, "pwd": os.environ.get("MYSQL_PWD"), "stdin": data.decode()}}, fh)
"""


def _fake_tool(bin_dir: Path, name: str, record: Path) -> None:
    """Records argv, MYSQL_PWD and stdin; writes --result-file like mysqldump."""
    bin_dir.mkdir(parents=True, exist_ok=True)
    script = bin_dir / name
    script.write_text(_FAKE_CLIENT.format(python=sys.executable, record=str(record)), encoding="utf-8")
    script.chmod(0o755)


@pytest.mark.skipif(os.name == "nt", reason="fake client is a POSIX executable script")
def test_mysql_backup_and_import_pass_password_only_via_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    password = "p$(touch pwned)\"'`;x"
    url = "mysql+pymysql://zhange:p%24%28touch%20pwned%29%22%27%60%3Bx@127.0.0.1:3306/zhange_stats"
    root = _install(tmp_path, db={"engine": "mysql", "url": url})
    bin_dir = tmp_path / "bin"
    dump_record = tmp_path / "dump.json"
    load_record = tmp_path / "load.json"
    _fake_tool(bin_dir, "mysqldump", dump_record)
    _fake_tool(bin_dir, "mysql", load_record)
    monkeypatch.setenv("PATH", f"{bin_dir}{os.pathsep}{os.environ.get('PATH', '')}")
    monkeypatch.chdir(tmp_path)

    archive = tmp_path / "m.tar.gz"
    assert bu.main(["backup", "--root", str(root), "--out", str(archive), "--work", str(tmp_path / "w")]) == 0
    dumped = json.loads(dump_record.read_text(encoding="utf-8"))
    assert dumped["pwd"] == password
    assert all(password not in a for a in dumped["args"])
    for flag in ("--default-character-set=utf8mb4", "--single-transaction", "--protocol=TCP"):
        assert flag in dumped["args"]
    assert dumped["args"][-1] == "zhange_stats"
    assert "zhange.sql" in _names(archive)
    assert _manifest(archive)["alembic_revisions"] == ["r2"]
    assert not (tmp_path / "pwned").exists()

    work = tmp_path / "restore"
    assert bu.main(["unpack", "--archive", str(archive), "--dest", str(work)]) == 0
    assert bu.main(["load-db", "--root", str(root), "--dir", str(work)]) == 0
    loaded = json.loads(load_record.read_text(encoding="utf-8"))
    assert loaded["pwd"] == password
    assert loaded["args"][0] == "--default-character-set=utf8mb4"
    assert loaded["args"][-1] == "zhange_stats"
    assert "alembic_version" in loaded["stdin"]
    assert not (tmp_path / "pwned").exists()


def test_load_db_refuses_dump_without_mysql_config(tmp_path: Path) -> None:
    root = _install(tmp_path, db={"engine": "sqlite", "path": ""})
    work = tmp_path / "w"
    work.mkdir()
    (work / "zhange.sql").write_text("SELECT 1;", encoding="utf-8")
    assert bu.main(["load-db", "--root", str(root), "--dir", str(work)]) == 1


def test_find_tool_falls_back_to_portable_mariadb(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PATH", str(tmp_path / "empty"))
    suffix = ".exe" if os.name == "nt" else ""
    tool = tmp_path / "data" / "mariadb" / "dist" / "mariadb-11.4" / "bin" / f"mysqldump{suffix}"
    tool.parent.mkdir(parents=True)
    tool.write_bytes(b"")
    assert bu.find_tool(tmp_path, bu.DUMP_TOOLS) == str(tool)
    with pytest.raises(bu.BackupError):
        bu.find_tool(tmp_path, ("definitely-not-a-tool",))


def test_restore_db_prefers_host_config_over_archive_config(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """CR-003: 演练/跨机恢复默认使用目标机 config/database.json，不会被归档里的远端库地址劫持。"""
    host_url = "mysql+pymysql://drill:pw@127.0.0.1:3306/drill_db"
    prod_url = "mysql+pymysql://prod:pw@prod-db.internal:3306/prod_db"
    root = _install(tmp_path / "host", db={"engine": "mysql", "url": host_url})
    work = tmp_path / "unpacked"
    (work / "config").mkdir(parents=True)
    (work / "config" / "database.json").write_text(
        json.dumps({"engine": "mysql", "url": prod_url}),
        encoding="utf-8",
    )
    target, source = bu._resolve_restore_db(root, work)
    assert source == "host"
    assert target == bu.DbTarget("mysql", url=host_url)


def test_restore_refuses_remote_archive_mysql_unless_explicitly_confirmed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """CR-003: 空主机恢复若归档指向远端 MySQL，未显式确认时必须拒绝，避免误写生产库。"""
    prod_url = "mysql+pymysql://prod:pw@prod-db.internal:3306/prod_db"
    root = _install(tmp_path / "fresh")
    work = tmp_path / "unpacked"
    (work / "config").mkdir(parents=True)
    (work / "config" / "database.json").write_text(
        json.dumps({"engine": "mysql", "url": prod_url}),
        encoding="utf-8",
    )
    (work / "zhange.sql").write_text("SELECT 1;\n", encoding="utf-8")

    monkeypatch.delenv("ZHANGE_RESTORE_ALLOW_REMOTE_ARCHIVE_DB", raising=False)
    assert bu.main(["inspect", "--root", str(root), "--dir", str(work)]) == 1
    assert bu.main(["load-db", "--root", str(root), "--dir", str(work)]) == 1

    # 本地归档库（127.0.0.1）在新机恢复时仍可解析通过
    local_url = "mysql+pymysql://local:pw@127.0.0.1:3306/local_db"
    (work / "config" / "database.json").write_text(
        json.dumps({"engine": "mysql", "url": local_url}),
        encoding="utf-8",
    )
    target, source = bu._resolve_restore_db(root, work)
    assert source == "archive"
    assert bu._mysql_is_local(bu.parse_mysql_url(target.url)) is True


def test_restore_sqlite_from_data_runtime_to_custom_and_renamed_targets(tmp_path: Path) -> None:
    """归档内 SQLite 在 data/runtime/ 下时，恢复到外部路径或 data/runtime 内改名路径都必须落地。"""
    src_root = _install(tmp_path / "src", db={"engine": "sqlite", "path": "data/runtime/zhange.sqlite"})
    _wal_db(src_root / "data" / "runtime" / "zhange.sqlite").close()
    archive = tmp_path / "default-sqlite.tar.gz"
    assert bu.main(["backup", "--root", str(src_root), "--out", str(archive), "--work", str(tmp_path / "w0")]) == 0
    assert _manifest(archive)["sqlite"] == {"arcname": "data/runtime/zhange.sqlite"}

    # 1) 目标主机配置在 DATA_TREES 外部（db/drill.sqlite）：load-db 直接落地
    ext_root = _install(tmp_path / "ext", db={"engine": "sqlite", "path": "db/drill.sqlite"})
    ext_work = tmp_path / "restore-ext"
    assert bu.main(["unpack", "--archive", str(archive), "--dest", str(ext_work)]) == 0
    assert bu.main(["load-db", "--root", str(ext_root), "--dir", str(ext_work)]) == 0
    ext_conn = sqlite3.connect(str(ext_root / "db" / "drill.sqlite"))
    try:
        assert ext_conn.execute("SELECT COUNT(*) FROM users").fetchone() == (3,)
    finally:
        ext_conn.close()

    # 2) 目标主机配置在 data/runtime/ 下的不同文件名（data/runtime/drill.sqlite）：load-db 暂存到 work 供 swap_path 原子替换
    ren_root = _install(tmp_path / "ren", db={"engine": "sqlite", "path": "data/runtime/drill.sqlite"})
    ren_work = tmp_path / "restore-ren"
    assert bu.main(["unpack", "--archive", str(archive), "--dest", str(ren_work)]) == 0
    assert bu.main(["load-db", "--root", str(ren_root), "--dir", str(ren_work)]) == 0
    staged = ren_work / "data" / "runtime" / "drill.sqlite"
    assert staged.is_file()
    assert not (ren_work / "data" / "runtime" / "zhange.sqlite").exists()
    ren_conn = sqlite3.connect(str(staged))
    try:
        assert ren_conn.execute("SELECT COUNT(*) FROM users").fetchone() == (3,)
    finally:
        ren_conn.close()


def test_load_db_refuses_sqlite_archive_when_target_is_mysql(tmp_path: Path) -> None:
    """归档含 SQLite 库但目标主机是 MySQL 时必须显式失败，不能静默跳过。"""
    src_root = _install(tmp_path / "src", db={"engine": "sqlite", "path": "data/runtime/zhange.sqlite"})
    _wal_db(src_root / "data" / "runtime" / "zhange.sqlite").close()
    archive = tmp_path / "sqlite.tar.gz"
    assert bu.main(["backup", "--root", str(src_root), "--out", str(archive), "--work", str(tmp_path / "w0")]) == 0

    mysql_root = _install(
        tmp_path / "mysql",
        db={"engine": "mysql", "url": "mysql+pymysql://zhange:pw@127.0.0.1:3306/zhange_stats"},
    )
    work = tmp_path / "restore-mysql"
    assert bu.main(["unpack", "--archive", str(archive), "--dest", str(work)]) == 0
    assert bu.main(["load-db", "--root", str(mysql_root), "--dir", str(work)]) == 1


@pytest.mark.parametrize("contents", [None, b"", b"not sqlite"])
def test_bad_sqlite_never_publishes_over_valid_backup(tmp_path: Path, contents: bytes | None) -> None:
    root = _install(tmp_path, db={"engine": "sqlite"})
    db = root / bu.DEFAULT_SQLITE_REL
    _wal_db(db).close()
    out = tmp_path / "last.tar.gz"
    args = ["backup", "--root", str(root), "--out", str(out), "--work", str(tmp_path / "stage")]
    assert bu.main(args) == 0
    last = out.read_bytes()
    if contents is None:
        db.unlink()
    else:
        db.write_bytes(contents)
    assert bu.main(args) == 1
    assert out.read_bytes() == last
    assert (db.read_bytes() if db.exists() else None) == contents


@pytest.mark.parametrize("command", ["inspect", "load-db"])
@pytest.mark.parametrize(
    ("manifest", "payload"),
    [
        (None, {}),
        (b"{", {bu.DEFAULT_SQLITE_REL: b"bad"}),
        ({"format": 1, "engine": "sqlite"}, {}),
        ({"format": 1, "engine": "sqlite", "sqlite": {"arcname": "db.sqlite"}}, {}),
        ({"format": 1, "engine": "sqlite", "sqlite": {"arcname": "db.sqlite"}}, {"db.sqlite": b"bad"}),
        ({"format": 1, "engine": "sqlite", "sqlite": {"arcname": "db.sqlite"}}, {"zhange.sql": b"SELECT 1;"}),
        ({"format": 1, "engine": "mysql"}, {"zhange.sql": b"SELECT 1;"}),
        ({"format": 1, "engine": ""}, {}),
    ],
)
def test_incomplete_restore_rejected_without_touching_database(
    tmp_path: Path, command: str, manifest: dict | bytes | None, payload: dict[str, bytes]
) -> None:
    root = _install(tmp_path, db={"engine": "sqlite", "path": "db/outside.sqlite"})
    db = root / "db/outside.sqlite"
    _wal_db(db, "original").close()
    work = tmp_path / "work"
    (work / "data/runtime").mkdir(parents=True)
    (work / "data/runtime/marker").write_bytes(b"new")
    if manifest is not None:
        (work / "manifest.json").write_bytes(manifest if isinstance(manifest, bytes) else json.dumps(manifest).encode())
    for name, data in payload.items():
        (work / name).write_bytes(data)
    assert bu.main([command, "--root", str(root), "--dir", str(work)]) == 1
    assert bu.sqlite_revisions(db) == ["original"]


@pytest.mark.parametrize("dump", [None, b""])
def test_invalid_mysql_payload_cannot_trigger_cleanup(tmp_path: Path, dump: bytes | None) -> None:
    root = _install(tmp_path, db={"url": "mysql://localhost/test"})
    work = tmp_path / "work"
    work.mkdir()
    (work / "manifest.json").write_text('{"format":1,"engine":"mysql"}', encoding="utf-8")
    if dump is not None:
        (work / "zhange.sql").write_bytes(dump)
    assert bu.main(["inspect", "--root", str(root), "--dir", str(work)]) == 1


@pytest.mark.parametrize("tree", ["var/data", "data/runtime"])
def test_legacy_sqlite_installs_verified_tree(tmp_path: Path, tree: str) -> None:
    root = _install(tmp_path, db={"engine": "sqlite"})
    db = root / bu.DEFAULT_SQLITE_REL
    _wal_db(db, "original").close()
    work = tmp_path / "legacy"
    _wal_db(work / tree / db.name, "restored").close()
    args = ["--root", str(root), "--dir", str(work)]
    assert bu.main(["inspect", *args]) == 0
    assert bu.sqlite_revisions(db) == ["original"]
    assert bu.main(["load-db", *args, "--install-files"]) == 0
    assert bu.sqlite_revisions(db) == ["restored"]


@pytest.mark.parametrize("target", [bu.DEFAULT_SQLITE_REL, "db/external.sqlite"])
@pytest.mark.parametrize("failure", ["swap", "verify", None])
def test_install_retains_previous_database_until_acceptance(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, target: str, failure: str | None
) -> None:
    root = _install(tmp_path, db={"engine": "sqlite", "path": target})
    db = root / target
    _wal_db(db, "original").close()
    marker = root / "data/runtime/marker"
    marker.parent.mkdir(exist_ok=True, parents=True)
    marker.write_bytes(b"old")
    work = tmp_path / "work"
    _wal_db(work / bu.DEFAULT_SQLITE_REL, "restored").close()
    (work / "data/runtime/marker").write_bytes(b"new")
    (work / "config").mkdir()
    (work / "config/database.json").write_text('{"engine":"sqlite"}', encoding="utf-8")
    (work / "manifest.json").write_text(
        json.dumps({"format": 1, "engine": "sqlite", "sqlite": {"arcname": bu.DEFAULT_SQLITE_REL}}), encoding="utf-8"
    )
    original_replace = Path.replace

    def replace(src: Path, dest: Path) -> Path:
        if dest == (db.parent if target == bu.DEFAULT_SQLITE_REL else db) and src.name == "new":
            if failure == "swap":
                raise OSError("simulated failure after moving old path")
            if failure == "verify":
                (src / db.name if src.is_dir() else src).write_bytes(b"corrupt")
        return original_replace(src, dest)

    monkeypatch.setattr(Path, "replace", replace)
    assert bu.main(["load-db", "--root", str(root), "--dir", str(work), "--install-files"]) == int(bool(failure))
    assert bu.sqlite_revisions(db) == (["original"] if failure else ["restored"])
    assert marker.read_bytes() == (b"old" if failure else b"new")
    assert bu.resolve_db(root / "config", root).sqlite_path == db


def test_files_only_requires_opt_in_and_never_swaps_database_tree(tmp_path: Path) -> None:
    src = _install(tmp_path / "source")
    (src / "data/uploads").mkdir(parents=True)
    (src / "data/uploads/file").write_bytes(b"file")
    archive = tmp_path / "files.tar.gz"
    backup = ["backup", "--root", str(src), "--out", str(archive), "--work", str(tmp_path / "stage")]
    assert bu.main(backup) == 1
    assert bu.main([*backup, "--files-only"]) == 0
    assert _names(archive) == {"manifest.json", "data/uploads", "data/uploads/file"}
    work = tmp_path / "work"
    assert bu.main(["unpack", "--archive", str(archive), "--dest", str(work)]) == 0
    root = _install(tmp_path / "host", db={"engine": "sqlite", "path": "data/uploads/target.db"})
    db = root / "data/uploads/target.db"
    _wal_db(db, "original").close()
    args = ["--root", str(root), "--dir", str(work)]
    assert bu.main(["inspect", *args]) == 1
    assert bu.main(["load-db", *args, "--install-files"]) == 1
    assert bu.sqlite_revisions(db) == ["original"]
    fresh = _install(tmp_path / "other", db={"engine": "sqlite"})
    _wal_db(fresh / bu.DEFAULT_SQLITE_REL, "unrelated").close()
    assert bu.main(["load-db", "--root", str(fresh), "--dir", str(work), "--install-files"]) == 0
    assert (fresh / "data/uploads/file").read_bytes() == b"file"
    assert bu.sqlite_revisions(fresh / bu.DEFAULT_SQLITE_REL) == ["unrelated"]


def test_wrappers_do_not_rotate_or_stop_on_missing_database(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Use the real platform wrappers with a temporary install and a marker instead of a service."""
    import shutil
    import subprocess
    import time

    root = _install(tmp_path, db={"engine": "sqlite"})
    scripts = root / "scripts"
    (scripts / "common").mkdir(parents=True)
    shutil.copy2(_SCRIPT, scripts / "common")
    if os.name == "nt":
        shell = shutil.which("pwsh") or shutil.which("powershell")
        prefix = [shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File"]
        platform, ext = "win", "ps1"
        lib = """
$RepoRoot = (Resolve-Path "$PSScriptRoot/../..").Path
$TmpDir = Join-Path $RepoRoot "tmp"
function Get-ProvisionPython { return @{ File = $env:TEST_PYTHON; Prefix = @() } }
function Invoke-Python($spec, $argv) { & $spec.File @argv; if ($LASTEXITCODE) { throw 'failed' } }
function Invoke-Stop { New-Item -Path "$RepoRoot/stopped" -ItemType File; throw 'unexpected stop' }
"""
    else:
        prefix = ["bash"]
        platform, ext = "linux", "sh"
        lib = """
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
TMP_DIR="$REPO_ROOT/tmp"
SERVICE_USER=zhange-test-not-a-user
need_cmd() { command -v "$1"; }
as_service_user() { "$@"; }
log() { echo "$*"; }
die() { exit 1; }
stop_app() { touch "$REPO_ROOT/stopped"; exit 1; }
"""
    folder = scripts / platform
    folder.mkdir()
    (folder / f"_lib.{ext}").write_text(lib, encoding="utf-8", newline="\n")
    monkeypatch.setenv("TEST_PYTHON", sys.executable)
    monkeypatch.setenv("ZHANGE_BACKUP_DIR", str(root / "backups"))
    monkeypatch.setenv("ZHANGE_BACKUP_KEEP_DAYS", "1")
    monkeypatch.delenv("ZHANGE_BACKUP_FILES_ONLY", raising=False)
    monkeypatch.setenv("PYTHONUTF8", "1")
    (root / "backups").mkdir()
    last = root / "backups/zhange-last.tar.gz"
    last.write_bytes(b"previous")
    old = time.time() - 7 * 86400
    os.utime(last, (old, old))
    broken = tmp_path / "broken.tar.gz"
    _tar_with(broken, {"manifest.json": b'{"format":1,"engine":"sqlite"}', "data/runtime/marker": b"new"})
    monkeypatch.setenv("ZHANGE_RESTORE_ARCHIVE", str(broken))
    monkeypatch.setenv("ZHANGE_RESTORE_CONFIRM", "YES")
    for command in ("backup", "restore"):
        script = folder / f"{command}.{ext}"
        shutil.copy2(_SCRIPT.parents[1] / platform / script.name, script)
        result = subprocess.run([*prefix, str(script)], cwd=root, capture_output=True, timeout=25, check=False)
        assert result.returncode != 0
        assert b"sqlite" in (result.stdout + result.stderr).lower(), result
    assert list(last.parent.iterdir()) == [last]
    assert last.read_bytes() == b"previous"
    assert not (root / "stopped").exists()

    # An opted-in files-only backup must not rotate full backups, either.
    (root / "data/uploads").mkdir(parents=True)
    monkeypatch.setenv("ZHANGE_BACKUP_FILES_ONLY", "1")
    subprocess.run([*prefix, str(folder / f"backup.{ext}")], cwd=root, capture_output=True, timeout=25, check=True)
    (files_only,) = last.parent.glob("files-zhange-*.tar.gz")
    assert _manifest(files_only)["engine"] == "files"
    assert last.read_bytes() == b"previous"


@pytest.mark.parametrize("bad_manifest", [b"{", b"{}", b'{"format":99,"engine":"sqlite"}'])
def test_invalid_manifest_is_not_treated_as_legacy_even_with_readable_sqlite(
    tmp_path: Path, bad_manifest: bytes
) -> None:
    root = _install(tmp_path, db={"engine": "sqlite"})
    work = tmp_path / "work"
    _wal_db(work / bu.DEFAULT_SQLITE_REL).close()
    (work / "manifest.json").write_bytes(bad_manifest)
    assert bu.main(["inspect", "--root", str(root), "--dir", str(work)]) == 1


def test_rejects_mixed_payload_before_installing_readable_sqlite(tmp_path: Path) -> None:
    root = _install(tmp_path, db={"engine": "sqlite"})
    work = tmp_path / "work"
    _wal_db(work / bu.DEFAULT_SQLITE_REL).close()
    (work / "zhange.sql").write_bytes(b"SELECT 1;")
    (work / "manifest.json").write_text(
        json.dumps({"format": 1, "engine": "sqlite", "sqlite": {"arcname": bu.DEFAULT_SQLITE_REL}}), encoding="utf-8"
    )
    for command in ("inspect", "load-db"):
        assert bu.main([command, "--root", str(root), "--dir", str(work)]) == 1


def test_backup_skips_upload_transactions_directory(tmp_path: Path) -> None:
    root = _install(tmp_path, db={"engine": "sqlite", "path": "data/runtime/zhange.sqlite"})
    _wal_db(root / "data" / "runtime" / "zhange.sqlite").close()
    tx_dir = root / "data" / "uploads" / ".transactions"
    tx_dir.mkdir(parents=True)
    (tx_dir / "abc.lock").write_bytes(b"lock")
    (tx_dir / "abc.tmp").write_bytes(b"tmp")
    (tx_dir / "abc.bak").write_bytes(b"bak")
    (root / "data" / "uploads" / "avatars").mkdir(parents=True)
    (root / "data" / "uploads" / "avatars" / "1.jpg").write_bytes(b"img")

    full_archive = tmp_path / "full.tar.gz"
    files_archive = tmp_path / "files.tar.gz"
    assert bu.main(["backup", "--root", str(root), "--out", str(full_archive), "--work", str(tmp_path / "w1")]) == 0
    assert (
        bu.main(
            [
                "backup",
                "--files-only",
                "--root",
                str(root),
                "--out",
                str(files_archive),
                "--work",
                str(tmp_path / "w2"),
            ]
        )
        == 0
    )
    for archive in (full_archive, files_archive):
        names = _names(archive)
        assert "data/uploads/avatars/1.jpg" in names
        assert not any(n.startswith("data/uploads/.transactions") for n in names)


def test_legacy_var_data_sqlite_backup_excludes_sidecars_and_restores(tmp_path: Path) -> None:
    src = _install(tmp_path / "src", db={"engine": "sqlite", "path": "var/data/zhange.sqlite"})
    assert not (src / "data" / "runtime").exists()
    (src / "var" / "data").mkdir(parents=True)
    _wal_db(src / "var" / "data" / "zhange.sqlite").close()
    (src / "var" / "data" / "zhange.sqlite-wal").write_bytes(b"live-wal")
    (src / "var" / "data" / "zhange.sqlite-shm").write_bytes(b"live-shm")

    archive = tmp_path / "legacy.tar.gz"
    assert bu.main(["backup", "--root", str(src), "--out", str(archive), "--work", str(tmp_path / "w0")]) == 0
    names = _names(archive)
    assert "data/runtime/zhange.sqlite" in names
    assert "data/runtime/zhange.sqlite-wal" not in names
    assert "data/runtime/zhange.sqlite-shm" not in names
    assert _manifest(archive)["sqlite"] == {"arcname": "data/runtime/zhange.sqlite"}

    dst = _install(tmp_path / "dst", db={"engine": "sqlite", "path": "data/runtime/zhange.sqlite"})
    work = tmp_path / "restore"
    assert bu.main(["unpack", "--archive", str(archive), "--dest", str(work)]) == 0
    assert bu.main(["inspect", "--root", str(dst), "--dir", str(work)]) == 0
    assert bu.main(["load-db", "--root", str(dst), "--dir", str(work), "--install-files"]) == 0
    conn = sqlite3.connect(str(dst / "data" / "runtime" / "zhange.sqlite"))
    try:
        assert conn.execute("SELECT COUNT(*) FROM users").fetchone() == (3,)
    finally:
        conn.close()
