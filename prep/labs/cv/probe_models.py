"""Probe the pretrained models MoveLogic depends on: output formats, value ranges, CPU latency.

Run from the repository root with the worker environment:
    ai-engine/.venv/bin/python -I prep/labs/cv/probe_models.py IMAGE [IMAGE ...]

Prints JSON lines; it does not keep images or results.
"""

import hashlib
import json
import os
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

DEPTH_REPO = "depth-anything/Depth-Anything-V2-Metric-Indoor-Small-hf"
DEPTH_REVISION = "8078d68a9c75a972131914f6afd0c1723be0da7f"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def timed(fn, runs=3):
    fn()  # warm-up
    samples = []
    for _ in range(runs):
        start = time.perf_counter()
        out = fn()
        samples.append((time.perf_counter() - start) * 1000)
    return out, sorted(samples)[len(samples) // 2]


def main(paths):
    import torch
    from rfdetr import RFDETRSegNano
    from transformers import AutoImageProcessor, AutoModelForDepthEstimation

    torch.set_num_threads(int(os.getenv("MOVELOGIC_TORCH_THREADS", "8")))
    seg = RFDETRSegNano(device="cpu")
    processor = AutoImageProcessor.from_pretrained(DEPTH_REPO, revision=DEPTH_REVISION)
    depth_model = AutoModelForDepthEstimation.from_pretrained(DEPTH_REPO, revision=DEPTH_REVISION).eval()
    print(json.dumps({"depth_config": {k: getattr(depth_model.config, k, None) for k in ("depth_estimation_type", "max_depth")},
                      "processor": {"size": getattr(processor, "size", None), "keep_aspect_ratio": getattr(processor, "keep_aspect_ratio", None),
                                    "ensure_multiple_of": getattr(processor, "ensure_multiple_of", None)}}, default=str))
    for path in paths:
        with Image.open(path) as source:
            image = ImageOps.exif_transpose(source).convert("RGB")
        image.thumbnail((1568, 1568))
        detections, seg_ms = timed(lambda: seg.predict(image, threshold=0.4))
        names = detections.data.get("class_name")
        masks = detections.mask
        rows = []
        for i in range(len(detections)):
            mask = masks[i] if masks is not None else None
            rows.append({"class": str(names[i]) if names is not None else int(detections.class_id[i]),
                         "score": round(float(detections.confidence[i]), 3),
                         "xyxy": [round(float(v), 1) for v in detections.xyxy[i]],
                         "mask_px": int(mask.sum()) if mask is not None else None})
        inputs = processor(images=image, return_tensors="pt")

        def run_depth():
            with torch.no_grad():
                return depth_model(**inputs)

        outputs, depth_ms = timed(run_depth)
        depth = processor.post_process_depth_estimation(outputs, target_sizes=[(image.height, image.width)])[0]["predicted_depth"].numpy()
        print(json.dumps({
            "image": Path(path).name, "size": [image.width, image.height],
            "segmentation": {"ms_median": round(seg_ms), "mask_shape": None if masks is None else list(masks.shape),
                             "mask_dtype": None if masks is None else str(masks.dtype), "detections": rows},
            "depth": {"ms_median": round(depth_ms), "input_shape": list(inputs["pixel_values"].shape),
                      "raw_shape": list(outputs.predicted_depth.shape), "shape": list(depth.shape),
                      "min": round(float(depth.min()), 3), "p50": round(float(np.median(depth)), 3), "max": round(float(depth.max()), 3)},
        }))
    cache = [p for p in Path.home().glob(".cache/**/*.pth") if "rf-detr" in p.name.lower() or "rfdetr" in str(p).lower()]
    cache += [p for p in Path.cwd().glob("*.pth")]
    print(json.dumps({"rfdetr_weights": [{"path": str(p), "bytes": p.stat().st_size, "sha256": sha256(p)} for p in cache]}))


if __name__ == "__main__":
    main(sys.argv[1:])
