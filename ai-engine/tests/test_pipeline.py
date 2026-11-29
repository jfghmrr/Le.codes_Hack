"""End-to-end reconstruction on synthetic photos with exact ground truth (fake models, real geometry)."""

import hashlib
import io
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image

from movelogic_cv.geometry import Intrinsics
from movelogic_cv.imageio import ASSUMED_FOCAL_35MM, FULL_FRAME_DIAGONAL_MM
from movelogic_cv.models import Instance
from movelogic_cv.pipeline import Reconstructor
from tests.synthetic import Box, Room, look_at, render, render_image

ROOT = Path(__file__).resolve().parents[2]
SIZE = (640, 480)
F = ASSUMED_FOCAL_35MM * math.hypot(*SIZE) / FULL_FRAME_DIAGONAL_MM  # what the pipeline assumes without EXIF
K = Intrinsics(F, F, (SIZE[0] - 1) / 2, (SIZE[1] - 1) / 2, "assumed")
ROOM = Room(width=5.0, depth=4.0, height=2.7, boxes=[
    Box("sofa", (2.5, 0.6), (2.0, 0.85, 0.9), 0.0),
    Box("table", (2.5, 2.0), (1.0, 0.45, 0.6), 0.0),
    Box("chair", (4.2, 1.6), (0.55, 0.9, 0.55), 270.0),
])
# A person walking along one side of the room with overlapping views, as the capture screen asks.
CAMERAS = [look_at((4.4, 1.45, 3.6), (1.6, 0.4, 0.8)), look_at((2.5, 1.4, 3.8), (2.4, 0.4, 0.6)),
           look_at((0.6, 1.35, 3.6), (3.4, 0.4, 0.8))]


def _key(image: Image.Image) -> str:
    return hashlib.sha256(np.asarray(image).tobytes()).hexdigest()


class FakeModels:
    """Return ground truth for the synthetic photos the pipeline decodes."""

    name, version, revision, max_depth = "fake", "fake", "fake", 20.0

    def __init__(self):
        self.scenes = {}
        self.frames = []
        for camera in CAMERAS:
            rgb, depth, masks = render_image(ROOM, camera, K, SIZE)
            buffer = io.BytesIO()
            Image.fromarray(rgb).save(buffer, format="PNG")
            self.frames.append(buffer.getvalue())
            self.scenes[_key(Image.fromarray(rgb))] = (camera, masks)

    def segment(self, image):
        camera, masks = self.scenes[_key(image)]
        found = []
        for box, mask in zip(ROOM.boxes, masks):
            if mask.sum() < 64:
                continue
            ys, xs = np.nonzero(mask)
            found.append(Instance(box.category, 0.9, (float(xs.min()), float(ys.min()), float(xs.max()), float(ys.max())), mask))
        return found

    def depth(self, image, size):
        camera, _ = self.scenes[_key(image)]
        k = K.resized(SIZE, size)
        depth, _ = render(ROOM, camera, k, size)
        return depth


def _run(capture=None, *, repeat=False, on_inference=lambda stage: None):
    models = FakeModels()

    class Seg:
        name, version = "fake-seg", "fake"

        def __call__(self, image):
            on_inference("segmentation")
            return models.segment(image)

    class Depth:
        name, revision, max_depth = "fake-depth", "fake", 20.0

        def __call__(self, image, size):
            on_inference("depth")
            return models.depth(image, size)

    frames = [(f"f{i}", data) for i, data in enumerate(models.frames)]
    if repeat:
        frames.append((f"f{len(frames)}", frames[0][1]))
    stages = []
    capture = capture or {"schema_version": 2, "request_id": "3f2b8c1e-5d4a-4c7b-9e21-0a6f4d2c8b17",
                          "frames": [{"frame_id": fid, "order": i, "source": "camera", "byte_size": len(d)}
                                     for i, (fid, d) in enumerate(frames)]}
    return Reconstructor(Seg(), Depth()).run(capture, frames, stages.append), stages


def test_identical_upload_reuses_inference_and_keeps_frame_overlays():
    calls = []
    proposal, _ = _run(repeat=True, on_inference=calls.append)
    assert calls.count("segmentation") == calls.count("depth") == len(CAMERAS)
    original, repeat = proposal["frames"][0], proposal["frames"][-1]
    assert "duplicate" in repeat["quality"]["flags"]
    assert repeat["pose"]["status"] == "unregistered"
    observations = proposal["observations"]
    assert [o["bbox"] for o in observations if o["frame_id"] == repeat["frame_id"]] == [
        o["bbox"] for o in observations if o["frame_id"] == original["frame_id"]
    ]


