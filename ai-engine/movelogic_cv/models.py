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
# Thresholds other than Nano's come from the stage C rule on the COCO indoor-4 val split (bench/README.md); Nano keeps
# the production 0.35 (the rule's 0.36 was 0.0008 F1 better, which is not a reason to move production).
SEG_MODELS: dict[str, SegModelSpec] = {
    "rf-detr-seg-nano": SegModelSpec("RFDETRSegNano", "rf-detr-seg-nano.pt", 312, 12, 0.35),
    "rf-detr-seg-small": SegModelSpec("RFDETRSegSmall", "rf-detr-seg-small.pt", 384, 24, 0.36),
    "rf-detr-seg-medium": SegModelSpec("RFDETRSegMedium", "rf-detr-seg-medium.pt", 432, 24, 0.35),
    "rf-detr-seg-large": SegModelSpec("RFDETRSegLarge", "rf-detr-seg-large.pt", 504, 24, 0.33),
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
    # Extended pass only (MOVELOGIC_EXTENDED_CATEGORIES=1, categories.py): `category` is then a SceneDocument
    # canonical category, `subtype` the semantic subtype and `label` the detector label. The v2 pass leaves them unset.
    subtype: str | None = None
    label: str | None = None
    detector: str | None = None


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


def to_instances(detections, dedup_iou: float | None = DEFAULT_DEDUP_IOU,
                 class_map: dict[str, str] | None = None) -> list[Instance]:
    """rfdetr/supervision Detections → contract categories. Mapping is by the class name the model reports,
    never by class index; classes outside the map (default: the four v2 categories) and tiny masks are dropped,
    then duplicates. A benchmark may pass a wider `class_map` (detector name → label); the worker never does."""
    if detections.mask is None:
        raise RuntimeError("segmentation model returned no masks")
    mapping = COCO_TO_CATEGORY if class_map is None else class_map
    names = detections.data.get("class_name")
    found = []
    for i in range(len(detections)):
        name = str(names[i]) if names is not None else ""
        category = mapping.get(name)
        mask = np.asarray(detections.mask[i], dtype=bool)
        if category is None or mask.sum() < 64:
            continue
        found.append(Instance(category, float(detections.confidence[i]),
                              tuple(float(v) for v in detections.xyxy[i]), mask))
    return suppress_duplicates(found, dedup_iou)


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
                 resolution: int | None = None, class_map: dict[str, str] | None = None):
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
        self.class_map = class_map
        self.resolution = resolution or spec.resolution
        self._shape = None if resolution is None else (resolution, resolution)
        self._predictor = self.model
        if precision in ("fp16", "bf16"):
            import torch

            # an inference-only snapshot cast to the half dtype; the eager source model stays fp32
            self._predictor = self.model.inference(compile=False, dtype=getattr(torch, {"fp16": "float16",
                                                                                         "bf16": "bfloat16"}[precision]))

    def _predict(self, images):
        amp = _autocast_dtype(self.precision)
        if amp is None:
            context = contextlib.nullcontext()
        else:
            import torch

            context = torch.autocast(device_type="cuda", dtype=amp)
        with context:
            return self._predictor.predict(images, threshold=self.threshold, shape=self._shape,
                                           antialias=self.antialias)

    def __call__(self, image: Image.Image) -> list[Instance]:
        return to_instances(self._predict(image), self.dedup_iou, self.class_map)

    def detect(self, image: Image.Image, extra_map: dict[str, str] | None = None) -> tuple[list[Instance],
                                                                                         list[Instance]]:
        """One forward pass for the v2 instances (exactly what __call__ returns) and, with `extra_map` (detector class
        name -> extended label), the instances of those extra classes at the same threshold. Extra instances that
        overlap a v2 instance (mask IoU >= dedup) are dropped there, so the v2 result never changes."""
        detections = self._predict(image)
        legacy = to_instances(detections, self.dedup_iou, self.class_map)
        if not extra_map:
            return legacy, []
        extra = to_instances(detections, self.dedup_iou, extra_map)
        iou = self.dedup_iou if self.dedup_iou is not None else DEFAULT_DEDUP_IOU
        return legacy, [e for e in extra if all(_mask_iou(e.mask, v.mask) < iou for v in legacy)]

    def batch(self, images: list[Image.Image]) -> list[list[Instance]]:
        """Several frames in one forward pass; each result equals what __call__ gives up to float rounding."""
        if not images:
            return []
        out = self._predict(list(images))
        return [to_instances(d, self.dedup_iou, self.class_map) for d in out]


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


