"""TexTeller 公式识别：权重在 data/models/texteller，可定时对照 Hugging Face 更新。"""

from __future__ import annotations

import hashlib
import logging
import os
import re
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from PIL import Image

from app.core.config import get_settings
from app.core.http_client import HttpRequestError, http_request, http_stream
from app.services.articles.errors import ArticleError
from app.core.images import ImageDecodeError, ImageTooLarge, open_bounded_image

logger = logging.getLogger("zhange.articles.texteller")

TEXTTELLER_REPO = "OleehyO/TexTeller"
DEFAULT_HF_ENDPOINT = "https://hf-mirror.com"
_HF_UA = "zhange-stats-texteller"
_HF_CONNECT_SEC = 20
_HF_JSON_READ_SEC = 30
_HF_DOWNLOAD_READ_SEC = 600
REVISION_NAME = "REVISION"
MAX_RECOGNIZE_BYTES = 2 * 1024 * 1024
MAX_CONCURRENT_RECOGNIZE = 1
MAX_MODEL_FILE_BYTES = 1024 * 1024 * 1024  # 单权重文件上限 1 GiB
MAX_MODEL_TOTAL_BYTES = 2 * 1024 * 1024 * 1024  # 全套权重总上限 2 GiB
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
# 推理只用 encoder + decoder_model；merged / with_past 各约 800MB+，不同步。
ALLOW_PATTERNS = (
    "config.json",
    "generation_config.json",
    "tokenizer.json",
    "tokenizer_config.json",
    "special_tokens_map.json",
    "added_tokens.json",
    "vocab.json",
    "merges.txt",
    "encoder_model.onnx",
    "decoder_model.onnx",
)

_SYNC_LOCK = threading.Lock()
_RECOGNIZE_SLOTS = threading.BoundedSemaphore(MAX_CONCURRENT_RECOGNIZE)
_RUNTIME_LOCK = threading.Lock()
_model = None
_tokenizer = None

FetchRemote = Callable[[], str]
DownloadModels = Callable[[str, Path], None]
ProgressFn = Callable[[str, dict[str, Any]], None]


def resolve_hf_endpoint(raw: str | None) -> str:
    text = (raw or "").strip().rstrip("/")
    return text or DEFAULT_HF_ENDPOINT


def hf_endpoint() -> str:
    return resolve_hf_endpoint(str(getattr(get_settings(), "HF_ENDPOINT", "") or ""))


def apply_hf_endpoint() -> str:
    from app.core.runtime_cache import pin_library_cache_env

    pin_library_cache_env()
    endpoint = hf_endpoint()
    os.environ["HF_ENDPOINT"] = endpoint
    return endpoint


def texteller_dir() -> Path:
    path = get_settings().models_dir_path / "texteller"
    path.mkdir(parents=True, exist_ok=True)
    return path


def read_local_revision(root: Path | None = None) -> str:
    path = (root or texteller_dir()) / REVISION_NAME
    if not path.is_file():
        return ""
    return path.read_text(encoding="utf-8").strip()


def should_refresh(local: str, remote: str) -> bool:
    return bool(remote) and remote != (local or "")


def _non_empty_file(path: Path) -> bool:
    try:
        return path.is_file() and path.stat().st_size > 0
    except OSError:
        return False


def models_ready(root: Path | None = None) -> bool:
    folder = root or texteller_dir()
    if not read_local_revision(folder):
        return False
    if not _non_empty_file(folder / "config.json"):
        return False
    if not _non_empty_file(folder / "tokenizer.json"):
        return False
    has_onnx = _non_empty_file(folder / "encoder_model.onnx") and _non_empty_file(folder / "decoder_model.onnx")
    has_safetensors = _non_empty_file(folder / "model.safetensors")
    return has_onnx or has_safetensors


def parse_texteller_latex(raw: str) -> str:
    text = (raw or "").strip()
    if text.startswith("$$") and text.endswith("$$"):
        text = text[2:-2].strip()
    elif text.startswith("\\[") and text.endswith("\\]"):
        text = text[2:-2].strip()
    elif text.startswith("\\(") and text.endswith("\\)"):
        text = text[2:-2].strip()
    elif text.startswith("$") and text.endswith("$"):
        text = text[1:-1].strip()
    if "\0" in text:
        text = text.replace("\0", "")
    return text.strip()[:2000]


