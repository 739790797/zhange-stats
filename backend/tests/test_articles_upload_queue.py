from __future__ import annotations

from io import BytesIO
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from app.api.articles import router
from app.core.database import get_db
from app.core.deps import get_current_user


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    clock = SimpleNamespace(now=5000.0)
    monkeypatch.setattr("app.core.rate_limit._get_redis", lambda: None)
    monkeypatch.setattr("app.core.rate_limit.rate_limit_enabled", lambda: True)
    monkeypatch.setattr("app.core.rate_limit.time", SimpleNamespace(monotonic=lambda: clock.now))
    return clock


def test_image_queue_waits_without_spending_post_budget(
    clock: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = FastAPI()
    app.include_router(router, prefix="/api")
    app.dependency_overrides[get_db] = lambda: None
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=1)
    monkeypatch.setattr("app.core.platform_deps.is_feature_enabled", lambda _db, _feature: True)
    monkeypatch.setattr("app.api.articles.articles_svc.ensure_can_write", lambda _db, _user: None)
    monkeypatch.setattr("app.api.articles.articles_svc.create_article", lambda *a, **k: object())
    monkeypatch.setattr(
        "app.api.articles.articles_svc.article_to_detail",
        lambda _db, _row: {
            "id": 1,
            "slug": "sample",
            "title": "sample",
            "status": "draft",
            "author": {"user_id": 1, "display_name": "writer"},
            "created_at": "2026-12-14T00:00:00Z",
            "updated_at": "2026-12-14T00:00:00Z",
        },
    )
    stored: list[str] = []

    def store(image, *, db, owner_user_id):
        assert db is None and owner_user_id == 1
        stored.append(image.filename)
        return SimpleNamespace(url=f"/uploads/articles/{image.filename}", serial="UF00000001")

    monkeypatch.setattr("app.api.articles.save_article_asset", store)
    picture = BytesIO()
    Image.new("RGB", (1, 1)).save(picture, format="PNG")
    with TestClient(app) as client:
        png = picture.getvalue()
        for i in range(100):
            response = client.post("/api/articles/assets", files={"file": (f"image-{i}.png", png, "image/png")})
            assert response.status_code == 200
        next_file = {"file": ("image-100.png", png, "image/png")}
        response = client.post("/api/articles/assets", files=next_file)
        assert response.status_code == 429
        assert response.headers["Retry-After"] == "120"
        assert stored == [f"image-{i}.png" for i in range(100)]
        # 配图额度已用完时仍可保存正文；下一窗口继续同一个文件。
        response = client.post("/api/articles", json={"title": "sample", "body": "completed"})
        assert response.status_code == 200
        clock.now += 120.1
        assert client.post("/api/articles/assets", files=next_file).status_code == 200
        assert len(stored) == 101 and stored[-1] == "image-100.png"
