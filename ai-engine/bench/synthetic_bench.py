"""Synthetic geometry benchmark: random furnished rooms with exact ground truth.

    .venv/bin/python -I bench/synthetic_bench.py [ROOMS] [SEED] > report.json   (run from ai-engine/)

The neural models are replaced by ground truth masks and a corrupted ground-truth depth (per-photo scale
bias ±10 %, 2 % pixel noise), so this measures the geometry, registration and fusion code only. It says
nothing about RF-DETR or Depth Anything accuracy on real photos.

The photos carry no EXIF, so the pipeline assumes the 26 mm-equivalent focal length. By default they are also rendered
with it, i.e. the assumed focal is exactly right. FOCAL_RATIO (third argument) renders them with that many times the
assumed focal instead, which is what a photo without EXIF from another lens looks like to the pipeline:

    .venv/bin/python -I bench/synthetic_bench.py 20 1000 1.25 > report.json
"""

import hashlib
import io
import json
import math
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from movelogic_cv.geometry import Intrinsics  # noqa: E402
from movelogic_cv.imageio import ASSUMED_FOCAL_35MM, FULL_FRAME_DIAGONAL_MM  # noqa: E402
from movelogic_cv.models import Instance  # noqa: E402
from movelogic_cv.pipeline import Reconstructor  # noqa: E402
from movelogic_cv.priors import PRIORS  # noqa: E402
from room_eval import evaluate_room, summarize as summarize_rooms  # noqa: E402
from tests.synthetic import Box, Room, look_at, render, render_image, room_truth  # noqa: E402

SIZE = (640, 480)
F = ASSUMED_FOCAL_35MM * math.hypot(*SIZE) / FULL_FRAME_DIAGONAL_MM
K = Intrinsics(F, F, (SIZE[0] - 1) / 2, (SIZE[1] - 1) / 2, "assumed")


def random_room(rng: np.random.Generator) -> Room:
    width, depth = float(rng.uniform(3.2, 6.5)), float(rng.uniform(3.0, 5.5))
    boxes: list[Box] = []
    for category in rng.permutation(["sofa", "table", "chair", "chair", "bed"])[: int(rng.integers(2, 5))]:
        prior = PRIORS[str(category)]
        size = (prior.width[1] * rng.uniform(0.85, 1.15), prior.height[1] * rng.uniform(0.9, 1.1), prior.depth[1] * rng.uniform(0.85, 1.15))
        yaw = float(rng.choice([0, 90, 180, 270]))
        fw, fd = (size[0], size[2]) if yaw in (0, 180) else (size[2], size[0])
        for _ in range(60):
            x = rng.uniform(fw / 2 + 0.1, width - fw / 2 - 0.1)
            z = rng.uniform(fd / 2 + 0.1, depth * 0.75 - fd / 2)  # keep the camera side free
            if all(abs(x - b.centre[0]) > (fw + b_fw) / 2 + 0.15 or abs(z - b.centre[1]) > (fd + b_fd) / 2 + 0.15
                   for b, (b_fw, b_fd) in [(b, (b.size[0], b.size[2]) if b.yaw_deg in (0, 180) else (b.size[2], b.size[0])) for b in boxes]):
                boxes.append(Box(str(category), (float(x), float(z)), tuple(float(v) for v in size), yaw))
                break
    return Room(width, depth, 2.7, boxes)


def cameras(room: Room, rng: np.random.Generator) -> list[np.ndarray]:
    out = []
    for fx in (0.85, 0.5, 0.15):
        position = (room.width * fx, float(rng.uniform(1.25, 1.6)), room.depth - 0.35)
        target = (room.width * (1 - fx) * 0.8 + room.width * 0.1, 0.4, room.depth * 0.2)
        out.append(look_at(position, target))
    return out


class Scenes:
    def __init__(self, room: Room, cams: list[np.ndarray], rng: np.random.Generator, k: Intrinsics = K):
        """`k`: the camera the photos are rendered with (default K, the focal the pipeline assumes without EXIF)."""
        self.room, self.by_key, self.frames, self.k = room, {}, [], k
        for camera in cams:
            rgb, _, masks = render_image(room, camera, k, SIZE)
            buffer = io.BytesIO()
            Image.fromarray(rgb).save(buffer, format="PNG")
            self.frames.append(buffer.getvalue())
            bias = float(rng.uniform(0.9, 1.1))
            self.by_key[hashlib.sha256(np.asarray(Image.fromarray(rgb)).tobytes()).hexdigest()] = (camera, masks, bias, int(rng.integers(1 << 30)))

    def lookup(self, image):
        return self.by_key[hashlib.sha256(np.asarray(image).tobytes()).hexdigest()]


DEPTH_MODES = ("corrupted", "bias_only", "exact")


