"""The v3 superset from the pipeline (MOVELOGIC_EXTENDED_CATEGORIES=1 and a v3 request), on synthetic photos with
exact ground truth: fake models, real geometry, fusion and contract checks.

The room holds the three v2 objects of test_pipeline plus an ottoman that only the extended pass sees, and the extended
pass refines the chair into an armchair. The v2 part of the superset must be exactly the v2 answer for the same photos.
"""

import hashlib
import io
import json
import math
from pathlib import Path

import jsonschema
import numpy as np
import pytest
from PIL import Image

from movelogic_cv import contract
from movelogic_cv.categories import rule_for
from movelogic_cv.geometry import Intrinsics
from movelogic_cv.imageio import ASSUMED_FOCAL_35MM, FULL_FRAME_DIAGONAL_MM
from movelogic_cv.models import Instance
from movelogic_cv.pipeline import Reconstructor
from tests.synthetic import Box, Room, look_at, render, render_image

ROOT = Path(__file__).resolve().parents[2]
SIZE = (640, 480)
F = ASSUMED_FOCAL_35MM * math.hypot(*SIZE) / FULL_FRAME_DIAGONAL_MM
K = Intrinsics(F, F, (SIZE[0] - 1) / 2, (SIZE[1] - 1) / 2, "assumed")
OTTOMAN = Box("ottoman", (1.0, 2.2), (0.5, 0.42, 0.5), 0.0)
ROOM = Room(width=5.0, depth=4.0, height=2.7, boxes=[
    Box("sofa", (2.5, 0.6), (2.0, 0.85, 0.9), 0.0),
    Box("table", (2.5, 2.0), (1.0, 0.45, 0.6), 0.0),
    Box("chair", (4.2, 1.6), (0.55, 0.9, 0.55), 270.0),
    OTTOMAN,
])
CAMERAS = [look_at((4.4, 1.45, 3.6), (1.6, 0.4, 0.8)), look_at((2.5, 1.4, 3.8), (2.4, 0.4, 0.6)),
           look_at((0.6, 1.35, 3.6), (3.4, 0.4, 0.8))]
V2 = {"sofa", "table", "chair"}
SCHEMA_V2 = json.loads((ROOT / "contracts" / "scene-proposal.schema.json").read_text())
SCHEMA_V3 = json.loads((ROOT / "contracts" / "scene-proposal-v3.schema.json").read_text())


def _key(image: Image.Image) -> str:
    return hashlib.sha256(np.asarray(image).tobytes()).hexdigest()


def _instance(box: Box, mask: np.ndarray, category: str, score: float, **extra) -> Instance:
    ys, xs = np.nonzero(mask)
    return Instance(category, score, (float(xs.min()), float(ys.min()), float(xs.max()), float(ys.max())), mask, **extra)


class World:
    def __init__(self):
        self.scenes, self.frames = {}, []
        for camera in CAMERAS:
            rgb, _, masks = render_image(ROOM, camera, K, SIZE)
            buffer = io.BytesIO()
            Image.fromarray(rgb).save(buffer, format="PNG")
            self.frames.append(buffer.getvalue())
            self.scenes[_key(Image.fromarray(rgb))] = (camera, masks)
        self.calls = {"seg": 0, "detect": 0, "extended": 0}

    def visible(self, image):
        camera, masks = self.scenes[_key(image)]
        return [(box, m) for box, m in zip(ROOM.boxes, masks) if m.sum() >= 64]


class Seg:
    name, version = "fake-seg", "fake"

    def __init__(self, world: World):
        self.world = world

    def __call__(self, image):
        self.world.calls["seg"] += 1
        return [_instance(b, m, b.category, 0.9) for b, m in self.world.visible(image) if b.category in V2]

    def detect(self, image, extra_map):
        self.world.calls["detect"] += 1
        assert extra_map == {"tv": "television", "refrigerator": "refrigerator"}
        return [_instance(b, m, b.category, 0.9) for b, m in self.world.visible(image) if b.category in V2], []


class Depth:
    name, revision, max_depth = "fake-depth", "fake", 20.0

    def __init__(self, world: World):
        self.world = world

    def __call__(self, image, size):
        camera, _ = self.world.scenes[_key(image)]
        return render(ROOM, camera, K.resized(SIZE, size), size)[0]


class Extended:
    """Ground-truth extended pass: the ottoman as a new item and the chair refined to an armchair."""

    def __init__(self, world: World, refine_chair: bool = True, table_twice: bool = False):
        self.world, self.refine_chair, self.table_twice = world, refine_chair, table_twice

    def __call__(self, image, legacy, extra):
        self.world.calls["extended"] += 1
        new, refined = [], []
        for b, m in self.world.visible(image):
            if b.category == "ottoman":
                new.append(_instance(b, m, "unknown", 0.8, subtype="ottoman", label="ottoman", detector="owl"))
            if b.category == "table" and self.table_twice:  # the v2 table again, as if the masks had not overlapped
                new.append(_instance(b, m, "table", 0.6, subtype="dining_table", label="dining_table", detector="owl"))
        for k, inst in enumerate(legacy):
            if inst.category == "chair" and self.refine_chair:
                refined.append((k, Instance("armchair", 0.7, inst.box, inst.mask, label="armchair", detector="owl")))
        return new, refined


