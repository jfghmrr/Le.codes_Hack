"""SceneProposal v3 schema, rules and the v3 -> v2 down-conversion (movelogic_cv/contract.py).

The same golden pair is checked by backend/src/schema/proposal.rs and tests-unit/scene-cases.ts: the v3 fixture
down-converts to exactly the v2 golden fixture.
"""

import copy
import json
from pathlib import Path

import jsonschema
import pytest

from movelogic_cv import categories, contract
from movelogic_cv.contract import ContractError, check, for_version, requested_version, to_v2

ROOT = Path(__file__).resolve().parents[2]
CONTRACTS = ROOT / "contracts"
V2_SCHEMA = jsonschema.Draft202012Validator(json.loads((CONTRACTS / "scene-proposal.schema.json").read_text()))
V3_SCHEMA = jsonschema.Draft202012Validator(json.loads((CONTRACTS / "scene-proposal-v3.schema.json").read_text()))
V2 = json.loads((CONTRACTS / "fixtures" / "scene-proposal.valid.json").read_text())
V3 = json.loads((CONTRACTS / "fixtures" / "scene-proposal-v3.valid.json").read_text())
DOCUMENT_SCHEMA = json.loads((CONTRACTS / "scene-document.schema.json").read_text())


def v3():
    return copy.deepcopy(V3)


def valid_v2(p):
    V2_SCHEMA.validate(p)
    check(p)


def errors(validator, p):
    return [e.message for e in validator.iter_errors(p)]


def test_schemas_are_valid_draft_2020_12():
    for name in ("scene-proposal.schema.json", "scene-proposal-v3.schema.json"):
        jsonschema.Draft202012Validator.check_schema(json.loads((CONTRACTS / name).read_text()))


def test_golden_fixtures_pass_their_schema_and_rules_and_not_the_other():
    V3_SCHEMA.validate(V3)
    check(V3)
    valid_v2(V2)
    assert errors(V2_SCHEMA, V3), "v3 must not pass as v2"
    assert errors(V3_SCHEMA, V2), "v2 must not pass as v3"


def test_v3_golden_down_converts_to_the_v2_golden():
    before = v3()
    assert to_v2(before) == V2
    assert before == V3, "the input is not modified"
    assert list(to_v2(before)) == list(V2), "key order is kept"


def test_v2_categories_match_the_scene_document_and_the_class_map():
    assert list(contract.CANONICAL_CATEGORIES) == DOCUMENT_SCHEMA["$defs"]["object"]["properties"]["category"]["enum"]
    assert contract.CANONICAL_CATEGORIES == categories.CANONICAL_CATEGORIES
    assert contract.V2_CATEGORIES == categories.LEGACY_CATEGORIES
    defs = json.loads((CONTRACTS / "scene-proposal-v3.schema.json").read_text())["$defs"]
    assert tuple(defs["category"]["enum"]) == contract.CANONICAL_CATEGORIES


def test_every_emitted_class_rule_fits_the_v3_contract():
    """The detector stage's class map (categories.py) produces only values v3 accepts."""
    for rule in categories.emitted_rules():
        assert rule.canonical in contract.CANONICAL_CATEGORIES
        if rule.subtype is not None:
            assert contract.SUBTYPE.match(rule.subtype), rule.label
        if rule.visual_model is not None:
            assert contract.ID.match(rule.visual_model), rule.label
        for label in (None, *rule.refines):
            assert contract.v2_label_allowed(rule.canonical, label), (rule.label, label)


def test_v2_label_rule():
    allowed = contract.v2_label_allowed
    assert allowed("chair", "chair") and allowed("chair", None)
    assert not allowed("chair", "sofa") and not allowed("table", "chair") and not allowed("bed", "table")
    assert allowed("armchair", "chair") and allowed("armchair", "sofa") and allowed("desk", "table")
    assert allowed("unknown", "chair") and allowed("wardrobe", None)
    assert not allowed("wardrobe", "wardrobe") and not allowed("unknown", "unknown")


