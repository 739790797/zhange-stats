"""森空岛签到奖励解析。"""

from app.services.skland.awards import (
    arknights_awards_from_sign_resp,
    arknights_result_needs_awards,
    decorate_arknights_awards,
    endfield_awards_from_sign_resp,
    format_award_items,
)
from app.services.checkin.common import CheckinResult


def test_format_award_items_without_upstream_icon() -> None:
    text, items = format_award_items(
        [
            {
                "resource": {
                    "id": "4003",
                    "type": "DIAMOND_SHD",
                    "name": "合成玉",
                    "rarity": 4,
                },
                "count": 80,
            }
        ],
    )
    assert text == "合成玉x80"
    assert len(items) == 1
    assert items[0]["name"] == "合成玉"
    assert items[0]["count"] == 80
    assert items[0]["resource_type"] == "DIAMOND_SHD"
    assert "icon_url" not in items[0]


def test_arknights_awards_from_sign_response() -> None:
    text, items = arknights_awards_from_sign_resp(
        {
            "code": 0,
            "data": {
                "awards": [
                    {
                        "resource": {
                            "id": "4003",
                            "type": "DIAMOND_SHD",
                            "name": "合成玉",
                            "icon": "https://example.com/arknights.png",
                        },
                        "count": 80,
                    }
                ]
            },
        }
    )
    assert text == "合成玉x80"
    assert items[0]["icon_url"] == "https://example.com/arknights.png"


def test_decorating_arknights_awards_keeps_official_icons_and_ignores_legacy_type_guesses() -> None:
    old_url = "/api/skland/arknights/assets/item/DIAMOND_SHD.png"
    official_url = "https://example.com/arknights.png"
    awards = [
        {"name": "合成玉", "count": 80, "resource_type": "DIAMOND_SHD", "icon_url": old_url},
        {"name": "龙门币", "count": 100, "icon_url": official_url},
    ]
    assert decorate_arknights_awards(awards) == [
        {"name": "合成玉", "count": 80, "resource_type": "DIAMOND_SHD"},
        awards[1],
    ]
    assert awards[0]["icon_url"] == old_url


def test_arknights_result_needs_awards_only_for_text_only_result() -> None:
    bare = CheckinResult(
        game_code="arknights",
        game_name="明日方舟",
        role_uid="1",
        role_name="a",
        channel_name="官服",
        status="already",
        message="今日已签到，获得：合成玉x80",
        awards_text="合成玉x80",
        awards=None,
    )
    assert arknights_result_needs_awards(bare) is True
    structured = CheckinResult(
        game_code="arknights",
        game_name="明日方舟",
        role_uid="1",
        role_name="a",
        channel_name="官服",
        status="already",
        message="今日已签到，获得：合成玉x80",
        awards_text="合成玉x80",
        awards=[
            {
                "name": "合成玉",
                "count": 80,
                "resource_type": "DIAMOND_SHD",
            }
        ],
    )
    assert arknights_result_needs_awards(structured) is False


def test_endfield_awards_keep_resource_icon() -> None:
    text, items = endfield_awards_from_sign_resp(
        {
            "data": {
                "awardIds": [{"id": "1"}],
                "resourceInfoMap": {
                    "1": {
                        "name": "货币",
                        "count": 3000,
                        "type": "token",
                        "icon": "https://example.com/ef.png",
                    }
                },
            }
        }
    )
    assert text == "货币x3000"
    assert items[0]["icon_url"] == "https://example.com/ef.png"


def test_format_award_items_keeps_resource_icon() -> None:
    _text, items = format_award_items(
        [
            {
                "resource": {
                    "id": "x",
                    "type": "token",
                    "name": "货币",
                    "icon": "https://example.com/ef.png",
                },
                "count": 3000,
            }
        ],
    )
    assert items[0]["icon_url"] == "https://example.com/ef.png"
