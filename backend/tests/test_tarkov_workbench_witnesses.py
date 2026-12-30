"""枪匠小模型。见证由槽树、装配校验和目标对照共同确认，不复写评分公式。"""

from dataclasses import replace

import pytest

from app.services.tarkov import workbench as wb
from app.services.tarkov import workbench_gunsmith as gs
from tests.test_tarkov_workbench import _add_slot, _payload


@pytest.fixture
def model():
    index = wb.build_index("json.tarkov.dev", _payload())
    gun = index.items["gun1"]
    gun.factory_ids = []
    gun.slots = []
    index.slots.clear()
    return index, gun


def _part(index, ident, **attrs):
    index.items[ident] = replace(index.items["rail1"], id=ident, name=ident, slots=[], price_rub=1, **attrs)


def _check(index, gun, spec, pairs):
    wb.validate_build(index, gun, pairs)
    assert wb.compatible_pairs(index, gun, pairs) == pairs
    return gs.evaluate_build(index, gun, dict(pairs), spec, gun.default_ammo_id)


def test_tarkov_single_slot_witness_and_exhaustive_impossibility(model):
    index, gun = model
    for item in ("P", "Q"):
        _part(index, item)
    _add_slot(index, gun.id, "only", ["P", "Q"])
    single = {"required_items": [{"id": "P"}]}
    solution = gs.solve_spec(index, gun, single)
    assert solution["status"] == "optimal"
    assert solution["pairs"] == [("only", "P")]
    assert _check(index, gun, single, solution["pairs"])["ok"]

    both = {"required_items": [{"id": "P"}, {"id": "Q"}]}
    # 唯一槽的全部合法状态。与仅仅没找到解的模型分开。
    for pairs in ([], [("only", "P")], [("only", "Q")]):
        assert not _check(index, gun, both, pairs)["ok"]
    result = gs.solve_spec(index, gun, both)
    assert result["status"] == "infeasible"
    assert result["checklist"] == _check(index, gun, both, result["pairs"])
    assert len(result["checklist"]["missing_items"]) == 1


def _solve_witness(index, gun, spec, witness):
    assert _check(index, gun, spec, witness)["ok"]
    result = gs.solve_spec(index, gun, spec)
    checked = _check(index, gun, spec, result["pairs"])
    assert result["checklist"] == checked
    assert result["status"] == "optimal"
    assert result["reason"] == ""
    assert checked["ok"]


@pytest.mark.parametrize("category", [False, True], ids=["two-adapters", "category-via-adapter"])
def test_tarkov_unreached_slot_has_a_valid_witness(model, category):
    index, gun = model
    _part(index, "mount")
    _part(index, "target", categories={"target-category"})
    _add_slot(index, gun.id, "root", ["mount"])
    witness = [("root", "mount")]
    if category:
        spec = {"required_category_groups": [[{"id": "target-category"}]]}
        _add_slot(index, "mount", "leaf", ["target"])
    else:
        spec = {"required_items": [{"id": "target"}]}
        _part(index, "adapter")
        _add_slot(index, "mount", "middle", ["adapter"])
        _add_slot(index, "adapter", "leaf", ["target"])
        witness.append(("middle", "adapter"))
    _solve_witness(index, gun, spec, [*witness, ("leaf", "target")])


def test_tarkov_capacity_witness_after_candidate_cutoff(model):
    index, gun = model
    ids = [f"mag{i:02}" for i in range(25)]
    for item in ids:
        _part(index, item, mag_capacity=60 if item == ids[-1] else 30)
    _add_slot(index, gun.id, "mag", ids)
    spec = {"constraints": {"min_mag_capacity": 60}}
    valid = [item for item in ids if _check(index, gun, spec, [("mag", item)])["ok"]]
    assert valid == ["mag24"]
    _solve_witness(index, gun, spec, [("mag", "mag24")])


@pytest.mark.parametrize(("target", "status"), [(60, "optimal"), (90, "budget_exhausted")])
def test_tarkov_magazine_threshold_guides_large_slot_search(model, target, status):
    index, gun = model
    ids = [f"mag{i:03}" for i in range(300)]
    for item in ids:
        _part(index, item, mag_capacity=60 if item == ids[-1] else 30)
    _add_slot(index, gun.id, "mag", ids)
    spec = {"constraints": {"min_mag_capacity": target}}
    result = gs.solve_spec(index, gun, spec)
    assert result["status"] == status
    assert result["checklist"] == _check(index, gun, spec, result["pairs"])
    assert result["checklist"]["ok"] == (target == 60)
    assert result["pairs"] == [("mag", "mag299")]
    if target == 90:
        assert "预算" in result["reason"]


@pytest.mark.parametrize("extra_slots", [0, 8], ids=["small", "above-exact-budget"])
def test_tarkov_two_simultaneous_changes_can_meet_threshold(model, extra_slots):
    index, gun = model
    spec = {"constraints": {"min_ergonomics": 50}}
    witness = [("left", "P"), ("right", "Q")]
    for slot, item in witness:
        _part(index, item, ergo=5)
        _add_slot(index, gun.id, slot, [item])
        assert not _check(index, gun, spec, [(slot, item)])["ok"]
    for i in range(extra_slots):
        _part(index, f"other{i}")
        _add_slot(index, gun.id, f"slot{i}", [f"other{i}"])
    _solve_witness(index, gun, spec, witness)


def test_tarkov_iteration_budget_stops_one_removal_before_success(model):
    index, gun = model
    for i in range(81):
        item = f"part{i}"
        _part(index, item)
        _add_slot(index, gun.id, f"slot{i}", [item])
        gun.factory_ids.append(item)
    assert len(wb.map_factory_pairs(index, gun.id)) == 81
    spec = {"constraints": {"max_weight": 1}}
    assert _check(index, gun, spec, [])["ok"]
    result = gs.solve_spec(index, gun, spec)
    assert result["status"] == "budget_exhausted"
    assert "预算" in result["reason"]
    assert len(result["pairs"]) == 1
    assert result["checklist"] == _check(index, gun, spec, result["pairs"])
    assert result["checklist"]["unmet_constraints"] == ["max_weight"]


def test_tarkov_missing_item_data_does_not_prove_impossibility(model):
    index, gun = model
    _add_slot(index, gun.id, "root", ["unknown"])
    spec = {"required_items": [{"id": "unknown"}]}
    result = gs.solve_spec(index, gun, spec)
    assert result["status"] == "insufficient_data"
    assert "图鉴" in result["reason"]
    assert result["pairs"] == []
    assert result["checklist"] == _check(index, gun, spec, [])
    assert not result["checklist"]["ok"]


def test_tarkov_unknown_category_does_not_prove_impossibility(model):
    index, gun = model
    spec = {"required_category_groups": [[{"id": "unknown"}]]}
    result = gs.solve_spec(index, gun, spec)
    assert result["status"] == "insufficient_data"
    assert result["checklist"] == _check(index, gun, spec, result["pairs"])
    assert result["checklist"]["missing_categories"]


def test_tarkov_unsearched_combinations_are_not_proven_impossible(model):
    index, gun = model
    for i in range(12):
        item = f"part{i}"
        _part(index, item)
        _add_slot(index, gun.id, f"slot{i}", [item])
    spec = {"constraints": {"min_ergonomics": 90}}
    result = gs.solve_spec(index, gun, spec)
    assert result["status"] == "not_found"
    assert "未找到" in result["reason"]
    assert result["checklist"] == _check(index, gun, spec, result["pairs"])
    assert result["checklist"]["unmet_constraints"] == ["min_ergonomics"]
