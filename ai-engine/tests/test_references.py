import copy
import json
from pathlib import Path

import jsonschema

from movelogic_cv.pipeline import enforce_references

ROOT = Path(__file__).resolve().parents[2]
GOLDEN = json.loads((ROOT / "contracts" / "fixtures" / "scene-proposal.valid.json").read_text())
SCHEMA = json.loads((ROOT / "contracts" / "scene-proposal.schema.json").read_text())


def _consistent(p):
    obs = {o["observation_id"]: o for o in p["observations"]}
    objects = {o["object_id"]: o for o in p["objects"]}
    for o in p["objects"]:
        assert o["observation_ids"] and all(obs[i]["object_id"] == o["object_id"] for i in o["observation_ids"])
    for ob in p["observations"]:
        assert ob["object_id"] is None or ob["observation_id"] in objects[ob["object_id"]]["observation_ids"]
    assert all(w.get("object_id", next(iter(objects), None)) in objects or "object_id" not in w for w in p["warnings"])


def test_golden_is_unchanged():
    p = enforce_references(copy.deepcopy(GOLDEN))
    assert p == GOLDEN


def test_dropped_observation_and_truncated_objects_leave_no_dangling_ids():
    p = copy.deepcopy(GOLDEN)
    p["observations"] = [o for o in p["observations"] if o["observation_id"] != "f1-o2"]  # o3's only observation
    p = enforce_references(p, max_objects=2)  # keeps o0, o1; o2 and o3 go
    _consistent(p)
    assert [o["object_id"] for o in p["objects"]] == ["o0", "o1"]
    assert all(w.get("object_id") in (None, "o0", "o1") for w in p["warnings"])
    assert any("unplaced" in o["flags"] for o in p["observations"] if o["observation_id"] == "f0-o2")
    jsonschema.Draft202012Validator(SCHEMA).validate(p)


def test_observation_limit_keeps_referenced_ones_first():
    p = enforce_references(copy.deepcopy(GOLDEN), max_observations=3)
    _consistent(p)
    assert all(o["object_id"] is not None for o in p["observations"])
    jsonschema.Draft202012Validator(SCHEMA).validate(p)
