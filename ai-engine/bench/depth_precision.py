"""Depth Anything V2 Metric Indoor Small under different CUDA precisions, against a true-fp32 reference.

    python -I bench/depth_precision.py --coco DIR [--limit 60] --out RESULT.json

The reference is fp32 with TF32 off. Every other mode runs the same images through movelogic_cv.models.DepthEstimator
and is compared per pixel: relative difference |d - ref| / ref, summarised per image (median, p95) and then over
images. This is numerical parity between precisions, not depth accuracy: there is no depth ground truth here.
Images are the first --limit images of the coco-indoor4-v1 val split (manifest order).
"""

from __future__ import annotations

import argparse
import gc
import json
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))

import numpy as np  # noqa: E402

import coco_bench as cb  # noqa: E402

# (label, precision, tf32 mode); the first one is the reference. Every mode sets TF32 explicitly because the
# setting is process-wide and the modes share one process; "on" is the state the worker runs in on CUDA (importing
# rfdetr sets float32 matmul precision "high", and cuDNN TF32 is on by default in PyTorch).
MODES = (("fp32-tf32-off", "fp32", "off"), ("fp32-tf32-on", "fp32", "on"), ("fp16", "fp16", "on"),
         ("bf16", "bf16", "on"), ("amp-fp16", "amp-fp16", "on"), ("amp-bf16", "amp-bf16", "on"))


def relative_difference(depth: np.ndarray, ref: np.ndarray) -> dict:
    """Per-pixel |depth - ref| / ref over pixels with a positive finite reference."""
    valid = np.isfinite(ref) & (ref > 0) & np.isfinite(depth)
    rel = np.abs(depth[valid] - ref[valid]) / ref[valid]
    return {"median": float(np.median(rel)), "p95": float(np.percentile(rel, 95)), "max": float(rel.max()),
            "nonfinite": int((~np.isfinite(depth)).sum())}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--coco", required=True)
    parser.add_argument("--manifest", default=str(cb.DEFAULT_MANIFEST))
    parser.add_argument("--limit", type=int, default=60)
    parser.add_argument("--warmup", type=int, default=10)
    parser.add_argument("--threads", type=int, default=8)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()

    import torch

    from movelogic_cv.imageio import decode
    from movelogic_cv.models import DepthEstimator

    torch.set_num_threads(args.threads)
    rows = cb.load_manifest(Path(args.manifest), "val")[: args.limit]
    images = [decode(r["file_name"], (Path(args.coco) / "val2017" / r["file_name"]).read_bytes()).image for r in rows]
    reference: list[np.ndarray] = []
    results = {}
    for label, precision, tf32 in MODES:
        tf32_state = cb.set_tf32(tf32)
        model = DepthEstimator("cuda", precision=precision)
        for _ in range(args.warmup):
            model(images[0], images[0].size)
        torch.cuda.synchronize()
        torch.cuda.reset_peak_memory_stats()
        latency, per_image = [], []
        for n, image in enumerate(images):
            torch.cuda.synchronize()
            t = time.perf_counter()
            depth = model(image, image.size)
            torch.cuda.synchronize()
            latency.append((time.perf_counter() - t) * 1000)
            if not reference or len(reference) <= n:
                reference.append(depth)
            per_image.append(relative_difference(depth, reference[n]))
        results[label] = {
            "precision": precision, "tf32": tf32_state,
            "rel_diff_vs_fp32": {"median_of_image_medians": cb._r(np.median([x["median"] for x in per_image]), 6),
                                 "max_of_image_medians": cb._r(max(x["median"] for x in per_image), 6),
                                 "median_of_image_p95": cb._r(np.median([x["p95"] for x in per_image]), 6),
                                 "max_pixel": cb._r(max(x["max"] for x in per_image), 6),
                                 "nonfinite_pixels": sum(x["nonfinite"] for x in per_image)},
            "latency_ms_per_image": cb._percentiles(latency),
            "vram_mib": {"max_allocated": round(torch.cuda.max_memory_allocated() / 2**20, 1),
                         "max_reserved": round(torch.cuda.max_memory_reserved() / 2**20, 1)},
        }
        print(label, json.dumps(results[label]["rel_diff_vs_fp32"]), results[label]["latency_ms_per_image"].get("p50"),
              flush=True)
        del model
        gc.collect()
        torch.cuda.empty_cache()
    out = {"benchmark": "depth precision parity", "model": "depth-anything-v2-metric-indoor-small",
           "revision": DepthEstimator.revision, "images": len(images), "split": "coco-indoor4-v1 val (first images)",
           "reference": MODES[0][0], "git_sha": cb._git_sha(), "peak_rss_mib": cb.peak_rss_mib(),
           "environment": {"torch": torch.__version__, "torch_cuda": torch.version.cuda,
                           "gpu": torch.cuda.get_device_name(0)},
           "scope": "numerical parity of depth maps between precisions; not depth accuracy (no ground truth)",
           "modes": results}
    Path(args.out).write_text(json.dumps(out, indent=1) + "\n")


if __name__ == "__main__":
    main()
