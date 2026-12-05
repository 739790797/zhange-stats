from __future__ import annotations

import json
from datetime import datetime
from html import escape

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.api.jobs.catalog import JOB_CATALOG
from app.api.skland.arknights import router
from app.core import platform_deps, timeutil
from app.core.database import get_db
from app.core.deps import get_current_user
from app.models.arknights import ArknightsOperator
from app.models.guide_raw import GuideRaw
from app.services import platform_features, scheduler_config, scheduler_runtime
from app.services.guide_raw.pipeline import upsert_raw
from app.services.skland import arknights_releases as releases

_URL = "/api/skland/arknights/operator-releases"
_RELEASE_PAGE = "干员上线时间一览"
_VERSION_PAGE = "客户端版本"
_RELEASE_HEAD = """
<tr><th>干员</th><th>稀有度</th><th>国服上线时间</th><th>国服上线途径</th>
<th>主要获得方式</th><th>干员预告</th></tr>
"""
_VERSION_HEAD = """
<tr><th>版本名</th><th>对应活动</th><th>上线时间</th><th>公告</th></tr>
"""


def _row(
    name: str,
    released_at: str,
    preview: str,
    *,
    rarity: str = "6",
    channel: str = "活动",
    acquisition: str = "寻访",
) -> str:
    return (
        f'<tr><td><a href="/w/{escape(name)}">{escape(name)}</a></td><td>{rarity}</td>'
        f"<td>{released_at}</td><td>{escape(channel)}</td><td>{escape(acquisition)}</td><td>{preview}</td></tr>"
    )


def _release_document(*rows: str, revision: int = 42) -> dict:
    other_table = "<table><tr><th>不相关的表</th></tr></table>"
    return {
        "revid": revision,
        "text": f"{other_table}<table><tbody>{_RELEASE_HEAD}{''.join(rows)}</tbody></table>",
    }


def _version_row(
    number: str,
    activity: str,
    updated_on: str,
    *,
    rowspan: int = 1,
    activity_rowspan: int = 1,
) -> str:
    return (
        f'<tr><td rowspan="{rowspan}">{escape(number)}</td>'
        f'<td rowspan="{activity_rowspan}">{escape(activity)}</td>'
        f"<td>{updated_on}</td><td>版本公告</td></tr>"
    )


def _version_continuation(activity: str, updated_on: str) -> str:
    return f"<tr><td>{escape(activity)}</td><td>{updated_on}</td><td>补充公告</td></tr>"


def _version_continuation_with_activity_span(updated_on: str) -> str:
    return f"<tr><td>{updated_on}</td><td>补丁公告</td></tr>"


def _version_document(*rows: str, revision: int = 84) -> dict:
    other_table = "<table><tr><th>不相关的版本导航</th></tr></table>"
    return {
        "revid": revision,
        "text": f"{other_table}<table><tbody>{_VERSION_HEAD}{''.join(rows)}</tbody></table>",
    }


def _snapshot(releases_doc: dict, versions_doc: dict) -> str:
    return json.dumps({"releases": releases_doc, "client_versions": versions_doc}, ensure_ascii=False)


def _stub_upstream(
    monkeypatch,
    release_document: dict | None = None,
    version_document: dict | None = None,
    *,
    statuses: dict[str, int] | None = None,
) -> list[str]:
    pages = {
        _RELEASE_PAGE: release_document or _release_document(_row("测试干员", "2026年1月1日 10:00", "测试主题")),
        _VERSION_PAGE: version_document or _version_document(_version_row("2.7.91", "测试活动", "2026年1月1日")),
    }
    page_statuses = statuses or {}
    calls: list[str] = []

    def request(method, url, **kwargs):
        assert method == "GET" and url == "https://prts.wiki/api.php"
        page_name = kwargs["params"]["page"]
        calls.append(page_name)
        assert page_name in pages
        assert kwargs["params"]["prop"] == "text|revid"
        assert kwargs["params"]["formatversion"] == 2
        assert kwargs["follow_redirects"] is False
        assert "Cookie" not in kwargs["headers"]
        return httpx.Response(
            page_statuses.get(page_name, 200),
            json={"parse": {"title": page_name, **pages[page_name]}},
        )

    monkeypatch.setattr(releases, "http_request", request)
    return calls