def rendering_intrinsics(focal_ratio: float = 1.0) -> Intrinsics:
    """The camera of the rendered photos: `focal_ratio` times the focal the pipeline assumes, same principal point."""
    if not 0.2 <= focal_ratio <= 5.0:
        raise ValueError(f"focal_ratio must be in [0.2, 5], got {focal_ratio!r}")
    return K if focal_ratio == 1.0 else Intrinsics(K.fx * focal_ratio, K.fy * focal_ratio, K.cx, K.cy, "assumed")


def run_room(seed: int, depth_mode: str = "corrupted", focal_ratio: float = 1.0) -> dict:
    """One random room. `depth_mode` other than "corrupted" is an ablation: "bias_only" keeps the per-photo scale
    bias and drops the smooth warp and speckle, "exact" returns ground-truth depth (isolates the geometry code).
    `focal_ratio` renders the photos with that multiple of the assumed focal (the pipeline still assumes K)."""
    rng = np.random.default_rng(seed)
    room = random_room(rng)
    scenes = Scenes(room, cameras(room, rng), rng, rendering_intrinsics(focal_ratio))

    class Seg:
        name, version = "ground-truth-masks", "synthetic"

        def __call__(self, image):
            _, masks, _, _ = scenes.lookup(image)
            found = []
            for box, mask in zip(room.boxes, masks):
                if mask.sum() >= 64:
                    ys, xs = np.nonzero(mask)
                    found.append(Instance(box.category, 0.9, (float(xs.min()), float(ys.min()), float(xs.max()), float(ys.max())), mask))
            return found

    class Depth:
        name, revision, max_depth = "corrupted-ground-truth", "synthetic", 20.0

        def __call__(self, image, size):
            camera, _, bias, noise_seed = scenes.lookup(image)
            depth, _ = render(room, camera, scenes.k.resized(SIZE, size), size)
            r = np.random.default_rng(noise_seed)
            # Monocular depth errors are mostly smooth: a scale bias and a low-frequency warp, plus slight speckle.
            coarse = Image.fromarray(r.normal(0, 1, (3, 4)).astype(np.float32), mode="F").resize(size, Image.Resampling.BICUBIC)
            warp = 1 + 0.03 * np.asarray(coarse, dtype=np.float64)
            if depth_mode == "exact":
                return depth
            if depth_mode == "bias_only":
                return depth * bias
            return depth * bias * warp * (1 + r.normal(0, 0.003, depth.shape))

    frames = [(f"f{i}", data) for i, data in enumerate(scenes.frames)]
    capture = {"schema_version": 2, "request_id": "00000000-0000-4000-8000-000000000000",
               "frames": [{"frame_id": fid, "order": i, "source": "camera", "byte_size": len(d)} for i, (fid, d) in enumerate(frames)]}
    started = time.perf_counter()
    proposal = Reconstructor(Seg(), Depth(), seed=seed).run(capture, frames)
    elapsed = (time.perf_counter() - started) * 1000
    registered = sum(f["pose"]["status"] != "unregistered" for f in proposal["frames"])
    result = {"seed": seed, "objects_truth": len(room.boxes), "objects_found": len(proposal["objects"]), "level": proposal["level"],
              "registered": registered, "frames": len(frames), "ms": round(elapsed),
              "eval": evaluate_room(proposal, room_truth(room, f"synthetic-{seed}"))}
    polygon = proposal["room"]["floor_polygon_xz"]
    if not polygon:
        return result
    w, d = polygon[2]["x"], polygon[2]["z"]
    sides = [s["status"] for s in proposal["room"]["sides"]]
    maps = [lambda x, z: (x, z), lambda x, z: (w - x, d - z), lambda x, z: (z, w - x), lambda x, z: (d - z, x)]
    yaw_offsets = [0, 180, 90, 270]  # yaw change implied by each map (rotation of the frame)
    best = None
    for fn, dyaw in zip(maps, yaw_offsets):
        pairs, used = [], set()
        for obj in proposal["objects"]:
            x, z = fn(obj["position"]["x"], obj["position"]["z"])
            cands = [(math.hypot(x - b.centre[0], z - b.centre[1]), i) for i, b in enumerate(room.boxes)
                     if i not in used and (b.category == obj["category"] or {b.category, obj["category"]} == {"chair", "sofa"})]
            if cands:
                dist, i = min(cands)
                if dist < 1.0:
                    used.add(i)
                    pairs.append((obj, room.boxes[i], dist, dyaw))
        score = (len(pairs), -sum(p[2] for p in pairs))
        if best is None or score > best[0]:
            best = (score, pairs, fn)
    _, pairs, fn = best
    observed_axes = []
    if sides[1] == sides[3] == "observed":
        observed_axes.append(("x", w))
    if sides[0] == sides[2] == "observed":
        observed_axes.append(("z", d))
    truth_axes = sorted([room.width, room.depth])
    result["room_axis_errors_m"] = [round(min(abs(v - t) for t in truth_axes), 3) for _, v in observed_axes]
    result["objects_matched"] = len(pairs)
    matched_ids = {o["object_id"] for o, _, _, _ in pairs}
    result["unmatched"] = [{"category": o["category"], "frames_seen": o["frames_seen"], "status": o["geometry_status"],
                            "dims": [o["dimensions"]["width_m"], o["dimensions"]["depth_m"]]} for o in proposal["objects"] if o["object_id"] not in matched_ids]
    result["position_errors_m"] = [round(p[2], 3) for p in pairs]
    size_errors, yaw_errors = [], []
    for obj, truth, _, dyaw in pairs:
        est = sorted([obj["dimensions"]["width_m"], obj["dimensions"]["depth_m"]])
        tru = sorted([truth.size[0], truth.size[2]])
        size_errors.append(round(max(abs(a - b) for a, b in zip(est, tru)), 3))
        diff = ((obj["yaw_deg"] + dyaw) - truth.yaw_deg) % 180  # the front may legitimately flip; compare the axis
        yaw_errors.append(round(min(diff, 180 - diff), 1))
        result.setdefault("pairs", []).append({"category": truth.category, "estimated_as": obj["category"], "dims_truth": [round(truth.size[0], 2), round(truth.size[2], 2)],
                                               "dims_est": [obj["dimensions"]["width_m"], obj["dimensions"]["depth_m"]], "axis_yaw_error": yaw_errors[-1],
                                               "status": obj["geometry_status"], "frames_seen": obj["frames_seen"]})
    result["footprint_errors_m"] = size_errors
    if pairs:
        mapped = np.array([fn(o["position"]["x"], o["position"]["z"]) for o, _, _, _ in pairs])
        truth = np.array([t.centre for _, t, _, _ in pairs])
        shift = (truth - mapped).mean(axis=0)
        result["layout_errors_m"] = [round(float(v), 3) for v in np.linalg.norm(mapped + shift - truth, axis=1)]
    result["axis_yaw_errors_deg"] = yaw_errors
    return result


