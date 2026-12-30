#!/usr/bin/env python3
"""Backup / restore worker for scripts/linux/{backup,restore}.sh and scripts/win/{backup,restore}.ps1.

Stdlib only: runs on the system Python, with or without the backend venv. The shells pass
plain path arguments; the database connection is read from config/database.json here, and
the MySQL password reaches the client only through ``MYSQL_PWD``.

  backup  --root R --out A --work W   write A (manifest.json + zhange.sql | consistent SQLite copy + files)
  unpack  --archive A --dest D        safe extraction (no absolute / ``..`` / outside links)
  inspect --root R --dir D            validate payload/target before stopping; compare versions
  load-db --root R --dir D [--install-files]   revalidate and restore; optionally swap the trees too
"""

from __future__ import annotations

import argparse
import ast
import io
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import time
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Callable, Optional, Sequence
from urllib.parse import parse_qs, unquote, urlsplit

MANIFEST_NAME = "manifest.json"
MANIFEST_FORMAT = 1
SQL_DUMP_NAME = "zhange.sql"
DATA_TREES = ("data/runtime", "data/uploads", "data/models")
FILE_TREES = ("data/uploads", "data/models")
LEGACY_TREES = {"data/runtime": "var/data", "data/uploads": "var/uploads"}
# Transient or regenerated entries directly under data/runtime.
RUNTIME_SKIP = frozenset({"update-tmp", "update.lock", "setup-token", "tmp", "cache", "tarkov_pw_profile"})
SQLITE_SIDECARS = ("-wal", "-shm", "-journal")
DUMP_TOOLS = ("mariadb-dump", "mysqldump")
CLIENT_TOOLS = ("mariadb", "mysql")
DEFAULT_SQLITE_REL = "data/runtime/zhange.sqlite"
_ALEMBIC_INSERT = b"INSERT INTO `alembic_version`"

_tag = "backup"


class BackupError(RuntimeError):
    pass


def log(message: str) -> None:
    print(f"[{_tag}] {message}", flush=True)


def warn(message: str) -> None:
    print(f"[{_tag}] WARN: {message}", flush=True)


