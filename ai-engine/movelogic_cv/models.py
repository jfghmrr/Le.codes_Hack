"""Model adapters: RF-DETR Seg instance masks (Nano by default) and Depth Anything V2 metric indoor depth.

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


@dataclass(frozen=True)
class SegModelSpec:
    rfdetr_class: str  # class name in rfdetr 1.12.1
    weights: str  # file name under $RF_HOME (the name rfdetr itself uses for the checkpoint)


# RF-DETR Seg variants that may be selected with MOVELOGIC_SEG_MODEL. Only the nano checkpoint ships in the
# production image; the others are fetched for experiments (see models.json for URL, size, checksum, licence).
SEG_MODELS: dict[str, SegModelSpec] = {
    "rf-detr-seg-nano": SegModelSpec("RFDETRSegNano", "rf-detr-seg-nano.pt"),
    "rf-detr-seg-small": SegModelSpec("RFDETRSegSmall", "rf-detr-seg-small.pt"),
    "rf-detr-seg-medium": SegModelSpec("RFDETRSegMedium", "rf-detr-seg-medium.pt"),
    "rf-detr-seg-large": SegModelSpec("RFDETRSegLarge", "rf-detr-seg-large.pt"),
}
DEFAULT_SEG_MODEL = "rf-detr-seg-nano"
DEFAULT_SEG_THRESHOLD = 0.35
DEVICE_CHOICES = ("cpu", "cuda", "auto")


@dataclass(frozen=True)
class WorkerConfig:
    device: str  # requested: cpu | cuda | auto
    seg_model: str
    seg_threshold: float


def config_from_env(env: dict | None = None) -> WorkerConfig:
    """Worker model settings. Unset variables keep the production behaviour (Seg Nano, 0.35, CPU)."""
    env = os.environ if env is None else env
    device = (env.get("MOVELOGIC_DEVICE") or "cpu").strip().lower()
    if device not in DEVICE_CHOICES:
        raise ValueError(f"MOVELOGIC_DEVICE must be one of {DEVICE_CHOICES}, got {device!r}")
    seg_model = (env.get("MOVELOGIC_SEG_MODEL") or DEFAULT_SEG_MODEL).strip()
    if seg_model not in SEG_MODELS:
        raise ValueError(f"MOVELOGIC_SEG_MODEL must be one of {sorted(SEG_MODELS)}, got {seg_model!r}")
    raw = (env.get("MOVELOGIC_SEG_THRESHOLD") or "").strip()
    threshold = float(raw) if raw else DEFAULT_SEG_THRESHOLD
    if not (0.0 < threshold < 1.0) or math.isnan(threshold):
        raise ValueError(f"MOVELOGIC_SEG_THRESHOLD must be in (0, 1), got {raw!r}")
    return WorkerConfig(device, seg_model, threshold)


def resolve_device(requested: str, cuda_available: bool | None = None) -> str:
    """torch device for a requested cpu | cuda | auto. An explicit cuda without a GPU is an error, not a silent CPU run."""
    if requested == "cpu":
        return "cpu"
    if cuda_available is None:
        import torch

        cuda_available = torch.cuda.is_available()
    if requested == "cuda":
        if not cuda_available:
            raise RuntimeError("MOVELOGIC_DEVICE=cuda but torch sees no CUDA device")
        return "cuda"
    if requested == "auto":
        return "cuda" if cuda_available else "cpu"
    raise ValueError(f"unknown device {requested!r}")


def device_label(device: str, gpu_name: str | None = None, limit: int = 32) -> str:
    """pipeline.device value: "cpu", or "cuda:<GPU name>" trimmed to the contract's 32 characters."""
    if not device.startswith("cuda"):
        return "cpu"
    if gpu_name is None:
        try:
            import torch

            gpu_name = torch.cuda.get_device_name(torch.device(device))
        except Exception:  # the label is informational; never fail a scan over it
            gpu_name = ""
    label = f"cuda:{gpu_name}" if gpu_name else "cuda"
    return label[:limit].rstrip()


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


def to_instances(detections) -> list[Instance]:
    """rfdetr/supervision Detections → contract categories. Mapping is by the class name the model reports,
    never by class index; classes outside the four categories and tiny masks are dropped, then duplicates."""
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


class Segmenter:
    def __init__(self, threshold: float = DEFAULT_SEG_THRESHOLD, device: str = "cpu", model: str = DEFAULT_SEG_MODEL):
        if model not in SEG_MODELS:
            raise ValueError(f"unknown segmentation model {model!r}")
        spec = SEG_MODELS[model]
        os.environ.setdefault("RF_HOME", str(model_dir() / "rfdetr"))
        weights = Path(os.environ["RF_HOME"]) / spec.weights
        if not weights.is_file():
            raise FileNotFoundError(f"missing {weights}; run fetch_models.py")
        import rfdetr

        self.model = getattr(rfdetr, spec.rfdetr_class)(device=device, pretrain_weights=str(weights))
        self.name = model
        self.threshold = threshold
        self.device = device
        self.device_label = device_label(device)
        self.version = f"rfdetr {getattr(rfdetr, '__version__', '1.12.1')}"

    def __call__(self, image: Image.Image) -> list[Instance]:
        return to_instances(self.model.predict(image, threshold=self.threshold))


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
        self.device_label = device_label(device)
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
