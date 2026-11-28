"""COCO val2017 benchmark for the four contract categories (chair, sofa, bed, table).

Single-image detection/segmentation quality of the worker's segmenter, exactly as the worker calls it
(imageio.decode → Segmenter → name mapping → duplicate suppression). It says nothing about room-level
accuracy, multi-view fusion or geometry.

    # once: frozen manifest from the COCO annotations and images (kept outside Git)
    python -I bench/coco_bench.py manifest --coco DIR [--out bench/manifests/coco-indoor4-v1.jsonl]
    # evaluate one split (val for choosing configs, test only for a final candidate)
    python -I bench/coco_bench.py run --coco DIR --split val --device cuda --out RESULT.json
    # CPU vs GPU: run both with --limit N --save-dets FILE, then
    python -I bench/coco_bench.py parity A.dets.json B.dets.json

DIR holds annotations/instances_val2017.json and val2017/*.jpg. The images keep their Flickr licences
and the annotations are CC BY 4.0 (https://cocodataset.org/#termsofuse): internal evaluation only,
neither enters the repository.
"""

from __future__ import annotations

import argparse
import contextlib
import hashlib
import io
import json
import os
import platform
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import numpy as np  # noqa: E402

from movelogic_cv.priors import COCO_TO_CATEGORY  # noqa: E402

# Class sets: COCO class name → benchmark label. "indoor4" is the default and the v2 contract's four categories;
# "indoor6" adds the COCO classes tv and refrigerator (stage E: extended categories). Both use the same split salt,
# so an image is val or test in both benchmarks alike.
CLASS_SETS = {
    "indoor4": dict(COCO_TO_CATEGORY),
    "indoor6": {**COCO_TO_CATEGORY, "tv": "television", "refrigerator": "refrigerator"},
}
NAME_MAP = CLASS_SETS["indoor4"]
CLASSES = ["chair", "sofa", "bed", "table"]  # benchmark category ids 1..n
CLASS_ID = {name: i + 1 for i, name in enumerate(CLASSES)}
SPLIT_SALT = "coco-indoor4-v1"
DEFAULT_MANIFEST = HERE / "manifests" / "coco-indoor4-v1.jsonl"
SWEEP = (0.2, 0.3, 0.35, 0.4, 0.5, 0.6)


def use_class_set(name: str) -> None:
    """Switch the module to a class set (labels, ids, default manifest). Called once, before anything else runs."""
    global NAME_MAP, CLASSES, CLASS_ID, DEFAULT_MANIFEST
    if name not in CLASS_SETS:
        raise ValueError(f"class set must be one of {sorted(CLASS_SETS)}, got {name!r}")
    NAME_MAP = CLASS_SETS[name]
    CLASSES = list(dict.fromkeys(NAME_MAP.values()))
    CLASS_ID = {label: i + 1 for i, label in enumerate(CLASSES)}
    DEFAULT_MANIFEST = HERE / "manifests" / f"coco-{name}-v1.jsonl"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def split_of(image_id: int) -> str:
    """Deterministic ~50/50 split by a salted hash of the COCO image id."""
    digest = hashlib.sha256(f"{SPLIT_SALT}:{image_id}".encode()).hexdigest()
    return "val" if int(digest[:8], 16) % 2 == 0 else "test"


def coco_category_map(coco_json: dict) -> dict[int, str]:
    """COCO category id → benchmark label of the active class set, by category *name* (never by index)."""
    return {c["id"]: NAME_MAP[c["name"]] for c in coco_json["categories"] if c["name"] in NAME_MAP}


# ---- manifest ---------------------------------------------------------------------------------------------
def build_manifest(coco_dir: Path, out: Path) -> None:
    data = json.loads((coco_dir / "annotations" / "instances_val2017.json").read_text())
    cats = coco_category_map(data)
    assert sorted(cats.values()) == sorted(CLASSES), cats
    per_image: dict[int, dict] = {}
    for ann in data["annotations"]:
        if ann["category_id"] in cats:
            entry = per_image.setdefault(ann["image_id"], {"counts": dict.fromkeys(CLASSES, 0), "crowd": 0})
            if ann.get("iscrowd"):
                entry["crowd"] += 1
            else:
                entry["counts"][cats[ann["category_id"]]] += 1
    rows = []
    for image in sorted(data["images"], key=lambda im: im["id"]):
        entry = per_image.get(image["id"])
        if entry is None or sum(entry["counts"].values()) == 0:
            continue
        rows.append({"image_id": image["id"], "file_name": image["file_name"],
                     "sha256": sha256_file(coco_dir / "val2017" / image["file_name"]), "split": split_of(image["id"]),
                     "width": image["width"], "height": image["height"], "counts": entry["counts"],
                     "crowd": entry["crowd"]})
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("".join(json.dumps(r, sort_keys=True) + "\n" for r in rows))
    for split in ("val", "test"):
        sub = [r for r in rows if r["split"] == split]
        totals = {c: sum(r["counts"][c] for r in sub) for c in CLASSES}
        print(f"{split}: {len(sub)} images, instances {totals}")
    print(f"{out}: {len(rows)} images, sha256 {sha256_file(out)}")


def load_manifest(path: Path, split: str) -> list[dict]:
    rows = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
    return rows if split == "all" else [r for r in rows if r["split"] == split]