def _read_json(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8") or "{}")
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _read_version(root: Path) -> str:
    try:
        return (root / "VERSION").read_text(encoding="utf-8").strip()
    except OSError:
        return ""


# ---------------------------------------------------------------- database target


@dataclass(frozen=True)
class DbTarget:
    engine: str
    url: str = ""
    sqlite_path: Optional[Path] = None


def sqlite_path_from_url(url: str, root: Path) -> Optional[Path]:
    head, sep, rest = url.partition(":///")
    if not sep or not head.startswith("sqlite"):
        return None
    raw = unquote(rest.split("?", 1)[0])
    if not raw or raw == ":memory:":
        return None
    if os.name == "nt" and raw.startswith("/"):
        path = Path(Path.cwd().anchor) / raw.lstrip("/")
    else:
        path = Path(raw)
    # SQLAlchemy resolves relative sqlite URLs against the process cwd, which is backend/.
    return path if path.is_absolute() else root / "backend" / path


def resolve_db(config_dir: Path, root: Path) -> DbTarget:
    """Same precedence as ``app.core.file_config.resolve_database_url``."""
    url = (os.environ.get("DATABASE_URL") or "").strip()
    if not url:
        data = _read_json(config_dir / "database.json")
        url = str(data.get("url") or "").strip()
        if str(data.get("engine") or "").strip().lower() == "sqlite":
            raw_path = str(data.get("path") or "").strip()
            if raw_path or not url:
                path = Path(raw_path or DEFAULT_SQLITE_REL)
                return DbTarget("sqlite", sqlite_path=path if path.is_absolute() else root / path)
    if url.startswith("sqlite"):
        return DbTarget("sqlite", url=url, sqlite_path=sqlite_path_from_url(url, root))
    if url.startswith("mysql"):
        return DbTarget("mysql", url=url)
    return DbTarget("", url=url)


@dataclass(frozen=True)
class MysqlConn:
    user: str
    password: str
    host: str
    port: int
    database: str
    socket: str = ""

    @property
    def where(self) -> str:
        return self.socket or f"{self.host}:{self.port}"

    def client_args(self) -> list[str]:
        args = ["--default-character-set=utf8mb4"]
        if self.user:
            args += ["-u", self.user]
        if self.socket:
            args += ["--protocol=SOCKET", f"--socket={self.socket}"]
        else:
            # PyMySQL (the app) always uses TCP unless unix_socket is given; match it.
            args += ["--protocol=TCP", "-h", self.host, "-P", str(self.port)]
        return args

    def env(self) -> dict[str, str]:
        env = dict(os.environ)
        env.pop("MYSQL_PWD", None)
        if self.password:
            env["MYSQL_PWD"] = self.password
        return env


def parse_mysql_url(url: str) -> MysqlConn:
    parts = urlsplit(url)
    try:
        port = parts.port or 3306
    except ValueError as exc:
        raise BackupError("MySQL 连接串端口无效") from exc
    database = unquote(parts.path.lstrip("/"))
    if not database:
        raise BackupError("无法从 MySQL 连接串解析库名")
    query = parse_qs(parts.query)
    return MysqlConn(
        user=unquote(parts.username or ""),
        password=unquote(parts.password or ""),
        host=parts.hostname or "127.0.0.1",
        port=port,
        database=database,
        socket=(query.get("unix_socket") or [""])[0],
    )


def find_tool(root: Path, names: Sequence[str]) -> str:
    for name in names:
        hit = shutil.which(name)
        if hit:
            return hit
    suffix = ".exe" if os.name == "nt" else ""
    for dist in (root / "data" / "mariadb" / "dist", root / "var" / "mariadb" / "dist"):
        if not dist.is_dir():
            continue
        for name in names:
            for candidate in sorted(dist.rglob(name + suffix)):
                if candidate.is_file():
                    return str(candidate)
    raise BackupError(
        f"缺少 {names[0]}：请安装 MariaDB/MySQL 客户端并加入 PATH（Windows 便携包放在 data/mariadb/dist 下也能找到）"
    )


# ---------------------------------------------------------------- Alembic revisions


def code_revisions(root: Path) -> tuple[set[str], set[str]]:
    """(all revisions, heads) of backend/alembic/versions, read without importing Alembic."""
    downs: dict[str, tuple[str, ...]] = {}
    for path in sorted((root / "backend" / "alembic" / "versions").glob("*.py")):
        try:
            tree = ast.parse(path.read_text(encoding="utf-8"))
        except (OSError, SyntaxError, UnicodeDecodeError):
            continue
        revision = ""
        down: tuple[str, ...] = ()
        for node in tree.body:
            if isinstance(node, ast.Assign) and len(node.targets) == 1:
                target, value = node.targets[0], node.value
            elif isinstance(node, ast.AnnAssign) and node.value is not None:
                target, value = node.target, node.value
            else:
                continue
            if not isinstance(target, ast.Name) or target.id not in ("revision", "down_revision"):
                continue
            try:
                literal = ast.literal_eval(value)
            except ValueError:
                continue
            if target.id == "revision" and isinstance(literal, str):
                revision = literal
            elif target.id == "down_revision":
                if isinstance(literal, str):
                    down = (literal,)
                elif isinstance(literal, (list, tuple)):
                    down = tuple(str(x) for x in literal)
        if revision:
            downs[revision] = down
    referenced = {d for parents in downs.values() for d in parents}
    return set(downs), set(downs) - referenced


def sqlite_revisions(path: Path) -> list[str]:
    try:
        conn = sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)
        try:
            rows = conn.execute("SELECT version_num FROM alembic_version").fetchall()
        finally:
            conn.close()
    except sqlite3.Error:
        return []
    return sorted({str(row[0]) for row in rows if row and row[0]})


def dump_revisions(dump: Path) -> list[str]:
    found: set[str] = set()
    try:
        with dump.open("rb") as fh:
            for line in fh:
                if line.startswith(_ALEMBIC_INSERT):
                    found.update(m.decode("utf-8", "replace") for m in re.findall(rb"'([^'\\]+)'", line))
    except OSError:
        return []
    return sorted(found)


# ---------------------------------------------------------------- backup


