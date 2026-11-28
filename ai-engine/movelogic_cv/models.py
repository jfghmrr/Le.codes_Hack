"""Model adapters: RF-DETR Seg instance masks (Nano by default) and Depth Anything V2 metric indoor depth.

Weights come pre-fetched from MOVELOGIC_MODEL_DIR (see fetch_models.py); nothing is downloaded
while a scan is processed.
"""

from __future__ import annotations

import contextlib
import math
import os
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image

from .priors import COCO_TO_CATEGORY


def model_dir() -> Path:
    return Path(os.environ.get("MOVELOGIC_MODEL_DIR", Path.home() / ".cache" / "movelogic-models")).expanduser()


DEFAULT_SEG_THRESHOLD = 0.35
DEFAULT_DEDUP_IOU = 0.6


@dataclass(frozen=True)
class SegModelSpec:
    rfdetr_class: str  # class name in rfdetr 1.12.1
    weights: str  # file name under $RF_HOME (the name rfdetr itself uses for the checkpoint)
    resolution: int  # square input side of the rfdetr 1.12.1 config; predict() resizes to it
    block: int  # patch_size * num_windows: any other input side must be a multiple of it
    threshold: float = DEFAULT_SEG_THRESHOLD  # operating point used when MOVELOGIC_SEG_THRESHOLD is unset


# RF-DETR Seg variants that may be selected with MOVELOGIC_SEG_MODEL. Only the nano checkpoint ships in the
# production image; the others are fetched for experiments (see models.json for URL, size, checksum, licence).
# XLarge/2XLarge are left out: their licence wording differs between rfdetr's README and FAQ (models.json).
SEG_MODELS: dict[str, SegModelSpec] = {
    "rf-detr-seg-nano": SegModelSpec("RFDETRSegNano", "rf-detr-seg-nano.pt", 312, 12),
    "rf-detr-seg-small": SegModelSpec("RFDETRSegSmall", "rf-detr-seg-small.pt", 384, 24),
    "rf-detr-seg-medium": SegModelSpec("RFDETRSegMedium", "rf-detr-seg-medium.pt", 432, 24),
    "rf-detr-seg-large": SegModelSpec("RFDETRSegLarge", "rf-detr-seg-large.pt", 504, 24),
}
DEFAULT_SEG_MODEL = "rf-detr-seg-nano"
DEVICE_CHOICES = ("cpu", "cuda", "auto")
# Inference precisions the benchmark compares. fp32 is production; fp16/bf16 cast an rfdetr inference snapshot
# (weights and activations), amp-* run the fp32 weights under torch.autocast.
PRECISIONS = ("fp32", "fp16", "bf16", "amp-fp16", "amp-bf16")


@dataclass(frozen=True)
class WorkerConfig:
    device: str  # requested: cpu | cuda | auto
    seg_model: str
    seg_threshold: float


def config_from_env(env: dict | None = None) -> WorkerConfig:
    """Worker model settings. Unset variables keep the production behaviour (Seg Nano, 0.35, CPU).
    Without MOVELOGIC_SEG_THRESHOLD the selected model's own registry threshold applies."""
    env = os.environ if env is None else env
    device = (env.get("MOVELOGIC_DEVICE") or "cpu").strip().lower()
    if device not in DEVICE_CHOICES:
        raise ValueError(f"MOVELOGIC_DEVICE must be one of {DEVICE_CHOICES}, got {device!r}")
    seg_model = (env.get("MOVELOGIC_SEG_MODEL") or DEFAULT_SEG_MODEL).strip()
    if seg_model not in SEG_MODELS:
        raise ValueError(f"MOVELOGIC_SEG_MODEL must be one of {sorted(SEG_MODELS)}, got {seg_model!r}")
    raw = (env.get("MOVELOGIC_SEG_THRESHOLD") or "").strip()
    threshold = float(raw) if raw else SEG_MODELS[seg_model].threshold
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


def suppress_duplicates(instances: list[Instance], iou: float | None = DEFAULT_DEDUP_IOU) -> list[Instance]:
    """One physical object sometimes gets two labels (an armchair as chair and couch): keep the best.
    Any class pair counts. `iou=None` keeps everything (score order)."""
    if iou is None:
        return sorted(instances, key=lambda i: -i.score)
    kept: list[Instance] = []
    for inst in sorted(instances, key=lambda i: -i.score):
        if all(_mask_iou(inst.mask, other.mask) < iou for other in kept):
            kept.append(inst)
    return kept