def _capture(frames):
    return {"schema_version": 2, "request_id": "3f2b8c1e-5d4a-4c7b-9e21-0a6f4d2c8b17",
            "frames": [{"frame_id": fid, "order": i, "source": "camera", "byte_size": len(d)}
                       for i, (fid, d) in enumerate(frames)]}


def _run(version: int, *, repeat: bool = False, extended: bool = True, refine_chair: bool = True, frames_used=None,
         table_twice: bool = False):
    world = World()
    frames = [(f"f{i}", data) for i, data in enumerate(world.frames)]
    if frames_used is not None:
        frames = [(f"f{i}", world.frames[j]) for i, j in enumerate(frames_used)]
    if repeat:
        frames.append((f"f{len(frames)}", frames[0][1]))
    reconstructor = Reconstructor(Seg(world), Depth(world), extended=Extended(world, refine_chair, table_twice) if extended else None)
    return reconstructor.run(_capture(frames), frames, version=version), world.calls


def _without_timings(proposal):
    out = json.loads(json.dumps(proposal))
    out["pipeline"]["timings_ms"] = {}
    return out


@pytest.fixture(scope="module")
def runs():
    v2, v2_calls = _run(2)
    v3, v3_calls = _run(3)
    return v2, v2_calls, v3, v3_calls


def test_a_v2_request_never_runs_the_extended_pass(runs):
    v2, calls, _, _ = runs
    assert calls == {"seg": 3, "detect": 0, "extended": 0}
    assert v2["schema_version"] == 2
    jsonschema.Draft202012Validator(SCHEMA_V2).validate(v2)


def test_superset_is_valid_v3_and_down_converts_to_exactly_the_v2_answer(runs):
    v2, _, v3, calls = runs
    assert calls == {"seg": 0, "detect": 3, "extended": 3}
    jsonschema.Draft202012Validator(SCHEMA_V3).validate(v3)
    contract.check(v3)
    down = contract.to_v2(v3)
    jsonschema.Draft202012Validator(SCHEMA_V2).validate(down)
    contract.check(down)
    # Same document, same key order (byte for byte apart from the measured timings).
    assert json.dumps(_without_timings(down)) == json.dumps(_without_timings(v2))
    assert json.dumps(_without_timings(contract.for_version(v3, 2))) == json.dumps(_without_timings(v2))


def test_extended_item_is_placed_where_it_stands_and_never_merges_into_v2(runs):
    v2, _, v3, _ = runs
    extended = [o for o in v3["objects"] if o["v2_category"] is None]
    assert len(extended) == 1, [o["category"] for o in v3["objects"]]
    ottoman = extended[0]
    assert (ottoman["category"], ottoman["subtype"]) == ("unknown", "ottoman")
    assert "visual_model" not in ottoman  # rule_for("ottoman").visual_model is None: generic obstacle box
    assert ottoman["object_id"] not in {o["object_id"] for o in v2["objects"]}
    assert ottoman["geometry_status"] in ("partial", "prior")  # never "estimated", never measured
    for oid in ottoman["observation_ids"]:
        ob = next(o for o in v3["observations"] if o["observation_id"] == oid)
        assert ob["v2_category"] is None and ob["category"] == "unknown" and ob["subtype"] == "ottoman"
    # Same frame as the v2 objects: compare with the ground truth through the best quarter-turn of the room.
    corner = v3["room"]["floor_polygon_xz"][2]
    w, d = corner["x"], corner["z"]
    maps = [lambda x, z: (x, z), lambda x, z: (w - x, d - z), lambda x, z: (z, w - x), lambda x, z: (d - z, x)]
    v2_by_cat = {o["category"]: o for o in v2["objects"]}
    truth = {b.category: b.centre for b in ROOM.boxes}

    def error(fn, cats):
        return max(math.hypot(*(np.subtract(fn(o["position"]["x"], o["position"]["z"]), truth[c])))
                   for c, o in cats)

    fn = min(maps, key=lambda f: error(f, v2_by_cat.items()))
    assert error(fn, v2_by_cat.items()) < 0.2
    assert error(fn, [("ottoman", ottoman)]) < 0.25
    assert 0.3 < ottoman["dimensions"]["width_m"] < 0.75 and 0.3 < ottoman["dimensions"]["height_m"] < 0.6