def reset_runtime() -> None:
    global _model, _tokenizer
    with _RUNTIME_LOCK:
        _model = None
        _tokenizer = None
    from app.services.articles.texteller_onnx import reset_onnx_runtime

    reset_onnx_runtime()


def parse_tqdm_filename(desc: str) -> str:
    text = (desc or "").strip().strip("'\"")
    lowered = text.lower()
    for prefix in ("downloading ", "fetching ", "download "):
        if lowered.startswith(prefix):
            text = text[len(prefix) :].strip()
            break
    token = text.split()[0].rstrip(":") if text else ""
    return Path(token.replace("\\", "/")).name


def compute_download_percent(
    *,
    done_bytes: int,
    current_bytes: int,
    total_bytes: int,
    files_done: int,
    files_total: int,
) -> int:
    if total_bytes > 0:
        return max(0, min(99, int((done_bytes + current_bytes) * 100 / total_bytes)))
    if files_total > 0:
        return max(0, min(99, int(files_done * 100 / files_total)))
    return 0


def format_sync_message(phase: str, **kwargs: Any) -> str:
    if phase == "check":
        return "正在读取 Hugging Face 版本…"
    if phase == "wait":
        return "已有同步在进行，等待其完成…"
    if phase == "download":
        name = str(kwargs.get("file") or "模型文件")
        index = kwargs.get("index")
        total = kwargs.get("total")
        if index and total:
            return f"正在下载 {name}（{index}/{total}）"
        return f"正在下载 {name}"
    if phase == "skip":
        return "本地模型已是最新，无需下载"
    if phase == "done":
        return "模型已更新"
    return "正在同步模型…"


def _extract_sibling_sha256(sib: Any) -> str | None:
    if isinstance(sib, dict):
        lfs = sib.get("lfs")
        raw = (lfs.get("sha256") if isinstance(lfs, dict) else None) or sib.get("sha256")
    else:
        lfs = getattr(sib, "lfs", None)
        raw = (lfs.get("sha256") if isinstance(lfs, dict) else getattr(lfs, "sha256", None)) or getattr(
            sib, "sha256", None
        )
    text = str(raw or "").strip().lower()
    return text if _SHA256_RE.match(text) else None


def allowed_weight_specs(siblings: list[Any]) -> list[tuple[str, int, str | None]]:
    wanted = set(ALLOW_PATTERNS)
    rows: list[tuple[str, int, str | None]] = []
    for sib in siblings:
        if isinstance(sib, dict):
            name = str(sib.get("rfilename") or "")
            lfs = sib.get("lfs")
            raw_size = sib.get("size") or (lfs.get("size") if isinstance(lfs, dict) else 0) or 0
            try:
                size = int(raw_size)
            except (TypeError, ValueError):
                size = 0
        else:
            name = str(getattr(sib, "rfilename", "") or "")
            try:
                size = int(getattr(sib, "size", 0) or 0)
            except (TypeError, ValueError):
                size = 0
        if name in wanted:
            rows.append((name, max(0, size), _extract_sibling_sha256(sib)))
    rows.sort(key=lambda row: (row[1], row[0]))
    return rows


def allowed_weight_files(siblings: list[Any]) -> list[tuple[str, int]]:
    return [(name, size) for name, size, _sha in allowed_weight_specs(siblings)]


def _short_err(exc: BaseException) -> str:
    text = str(exc).strip() or type(exc).__name__
    return text.replace("\n", " ")[:180]


def hf_get_json(url: str) -> dict[str, Any]:
    try:
        resp = http_request(
            "GET",
            url,
            headers={"User-Agent": _HF_UA},
            timeout=_HF_JSON_READ_SEC,
            connect=_HF_CONNECT_SEC,
        )
    except HttpRequestError as exc:
        raise ArticleError(502, f"模型接口失败：{_short_err(exc)}") from exc
    if resp.status_code >= 400:
        raise ArticleError(502, f"模型接口 HTTP {resp.status_code}")
    try:
        data = resp.json()
    except ValueError as exc:
        raise ArticleError(502, "模型接口返回异常") from exc
    if not isinstance(data, dict):
        raise ArticleError(502, "模型接口返回异常")
    return data