# ---- matching at an operating point -----------------------------------------------------------------------
def match_image(gts: list[dict], dets: list[dict], iou_threshold: float = 0.5) -> dict[str, dict[str, int]]:
    """One-to-one matching of detections to ground truth by mask IoU, same class only.

    gts: {"category", "rle", "iscrowd"}; dets: {"category", "score", "rle"} (pycocotools RLE).
    Pairs are chosen by maximum total IoU (Hungarian) among pairs with IoU >= threshold. A detection left
    unmatched that lies inside a crowd region of its class (intersection / detection area >= threshold) is
    ignored, as in COCOeval; every other unmatched detection is a false positive and every unmatched
    non-crowd ground truth a false negative. Returns per-class {"tp", "fp", "fn"}.
    """
    from pycocotools import mask as mask_utils
    from scipy.optimize import linear_sum_assignment

    out = {c: {"tp": 0, "fp": 0, "fn": 0} for c in CLASSES}
    for category in CLASSES:
        d = [x for x in dets if x["category"] == category]
        g = [x for x in gts if x["category"] == category and not x.get("iscrowd")]
        crowd = [x for x in gts if x["category"] == category and x.get("iscrowd")]
        matched_d: set[int] = set()
        if d and g:
            iou = np.asarray(mask_utils.iou([x["rle"] for x in d], [x["rle"] for x in g], [0] * len(g)))
            iou = iou.reshape(len(d), len(g))
            rows, cols = linear_sum_assignment(np.where(iou >= iou_threshold, iou, 0.0), maximize=True)
            pairs = [(r, c) for r, c in zip(rows, cols) if iou[r, c] >= iou_threshold]
            matched_d = {r for r, _ in pairs}
            out[category]["tp"] += len(pairs)
            out[category]["fn"] += len(g) - len(pairs)
        else:
            out[category]["fn"] += len(g)
        rest = [i for i in range(len(d)) if i not in matched_d]
        if rest and crowd:
            cover = np.asarray(mask_utils.iou([d[i]["rle"] for i in rest], [x["rle"] for x in crowd], [1] * len(crowd)))
            cover = cover.reshape(len(rest), len(crowd)).max(axis=1)
            rest = [i for i, c in zip(rest, cover) if c < iou_threshold]
        out[category]["fp"] += len(rest)
    return out


def error_breakdown(gts: list[dict], dets: list[dict], iou_threshold: float = 0.5) -> dict:
    """Where the operating-point errors come from, with the same one-to-one same-class matching as match_image.

    Unmatched detections are split, in this order, into wrong_class (mask IoU >= threshold with a non-crowd ground
    truth of another class that no same-class detection took), duplicate_same_class / duplicate_cross_class (IoU >=
    threshold with a ground truth that a detection already matched, of the same / another class) and background
    (anything else); detections inside a crowd region of their class are ignored, as in match_image. Unmatched ground
    truth is split into misclassified (a wrong_class detection covers it) and missed. Returns {"matched_iou": [...],
    "confusion": {det_class: {gt_class: n}}, "duplicate_same_class": n, "duplicate_cross_class": n,
    "background": n, "missed": {class: n}, "misclassified": {class: n}}.
    """
    from pycocotools import mask as mask_utils
    from scipy.optimize import linear_sum_assignment

    out = {"matched_iou": [], "confusion": {c: dict.fromkeys(CLASSES, 0) for c in CLASSES},
           "duplicate_same_class": 0, "duplicate_cross_class": 0, "background": 0, "missed": dict.fromkeys(CLASSES, 0), "misclassified": dict.fromkeys(CLASSES, 0)}
    g_all = [x for x in gts if not x.get("iscrowd")]
    crowd = [x for x in gts if x.get("iscrowd")]
    matched_g: set[int] = set()
    unmatched_d: list[int] = []
    for category in CLASSES:
        di = [i for i, x in enumerate(dets) if x["category"] == category]
        gi = [j for j, x in enumerate(g_all) if x["category"] == category]
        taken: set[int] = set()
        if di and gi:
            iou = np.asarray(mask_utils.iou([dets[i]["rle"] for i in di], [g_all[j]["rle"] for j in gi],
                                            [0] * len(gi))).reshape(len(di), len(gi))
            rows, cols = linear_sum_assignment(np.where(iou >= iou_threshold, iou, 0.0), maximize=True)
            for r, c in zip(rows, cols):
                if iou[r, c] >= iou_threshold:
                    taken.add(di[r])
                    matched_g.add(gi[c])
                    out["matched_iou"].append(float(iou[r, c]))
        unmatched_d.extend(i for i in di if i not in taken)
    free_g = [j for j in range(len(g_all)) if j not in matched_g]
    covered: set[int] = set()
    for i in unmatched_d:
        d = dets[i]
        if crowd:
            same_crowd = [x["rle"] for x in crowd if x["category"] == d["category"]]
            if same_crowd and np.max(mask_utils.iou([d["rle"]], same_crowd, [1] * len(same_crowd))) >= iou_threshold:
                continue
        other = [j for j in free_g if g_all[j]["category"] != d["category"]]
        if other:
            iou = np.asarray(mask_utils.iou([d["rle"]], [g_all[j]["rle"] for j in other], [0] * len(other)))[0]
            best = int(np.argmax(iou))
            if iou[best] >= iou_threshold:
                out["confusion"][d["category"]][g_all[other[best]]["category"]] += 1
                covered.add(other[best])
                continue
        taken_g = sorted(matched_g)
        if taken_g:
            iou = np.asarray(mask_utils.iou([d["rle"]], [g_all[j]["rle"] for j in taken_g], [0] * len(taken_g)))[0]
            best = int(np.argmax(iou))
            if iou[best] >= iou_threshold:
                same = g_all[taken_g[best]]["category"] == d["category"]
                out["duplicate_same_class" if same else "duplicate_cross_class"] += 1
                continue
        out["background"] += 1
    for j in free_g:
        key = "misclassified" if j in covered else "missed"
        out[key][g_all[j]["category"]] += 1
    return out


