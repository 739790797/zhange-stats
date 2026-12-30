"""站内头像：裁剪后覆盖写并登记 user_files。"""

from __future__ import annotations

import io
from pathlib import Path

import pytest
from fastapi import HTTPException, UploadFile
from PIL import Image
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from starlette.datastructures import Headers

from app.api.profile.avatar import delete_my_avatar, upload_member_avatar, upload_my_avatar

from app.core.database import Base
from app.models.member import Member
from app.models.user import User, UserRole
from app.models.user_files import UserFile
from app.services.avatar_store import (
    AVATAR_SIZE,
    delete_avatar_file,
    encode_avatar_jpeg,
    is_custom_avatar_url,
    save_avatar_bytes,
)
from app.services.user_files.store import STATUS_DELETED, STATUS_STORED, get_by_rel_path


def _session() -> Session:
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine, tables=[User.__table__, Member.__table__, UserFile.__table__])
    return sessionmaker(bind=engine, autoflush=False)()


def _png_bytes(width: int = 40, height: int = 20) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (width, height), (10, 20, 30)).save(buf, format="PNG")
    return buf.getvalue()


def test_encode_avatar_jpeg_is_square() -> None:
    jpeg = encode_avatar_jpeg(_png_bytes(40, 20))
    img = Image.open(io.BytesIO(jpeg))
    assert img.format == "JPEG"
    assert img.size == (AVATAR_SIZE, AVATAR_SIZE)


def test_save_avatar_bytes_registers_and_overwrites(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("app.services.user_files.store.upload_root", lambda: tmp_path)
    db = _session()
    user = User(
        username="alice",
        display_name="alice",
        password_hash="x",
        role=UserRole.user,
    )
    db.add(user)
    db.flush()
    member = Member(nickname="alice", user_id=user.id)
    db.add(member)
    db.flush()

    url = save_avatar_bytes(
        db,
        member.id,
        _png_bytes(),
        owner_user_id=user.id,
        original_name="face.png",
    )
    db.commit()
    assert is_custom_avatar_url(url)
    assert f"/uploads/avatars/{member.id}.jpg" in url
    rel = f"avatars/{member.id}.jpg"
    row = get_by_rel_path(db, rel)
    assert row is not None
    assert row.serial == "UF00000001"
    assert row.owner_user_id == user.id
    assert row.content_type == "image/jpeg"
    disk = tmp_path / rel
    assert disk.is_file()
    with Image.open(disk) as img:
        assert img.size == (AVATAR_SIZE, AVATAR_SIZE)

    save_avatar_bytes(
        db,
        member.id,
        _png_bytes(80, 80),
        owner_user_id=user.id,
        original_name="next.png",
    )
    db.commit()
    assert db.query(UserFile).count() == 1
    db.refresh(row)
    assert row.serial == "UF00000001"
    assert row.original_name == "next.png"

    delete_avatar_file(member.id, db=db)
    db.commit()
    assert row.status == STATUS_DELETED
    assert get_by_rel_path(db, rel) is row
    assert not disk.exists()


def _upload(color: str) -> UploadFile:
    buf = io.BytesIO()
    image = Image.new("RGB", (100, 100), color)
    if color == "blue":
        for x in range(0, 100, 4):
            image.paste("white", (x, 0, x + 1, 100))
    image.save(buf, format="PNG")
    buf.seek(0)
    return UploadFile(file=buf, filename=f"{color}.png", headers=Headers({"content-type": "image/png"}))


@pytest.fixture
def avatar_db(tmp_path, monkeypatch):
    monkeypatch.setattr("app.services.user_files.store.upload_root", lambda: tmp_path)
    engine = create_engine(f"sqlite:///{tmp_path / 'avatar.sqlite'}", connect_args={"timeout": 1})
    Base.metadata.create_all(engine)
    try:
        with Session(engine, autoflush=False) as db:
            user = User(username="alice", display_name="alice", password_hash="x", role=UserRole.user)
            db.add(user)
            db.commit()
            profile = upload_my_avatar(_upload("red"), db, user)
            yield db, user, profile, tmp_path / "avatars" / f"{profile.member_id}.jpg"
    finally:
        engine.dispose()


def _assert_unchanged(db, profile, disk, original):
    db.expire_all()
    assert db.get(Member, profile.member_id).avatar_url == profile.avatar_url
    row = db.query(UserFile).one()
    assert (row.serial, row.status, row.size_bytes, row.original_name) == (
        "UF00000001",
        STATUS_STORED,
        len(original),
        "red.png",
    )
    assert disk.read_bytes() == original


def test_registration_failure_keeps_previous_avatar(avatar_db, monkeypatch) -> None:
    db, user, profile, disk = avatar_db
    original = disk.read_bytes()

    def fail(*args, **kwargs):
        raise RuntimeError("registration failed")

    monkeypatch.setattr("app.services.user_files.store._apply_stored_meta", fail)
    with pytest.raises(RuntimeError, match="registration failed"):
        upload_my_avatar(_upload("blue"), db, user)
    db.rollback()
    _assert_unchanged(db, profile, disk, original)


@pytest.mark.parametrize("operation", ["upload", "admin", "delete"])
def test_failed_outer_commit_restores_avatar(avatar_db, monkeypatch, operation) -> None:
    db, user, profile, disk = avatar_db
    original = disk.read_bytes()

    def fail(_connection):
        raise RuntimeError("commit failed")

    with monkeypatch.context() as patch:
        patch.setattr(db.get_bind().dialect, "do_commit", fail)
        with pytest.raises(RuntimeError, match="commit failed"):
            if operation == "delete":
                delete_my_avatar(db, user)
            elif operation == "admin":
                upload_member_avatar(profile.member_id, _upload("blue"), db, user)
            else:
                upload_my_avatar(_upload("blue"), db, user)
        _assert_unchanged(db, profile, disk, original)


def test_overlapping_replacement_cannot_undo_the_winning_upload(avatar_db) -> None:
    db, user, profile, disk = avatar_db
    with Session(db.get_bind(), autoflush=False) as other:
        competing = other.get(User, user.id)
        member = db.get(Member, profile.member_id)
        member.avatar_url = save_avatar_bytes(db, member.id, _upload("blue").file.read(), owner_user_id=user.id)
        with pytest.raises(HTTPException) as failed:
            upload_my_avatar(_upload("green"), other, competing)
        assert failed.value.status_code == 409
        other.rollback()
        db.commit()
        assert disk.read_bytes() == encode_avatar_jpeg(_upload("blue").file.read())
        assert member.avatar_url != profile.avatar_url
        final = upload_my_avatar(_upload("green"), other, competing)
        db.expire_all()
        assert member.avatar_url == final.avatar_url
        assert disk.read_bytes() == encode_avatar_jpeg(_upload("green").file.read())
        row = db.query(UserFile).one()
        assert (row.serial, row.status, row.size_bytes) == ("UF00000001", STATUS_STORED, disk.stat().st_size)


def test_delete_rollback_and_retry(avatar_db) -> None:
    db, user, profile, disk = avatar_db
    original = disk.read_bytes()
    delete_avatar_file(profile.member_id, db=db)
    db.rollback()
    _assert_unchanged(db, profile, disk, original)
    assert delete_my_avatar(db, user).avatar_url is None
    assert db.query(UserFile).one().status == STATUS_DELETED
    assert not disk.exists()