@pytest.fixture
def db():
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    GuideRaw.__table__.create(engine)
    ArknightsOperator.__table__.create(engine)
    try:
        with Session(engine, autoflush=False) as session:
            yield session
    finally:
        engine.dispose()


def _main_versions() -> dict:
    return _version_document(
        _version_row("2.7.91", "十一月主题", "2026年11月16日", rowspan=2),
        _version_continuation("周年主题", "2026年11月1日"),
        _version_row("2.7.81", "十月活动", "2026年10月24日", rowspan=2, activity_rowspan=2),
        _version_continuation_with_activity_span("2026年10月16日"),
        _version_row("2.3.01", "旧版本活动", "2024年4月16日"),
        _version_row("0.7.31", "开服版本", "2019年4月30日"),
    )


def test_groups_by_client_version_and_keeps_theme_pool_and_acquisition_separate(db, monkeypatch) -> None:
    db.add_all(
        [
            ArknightsOperator(name="干员 A", char_id="char_a", avatar_url="/api/local/a.png", profession="SNIPER"),
            ArknightsOperator(
                name="未有头像",
                char_id="char_legacy",
                avatar_url="/api/skland/arknights/assets/avatar/char_legacy.png",
                profession="CASTER",
            ),
            ArknightsOperator(name="同名", char_id="char_same1", avatar_url="/api/local/same1.png", profession="MEDIC"),
            ArknightsOperator(name="同名", char_id="char_same2", avatar_url="/api/local/same2.png", profession="TANK"),
        ]
    )
    db.commit()
    monkeypatch.setattr(timeutil, "now", lambda: datetime(2026, 12, 1, 10, tzinfo=timeutil.BEIJING))
    calls = _stub_upstream(
        monkeypatch,
        _release_document(
            _row(
                "将实装",
                "2026年12月1日 12:00",
                "<a>周年主题</a><script>noise</script>",
                channel="「限定寻访·周年」首发卡池",
                acquisition="限定寻访",
            ),
            _row(
                "干员Ａ",
                "2026年11月30日 12:00",
                "<a>周年主题</a><script>noise</script>",
                channel="「限定寻访·周年」首发卡池",
                acquisition="限定寻访",
            ),
            _row("干员 A", "2026年12月2日 12:00", "复刻"),
            _row("同名", "2026年11月22日 12:00", "&nbsp;"),
            _row("未有头像", "2026年11月22日 16:00", "", channel="标准寻访", acquisition="标准寻访"),
            _row("阿米娅（医疗）", "2024年5月1日 16:00", "活动主题", channel="活动获得", acquisition="活动获得"),
            _row("开服干员", "2019年4月30日 10:00", "", channel="开服", acquisition="公开招募"),
            _row("临时干员", "2026年12月2日 12:00", "不展示", acquisition="无"),
        ),
        _main_versions(),
    )

    result = releases.sync_operator_releases(db)
    assert result == {
        "changed": True,
        "revision": 42,
        "version_revision": 84,
        "operator_count": 7,
        "version_count": 4,
    }
    assert calls == [_RELEASE_PAGE, _VERSION_PAGE]
    catalog = releases.list_operator_releases(db)
    assert catalog["source_revision"] == 42
    assert catalog["client_version_revision"] == 84
    assert catalog["client_version_source_url"] == releases.PRTS_CLIENT_VERSION_URL
    current, legacy, launch = catalog["groups"]
    assert [group["client_version"] for group in catalog["groups"]] == ["2.7.91", "2.3.01", "0.7.31"]
    assert current["client_version_released_on"].isoformat() == "2026-11-01"
    assert current["client_version_activities"] == ["十一月主题", "周年主题"]
    assert current["first_release_at"].isoformat() == "2026-11-22T12:00:00+08:00"
    assert current["last_release_at"].isoformat() == "2026-12-01T12:00:00+08:00"
    assert [op["upcoming"] for op in current["operators"] if op["name"] == "将实装"] == [True]
    operator = next(op for op in current["operators"] if op["name"] == "干员Ａ")
    assert operator["char_id"] == "char_a"
    assert operator["avatar_url"] == "/api/local/a.png"
    assert (operator["profession"], operator["profession_label"], operator["rarity"]) == ("SNIPER", "狙击", 6)
    assert operator["preview_theme"] == "周年主题"
    assert operator["first_up_pool"] == "「限定寻访·周年」首发卡池"
    assert operator["acquisition_method"] == "限定寻访"
    standard = next(op for op in current["operators"] if op["name"] == "未有头像")
    assert standard["first_up_pool"] == "加入标准寻访"
    assert standard["acquisition_method"] == "标准寻访"
    assert standard["char_id"] == "char_legacy"
    assert standard["avatar_url"] == "/api/skland/arknights/assets/avatar/char_legacy.png"
    duplicate_name = next(op for op in current["operators"] if op["name"] == "同名")
    assert duplicate_name["avatar_url"] is None and duplicate_name["profession"] is None
    assert legacy["operators"][0]["name"] == "阿米娅（医疗）"
    assert legacy["operators"][0]["char_id"] == "char_1037_amiya3"
    assert legacy["operators"][0]["avatar_url"] == "/api/skland/arknights/assets/avatar/char_1037_amiya3.png"
    assert legacy["operators"][0]["profession_label"] == "医疗"
    assert launch["operators"][0]["name"] == "开服干员"