def _best_rotation(proposal):
    """The world frame may differ from the ground-truth frame by a quarter or half turn; pick the best fit."""
    corner = proposal["room"]["floor_polygon_xz"][2]
    w, d = corner["x"], corner["z"]
    maps = [lambda x, z: (x, z), lambda x, z: (w - x, d - z), lambda x, z: (z, w - x), lambda x, z: (d - z, x)]
    best = None
    for k, fn in enumerate(maps):
        error = 0.0
        for obj, truth in zip(sorted(proposal["objects"], key=lambda o: o["category"]), sorted(ROOM.boxes, key=lambda b: b.category)):
            x, z = fn(obj["position"]["x"], obj["position"]["z"])
            error = max(error, math.hypot(x - truth.centre[0], z - truth.centre[1]))
        if best is None or error < best[0]:
            best = (error, k)
    return best


def test_two_photos_register_and_fuse():
    proposal, stages = _run()
    assert stages == ["decode", "segmentation", "depth", "geometry", "registration", "fusion"]
    assert proposal["level"] == "L2", proposal["warnings"]
    poses = [f["pose"]["status"] for f in proposal["frames"]]
    assert sorted(poses) == ["reference", "registered", "registered"], proposal["warnings"]
    assert sorted(o["category"] for o in proposal["objects"]) == ["chair", "sofa", "table"]
    polygon = proposal["room"]["floor_polygon_xz"]
    sides = [s["status"] for s in proposal["room"]["sides"]]
    # Three walls are seen; the one behind the person is only bounded by where the cameras stood.
    assert sorted(sides) == ["bounded", "observed", "observed", "observed"], sides
    observed_axis = polygon[2]["x"] if sides[1] == sides[3] == "observed" else polygon[2]["z"]
    assert abs(observed_axis - 5.0) < 0.1, polygon
    error, _ = _best_rotation(proposal)
    assert error < 0.2, error
    for obj in proposal["objects"]:
        assert obj["frames_seen"] >= 2 and obj["geometry_source"] == "multi_view"
        assert obj["yaw_deg"] % 90 < 1 or obj["yaw_deg"] % 90 > 89  # snapped to the walls


def test_poses_are_rigid_and_consistent():
    proposal, _ = _run()
    for frame in proposal["frames"]:
        assert "world_from_camera" in frame["pose"], frame["frame_id"]
        m = np.array(frame["pose"]["world_from_camera"]).reshape(4, 4)
        r = m[:3, :3]
        assert np.abs(r.T @ r - np.eye(3)).max() < 1e-4 and abs(np.linalg.det(r) - 1) < 1e-4
        assert np.allclose(m[3], [0, 0, 0, 1])
        assert abs(m[1, 3] - frame["floor"]["camera_height_m"]) < 1e-3


def test_proposal_matches_contract_schema():
    import jsonschema

    proposal, _ = _run()
    schema = json.loads((ROOT / "contracts" / "scene-proposal.schema.json").read_text())
    jsonschema.Draft202012Validator(schema).validate(proposal)


def test_room_hint_rescales():
    proposal, _ = _run()
    polygon = proposal["room"]["floor_polygon_xz"]
    sides = [s["status"] for s in proposal["room"]["sides"]]
    longest = polygon[2]["x"] if sides[1] == sides[3] == "observed" else polygon[2]["z"]
    # Both lengths typed: one observed axis takes the one that fits it, the other is the unobserved side.
    capture = {"schema_version": 2, "request_id": "3f2b8c1e-5d4a-4c7b-9e21-0a6f4d2c8b17",
               "frames": [{"frame_id": f"f{i}", "order": i, "source": "camera", "byte_size": 1} for i in range(len(CAMERAS))],
               "room_hint": {"width_m": round(longest * 1.1, 3), "depth_m": round(longest * 0.75, 3)}}
    scaled, _ = _run(capture)
    assert scaled["calibration"]["scale_method"] == "user_reference"
    assert abs(scaled["calibration"]["scale_factor"] - 1.1) < 0.02
    assert not any(w["code"] == "scale_unverified" for w in scaled["warnings"])


def test_one_typed_length_with_one_observed_axis_keeps_the_monocular_scale():
    # Only one pair of walls is observed, and the single typed length may be the other side of the room: using it
    # would be a guess, so the scale stays monocular and unverified.
    proposal, _ = _run()
    capture = {"schema_version": 2, "request_id": "3f2b8c1e-5d4a-4c7b-9e21-0a6f4d2c8b17",
               "frames": [{"frame_id": f"f{i}", "order": i, "source": "camera", "byte_size": 1} for i in range(len(CAMERAS))],
               "room_hint": {"width_m": round(_observed_long_axis(proposal) * 1.1, 3)}}
    kept, _ = _run(capture)
    assert kept["calibration"]["scale_method"] == "monocular_metric_prior"
    assert kept["calibration"]["scale_factor"] == 1.0
    assert any(w["code"] == "scale_unverified" for w in kept["warnings"])
    assert kept["objects"] == proposal["objects"]