# ---- open-vocabulary detection and box-prompted masks (stage E, experimental) -----------------------------------
# Neither is in the production image. Licences, URLs and checksums are in models.json; evaluation in
# bench/results/extended-categories-*.md.
OPEN_VOCAB_MODELS = ("owlv2-base-patch16-ensemble", "grounding-dino-tiny")
BOX_MASK_MODEL = "sam2.1-hiera-tiny"


@dataclass
class Detection:
    """A box from an open-vocabulary detector: `label` is the key of the prompt group that scored highest."""
    label: str
    score: float
    box: tuple[float, float, float, float]  # xyxy pixels on the input image


def _box_iou_xyxy(a, b) -> float:
    iw = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    ih = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = iw * ih
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def nms_per_label(dets: list[Detection], iou: float | None) -> list[Detection]:
    """Greedy per-label NMS on boxes, highest score first; `iou=None` keeps everything (score order)."""
    ordered = sorted(dets, key=lambda d: -d.score)
    if iou is None:
        return ordered
    kept: list[Detection] = []
    for d in ordered:
        if all(k.label != d.label or _box_iou_xyxy(k.box, d.box) < iou for k in kept):
            kept.append(d)
    return kept


def label_scores(query_scores: np.ndarray, groups: list[list[int]]) -> tuple[np.ndarray, np.ndarray]:
    """Per box: the best label (prompt group) and its score, a group scoring as its best prompt.
    query_scores: (boxes, prompts) probabilities; groups: prompt indices per label. Returns (label index, score)."""
    per_label = np.stack([query_scores[:, g].max(axis=1) for g in groups], axis=1)
    best = per_label.argmax(axis=1)
    return best, per_label[np.arange(len(best)), best]


def phrase_token_groups(offsets: list[tuple[int, int]], spans: list[tuple[int, int]]) -> list[list[int]]:
    """Grounding DINO: the token positions whose character offsets fall inside each phrase span."""
    return [[t for t, (a, b) in enumerate(offsets) if b > a and a >= lo and b <= hi] for lo, hi in spans]


def owlv2_boxes_to_image(boxes_cxcywh: np.ndarray, width: int, height: int) -> np.ndarray:
    """OWLv2 predicts boxes normalised to the square the image was padded to (bottom/right), so the scale is
    the longer side, not (w, h). Returns xyxy pixels clipped to the image."""
    side = float(max(width, height))
    cx, cy, w, h = (boxes_cxcywh[:, i] * side for i in range(4))
    xyxy = np.stack([cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2], axis=1)
    xyxy[:, [0, 2]] = xyxy[:, [0, 2]].clip(0, width)
    xyxy[:, [1, 3]] = xyxy[:, [1, 3]].clip(0, height)
    return xyxy