def _check_sqlite(path: Path) -> None:
    """Check a standalone snapshot without creating an empty DB or applying an unrelated WAL."""
    if not path.is_file() or not path.stat().st_size:
        raise BackupError(f"SQLite 库缺失或为空：{path}")
    if any(Path(str(path) + suffix).exists() for suffix in SQLITE_SIDECARS):
        raise BackupError(f"SQLite 副本不是独立快照：{path}")
    try:
        with closing(sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro&immutable=1", uri=True)) as db:
            if db.execute("PRAGMA quick_check(1)").fetchone() != ("ok",):
                raise BackupError(f"SQLite 库检查失败：{path}")
    except sqlite3.Error as exc:
        raise BackupError(f"SQLite 库不可读：{path}（{exc}）") from exc


def _check_dump(path: Path) -> None:
    if not path.is_file() or not path.stat().st_size:
        raise BackupError("MySQL/MariaDB 备份缺少非空 zhange.sql")
    with path.open("rb") as fh:
        if not fh.read(4096).strip():
            raise BackupError("zhange.sql 为空")


def sqlite_backup(src: Path, dest: Path) -> None:
    """Consistent copy of a live (WAL) database through the SQLite online backup API."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    last: Optional[BaseException] = None
    # Read-only first so a backup never writes to the live database.
    for read_only in (True, False):
        if dest.exists():
            dest.unlink()
        try:
            if read_only:
                source = sqlite3.connect(f"{src.resolve().as_uri()}?mode=ro", uri=True, timeout=30)
            else:
                source = sqlite3.connect(f"{src.resolve().as_uri()}?mode=rw", uri=True, timeout=30)
        except sqlite3.Error as exc:
            last = exc
            continue
        try:
            target = sqlite3.connect(str(dest))
            try:
                source.backup(target)
                try:
                    target.execute("PRAGMA journal_mode=DELETE")
                except sqlite3.Error:
                    pass
            finally:
                target.close()
            return
        except sqlite3.Error as exc:
            last = exc
        finally:
            source.close()
    if dest.exists():
        dest.unlink()
    raise BackupError(f"SQLite 备份失败：{last}")


def _arcname_in_root(path: Path, root: Path) -> Optional[str]:
    try:
        rel = path.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        return None
    return rel if rel not in ("", ".") else None


def _member_filter(top: str, skip: frozenset[str]) -> Callable[[tarfile.TarInfo], Optional[tarfile.TarInfo]]:
    def keep(info: tarfile.TarInfo) -> Optional[tarfile.TarInfo]:
        name = info.name
        if name in skip or info.issym() or info.isdev():
            return None
        base = name.rsplit("/", 1)[-1]
        if base == "__pycache__" or base.endswith(".pyc"):
            return None
        if top == "data/runtime" and name.startswith(top + "/"):
            if name[len(top) + 1 :].split("/", 1)[0] in RUNTIME_SKIP:
                return None
        if top == "data/uploads" and name.startswith(top + "/"):
            if name[len(top) + 1 :].split("/", 1)[0] == ".transactions":
                return None
        if top == "data/models" and base.endswith(".part"):
            return None
        return info

    return keep


def _sqlite_arcname_for_backup(db: Path, root: Path) -> str:
    """Match write_archive's remapped/resolved DATA_TREES paths so skip always excludes live sidecars."""
    db_res = db.resolve()
    for top in DATA_TREES:
        src = root / top
        if not src.is_dir() and top in LEGACY_TREES:
            src = root / LEGACY_TREES[top]
        if not src.is_dir():
            continue
        try:
            rel = db_res.relative_to(src.resolve())
        except ValueError:
            continue
        rel_posix = rel.as_posix()
        if rel_posix not in ("", "."):
            return f"{top}/{rel_posix}"
    return _arcname_in_root(db, root) or f"sqlite/{db.name}"


def write_archive(
    root: Path,
    out: Path,
    *,
    manifest: dict,
    dump: Optional[Path] = None,
    sqlite_copy: Optional[tuple[Path, str]] = None,
    skip: frozenset[str] = frozenset(),
) -> None:
    out.parent.mkdir(parents=True, exist_ok=True)
    part = out.with_name(out.name + ".part")
    try:
        with tarfile.open(part, "w:gz", compresslevel=6) as tf:
            blob = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
            info = tarfile.TarInfo(MANIFEST_NAME)
            info.size = len(blob)
            info.mtime = int(time.time())
            info.mode = 0o600
            tf.addfile(info, io.BytesIO(blob))
            if dump is not None:
                tf.add(str(dump), arcname=SQL_DUMP_NAME)
            files_only = manifest["engine"] == "files"
            config_files = () if files_only else ("config", ".env")
            for name in config_files:
                src = root / name
                if src.exists():
                    tf.add(str(src.resolve()), arcname=name, filter=_member_filter(name, skip))
            for top in FILE_TREES if files_only else DATA_TREES:
                src = root / top
                if not src.is_dir() and top in LEGACY_TREES:
                    src = root / LEGACY_TREES[top]
                if src.is_dir():
                    tf.add(str(src.resolve()), arcname=top, filter=_member_filter(top, skip))
            if sqlite_copy is not None:
                tf.add(str(sqlite_copy[0]), arcname=sqlite_copy[1])
        os.chmod(part, 0o600)
        os.replace(part, out)
    except BaseException:
        if part.exists():
            part.unlink()
        raise


def _human_size(size: int) -> str:
    value = float(size)
    for unit in ("B", "KB", "MB", "GB"):
        if value < 1024 or unit == "GB":
            return f"{value:.1f} {unit}" if unit != "B" else f"{size} B"
        value /= 1024
    return f"{size} B"


def cmd_backup(args: argparse.Namespace) -> int:
    root = Path(args.root).resolve()
    out = Path(args.out).resolve()
    work = Path(args.work).resolve()
    work.mkdir(parents=True, exist_ok=True)
    target = resolve_db(root / "config", root)
    _, heads = code_revisions(root)
    manifest: dict = {
        "format": MANIFEST_FORMAT,
        "created_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "version": _read_version(root),
        "engine": target.engine,
        "alembic_revisions": [],
        "code_heads": sorted(heads),
    }
    dump: Optional[Path] = None
    sqlite_copy: Optional[tuple[Path, str]] = None
    skip: set[str] = set()

    if args.files_only:
        manifest["engine"] = "files"
        _check_files_only(root, target, (*FILE_TREES, "var/uploads"))
        if not any((root / name).is_dir() for name in (*FILE_TREES, "var/uploads")):
            raise BackupError("没有可备份的上传或模型目录")
    elif target.engine == "mysql":
        conn = parse_mysql_url(target.url)
        tool = find_tool(root, DUMP_TOOLS)
        dump = work / SQL_DUMP_NAME
        log(f"mysqldump {conn.database} @ {conn.where}")
        proc = subprocess.run(
            [
                tool,
                *conn.client_args(),
                "--single-transaction",
                "--routines",
                "--events",
                "--no-tablespaces",
                f"--result-file={dump}",
                conn.database,
            ],
            env=conn.env(),
            check=False,
        )
        if proc.returncode != 0:
            raise BackupError(f"mysqldump 失败（exit={proc.returncode}），未写入备份")
        _check_dump(dump)
        manifest["alembic_revisions"] = dump_revisions(dump)
    elif target.engine == "sqlite":
        db = target.sqlite_path
        if db is None or not db.is_file() or not db.stat().st_size:
            raise BackupError(f"SQLite 库文件不存在或为空（{db}），未写入备份")
        arc = _sqlite_arcname_for_backup(db, root)
        if arc in (MANIFEST_NAME, SQL_DUMP_NAME, ".env", "config/database.json"):
            raise BackupError(f"SQLite 路径与保留文件冲突：{arc}")
        copy = work / "sqlite" / db.name
        if db.resolve() in (copy.resolve(), out):
            raise BackupError("SQLite 源库不能作为暂存或归档输出路径")
        log(f"SQLite 在线备份 {db}")
        sqlite_backup(db, copy)
        _check_sqlite(copy)
        skip.update(arc + suffix for suffix in ("", *SQLITE_SIDECARS))
        sqlite_copy = (copy, arc)
        manifest["sqlite"] = {"arcname": arc}
        manifest["alembic_revisions"] = sqlite_revisions(copy)
    else:
        raise BackupError("数据库未配置或引擎不受支持；仅备份上传和模型请显式指定 --files-only")

    write_archive(root, out, manifest=manifest, dump=dump, sqlite_copy=sqlite_copy, skip=frozenset(skip))
    revs = ", ".join(manifest["alembic_revisions"]) or "-"
    log(f"已写入 {out}（{_human_size(out.stat().st_size)}；v{manifest['version']}，迁移 {revs}）")
    return 0


# ---------------------------------------------------------------- restore


def _inside(path: Path, base: Path) -> bool:
    return path == base or base in path.parents


def safe_extract(archive: Path, dest: Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    with tarfile.open(archive, "r:*") as tf:
        if hasattr(tarfile, "data_filter"):
            tf.extractall(dest, members=(m for m in tf if not m.issym()), filter="data")
            return
        base = dest.resolve()
        members = []
        for member in tf.getmembers():
            if not (member.isfile() or member.isdir() or member.islnk()):
                continue
            if not _inside((base / member.name).resolve(), base):
                raise BackupError(f"归档成员越界：{member.name}")
            if member.islnk() and not _inside((base / member.linkname).resolve(), base):
                raise BackupError(f"归档硬链接越界：{member.name}")
            member.mode &= 0o755
            members.append(member)
        tf.extractall(dest, members=members)


def cmd_unpack(args: argparse.Namespace) -> int:
    archive = Path(args.archive)
    dest = Path(args.dest)
    if not archive.is_file():
        raise BackupError(f"找不到归档：{archive}")
    try:
        safe_extract(archive, dest)
    except (tarfile.TarError, OSError, EOFError) as exc:
        raise BackupError(f"无法解开归档：{exc}") from exc
    if not any((dest / name).exists() for name in ("config", "data", "var", SQL_DUMP_NAME, MANIFEST_NAME)):
        print(
            f"[{_tag}] ERROR: 归档里没有配置、数据、清单或 zhange.sql，不像 backup 产出的备份",
            file=sys.stderr,
        )
        return 3
    return 0


def cmd_inspect(args: argparse.Namespace) -> int:
    root = Path(args.root).resolve()
    plan = _preflight(args)
    manifest = plan.manifest
    if not manifest:
        log("旧格式备份（没有 manifest.json），跳过版本核对")
        return 0
    version = str(manifest.get("version") or "")
    engine = str(manifest.get("engine") or "") or "未选库"
    log(f"备份时间 {manifest.get('created_at') or '?'}，版本 v{version or '?'}，数据库 {engine}")
    current = _read_version(root)
    if version and current and version != current:
        warn(f"备份来自 v{version}，当前代码是 v{current}")
    revs = [str(r) for r in manifest.get("alembic_revisions") or []]
    known, heads = code_revisions(root)
    if revs and known:
        unknown = [r for r in revs if r not in known]
        if unknown:
            warn(
                f"备份库的迁移版本 {', '.join(unknown)} 不在当前代码里（备份比代码新），"
                f"恢复后应用会起不来；请先 update 到 v{version or '备份时的版本'} 或更新的版本"
            )
        elif set(revs) != heads:
            log(f"备份库迁移版本 {', '.join(revs)} 较旧；启动时会自动迁移到 {', '.join(sorted(heads))}")
    return 0


def _match_parent_owner(path: Path) -> None:
    if os.name != "posix" or os.geteuid() != 0:
        return
    st = path.parent.stat()
    os.chown(path, st.st_uid, st.st_gid)


_LOCAL_DB_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})