def test_operators_are_sorted_by_rarity_then_original_release_order(db, monkeypatch) -> None:
    _stub_upstream(
        monkeypatch,
        _release_document(
            _row("五星", "2026年11月30日 10:00", "预告主题", rarity="5"),
            _row("晚实装甲", "2026年11月30日 17:00", "同主题"),
            _row("早实装", "2026年11月30日 11:00", "同主题"),
            _row("晚实装乙", "2026年11月30日 17:00", "同主题"),
            _row("星级未知", "2026年11月30日 09:00", "同主题", rarity=""),
        ),
        _version_document(_version_row("2.7.91", "测试活动", "2026年11月1日")),
    )
    releases.sync_operator_releases(db)

    (group,) = releases.list_operator_releases(db)["groups"]
    assert [(op["name"], op["rarity"]) for op in group["operators"]] == [
        ("早实装", 6),
        ("晚实装甲", 6),
        ("晚实装乙", 6),
        ("五星", 5),
        ("星级未知", None),
    ]
    assert group["first_release_at"].hour == 9
    assert group["last_release_at"].hour == 17


@pytest.mark.parametrize(
    "invalid",
    [
        "bad_release_date",
        "changed_release_header",
        "unsupported_colspan",
        "bad_version_date",
        "bad_version_number",
        "changed_version_header",
        "release_http_failure",
        "version_http_failure",
        "truncated",
        "truncated_versions",
        "older_release_revision",
        "older_version_revision",
    ],
)
def test_failed_sync_keeps_last_valid_snapshot(db, monkeypatch, invalid) -> None:
    row_a = _row("干员 A", "2026年11月28日 12:00", "旧预告")
    row_b = _row("干员 B", "2026年12月1日 12:00", "旧预告")
    releases_doc = _release_document(row_a, row_b)
    versions_doc = _version_document(
        _version_row("2.7.91", "旧活动", "2026年11月1日"),
        _version_row("2.7.81", "再早一次活动", "2026年10月1日"),
        revision=84,
    )
    _stub_upstream(monkeypatch, releases_doc, versions_doc)
    releases.sync_operator_releases(db)
    previous = releases.list_operator_releases(db)

    candidate_release = _release_document(row_a, row_b, revision=43)
    candidate_version = _version_document(
        _version_row("2.7.91", "新活动", "2026年11月1日"),
        _version_row("2.7.81", "再早一次活动", "2026年10月1日"),
        revision=85,
    )
    statuses: dict[str, int] = {}
    if invalid == "bad_release_date":
        candidate_release["text"] = candidate_release["text"].replace("11月28日", "2月30日")
    elif invalid == "changed_release_header":
        candidate_release["text"] = candidate_release["text"].replace("干员预告</th>", "其他</th>")
    elif invalid == "unsupported_colspan":
        candidate_release["text"] = candidate_release["text"].replace("<td>旧预告", '<td colspan="2">旧预告', 1)
    elif invalid == "bad_version_date":
        candidate_version["text"] = candidate_version["text"].replace("11月1日", "2月30日")
    elif invalid == "bad_version_number":
        candidate_version["text"] = candidate_version["text"].replace("2.7.91", "待定活动")
    elif invalid == "changed_version_header":
        candidate_version["text"] = candidate_version["text"].replace("<th>公告</th>", "<th>更新</th>")
    elif invalid == "truncated":
        candidate_release = _release_document(row_a, revision=43)
    elif invalid == "truncated_versions":
        candidate_version = _version_document(_version_row("2.7.91", "新活动", "2026年11月1日"), revision=85)
    elif invalid == "older_release_revision":
        candidate_release["revid"] = 41
    elif invalid == "older_version_revision":
        candidate_version["revid"] = 83
    elif invalid == "release_http_failure":
        statuses[_RELEASE_PAGE] = 503
    elif invalid == "version_http_failure":
        statuses[_VERSION_PAGE] = 503
    _stub_upstream(monkeypatch, candidate_release, candidate_version, statuses=statuses)
    with pytest.raises(releases.ArknightsReleaseError):
        releases.sync_operator_releases(db)
    assert releases.list_operator_releases(db) == previous


