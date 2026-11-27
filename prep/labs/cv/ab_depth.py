"""A/B: Depth Anything V2 Metric Indoor Small vs MoGe-2 ViT-S through the same pipeline.

    ai-engine/.venv/bin/python -I prep/labs/cv/ab_depth.py OUT.json PHOTO [PHOTO ...]

Each photo runs alone (L1) with identical masks, so differences come from depth and intrinsics only.
Variant "moge+K" also replaces assumed intrinsics with MoGe's own field-of-view estimate. Without
tape-measured ground truth this is a plausibility comparison (camera height, ceiling, furniture sizes,
floor support, latency), not an accuracy measurement.
"""

import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "ai-engine"))

import numpy as np  # noqa: E402
import torch  # noqa: E402

from movelogic_cv.geometry import Intrinsics  # noqa: E402
from movelogic_cv.models import DepthEstimator, Segmenter, model_dir  # noqa: E402
from movelogic_cv.pipeline import Reconstructor  # noqa: E402


class MogeDepth:
    name = "moge-2-vits-normal"
    revision = "26b477f41595707c5db6770294c0d1721e8ed4ed"
    max_depth = 20.0

    def __init__(self):
        from moge.model.v2 import MoGeModel

        self.model = MoGeModel.from_pretrained(str(model_dir() / "moge-2-vits-normal" / "model.pt")).to("cpu").eval()
        self.last_k: Intrinsics | None = None

    def __call__(self, image, size):
        w, h = size
        rgb = np.asarray(image.convert("RGB").resize((w, h)), dtype=np.float32) / 255.0
        with torch.inference_mode():
            out = self.model.infer(torch.from_numpy(rgb).permute(2, 0, 1), resolution_level=9, use_fp16=False)
        k = out["intrinsics"].numpy()  # normalized: fx in image widths, fy in image heights, centre (0.5, 0.5)
        self.last_k = Intrinsics(float(k[0, 0] * w), float(k[1, 1] * h), float(k[0, 2] * w - 0.5), float(k[1, 2] * h - 0.5), "assumed")
        depth = out["depth"].numpy().astype(np.float64)
        depth[~np.isfinite(depth)] = np.nan
        return depth


class WithEstimatedK(Reconstructor):
    """Uses the depth model's own intrinsics when the photo had no EXIF focal length."""

    def _frame_depth(self, fs):
        super()._frame_depth(fs)
        k = getattr(self.depth_estimator, "last_k", None)
        if k is not None and fs.photo.intrinsics.source == "assumed":
            fs.k = k


def summarize(proposal: dict, seconds: float, k_used) -> dict:
    frame = proposal["frames"][0]
    return {
        "seconds": round(seconds, 2),
        "level": proposal["level"],
        "focal_px_at_geometry_res": None if k_used is None else round(k_used.fx, 1),
        "floor": frame["floor"],
        "room": {"size": None if not proposal["room"]["floor_polygon_xz"] else [proposal["room"]["floor_polygon_xz"][2]["x"], proposal["room"]["floor_polygon_xz"][2]["z"]],
                 "sides": [s["status"] for s in proposal["room"]["sides"]], "height_m": proposal["room"]["height_m"], "height_source": proposal["room"]["height_source"]},
        "objects": [{"category": o["category"], "dims": [o["dimensions"]["width_m"], o["dimensions"]["depth_m"], o["dimensions"]["height_m"]],
                     "status": o["geometry_status"]} for o in proposal["objects"]],
    }


def main() -> None:
    out_path, photos = Path(sys.argv[1]), [Path(p) for p in sys.argv[2:]]
    torch.set_num_threads(8)
    segmenter = Segmenter()
    variants = {"da-v2": Reconstructor(segmenter, DepthEstimator()), "moge": Reconstructor(segmenter, MogeDepth())}
    variants["moge+K"] = WithEstimatedK(segmenter, variants["moge"].depth_estimator)
    report = {"note": "plausibility comparison without ground truth", "photos": {}}
    for photo in photos:
        data = photo.read_bytes()
        capture = {"schema_version": 2, "request_id": "00000000-0000-4000-8000-000000000000",
                   "frames": [{"frame_id": "f0", "order": 0, "source": "gallery", "byte_size": len(data)}]}
        row = {}
        for name, reconstructor in variants.items():
            reconstructor.run(capture, [("f0", data)])  # warm-up
            started = time.perf_counter()
            proposal = reconstructor.run(capture, [("f0", data)])
            k_used = getattr(reconstructor.depth_estimator, "last_k", None) if name == "moge+K" else None
            row[name] = summarize(proposal, time.perf_counter() - started, k_used)
        report["photos"][photo.name] = row
        print(json.dumps({photo.name: row}, ensure_ascii=False), flush=True)
    out_path.write_text(json.dumps(report, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    main()