def _mysql_is_local(conn: MysqlConn) -> bool:
    return bool(conn.socket) or conn.host.strip().lower() in _LOCAL_DB_HOSTS


def _drop_mysql_objects(tool: str, conn: MysqlConn) -> None:
    """按需清空目标库已有表/视图，避免跨版本回滚恢复后残留新表阻断 Alembic 迁移。"""
    query = (
        "SELECT table_type, table_name FROM information_schema.tables "
        "WHERE table_schema = DATABASE() ORDER BY table_name"
    )
    proc = subprocess.run(
        [tool, *conn.client_args(), "-N", "-B", "-e", query, conn.database],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=conn.env(),
        check=False,
    )
    if proc.returncode != 0:
        detail = (proc.stderr or "").strip()
        suffix = f": {detail}" if detail else ""
        raise BackupError(f"读取目标库表清单失败（exit={proc.returncode}）{suffix}")
    stmts = ["SET FOREIGN_KEY_CHECKS = 0;"]
    for line in proc.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) < 2:
            continue
        table_type, name = parts[0].strip().upper(), parts[1].strip()
        if not name:
            continue
        quoted = "`" + name.replace("`", "``") + "`"
        if "VIEW" in table_type:
            stmts.append(f"DROP VIEW IF EXISTS {quoted};")
        else:
            stmts.append(f"DROP TABLE IF EXISTS {quoted};")
    stmts.append("SET FOREIGN_KEY_CHECKS = 1;")
    if len(stmts) <= 2:
        return
    drop_proc = subprocess.run(
        [tool, *conn.client_args(), conn.database],
        input="\n".join(stmts) + "\n",
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=conn.env(),
        check=False,
    )
    if drop_proc.returncode != 0:
        detail = (drop_proc.stderr or "").strip()
        suffix = f": {detail}" if detail else ""
        raise BackupError(f"清理目标库旧表失败（exit={drop_proc.returncode}）{suffix}")


