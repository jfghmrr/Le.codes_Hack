"""Fixture tests for the COCO benchmark's matching and metric code (no images, no weights)."""

import sys
from pathlib import Path

import numpy as np
import pytest

pytest.importorskip("pycocotools")  # bench dependency group
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bench"))

from pycocotools import mask as mask_utils  # noqa: E402

import coco_bench as cb  # noqa: E402


def rle(x0, y0, x1, y1, size=(40, 40)):
    m = np.zeros(size, dtype=np.uint8)
    m[y0:y1, x0:x1] = 1
    return mask_utils.encode(np.asfortranarray(m))


def test_one_to_one_matching_by_class_and_iou():
    gts = [{"category": "chair", "rle": rle(0, 0, 10, 10)},
           {"category": "chair", "rle": rle(20, 0, 30, 10)},
           {"category": "sofa", "rle": rle(0, 20, 20, 40)}]
    dets = [{"category": "chair", "score": 0.9, "rle": rle(0, 0, 10, 10)},  # TP
            {"category": "chair", "score": 0.8, "rle": rle(0, 0, 10, 9)},  # duplicate of the same chair: FP
            {"category": "table", "score": 0.7, "rle": rle(0, 20, 20, 40)},  # sofa labelled table: FP + sofa FN
            {"category": "chair", "score": 0.6, "rle": rle(20, 0, 30, 4)}]  # IoU 0.4 < 0.5: FP, chair FN
    counts = cb.match_image(gts, dets)
    assert counts["chair"] == {"tp": 1, "fp": 2, "fn": 1}
    assert counts["sofa"] == {"tp": 0, "fp": 0, "fn": 1}
    assert counts["table"] == {"tp": 0, "fp": 1, "fn": 0}
    assert counts["bed"] == {"tp": 0, "fp": 0, "fn": 0}


def test_hungarian_beats_greedy():
    # Greedy by score would give the 0.9 detection to the GT it overlaps most and leave the other one unmatched.
    gts = [{"category": "chair", "rle": rle(0, 0, 10, 10)}, {"category": "chair", "rle": rle(4, 0, 14, 10)}]
    dets = [{"category": "chair", "score": 0.9, "rle": rle(2, 0, 12, 10)},
            {"category": "chair", "score": 0.8, "rle": rle(0, 0, 9, 10)}]
    assert cb.match_image(gts, dets)["chair"] == {"tp": 2, "fp": 0, "fn": 0}


def test_detection_inside_crowd_region_is_ignored():
    gts = [{"category": "chair", "rle": rle(0, 0, 40, 40), "iscrowd": 1}]
    dets = [{"category": "chair", "score": 0.9, "rle": rle(5, 5, 15, 15)}]
    assert cb.match_image(gts, dets)["chair"] == {"tp": 0, "fp": 0, "fn": 0}


def test_summary_precision_recall_and_rates():
    per_image = [{"chair": {"tp": 3, "fp": 1, "fn": 1}, "sofa": {"tp": 1, "fp": 0, "fn": 1},
                  "bed": {"tp": 0, "fp": 0, "fn": 0}, "table": {"tp": 0, "fp": 1, "fn": 0}},
                 {"chair": {"tp": 0, "fp": 0, "fn": 2}, "sofa": {"tp": 0, "fp": 0, "fn": 0},
                  "bed": {"tp": 0, "fp": 0, "fn": 0}, "table": {"tp": 0, "fp": 0, "fn": 0}}]
    s = cb.summarize_counts(per_image)
    assert s["per_class"]["chair"] == {"support": 6, "tp": 3, "fp": 1, "fn": 3, "precision": 0.75, "recall": 0.5,
                                       "f1": 0.6}
    assert s["per_class"]["bed"]["precision"] is None and s["per_class"]["bed"]["f1"] is None
    assert s["per_class"]["table"]["f1"] == 0.0
    assert s["micro"]["precision"] == round(4 / 6, 4) and s["micro"]["recall"] == 0.5
    assert s["fp_per_image"] == 1.0 and s["fn_per_image"] == 2.0


