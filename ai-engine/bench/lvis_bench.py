"""LVIS v1 val benchmark for extended furniture categories (stage E).

Single COCO 2017 photos with LVIS v1 labels, evaluated per class. It says nothing about rooms, multi-view fusion
or geometry. LVIS is federated: a class is evaluated only on images where it is verified (it has annotations, or
it is in the image's neg_category_ids); there, an unmatched detection counts as a false positive unless the class
is in not_exhaustive_category_ids, where it is ignored (as in the LVIS evaluation).

    # frozen manifest (downloads the train2017 images it needs from images.cocodataset.org; nothing enters Git)
    python -I bench/lvis_bench.py manifest --lvis LVIS_DIR/lvis_v1_val.json --coco COCO_DIR
    # detections + evaluation on one split (val for prompts and thresholds, test once)
    python -I bench/lvis_bench.py run --lvis ... --coco ... --detector owlv2 --split val --out R.json --save-dets D.json
    python -I bench/lvis_bench.py eval D.json --lvis ... --split val --out R.json [--thresholds-from VAL.json]

COCO_DIR holds val2017/ and train2017/ (only the needed files). LVIS annotations are CC BY 4.0, the images keep
their Flickr licences: internal evaluation only.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))

import numpy as np  # noqa: E402

import coco_bench as cb  # noqa: E402

# LVIS v1 category name -> evaluation label. Names verified in lvis_v1_val.json (2026-11-28). LVIS v1 has no
# nightstand and no chest_of_drawers category; wardrobe exists but has no annotation in val (only negative images).
# "dresser" is WordNet dresser.n.05, defined as "a cabinet with shelves" (the kitchen dresser), so its annotations
# need not mean the chest of drawers the SceneDocument "dresser" is.
LVIS_LABELS = {
    "armchair": "armchair", "wardrobe": "wardrobe", "cabinet": "cabinet", "cupboard": "cupboard",
    "bookcase": "bookcase", "dresser": "dresser", "desk": "desk", "television_set": "television",
    "refrigerator": "refrigerator", "sofa": "sofa", "chair": "chair", "bed": "bed", "table": "table",
    "dining_table": "dining_table", "coffee_table": "coffee_table", "stool": "stool", "ottoman": "ottoman",
}
LABELS = list(LVIS_LABELS.values())
ABSENT_IN_LVIS = {"nightstand": "no LVIS v1 category", "chest_of_drawers": "no LVIS v1 category",
                  "other_furniture": "not a single LVIS category"}
SPLIT_SALT = cb.SPLIT_SALT  # same hash as the COCO indoor-4 split: a COCO val2017 image has the same split in both
DEFAULT_MANIFEST = HERE / "manifests" / "lvis-furniture-v1.jsonl"
MAX_DETS = 300  # per image, as in the LVIS evaluation
GRID = [round(0.02 + 0.01 * i, 2) for i in range(79)]  # operating-point thresholds 0.02..0.80

# Prompt sets for the open-vocabulary detectors, {label: [prompts]}. Extra labels without LVIS ground truth stay in
# the vocabulary because they compete for boxes in production too; their detections are not evaluated.
PROMPTS = {
    "v1": {**{label: [label.replace("_", " ")] for label in LABELS}, "nightstand": ["nightstand"]},
    "v2": {**{label: [label.replace("_", " ")] for label in LABELS},
           "television": ["television", "tv"], "bookcase": ["bookcase", "bookshelf"],
           "wardrobe": ["wardrobe", "armoire"], "cupboard": ["cupboard", "kitchen cabinet"],
           "dresser": ["dresser", "chest of drawers"], "armchair": ["armchair", "upholstered armchair"],
           "nightstand": ["nightstand", "bedside table"]},
    # stage E iteration on cabinet only (val): v1 with a cabinet synonym group
    "v3": {**{label: [label.replace("_", " ")] for label in LABELS}, "nightstand": ["nightstand"],
           "cabinet": ["cabinet", "kitchen cabinet", "storage cabinet"]},
}
# RF-DETR (COCO classes) -> evaluation label. "dining table" in COCO covers every table, so it is mapped to LVIS
# "table"; desk/coffee/dining tables then show up in the confusion counts. RF-DETR was trained on COCO train2017,
# so it is evaluated on the val2017 images only (--source val2017).
RFDETR_MAP = {"tv": "television", "refrigerator": "refrigerator", "couch": "sofa", "chair": "chair", "bed": "bed",
              "dining table": "table"}


def split_of(image_id: int) -> str:
    return cb.split_of(image_id)


# ---- manifest ---------------------------------------------------------------------------------------------
def lvis_index(lvis_json: dict) -> tuple[dict[int, str], dict[int, dict]]:
    """LVIS category id -> evaluation label (by name), and per-image {pos: {label: n}, neg: [...], nex: [...]}."""
    ids = {c["id"]: LVIS_LABELS[c["name"]] for c in lvis_json["categories"] if c["name"] in LVIS_LABELS}
    missing = set(LVIS_LABELS) - {c["name"] for c in lvis_json["categories"]}
    if missing:
        raise SystemExit(f"LVIS categories not found: {sorted(missing)}")
    info: dict[int, dict] = {}
    for im in lvis_json["images"]:
        info[im["id"]] = {"pos": {}, "neg": sorted(ids[c] for c in im["neg_category_ids"] if c in ids),
                          "nex": sorted(ids[c] for c in im["not_exhaustive_category_ids"] if c in ids)}
    for ann in lvis_json["annotations"]:
        if ann["category_id"] in ids:
            pos = info[ann["image_id"]]["pos"]
            pos[ids[ann["category_id"]]] = pos.get(ids[ann["category_id"]], 0) + 1
    return ids, info


def build_manifest(lvis_path: Path, coco_dir: Path, out: Path, workers: int = 16) -> None:
    import requests

    data = json.loads(lvis_path.read_text())
    _, info = lvis_index(data)
    chosen = [im for im in sorted(data["images"], key=lambda im: im["id"])
              if info[im["id"]]["pos"] or info[im["id"]]["neg"]]

    def local(im) -> Path:
        source, name = im["coco_url"].split("/")[-2:]
        return coco_dir / source / name

    def fetch(im) -> None:
        path = local(im)
        if path.is_file():
            return
        path.parent.mkdir(parents=True, exist_ok=True)
        for attempt in range(5):
            try:
                r = requests.get(im["coco_url"], timeout=(10, 60))
                r.raise_for_status()
                tmp = path.with_suffix(".part")
                tmp.write_bytes(r.content)
                tmp.replace(path)
                return
            except (requests.RequestException, OSError):
                time.sleep(2 + 2 * attempt)
        raise SystemExit(f"could not download {im['coco_url']}")

    with ThreadPoolExecutor(workers) as pool:
        list(pool.map(fetch, chosen))
    rows = []
    for im in chosen:
        source, name = im["coco_url"].split("/")[-2:]
        rows.append({"image_id": im["id"], "path": f"{source}/{name}", "source": source,
                     "sha256": cb.sha256_file(local(im)), "split": split_of(im["id"]), "width": im["width"],
                     "height": im["height"], **{k: info[im["id"]][k] for k in ("pos", "neg", "nex")}})
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("".join(json.dumps(r, sort_keys=True) + "\n" for r in rows))
    print(json.dumps(manifest_stats(rows), indent=1))
    print(f"{out}: {len(rows)} images, sha256 {cb.sha256_file(out)}")


def manifest_stats(rows: list[dict]) -> dict:
    out = {}
    for split in ("val", "test"):
        sub = [r for r in rows if r["split"] == split]
        out[split] = {"images": len(sub), "val2017_images": sum(r["source"] == "val2017" for r in sub),
                      "per_label": {label: {"instances": sum(r["pos"].get(label, 0) for r in sub),
                                            "pos_images": sum(label in r["pos"] for r in sub),
                                            "neg_images": sum(label in r["neg"] for r in sub)} for label in LABELS}}
    return out


def load_manifest(path: Path, split: str, source: str = "all") -> list[dict]:
    rows = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
    rows = rows if split == "all" else [r for r in rows if r["split"] == split]
    return rows if source == "all" else [r for r in rows if r["source"] == source]


def load_ground_truth(lvis_path: Path, rows: list[dict]) -> dict[int, list[dict]]:
    """Per image: [{"label", "bbox" (xywh), "rle"}] for the evaluation labels."""
    from pycocotools import mask as mask_utils

    data = json.loads(lvis_path.read_text())
    ids, _ = lvis_index(data)
    size = {r["image_id"]: (r["height"], r["width"]) for r in rows}
    gts: dict[int, list[dict]] = {r["image_id"]: [] for r in rows}
    for ann in data["annotations"]:
        if ann["image_id"] in gts and ann["category_id"] in ids:
            h, w = size[ann["image_id"]]
            rle = mask_utils.merge(mask_utils.frPyObjects(ann["segmentation"], h, w))
            gts[ann["image_id"]].append({"label": ids[ann["category_id"]], "bbox": ann["bbox"], "rle": rle})
    return gts


# ---- federated evaluation -----------------------------------------------------------------------------------
def greedy_match(iou: np.ndarray, threshold: float) -> list[int]:
    """COCO-style matching: detections in score order (rows), each takes the unmatched ground truth with the highest
    IoU >= threshold. Returns the matched column per row, -1 if none."""
    taken: set[int] = set()
    out = []
    for d in range(iou.shape[0]):
        best, best_iou = -1, min(threshold, 1 - 1e-10)
        for g in range(iou.shape[1]):
            if g not in taken and iou[d, g] >= best_iou:
                best, best_iou = g, iou[d, g]
        if best >= 0:
            taken.add(best)
        out.append(best)
    return out


def average_precision(scores: np.ndarray, tp: np.ndarray, npos: int) -> float | None:
    """101-point interpolated AP (COCOeval) of non-ignored detections; None without ground truth."""
    if npos == 0:
        return None
    if len(scores) == 0:
        return 0.0
    order = np.argsort(-scores, kind="mergesort")
    tp = tp[order].astype(float)
    tps, fps = np.cumsum(tp), np.cumsum(1 - tp)
    recall = tps / npos
    precision = tps / np.maximum(tps + fps, np.spacing(1))
    for i in range(len(precision) - 1, 0, -1):
        precision[i - 1] = max(precision[i - 1], precision[i])
    idx = np.searchsorted(recall, np.linspace(0, 1, 101), side="left")
    return float(np.mean([precision[i] if i < len(precision) else 0.0 for i in idx]))


def _iou(dets: list[dict], gts: list[dict], kind: str) -> np.ndarray:
    from pycocotools import mask as mask_utils

    if not dets or not gts:
        return np.zeros((len(dets), len(gts)))
    if kind == "bbox":
        a, b = [d["bbox"] for d in dets], [g["bbox"] for g in gts]
    else:
        a, b = [d["rle"] for d in dets], [g["rle"] for g in gts]
    return np.asarray(mask_utils.iou(a, b, [0] * len(gts))).reshape(len(dets), len(gts))


def evaluate_label(label: str, rows: list[dict], gts: dict, dets: dict, kind: str = "bbox") -> dict:
    """Federated per-class evaluation. rows: manifest rows; gts/dets: per image lists ({"label", "bbox", "rle"}
    and {"label", "score", "bbox", "rle"}). Returns support, AP (IoU .50:.95), AP50 and, at IoU 0.5, the score,
    tp flag and ignored flag of every detection plus the confusion target of every false positive."""
    verified = [r for r in rows if label in r["pos"] or label in r["neg"]]
    npos = sum(1 for r in verified for g in gts[r["image_id"]] if g["label"] == label)
    thresholds = [round(0.5 + 0.05 * i, 2) for i in range(10)]
    per_t = {t: ([], []) for t in thresholds}  # scores, tp (ignored dropped)
    at50 = {"score": [], "tp": [], "confused_with": []}
    for r in verified:
        mine = sorted((d for d in dets.get(r["image_id"], []) if d["label"] == label and (kind == "bbox" or "rle" in d)),
                      key=lambda d: -d["score"])
        g = [x for x in gts[r["image_id"]] if x["label"] == label]
        others = [x for x in gts[r["image_id"]] if x["label"] != label]
        iou = _iou(mine, g, kind)
        not_exhaustive = label in r["nex"]
        for t in thresholds:
            match = greedy_match(iou, t)
            for d, m in zip(mine, match):
                if m < 0 and not_exhaustive:
                    continue
                per_t[t][0].append(d["score"])
                per_t[t][1].append(m >= 0)
                if t == 0.5:
                    at50["score"].append(d["score"])
                    at50["tp"].append(m >= 0)
                    confused = None
                    if m < 0 and others:
                        o = _iou([d], others, kind)[0]
                        if o.max() >= 0.5:
                            confused = others[int(o.argmax())]["label"]
                    at50["confused_with"].append(confused)
    aps = [average_precision(np.asarray(per_t[t][0]), np.asarray(per_t[t][1], dtype=bool), npos) for t in thresholds]
    return {"support": npos, "images": len(verified), "pos_images": sum(label in r["pos"] for r in verified),
            "AP": None if aps[0] is None else cb._r(np.mean(aps)), "AP50": cb._r(aps[0]), "at50": at50}


def operating_point(at50: dict, npos: int, threshold: float) -> dict:
    """Precision/recall/F1 at IoU 0.5 of the detections with score >= threshold. Greedy matching in score order
    makes this equal to matching only those detections. `agnostic_precision` also counts false positives that cover
    a ground truth of another evaluated label (a real piece of furniture, wrong class)."""
    s = np.asarray(at50["score"])
    keep = s >= threshold
    tp = int(np.asarray(at50["tp"], dtype=bool)[keep].sum())
    n = int(keep.sum())
    confused: dict[str, int] = {}
    for k, c in zip(keep, at50["confused_with"]):
        if k and c is not None:
            confused[c] = confused.get(c, 0) + 1
    p = tp / n if n else None
    r = tp / npos if npos else None
    f1 = 2 * p * r / (p + r) if p and r else (0.0 if p is not None and r is not None else None)
    return {"threshold": threshold, "tp": tp, "fp": n - tp, "fn": npos - tp, "precision": cb._r(p), "recall": cb._r(r),
            "f1": cb._r(f1), "confused_with": confused,
            "agnostic_precision": cb._r((tp + sum(confused.values())) / n) if n else None}


def best_threshold(at50: dict, npos: int, grid=GRID) -> float | None:
    """Val rule (fixed before any detector ran): the grid threshold with the highest F1; ties go to the higher one."""
    best = None
    for t in grid:
        op = operating_point(at50, npos, t)
        if op["f1"] is not None and op["f1"] > 0 and (best is None or op["f1"] >= best[0]):
            best = (op["f1"], t)
    return None if best is None else best[1]


# Decision rule (fixed 2026-11-28 18:05 MSK, before any detector ran on LVIS). Evaluated on val at the class's
# best-F1 threshold, box IoU 0.5:
#   "category": >= 30 val instances, precision >= 0.70 and recall >= 0.40, and a SceneDocument category exists;
#   "subtype":  >= 30 val instances, precision >= 0.50 and recall >= 0.25 (emitted under a coarser canonical category);
#   "obstacle": >= 30 val instances and class-agnostic precision >= 0.70 (emitted as canonical "unknown");
#   "none":     anything else, including classes with fewer than 30 val instances ("insufficient data").
MIN_SUPPORT = 30


def decide(support: int, op: dict | None) -> str:
    if support < MIN_SUPPORT or op is None or op["precision"] is None:
        return "none"
    if op["precision"] >= 0.70 and op["recall"] >= 0.40:
        return "category"
    if op["precision"] >= 0.50 and op["recall"] >= 0.25:
        return "subtype"
    if op["agnostic_precision"] is not None and op["agnostic_precision"] >= 0.70:
        return "obstacle"
    return "none"


def evaluate(rows: list[dict], gts: dict, dets: dict, thresholds: dict | None = None, kinds=("bbox",)) -> dict:
    """Every label: support, AP, AP50, the best-F1 box threshold (or the given one) and its operating point; the mask
    entry (if any) is taken at the box threshold. Mask AP covers only detections that got a mask."""
    out = {}
    for label in LABELS:
        entry = {}
        for kind in kinds:
            ev = evaluate_label(label, rows, gts, dets, kind)
            if kind != "bbox":
                t = entry["bbox"]["threshold"]
            elif thresholds is not None:
                t = thresholds.get(label)
            else:
                t = best_threshold(ev["at50"], ev["support"])
            op = operating_point(ev["at50"], ev["support"], t) if t is not None else None
            entry[kind] = {"support": ev["support"], "images": ev["images"], "pos_images": ev["pos_images"],
                           "AP": ev["AP"], "AP50": ev["AP50"], "threshold": t, "op": op}
        if "bbox" in entry:
            entry["decision_rule"] = decide(entry["bbox"]["support"], entry["bbox"]["op"])
        out[label] = entry
    return out


def mask_quality(rows: list[dict], gts: dict, dets: dict, thresholds: dict) -> dict:
    """For true positives at the class threshold (box IoU >= 0.5): mask IoU of the predicted mask with the ground
    truth mask, next to the IoU the filled box would have. Median per label and overall."""
    from pycocotools import mask as mask_utils

    per, box_per = {}, {}
    for r in rows:
        h, w = r["height"], r["width"]
        for label, t in thresholds.items():
            if t is None or not (label in r["pos"] or label in r["neg"]):
                continue
            mine = sorted((d for d in dets.get(r["image_id"], []) if d["label"] == label and d["score"] >= t
                           and "rle" in d), key=lambda d: -d["score"])
            g = [x for x in gts[r["image_id"]] if x["label"] == label]
            if not mine or not g:
                continue
            match = greedy_match(_iou(mine, g, "bbox"), 0.5)
            for d, m in zip(mine, match):
                if m < 0:
                    continue
                per.setdefault(label, []).append(float(mask_utils.iou([d["rle"]], [g[m]["rle"]], [0])[0][0]))
                box_rle = mask_utils.frPyObjects(np.asarray([d["bbox"]], dtype=float), h, w)[0]
                box_per.setdefault(label, []).append(float(mask_utils.iou([box_rle], [g[m]["rle"]], [0])[0][0]))
    every = [v for vs in per.values() for v in vs]
    every_box = [v for vs in box_per.values() for v in vs]
    return {"overall": {"n": len(every), "mask_iou_median": cb._r(np.median(every)) if every else None,
                        "filled_box_iou_median": cb._r(np.median(every_box)) if every_box else None},
            "per_label": {k: {"n": len(v), "mask_iou_median": cb._r(np.median(v)),
                              "filled_box_iou_median": cb._r(np.median(box_per[k]))} for k, v in per.items()}}


# ---- detection runs -----------------------------------------------------------------------------------------
def _to_rle(mask: np.ndarray) -> dict:
    from pycocotools import mask as mask_utils

    rle = mask_utils.encode(np.asfortranarray(mask.astype(np.uint8)))
    rle["counts"] = rle["counts"].decode("ascii")
    return rle


def _from_saved(d: dict) -> dict:
    out = dict(d)
    if "segmentation" in d:
        out["rle"] = {"size": d["segmentation"]["size"], "counts": d["segmentation"]["counts"].encode("ascii")}
    return out


def make_detector(args):
    from movelogic_cv.models import OpenVocabDetector, Segmenter, resolve_device

    device = resolve_device(args.device)
    if args.detector.startswith("rf-detr"):
        seg = Segmenter(threshold=args.min_score, device=device, model=args.detector, class_map=RFDETR_MAP)

        def run_rfdetr(image):
            return [{"label": i.category, "score": i.score, "xyxy": i.box, "mask": i.mask} for i in seg(image)]
        return run_rfdetr, seg.version, device
    name = {"owlv2": "owlv2-base-patch16-ensemble", "gdino": "grounding-dino-tiny"}[args.detector]
    det = OpenVocabDetector(name, PROMPTS[args.prompts], device=device, threshold=args.min_score,
                            max_dets=MAX_DETS, nms_iou=args.nms_iou or None)

    def run_open(image):
        return [{"label": d.label, "score": d.score, "xyxy": d.box} for d in det(image)]
    import transformers
    return run_open, f"transformers {transformers.__version__}", device


def run(args) -> None:
    import torch

    from movelogic_cv.imageio import decode

    torch.set_num_threads(args.threads)
    cb.set_tf32("default")
    rows = load_manifest(Path(args.manifest), args.split, args.source)
    if args.limit:
        rows = rows[: args.limit]
    detect, version, device = make_detector(args)
    masker = None
    if args.masks == "sam2":
        from movelogic_cv.models import BoxMasker

        masker = BoxMasker(device=device)
    coco_dir = Path(args.coco)
    warm = decode("warm", (coco_dir / rows[0]["path"]).read_bytes()).image
    for _ in range(3):
        found = detect(warm)
        if masker:
            masker(warm, [f["xyxy"] for f in found[:20]])
    if device == "cuda":
        torch.cuda.synchronize()
        torch.cuda.reset_peak_memory_stats()
    saved, latency, mask_latency, hash_mismatch, resized = [], [], [], [], 0
    started = time.perf_counter()
    for n, r in enumerate(rows):
        raw = (coco_dir / r["path"]).read_bytes()
        if hashlib.sha256(raw).hexdigest() != r["sha256"]:
            hash_mismatch.append(r["image_id"])
            continue
        image = decode(r["path"], raw).image
        # imageio caps the long side at 1280; LVIS boxes are in original pixels, COCO images are <= 640 anyway
        sx, sy = r["width"] / image.size[0], r["height"] / image.size[1]
        resized += (sx, sy) != (1.0, 1.0)
        if device == "cuda":
            torch.cuda.synchronize()
        t = time.perf_counter()
        found = detect(image)
        if device == "cuda":
            torch.cuda.synchronize()
        latency.append((time.perf_counter() - t) * 1000)
        if masker is not None:
            todo = [f for f in found if f["score"] >= args.mask_min_score and "mask" not in f]
            t = time.perf_counter()
            for f, m in zip(todo, masker(image, [f["xyxy"] for f in todo])):
                f["mask"] = m
            if device == "cuda":
                torch.cuda.synchronize()
            mask_latency.append((time.perf_counter() - t) * 1000)
        for f in sorted(found, key=lambda f: -f["score"])[:MAX_DETS]:
            x0, y0, x1, y1 = f["xyxy"]
            d = {"image_id": r["image_id"], "label": f["label"], "score": round(float(f["score"]), 5),
                 "bbox": [round(x0 * sx, 2), round(y0 * sy, 2), round((x1 - x0) * sx, 2), round((y1 - y0) * sy, 2)]}
            if "mask" in f and (sx, sy) == (1.0, 1.0):
                d["segmentation"] = _to_rle(f["mask"])
            saved.append(d)
        if args.progress and (n + 1) % args.progress == 0:
            print(f"{n + 1}/{len(rows)} images, {time.perf_counter() - started:.0f} s", flush=True)
    wall = time.perf_counter() - started
    meta = {"detector": args.detector, "prompts": PROMPTS[args.prompts] if not args.detector.startswith("rf-detr")
            else RFDETR_MAP, "prompt_set": args.prompts, "min_score": args.min_score, "nms_iou": args.nms_iou,
            "masks": args.masks, "mask_min_score": args.mask_min_score, "device": device, "version": version,
            "split": args.split, "source": args.source, "images": len(rows) - len(hash_mismatch),
            "image_ids": [r["image_id"] for r in rows if r["image_id"] not in set(hash_mismatch)],
            "hash_mismatches": hash_mismatch, "resized_images": resized, "git_sha": args.git_sha or cb._git_sha(),
            "environment": {"python": platform.python_version(), "torch": torch.__version__,
                            "gpu": torch.cuda.get_device_name(0) if device == "cuda" else None,
                            "cpu_threads": args.threads},
            "latency_ms_per_image": {**cb._percentiles(latency), "what": "detector call on a decoded image after "
                                     "warmup, cuda synchronized"},
            "mask_latency_ms_per_image": cb._percentiles(mask_latency) if masker else None,
            "peak_rss_mib": cb.peak_rss_mib(), "wall_s": round(wall, 1)}
    if device == "cuda":
        meta["vram_mib"] = {"max_allocated": round(torch.cuda.max_memory_allocated() / 2**20, 1),
                            "max_reserved": round(torch.cuda.max_memory_reserved() / 2**20, 1)}
    if args.save_dets:
        Path(args.save_dets).write_text(json.dumps({"meta": meta, "dets": saved}))
    report(meta, saved, rows, args)


def report(meta: dict, saved: list[dict], rows: list[dict], args, fixed_threshold: float | None = None) -> None:
    gts = load_ground_truth(Path(args.lvis), rows)
    dets: dict[int, list[dict]] = {}
    for d in saved:
        dets.setdefault(d["image_id"], []).append(_from_saved(d))
    thresholds = None
    if fixed_threshold is not None:
        thresholds = dict.fromkeys(LABELS, fixed_threshold)
    elif args.thresholds_from:
        val = json.loads(Path(args.thresholds_from).read_text())
        thresholds = {label: val["per_label"][label]["bbox"]["threshold"] for label in LABELS}
    kinds = ("bbox", "segm") if any("segmentation" in d for d in saved) else ("bbox",)
    per_label = evaluate(rows, gts, dets, thresholds, kinds)
    chosen = {label: per_label[label]["bbox"]["threshold"] for label in LABELS}
    result = {"benchmark": "lvis-furniture-v1", "scope": "LVIS v1 val, single COCO 2017 photos, federated per-class "
              "evaluation; not rooms, not geometry", "manifest": {"path": Path(args.manifest).name,
              "sha256": cb.sha256_file(Path(args.manifest)), "split": args.split, "source": args.source,
              "images": len(rows)}, "run": meta, "thresholds_from": Path(args.thresholds_from).name if
              args.thresholds_from else ("as emitted" if fixed_threshold is not None else "best F1 on this split"),
              "per_label": per_label,
              "absent_in_lvis": ABSENT_IN_LVIS}
    if "segm" in kinds:
        result["mask_quality"] = mask_quality(rows, gts, dets, chosen)
    Path(args.out).write_text(json.dumps(result, indent=1) + "\n")
    for label, entry in per_label.items():
        b = entry["bbox"]
        op = b["op"] or {}
        seg = entry.get("segm", {})
        print(f"{label:13s} n={b['support']:4d} AP={b['AP']} AP50={b['AP50']} mAP={seg.get('AP')} t={b['threshold']} "
              f"P={op.get('precision')} R={op.get('recall')} aggP={op.get('agnostic_precision')} "
              f"conf={op.get('confused_with')} -> {entry['decision_rule']}")
    print(json.dumps({k: meta.get(k) for k in ("latency_ms_per_image", "mask_latency_ms_per_image", "vram_mib",
                                                "peak_rss_mib", "hash_mismatches", "resized_images")}))


LEGACY_TO_LABEL = {"chair": "chair", "sofa": "sofa", "bed": "bed", "table": "table"}


def extended_dets(image_id: int, legacy, new, refined, sx: float = 1.0, sy: float = 1.0) -> list[dict]:
    """Evaluation detections of the full extended pass for one image: every v2 instance under its v2 label unless a
    refinement replaced the label, plus the new extended instances. Refinements keep the v2 mask and box."""
    by_index = dict(refined)
    out = []
    for k, inst in enumerate(legacy):
        source = by_index.get(k)
        label = source.label if source is not None else LEGACY_TO_LABEL[inst.category]
        out.append((label, (source or inst).score, inst.box, inst.mask, "refined" if source is not None else "v2"))
    out.extend((inst.label, inst.score, inst.box, inst.mask, "new") for inst in new)
    dets = []
    for label, score, (x0, y0, x1, y1), mask, origin in out:
        d = {"image_id": image_id, "label": label, "score": round(float(score), 5), "origin": origin,
             "bbox": [round(x0 * sx, 2), round(y0 * sy, 2), round((x1 - x0) * sx, 2), round((y1 - y0) * sy, 2)]}
        if (sx, sy) == (1.0, 1.0):
            d["segmentation"] = _to_rle(mask)
        dets.append(d)
    return dets


def run_extended(args) -> None:
    """The extended pass exactly as the worker would run it: Segmenter.detect (v2 + RF-DETR extras) then
    ExtendedDetector.from_rules. Every emitted instance is already thresholded, so the report is at threshold 0."""
    import torch

    from movelogic_cv.categories import rfdetr_extra_map
    from movelogic_cv.imageio import decode
    from movelogic_cv.models import ExtendedDetector, Segmenter, resolve_device

    torch.set_num_threads(args.threads)
    device = resolve_device(args.device)
    rows = load_manifest(Path(args.manifest), args.split, args.source)
    if args.limit:
        rows = rows[: args.limit]
    seg = Segmenter(device=device, model=args.model, threshold=args.seg_threshold)
    ext = ExtendedDetector.from_rules(device)
    extra_map = rfdetr_extra_map()
    coco_dir = Path(args.coco)
    warm = decode("warm", (coco_dir / rows[0]["path"]).read_bytes()).image
    for _ in range(3):
        legacy, extra = seg.detect(warm, extra_map)
        ext(warm, legacy, extra)
    if device == "cuda":
        torch.cuda.synchronize()
        torch.cuda.reset_peak_memory_stats()
    saved, t_v2, t_ext, changed_v2, hash_mismatch = [], [], [], 0, []
    for n, r in enumerate(rows):
        raw = (coco_dir / r["path"]).read_bytes()
        if hashlib.sha256(raw).hexdigest() != r["sha256"]:
            hash_mismatch.append(r["image_id"])
            continue
        image = decode(r["path"], raw).image
        sx, sy = r["width"] / image.size[0], r["height"] / image.size[1]
        t = time.perf_counter()
        legacy, extra = seg.detect(image, extra_map)
        if device == "cuda":
            torch.cuda.synchronize()
        t_v2.append((time.perf_counter() - t) * 1000)
        t = time.perf_counter()
        new, refined = ext(image, legacy, extra)
        if device == "cuda":
            torch.cuda.synchronize()
        t_ext.append((time.perf_counter() - t) * 1000)
        if n < args.check_v2:  # Segmenter.detect must give exactly the v2 result of Segmenter.__call__
            direct = seg(image)
            changed_v2 += [(i.category, round(i.score, 5), i.box) for i in direct] != \
                [(i.category, round(i.score, 5), i.box) for i in legacy]
        saved.extend(extended_dets(r["image_id"], legacy, new, refined, sx, sy))
        if args.progress and (n + 1) % args.progress == 0:
            print(f"{n + 1}/{len(rows)} images", flush=True)
    meta = {"detector": f"extended pass ({args.model} + categories.py rules)", "split": args.split,
            "source": args.source, "images": len(rows) - len(hash_mismatch),
            "image_ids": [r["image_id"] for r in rows if r["image_id"] not in set(hash_mismatch)],
            "hash_mismatches": hash_mismatch, "device": device, "git_sha": args.git_sha or cb._git_sha(),
            "v2_check": {"images": min(args.check_v2, len(rows)), "changed": changed_v2},
            "latency_ms_per_image": {**cb._percentiles(t_ext), "what": "ExtendedDetector call (OWLv2 + SAM 2.1 + "
                                     "overlap resolution) after Segmenter.detect, cuda synchronized"},
            "v2_latency_ms_per_image": cb._percentiles(t_v2), "mask_latency_ms_per_image": None,
            "peak_rss_mib": cb.peak_rss_mib(), "resized_images": 0}
    if device == "cuda":
        meta["vram_mib"] = {"max_allocated": round(torch.cuda.max_memory_allocated() / 2**20, 1),
                            "max_reserved": round(torch.cuda.max_memory_reserved() / 2**20, 1)}
    origins = {}
    for d in saved:
        key = f"{d['origin']}:{d['label']}"
        origins[key] = origins.get(key, 0) + 1
    meta["emitted"] = dict(sorted(origins.items()))
    if args.save_dets:
        Path(args.save_dets).write_text(json.dumps({"meta": meta, "dets": saved}))
    args.thresholds_from = ""
    report(meta, saved, rows, args, fixed_threshold=0.0)


def eval_saved(args) -> None:
    """Re-evaluate saved detections on exactly the images the run covered."""
    saved = json.loads(Path(args.dets).read_text())
    if saved["meta"]["split"] != args.split:
        raise SystemExit(f"detections are from split {saved['meta']['split']}, not {args.split}")
    ids = set(saved["meta"]["image_ids"])
    rows = [r for r in load_manifest(Path(args.manifest), args.split) if r["image_id"] in ids]
    report(saved["meta"], saved["dets"], rows, args)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    m = sub.add_parser("manifest")
    m.add_argument("--lvis", required=True)
    m.add_argument("--coco", required=True)
    m.add_argument("--out", default=str(DEFAULT_MANIFEST))
    for name in ("run", "eval"):
        p = sub.add_parser(name)
        p.add_argument("--lvis", required=True)
        p.add_argument("--manifest", default=str(DEFAULT_MANIFEST))
        p.add_argument("--split", choices=("val", "test"), required=True)
        p.add_argument("--out", required=True)
        p.add_argument("--thresholds-from", default="", help="val result JSON: use its per-label thresholds")
        if name == "eval":
            p.add_argument("dets")
            continue
        p.add_argument("--coco", required=True)
        p.add_argument("--detector", required=True,
                       choices=("owlv2", "gdino", "rf-detr-seg-nano", "rf-detr-seg-medium"))
        p.add_argument("--prompts", default="v1", choices=sorted(PROMPTS))
        p.add_argument("--source", default="all", choices=("all", "val2017"))
        p.add_argument("--device", default="cuda", choices=("cpu", "cuda", "auto"))
        p.add_argument("--min-score", type=float, default=0.05)
        p.add_argument("--nms-iou", type=float, default=0.5, help="per-label box NMS; 0 disables")
        p.add_argument("--masks", default="none", choices=("none", "sam2"))
        p.add_argument("--mask-min-score", type=float, default=0.1)
        p.add_argument("--limit", type=int, default=0)
        p.add_argument("--threads", type=int, default=8)
        p.add_argument("--progress", type=int, default=500)
        p.add_argument("--save-dets", default="")
        p.add_argument("--git-sha", default="")
    x = sub.add_parser("extended", help="the worker's extended pass end to end (v2 + extended), at its thresholds")
    x.add_argument("--lvis", required=True)
    x.add_argument("--coco", required=True)
    x.add_argument("--manifest", default=str(DEFAULT_MANIFEST))
    x.add_argument("--split", choices=("val", "test"), required=True)
    x.add_argument("--source", default="val2017", choices=("all", "val2017"))
    x.add_argument("--model", default="rf-detr-seg-medium")
    x.add_argument("--seg-threshold", type=float, default=0.35)
    x.add_argument("--device", default="cuda", choices=("cpu", "cuda", "auto"))
    x.add_argument("--limit", type=int, default=0)
    x.add_argument("--threads", type=int, default=8)
    x.add_argument("--check-v2", type=int, default=200, help="images re-run with Segmenter.__call__ for v2 parity")
    x.add_argument("--progress", type=int, default=200)
    x.add_argument("--save-dets", default="")
    x.add_argument("--git-sha", default="")
    x.add_argument("--out", required=True)
    args = parser.parse_args()
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    if args.command == "manifest":
        build_manifest(Path(args.lvis), Path(args.coco), Path(args.out))
    elif args.command == "run":
        run(args)
    elif args.command == "extended":
        run_extended(args)
    else:
        eval_saved(args)


if __name__ == "__main__":
    main()