def _observed_long_axis(proposal):
    polygon = proposal["room"]["floor_polygon_xz"]
    sides = [s["status"] for s in proposal["room"]["sides"]]
    assert sides[1] == sides[3] == "observed" and "bounded" in (sides[0], sides[2])  # only the 5 m axis is seen
    return polygon[2]["x"]


def test_room_hint_uses_only_the_value_that_fits_an_observed_axis():
    # The person types both lengths without knowing which axis the reconstruction calls x. Only the 5 m walls
    # were observed; the 4 m value has no observed axis and must not pull the scale towards 4 / 5.
    base, _ = _run()
    observed = _observed_long_axis(base)
    capture = {"schema_version": 2, "request_id": "3f2b8c1e-5d4a-4c7b-9e21-0a6f4d2c8b17",
               "frames": [{"frame_id": f"f{i}", "order": i, "source": "camera", "byte_size": 1} for i in range(len(CAMERAS))],
               "room_hint": {"width_m": 4.0, "depth_m": 5.0}}
    scaled, _ = _run(capture)
    assert scaled["calibration"]["scale_method"] == "user_reference"
    assert abs(scaled["calibration"]["scale_factor"] - 5.0 / observed) < 0.005
    assert abs(_observed_long_axis(scaled) - 5.0) < 0.02


def test_room_hint_without_an_observed_axis_keeps_the_monocular_scale():
    capture = {"schema_version": 2, "request_id": "3f2b8c1e-5d4a-4c7b-9e21-0a6f4d2c8b17",
               "frames": [{"frame_id": f"f{i}", "order": i, "source": "camera", "byte_size": 1} for i in range(len(CAMERAS))],
               "room_hint": {"width_m": 9.0}}  # fits no observed axis within the plausible ratio range
    proposal, _ = _run(capture)
    assert proposal["calibration"]["scale_method"] == "monocular_metric_prior"
    assert proposal["calibration"]["scale_factor"] == 1.0
    assert any(w["code"] == "scale_unverified" for w in proposal["warnings"])


def test_world_from_camera_matches_the_true_camera_pose():
    proposal, _ = _run()
    error, rotation = _best_rotation(proposal)
    assert rotation == 0, "the synthetic room is reconstructed in its own frame"
    for frame, camera in zip(proposal["frames"], CAMERAS):
        m = np.array(frame["pose"]["world_from_camera"]).reshape(4, 4)
        assert np.linalg.norm(m[:3, 3] - camera[:3, 3]) < 0.05, frame["frame_id"]
        forward_error = math.degrees(math.acos(np.clip(m[:3, 2] @ camera[:3, 2], -1, 1)))
        down_error = math.degrees(math.acos(np.clip(m[:3, 1] @ camera[:3, 1], -1, 1)))
        assert forward_error < 1.0 and down_error < 1.0, frame["frame_id"]
        assert abs(frame["pose"]["scale_to_reference"] - 1.0) < 0.01  # exact depth: no scale between photos


def test_single_photo_is_l1_and_unplaced_photo_keeps_observations():
    models = FakeModels()

    class Seg:
        name, version = "fake-seg", "fake"

        def __call__(self, image):
            return models.segment(image)

    class Depth:
        name, revision, max_depth = "fake-depth", "fake", 20.0

        def __init__(self, broken=False):
            self.broken = broken

        def __call__(self, image, size):
            return np.full((size[1], size[0]), np.nan) if self.broken else models.depth(image, size)

    frames = [("f0", models.frames[1])]
    capture = {"schema_version": 2, "request_id": "3f2b8c1e-5d4a-4c7b-9e21-0a6f4d2c8b17",
               "frames": [{"frame_id": "f0", "order": 0, "source": "camera", "byte_size": 1}]}
    one = Reconstructor(Seg(), Depth()).run(capture, frames)
    assert one["level"] == "L1" and one["frames"][0]["pose"]["status"] == "reference" and one["objects"]
    assert one["calibration"]["scale_method"] == "monocular_metric_prior"
    assert all(o["geometry_status"] in ("estimated", "partial", "prior") for o in one["objects"])  # never "measured"
    none = Reconstructor(Seg(), Depth(broken=True)).run(capture, frames)
    assert none["level"] == "L0" and none["room"]["floor_polygon_xz"] is None and none["objects"] == []
    assert none["observations"] and all(o["object_id"] is None and "unplaced" in o["flags"] for o in none["observations"])
    assert none["calibration"]["scale_method"] == "none"


