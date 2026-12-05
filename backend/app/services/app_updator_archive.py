"""自更新归档解压、路径白名单、备份恢复、静态目录切换与校验和辅助。"""

from __future__ import annotations

import hashlib
import logging
import os
import re
import shutil
import stat
import tarfile
import zipfile
from pathlib import Path, PurePosixPath

from app.core.paths import cleanup_legacy_install_tree

logger = logging.getLogger(__name__)

MAX_ARCHIVE_FILES = 20_000
MAX_ARCHIVE_UNPACKED_BYTES = 1024 * 1024 * 1024


SHA256SUMS_NAME = "SHA256SUMS"
# 与 scripts/linux/_lib.sh、scripts/win/_lib.ps1 共用：内容为 requirements/constraints 的 sha256
PIP_STAMP_NAME = ".zhange-req.stamp"
PIP_STAMP_FILES: tuple[str, ...] = ("requirements.txt", "constraints.txt")
_GITHUB_HOSTS = frozenset({"api.github.com", "github.com", "www.github.com"})

PROTECTED_PREFIXES: tuple[str, ...] = (
    ".env",
    "config/",
    "var/",
    "data/",
    "uploads/",
    "backend/.venv/",
    "frontend/node_modules/",
    "static/",  # replaced only via static asset, not source zip
)


TREE_SKIP_NAMES: frozenset[str] = frozenset({"node_modules", "dist", ".git", ".venv", "__pycache__"})


class ChecksumMismatch(RuntimeError):
    """Downloaded bytes do not match the release sha256."""


def _normalize_sha256(digest: str) -> str:
    value = (digest or "").strip().lower()
    if value.startswith("sha256:"):
        value = value[len("sha256:") :]
    return value if re.fullmatch(r"[0-9a-f]{64}", value) else ""


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def parse_sha256sums(text: str) -> dict[str, str]:
    """``sha256sum`` output (``<hex>  <name>`` or ``<hex> *<name>``) → {name: hex}."""
    out: dict[str, str] = {}
    for line in text.splitlines():
        match = re.match(r"^([0-9a-fA-F]{64})\s+\*?(\S.*?)\s*$", line)
        if match:
            out[match.group(2).removeprefix("./")] = match.group(1).lower()
    return out


def _normalize_rel_path(raw: str) -> str:
    """规范化相对 POSIX 路径；拒绝空路径、绝对路径、盘符前缀、控制字符与 ``..`` 穿越。"""
    text = (raw or "").replace("\\", "/").strip()
    if not text or any(ord(ch) < 32 or ord(ch) == 127 for ch in text):
        return ""
    if text.startswith("/") or re.match(r"^[A-Za-z]:", text):
        return ""
    parts = [part for part in PurePosixPath(text).parts if part not in ("", ".")]
    if not parts or any(part == ".." for part in parts):
        return ""
    return "/".join(parts)


def _resolve_within(root: Path, rel: str) -> Path:
    norm = _normalize_rel_path(rel)
    if not norm:
        raise RuntimeError(f"更新路径非法: {rel}")
    root_resolved = root.resolve()
    target = (root_resolved / norm).resolve()
    try:
        target.relative_to(root_resolved)
    except ValueError as exc:
        raise RuntimeError(f"更新路径越界: {rel}") from exc
    if target == root_resolved:
        raise RuntimeError(f"更新路径不能指向根目录: {rel}")
    return target


def _is_protected(rel_posix: str) -> bool:
    r = _normalize_rel_path(rel_posix)
    if not r:
        return True
    for p in PROTECTED_PREFIXES:
        if p.endswith("/"):
            if r == p.rstrip("/") or r.startswith(p):
                return True
        elif r == p:
            return True
    return False


def _path_allowed_from_whitelist(
    rel_posix: str,
    whitelist: tuple[str, ...],
) -> bool:
    r = _normalize_rel_path(rel_posix)
    if not r or _is_protected(r):
        return False
    allowed = whitelist
    for raw_w in allowed:
        w = _normalize_rel_path(raw_w)
        if not w:
            continue
        if r == w or r.startswith(w + "/"):
            return True
    return False


