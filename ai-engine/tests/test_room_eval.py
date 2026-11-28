"""Room-level evaluation arithmetic on hand-made proposals (no models, no images)."""

import copy
import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bench"))

import room_eval as re_  # noqa: E402


def truth_doc(objects):
    return {"room": {"polygon_xz": [{"x": 0, "z": 0}, {"x": 5, "z": 0}, {"x": 5, "z": 4}, {"x": 0, "z": 4}], "height_m": 2.7},
            "objects": objects}


def t_obj(oid, cat, x, z, w, d, yaw=0.0, h=0.8):
    return {"object_id": oid, "category": cat, "position": {"x": x, "z": z}, "yaw_deg": yaw, "width_m": w, "depth_m": d,
            "height_m": h, "status": {"dimensions": "measured", "position": "measured", "yaw": "measured"}}


def p_obj(oid, cat, x, z, w, d, yaw=0.0, h=0.8, unc=0.2, ambiguous=False):
    return {"object_id": oid, "category": cat, "position": {"x": x, "y": 0.0, "z": z}, "yaw_deg": yaw, "yaw_ambiguous": ambiguous,
            "dimensions": {"width_m": w, "depth_m": d, "height_m": h}, "geometry_status": "estimated", "frames_seen": 2,
            "uncertainty": {"position_m": unc, "width_m": 0.1, "depth_m": 0.1, "height_m": 0.1, "yaw_deg": 10.0}}


def proposal(objects, w=5.0, d=4.0, sides=("observed", "observed", "bounded", "observed")):  # edges z=0, x=W, z=D, x=0
    return {"room": {"floor_polygon_xz": [{"x": 0, "z": 0}, {"x": w, "z": 0}, {"x": w, "z": d}, {"x": 0, "z": d}],
                     "sides": [{"status": s} for s in sides]},
            "objects": objects, "frames": [{"pose": {"status": "reference"}}, {"pose": {"status": "unregistered"}}]}


def test_polygon_helpers():
    a = re_.footprint(0, 0, 0, 2, 1)
    assert math.isclose(abs(re_.area(a)), 2.0)
    b = re_.footprint(1, 0, 0, 2, 1)
    assert math.isclose(re_.convex_intersection(a, b), 1.0, rel_tol=1e-9)
    assert math.isclose(re_.convex_intersection(a, re_.footprint(0, 0, 90, 2, 1)), 1.0, rel_tol=1e-9)
    assert re_.convex_intersection(a, re_.footprint(5, 5, 0, 1, 1)) == 0.0
    square = np.array([[0, 0], [4, 0], [4, 4], [0, 4]], float)
    assert re_.outside_distance(np.array([2.0, 2.0]), square) == 0.0
    assert math.isclose(re_.outside_distance(np.array([5.0, 2.0]), square), 1.0)
    # Contract yaw: +90 degrees turns local +X to world -Z.
    corners = re_.footprint(0, 0, 90, 2, 0.0001)
    assert np.allclose(sorted(corners[:, 1]), [-1, -1, 1, 1], atol=1e-3)


def test_perfect_reconstruction_in_a_turned_frame():
    truth = truth_doc([t_obj("t0", "sofa", 2.5, 0.6, 2.0, 0.9), t_obj("t1", "chair", 4.2, 1.6, 0.5, 0.5, yaw=270)])
    # The same room reconstructed with the origin in the opposite corner: (x, z) -> (W - x, D - z), yaw + 180.
    pred = proposal([p_obj("o0", "sofa", 2.5, 3.4, 2.0, 0.9, yaw=180), p_obj("o1", "chair", 0.8, 2.4, 0.5, 0.5, yaw=90)])
    out = re_.evaluate_room(pred, truth)
    assert out["frame_rotation_deg"] == 180 and out["matched"] == 2 and out["recall"] == 1.0 and out["precision"] == 1.0
    for row in out["objects"]:
        assert row["centre_error_m"] < 1e-9 and abs(row["width_error_m"]) < 1e-9 and row["yaw_error_deg"] == 0.0
        assert row["footprint_iou"] > 0.999
    assert out["room"]["x"]["error_m"] == 0.0 and out["room"]["x"]["observed"] is True
    assert out["room"]["z"]["observed"] is False  # wall z = max was only bounded
    assert out["registered_fraction"] == 0.5
    assert out["planner"]["overlapping_pairs"] == [] and out["planner"]["outside_room"] == []


