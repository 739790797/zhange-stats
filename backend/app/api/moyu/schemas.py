"""摸鱼合集 API 响应 schema。"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


class MoyuGameItem(BaseModel):
    id: str
    repo_id: str
    repo_branch: str
    name: str
    english_name: str
    tagline: str
    description: str
    category: str
    tags: list[str]
    language_status: str
    stealth_score: int
    save_hint: str
    license_label: str
    source_url: str
    homepage_url: str | None = None
    play_url: str
    entry_path: str
    featured: bool
    badge_glyph: str
    accent_color: str
    logo_url: str | None = None
    logo_pixelated: bool = False
    logo_surface: Literal["light", "dark"] = "light"
    warning: str | None = None
    synced: bool
    commit: str | None = None
    updated_at: str | None = None
    has_save: bool = False
    save_bytes: int = 0
    save_revision: int | None = None
    save_updated_at: str | None = None


class MoyuGamesResponse(BaseModel):
    games: list[MoyuGameItem]
    categories: list[str]
    tags: list[str]
    total_count: int
    synced_count: int
    sync_job_id: str


class MoyuGameSaveIn(BaseModel):
    storage: dict[str, Any] = Field(default_factory=dict)
    indexeddb: dict[str, Any] | None = None
    expected_revision: int | None = None


class MoyuGameSaveMetaOut(BaseModel):
    game_id: str
    exists: bool
    save_bytes: int
    revision: int
    updated_at: str | None = None


class MoyuGameSaveOut(MoyuGameSaveMetaOut):
    storage: dict[str, str] = Field(default_factory=dict)
    indexeddb: dict[str, Any] | None = None


class MoyuGameSaveDeleteOut(BaseModel):
    ok: bool
    deleted: bool