def parse_py_string_tuple(text: str, name: str) -> tuple[str, ...] | None:
    """Read ``NAME = ("a", "b")`` from a Python source snippet."""
    match = re.search(
        rf"{re.escape(name)}\s*(?::[^=]+)?=\s*\((.*?)\)",
        text,
        re.S,
    )
    if not match:
        return None
    found = re.findall(r"\"([^\"]*)\"|'([^']*)'", match.group(1))
    items = tuple(a or b for a, b in found if (a or b))
    return items or None


def _union_rel_paths(*groups: tuple[str, ...]) -> tuple[str, ...]:
    seen: list[str] = []
    for group in groups:
        for raw in group:
            rel = _normalize_rel_path(raw)
            if not rel or rel in seen or _is_protected(rel):
                continue
            seen.append(rel)
    return tuple(seen)


def _ignore_tree_runtime(_directory: str, names: list[str]) -> set[str]:
    return {n for n in names if n in TREE_SKIP_NAMES}


def _sync_merge_tree(src: Path, dest: Path) -> None:
    """Add / overwrite / delete files under dest to match src; keep TREE_SKIP_NAMES."""
    dest.mkdir(parents=True, exist_ok=True)
    src_names = {p.name for p in src.iterdir()}
    for child in list(dest.iterdir()):
        if child.name in TREE_SKIP_NAMES:
            continue
        if child.name not in src_names:
            if child.is_dir():
                shutil.rmtree(child)
            else:
                child.unlink(missing_ok=True)
    for child in src.iterdir():
        if child.name in TREE_SKIP_NAMES:
            continue
        target = dest / child.name
        if child.is_dir():
            _sync_merge_tree(child, target)
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(child, target)


def remove_legacy_deploy_tree(install_dir: Path) -> bool:
    """systemd 单元已迁到 scripts/linux/；旧顶层 deploy/ 删掉避免残留。"""
    unit = install_dir / "scripts" / "linux" / "zhange-stats.service"
    leftover = install_dir / "deploy"
    if not unit.is_file() or not leftover.exists():
        return False
    if leftover.is_dir():
        shutil.rmtree(leftover)
    else:
        leftover.unlink()
    return True


def _extract_tar_safe(tar_path: Path, dest: Path) -> None:
    dest_resolved = dest.resolve()
    with tarfile.open(tar_path, "r:*") as tf:
        members = tf.getmembers()
        if len(members) > MAX_ARCHIVE_FILES:
            raise RuntimeError(f"归档条目过多（{len(members)} > {MAX_ARCHIVE_FILES}）")
        total_bytes = 0
        for member in members:
            name = member.name.replace("\\", "/")
            if name in ("", ".", "./"):
                continue
            norm = _normalize_rel_path(name)
            if not norm:
                raise RuntimeError(f"归档包含不安全路径: {member.name}")
            if member.issym() or member.islnk():
                raise RuntimeError(f"归档包含不允许的链接: {member.name}")
            target = (dest_resolved / norm).resolve()
            try:
                target.relative_to(dest_resolved)
            except ValueError as exc:
                raise RuntimeError(f"归档包含越界路径: {member.name}") from exc
            total_bytes += max(0, int(member.size))
            if total_bytes > MAX_ARCHIVE_UNPACKED_BYTES:
                raise RuntimeError("归档解压后体积超过上限")
        if hasattr(tarfile, "data_filter"):
            tf.extractall(dest, filter=tarfile.data_filter)
            return
        safe_members = [m for m in members if m.isfile() or m.isdir()]
        tf.extractall(dest, members=safe_members)


def _extract_zip_safe(zip_path: Path, dest: Path) -> None:
    """安全解压 ZIP：阻断 ZipSlip、盘符/绝对路径、符号链接及炸弹体量。"""
    dest_resolved = dest.resolve()
    total_bytes = 0
    with zipfile.ZipFile(zip_path, "r") as zf:
        infos = zf.infolist()
        if len(infos) > MAX_ARCHIVE_FILES:
            raise RuntimeError(f"ZIP 归档条目过多（{len(infos)} > {MAX_ARCHIVE_FILES}）")
        for info in infos:
            mode = info.external_attr >> 16
            if stat.S_ISLNK(mode):
                raise RuntimeError(f"ZIP 归档包含不允许的符号链接: {info.filename}")
            raw_name = info.filename.replace("\\", "/")
            if raw_name in ("", ".", "./"):
                continue
            norm = _normalize_rel_path(raw_name)
            if not norm:
                raise RuntimeError(f"ZIP 归档包含不安全路径: {info.filename}")
            target = (dest_resolved / norm).resolve()
            try:
                target.relative_to(dest_resolved)
            except ValueError as exc:
                raise RuntimeError(f"ZIP 归档包含越界路径: {info.filename}") from exc
            if info.is_dir() or raw_name.endswith("/"):
                target.mkdir(parents=True, exist_ok=True)
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info, "r") as src_f, target.open("wb") as dst_f:
                while True:
                    chunk = src_f.read(65536)
                    if not chunk:
                        break
                    total_bytes += len(chunk)
                    if total_bytes > MAX_ARCHIVE_UNPACKED_BYTES:
                        raise RuntimeError("ZIP 归档解压后体积超过上限")
                    dst_f.write(chunk)