def test_schema_and_rules_reject_a_v2_category_changing_its_label():
    p = v3()
    p["objects"][1]["v2_category"] = "chair"  # a table must never become a v2 chair
    assert errors(V3_SCHEMA, p)
    with pytest.raises(ContractError, match=r"objects\[1\]\.v2_category"):
        check(p)
    p = v3()
    p["observations"][0]["v2_category"] = "bed"
    assert errors(V3_SCHEMA, p)
    with pytest.raises(ContractError, match=r"observations\[0\]\.v2_category"):
        check(p)


def test_v3_fields_are_required_or_checked():
    p = v3()
    del p["objects"][0]["v2_category"]
    assert errors(V3_SCHEMA, p)
    with pytest.raises(ContractError, match="missing"):
        check(p)
    p = v3()
    p["objects"][0]["subtype"] = "Big Sofa"
    assert errors(V3_SCHEMA, p)
    with pytest.raises(ContractError, match="subtype"):
        check(p)
    p = v3()
    p["observations"][0]["visual_model"] = "sofa_3"
    assert errors(V3_SCHEMA, p)
    with pytest.raises(ContractError, match="only objects"):
        check(p)
    p = v3()
    p["objects"][0]["category"] = "television"
    assert errors(V3_SCHEMA, p)
    with pytest.raises(ContractError, match="not a SceneDocument category"):
        check(p)


def test_v2_rejects_v3_fields_and_categories():
    p = copy.deepcopy(V2)
    p["objects"][0]["subtype"] = "corner"
    with pytest.raises(ContractError, match="schema_version 3"):
        check(p)
    p = copy.deepcopy(V2)
    p["objects"][0]["category"] = "wardrobe"
    with pytest.raises(ContractError, match="not a v2 category"):
        check(p)


def test_references_are_checked():
    p = v3()
    p["observations"][3]["object_id"] = "o9"
    with pytest.raises(ContractError, match="does not list"):
        check(p)
    p = v3()
    p["warnings"][-1]["object_id"] = "o9"
    with pytest.raises(ContractError, match="not an object"):
        check(p)
    p = v3()
    p["objects"][4]["observation_ids"] = ["f0-o3"]  # the television observation belongs to no object
    with pytest.raises(ContractError, match="not an observation of this object"):
        check(p)


def test_dropping_keeps_references_consistent():
    p = to_v2(v3())
    ids = {o["observation_id"] for o in p["observations"]}
    objects = {o["object_id"] for o in p["objects"]}
    assert objects == {"o0", "o1", "o2", "o3"}
    assert "f0-o3" not in ids and "f0-o4" not in ids and "f1-o3" not in ids and "f1-o4" not in ids
    assert all(w.get("object_id") in objects for w in p["warnings"] if "object_id" in w)
    assert next(o for o in p["objects"] if o["object_id"] == "o1")["frames_seen"] == 1


def test_an_unknown_item_with_a_v2_label_stays_with_that_label():
    """A stool the v2 detector called a chair is still that chair in v2, never dropped or renamed."""
    p = v3()
    p["objects"][3].update(category="unknown", subtype="stool")
    p["observations"][7].update(category="unknown", subtype="stool")
    V3_SCHEMA.validate(p)
    check(p)
    out = to_v2(p)
    valid_v2(out)
    assert out == V2


def test_an_object_left_without_observations_is_dropped_with_its_warnings():
    p = v3()
    p["observations"][7]["v2_category"] = None  # f1-o2, the only observation of chair o3
    check(p)
    out = to_v2(p)
    valid_v2(out)
    assert "o3" not in {o["object_id"] for o in out["objects"]}
    assert all(w.get("object_id") != "o3" for w in out["warnings"])
    assert "f1-o2" not in {o["observation_id"] for o in out["observations"]}


def test_only_extended_objects_become_no_objects():
    p = v3()
    for item in p["observations"] + p["objects"]:
        item["v2_category"] = None
        if item["category"] in contract.V2_CATEGORIES:
            item["category"] = "unknown"
    check(p)
    out = to_v2(p)
    valid_v2(out)
    assert out["objects"] == [] and out["observations"] == []
    assert [w["code"] for w in out["warnings"]] == ["scale_unverified", "intrinsics_assumed", "room_partial", "no_objects"]