def to_instances(detections, dedup_iou: float | None = DEFAULT_DEDUP_IOU) -> list[Instance]:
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
    return suppress_duplicates(found, dedup_iou)


TTA_FLOOR = 0.05  # per-view score floor under flip test-time augmentation


def _box_overlap(a, b) -> bool:
    return min(a[2], b[2]) > max(a[0], b[0]) and min(a[3], b[3]) > max(a[1], b[1])


def flip_instances(instances: list[Instance], width: int) -> list[Instance]:
    """Detections made on a horizontally mirrored image, mapped back to the original frame."""
    return [Instance(i.category, i.score, (width - i.box[2], i.box[1], width - i.box[0], i.box[3]),
                     np.ascontiguousarray(i.mask[:, ::-1])) for i in instances]


def fuse_flip(direct: list[Instance], mirrored: list[Instance], iou: float = 0.5) -> list[Instance]:
    """Horizontal-flip test-time augmentation: `mirrored` is already mapped back with flip_instances.

    Same-class pairs with mask IoU >= iou are one object (one-to-one, maximum total IoU): the score is the mean of
    the two and the mask and box come from the higher-scored view. An object seen in one view only keeps half its
    score, the mean with 0 for the view that missed it. Returned in score order, not thresholded or deduplicated.
    """
    from scipy.optimize import linear_sum_assignment

    fused: list[Instance] = []
    for category in {i.category for i in direct + mirrored}:
        a = [i for i in direct if i.category == category]
        b = [i for i in mirrored if i.category == category]
        pairs: list[tuple[int, int]] = []
        if a and b:
            iou_matrix = np.zeros((len(a), len(b)))
            for r, x in enumerate(a):
                for c, y in enumerate(b):
                    if _box_overlap(x.box, y.box):
                        iou_matrix[r, c] = _mask_iou(x.mask, y.mask)
            rows, cols = linear_sum_assignment(np.where(iou_matrix >= iou, iou_matrix, 0.0), maximize=True)
            pairs = [(r, c) for r, c in zip(rows, cols) if iou_matrix[r, c] >= iou]
        used_a = {r for r, _ in pairs}
        used_b = {c for _, c in pairs}
        for r, c in pairs:
            best = a[r] if a[r].score >= b[c].score else b[c]
            fused.append(Instance(category, (a[r].score + b[c].score) / 2, best.box, best.mask))
        fused.extend(Instance(category, x.score / 2, x.box, x.mask)
                     for k, x in enumerate(a) if k not in used_a)
        fused.extend(Instance(category, y.score / 2, y.box, y.mask)
                     for k, y in enumerate(b) if k not in used_b)
    return sorted(fused, key=lambda i: -i.score)


def _autocast_dtype(precision: str):
    import torch

    return {"amp-fp16": torch.float16, "amp-bf16": torch.bfloat16}.get(precision)


def _check_precision(precision: str, device: str) -> None:
    if precision not in PRECISIONS:
        raise ValueError(f"precision must be one of {PRECISIONS}, got {precision!r}")
    if precision != "fp32" and not device.startswith("cuda"):
        raise ValueError(f"precision {precision} is only measured on CUDA; use fp32 on {device}")