def extract_source_archive(archive: Path, dest: Path) -> Path:
    """Extract a GitHub zipball or ``git archive`` tarball; return the source root."""
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    if zipfile.is_zipfile(archive):
        _extract_zip_safe(archive, dest)
    else:
        _extract_tar_safe(archive, dest)
    # zipball / ``git archive --prefix``: single top-level directory
    children = list(dest.iterdir())
    return children[0] if len(children) == 1 and children[0].is_dir() else dest


def apply_source_tree(
    src_root: Path,
    install_dir: Path,
    whitelist: tuple[str, ...],
    merge: tuple[str, ...],
) -> list[str]:
    """Add/replace/delete whitelist paths and sync merge trees from an extracted tree."""
    applied: list[str] = []
    for raw_rel in whitelist:
        rel = _normalize_rel_path(raw_rel)
        if not rel or not _path_allowed_from_whitelist(rel, whitelist):
            continue
        src = _resolve_within(src_root, rel)
        dest = _resolve_within(install_dir, rel)
        if not src.exists():
            if dest.is_file():
                dest.unlink()
                applied.append(f"-{rel}")
            continue
        if src.is_dir():
            if dest.exists():
                shutil.rmtree(dest)
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copytree(src, dest)
            applied.append(rel.rstrip("/") + "/")
        else:
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dest)
            applied.append(rel)

    for raw_rel in merge:
        rel = _normalize_rel_path(raw_rel)
        if not rel or _is_protected(rel):
            continue
        src = _resolve_within(src_root, rel)
        dest = _resolve_within(install_dir, rel)
        if not src.is_dir():
            continue
        _sync_merge_tree(src, dest)
        applied.append(rel.rstrip("/") + "/")
    for rel_leftover in cleanup_legacy_install_tree(install_dir):
        applied.append(f"-{rel_leftover}")
    return applied


def snapshot_source_paths(
    install_dir: Path,
    backup_dir: Path,
    whitelist: tuple[str, ...],
    merge: tuple[str, ...],
) -> list[str]:
    """Copy the paths an update will touch aside so any later failure can restore disk.

    Pass the same ``whitelist`` / ``merge`` to ``restore_source_paths`` — paths
    absent at snapshot time are then deleted on restore.
    """
    if backup_dir.exists():
        shutil.rmtree(backup_dir)
    backup_dir.mkdir(parents=True, exist_ok=True)
    saved: list[str] = []
    for raw_rel in whitelist:
        rel = _normalize_rel_path(raw_rel)
        if not rel or _is_protected(rel):
            continue
        src = _resolve_within(install_dir, rel)
        if not src.exists():
            continue
        dest = _resolve_within(backup_dir, rel)
        dest.parent.mkdir(parents=True, exist_ok=True)
        if src.is_dir():
            shutil.copytree(src, dest)
        else:
            shutil.copy2(src, dest)
        saved.append(rel)
    for raw_rel in merge:
        rel = _normalize_rel_path(raw_rel)
        if not rel or _is_protected(rel):
            continue
        src = _resolve_within(install_dir, rel)
        if not src.exists():
            continue
        dest = _resolve_within(backup_dir, rel)
        dest.parent.mkdir(parents=True, exist_ok=True)
        if src.is_dir():
            shutil.copytree(src, dest, ignore=_ignore_tree_runtime)
        else:
            shutil.copy2(src, dest)
        saved.append(rel)
    return saved