def summarize_errors(per_image: list[dict]) -> dict:
    n = max(1, len(per_image))
    ious = [v for x in per_image for v in x["matched_iou"]]
    confusion = {c: {g: sum(x["confusion"][c][g] for x in per_image) for g in CLASSES} for c in CLASSES}
    missed = {c: sum(x["missed"][c] for x in per_image) for c in CLASSES}
    misclassified = {c: sum(x["misclassified"][c] for x in per_image) for c in CLASSES}
    wrong = sum(sum(row.values()) for row in confusion.values())
    return {"matched_mask_iou": {"n": len(ious), "mean": _r(np.mean(ious)) if ious else None,
                                 "median": _r(np.median(ious)) if ious else None},
            "fp_wrong_class": wrong, "fp_duplicate_same_class": sum(x["duplicate_same_class"] for x in per_image),
            "fp_duplicate_cross_class": sum(x["duplicate_cross_class"] for x in per_image),
            "fp_background": sum(x["background"] for x in per_image),
            "fn_missed": sum(missed.values()), "fn_misclassified": sum(misclassified.values()),
            "fn_missed_per_image": _r(sum(missed.values()) / n), "missed_per_class": missed,
            "misclassified_per_class": misclassified,
            "confusion_det_vs_gt": confusion}


def summarize_counts(per_image: list[dict[str, dict[str, int]]]) -> dict:
    n = max(1, len(per_image))
    result: dict = {"per_class": {}}
    totals = {"tp": 0, "fp": 0, "fn": 0}
    f1s = []
    for c in CLASSES:
        tp = sum(x[c]["tp"] for x in per_image)
        fp = sum(x[c]["fp"] for x in per_image)
        fn = sum(x[c]["fn"] for x in per_image)
        p = tp / (tp + fp) if tp + fp else None
        r = tp / (tp + fn) if tp + fn else None
        f1 = 2 * p * r / (p + r) if p is not None and r is not None and p + r else (0.0 if p is not None or r is not None else None)
        result["per_class"][c] = {"support": tp + fn, "tp": tp, "fp": fp, "fn": fn, "precision": _r(p), "recall": _r(r),
                                  "f1": _r(f1)}
        if f1 is not None:
            f1s.append(f1)
        for k, v in (("tp", tp), ("fp", fp), ("fn", fn)):
            totals[k] += v
    tp, fp, fn = totals["tp"], totals["fp"], totals["fn"]
    p = tp / (tp + fp) if tp + fp else 0.0
    r = tp / (tp + fn) if tp + fn else 0.0
    result["micro"] = {"tp": tp, "fp": fp, "fn": fn, "precision": _r(p), "recall": _r(r),
                       "f1": _r(2 * p * r / (p + r) if p + r else 0.0)}
    result["macro_f1"] = _r(float(np.mean(f1s)) if f1s else None)
    result["fp_per_image"] = _r(fp / n)
    result["fn_per_image"] = _r(fn / n)
    result["images"] = len(per_image)
    return result


def _r(v, digits: int = 4):
    return None if v is None else round(float(v), digits)


# ---- COCOeval ---------------------------------------------------------------------------------------------
def coco_eval(gt_images: list[dict], gt_anns: list[dict], dets: list[dict]) -> dict:
    """bbox and mask AP (COCOeval, maxDets 100) over the four classes, overall and per class."""
    from pycocotools.coco import COCO
    from pycocotools.cocoeval import COCOeval

    gt = COCO()
    gt.dataset = {"images": gt_images, "annotations": gt_anns,
                  "categories": [{"id": CLASS_ID[c], "name": c} for c in CLASSES]}
    with contextlib.redirect_stdout(io.StringIO()):
        gt.createIndex()
    results = {}
    for iou_type in ("bbox", "segm"):
        if not dets:
            results[iou_type] = None
            continue
        with contextlib.redirect_stdout(io.StringIO()):
            dt = gt.loadRes([dict(d) for d in dets])
            ev = COCOeval(gt, dt, iou_type)
            ev.params.imgIds = [im["id"] for im in gt_images]
            ev.evaluate()
            ev.accumulate()
            ev.summarize()
        precision = ev.eval["precision"]  # [T, R, K, A, M]
        per_class = {}
        for k, cat_id in enumerate(ev.params.catIds):
            p_all = precision[:, :, k, 0, -1]
            p50 = precision[0, :, k, 0, -1]
            per_class[CLASSES[cat_id - 1]] = {"AP": _r(p_all[p_all > -1].mean() if (p_all > -1).any() else None),
                                              "AP50": _r(p50[p50 > -1].mean() if (p50 > -1).any() else None)}
        results[iou_type] = {"AP": _r(ev.stats[0]), "AP50": _r(ev.stats[1]), "AP75": _r(ev.stats[2]),
                             "AP_small": _r(ev.stats[3]), "AP_medium": _r(ev.stats[4]), "AP_large": _r(ev.stats[5]),
                             "AR100": _r(ev.stats[8]), "per_class": per_class}
    return results


