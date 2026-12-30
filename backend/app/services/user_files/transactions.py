"""固定路径文件与 SQLAlchemy 事务的提交、补偿；不改变追加式附件的写入流程。"""

from __future__ import annotations

import hashlib
import logging
import shutil
import uuid
from contextlib import ExitStack
from dataclasses import dataclass, field
from pathlib import Path

from sqlalchemy import event
from sqlalchemy.orm import Session, SessionTransaction

from app.services.job_execution_lock import local_file_lock

logger = logging.getLogger(__name__)
_STATE = "user_files.pending"
_HOOKED = "user_files.hooked"


@dataclass
class _Changes:
    locks: ExitStack = field(default_factory=ExitStack)
    locked: set[Path] = field(default_factory=set)
    # 同一事务同一路径只发布最后一次写入；None 表示删除。
    pending: dict[SessionTransaction, dict[Path, tuple[Path, bytes | None]]] = field(default_factory=dict)
    backups: dict[Path, Path | None] = field(default_factory=dict)
    committed: bool = False

    def publish(self, dest: Path, private: Path, raw: bytes | None) -> None:
        token = uuid.uuid4().hex
        backup = private / f"{token}.bak"
        if raw is None:
            if dest.exists():
                dest.replace(backup)
                self.backups[dest] = backup
            return
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = private / f"{token}.tmp"
        try:
            tmp.write_bytes(raw)
            existed = dest.exists()
            if existed:
                shutil.copyfile(dest, backup)
            tmp.replace(dest)
            self.backups[dest] = backup if existed else None
        finally:
            tmp.unlink(missing_ok=True)
            if dest not in self.backups:
                backup.unlink(missing_ok=True)

    def finish(self) -> None:
        with self.locks:
            for dest, backup in self.backups.items():
                try:
                    if self.committed:
                        if backup:
                            backup.unlink(missing_ok=True)
                    elif backup:
                        backup.replace(dest)
                    else:
                        dest.unlink(missing_ok=True)
                except OSError as exc:
                    # 数据库事务已经结束。保留无法恢复的副本，不把已提交的请求伪报为失败。
                    logger.error(
                        "user file %s failed: %s", "cleanup" if self.committed else "restore", type(exc).__name__
                    )


def _before_commit(db: Session) -> None:
    changes = db.info.get(_STATE)
    if changes is None or db.in_nested_transaction():
        return
    db.flush()  # 含外层成员 URL 在内的所有登记成功后，才允许切换公开文件。
    for dest, (private, raw) in changes.pending.get(db.get_transaction(), {}).items():
        changes.publish(dest, private, raw)


def _after_commit(db: Session) -> None:
    changes = db.info.get(_STATE)
    if changes is None:
        return
    nested = db.get_nested_transaction()
    if nested is None:
        changes.committed = True
    else:
        changes.pending.setdefault(nested.parent, {}).update(changes.pending.pop(nested, {}))


def _after_end(db: Session, transaction: SessionTransaction) -> None:
    changes = db.info.get(_STATE)
    if changes is None:
        return
    if transaction.parent is not None:
        changes.pending.pop(transaction, None)
        return
    # 也处理 Session.close() 隐式回滚；锁必须覆盖补偿，以免误删并发赢家。
    db.info.pop(_STATE).finish()


def stage_file(db: Session, dest: Path, private: Path, raw: bytes | None) -> None:
    """先锁定固定路径，直到外层提交或回滚；竞争者立即失败，不与数据库锁互等。"""
    transaction = db.get_nested_transaction() or db.get_transaction() or db.begin()
    if not db.info.get(_HOOKED):
        event.listen(db, "before_commit", _before_commit)
        event.listen(db, "after_commit", _after_commit)
        event.listen(db, "after_transaction_end", _after_end)
        db.info[_HOOKED] = True
    changes = db.info.setdefault(_STATE, _Changes())
    if dest not in changes.locked:
        key = hashlib.sha256(str(dest).encode()).hexdigest()
        changes.locks.enter_context(local_file_lock(private / f"{key}.lock"))
        changes.locked.add(dest)
    changes.pending.setdefault(transaction, {})[dest] = (private, raw)