def _resolve_restore_db(
    root: Path,
    work: Path,
    *,
    use_archive_db_config: bool = False,
) -> tuple[DbTarget, str]:
    """返回 (目标库, 来源)：优先外部 DATABASE_URL，其次本机 config/database.json，最后才用归档配置。"""
    if (os.environ.get("DATABASE_URL") or "").strip():
        return resolve_db(root / "config", root), "env"
    host_config = root / "config"
    archived_config = work / "config"
    if not use_archive_db_config and (host_config / "database.json").is_file():
        return resolve_db(host_config, root), "host"
    if (archived_config / "database.json").is_file():
        return resolve_db(archived_config, root), "archive"
    return resolve_db(host_config, root), "host"


@dataclass
class RestorePlan:
    manifest: dict
    target: DbTarget
    source: str
    paths: dict[Path, Path]
    sqlite: Optional[Path] = None
    mysql: Optional[MysqlConn] = None


def _check_files_only(root: Path, target: DbTarget, trees: Sequence[str]) -> None:
    if not target.engine and ((root / "config/database.json").is_file() or target.url):
        raise BackupError("目标库配置无法识别，不能确定仅文件操作的安全范围")
    if target.engine == "sqlite":
        if not target.sqlite_path or any(
            _inside(target.sqlite_path.resolve(), (root / tree).resolve()) for tree in trees
        ):
            raise BackupError("仅文件模式不能包含或替换目标 SQLite 所在目录")