def segm_evaluator(gt_images: list[dict], gt_anns: list[dict], dets: list[dict]):
    """COCOeval for masks after evaluate(); `resampled_ap` re-accumulates it on any image multiset."""
    from pycocotools.coco import COCO
    from pycocotools.cocoeval import COCOeval

    gt = COCO()
    gt.dataset = {"images": gt_images, "annotations": gt_anns,
                  "categories": [{"id": CLASS_ID[c], "name": c} for c in CLASSES]}
    with contextlib.redirect_stdout(io.StringIO()):
        gt.createIndex()
        ev = COCOeval(gt, gt.loadRes([dict(d) for d in dets]), "segm")
        ev.params.imgIds = [im["id"] for im in gt_images]
        ev.evaluate()
    return ev


def resampled_ap(ev, image_ids: list[int]) -> float:
    """Macro mask AP (COCOeval stats[0]) over `image_ids`, repeats allowed, reusing per-image matches."""
    import copy

    original = list(ev._paramsEval.imgIds)
    position = {i: n for n, i in enumerate(original)}
    n_cat, n_area, n_img = len(ev._paramsEval.catIds), len(ev._paramsEval.areaRng), len(original)
    evaluated = ev.evalImgs
    ev2 = copy.copy(ev)
    ev2.params = copy.copy(ev.params)
    ev2._paramsEval = copy.copy(ev._paramsEval)
    ev2.params.imgIds = ev2._paramsEval.imgIds = list(image_ids)
    ev2.evalImgs = [evaluated[k * n_area * n_img + a * n_img + position[i]]
                    for k in range(n_cat) for a in range(n_area) for i in image_ids]
    with contextlib.redirect_stdout(io.StringIO()):
        ev2.accumulate()
    precision = ev2.eval["precision"][:, :, :, 0, -1]
    return float(np.mean(precision[precision > -1])) if (precision > -1).any() else float("nan")


def paired_bootstrap(evaluators: dict, image_ids: list[int], n: int, seed: int) -> dict:
    """Same image resamples for every run: mask AP of each run and of each run minus the first, 95 % interval."""
    rng = np.random.default_rng(seed)
    names = list(evaluators)
    samples = {k: [] for k in names}
    for _ in range(n):
        ids = [image_ids[i] for i in rng.integers(0, len(image_ids), len(image_ids))]
        for k in names:
            samples[k].append(resampled_ap(evaluators[k], ids))
    base = np.asarray(samples[names[0]])
    out = {"reference": names[0], "resamples": n, "seed": seed, "images": len(image_ids), "runs": {}}
    for k in names:
        a = np.asarray(samples[k])
        d = a - base
        out["runs"][k] = {"mask_AP_full": _r(resampled_ap(evaluators[k], image_ids)),
                          "mask_AP_ci95": [_r(np.percentile(a, 2.5)), _r(np.percentile(a, 97.5))],
                          "diff_vs_reference_mean": _r(d.mean()),
                          "diff_ci95": [_r(np.percentile(d, 2.5)), _r(np.percentile(d, 97.5))],
                          "share_of_resamples_better": _r((d > 0).mean())}
    return out


def load_ground_truth(coco_dir: Path, rows: list[dict]):
    """GT images, annotations (benchmark category ids) and per-image GT with RLE, for the manifest rows."""
    from pycocotools.coco import COCO

    data = json.loads((coco_dir / "annotations" / "instances_val2017.json").read_text())
    cats = coco_category_map(data)
    images_by_id = {im["id"]: im for im in data["images"]}
    wanted = {r["image_id"] for r in rows}
    raw = COCO()
    raw.dataset = data
    with contextlib.redirect_stdout(io.StringIO()):
        raw.createIndex()
    gt_images, gt_anns, gts_by_image = [], [], {}
    for r in rows:
        im = images_by_id[r["image_id"]]
        gt_images.append({"id": im["id"], "width": im["width"], "height": im["height"], "file_name": im["file_name"]})
        gts_by_image[im["id"]] = []
    for ann in data["annotations"]:
        if ann["image_id"] in wanted and ann["category_id"] in cats:
            category = cats[ann["category_id"]]
            gt_anns.append({**ann, "category_id": CLASS_ID[category]})
            gts_by_image[ann["image_id"]].append({"category": category, "iscrowd": int(ann.get("iscrowd", 0)),
                                                  "rle": raw.annToRLE(ann)})
    return gt_images, gt_anns, gts_by_image


def operating_points(per_image_dets: dict, gts_by_image: dict, thresholds) -> dict:
    """Matching and error breakdown of saved detections (score >= 0.05 runs) filtered at each threshold."""
    operating = {}
    for threshold in sorted(set(thresholds)):
        counts, errors = [], []
        for image_id, mine in per_image_dets.items():
            keep = [{"category": d["category"], "score": d["score"],
                     "rle": {"size": d["segmentation"]["size"], "counts": d["segmentation"]["counts"].encode("ascii")}}
                    for d in mine if d["score"] >= threshold]
            counts.append(match_image(gts_by_image[image_id], keep))
            errors.append(error_breakdown(gts_by_image[image_id], keep))
        operating[f"{threshold:.2f}"] = {**summarize_counts(counts), "errors": summarize_errors(errors)}
    return operating


def choose_threshold(operating: dict, reference: dict, max_recall_drop: float = 0.03) -> str | None:
    """Stage C rule: the highest micro F1 among thresholds whose per-class recall is no more than `max_recall_drop`
    below the reference's and whose FP per image is not above the reference's; ties go to the lower threshold.
    Written after the coarse val sweeps (0.2-0.6) of all four sizes and before the fine grid was computed; the 3-point
    recall floor was set by the task before any challenger ran."""
    allowed = []
    for key, op in operating.items():
        recall_ok = all(op["per_class"][c]["recall"] is not None and reference["per_class"][c]["recall"] is not None
                        and op["per_class"][c]["recall"] >= reference["per_class"][c]["recall"] - max_recall_drop
                        for c in CLASSES)
        if recall_ok and op["fp_per_image"] <= reference["fp_per_image"]:
            allowed.append((op["micro"]["f1"], -float(key), key))
    return max(allowed)[2] if allowed else None


