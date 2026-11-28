"""Room-level evaluation of a SceneProposal against room ground truth (format: bench/real-room.schema.json).

Used by real_bench.py (tape-measured rooms) and synthetic_bench.py (ray-cast rooms, marked synthetic). The
proposal's world frame and the ground-truth room frame share conventions (contracts/README.md) but may differ
by a quarter or half turn about +Y: the reconstruction picks its own inner corner. Every one of the four
rotations of the estimated floor rectangle is tried and the one that matches the most objects (then the
smallest total distance) is kept.

Matching is one-to-one (Hungarian) on centre distance with a category gate; it never pairs two predictions
with one truth object. Everything here is plain arithmetic on the two documents: no model is run.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from scipy.optimize import linear_sum_assignment

# Canonical ground-truth category → v2 detector categories that may stand for it, with a distance penalty in
# metres added to the matching cost. Armchairs are labelled chair or sofa by COCO-trained detectors; a desk is
# what a "dining table" detector reports. Other canonical categories cannot be produced by the v2 contract.
MATCH_TARGETS: dict[str, dict[str, float]] = {
    "chair": {"chair": 0.0, "sofa": 0.3},
    "armchair": {"chair": 0.0, "sofa": 0.0},
    "sofa": {"sofa": 0.0, "chair": 0.3},
    "bed": {"bed": 0.0},
    "table": {"table": 0.0},
    "desk": {"table": 0.0},
}
SYMMETRY_ORDER = {"table": 2, "desk": 1}  # front indistinguishable from back
GATE_M = 1.0  # a prediction further than this from a truth centre never matches it
ELONGATED = 1.25  # footprints at least this elongated have a well-defined long axis
# Reporting bounds for "usable by the planner without review". They are evaluation settings, not contract values.
USABLE_BOUNDS = {"position_m": 0.25, "width_m": 0.25, "depth_m": 0.25, "yaw_deg": 30.0}


# ---- planar helpers ----------------------------------------------------------------------------------------
def footprint(x: float, z: float, yaw_deg: float, width: float, depth: float) -> np.ndarray:
    """Corners (4×2, x/z) of a footprint; contract yaw: local +X → (cos a, −sin a), local +Z → (sin a, cos a)."""
    a = math.radians(yaw_deg)
    ex, ez = np.array([math.cos(a), -math.sin(a)]), np.array([math.sin(a), math.cos(a)])
    c = np.array([x, z])
    return np.array([c + sx * width / 2 * ex + sz * depth / 2 * ez for sx, sz in ((-1, -1), (1, -1), (1, 1), (-1, 1))])


def area(poly: np.ndarray) -> float:
    if len(poly) < 3:
        return 0.0
    x, z = poly[:, 0], poly[:, 1]
    return 0.5 * float(np.dot(x, np.roll(z, -1)) - np.dot(z, np.roll(x, -1)))


def _ccw(poly: np.ndarray) -> np.ndarray:
    return poly if area(poly) >= 0 else poly[::-1]


def convex_intersection(a: np.ndarray, b: np.ndarray) -> float:
    """Area of the intersection of two convex polygons (Sutherland-Hodgman)."""
    out = list(_ccw(a))
    clip = _ccw(b)
    for i in range(len(clip)):
        p, q = clip[i], clip[(i + 1) % len(clip)]
        edge = q - p
        inside = lambda r: edge[0] * (r[1] - p[1]) - edge[1] * (r[0] - p[0]) >= -1e-12  # noqa: E731
        src, out = out, []
        for j in range(len(src)):
            cur, prev = src[j], src[j - 1]
            if inside(cur):
                if not inside(prev):
                    out.append(_cross_point(prev, cur, p, q))
                out.append(cur)
            elif inside(prev):
                out.append(_cross_point(prev, cur, p, q))
        if not out:
            return 0.0
    return abs(area(np.array(out)))


def _cross_point(a, b, p, q) -> np.ndarray:
    d1, d2 = b - a, q - p
    denom = d1[0] * d2[1] - d1[1] * d2[0]
    if abs(denom) < 1e-15:
        return np.array(b, float)
    t = ((p[0] - a[0]) * d2[1] - (p[1] - a[1]) * d2[0]) / denom
    return a + t * d1


def outside_distance(point: np.ndarray, polygon: np.ndarray) -> float:
    """0 inside the (possibly non-convex) polygon, else the distance to its boundary."""
    x, z = point
    inside = False
    n = len(polygon)
    best = math.inf
    for i in range(n):
        a, b = polygon[i], polygon[(i + 1) % n]
        if (a[1] > z) != (b[1] > z) and x < a[0] + (z - a[1]) * (b[0] - a[0]) / (b[1] - a[1]):
            inside = not inside
        ab = b - a
        t = float(np.clip(np.dot(point - a, ab) / max(float(np.dot(ab, ab)), 1e-12), 0.0, 1.0))
        best = min(best, float(np.linalg.norm(point - (a + t * ab))))
    return 0.0 if inside else best


def _wall_distance(point: np.ndarray, polygon: np.ndarray) -> float:
    n = len(polygon)
    best = math.inf
    for i in range(n):
        a, b = polygon[i], polygon[(i + 1) % n]
        ab = b - a
        t = float(np.clip(np.dot(point - a, ab) / max(float(np.dot(ab, ab)), 1e-12), 0.0, 1.0))
        best = min(best, float(np.linalg.norm(point - (a + t * ab))))
    return best


def angle_error(a: float, b: float, period: float) -> float:
    d = (a - b) % period
    return min(d, period - d)


# ---- frame alignment and matching --------------------------------------------------------------------------
@dataclass
class FrameMap:
    rotation: int  # quarter turns: 0, 180, 90, 270 degrees of yaw offset
    width: float
    depth: float

    def point(self, x: float, z: float) -> tuple[float, float]:
        w, d = self.width, self.depth
        return {0: (x, z), 180: (w - x, d - z), 90: (z, w - x), 270: (d - z, x)}[self.rotation]

    def yaw(self, yaw_deg: float) -> float:
        return (yaw_deg + self.rotation) % 360.0

    @property
    def swaps_axes(self) -> bool:
        return self.rotation in (90, 270)


def _match(preds: list[dict], truths: list[dict], fmap: FrameMap, factor: float, targets: dict[str, dict[str, float]] | None,
           gate: float) -> list[tuple[int, int, float]]:
    if not preds or not truths:
        return []
    cost = np.full((len(truths), len(preds)), 1e6)
    for i, t in enumerate(truths):
        allowed = None if targets is None else targets.get(t["category"], {})
        for j, p in enumerate(preds):
            if allowed is not None and p["category"] not in allowed:
                continue
            x, z = fmap.point(p["position"]["x"], p["position"]["z"])
            d = math.hypot(x * factor - t["position"]["x"], z * factor - t["position"]["z"])
            if d <= gate:
                cost[i, j] = d + (allowed[p["category"]] if allowed is not None else 0.0)
    rows, cols = linear_sum_assignment(cost)
    return [(int(i), int(j), float(cost[i, j])) for i, j in zip(rows, cols) if cost[i, j] < 1e5]


def _maps(proposal: dict) -> list[FrameMap]:
    polygon = proposal["room"].get("floor_polygon_xz")
    if polygon:
        xs, zs = [p["x"] for p in polygon], [p["z"] for p in polygon]
        w, d = max(xs) - min(xs), max(zs) - min(zs)
    else:
        w = d = 0.0
    return [FrameMap(r, w, d) for r in (0, 180, 90, 270)]


def _stats(values: list[float]) -> dict | None:
    if not values:
        return None
    v = np.asarray(values, float)
    return {"n": int(v.size), "median": round(float(np.median(v)), 3), "mean": round(float(v.mean()), 3),
            "p90": round(float(np.percentile(v, 90)), 3), "max": round(float(v.max()), 3)}


def _truth_polygon(truth: dict) -> np.ndarray | None:
    poly = (truth.get("room") or {}).get("polygon_xz")
    return np.array([[p["x"], p["z"]] for p in poly], float) if poly else None


# ---- one room ------------------------------------------------------------------------------------------------
def evaluate_room(proposal: dict, truth: dict, factor: float = 1.0, gate: float = GATE_M,
                  bounds: dict[str, float] = USABLE_BOUNDS) -> dict:
    """Object, room and planner-suitability metrics for one room; `factor` rescales the reconstruction."""
    preds = proposal["objects"]
    in_contract = [t for t in truth["objects"] if t["category"] in MATCH_TARGETS]
    other = [t for t in truth["objects"] if t["category"] not in MATCH_TARGETS]
    best = None
    for fmap in _maps(proposal):
        pairs = _match(preds, in_contract, fmap, factor, MATCH_TARGETS, gate)
        key = (len(pairs), -sum(c for _, _, c in pairs))
        if best is None or key > best[0]:
            best = (key, fmap, pairs)
    _, fmap, pairs = best
    matched_pred = {j for _, j, _ in pairs}
    matched_truth = {i for i, _, _ in pairs}
    rest = [j for j in range(len(preds)) if j not in matched_pred]
    on_other = _match([preds[j] for j in rest], other, fmap, factor, None, gate)
    on_other_pred = {rest[j] for _, j, _ in on_other}

    def mapped(p: dict) -> tuple[np.ndarray, float, dict]:
        x, z = fmap.point(p["position"]["x"], p["position"]["z"])
        dims = {k: p["dimensions"][k] * factor for k in ("width_m", "depth_m", "height_m")}
        return np.array([x * factor, z * factor]), fmap.yaw(p["yaw_deg"]), dims

    def pred_poly(p: dict) -> np.ndarray:
        c, yaw, dims = mapped(p)
        return footprint(c[0], c[1], yaw, dims["width_m"], dims["depth_m"])

    def truth_poly(t: dict) -> np.ndarray:
        return footprint(t["position"]["x"], t["position"]["z"], t.get("yaw_deg") or 0.0, t["width_m"], t["depth_m"])

    room_poly = proposal["room"].get("floor_polygon_xz")
    est_room = (np.array([fmap.point(q["x"], q["z"]) for q in room_poly], float) * factor) if room_poly else None
    t_room = _truth_polygon(truth)
    centre_errors, rows = [], []
    covered = {"position_m": [], "width_m": [], "depth_m": [], "height_m": [], "yaw_deg": []}
    for i, j, _ in pairs:
        t, p = in_contract[i], preds[j]
        c, yaw, dims = mapped(p)
        status = t.get("status") or {}
        row = {"truth_id": t["object_id"], "object_id": p["object_id"], "category": t["category"], "estimated_as": p["category"],
               "geometry_status": p["geometry_status"], "frames_seen": p["frames_seen"]}
        if status.get("position", "measured") != "unknown":
            err = float(np.linalg.norm(c - np.array([t["position"]["x"], t["position"]["z"]])))
            row["centre_error_m"] = round(err, 3)
            row["declared_position_m"] = round(p["uncertainty"]["position_m"] * factor, 3)
            centre_errors.append(err)
            covered["position_m"].append(err <= p["uncertainty"]["position_m"] * factor)
            if est_room is not None and t_room is not None:
                # What wall collisions depend on: distance from the centre to the nearest wall, each in its own room.
                row["wall_distance_error_m"] = round(_wall_distance(c, est_room) - _wall_distance(
                    np.array([t["position"]["x"], t["position"]["z"]]), t_room), 3)
        tw, td, th = t["width_m"], t["depth_m"], t["height_m"]
        yaw_known = status.get("yaw", "measured") != "unknown" and t.get("yaw_deg") is not None
        # Which predicted local axis lies along the truth's local X (world-frame comparison, not label-based).
        turned = yaw_known and angle_error(yaw, t["yaw_deg"], 180.0) > 45.0
        pw, pd = (dims["depth_m"], dims["width_m"]) if turned else (dims["width_m"], dims["depth_m"])
        uw, ud = ((p["uncertainty"]["depth_m"], p["uncertainty"]["width_m"]) if turned
                  else (p["uncertainty"]["width_m"], p["uncertainty"]["depth_m"]))
        if status.get("dimensions", "measured") != "unknown":
            long_t, short_t = max(tw, td), min(tw, td)
            long_p, short_p = max(pw, pd), min(pw, pd)
            row.update(long_side_error_m=round(long_p - long_t, 3), short_side_error_m=round(short_p - short_t, 3),
                       height_error_m=round(dims["height_m"] - th, 3))
            covered["height_m"].append(abs(dims["height_m"] - th) <= p["uncertainty"]["height_m"] * factor)
            if yaw_known:
                row.update(width_error_m=round(pw - tw, 3), depth_error_m=round(pd - td, 3))
                covered["width_m"].append(abs(pw - tw) <= uw * factor)
                covered["depth_m"].append(abs(pd - td) <= ud * factor)
                inter = convex_intersection(pred_poly(p), truth_poly(t))
                union = pw * pd + tw * td - inter
                row["footprint_iou"] = round(inter / max(union, 1e-9), 3)
        if yaw_known:
            order = SYMMETRY_ORDER.get(t["category"], 1)
            # The front is compared only when the object has one and the reconstruction claimed to know it.
            period = 180.0 if (order == 2 or p["yaw_ambiguous"] or not t.get("front_identifiable", True)) else 360.0
            row["yaw_error_deg"] = round(angle_error(yaw, t["yaw_deg"], period), 1)
            row["axis_error_deg"] = round(angle_error(yaw, t["yaw_deg"], 180.0), 1)
            row["elongated"] = max(tw, td) >= ELONGATED * min(tw, td)
            row["yaw_ambiguous"] = bool(p["yaw_ambiguous"])
            covered["yaw_deg"].append(row["axis_error_deg"] <= p["uncertainty"]["yaw_deg"] if row["elongated"] else True)
        rows.append(row)

    # Unmatched predictions: a second prediction of an already matched truth object is a duplicate (split).
    duplicates, false_positives, split_truth = [], [], set()
    for j in rest:
        if j in on_other_pred:
            continue
        p = preds[j]
        c, _, _ = mapped(p)
        owner = None
        for i in matched_truth:
            t = in_contract[i]
            if p["category"] in MATCH_TARGETS[t["category"]]:
                grown = truth_poly(t)
                if outside_distance(c, grown) <= 0.25:
                    owner = i
                    break
        if owner is None:
            false_positives.append(p["object_id"])
        else:
            duplicates.append(p["object_id"])
            split_truth.add(owner)
    # Unmatched truth: inside the footprint of a matched prediction means two objects were merged into one.
    merged, missed = [], []
    for i, t in enumerate(in_contract):
        if i in matched_truth:
            continue
        centre = np.array([t["position"]["x"], t["position"]["z"]])
        host = next((preds[j]["object_id"] for _, j, _ in pairs
                     if preds[j]["category"] in MATCH_TARGETS[t["category"]] and outside_distance(centre, pred_poly(preds[j])) <= 0.1), None)
        (merged if host else missed).append(t["object_id"])

    # Planner suitability of the prediction itself.
    polys = [pred_poly(p) for p in preds]
    overlaps = []
    for a in range(len(preds)):
        for b in range(a):
            inter = convex_intersection(polys[a], polys[b])
            if inter > 0.01:
                overlaps.append({"objects": [preds[b]["object_id"], preds[a]["object_id"]], "area_m2": round(inter, 3)})
    outside = []
    if est_room is not None:
        for p, poly in zip(preds, polys):
            worst = max(outside_distance(corner, est_room) for corner in poly)
            if worst > 0.05:
                outside.append({"object_id": p["object_id"], "outside_m": round(worst, 3)})
    too_uncertain = [p["object_id"] for p in preds
                     if any(p["uncertainty"][k] * (factor if k != "yaw_deg" else 1.0) > v for k, v in bounds.items())]

    out = {
        "frame_rotation_deg": fmap.rotation,
        "truth_objects": len(in_contract), "truth_objects_out_of_contract": len(other), "predicted_objects": len(preds),
        "matched": len(pairs), "recall": round(len(pairs) / len(in_contract), 3) if in_contract else None,
        "precision": round(len(pairs) / max(1, len(preds) - len(on_other_pred)), 3) if preds else None,
        "missed": missed, "merged": merged, "duplicates": duplicates, "split_truth": len(split_truth),
        "false_positives": false_positives, "detections_on_other_furniture": len(on_other_pred),
        "category_confusions": sum(r["category"] != r["estimated_as"] and not (r["category"] == "armchair" or r["category"] == "desk")
                                   for r in rows),
        "objects": rows,
        "planner": {"overlapping_pairs": overlaps, "outside_room": outside, "too_uncertain": too_uncertain,
                    "bounds": bounds},
        "uncertainty_coverage": {k: (round(float(np.mean(v)), 3) if v else None) for k, v in covered.items()},
        "coverage_counts": {k: [int(sum(v)), len(v)] for k, v in covered.items()},
    }
    out["registered_fraction"] = round(sum(f["pose"]["status"] != "unregistered" for f in proposal["frames"]) / max(1, len(proposal["frames"])), 3)
    if centre_errors:
        # Arrangement error: the same centres after removing the mean offset (room origin errors cancel out).
        mapped_c = np.array([mapped(preds[j])[0] for _, j, _ in pairs])
        truth_c = np.array([[in_contract[i]["position"]["x"], in_contract[i]["position"]["z"]] for i, _, _ in pairs])
        shift = (truth_c - mapped_c).mean(axis=0)
        layout = np.linalg.norm(mapped_c + shift - truth_c, axis=1)
        for r, v in zip(rows, layout):
            r["layout_error_m"] = round(float(v), 3)
    # Room size, per truth axis, with whether both walls of that axis were observed.
    t_poly = _truth_polygon(truth)
    if room_poly and t_poly is not None:
        sides = [s["status"] for s in proposal["room"].get("sides", [])]
        est_x = (fmap.depth if fmap.swaps_axes else fmap.width) * factor
        est_z = (fmap.width if fmap.swaps_axes else fmap.depth) * factor
        x_observed = len(sides) == 4 and sides[1] == sides[3] == "observed"  # walls x = 0 and x = max
        z_observed = len(sides) == 4 and sides[0] == sides[2] == "observed"
        if fmap.swaps_axes:
            x_observed, z_observed = z_observed, x_observed
        tx = float(t_poly[:, 0].max() - t_poly[:, 0].min())
        tz = float(t_poly[:, 1].max() - t_poly[:, 1].min())
        out["room"] = {"x": {"truth_m": round(tx, 3), "estimated_m": round(est_x, 3), "error_m": round(est_x - tx, 3), "observed": x_observed},
                       "z": {"truth_m": round(tz, 3), "estimated_m": round(est_z, 3), "error_m": round(est_z - tz, 3), "observed": z_observed}}
    return out


def reference_factor(proposal: dict, truth: dict) -> float | None:
    """One known length, as the app asks for it: the truth room's longer side over the same estimated side."""
    t_poly = _truth_polygon(truth)
    if t_poly is None or not proposal["room"].get("floor_polygon_xz"):
        return None
    raw = evaluate_room(proposal, truth)
    room = raw.get("room")
    if not room:
        return None
    axis = max(("x", "z"), key=lambda k: room[k]["truth_m"])
    est = room[axis]["estimated_m"]
    return room[axis]["truth_m"] / est if est > 0 else None