def _restore_paths(root: Path, work: Path) -> dict[Path, Path]:
    paths = {}
    for name in ("config", ".env", *DATA_TREES):
        src = work / name
        if not src.exists() and name in LEGACY_TREES:
            src = work / LEGACY_TREES[name]
        if src.exists():
            valid_type = src.is_file() if name == ".env" else src.is_dir()
            if src.is_symlink() or not valid_type:
                raise BackupError(f"归档路径无效：{src}")
            paths[root / name] = src
    return paths


def _legacy_sqlite(work: Path, root: Path, target: DbTarget) -> Optional[Path]:
    # No manifest: only known legacy locations or the configured relative path are evidence.
    candidates = {work / DEFAULT_SQLITE_REL, work / "var/data/zhange.sqlite"}
    if target.sqlite_path and (arc := _arcname_in_root(target.sqlite_path, root)):
        candidates.add(work / arc)
    found = [path for path in candidates if path.exists()]
    if len(found) > 1:
        raise BackupError("旧格式归档含多个候选 SQLite 库，无法确定来源")
    return found[0] if found else None


def _preflight(args: argparse.Namespace) -> RestorePlan:
    """Shared read-only validation. Never treat a broken manifest as a legacy archive."""
    root, work = Path(args.root).resolve(), Path(args.dir).resolve()
    use_archive = args.use_archive_db_config or os.environ.get("ZHANGE_RESTORE_USE_ARCHIVE_DB_CONFIG") == "1"
    target, source = _resolve_restore_db(root, work, use_archive_db_config=use_archive)
    manifest_path, dump = work / MANIFEST_NAME, work / SQL_DUMP_NAME
    plan = RestorePlan({}, target, source, _restore_paths(root, work))
    if manifest_path.exists():
        manifest = _read_json(manifest_path)
        if type(manifest.get("format")) is not int or manifest["format"] != MANIFEST_FORMAT:
            raise BackupError("manifest.json 损坏或格式不支持")
        if not isinstance(manifest.get("alembic_revisions", []), list):
            raise BackupError("manifest.json 迁移版本格式无效")
        plan.manifest = manifest
        engine = manifest.get("engine")
        if engine == "files":
            if (
                not plan.paths
                or any(dest not in {root / name for name in FILE_TREES} for dest in plan.paths)
                or dump.exists()
                or "sqlite" in manifest
            ):
                raise BackupError("仅文件归档只允许上传和模型目录")
            _check_files_only(root, target, [dest.relative_to(root).as_posix() for dest in plan.paths])
            return plan
        if engine == "sqlite":
            meta = manifest.get("sqlite")
            arc = meta.get("arcname") if isinstance(meta, dict) else None
            if (
                not isinstance(arc, str)
                or not arc
                or Path(arc).anchor
                or ".." in Path(arc).parts
                or "\\" in arc
                or "\0" in arc
            ):
                raise BackupError("清单缺少有效的 sqlite.arcname")
            plan.sqlite = work / arc
        elif engine != "mysql" or "sqlite" in manifest:
            raise BackupError("清单引擎或数据库载荷声明无效")
    else:
        plan.sqlite = _legacy_sqlite(work, root, target)
        engine = "sqlite" if plan.sqlite else "mysql"

    if engine != target.engine:
        raise BackupError("归档数据库类型与目标配置不符，请核对 config/database.json 或 DATABASE_URL")
    if plan.sqlite:
        if dump.exists() or not target.sqlite_path or not _inside(plan.sqlite.resolve(), work):
            raise BackupError("SQLite 载荷或目标路径无效，不能混入 zhange.sql")
        dest = target.sqlite_path.resolve()
        if (source == "archive" and not _inside(dest, root)) or dest in (root / "config/database.json", root / ".env"):
            raise BackupError("SQLite 目标路径无效；外置路径请通过本机配置明确指定")
        if (
            dest.is_dir()
            or _inside(dest, work)
            or dest in plan.paths
            or any(path.exists() and not path.is_dir() for path in dest.parents)
            or any(Path(str(dest) + suffix).is_dir() for suffix in SQLITE_SIDECARS)
        ):
            raise BackupError("SQLite 目标不是可替换的数据库文件路径")
        _check_sqlite(plan.sqlite)
    else:
        _check_dump(dump)
        conn = parse_mysql_url(target.url)
        if (
            source == "archive"
            and not _mysql_is_local(conn)
            and not args.allow_remote_archive_db
            and os.environ.get("ZHANGE_RESTORE_ALLOW_REMOTE_ARCHIVE_DB") != "YES"
        ):
            raise BackupError(
                f"归档内的 config/database.json 指向远端数据库 {conn.database} @ {conn.where}，"
                "默认拒绝静默导入以防在测试/演练机覆写原生产库。"
                "请先设置 DATABASE_URL 或本机 config/database.json 指定目标库；"
                "若确认要写回该远端库，请显式设置 ZHANGE_RESTORE_ALLOW_REMOTE_ARCHIVE_DB=YES"
            )
        plan.mysql = conn
    return plan


