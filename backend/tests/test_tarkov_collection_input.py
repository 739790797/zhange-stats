"""收集布局请求必须区分字段缺失、非法输入与主动清空。"""

import pytest
from pydantic import ValidationError

from app.api.guides.schemas import TarkovCollectionLayoutIn


def test_layout_requires_an_explicit_list_to_clear():
    with pytest.raises(ValidationError) as exc:
        TarkovCollectionLayoutIn.model_validate({"expected_revision": 0})
    assert exc.value.errors()[0]["loc"] == ("placements",)
    assert TarkovCollectionLayoutIn(placements=[], expected_revision=0).placements == []


@pytest.mark.parametrize(
    "field,value",
    [("col", -1), ("col", 14), ("row", 14), ("row", False), ("col", "1"), ("rotated", 1), ("rotated", "false")],
)
def test_layout_rejects_invalid_coordinates_and_rotation(field, value):
    item = {"item_id": "a", "col": 0, "row": 13, field: value}
    with pytest.raises(ValidationError) as exc:
        TarkovCollectionLayoutIn.model_validate({"placements": [item]})
    assert exc.value.errors()[0]["loc"] == ("placements", 0, field)