def test_hint_scale_assignment():
    from movelogic_cv.pipeline import hint_scale

    assert hint_scale([4.0, 5.0], [5.0]) == 1.0  # the 4 m value has no observed axis
    assert math.isclose(hint_scale([4.4, 3.3], [4.0, 3.0]), 1.1)  # both axes, consistent assignment
    assert math.isclose(hint_scale([3.3, 4.4], [4.0, 3.0]), 1.1)  # order of the typed values does not matter
    assert hint_scale([9.0], [4.0]) is None and hint_scale([4.0], []) is None and hint_scale([None, None], [4.0]) is None
    # One length, one observed axis: it may belong to the unobserved one, so it is not used.
    assert hint_scale([4.4], [4.0]) is None and hint_scale([4.4, None], [4.0]) is None
    # One length, both axes observed: it must be one of them (the closer ratio).
    assert math.isclose(hint_scale([4.4], [4.0, 3.0]), 1.1)


def test_position_uncertainty_includes_the_room_frame():
    # Positions are measured from the room's inner corner: an object cannot be more certain than the walls.
    proposal, _ = _run()
    corner = proposal["room"]["floor_polygon_xz"][2]
    frame = 0.1 + 0.08 * max(corner["x"], corner["z"])
    for obj in proposal["objects"]:
        assert obj["uncertainty"]["position_m"] >= frame - 1e-3, obj["object_id"]
        assert obj["uncertainty"]["width_m"] < frame  # sizes do not depend on where the corner is


def test_footprints_are_moved_out_of_observed_walls_only():
    from movelogic_cv.pipeline import inside_observed_walls

    observed = {0: "observed", 1: "observed", 2: "observed", 3: "bounded"}
    room = (5.0, 4.0)
    # A 2.0 x 0.9 sofa whose back crosses the wall z = 0 by 0.2 m moves 0.2 m into the room.
    assert np.allclose(inside_observed_walls(np.array([2.5, 0.25]), 0.0, 2.0, 0.9, room, observed), [2.5, 0.45])
    # Turned 90 degrees, the same sofa is 2.0 m along z: x = 4.8 crosses the wall x = 5 by 0.25 m.
    assert np.allclose(inside_observed_walls(np.array([4.8, 2.0]), 90.0, 2.0, 0.9, room, observed), [4.55, 2.0])
    # Larger crossings are not "fixed" (the object or the wall is wrong), and bounded sides are not walls.
    assert np.allclose(inside_observed_walls(np.array([2.5, -0.1]), 0.0, 2.0, 0.9, room, observed), [2.5, -0.1])
    assert np.allclose(inside_observed_walls(np.array([2.5, 3.8]), 0.0, 2.0, 0.9, room, observed), [2.5, 3.8])
    # Inside already: unchanged.
    assert np.allclose(inside_observed_walls(np.array([2.5, 2.0]), 30.0, 2.0, 0.9, room, observed), [2.5, 2.0])


def test_mean_wall_angle_wraps_at_quarter_turns():
    from movelogic_cv.pipeline import mean_wall_angle

    d = math.radians
    assert mean_wall_angle([]) is None
    assert math.isclose(mean_wall_angle([(d(10), 1.0), (d(20), 1.0)]), d(15), abs_tol=1e-9)
    # 89 and 1 degrees are 2 degrees apart on the 90-degree circle: the mean is 0, not 45.
    assert min(mean_wall_angle([(d(89), 1.0), (d(1), 1.0)]), d(90) - mean_wall_angle([(d(89), 1.0), (d(1), 1.0)])) < 1e-9
    assert math.isclose(mean_wall_angle([(d(100), 3.0), (d(4), 1.0)]), d(8.5), abs_tol=d(0.1))  # 100 == 10 (mod 90)


def test_outlier_position_keeps_mask_as_an_unplaced_observation(monkeypatch):
    from movelogic_cv import pipeline

    original = pipeline._object_json

    def outside(obj, oid, frame):
        item, warnings = original(obj, oid, frame)
        if obj.category == "chair":
            item["position"]["x"] = -1.0
        return item, warnings

    monkeypatch.setattr(pipeline, "_object_json", outside)
    models = FakeModels()

    class Seg:
        def __call__(self, image):
            return models.segment(image)

    class Depth:
        max_depth = 20.0

        def __call__(self, image, size):
            return models.depth(image, size)

    capture = {"schema_version": 2, "request_id": "3f2b8c1e-5d4a-4c7b-9e21-0a6f4d2c8b17",
               "frames": [{"frame_id": "f0", "order": 0, "source": "camera", "byte_size": 1}]}
    result = Reconstructor(Seg(), Depth()).run(capture, [("f0", models.frames[1])])
    chairs = [entry for entry in result["observations"] if entry["category"] == "chair"]
    assert chairs and all(entry["object_id"] is None and "unplaced" in entry["flags"] for entry in chairs)
    assert not any(obj["category"] == "chair" for obj in result["objects"])
    assert result["quality"] == "partial"