def _install(paths: dict[Path, Optional[Path]], sqlite: Optional[Path]) -> None:
    """Stage beside each destination. Keep old trees and SQLite sidecars until the installed DB passes."""
    staged: dict[Path, Path] = {}
    swapped: list[Path] = []
    try:
        for dest, src in paths.items():
            dest.parent.mkdir(parents=True, exist_ok=True)
            stage = Path(tempfile.mkdtemp(prefix=f".{dest.name}.restore-", dir=dest.parent))
            staged[dest] = stage
            if src is not None:
                if src.is_dir():
                    shutil.copytree(src, stage / "new")
                else:
                    shutil.copy2(src, stage / "new")
        for dest, stage in staged.items():
            if dest.exists() or dest.is_symlink():
                dest.replace(stage / "old")
            swapped.append(dest)
            if paths[dest] is not None:
                (stage / "new").replace(dest)
        if sqlite:
            _check_sqlite(sqlite)
            _match_parent_owner(sqlite)
    except BaseException:
        for dest in reversed(swapped):
            stage = staged[dest]
            try:
                if dest.exists() or dest.is_symlink():
                    dest.replace(stage / "failed")
                if (stage / "old").exists() or (stage / "old").is_symlink():
                    (stage / "old").replace(dest)
            except OSError as exc:
                del staged[dest]
                warn(f"无法自动回滚 {dest}，请保留并核对 {stage}：{exc}")
        raise
    finally:
        for stage in staged.values():
            shutil.rmtree(stage, ignore_errors=True)


