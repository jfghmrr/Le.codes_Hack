"""Real-photo benchmark against tape-measured ground truth.

    .venv/bin/python -I bench/real_bench.py DATA_DIR > report.json      (run from ai-engine/)

DATA_DIR/<room>/ holds 1-8 photos (*.jpg|*.jpeg|*.png|*.webp, sorted by name) and truth.json:

    {"room": {"width_m": 4.10, "depth_m": 3.35},              # inner wall-to-wall lengths; omit what was not measured
     "objects": [{"category": "sofa", "width_m": 2.05, "depth_m": 0.92, "height_m": 0.84}, ...],
     "consent": "owner agreed to local processing",            # required: real rooms are private data
     "notes": "evening light, 4 photos along the window wall"}

Room sizes are compared as an unordered pair (the reconstruction may swap the axes). Objects are matched
per category by footprint size (Hungarian). Reported separately: raw (monocular scale) and after one
reference length (the room's longer side), which is what the app asks the person for. Photos never leave
the machine; the report holds numbers only.
"""

import json
import math
import sys
from pathlib import Path

import numpy as np
from scipy.optimize import linear_sum_assignment

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from movelogic_cv.models import DepthEstimator, Segmenter  # noqa: E402
from movelogic_cv.pipeline import Reconstructor  # noqa: E402

PHOTO = {".jpg", ".jpeg", ".png", ".webp"}


def evaluate(proposal: dict, truth: dict, factor: float) -> dict:
    out: dict = {}
    polygon = proposal["room"]["floor_polygon_xz"]
    t_room = truth.get("room") or {}
    if polygon and t_room.get("width_m") and t_room.get("depth_m"):
        est = sorted([polygon[2]["x"] * factor, polygon[2]["z"] * factor])
        tru = sorted([t_room["width_m"], t_room["depth_m"]])
        out["room_errors_m"] = [round(abs(a - b), 3) for a, b in zip(est, tru)]
        out["room_rel_errors"] = [round(abs(a - b) / b, 3) for a, b in zip(est, tru)]
    pairs = []
    for category in {o["category"] for o in truth.get("objects", [])}:
        tru = [o for o in truth["objects"] if o["category"] == category]
        est = [o for o in proposal["objects"] if o["category"] == category]
        if not tru or not est:
            continue
        cost = np.zeros((len(tru), len(est)))
        for i, t in enumerate(tru):
            for j, e in enumerate(est):
                tw, td = sorted([t["width_m"], t["depth_m"]])
                ew, ed = sorted([e["dimensions"]["width_m"] * factor, e["dimensions"]["depth_m"] * factor])
                cost[i, j] = abs(tw - ew) + abs(td - ed)
        rows, cols = linear_sum_assignment(cost)
        for i, j in zip(rows, cols):
            t, e = tru[i], est[j]
            tw, td = sorted([t["width_m"], t["depth_m"]])
            ew, ed = sorted([e["dimensions"]["width_m"] * factor, e["dimensions"]["depth_m"] * factor])
            pairs.append({"category": category, "footprint_error_m": round(max(abs(tw - ew), abs(td - ed)), 3),
                          "height_error_m": round(abs(t.get("height_m", e["dimensions"]["height_m"] * factor) - e["dimensions"]["height_m"] * factor), 3),
                          "status": e["geometry_status"], "frames_seen": e["frames_seen"]})
    out["objects"] = pairs
    out["recall"] = round(len(pairs) / max(1, len(truth.get("objects", []))), 3)
    out["extra_objects"] = max(0, len(proposal["objects"]) - len(pairs))
    return out


def main(data: Path) -> None:
    reconstructor = Reconstructor(Segmenter(), DepthEstimator())
    rooms = []
    for room_dir in sorted(p for p in data.iterdir() if p.is_dir()):
        truth_path = room_dir / "truth.json"
        if not truth_path.is_file():
            continue
        truth = json.loads(truth_path.read_text())
        if not truth.get("consent"):
            print(f"skip {room_dir.name}: no consent recorded", file=sys.stderr)
            continue
        photos = sorted(p for p in room_dir.iterdir() if p.suffix.lower() in PHOTO)[:8]
        frames = [(f"f{i}", p.read_bytes()) for i, p in enumerate(photos)]
        capture = {"schema_version": 2, "request_id": "00000000-0000-4000-8000-000000000000",
                   "frames": [{"frame_id": fid, "order": i, "source": "gallery", "byte_size": len(d)} for i, (fid, d) in enumerate(frames)]}
        proposal = reconstructor.run(capture, frames)
        raw = evaluate(proposal, truth, 1.0)
        reference = None
        polygon = proposal["room"]["floor_polygon_xz"]
        t_room = truth.get("room") or {}
        if polygon and t_room.get("width_m") and t_room.get("depth_m"):
            reference = max(t_room["width_m"], t_room["depth_m"]) / max(polygon[2]["x"], polygon[2]["z"])
        corrected = evaluate(proposal, truth, reference) if reference else None
        rooms.append({"room": room_dir.name, "photos": len(photos), "level": proposal["level"],
                      "registered": sum(f["pose"]["status"] != "unregistered" for f in proposal["frames"]),
                      "timings_ms": proposal["pipeline"]["timings_ms"], "warnings": [w["code"] for w in proposal["warnings"]],
                      "raw": raw, "after_one_reference_length": corrected,
                      "reference_factor": round(reference, 3) if reference else None})
    print(json.dumps({"benchmark": "real-rooms-v1", "rooms": rooms}, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