def ops(args) -> None:
    """Operating points of a saved run on a fine threshold grid, and the threshold the stage C rule picks."""
    rows = load_manifest(Path(args.manifest), args.split)
    _, _, gts_by_image = load_ground_truth(Path(args.coco), rows)
    per_image: dict = {r["image_id"]: [] for r in rows}
    for d in json.loads(Path(args.dets).read_text())["dets"]:
        per_image[d["image_id"]].append(d)
    grid = [round(args.start + i * args.step, 4) for i in range(int(round((args.stop - args.start) / args.step)) + 1)]
    operating = operating_points(per_image, gts_by_image, grid)
    reference = json.loads(Path(args.reference).read_text())["operating_points"][f"{args.reference_threshold:.2f}"]
    chosen = choose_threshold(operating, reference)
    Path(args.out).write_text(json.dumps({"dets": Path(args.dets).name, "split": args.split, "grid": grid,
                                          "reference": {"file": Path(args.reference).name,
                                                        "threshold": args.reference_threshold},
                                          "rule": " ".join(choose_threshold.__doc__.split()),
                                          "chosen": chosen, "operating_points": operating}, indent=1) + "\n")
    for key, op in operating.items():
        print(key, op["micro"], op["fp_per_image"], {c: op["per_class"][c]["recall"] for c in CLASSES})
    print("chosen", chosen)


def only_category(anns_or_dets: list[dict], category: str | None) -> list[dict]:
    """Ground truth or detections of one benchmark class (all when `category` is None): AP of that class alone."""
    if category is None:
        return anns_or_dets
    return [a for a in anns_or_dets if a["category_id"] == CLASS_ID[category]]


def bootstrap(args) -> None:
    rows = load_manifest(Path(args.manifest), args.split)
    gt_images, gt_anns, _ = load_ground_truth(Path(args.coco), rows)
    gt_anns = only_category(gt_anns, args.category)
    evaluators = {}
    for path in args.dets:
        dets = json.loads(Path(path).read_text())["dets"]
        evaluators[Path(path).name.removesuffix(".dets.json")] = segm_evaluator(
            gt_images, gt_anns, only_category([{k: v for k, v in d.items() if k != "category"} for d in dets],
                                              args.category))
    result = paired_bootstrap(evaluators, [im["id"] for im in gt_images], args.resamples, args.seed)
    result["split"] = args.split
    result["category"] = args.category
    Path(args.out).write_text(json.dumps(result, indent=1) + "\n")
    print(json.dumps(result["runs"]))


# ---- run --------------------------------------------------------------------------------------------------
def _git_sha() -> str:
    try:
        return subprocess.run(["git", "rev-parse", "HEAD"], cwd=HERE, capture_output=True, text=True,
                              check=True).stdout.strip()
    except Exception:
        return os.environ.get("MOVELOGIC_GIT_SHA", "unknown")


def _percentiles(values: list[float]) -> dict:
    if not values:
        return {}
    a = np.asarray(values)
    return {"n": len(values), "mean": _r(a.mean(), 2), "p50": _r(np.percentile(a, 50), 2),
            "p95": _r(np.percentile(a, 95), 2), "max": _r(a.max(), 2)}


def peak_rss_mib() -> float:
    """Peak resident set size of this process (ru_maxrss is KiB on Linux, bytes on macOS)."""
    import resource

    rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return round(rss / (2**20 if sys.platform == "darwin" else 2**10), 1)


def set_tf32(mode: str) -> dict:
    """TF32 for fp32 matmul/conv on CUDA. Importing rfdetr already calls set_float32_matmul_precision("high"), so
    "default" (the worker's behaviour) means TF32 matmul on; "off" forces true fp32, "on" turns cuDNN TF32 on too."""
    import rfdetr  # noqa: F401  (its import-time setting is part of "default")
    import torch

    if mode == "off":
        torch.backends.cuda.matmul.allow_tf32 = False
        torch.backends.cudnn.allow_tf32 = False
        torch.set_float32_matmul_precision("highest")
    elif mode == "on":
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True
        torch.set_float32_matmul_precision("high")
    elif mode != "default":
        raise ValueError(mode)
    return {"float32_matmul_precision": torch.get_float32_matmul_precision(),
            "matmul_allow_tf32": torch.backends.cuda.matmul.allow_tf32,
            "cudnn_allow_tf32": torch.backends.cudnn.allow_tf32}


def make_segmenter(args, threshold: float):
    from movelogic_cv.models import Segmenter, resolve_device

    return Segmenter(threshold=threshold, device=resolve_device(args.device), model=args.model,
                     precision=args.precision, dedup_iou=args.dedup_iou or None, antialias=args.antialias,
                     resolution=args.resolution or None, class_map=None if NAME_MAP == COCO_TO_CATEGORY else NAME_MAP)