def test_refined_v2_object_keeps_its_v2_label_and_geometry(runs):
    v2, _, v3, _ = runs
    chair_v2 = next(o for o in v2["objects"] if o["category"] == "chair")
    chair_v3 = next(o for o in v3["objects"] if o["object_id"] == chair_v2["object_id"])
    assert (chair_v3["category"], chair_v3["v2_category"]) == ("armchair", "chair")
    assert chair_v3["visual_model"] == rule_for("armchair").visual_model == "armchair"
    for key in ("position", "dimensions", "yaw_deg", "uncertainty", "observation_ids", "geometry_status"):
        assert chair_v3[key] == chair_v2[key]
    for oid in chair_v3["observation_ids"]:
        ob = next(o for o in v3["observations"] if o["observation_id"] == oid)
        assert (ob["category"], ob["v2_category"]) == ("armchair", "chair")
    others = [o for o in v3["objects"] if o["v2_category"] in ("sofa", "table")]
    assert all(o["category"] == o["v2_category"] and "subtype" not in o for o in others)


def test_extension_off_or_v2_request_is_the_plain_v2_pipeline():
    plain, _ = _run(3, extended=False)  # a v3 request to a worker without the extended pass: v2 as before
    asked_v2, _ = _run(2)
    assert plain["schema_version"] == 2
    assert json.dumps(_without_timings(plain)) == json.dumps(_without_timings(asked_v2))


def test_duplicate_upload_reuses_the_extended_pass_and_stays_consistent():
    v3, calls = _run(3, repeat=True)
    assert calls["detect"] == calls["extended"] == 3  # the fourth (identical) photo reuses the first one's results
    jsonschema.Draft202012Validator(SCHEMA_V3).validate(v3)
    contract.check(v3)
    repeat = v3["frames"][-1]["frame_id"]
    assert "duplicate" in v3["frames"][-1]["quality"]["flags"]
    assert any(o["frame_id"] == repeat and o["v2_category"] is None for o in v3["observations"])
    v2, _ = _run(2, repeat=True)
    assert json.dumps(_without_timings(contract.to_v2(v3))) == json.dumps(_without_timings(v2))


def test_single_photo_superset_is_consistent():
    for used in ([0], [1], [2]):
        v3, _ = _run(3, frames_used=used)
        v2, _ = _run(2, frames_used=used)
        jsonschema.Draft202012Validator(SCHEMA_V3).validate(v3)
        contract.check(v3)
        assert json.dumps(_without_timings(contract.to_v2(v3))) == json.dumps(_without_timings(v2))


def test_object_refinement_needs_half_of_the_observations():
    from movelogic_cv.pipeline import _object_refinement

    mask = np.zeros((4, 4), bool)
    arm = Instance("armchair", 0.6, (0, 0, 1, 1), mask, label="armchair")
    stool = Instance("unknown", 0.9, (0, 0, 1, 1), mask, subtype="stool", label="stool")
    assert _object_refinement(["a", "b", "c"], {"a": arm}) is None
    assert _object_refinement(["a", "b"], {"a": arm}) is arm
    assert _object_refinement(["a", "b", "c"], {"a": arm, "b": arm, "c": stool}) is arm
    assert _object_refinement(["a", "b"], {"a": arm, "b": stool}) is stool  # tie on count: higher summed score
    assert _object_refinement(["a"], {}) is None


def test_extended_object_on_top_of_a_v2_object_it_refines_is_dropped():
    v3, _ = _run(3, table_twice=True)
    jsonschema.Draft202012Validator(SCHEMA_V3).validate(v3)
    contract.check(v3)
    assert [o.get("subtype") for o in v3["objects"] if o["v2_category"] is None] == ["ottoman"]
    dropped = [o for o in v3["observations"] if o.get("subtype") == "dining_table"]
    assert dropped and all(o["object_id"] is None and "unplaced" in o["flags"] for o in dropped)
    v2, _ = _run(2)
    assert json.dumps(_without_timings(contract.to_v2(v3))) == json.dumps(_without_timings(v2))


def test_duplicates_v2_rule():
    from movelogic_cv.pipeline import _duplicates_v2

    def obj(category, x, width):
        return {"category": category, "position": {"x": x, "y": 0.0, "z": 1.0}, "dimensions": {"width_m": width}}

    tables = [obj("table", 1.0, 1.2)]
    assert _duplicates_v2(obj("table", 1.3, 1.0), ("table",), tables)  # 0.3 < 0.35 x 1.2
    assert not _duplicates_v2(obj("table", 1.5, 1.0), ("table",), tables)
    assert not _duplicates_v2(obj("unknown", 1.0, 1.0), (), tables)  # a television never stands in for a table
    assert not _duplicates_v2(obj("desk", 1.0, 1.0), ("table",), [obj("chair", 1.0, 0.5)])