class OpenVocabDetector:
    """OWLv2 base (ensemble) or Grounding DINO tiny through transformers, with prompt groups:
    {label: [prompt, ...]}; a box takes the label whose best prompt scores highest."""

    def __init__(self, model: str, prompts: dict[str, list[str]], device: str = "cpu", threshold: float = 0.1,
                 max_dets: int = 100, nms_iou: float | None = 0.5):
        if model not in OPEN_VOCAB_MODELS:
            raise ValueError(f"open-vocabulary model must be one of {OPEN_VOCAB_MODELS}, got {model!r}")
        if not prompts or any(not v for v in prompts.values()):
            raise ValueError("every label needs at least one prompt")
        path = model_dir() / model
        if not (path / "model.safetensors").is_file():
            raise FileNotFoundError(f"missing {path}; run fetch_models.py --only {model}")
        import torch

        self.name, self.device, self.threshold, self.max_dets, self.nms_iou = model, device, threshold, max_dets, nms_iou
        self.labels = list(prompts)
        self.prompts = [p for label in self.labels for p in prompts[label]]
        starts = np.cumsum([0] + [len(prompts[label]) for label in self.labels])
        self.groups = [list(range(starts[i], starts[i + 1])) for i in range(len(self.labels))]
        self.device_label = device_label(device)
        if model.startswith("owlv2"):
            from transformers import Owlv2ForObjectDetection, Owlv2Processor

            self.processor = Owlv2Processor.from_pretrained(path)
            self.model = Owlv2ForObjectDetection.from_pretrained(path).to(device).eval()
        else:
            from transformers import AutoModelForZeroShotObjectDetection, AutoProcessor

            self.processor = AutoProcessor.from_pretrained(path)
            self.model = AutoModelForZeroShotObjectDetection.from_pretrained(path).to(device).eval()
            # one caption "p1. p2. ..."; each prompt is a phrase, scored by its best token
            self.caption, spans, pos = "", [], 0
            for prompt in self.prompts:
                spans.append((pos, pos + len(prompt)))
                self.caption += prompt + ". "
                pos = len(self.caption)
            self.caption = self.caption.strip()
            enc = self.processor.tokenizer(self.caption, return_offsets_mapping=True)
            self.token_groups = phrase_token_groups([tuple(o) for o in enc["offset_mapping"]], spans)
            if any(not g for g in self.token_groups):
                raise ValueError("a prompt maps to no tokens")
        self._torch = torch

    def __call__(self, image: Image.Image) -> list[Detection]:
        torch = self._torch
        w, h = image.size
        with torch.inference_mode():
            if self.name.startswith("owlv2"):
                inputs = self.processor(text=[self.prompts], images=image, return_tensors="pt").to(self.device)
                out = self.model(**inputs)
                scores = torch.sigmoid(out.logits[0]).float().cpu().numpy()  # (boxes, prompts)
                boxes = owlv2_boxes_to_image(out.pred_boxes[0].float().cpu().numpy(), w, h)
            else:
                inputs = self.processor(images=image, text=self.caption, return_tensors="pt").to(self.device)
                out = self.model(**inputs)
                token_scores = torch.sigmoid(out.logits[0]).float().cpu().numpy()  # (queries, tokens)
                scores = np.stack([token_scores[:, g].max(axis=1) for g in self.token_groups], axis=1)
                cx, cy, bw, bh = (out.pred_boxes[0].float().cpu().numpy()[:, i] for i in range(4))
                boxes = np.stack([(cx - bw / 2) * w, (cy - bh / 2) * h, (cx + bw / 2) * w, (cy + bh / 2) * h], axis=1)
                boxes[:, [0, 2]] = boxes[:, [0, 2]].clip(0, w)
                boxes[:, [1, 3]] = boxes[:, [1, 3]].clip(0, h)
        best, score = label_scores(scores, self.groups)
        keep = np.flatnonzero(score >= self.threshold)
        dets = [Detection(self.labels[best[i]], float(score[i]), tuple(float(v) for v in boxes[i])) for i in keep
                if boxes[i][2] - boxes[i][0] >= 2 and boxes[i][3] - boxes[i][1] >= 2]
        return nms_per_label(dets, self.nms_iou)[: self.max_dets]


class BoxMasker:
    """SAM 2.1 hiera-tiny: one mask per box prompt (single-mask output), boolean at the image size. The image is
    encoded once; boxes go through the mask decoder `chunk` at a time, which bounds VRAM (all boxes in one call
    reserved 23 GiB on a busy LVIS image in stage E)."""

    def __init__(self, device: str = "cpu", chunk: int = 16):
        if chunk < 1:
            raise ValueError("chunk must be >= 1")
        self.chunk = chunk
        path = model_dir() / BOX_MASK_MODEL
        if not (path / "model.safetensors").is_file():
            raise FileNotFoundError(f"missing {path}; run fetch_models.py --only {BOX_MASK_MODEL}")
        import torch
        from transformers import Sam2Model, Sam2Processor

        self.processor = Sam2Processor.from_pretrained(path)
        self.model = Sam2Model.from_pretrained(path).to(device).eval()
        self.device = device
        self._torch = torch

    def __call__(self, image: Image.Image, boxes: list[tuple[float, float, float, float]]) -> list[np.ndarray]:
        if not boxes:
            return []
        torch = self._torch
        inputs = self.processor(images=image, input_boxes=[[list(map(float, b)) for b in boxes]],
                                return_tensors="pt").to(self.device)
        out: list[np.ndarray] = []
        with torch.inference_mode():
            embeddings = self.model.get_image_embeddings(inputs["pixel_values"])
            for start in range(0, len(boxes), self.chunk):
                pred = self.model(image_embeddings=embeddings, input_boxes=inputs["input_boxes"][:, start:start + self.chunk],
                                  multimask_output=False).pred_masks
                masks = self.processor.post_process_masks(pred.cpu(), inputs["original_sizes"].cpu())[0]
                out.extend(np.asarray(m[0], dtype=bool) for m in masks)
        return out


