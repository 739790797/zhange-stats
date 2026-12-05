"""OpenAPI 导出脚本与 MariaDB 初始化脚本补充单测（零外网、不写真实仓库产物）。"""

from __future__ import annotations

import importlib.util
import io
import json
import stat
import sys
import zipfile
from pathlib import Path

import pytest

_REPO_ROOT = Path(__file__).resolve().parents[2]
_EXPORT_SCRIPT = _REPO_ROOT / "backend" / "scripts" / "export_openapi.py"
_PROVISION_SCRIPT = _REPO_ROOT / "scripts" / "common" / "provision_mariadb.py"


def _load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


def test_export_openapi_writes_deterministic_json_without_spa_fallback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    mod = _load_module("export_openapi_for_test", _EXPORT_SCRIPT)
    out_a = tmp_path / "a" / "openapi.json"
    out_b = tmp_path / "b" / "openapi.json"

    monkeypatch.setattr(mod, "OUTPUT", out_a)
    mod.main()
    monkeypatch.setattr(mod, "OUTPUT", out_b)
    mod.main()

    raw_a = out_a.read_text(encoding="utf-8")
    raw_b = out_b.read_text(encoding="utf-8")
    assert raw_a == raw_b
    assert raw_a.endswith("\n")

    schema = json.loads(raw_a)
    assert schema["openapi"].startswith("3.")
    paths = schema["paths"]
    assert "/health" in paths
    assert "/api/auth/me" in paths
    assert "/api/steam/overview" in paths
    assert "/{full_path:path}" not in paths


def test_provision_mariadb_safe_extract_zip_rejects_traversal_abs_drive_and_symlink(
    tmp_path: Path,
) -> None:
    m = _load_module("provision_mariadb_extra_test", _PROVISION_SCRIPT)

    def _make_zip(name: str, writer) -> Path:
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            writer(zf)
        path = tmp_path / name
        path.write_bytes(buf.getvalue())
        return path

    # 1. Zip-slip with backslashes
    bad_bs = _make_zip("bs.zip", lambda zf: zf.writestr(r"sub\..\..\evil.txt", "x"))
    with pytest.raises(m.ProvisionError):
        m.safe_extract_zip(bad_bs, tmp_path / "out_bs")

    # 2. Absolute POSIX path
    bad_abs = _make_zip("abs.zip", lambda zf: zf.writestr("/etc/passwd", "x"))
    with pytest.raises(m.ProvisionError):
        m.safe_extract_zip(bad_abs, tmp_path / "out_abs")

    # 3. Windows drive letter
    bad_drive = _make_zip("drive.zip", lambda zf: zf.writestr("C:/Windows/evil.dll", "x"))
    with pytest.raises(m.ProvisionError):
        m.safe_extract_zip(bad_drive, tmp_path / "out_drive")

    # 4. POSIX symlink entry
    def _write_symlink(zf: zipfile.ZipFile) -> None:
        info = zipfile.ZipInfo("bin/link")
        info.external_attr = (stat.S_IFLNK | 0o777) << 16
        zf.writestr(info, "/etc/shadow")

    bad_link = _make_zip("link.zip", _write_symlink)
    with pytest.raises(m.ProvisionError, match="符号链接"):
        m.safe_extract_zip(bad_link, tmp_path / "out_link")

    # 5. Valid archive extracts cleanly
    good = _make_zip("good.zip", lambda zf: zf.writestr("mariadb/bin/ok.txt", "hello"))
    out_good = tmp_path / "out_good"
    m.safe_extract_zip(good, out_good)
    assert (out_good / "mariadb" / "bin" / "ok.txt").read_text(encoding="utf-8") == "hello"


def test_provision_mariadb_sql_str_and_bootstrap_sql() -> None:
    m = _load_module("provision_mariadb_sql_test", _PROVISION_SCRIPT)

    assert m.sql_str("") == "''"
    assert m.sql_str(r"a'b\c") == r"'a\'b\\c'"

    sql = m.bootstrap_sql("zhange_stats", "zhange", "p'w\\1")
    assert "CREATE DATABASE IF NOT EXISTS `zhange_stats`" in sql
    assert "CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;" in sql
    assert r"IDENTIFIED BY 'p\'w\\1';" in sql
    assert "GRANT ALL PRIVILEGES ON `zhange_stats`.* TO 'zhange'@'127.0.0.1';" in sql
    assert "GRANT ALL PRIVILEGES ON `zhange_stats`.* TO 'zhange'@'localhost';" in sql
    assert f"SET GLOBAL max_allowed_packet = {m.MAX_PACKET};" in sql

    with pytest.raises(m.ProvisionError):
        m.bootstrap_sql("bad-name", "zhange", "pw")
    with pytest.raises(m.ProvisionError):
        m.bootstrap_sql("zhange_stats", "bad'user", "pw")


def test_provision_mariadb_pick_windows_port_and_write_my_ini(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    m = _load_module("provision_mariadb_port_test", _PROVISION_SCRIPT)

    monkeypatch.setenv("ZHANGE_MARIADB_PORT", "3399")
    assert m.pick_windows_port(3306) == 3399

    monkeypatch.delenv("ZHANGE_MARIADB_PORT", raising=False)
    monkeypatch.setattr(m, "tcp_open", lambda _host, port: port in {3306, 3307})
    assert m.pick_windows_port(3306) == 3308

    monkeypatch.setattr(m, "tcp_open", lambda _host, _port: True)
    with pytest.raises(m.ProvisionError, match="3306"):
        m.pick_windows_port(3306)

    basedir = tmp_path / "dist" / "mariadb"
    (basedir / "lib" / "plugin").mkdir(parents=True)
    (basedir / "share").mkdir(parents=True)
    datadir = tmp_path / "data"
    datadir.mkdir()
    ini = tmp_path / "conf" / "my.ini"

    m.write_my_ini(ini=ini, basedir=basedir, datadir=datadir, port=3308)
    text = ini.read_text(encoding="utf-8")
    assert "[mysqld]" in text
    assert "port=3308" in text
    assert "bind-address=127.0.0.1" in text
    assert "character-set-server=utf8mb4" in text
    assert "plugin-dir=" in text
    assert "lc-messages-dir=" in text
    assert "\\" not in text