def cmd_load_db(args: argparse.Namespace) -> int:
    root, work = Path(args.root).resolve(), Path(args.dir).resolve()
    plan = _preflight(args)
    if plan.mysql:
        conn = plan.mysql
        tool = find_tool(root, CLIENT_TOOLS)
        if args.clean_db or os.environ.get("ZHANGE_RESTORE_CLEAN_DB") == "1":
            log(f"清空目标库旧表：{conn.database} @ {conn.where}")
            _drop_mysql_objects(tool, conn)
        log(f"导入 {conn.database} @ {conn.where}（配置来源：{plan.source}）")
        with (work / SQL_DUMP_NAME).open("rb") as fh:
            proc = subprocess.run([tool, *conn.client_args(), conn.database], stdin=fh, env=conn.env(), check=False)
        if proc.returncode != 0:
            raise BackupError(f"mysql 导入失败（exit={proc.returncode}）")

    paths: dict[Path, Optional[Path]] = {}
    if args.install_files:
        paths.update(plan.paths)
        use_archive = args.use_archive_db_config or os.environ.get("ZHANGE_RESTORE_USE_ARCHIVE_DB_CONFIG") == "1"
        if root / "config" in paths and (plan.source == "host" or not use_archive):
            host_config, archived = root / "config/database.json", work / "config/database.json"
            if host_config.is_file():
                shutil.copy2(host_config, archived)
            elif plan.source == "env":
                archived.unlink(missing_ok=True)
        if root / ".env" in paths:
            (work / ".env").chmod(0o600)

    verify = None
    if plan.sqlite and plan.target.sqlite_path:
        dest = plan.target.sqlite_path.resolve()
        for tree, src in plan.paths.items():
            if _inside(dest, tree):
                # A managed DB must travel with the tree, including legacy var/data and renamed targets.
                staged = src / dest.relative_to(tree)
                if staged != plan.sqlite:
                    staged.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(plan.sqlite, staged)
                    _check_sqlite(staged)
                    plan.sqlite.unlink()
                if args.install_files:
                    verify = dest
                break
        else:
            paths[dest] = plan.sqlite
            for suffix in SQLITE_SIDECARS:
                sidecar = Path(str(dest) + suffix)
                if sidecar.exists():
                    paths[sidecar] = None
            verify = dest
    _install(paths, verify)
    return 0


# ---------------------------------------------------------------- CLI


def main(argv: Optional[Sequence[str]] = None) -> int:
    global _tag
    parser = argparse.ArgumentParser(description="战鸽数据备份 / 恢复（由 backup / restore 脚本调用）")
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("backup")
    p.add_argument("--root", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--work", required=True)
    p.add_argument("--files-only", action="store_true")
    p.set_defaults(func=cmd_backup, tag="backup")
    p = sub.add_parser("unpack")
    p.add_argument("--archive", required=True)
    p.add_argument("--dest", required=True)
    p.set_defaults(func=cmd_unpack, tag="restore")
    for command, handler in (("inspect", cmd_inspect), ("load-db", cmd_load_db)):
        p = sub.add_parser(command)
        p.add_argument("--root", required=True)
        p.add_argument("--dir", required=True)
        p.add_argument("--use-archive-db-config", action="store_true")
        p.add_argument("--allow-remote-archive-db", action="store_true")
        if command == "load-db":
            p.add_argument("--clean-db", action="store_true")
            p.add_argument("--install-files", action="store_true")
        p.set_defaults(func=handler, tag="restore")
    args = parser.parse_args(argv)
    _tag = args.tag
    try:
        return int(args.func(args))
    except (BackupError, OSError) as exc:
        print(f"[{_tag}] ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