def test_duplicates_merges_misses_and_false_positives():
    truth = truth_doc([t_obj("a", "chair", 1.0, 1.0, 0.5, 0.5), t_obj("b", "chair", 1.6, 1.0, 0.5, 0.5),
                       t_obj("c", "bed", 3.5, 2.5, 1.6, 2.0), t_obj("w", "wardrobe", 4.5, 0.4, 1.0, 0.6)])
    pred = proposal([
        p_obj("o0", "chair", 1.3, 1.0, 1.2, 0.5),  # one wide box over both chairs: matches one, the other is merged
        p_obj("o1", "bed", 3.5, 2.5, 1.6, 2.0),
        p_obj("o2", "bed", 3.6, 2.9, 1.6, 2.0),  # the same bed twice
        p_obj("o3", "table", 0.5, 3.5, 1.0, 0.6),  # nothing there
        p_obj("o4", "table", 4.5, 0.4, 1.0, 0.6),  # sits on furniture the v2 contract cannot name
    ])
    out = re_.evaluate_room(pred, truth)
    assert out["truth_objects"] == 3 and out["truth_objects_out_of_contract"] == 1
    assert out["matched"] == 2 and out["merged"] == ["b"] and out["missed"] == []
    assert out["duplicates"] == ["o2"] and out["split_truth"] == 1
    assert out["false_positives"] == ["o3"] and out["detections_on_other_furniture"] == 1
    assert out["precision"] == round(2 / 4, 3)
    assert out["planner"]["overlapping_pairs"]  # the duplicated bed overlaps itself


def test_yaw_symmetry_turned_axes_and_coverage():
    truth = truth_doc([t_obj("s", "sofa", 2.0, 1.0, 2.0, 0.9, yaw=0), t_obj("t", "table", 3.5, 3.0, 1.2, 0.8, yaw=0)])
    pred = proposal([
        # sofa facing backwards, front claimed known: a 180-degree error; dimensions swapped labels but turned 90?
        p_obj("o0", "sofa", 2.1, 1.0, 2.1, 0.9, yaw=180, unc=0.05),
        # table rotated 90 degrees with width and depth swapped: the same footprint, no error
        p_obj("o1", "table", 3.5, 3.0, 0.8, 1.2, yaw=90, unc=0.2),
    ])
    rows = {r["truth_id"]: r for r in re_.evaluate_room(pred, truth)["objects"]}
    assert rows["s"]["yaw_error_deg"] == 180.0 and rows["s"]["axis_error_deg"] == 0.0
    assert math.isclose(rows["s"]["width_error_m"], 0.1, abs_tol=1e-9)
    assert rows["t"]["axis_error_deg"] == 90.0 and abs(rows["t"]["width_error_m"]) < 1e-9
    assert rows["t"]["footprint_iou"] > 0.999
    ambiguous = copy.deepcopy(pred)
    ambiguous["objects"][0]["yaw_ambiguous"] = True
    out = re_.evaluate_room(ambiguous, truth)
    assert {r["truth_id"]: r for r in out["objects"]}["s"]["yaw_error_deg"] == 0.0
    # Sofa centre error 0.1 > declared 0.05: not covered; table 0 <= 0.2: covered.
    assert out["coverage_counts"]["position_m"] == [1, 2]


def test_reference_length_rescales_and_unknown_fields_are_skipped():
    truth = truth_doc([t_obj("s", "sofa", 2.0, 1.0, 2.0, 0.9)])
    truth["objects"][0]["status"]["yaw"] = "unknown"
    pred = proposal([p_obj("o0", "sofa", 1.6, 0.8, 1.6, 0.72)], w=4.0, d=3.2)  # everything 20 % small
    factor = re_.reference_factor(pred, truth)
    assert math.isclose(factor, 1.25)
    row = re_.evaluate_room(pred, truth, factor=factor)["objects"][0]
    assert row["centre_error_m"] < 1e-9 and abs(row["long_side_error_m"]) < 1e-9
    assert "yaw_error_deg" not in row and "footprint_iou" not in row


def test_summary_has_no_interval_below_five_rooms():
    truth = truth_doc([t_obj("s", "sofa", 2.0, 1.0, 2.0, 0.9)])
    room = re_.evaluate_room(proposal([p_obj("o0", "sofa", 2.1, 1.0, 2.0, 0.9)]), truth)
    few = re_.summarize([room] * 4)
    assert few["bootstrap_ci95_over_rooms"] is None and few["recall"] == 1.0
    many = re_.summarize([room] * 6, bootstrap=50)
    assert many["bootstrap_ci95_over_rooms"]["recall"] == [1.0, 1.0]