def test_coco_eval_perfect_and_empty():
    images = [{"id": 1, "width": 40, "height": 40}]
    r = rle(0, 0, 10, 10)
    anns = [{"id": 1, "image_id": 1, "category_id": cb.CLASS_ID["chair"], "bbox": [0, 0, 10, 10], "area": 100,
             "iscrowd": 0, "segmentation": {"size": r["size"], "counts": r["counts"].decode()}}]
    det = {"image_id": 1, "category_id": cb.CLASS_ID["chair"], "bbox": [0, 0, 10, 10], "score": 0.9,
           "segmentation": {"size": r["size"], "counts": r["counts"].decode()}}
    result = cb.coco_eval(images, anns, [det])
    assert result["bbox"]["AP"] == 1.0 and result["segm"]["AP"] == 1.0
    assert result["segm"]["per_class"]["chair"]["AP50"] == 1.0
    assert cb.coco_eval(images, anns, [])["segm"] is None


def test_split_is_deterministic_and_balanced():
    splits = [cb.split_of(i) for i in range(5000)]
    assert splits == [cb.split_of(i) for i in range(5000)]
    assert 0.45 < splits.count("val") / len(splits) < 0.55


def test_box_iou():
    assert cb.box_iou([0, 0, 10, 10], [0, 0, 10, 10]) == 1.0
    assert cb.box_iou([0, 0, 10, 10], [5, 0, 10, 10]) == pytest.approx(50 / 150)


def test_error_breakdown_separates_confusion_duplicates_and_misses():
    gts = [{"category": "chair", "rle": rle(0, 0, 10, 10)},
           {"category": "sofa", "rle": rle(0, 20, 20, 40)},
           {"category": "bed", "rle": rle(25, 25, 40, 40)},
           {"category": "table", "rle": rle(20, 0, 40, 15)}]
    dets = [{"category": "chair", "score": 0.9, "rle": rle(0, 0, 10, 10)},  # TP, IoU 1
            {"category": "chair", "score": 0.8, "rle": rle(0, 0, 10, 9)},  # same-class duplicate of that chair
            {"category": "table", "score": 0.75, "rle": rle(0, 0, 10, 10)},  # cross-class duplicate of that chair
            {"category": "table", "score": 0.7, "rle": rle(0, 20, 20, 40)},  # sofa labelled table
            {"category": "bed", "score": 0.6, "rle": rle(0, 10, 5, 15)},  # nothing there: background
            {"category": "table", "score": 0.5, "rle": rle(20, 0, 40, 12)}]  # table TP, IoU 0.8
    e = cb.error_breakdown(gts, dets)
    assert sorted(round(v, 3) for v in e["matched_iou"]) == [0.8, 1.0]
    assert e["confusion"]["table"]["sofa"] == 1 and sum(sum(r.values()) for r in e["confusion"].values()) == 1
    assert (e["duplicate_same_class"], e["duplicate_cross_class"], e["background"]) == (1, 1, 1)
    assert e["misclassified"] == {"chair": 0, "sofa": 1, "bed": 0, "table": 0}
    assert e["missed"] == {"chair": 0, "sofa": 0, "bed": 1, "table": 0}
    # the same split agrees with match_image's totals
    counts = cb.match_image(gts, dets)
    assert sum(c["fp"] for c in counts.values()) == 4 and sum(c["fn"] for c in counts.values()) == 2
    s = cb.summarize_errors([e, e])
    assert s["fp_wrong_class"] == 2 and s["fn_missed"] == 2 and s["fn_missed_per_image"] == 1.0
    assert s["matched_mask_iou"]["mean"] == 0.9


def test_error_breakdown_ignores_detections_in_crowd_regions():
    gts = [{"category": "chair", "rle": rle(0, 0, 40, 40), "iscrowd": 1}]
    dets = [{"category": "chair", "score": 0.9, "rle": rle(5, 5, 15, 15)}]
    e = cb.error_breakdown(gts, dets)
    assert e["background"] == 0 and e["matched_iou"] == []