def hf_model_api_url(endpoint: str, revision: str | None = None) -> str:
    root = f"{endpoint.rstrip('/')}/api/models/{TEXTTELLER_REPO}"
    if revision:
        return f"{root}/revision/{revision}"
    return root


def hf_file_url(endpoint: str, revision: str, name: str) -> str:
    return f"{endpoint.rstrip('/')}/{TEXTTELLER_REPO}/resolve/{revision}/{name}"


def fetch_remote_meta(
    revision: str | None = None,
    *,
    include_hashes: bool = False,
) -> tuple[str, list[Any]]:
    endpoint = apply_hf_endpoint()
    try:
        data = hf_get_json(hf_model_api_url(endpoint, revision))
    except ArticleError:
        raise
    except Exception as exc:
        logger.exception("texteller revision fetch failed endpoint=%s", endpoint)
        raise ArticleError(
            502,
            f"无法读取 TexTeller 模型版本（{endpoint}）：{_short_err(exc)}",
        ) from exc
    sha = str(data.get("sha") or revision or "")
    if not sha:
        raise ArticleError(502, f"无法读取 TexTeller 模型版本（{endpoint}）")
    siblings = data.get("siblings") or []
    if include_hashes:
        return sha, allowed_weight_specs(siblings)
    return sha, allowed_weight_files(siblings)


def fetch_remote_revision() -> str:
    return fetch_remote_meta()[0]


def _normalize_weight_spec(entry: Any) -> tuple[str, int, str | None]:
    if len(entry) >= 3:
        name, size, digest = entry[0], entry[1], entry[2]
    else:
        name, size, digest = entry[0], entry[1], None
    name_str = str(name or "").strip()
    if not name_str or "/" in name_str or "\\" in name_str or Path(name_str).name != name_str:
        raise ArticleError(502, f"模型文件名非法：{name_str}")
    sha = str(digest or "").strip().lower() or None
    if sha is not None and not _SHA256_RE.match(sha):
        sha = None
    return name_str, max(0, int(size or 0)), sha


def _cleanup_staged(paths: list[Path]) -> None:
    for path in paths:
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass


def download_models(
    revision: str,
    dest: Path,
    progress: ProgressFn | None = None,
) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    endpoint = apply_hf_endpoint()
    staged: list[tuple[Path, Path]] = []
    created_parts: list[Path] = []
    suffix = f"{os.getpid()}.{threading.get_ident()}.part"
    try:
        try:
            _sha, raw_files = fetch_remote_meta(revision, include_hashes=True)
        except TypeError:
            _sha, raw_files = fetch_remote_meta(revision)
        files = [_normalize_weight_spec(item) for item in (raw_files or [])]
        if not files:
            raise ArticleError(502, "镜像上没有可用的 TexTeller 权重")
        total_bytes = sum(size for _, size, _ in files)
        if total_bytes > MAX_MODEL_TOTAL_BYTES:
            raise ArticleError(502, "模型文件总体积超过安全上限")
        done_bytes = 0
        cumulative_written = 0
        for index, (name, size, expected_sha) in enumerate(files, start=1):
            if size > MAX_MODEL_FILE_BYTES:
                raise ArticleError(502, f"模型文件 {name} 超过体积上限")
            current_n = 0

            def on_bytes(n: int, *, _name=name, _index=index, _done=done_bytes) -> None:
                nonlocal current_n
                current_n = max(0, n)
                if not progress:
                    return
                progress(
                    format_sync_message(
                        "download",
                        file=_name,
                        index=_index,
                        total=len(files),
                    ),
                    {
                        "phase": "download",
                        "percent": compute_download_percent(
                            done_bytes=_done,
                            current_bytes=current_n,
                            total_bytes=total_bytes,
                            files_done=_index - 1,
                            files_total=len(files),
                        ),
                        "file": _name,
                        "bytes": _done + current_n,
                        "total_bytes": total_bytes,
                        "files_done": _index - 1,
                        "files_total": len(files),
                    },
                )

            on_bytes(0)
            url = hf_file_url(endpoint, revision, name)
            target = dest / name
            part = dest / f".{name}.{suffix}"
            created_parts.append(part)
            hasher = hashlib.sha256()
            with http_stream(
                "GET",
                url,
                headers={"User-Agent": _HF_UA},
                timeout=_HF_DOWNLOAD_READ_SEC,
                connect=_HF_CONNECT_SEC,
            ) as resp:
                if resp.status_code >= 400:
                    raise ArticleError(
                        502,
                        f"下载 {name} 失败（HTTP {resp.status_code}）",
                    )
                with part.open("wb") as handle:
                    for chunk in resp.iter_bytes(64 * 1024):
                        if not chunk:
                            continue
                        next_file_bytes = current_n + len(chunk)
                        if next_file_bytes > MAX_MODEL_FILE_BYTES:
                            raise ArticleError(502, f"下载 {name} 超过单文件体积上限")
                        if cumulative_written + next_file_bytes > MAX_MODEL_TOTAL_BYTES:
                            raise ArticleError(502, "下载模型总体积超过安全上限")
                        handle.write(chunk)
                        hasher.update(chunk)
                        on_bytes(next_file_bytes)
            if current_n <= 0:
                raise ArticleError(502, f"下载 {name} 返回空文件")
            if size > 0 and current_n != size:
                raise ArticleError(502, f"下载 {name} 大小不一致（期望 {size}，实际 {current_n}）")
            if expected_sha and hasher.hexdigest() != expected_sha:
                raise ArticleError(502, f"下载 {name} SHA256 校验失败")
            staged.append((part, target))
            cumulative_written += current_n
            done_bytes += size or current_n
            on_bytes(size or current_n)
        # 全部文件校验通过后再统一原子切换，避免半套权重损坏现有可用模型。
        for part, target in staged:
            part.replace(target)
    except ArticleError:
        _cleanup_staged(created_parts)
        raise
    except HttpRequestError as exc:
        _cleanup_staged(created_parts)
        raise ArticleError(502, f"下载 TexTeller 模型失败：{_short_err(exc)}") from exc
    except Exception as exc:
        _cleanup_staged(created_parts)
        logger.exception("texteller download failed")
        raise ArticleError(502, f"下载 TexTeller 模型失败：{_short_err(exc)}") from exc


def sync_texteller_models(
    *,
    force: bool = False,
    dest: Path | None = None,
    fetch_remote: FetchRemote | None = None,
    download: DownloadModels | None = None,
    progress: ProgressFn | None = None,
) -> dict[str, str | bool]:
    folder = dest or texteller_dir()
    folder.mkdir(parents=True, exist_ok=True)
    fetch = fetch_remote or fetch_remote_revision

    def emit(phase: str, **kwargs: Any) -> None:
        if progress is None:
            return
        stats = {"phase": phase, **kwargs}
        stats.setdefault("percent", 0)
        progress(format_sync_message(phase, **kwargs), stats)

    emit("check", percent=0)
    acquired = _SYNC_LOCK.acquire(blocking=False)
    if not acquired:
        emit("wait", percent=0)
        _SYNC_LOCK.acquire()
    try:
        local = read_local_revision(folder)
        remote = fetch()
        if not force and models_ready(folder) and not should_refresh(local, remote):
            emit("skip", percent=100, updated=False, revision=local)
            return {"updated": False, "revision": local}
        if not remote:
            raise ArticleError(502, "无法读取 TexTeller 模型版本")
        if download is None:
            download_models(remote, folder, progress=progress)
        else:
            download(remote, folder)
        rev_tmp = folder / f".{REVISION_NAME}.{os.getpid()}.{threading.get_ident()}.tmp"
        rev_tmp.write_text(remote, encoding="utf-8")
        rev_tmp.replace(folder / REVISION_NAME)
        reset_runtime()
        logger.info("texteller model ready revision=%s", remote)
        emit("done", percent=100, updated=True, revision=remote)
        return {"updated": True, "revision": remote}
    finally:
        _SYNC_LOCK.release()


def ensure_texteller_models() -> None:
    if models_ready():
        return
    sync_texteller_models(force=True)