def run(args) -> None:
    import torch
    from pycocotools import mask as mask_utils

    from movelogic_cv.imageio import decode
    from movelogic_cv.models import SEG_MODELS, model_dir

    torch.set_num_threads(args.threads)
    tf32 = set_tf32(args.tf32)
    coco_dir = Path(args.coco)
    manifest_path = Path(args.manifest)
    rows = load_manifest(manifest_path, args.split)
    if args.limit:
        rows = rows[: args.limit]
    gt_images, gt_anns, gts_by_image = load_ground_truth(coco_dir, rows)

    seg = make_segmenter(args, args.ap_threshold)
    device = seg.device
    weights = model_dir() / "rfdetr" / SEG_MODELS[args.model].weights
    first = coco_dir / "val2017" / rows[0]["file_name"]
    warm = decode("warmup", first.read_bytes()).image
    for _ in range(args.warmup):
        seg(warm) if args.batch <= 1 else seg.batch([warm] * args.batch)
    if device == "cuda":
        torch.cuda.synchronize()
        torch.cuda.reset_peak_memory_stats()

    dets, per_image_dets, latency, direct_mismatch, direct_checked, hash_mismatch = [], {}, [], [], 0, []
    started = time.perf_counter()
    batch = max(1, args.batch)

    def load(r):
        data_bytes = (coco_dir / "val2017" / r["file_name"]).read_bytes()
        if hashlib.sha256(data_bytes).hexdigest() != r["sha256"]:
            hash_mismatch.append(r["image_id"])
            return None
        image = decode(r["file_name"], data_bytes).image
        if image.size != (r["width"], r["height"]):
            raise SystemExit(f"{r['file_name']}: decoded {image.size} != annotated {(r['width'], r['height'])}")
        return image

    def results():
        """(row, image, instances) per image; images go through the segmenter `batch` at a time."""
        for start in range(0, len(rows), batch):
            group = [(r, load(r)) for r in rows[start:start + batch]]
            group = [(r, im) for r, im in group if im is not None]
            if not group:
                continue
            if device == "cuda":
                torch.cuda.synchronize()
            t = time.perf_counter()
            found = [seg(group[0][1])] if batch == 1 else seg.batch([im for _, im in group])
            if device == "cuda":
                torch.cuda.synchronize()
            latency.append((time.perf_counter() - t) * 1000 / len(group))
            for (r, im), inst in zip(group, found):
                yield r, im, inst

    for n, (r, image, instances) in enumerate(results()):
        mine = []
        for inst in instances:
            rle = mask_utils.encode(np.asfortranarray(inst.mask.astype(np.uint8)))
            rle["counts"] = rle["counts"].decode("ascii")
            x0, y0, x1, y1 = inst.box
            mine.append({"image_id": r["image_id"], "category_id": CLASS_ID[inst.category], "category": inst.category,
                         "score": inst.score, "bbox": [x0, y0, x1 - x0, y1 - y0], "segmentation": rle})
        per_image_dets[r["image_id"]] = mine
        dets.extend(mine)
        if n < args.check_direct:  # the operating point taken by filtering must equal a direct run at that threshold
            seg.threshold = args.threshold
            direct = seg(image)
            seg.threshold = args.ap_threshold
            filtered = [d for d in mine if d["score"] >= args.threshold]
            a = sorted((d["category"], round(d["score"], 5)) for d in filtered)
            b = sorted((i.category, round(i.score, 5)) for i in direct)
            direct_checked += 1
            if a != b:
                direct_mismatch.append(r["image_id"])
        if args.progress and (n + 1) % args.progress == 0:
            print(f"{n + 1}/{len(rows)} images, {time.perf_counter() - started:.0f} s", flush=True)
    wall = time.perf_counter() - started

    for d in dets:
        d["segmentation"] = dict(d["segmentation"])
    ap = coco_eval([im for im in gt_images if im["id"] in per_image_dets],
                   [a for a in gt_anns if a["image_id"] in per_image_dets],
                   [{k: v for k, v in d.items() if k != "category"} for d in dets])
    operating = operating_points(per_image_dets, gts_by_image, [args.threshold, *(SWEEP if args.sweep else ())])

    support = {c: sum(1 for i in per_image_dets for g in gts_by_image[i] if g["category"] == c and not g["iscrowd"])
               for c in CLASSES}
    result = {
        "benchmark": manifest_path.stem,
        "classes": CLASSES,
        "scope": f"COCO val2017 single-image detection/segmentation for {len(CLASSES)} classes; "
                 "not room-level accuracy, not geometry",
        "git_sha": args.git_sha or _git_sha(),
        "manifest": {"path": str(manifest_path.name), "sha256": sha256_file(manifest_path), "split": args.split,
                     "images": len(per_image_dets), "gt_instances": support, "hash_mismatches": hash_mismatch},
        "config": {"model": args.model, "weights_sha256": sha256_file(weights), "device": device,
                   "device_label": seg.device_label, "precision": seg.precision, "tf32": tf32,
                   "input_resolution": seg.resolution, "antialias": seg.antialias, "dedup_iou": seg.dedup_iou,
                   "batch": batch, "production_threshold": args.threshold,
                   "ap_min_score": args.ap_threshold, "preprocessing": "movelogic_cv.imageio.decode (EXIF transpose, "
                   "RGB, max side 1280) then Segmenter (rfdetr predict, COCO name mapping, mask >= 64 px, "
                   "duplicate suppression at dedup_iou)", "matching": "one-to-one Hungarian, mask IoU >= 0.5, same class"},
        "environment": {"python": platform.python_version(), "torch": torch.__version__, "torch_cuda": torch.version.cuda,
                        "rfdetr": seg.version, "gpu": torch.cuda.get_device_name(0) if device == "cuda" else None,
                        "cpu_threads": args.threads, "host": platform.machine()},
        "coco_eval": ap,
        "operating_points": operating,
        "latency_ms_per_image": {**_percentiles(latency), "what": "Segmenter call on a decoded image (predict + "
                                 "mapping + suppression), at the AP min score, after warmup; cuda synchronized; "
                                 "with batch > 1 the batch time divided by its size"},
        "peak_rss_mib": peak_rss_mib(),
        "wall_s": round(wall, 1),
        "direct_threshold_check": {"images": direct_checked, "mismatched_image_ids": direct_mismatch},
    }
    if device == "cuda":
        result["vram_mib"] = {"max_allocated": round(torch.cuda.max_memory_allocated() / 2**20, 1),
                              "max_reserved": round(torch.cuda.max_memory_reserved() / 2**20, 1)}
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, indent=1) + "\n")
    if args.save_dets:
        Path(args.save_dets).write_text(json.dumps({"device": device, "dets": dets}))
    op = operating[f"{args.threshold:.2f}"]
    print(json.dumps({"split": args.split, "images": len(per_image_dets),
                      "bbox_AP": ap["bbox"] and ap["bbox"]["AP"], "mask_AP": ap["segm"] and ap["segm"]["AP"],
                      "mask_AP50": ap["segm"] and ap["segm"]["AP50"], "op": op["micro"], "macro_f1": op["macro_f1"],
                      "errors": {k: v for k, v in op["errors"].items() if k.startswith(("fp_", "fn_"))},
                      "matched_mask_iou": op["errors"]["matched_mask_iou"]["mean"],
                      "latency": result["latency_ms_per_image"].get("p50"), "vram": result.get("vram_mib"),
                      "direct_mismatch": len(direct_mismatch)}))


