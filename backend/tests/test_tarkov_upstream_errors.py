"""五个栏目都严格校验主文件，只有可选语言损坏时允许沿用主文件。"""

import json

import pytest

from app.services.tarkov import ammo, bosses, guides, tasks, traders, upstream
from app.services.tarkov.game_mode import json_resource_url

DOWNLOADS = {
    "items": (ammo.download_json_api_ammo, ammo.TarkovAmmoError),
    "tasks": (tasks.download_json_api_tasks, tasks.TarkovTasksError),
    "maps": (bosses.download_json_api_maps, bosses.TarkovBossesError),
    "hideout": (guides.download_json_guides, guides.TarkovGuidesError),
    "traders": (traders.download_json_api_traders, traders.TarkovTradersError),
}
MAIN_DATA = {
    "items": {
        "items": {
            "ammo-id": {
                "id": "ammo-id",
                "name": "Ammo",
                "properties": {"propertiesType": "ItemPropertiesAmmo", "damage": 1},
            }
        }
    },
    "tasks": {"tasks": {"task-id": {"id": "task-id", "name": "Task"}}},
    "maps": {
        "maps": {"map-id": {"id": "map-id", "normalizedName": "map-id"}},
        "mobs": {"mob-id": {"id": "mob-id", "normalizedName": "mob-id"}},
    },
    "hideout": {"station-id": {"id": "station-id", "normalizedName": "workbench", "levels": []}},
    "traders": {"trader-id": {"id": "trader-id", "normalizedName": "trader-id", "levels": []}},
}
BARTERS = [{"id": "barter-id"}]
CRAFTS = [{"id": "craft-id"}]
MALFORMED = [
    pytest.param(b"\xff", id="invalid-utf8"),
    pytest.param(b'{"data":', id="truncated"),
    pytest.param(b"[]", id="array"),
]


def _dump(data) -> bytes:
    return json.dumps({"data": data}, ensure_ascii=False).encode("utf-8")


@pytest.fixture(params=DOWNLOADS)
def resource(request, monkeypatch):
    # 藏身处还要合并两个独立列表，保留实际解码逻辑。
    lists = {json_resource_url("barters"): _dump(BARTERS), json_resource_url("crafts"): _dump(CRAFTS)}
    monkeypatch.setattr(guides, "download_bytes", lambda url, **kwargs: lists[url])
    return request.param


@pytest.mark.parametrize("raw", MALFORMED)
def test_main_decode_errors_use_domain_error(monkeypatch, resource, raw):
    download, error = DOWNLOADS[resource]
    files = {json_resource_url(resource): raw}
    monkeypatch.setattr(upstream, "download_dump", lambda url, **kwargs: (files[url], None))

    reason = "格式无效" if raw == b"[]" else "解析失败"
    with pytest.raises(error, match=f"^{resource}{reason}$"):
        download(lang="zh")


@pytest.mark.parametrize(
    "locale",
    [
        *MALFORMED,
        pytest.param(None, id="unavailable"),
        pytest.param(b"{}", id="missing-data"),
        pytest.param(_dump({}), id="empty-data"),
    ],
)
def test_optional_locale_failure_keeps_main_payload(monkeypatch, resource, locale):
    download, error = DOWNLOADS[resource]
    main = MAIN_DATA[resource]
    files = {json_resource_url(resource): _dump(main), json_resource_url(resource, lang="zh"): locale}

    def fake_download(url, **kwargs):
        raw = files[url]
        if raw is None:
            raise error("locale unavailable")
        return raw, None

    monkeypatch.setattr(upstream, "download_dump", fake_download)

    bundle = download(lang="zh")

    if resource == "hideout":
        assert bundle.payload == {"hideout": main, "barters": BARTERS, "crafts": CRAFTS, "locale": {}}
    else:
        assert bundle.payload == {"data": main}


def test_valid_locale_is_merged_into_main_payload(monkeypatch, resource):
    download, _ = DOWNLOADS[resource]
    main = MAIN_DATA[resource]
    locale = {"name": "中文名称"}
    files = {json_resource_url(resource): _dump(main), json_resource_url(resource, lang="zh"): _dump(locale)}
    monkeypatch.setattr(upstream, "download_dump", lambda url, **kwargs: (files[url], None))

    bundle = download(lang="zh")

    if resource == "hideout":
        assert bundle.payload == {"hideout": main, "barters": BARTERS, "crafts": CRAFTS, "locale": locale}
    else:
        assert bundle.payload == {"data": main, "locale": locale}