class Segmenter:
    """RF-DETR Seg with the worker's postprocessing. Defaults are the production behaviour (fp32 eager model,
    no antialias in the resize, cross-class duplicate suppression at mask IoU 0.6)."""

    def __init__(self, threshold: float = DEFAULT_SEG_THRESHOLD, device: str = "cpu", model: str = DEFAULT_SEG_MODEL,
                 *, precision: str = "fp32", dedup_iou: float | None = DEFAULT_DEDUP_IOU, antialias: bool = False,
                 resolution: int | None = None, tta: bool = False):
        if model not in SEG_MODELS:
            raise ValueError(f"unknown segmentation model {model!r}")
        _check_precision(precision, device)
        if dedup_iou is not None and not 0.0 < dedup_iou <= 1.0:
            raise ValueError(f"dedup_iou must be in (0, 1] or None, got {dedup_iou!r}")
        spec = SEG_MODELS[model]
        if resolution is not None and (resolution <= 0 or resolution % spec.block):
            raise ValueError(f"resolution {resolution} is not a positive multiple of {spec.block} for {model}")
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
        self.version = f"rfdetr {_package_version('rfdetr')}"
        self.precision = precision
        self.dedup_iou = dedup_iou
        self.antialias = antialias
        self.resolution = resolution or spec.resolution
        self.tta = tta
        self._shape = None if resolution is None else (resolution, resolution)
        self._predictor = self.model
        if precision in ("fp16", "bf16"):
            import torch

            # an inference-only snapshot cast to the half dtype; the eager source model stays fp32
            self._predictor = self.model.inference(compile=False, dtype=getattr(torch, {"fp16": "float16",
                                                                                         "bf16": "bfloat16"}[precision]))

    def _predict(self, images, threshold: float | None = None):
        amp = _autocast_dtype(self.precision)
        if amp is None:
            context = contextlib.nullcontext()
        else:
            import torch

            context = torch.autocast(device_type="cuda", dtype=amp)
        with context:
            return self._predictor.predict(images, threshold=self.threshold if threshold is None else threshold,
                                           shape=self._shape, antialias=self.antialias)

    def _tta(self, images: list[Image.Image]) -> list[list[Instance]]:
        """Each image and its mirror in one forward pass, fused by fuse_flip, then threshold and suppression."""
        floor = min(TTA_FLOOR, self.threshold)
        views = [v for im in images for v in (im, im.transpose(Image.Transpose.FLIP_LEFT_RIGHT))]
        out = self._predict(views, floor)
        results = []
        for k, image in enumerate(images):
            direct = to_instances(out[2 * k], None)
            mirrored = flip_instances(to_instances(out[2 * k + 1], None), image.width)
            kept = [i for i in fuse_flip(direct, mirrored) if i.score >= self.threshold]
            results.append(suppress_duplicates(kept, self.dedup_iou))
        return results

    def __call__(self, image: Image.Image) -> list[Instance]:
        if self.tta:
            return self._tta([image])[0]
        return to_instances(self._predict(image), self.dedup_iou)

    def batch(self, images: list[Image.Image]) -> list[list[Instance]]:
        """Several frames in one forward pass; each result equals what __call__ gives up to float rounding."""
        if not images:
            return []
        if self.tta:
            return self._tta(list(images))
        out = self._predict(list(images))
        return [to_instances(d, self.dedup_iou) for d in out]


def _package_version(name: str) -> str:
    from importlib.metadata import PackageNotFoundError, version

    try:
        return version(name)
    except PackageNotFoundError:
        return "unknown"


class DepthEstimator:
    name = "depth-anything-v2-metric-indoor-small"
    revision = "8078d68a9c75a972131914f6afd0c1723be0da7f"

    def __init__(self, device: str = "cpu", *, precision: str = "fp32"):
        _check_precision(precision, device)
        path = model_dir() / "depth-anything-v2-metric-indoor-small"
        if not (path / "model.safetensors").is_file():
            raise FileNotFoundError(f"missing {path}; run fetch_models.py")
        import torch
        from transformers import AutoImageProcessor, AutoModelForDepthEstimation

        self.processor = AutoImageProcessor.from_pretrained(path)
        self.model = AutoModelForDepthEstimation.from_pretrained(path).to(device).eval()
        self.dtype = {"fp16": torch.float16, "bf16": torch.bfloat16}.get(precision, torch.float32)
        if self.dtype != torch.float32:
            self.model = self.model.to(self.dtype)
        self.precision = precision
        self.device = device
        self.device_label = device_label(device)
        self.max_depth = float(getattr(self.model.config, "max_depth", 20.0) or 20.0)

    def __call__(self, image: Image.Image, size: tuple[int, int]) -> np.ndarray:
        """Planar depth in metres (a model estimate, not a measurement), resized to `size` (w, h)."""
        import torch

        inputs = self.processor(images=image, return_tensors="pt").to(self.device)
        if self.dtype != torch.float32:
            inputs["pixel_values"] = inputs["pixel_values"].to(self.dtype)
        amp = _autocast_dtype(self.precision)
        context = torch.autocast(device_type="cuda", dtype=amp) if amp is not None else contextlib.nullcontext()
        with torch.inference_mode(), context:
            outputs = self.model(**inputs)
        outputs.predicted_depth = outputs.predicted_depth.float()  # resize and later geometry stay in fp32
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