# ---- aggregation ---------------------------------------------------------------------------------------------
def _pooled(rooms: list[dict], key: str, absolute: bool = True) -> list[float]:
    values = [r[key] for room in rooms for r in room["objects"] if key in r]
    return [abs(v) for v in values] if absolute else values


def summarize(rooms: list[dict], *, bootstrap: int = 1000, seed: int = 0, min_rooms_for_ci: int = 5) -> dict:
    """Pooled metrics over rooms. Confidence intervals resample whole rooms, and only when there are enough."""
    def block(rs: list[dict]) -> dict:
        truth = sum(r["truth_objects"] for r in rs)
        pred = sum(r["predicted_objects"] - r["detections_on_other_furniture"] for r in rs)
        matched = sum(r["matched"] for r in rs)
        rows = [o for r in rs for o in r["objects"]]
        elongated = [o["axis_error_deg"] for o in rows if o.get("elongated") and "axis_error_deg" in o]
        cov = {}
        for k in ("position_m", "width_m", "depth_m", "height_m", "yaw_deg"):
            hit = sum(r["coverage_counts"][k][0] for r in rs)
            n = sum(r["coverage_counts"][k][1] for r in rs)
            cov[k] = {"covered": hit, "n": n, "rate": round(hit / n, 3) if n else None}
        rooms_with = [r for r in rs if "room" in r]
        room_err = [abs(r["room"][a]["error_m"]) for r in rooms_with for a in ("x", "z")]
        room_err_obs = [abs(r["room"][a]["error_m"]) for r in rooms_with for a in ("x", "z") if r["room"][a]["observed"]]
        return {
            "rooms": len(rs), "truth_objects": truth, "predicted_objects": pred, "matched": matched,
            "recall": round(matched / truth, 3) if truth else None, "precision": round(matched / pred, 3) if pred else None,
            "missed": sum(len(r["missed"]) for r in rs), "merged": sum(len(r["merged"]) for r in rs),
            "duplicates": sum(len(r["duplicates"]) for r in rs), "split_truth": sum(r["split_truth"] for r in rs),
            "false_positives": sum(len(r["false_positives"]) for r in rs),
            "category_confusions": sum(r["category_confusions"] for r in rs),
            "registered_fraction": round(float(np.mean([r["registered_fraction"] for r in rs])), 3) if rs else None,
            "centre_error_m": _stats(_pooled(rs, "centre_error_m")),
            "wall_distance_error_m": _stats(_pooled(rs, "wall_distance_error_m")),
            "layout_error_m": _stats(_pooled(rs, "layout_error_m")),
            "width_error_m": _stats(_pooled(rs, "width_error_m")), "depth_error_m": _stats(_pooled(rs, "depth_error_m")),
            "height_error_m": _stats(_pooled(rs, "height_error_m")),
            "long_side_error_m": _stats(_pooled(rs, "long_side_error_m")),
            "short_side_error_m": _stats(_pooled(rs, "short_side_error_m")),
            "signed_long_side_error_m": _stats(_pooled(rs, "long_side_error_m", absolute=False)),
            "signed_short_side_error_m": _stats(_pooled(rs, "short_side_error_m", absolute=False)),
            "signed_height_error_m": _stats(_pooled(rs, "height_error_m", absolute=False)),
            "footprint_iou": _stats(_pooled(rs, "footprint_iou")),
            "yaw_error_deg": _stats(_pooled(rs, "yaw_error_deg")),
            "axis_error_elongated_deg": _stats(elongated),
            "room_size_error_m": _stats(room_err), "room_size_error_observed_m": _stats(room_err_obs),
            "uncertainty_coverage": cov,
            "planner": {"overlapping_pairs": sum(len(r["planner"]["overlapping_pairs"]) for r in rs),
                        "objects_outside_room": sum(len(r["planner"]["outside_room"]) for r in rs),
                        "objects_too_uncertain": sum(len(r["planner"]["too_uncertain"]) for r in rs)},
        }

    out = block(rooms)
    if len(rooms) >= min_rooms_for_ci and bootstrap > 0:
        rng = np.random.default_rng(seed)
        samples: dict[str, list[float]] = {"recall": [], "precision": [], "centre_error_median_m": [], "footprint_iou_median": []}
        for _ in range(bootstrap):
            pick = [rooms[i] for i in rng.integers(0, len(rooms), len(rooms))]
            b = block(pick)
            for k, v in (("recall", b["recall"]), ("precision", b["precision"]),
                         ("centre_error_median_m", (b["centre_error_m"] or {}).get("median")),
                         ("footprint_iou_median", (b["footprint_iou"] or {}).get("median"))):
                if v is not None:
                    samples[k].append(v)
        out["bootstrap_ci95_over_rooms"] = {k: [round(float(np.percentile(v, 2.5)), 3), round(float(np.percentile(v, 97.5)), 3)]
                                            for k, v in samples.items() if v}
    else:
        out["bootstrap_ci95_over_rooms"] = None
        out["note"] = f"fewer than {min_rooms_for_ci} rooms: no confidence interval; see the per-room values"
    return out