def restore_source_paths(
    install_dir: Path,
    backup_dir: Path,
    whitelist: tuple[str, ...],
    merge: tuple[str, ...],
) -> None:
    """Restore paths from a ``snapshot_source_paths`` backup taken with the same lists."""
    if not backup_dir.is_dir():
        raise RuntimeError(f"回滚目录不存在: {backup_dir}")
    for raw_rel in whitelist:
        rel = _normalize_rel_path(raw_rel)
        if not rel or _is_protected(rel):
            continue
        dest = _resolve_within(install_dir, rel)
        src = _resolve_within(backup_dir, rel)
        if dest.exists():
            if dest.is_dir():
                shutil.rmtree(dest)
            else:
                dest.unlink()
        if not src.exists():
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        if src.is_dir():
            shutil.copytree(src, dest)
        else:
            shutil.copy2(src, dest)
    for raw_rel in merge:
        rel = _normalize_rel_path(raw_rel)
        if not rel or _is_protected(rel):
            continue
        dest = _resolve_within(install_dir, rel)
        src = _resolve_within(backup_dir, rel)
        if src.is_dir():
            _sync_merge_tree(src, dest)
            continue
        if dest.exists() and dest.is_dir():
            for child in list(dest.iterdir()):
                if child.name in TREE_SKIP_NAMES:
                    continue
                if child.is_dir():
                    shutil.rmtree(child)
                else:
                    child.unlink(missing_ok=True)
        elif dest.is_file():
            dest.unlink(missing_ok=True)


def _sibling(path: Path, suffix: str) -> Path:
    return path.with_name(path.name + suffix)


def stage_static_tar(tar_path: Path, staged_dir: Path) -> None:
    """Extract the static asset next to the live dir (same filesystem → rename swap)."""
    if staged_dir.exists():
        shutil.rmtree(staged_dir)
    staged_dir.mkdir(parents=True)
    _extract_tar_safe(tar_path, staged_dir)
    if not (staged_dir / "index.html").is_file():
        shutil.rmtree(staged_dir, ignore_errors=True)
        raise RuntimeError("前端资产缺少 index.html，已中止")


def swap_static_dir(staged_dir: Path, static_dir: Path) -> None:
    """Put ``staged_dir`` in place of ``static_dir``; the old tree stays at ``<name>.prev``."""
    prev = _sibling(static_dir, ".prev")
    if prev.exists():
        shutil.rmtree(prev)
    if static_dir.exists():
        try:
            os.replace(static_dir, prev)
        except OSError:
            # Mount point, or (Windows) a file inside is open: copy in place instead.
            logger.warning("static dir rename failed; replacing contents in place", exc_info=True)
            shutil.copytree(static_dir, prev)
            for child in list(static_dir.iterdir()):
                if child.is_dir():
                    shutil.rmtree(child)
                else:
                    child.unlink()
            shutil.copytree(staged_dir, static_dir, dirs_exist_ok=True)
            shutil.rmtree(staged_dir, ignore_errors=True)
            return
    try:
        os.replace(staged_dir, static_dir)
    except OSError:
        if prev.exists() and not static_dir.exists():
            os.replace(prev, static_dir)
        raise


def apply_static_tar(tar_path: Path, static_dir: Path) -> None:
    staged = _sibling(static_dir, ".new")
    stage_static_tar(tar_path, staged)
    swap_static_dir(staged, static_dir)


def requirements_stamp(backend_dir: Path) -> str:
    """``sha256sum``-format lines for requirements + constraints (host scripts write the same)."""
    lines = [f"{sha256_file(backend_dir / name)}  {name}" for name in PIP_STAMP_FILES if (backend_dir / name).is_file()]
    return "".join(f"{line}\n" for line in lines)


def _pip_stamp_path(install_dir: Path) -> Path:
    return install_dir / "backend" / ".venv" / PIP_STAMP_NAME


def pip_stamp_matches(install_dir: Path, backend_dir: Path) -> bool:
    want = requirements_stamp(backend_dir)
    try:
        have = _pip_stamp_path(install_dir).read_text(encoding="utf-8")
    except OSError:
        return False
    return bool(want) and have.split() == want.split()


def write_pip_stamp(install_dir: Path) -> None:
    path = _pip_stamp_path(install_dir)
    try:
        path.write_text(requirements_stamp(install_dir / "backend"), encoding="utf-8")
    except OSError as exc:
        logger.warning("could not write pip stamp %s: %s", path, exc)