# ---- parity between two runs ------------------------------------------------------------------------------
def box_iou(a, b) -> float:
    ax0, ay0, aw, ah = a
    bx0, by0, bw, bh = b
    iw = max(0.0, min(ax0 + aw, bx0 + bw) - max(ax0, bx0))
    ih = max(0.0, min(ay0 + ah, by0 + bh) - max(ay0, by0))
    inter = iw * ih
    union = aw * ah + bw * bh - inter
    return inter / union if union > 0 else 0.0


def parity(path_a: str, path_b: str, threshold: float) -> dict:
    from pycocotools import mask as mask_utils
    from scipy.optimize import linear_sum_assignment

    a = json.loads(Path(path_a).read_text())
    b = json.loads(Path(path_b).read_text())
    by_image: dict[int, tuple[list, list]] = {}
    for d in a["dets"]:
        by_image.setdefault(d["image_id"], ([], []))[0].append(d)
    for d in b["dets"]:
        by_image.setdefault(d["image_id"], ([], []))[1].append(d)
    ious_mask, ious_box, score_diff, count_equal, unmatched = [], [], [], 0, 0
    for da, db in by_image.values():
        da = [d for d in da if d["score"] >= threshold]
        db = [d for d in db if d["score"] >= threshold]
        count_equal += len(da) == len(db)
        if da and db:
            ra = [{"size": d["segmentation"]["size"], "counts": d["segmentation"]["counts"].encode()} for d in da]
            rb = [{"size": d["segmentation"]["size"], "counts": d["segmentation"]["counts"].encode()} for d in db]
            iou = np.asarray(mask_utils.iou(ra, rb, [0] * len(rb))).reshape(len(da), len(db))
            same = np.array([[x["category"] == y["category"] for y in db] for x in da])
            rows, cols = linear_sum_assignment(np.where(same, iou, -1.0), maximize=True)
            matched = 0
            for r, c in zip(rows, cols):
                if same[r, c] and iou[r, c] > 0:
                    matched += 1
                    ious_mask.append(float(iou[r, c]))
                    ious_box.append(box_iou(da[r]["bbox"], db[c]["bbox"]))
                    score_diff.append(abs(da[r]["score"] - db[c]["score"]))
            unmatched += len(da) + len(db) - 2 * matched
        else:
            unmatched += len(da) + len(db)
    return {"devices": [a["device"], b["device"]], "threshold": threshold, "images": len(by_image),
            "images_with_equal_count": count_equal, "matched_pairs": len(ious_mask), "unmatched_detections": unmatched,
            "mean_mask_iou": _r(np.mean(ious_mask)) if ious_mask else None,
            "min_mask_iou": _r(np.min(ious_mask)) if ious_mask else None,
            "mean_box_iou": _r(np.mean(ious_box)) if ious_box else None,
            "median_score_abs_diff": _r(np.median(score_diff), 5) if score_diff else None,
            "p95_score_abs_diff": _r(np.percentile(score_diff, 95), 5) if score_diff else None,
            "max_score_abs_diff": _r(np.max(score_diff), 5) if score_diff else None}


def add_segmenter_args(parser) -> None:
    from movelogic_cv.models import DEFAULT_DEDUP_IOU, PRECISIONS, SEG_MODELS

    parser.add_argument("--model", default="rf-detr-seg-nano", choices=sorted(SEG_MODELS))
    parser.add_argument("--device", default="cuda", choices=("cpu", "cuda", "auto"))
    parser.add_argument("--precision", default="fp32", choices=PRECISIONS)
    parser.add_argument("--tf32", default="default", choices=("default", "on", "off"))
    parser.add_argument("--dedup-iou", type=float, default=DEFAULT_DEDUP_IOU, help="0 disables suppression")
    parser.add_argument("--antialias", action="store_true", help="antialiased resize to the model input")
    parser.add_argument("--resolution", type=int, default=0, help="square input side; 0 = model default")