def test_negotiation():
    assert requested_version(None) == 2
    assert requested_version("2") == 2 and requested_version(" 3 ") == 3 and requested_version("7") == 3
    for bad in ("", "1", "0", "-3", "3.0", "v3", "٣", "99999"):
        with pytest.raises(ContractError):
            requested_version(bad)
    assert for_version(v3(), 3) == V3
    assert for_version(v3(), 2) == V2
    assert for_version(copy.deepcopy(V2), 3) == V2
    with pytest.raises(ContractError):
        for_version(v3(), 4)


CASES = json.loads((CONTRACTS / "fixtures" / "scene-proposal-v3.downgrade-cases.json").read_text())


def _apply(document, pointer, value):
    *parents, last = pointer.lstrip("/").split("/")
    node = document
    for key in parents:
        node = node[int(key)] if isinstance(node, list) else node[key]
    if isinstance(node, list):
        node[int(last)] = value
    else:
        node[last] = value


def _summary(p):
    return {
        "quality": p["quality"],
        "objects": [[o["object_id"], o["category"], o["observation_ids"], o["frames_seen"]] for o in p["objects"]],
        "observations": [[o["observation_id"], o["category"], o["object_id"]] for o in p["observations"]],
        "warnings": [[w["code"], w.get("object_id")] for w in p["warnings"]],
    }


@pytest.mark.parametrize("case", CASES["cases"], ids=[c["name"] for c in CASES["cases"]])
def test_shared_down_conversion_cases(case):
    """The same cases and expected results as backend/src/schema/proposal.rs."""
    p = copy.deepcopy(json.loads((CONTRACTS / "fixtures" / CASES["base"]).read_text()))
    for pointer, value in case["set"]:
        _apply(p, pointer, value)
    V3_SCHEMA.validate(p)
    check(p)
    out = to_v2(p)
    valid_v2(out)
    assert _summary(out) == {key: case[key] for key in ("quality", "objects", "observations", "warnings")}


def _random_variant(rng):
    """A valid v3 document: random labels dropped, random refinements of labelled items."""
    p = v3()
    refinements = ("armchair", "desk", "wardrobe", "dresser", "nightstand", "shelf", "unknown")
    for item in p["observations"] + p["objects"]:
        if rng.random() < 0.3:
            item["v2_category"] = None
        elif item["v2_category"] is None and rng.random() < 0.3:
            item["v2_category"] = rng.choice(contract.V2_CATEGORIES)
            if item["category"] in contract.V2_CATEGORIES:
                item["category"] = item["v2_category"]
        if rng.random() < 0.3:
            item["category"] = rng.choice(refinements)
    return p


def test_down_conversion_invariants_on_random_variants():
    import random

    rng = random.Random(20261128)
    for _ in range(400):
        p = _random_variant(rng)
        V3_SCHEMA.validate(p)
        check(p)
        out = to_v2(p)
        valid_v2(out)
        source_obs = {o["observation_id"]: o for o in p["observations"]}
        source_objects = {o["object_id"]: o for o in p["objects"]}
        kept_objects = {o["object_id"] for o in out["objects"]}
        # Every kept item has exactly the v2 label it carried; nothing is relabelled.
        for o in out["observations"]:
            assert o["category"] == source_obs[o["observation_id"]]["v2_category"]
        for o in out["objects"]:
            assert o["category"] == source_objects[o["object_id"]]["v2_category"]
        # An observation is kept iff it has a label and its object (if any) is kept.
        expected = [oid for oid, o in source_obs.items()
                    if o["v2_category"] is not None and (o["object_id"] is None or o["object_id"] in kept_objects)]
        assert [o["observation_id"] for o in out["observations"]] == expected
        # An object is kept iff it has a label and at least one kept observation.
        kept_ids = set(expected)
        assert sorted(kept_objects) == sorted(
            oid for oid, o in source_objects.items()
            if o["v2_category"] is not None and any(i in kept_ids for i in o["observation_ids"]))
        for o in out["objects"]:
            frames = {source_obs[i]["frame_id"] for i in o["observation_ids"]}
            assert o["frames_seen"] == (source_objects[o["object_id"]]["frames_seen"]
                                        if o["observation_ids"] == source_objects[o["object_id"]]["observation_ids"]
                                        else len(frames))
        assert ("no_objects" in [w["code"] for w in out["warnings"]]) == (not out["objects"])