def _write_job_run(
    run_id: int,
    *,
    status: str | None = None,
    message: str | None = None,
    stats: dict[str, Any] | None = None,
    finished: bool = False,
) -> None:
    from app.core.database import SessionLocal
    from app.core.timeutil import now_naive
    from app.models.job_run import JobRun

    db = SessionLocal()
    try:
        row = db.get(JobRun, run_id)
        if row is None:
            return
        if message is not None:
            row.message = message[:500]
        if stats is not None:
            from app.services.job_run_progress import versioned_job_stats

            row.stats = versioned_job_stats(
                "texteller_model_sync",
                status=status or row.status,
                stats=stats,
                message=message if message is not None else row.message,
            )
        if status is not None:
            row.status = status
        if finished:
            row.finished_at = now_naive()
        db.commit()
    except Exception:
        logger.exception("texteller job_run write failed")
        db.rollback()
    finally:
        db.close()


def model_sync_job() -> None:
    from app.core.database import SessionLocal
    from app.services.job_run_progress import create_or_reuse_job_run

    db = SessionLocal()
    run = create_or_reuse_job_run(
        db,
        "texteller_model_sync",
        message=format_sync_message("check"),
        stats={"phase": "check"},
    )
    db.commit()
    run_id = int(run.id)
    db.close()

    last_at = 0.0
    last_sig = ""

    def progress(message: str, stats: dict[str, Any]) -> None:
        nonlocal last_at, last_sig
        now = time.monotonic()
        sig = f"{stats.get('phase')}|{stats.get('file')}|{int(stats.get('percent') or 0)}"
        force = str(stats.get("phase") or "") in {"wait", "skip", "done", "check", "error"}
        if not force and now - last_at < 0.45 and sig == last_sig:
            return
        last_at = now
        last_sig = sig
        _write_job_run(run_id, message=message, stats=stats)

    try:
        out = sync_texteller_models(force=False, progress=progress)
        if out.get("updated"):
            _write_job_run(
                run_id,
                status="ok",
                message=format_sync_message("done"),
                stats={
                    "phase": "done",
                    "updated": True,
                    "revision": out.get("revision"),
                    "result": {
                        "summary": "公式识别模型已更新",
                        "revision": out.get("revision"),
                    },
                },
                finished=True,
            )
        else:
            _write_job_run(
                run_id,
                status="ok",
                message=format_sync_message("skip"),
                stats={
                    "phase": "skip",
                    "updated": False,
                    "revision": out.get("revision"),
                    "result": {
                        "summary": "公式识别模型已是最新",
                        "revision": out.get("revision"),
                    },
                },
                finished=True,
            )
    except ArticleError as exc:
        _write_job_run(
            run_id,
            status="error",
            message=exc.message[:500],
            stats={"phase": "error", "percent": 0},
            finished=True,
        )
    except Exception as exc:
        logger.exception("texteller model sync job failed")
        _write_job_run(
            run_id,
            status="error",
            message=str(exc)[:500],
            stats={"phase": "error", "percent": 0},
            finished=True,
        )


def _open_rgb_image(raw: bytes) -> Image.Image:
    if not raw:
        raise ArticleError(400, "文件为空")
    if len(raw) > MAX_RECOGNIZE_BYTES:
        raise ArticleError(400, "识别图片不能超过 2MB")
    try:
        image = open_bounded_image(raw)
    except ImageTooLarge as exc:
        raise ArticleError(400, "图片尺寸过大") from exc
    except ImageDecodeError as exc:
        raise ArticleError(400, "无法识别该图片") from exc
    return image.convert("RGB")


def recognize_image_bytes(raw: bytes) -> str:
    if not models_ready():
        raise ArticleError(
            503,
            "公式识别模型尚未就绪，请到任务配置运行「公式识别模型」",
        )
    if not _RECOGNIZE_SLOTS.acquire(blocking=False):
        raise ArticleError(429, "已有识别任务在运行，请稍后再试")
    try:
        image = _open_rgb_image(raw)
        from app.services.articles.texteller_onnx import recognize_pil

        latex = parse_texteller_latex(recognize_pil(image, texteller_dir()))
    except ArticleError:
        raise
    except Exception as exc:
        logger.exception("texteller recognize failed")
        raise ArticleError(500, "公式识别失败") from exc
    finally:
        _RECOGNIZE_SLOTS.release()
    if not latex:
        raise ArticleError(422, "没有识别到公式")
    return latex