def test_old_single_page_snapshot_is_read_without_inventing_a_version(db) -> None:
    legacy = _release_document(_row("旧缓存干员", "2026年1月1日 10:00", "旧预告"))
    upsert_raw(db, "arknights", "operator_releases", releases.PRTS_PAGE_URL, json.dumps(legacy, ensure_ascii=False))

    catalog = releases.list_operator_releases(db)
    group = catalog["groups"][0]
    assert group["client_version"] is None
    assert group["client_version_released_on"] is None
    assert group["operators"][0]["preview_theme"] == "旧预告"
    assert catalog["client_version_revision"] is None


def test_login_is_required_but_release_reads_never_call_upstream_or_require_a_member(db, monkeypatch) -> None:
    _stub_upstream(
        monkeypatch,
        _release_document(_row("测试干员", "2026年1月1日 10:00", "测试主题")),
        _version_document(_version_row("2.7.91", "测试活动", "2026年1月1日")),
    )
    releases.sync_operator_releases(db)
    app = FastAPI()
    app.include_router(router, prefix="/api/skland")
    app.dependency_overrides[get_db] = lambda: db
    monkeypatch.setattr(platform_deps, "is_feature_enabled", lambda *_: True)

    def no_upstream(*_args, **_kwargs):
        pytest.fail("No upstream request is allowed when reading the catalog")

    monkeypatch.setattr(releases, "http_request", no_upstream)
    with TestClient(app) as client:
        assert client.get(_URL).status_code == 401
        app.dependency_overrides[get_current_user] = lambda: object()
        response = client.get(_URL)
        assert response.status_code == 200
        data = response.json()
        group = data["groups"][0]
        assert group["client_version"] == "2.7.91"
        assert group["client_version_released_on"] == "2026-01-01"
        operator = group["operators"][0]
        assert (operator["rarity"], operator["profession"], operator["profession_label"]) == (6, None, None)
        db.query(GuideRaw).delete()
        db.commit()
        assert client.get(_URL).json() == {
            "source_url": releases.PRTS_PAGE_URL,
            "client_version_source_url": releases.PRTS_CLIENT_VERSION_URL,
            "synced_at": None,
            "source_revision": None,
            "client_version_revision": None,
            "groups": [],
        }
        monkeypatch.setattr(platform_deps, "is_feature_enabled", lambda *_: False)
        assert client.get(_URL).status_code == 403


def test_release_job_is_available_as_a_daily_managed_sync(monkeypatch) -> None:
    job = releases.RELEASE_JOB_KEY
    node_id = platform_features.JOB_FEATURE_IDS[job]
    nodes = {node["id"]: ancestors for node, ancestors in platform_features._iter_nodes()}
    assert nodes[node_id] == ("skland", "skland.arknights")
    entry = next(item for item in JOB_CATALOG if item["id"] == job)
    assert entry["kind"] == "cron" and entry["sync_category"] == "data_pipeline"
    assert "客户端版本" in entry["description"]
    assert scheduler_config.load_scheduler_config()[job] == {"enabled": True, "hour": 4, "minute": 15}
    monkeypatch.setattr(scheduler_runtime, "_job_feature_allowed", lambda *_: True)
    assert scheduler_runtime.resolve_sync_job_handler(job, None) is releases.operator_release_sync_job
    monkeypatch.setattr(scheduler_runtime, "_job_feature_allowed", lambda *_: False)
    with pytest.raises(RuntimeError, match="未启用"):
        scheduler_runtime.resolve_sync_job_handler(job, None)
