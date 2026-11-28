"""Stage E bench helpers: LVIS federated metrics, extended-pass detections and the report tables.
Needs the `bench` dependency group (pycocotools); no weights and no images."""

import sys
from pathlib import Path

import numpy as np
import pytest

pytest.importorskip("pycocotools")  # bench dependency group
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bench"))
import lvis_bench as lb  # noqa: E402
from pycocotools import mask as mask_utils  # noqa: E402

from movelogic_cv import categories as cat  # noqa: E402
from movelogic_cv.models import Instance  # noqa: E402


def _mask(x0, x1, y0=4, y1=28, size=32):
    m = np.zeros((size, size), dtype=bool)
    m[y0:y1, x0:x1] = True
    return m


def _inst(category, score, mask, **kw):
    ys, xs = np.nonzero(mask)
    return Instance(category, score, (float(xs.min()), float(ys.min()), float(xs.max()) + 1, float(ys.max()) + 1), mask,
                    **kw)


# ---- LVIS federated metrics -----------------------------------------------------------------------------------------


def test_prompts_evaluated_are_the_production_prompts():
    assert lb.PROMPTS["v1"] == cat.OPEN_VOCAB_PROMPTS
    assert set(cat.OPEN_VOCAB_PROMPTS) >= {r.label for r in cat.emitted_rules(cat.OPEN_VOCAB_MODEL)}


def test_greedy_match_in_score_order_takes_best_free_iou():
    iou = np.array([[0.6, 0.9], [0.0, 0.8], [0.55, 0.0]])
    assert lb.greedy_match(iou, 0.5) == [1, -1, 0]
    assert lb.greedy_match(iou, 0.7) == [1, -1, -1]


def test_average_precision_matches_coco_interpolation():
    assert lb.average_precision(np.array([0.9, 0.8]), np.array([True, True]), 2) == pytest.approx(1.0)
    # one hit then one miss with 2 ground truths: precision 1 up to recall 0.5, nothing beyond
    assert lb.average_precision(np.array([0.9, 0.8]), np.array([True, False]), 2) == pytest.approx(51 / 101)
    assert lb.average_precision(np.array([]), np.array([], dtype=bool), 0) is None


def _gt(label, x0, y0, x1, y1, size=(40, 40)):
    m = np.zeros(size, dtype=np.uint8)
    m[y0:y1, x0:x1] = 1
    return {"label": label, "bbox": [x0, y0, x1 - x0, y1 - y0], "rle": mask_utils.encode(np.asfortranarray(m))}


def _det(label, score, x0, y0, x1, y1):
    return {**_gt(label, x0, y0, x1, y1), "score": score}


def test_federated_evaluation_counts_only_verified_images():
    rows = [{"image_id": 1, "pos": {"desk": 1}, "neg": [], "nex": []},  # desk verified, one desk
            {"image_id": 2, "pos": {}, "neg": ["desk"], "nex": []},  # verified absent: a desk here is an FP
            {"image_id": 3, "pos": {}, "neg": [], "nex": []},  # unverified: ignored entirely
            {"image_id": 4, "pos": {"desk": 1}, "neg": [], "nex": ["desk"]}]  # not exhaustive: extra desks ignored
    gts = {1: [_gt("desk", 0, 0, 10, 10), _gt("table", 20, 20, 30, 30)], 2: [], 3: [], 4: [_gt("desk", 0, 0, 10, 10)]}
    dets = {1: [_det("desk", 0.9, 0, 0, 10, 10), _det("desk", 0.6, 20, 20, 30, 30)],  # TP; FP covering a table
            2: [_det("desk", 0.8, 0, 0, 10, 10)], 3: [_det("desk", 0.99, 0, 0, 10, 10)],
            4: [_det("desk", 0.7, 0, 0, 10, 10), _det("desk", 0.5, 20, 20, 30, 30)]}
    ev = lb.evaluate_label("desk", rows, gts, dets)
    assert ev["support"] == 2 and ev["images"] == 3
    assert sorted(ev["at50"]["score"]) == [0.6, 0.7, 0.8, 0.9]  # 0.99 (unverified) and 0.5 (not exhaustive) dropped
    op = lb.operating_point(ev["at50"], ev["support"], 0.65)
    assert (op["tp"], op["fp"], op["fn"]) == (2, 1, 0)
    op = lb.operating_point(ev["at50"], ev["support"], 0.0)
    assert op["confused_with"] == {"table": 1} and op["agnostic_precision"] == pytest.approx(0.75)
    assert lb.best_threshold(ev["at50"], ev["support"]) == 0.7  # F1 0.8 on 0.61..0.70; ties go to the higher