def coldstart(args, t_main: float) -> None:
    """Cold start of one fresh process: import time, model load, first image, then warm calls on that image."""
    import torch

    from movelogic_cv.imageio import decode

    tf32 = set_tf32(args.tf32)
    t_import = time.time()
    seg = make_segmenter(args, args.threshold)
    cuda = seg.device == "cuda"
    if cuda:
        torch.cuda.synchronize()
    t_loaded = time.time()
    image = decode("cold", Path(args.image).read_bytes()).image
    seg(image)
    if cuda:
        torch.cuda.synchronize()
    t_first = time.time()
    warm = []
    for _ in range(args.warm):
        t = time.perf_counter()
        seg(image)
        if cuda:
            torch.cuda.synchronize()
        warm.append((time.perf_counter() - t) * 1000)
    out = {"model": args.model, "device": seg.device, "precision": seg.precision, "tf32": tf32,
           "interpreter_start_to_main_s": round(t_main - args.t0, 3),
           "imports_s": round(t_import - t_main, 3), "model_load_s": round(t_loaded - t_import, 3),
           "first_image_s": round(t_first - t_loaded, 3), "process_start_to_first_result_s": round(t_first - args.t0, 3),
           "warm_same_image_ms": _percentiles(warm), "peak_rss_mib": peak_rss_mib()}
    if cuda:
        out["vram_mib"] = {"max_allocated": round(torch.cuda.max_memory_allocated() / 2**20, 1),
                           "max_reserved": round(torch.cuda.max_memory_reserved() / 2**20, 1)}
    print(json.dumps(out))


def main() -> None:
    t_main = time.time()
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    m = sub.add_parser("manifest")
    m.add_argument("--coco", required=True)
    m.add_argument("--out", default="")
    r = sub.add_parser("run")
    r.add_argument("--coco", required=True)
    r.add_argument("--manifest", default="")
    r.add_argument("--split", choices=("val", "test", "all"), required=True)
    add_segmenter_args(r)
    r.add_argument("--threshold", type=float, default=0.35, help="production operating point")
    r.add_argument("--ap-threshold", type=float, default=0.05, help="lowest score kept for AP")
    r.add_argument("--sweep", action="store_true", help=f"also report operating points at {SWEEP}")
    r.add_argument("--limit", type=int, default=0)
    r.add_argument("--warmup", type=int, default=5)
    r.add_argument("--threads", type=int, default=8)
    r.add_argument("--check-direct", type=int, default=0, help="images to re-run directly at --threshold")
    r.add_argument("--progress", type=int, default=250)
    r.add_argument("--save-dets", default="")
    r.add_argument("--git-sha", default="")
    r.add_argument("--out", required=True)
    r.add_argument("--batch", type=int, default=1, help="images per segmenter call (Segmenter.batch)")
    c = sub.add_parser("coldstart", help="process start -> imports -> model loaded -> first image, one process")
    add_segmenter_args(c)
    c.add_argument("--t0", type=float, required=True, help="time.time() taken by the shell right before launching")
    c.add_argument("--image", required=True)
    c.add_argument("--threshold", type=float, default=0.35)
    c.add_argument("--warm", type=int, default=20, help="warm calls on the same image after the first")
    b = sub.add_parser("bootstrap", help="paired image bootstrap of mask AP between saved runs (first = reference)")
    b.add_argument("dets", nargs="+")
    b.add_argument("--coco", required=True)
    b.add_argument("--manifest", default="")
    b.add_argument("--split", choices=("val", "test"), default="val")
    b.add_argument("--resamples", type=int, default=200)
    b.add_argument("--category", choices=CLASSES, help="mask AP of this class only (default: all classes)")
    b.add_argument("--seed", type=int, default=0)
    b.add_argument("--out", required=True)
    o = sub.add_parser("ops", help="fine threshold grid on a saved run and the stage C threshold rule")
    o.add_argument("dets")
    o.add_argument("--coco", required=True)
    o.add_argument("--manifest", default="")
    o.add_argument("--split", choices=("val", "test"), default="val")
    o.add_argument("--reference", required=True, help="result JSON of the reference run (E00)")
    o.add_argument("--reference-threshold", type=float, default=0.35)
    o.add_argument("--start", type=float, default=0.2)
    o.add_argument("--stop", type=float, default=0.6)
    o.add_argument("--step", type=float, default=0.01)
    o.add_argument("--out", required=True)
    p = sub.add_parser("parity")
    p.add_argument("a")
    p.add_argument("b")
    p.add_argument("--threshold", type=float, default=0.35)
    for sp in (m, r, c, b, o):
        sp.add_argument("--class-set", default="indoor4", choices=sorted(CLASS_SETS),
                        help="indoor4 (default, the v2 categories) or indoor6 (+ tv, refrigerator)")
    args = parser.parse_args()
    if getattr(args, "class_set", "indoor4") != "indoor4":
        use_class_set(args.class_set)
    if hasattr(args, "manifest") and not args.manifest:
        args.manifest = str(DEFAULT_MANIFEST)
    if args.command == "manifest":
        build_manifest(Path(args.coco), Path(args.out or DEFAULT_MANIFEST))
    elif args.command == "run":
        run(args)
    elif args.command == "ops":
        ops(args)
    elif args.command == "bootstrap":
        bootstrap(args)
    elif args.command == "coldstart":
        coldstart(args, t_main)
    else:
        print(json.dumps(parity(args.a, args.b, args.threshold), indent=1))


if __name__ == "__main__":
    main()
