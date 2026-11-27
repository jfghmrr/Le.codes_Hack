"""Run the real CV pipeline on photos and draw what it proposes.

    ai-engine/.venv/bin/python -I prep/labs/cv/run_pipeline.py OUT_DIR PHOTO [PHOTO ...] [--room-width 4.2]

Writes OUT_DIR/proposal.json, OUT_DIR/plan.png (top view: room, footprints, cameras) and OUT_DIR/f<i>.png
(mask outlines on each photo). Photos and outputs stay in OUT_DIR; nothing is uploaded.
"""

import json
import math
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "ai-engine"))

from PIL import Image, ImageDraw, ImageOps  # noqa: E402

from movelogic_cv.models import DepthEstimator, Segmenter  # noqa: E402
from movelogic_cv.pipeline import Reconstructor  # noqa: E402

COLORS = {"sofa": (52, 85, 245), "chair": (216, 60, 67), "table": (154, 97, 15), "bed": (96, 101, 113)}


def draw_plan(proposal: dict, path: Path, scale: int = 120) -> None:
    polygon = proposal["room"]["floor_polygon_xz"] or [{"x": 0, "z": 0}, {"x": 4, "z": 0}, {"x": 4, "z": 4}, {"x": 0, "z": 4}]
    w = max(p["x"] for p in polygon) + 1
    d = max(p["z"] for p in polygon) + 1
    img = Image.new("RGB", (int(w * scale) + 40, int(d * scale) + 40), (247, 248, 250))
    g = ImageDraw.Draw(img)
    to_px = lambda x, z: (20 + (x + 0.5) * scale, 20 + (z + 0.5) * scale)
    pts = [to_px(p["x"], p["z"]) for p in polygon]
    sides = proposal["room"]["sides"]
    for i in range(len(pts)):
        status = sides[i]["status"] if i < len(sides) else "unknown"
        g.line([pts[i], pts[(i + 1) % len(pts)]], fill=(23, 23, 23) if status == "observed" else (184, 189, 199), width=4 if status == "observed" else 2)
    for obj in proposal["objects"]:
        a = math.radians(obj["yaw_deg"])
        right, front = (math.cos(a), -math.sin(a)), (math.sin(a), math.cos(a))
        cx, cz = obj["position"]["x"], obj["position"]["z"]
        hw, hd = obj["dimensions"]["width_m"] / 2, obj["dimensions"]["depth_m"] / 2
        corners = [(cx + right[0] * sx * hw + front[0] * sz * hd, cz + right[1] * sx * hw + front[1] * sz * hd)
                   for sx, sz in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        color = COLORS.get(obj["category"], (0, 0, 0))
        g.polygon([to_px(*c) for c in corners], outline=color, width=3)
        tip = to_px(cx + front[0] * hd, cz + front[1] * hd)
        g.line([to_px(cx, cz), tip], fill=color, width=2)
        g.text(to_px(cx, cz), f"{obj['object_id']} {obj['category']} {obj['geometry_status']}", fill=color)
    for frame in proposal["frames"]:
        m = frame["pose"].get("world_from_camera")
        if m:
            x, z = m[3], m[11]
            fwd = (m[2], m[10])
            g.ellipse([*(v - 5 for v in to_px(x, z)), *(v + 5 for v in to_px(x, z))], fill=(23, 23, 23))
            g.line([to_px(x, z), to_px(x + fwd[0] * 0.5, z + fwd[1] * 0.5)], fill=(23, 23, 23), width=2)
            g.text(to_px(x + 0.1, z + 0.1), frame["frame_id"], fill=(23, 23, 23))
    img.save(path)


def draw_masks(photo: Path, proposal: dict, frame_id: str, path: Path) -> None:
    with Image.open(photo) as source:
        img = ImageOps.exif_transpose(source).convert("RGB")
    img.thumbnail((1280, 1280))
    g = ImageDraw.Draw(img)
    for obs in proposal["observations"]:
        if obs["frame_id"] != frame_id:
            continue
        color = COLORS.get(obs["category"], (0, 0, 0))
        if obs["mask"]:
            pts = [(x * (img.width - 1), y * (img.height - 1)) for x, y in obs["mask"]["points"]]
            g.line(pts + [pts[0]], fill=color, width=3)
        x0, y0, x1, y1 = obs["bbox"]
        g.text((x0 * img.width + 4, y0 * img.height + 4), f"{obs['observation_id']} {obs['category']} {obs['category_confidence']:.2f} -> {obs['object_id']}", fill=color)
    img.save(path)


def main() -> None:
    args = sys.argv[1:]
    hint = {}
    if "--room-width" in args:
        i = args.index("--room-width")
        hint["width_m"] = float(args[i + 1])
        del args[i:i + 2]
    out, photos = Path(args[0]), [Path(p) for p in args[1:]]
    out.mkdir(parents=True, exist_ok=True)
    started = time.perf_counter()
    reconstructor = Reconstructor(Segmenter(), DepthEstimator())
    load_ms = (time.perf_counter() - started) * 1000
    frames = [(f"f{i}", p.read_bytes()) for i, p in enumerate(photos)]
    capture = {"schema_version": 2, "request_id": "00000000-0000-4000-8000-000000000000",
               "frames": [{"frame_id": fid, "order": i, "source": "gallery", "byte_size": len(d)} for i, (fid, d) in enumerate(frames)]}
    if hint:
        capture["room_hint"] = hint
    proposal = reconstructor.run(capture, frames, lambda s: print("stage", s, flush=True))
    (out / "proposal.json").write_text(json.dumps(proposal, ensure_ascii=False, indent=1))
    draw_plan(proposal, out / "plan.png")
    for i, p in enumerate(photos):
        draw_masks(p, proposal, f"f{i}", out / f"f{i}.png")
    summary = {"load_ms": round(load_ms), "level": proposal["level"], "quality": proposal["quality"],
               "timings_ms": proposal["pipeline"]["timings_ms"], "room": proposal["room"],
               "frames": [{k: f[k] for k in ("frame_id", "floor", "pose", "quality")} for f in proposal["frames"]],
               "objects": [{k: o[k] for k in ("object_id", "category", "position", "yaw_deg", "dimensions", "geometry_status", "geometry_source", "frames_seen")} for o in proposal["objects"]],
               "warnings": proposal["warnings"]}
    print(json.dumps(summary, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