def summarize(rows: list[dict]) -> dict:
    def stats(values):
        if not values:
            return None
        v = np.array(values, float)
        return {"n": int(v.size), "median": round(float(np.median(v)), 3), "p90": round(float(np.percentile(v, 90)), 3), "max": round(float(v.max()), 3)}

    flat = lambda key: [x for r in rows for x in r.get(key, [])]
    return {
        "rooms": len(rows),
        "frames_registered_rate": round(sum(r["registered"] for r in rows) / sum(r["frames"] for r in rows), 3),
        "l2_rate": round(sum(r["level"] == "L2" for r in rows) / len(rows), 3),
        "object_recall": round(sum(r.get("objects_matched", 0) for r in rows) / sum(r["objects_truth"] for r in rows), 3),
        "extra_objects": sum(max(0, r["objects_found"] - r.get("objects_matched", 0)) for r in rows),
        "room_axis_error_m": stats(flat("room_axis_errors_m")),
        "position_error_m": stats(flat("position_errors_m")),
        "layout_error_m": stats(flat("layout_errors_m")),
        "footprint_error_m": stats(flat("footprint_errors_m")),
        "axis_yaw_error_deg": stats(flat("axis_yaw_errors_deg")),
        "runtime_ms": stats([r["ms"] for r in rows]),
        # Room-level evaluation shared with real_bench.py (one-to-one matching, signed errors, planner checks).
        "room_eval": summarize_rooms([r["eval"] for r in rows]),
    }


def run_info() -> dict:
    import platform
    import subprocess

    try:
        commit = subprocess.run(["git", "rev-parse", "--short", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
        dirty = bool(subprocess.run(["git", "status", "--porcelain", "--", "."], capture_output=True, text=True).stdout.strip())
    except (OSError, subprocess.CalledProcessError):
        commit, dirty = "unknown", True
    return {"commit": commit, "uncommitted_changes": dirty, "machine": platform.machine(), "processor": platform.processor(),
            "system": platform.platform(), "python": platform.python_version()}


if __name__ == "__main__":
    count = int(sys.argv[1]) if len(sys.argv) > 1 else 20
    seed0 = int(sys.argv[2]) if len(sys.argv) > 2 else 1000
    focal_ratio = float(sys.argv[3]) if len(sys.argv) > 3 else 1.0
    rows = [run_room(seed0 + i, focal_ratio=focal_ratio) for i in range(count)]
    conditions = {"photos_per_room": 3, "depth_scale_bias": "U(0.9, 1.1) per photo",
                  "depth_noise": "3 % smooth warp (bicubic 4x3 field) + 0.3 % speckle", "masks": "ground truth", "image": list(SIZE)}
    if focal_ratio != 1.0:  # the default report keeps its keys, so earlier results stay comparable byte for byte
        conditions["true_focal_over_assumed"] = focal_ratio
    print(json.dumps({"benchmark": "synthetic-geometry-v1", "run": run_info(), "seeds": [seed0, seed0 + count - 1], "conditions": conditions,
                      "summary": summarize(rows), "rooms": rows}, indent=1))
