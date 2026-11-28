"""Model adapters: RF-DETR Seg Nano instance masks and Depth Anything V2 metric indoor depth.

Weights come pre-fetched from MOVELOGIC_MODEL_DIR (see fetch_models.py); nothing is downloaded
while a scan is processed.
"""

from __future__ import annotations

import math
import os
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image

from .priors import COCO_TO_CATEGORY


def model_dir() -> Path:
    return Path(os.environ.get("MOVELOGIC_MODEL_DIR", Path.home() / ".cache" / "movelogic-models")).expanduser()


@dataclass
class Instance:
    category: str
    score: float
    box: tuple[float, float, float, float]  # xyxy pixels on the analysis image
    mask: np.ndarray  # bool, analysis image size


def _mask_iou(a: np.ndarray, b: np.ndarray) -> float:
    inter = np.logical_and(a, b).sum()
    if inter == 0:
        return 0.0
    return float(inter / np.logical_or(a, b).sum())


def suppress_duplicates(instances: list[Instance], iou: float = 0.6) -> list[Instance]:
    """One physical object sometimes gets two labels (an armchair as chair and couch): keep the best."""
    kept: list[Instance] = []
    for inst in sorted(instances, key=lambda i: -i.score):
        if all(_mask_iou(inst.mask, other.mask) < iou for other in kept):
            kept.append(inst)
    return kept


class Segmenter:
    name = "rf-detr-seg-nano"

    def __init__(self, threshold: float = 0.35, device: str = "cpu"):
        os.environ.setdefault("RF_HOME", str(model_dir() / "rfdetr"))
        weights = Path(os.environ["RF_HOME"]) / "rf-detr-seg-nano.pt"
        if not weights.is_file():
            raise FileNotFoundError(f"missing {weights}; run fetch_models.py")
        from rfdetr import RFDETRSegNano

        self.model = RFDETRSegNano(device=device, pretrain_weights=str(weights))
        self.threshold = threshold
        import rfdetr

        self.version = f"rfdetr {getattr(rfdetr, '__version__', '1.12.1')}"

    def __call__(self, image: Image.Image) -> list[Instance]:
        detections = self.model.predict(image, threshold=self.threshold)
        if detections.mask is None:
            raise RuntimeError("segmentation model returned no masks")
        names = detections.data.get("class_name")
        found = []
        for i in range(len(detections)):
            name = str(names[i]) if names is not None else ""
            category = COCO_TO_CATEGORY.get(name)
            mask = np.asarray(detections.mask[i], dtype=bool)
            if category is None or mask.sum() < 64:
                continue
            found.append(Instance(category, float(detections.confidence[i]),
                                  tuple(float(v) for v in detections.xyxy[i]), mask))
        return suppress_duplicates(found)


class DepthEstimator:
    name = "depth-anything-v2-metric-indoor-small"
    revision = "8078d68a9c75a972131914f6afd0c1723be0da7f"

    def __init__(self, device: str = "cpu"):
        path = model_dir() / "depth-anything-v2-metric-indoor-small"
        if not (path / "model.safetensors").is_file():
            raise FileNotFoundError(f"missing {path}; run fetch_models.py")
        from transformers import AutoImageProcessor, AutoModelForDepthEstimation

        self.processor = AutoImageProcessor.from_pretrained(path)
        self.model = AutoModelForDepthEstimation.from_pretrained(path).to(device).eval()
        self.device = device
        self.max_depth = float(getattr(self.model.config, "max_depth", 20.0) or 20.0)

    def __call__(self, image: Image.Image, size: tuple[int, int]) -> np.ndarray:
        """Planar depth in metres (a model estimate, not a measurement), resized to `size` (w, h)."""
        import torch

        inputs = self.processor(images=image, return_tensors="pt").to(self.device)
        with torch.inference_mode():
            outputs = self.model(**inputs)
        w, h = size
        depth = self.processor.post_process_depth_estimation(outputs, target_sizes=[(h, w)])[0]["predicted_depth"]
        return depth.float().cpu().numpy()


def mask_polygon(mask: np.ndarray, max_points: int = 96) -> dict | None:
    """Outer contour of the largest region as normalized [x, y] pairs."""
    import cv2

    h, w = mask.shape
    contours, _ = cv2.findContours(mask.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return None
    contour = max(contours, key=cv2.contourArea)
    epsilon = 0.005 * math.hypot(w, h)
    approx = cv2.approxPolyDP(contour, epsilon, True)
    while len(approx) > max_points:
        epsilon *= 1.5
        approx = cv2.approxPolyDP(contour, epsilon, True)
    if len(approx) < 3:
        return None
    points = [[round(min(1.0, max(0.0, float(x) / (w - 1))), 4), round(min(1.0, max(0.0, float(y) / (h - 1))), 4)]
              for x, y in approx[:, 0, :]]
    return {"format": "polygon", "points": points, "area_fraction": round(float(mask.mean()), 4)}
