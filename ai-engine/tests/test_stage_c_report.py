"""The stage C report helpers turn result files into table rows without changing any number."""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bench"))

import stage_c_report as rep  # noqa: E402


def test_cold_start_is_the_median_of_repeats(tmp_path):
    rows = [{"process_start_to_first_result_s": t, "imports_s": 2.0, "model_load_s": 1.0, "first_image_s": 0.5,
             "warm_same_image_ms": {"p50": w}, "peak_rss_mib": r, "vram_mib": {"max_allocated": 1}}
            for t, w, r in ((4.0, 12.0, 100.0), (5.0, 13.0, 120.0), (4.5, 11.0, 110.0))]
    (tmp_path / "cold-x.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows))
    c = rep.cold(tmp_path, "cold-x")
    assert c["repeats"] == 3 and c["process_start_to_first_result_s"] == 4.5
    assert c["warm_same_image_p50_ms"] == 12.0 and c["peak_rss_mib"] == 120.0
    assert rep.cold(tmp_path, None) is None and rep.cold(tmp_path, "missing") is None


def test_operating_point_summary_copies_the_numbers():
    per_class = {c: {"recall": 0.5, "precision": 0.75} for c in rep.CLASSES}
    errors = {"matched_mask_iou": {"mean": 0.8}, "fp_wrong_class": 1, "fp_duplicate_same_class": 2,
              "fp_duplicate_cross_class": 0, "fp_background": 3, "fn_missed": 4, "fn_misclassified": 1,
              "confusion_det_vs_gt": {}}
    op = {"micro": {"precision": 0.6, "recall": 0.5, "f1": 0.5455, "tp": 6, "fp": 4, "fn": 6}, "macro_f1": 0.55,
          "fp_per_image": 0.4, "fn_per_image": 0.6, "per_class": per_class, "errors": errors}
    s = rep.op_summary(op)
    assert (s["precision"], s["recall"], s["f1"], s["fp_per_image"], s["fn_per_image"]) == (0.6, 0.5, 0.5455, 0.4, 0.6)
    assert s["recall_per_class"]["table"] == 0.5 and s["matched_mask_iou"] == 0.8 and s["fp_background"] == 3
    assert rep.pct(0.4218) == "42.2" and rep.pct(None) == "-"