class ExtendedDetector:
    """The extended pass (MOVELOGIC_EXTENDED_CATEGORIES=1), run after the v2 pass on the same image.

    Inputs: the v2 instances and the extra RF-DETR instances from Segmenter.detect. When categories.py emits
    open-vocabulary classes, an OpenVocabDetector proposes boxes and a BoxMasker masks them. Output:
    - new instances: `category` = canonical SceneDocument category, `subtype`, `label`, `detector`; one that overlaps
      a v2 instance or a higher-scored new instance (mask IoU >= `dedup_iou`) is not new;
    - refinements: (index into the v2 list, Instance) when such an overlapping detection's rule may refine that v2
      category (an armchair over a v2 chair or sofa, a desk or coffee table over a v2 table). The Instance keeps
      the v2 mask and box and carries the finer canonical category, subtype and the refining score.
    The v2 instances themselves are never modified."""

    def __init__(self, rules=None, open_vocab: "OpenVocabDetector | None" = None, masker: "BoxMasker | None" = None,
                 dedup_iou: float = DEFAULT_DEDUP_IOU):
        from .categories import emitted_rules

        self.rules = {r.label: r for r in (emitted_rules() if rules is None else rules)}
        self.open_vocab = open_vocab
        self.masker = masker
        self.dedup_iou = dedup_iou
        ov = [r for r in self.rules.values() if r.detector in OPEN_VOCAB_MODELS]
        if ov and (open_vocab is None or masker is None):
            raise ValueError("open-vocabulary rules need an OpenVocabDetector and a BoxMasker")
        if open_vocab is not None and any(r.detector != open_vocab.name for r in ov):
            raise ValueError("open-vocabulary rules name a different detector")

    @classmethod
    def from_rules(cls, device: str = "cpu") -> "ExtendedDetector":
        """The configuration stage E evaluated: categories.py rules, OWLv2 with its prompt set and SAM 2.1 masks
        (both loaded only when an open-vocabulary rule is emitted). Missing weights raise FileNotFoundError."""
        from .categories import OPEN_VOCAB_MODEL, OPEN_VOCAB_NMS_IOU, OPEN_VOCAB_PROMPTS, emitted_rules

        rules = emitted_rules()
        ov = [r for r in rules if r.detector == OPEN_VOCAB_MODEL]
        if not ov:
            return cls(rules)
        detector = OpenVocabDetector(OPEN_VOCAB_MODEL, OPEN_VOCAB_PROMPTS, device=device,
                                     threshold=min(r.threshold for r in ov), max_dets=300, nms_iou=OPEN_VOCAB_NMS_IOU)
        return cls(rules, detector, BoxMasker(device=device))

    def _canonical(self, inst: Instance, detector: str) -> Instance | None:
        rule = self.rules.get(inst.category)
        if rule is None or rule.detector != detector or inst.score < rule.threshold:
            return None
        return Instance(rule.canonical, inst.score, inst.box, inst.mask, subtype=rule.subtype, label=rule.label,
                        detector=detector)

    def proposals(self, image: Image.Image, rfdetr_extra: list[Instance]) -> list[Instance]:
        """Canonical instances from both detectors, before any overlap handling."""
        found = [c for c in (self._canonical(i, "rf-detr-seg") for i in rfdetr_extra) if c is not None]
        if self.open_vocab is not None:
            boxes = [d for d in self.open_vocab(image) if d.label in self.rules
                     and self.rules[d.label].detector == self.open_vocab.name and d.score >= self.rules[d.label].threshold]
            for d, mask in zip(boxes, self.masker(image, [d.box for d in boxes])):
                if mask.sum() >= 64:
                    found.append(self._canonical(Instance(d.label, d.score, d.box, mask), self.open_vocab.name))
        return found

    def __call__(self, image: Image.Image, legacy: list[Instance],
                 rfdetr_extra: list[Instance]) -> tuple[list[Instance], list[tuple[int, Instance]]]:
        return self.resolve(legacy, self.proposals(image, rfdetr_extra))

    def resolve(self, legacy: list[Instance], found: list[Instance]) -> tuple[list[Instance], list[tuple[int, Instance]]]:
        new: list[Instance] = []
        refined: dict[int, Instance] = {}
        for inst in sorted(found, key=lambda i: -i.score):
            overlaps = [(_mask_iou(inst.mask, v.mask), k) for k, v in enumerate(legacy)]
            best_iou, best = max(overlaps, default=(0.0, -1))
            if best_iou >= self.dedup_iou:
                if legacy[best].category in self.rules[inst.label].refines and best not in refined:
                    v = legacy[best]
                    refined[best] = Instance(inst.category, inst.score, v.box, v.mask, subtype=inst.subtype,
                                             label=inst.label, detector=inst.detector)
                continue
            if all(_mask_iou(inst.mask, other.mask) < self.dedup_iou for other in new):
                new.append(inst)
        return new, sorted(refined.items())