def test_decision_rule_bars():
    def op(p, r, agnostic=None):
        return {"precision": p, "recall": r, "agnostic_precision": agnostic}

    assert lb.decide(29, op(0.99, 0.99)) == "none"
    assert lb.decide(30, op(0.70, 0.40)) == "category"
    assert lb.decide(30, op(0.69, 0.40)) == "subtype"
    assert lb.decide(30, op(0.50, 0.24, 0.70)) == "obstacle"
    assert lb.decide(30, op(0.40, 0.24, 0.69)) == "none"
    assert lb.decide(100, None) == "none"


def test_extended_dets_replace_refined_labels():
    legacy = [_inst("chair", 0.9, _mask(0, 8)), _inst("table", 0.8, _mask(8, 16))]
    refined = [(0, _inst("armchair", 0.4, _mask(0, 8), label="armchair"))]
    new = [_inst("unknown", 0.5, _mask(24, 32), subtype="television", label="television")]
    dets = lb.extended_dets(7, legacy, new, refined)
    assert [(d["label"], d["score"], d["origin"]) for d in dets] == [
        ("armchair", 0.4, "refined"), ("table", 0.8, "v2"), ("television", 0.5, "new")]
    assert all("segmentation" in d for d in dets)


def test_coco_bench_class_set_switch_and_restore():
    import coco_bench as cb

    try:
        cb.use_class_set("indoor6")
        assert cb.CLASSES == ["chair", "sofa", "bed", "table", "television", "refrigerator"]
        assert cb.coco_category_map({"categories": [{"id": 62, "name": "tv"}, {"id": 1, "name": "person"}]}) == \
            {62: "television"}
        assert cb.DEFAULT_MANIFEST.name == "coco-indoor6-v1.jsonl"
    finally:
        cb.use_class_set("indoor4")
    assert cb.CLASSES == ["chair", "sofa", "bed", "table"] and cb.DEFAULT_MANIFEST.name == "coco-indoor4-v1.jsonl"
    with pytest.raises(ValueError):
        cb.use_class_set("indoor99")


def test_lvis_split_matches_coco_split():
    import coco_bench as cb

    assert all(lb.split_of(i) == cb.split_of(i) for i in range(1, 500))


def test_extended_report_tables_from_result_files(tmp_path):
    import extended_report as er

    op = {"precision": 0.9, "recall": 0.6, "f1": 0.72, "agnostic_precision": 0.9, "confused_with": {}}
    per_label = {label: {"bbox": {"support": 40, "AP": 0.5, "AP50": 0.7, "threshold": 0.2, "op": op},
                         "decision_rule": "category"} for label in lb.LABELS}
    result = {"manifest": {"sha256": "x"}, "thresholds_from": "best F1 on this split",
              "run": {"latency_ms_per_image": {"n": 3, "p50": 48.0, "p95": 50.0, "max": 51.0, "what": "w"},
                      "vram_mib": {"max_allocated": 771.3}, "images": 3},
              "per_label": per_label, "mask_quality": {"overall": {"n": 2, "mask_iou_median": 0.8}}}
    (tmp_path / "owl-v1-val.json").write_text(__import__("json").dumps(result))
    s = er.collect(tmp_path)
    assert list(s["lvis"]) == ["owl-v1-val"] and s["coco_indoor6"] == {} and s["extended_pass"] == {}
    assert s["lvis"]["owl-v1-val"]["per_label"]["desk"]["precision"] == 0.9
    assert s["lvis"]["owl-v1-val"]["cost"]["latency_ms_per_image"] == {"n": 3, "p50": 48.0, "p95": 50.0, "max": 51.0}
    assert len(s["class_map"]) == len(cat.EXTENDED_RULES)
    md = er.markdown(s)
    assert "| desk | 40 | 0.500 | 0.700 | - | 0.20 | 0.900 | 0.600 | 0.720 | 0.900 | category |" in md
    assert "| wardrobe | " in md and "not rooms" not in md.split("\n")[0]
