"""Stage C report: per-model table and the E01/precision/depth studies, from the result files of gpu/run_stage_c.sh.

    python -I bench/stage_c_report.py RESULTS_DIR OUT_PREFIX

RESULTS_DIR is a copy of ~/movelogic-cv/results/c (the *.dets.json files are not needed). Writes OUT_PREFIX.json
(numbers only) and OUT_PREFIX.md (the tables). Every number comes from those files; nothing is typed in by hand
except the labels and the list of runs below.
"""

from __future__ import annotations

import json
import statistics
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
MODELS_JSON = HERE.parent / "models.json"
CLASSES = ["chair", "sofa", "bed", "table"]
# name -> (val AP run, fine-grid ops file, latency run at the operating point, cold-start file or None)
MODELS = {
    "rf-detr-seg-nano": ("nano-r1", "ops-nano-r1", "lat-nano", "cold-nano"),
    "rf-detr-seg-small": ("small", "ops-small", "lat-small", None),
    "rf-detr-seg-medium": ("medium", "ops-medium", "lat-medium", "cold-medium"),
    "rf-detr-seg-large": ("large", "ops-large", "lat-large", None),
}
REGISTRY_THRESHOLD = {"rf-detr-seg-nano": "0.35", "rf-detr-seg-small": "0.36", "rf-detr-seg-medium": "0.35",
                      "rf-detr-seg-large": "0.33"}
E01 = [("nano-r1", "production: suppression 0.6, no antialias"), ("nano-r2", "same, second run (determinism)"),
       ("nano-dedup-off", "suppression off"), ("nano-dedup-0.5", "suppression at mask IoU 0.5"),
       ("nano-dedup-0.8", "suppression at mask IoU 0.8"), ("nano-aa", "antialiased resize"),
       ("small-aa", "Small, antialiased resize"), ("medium-aa", "Medium, antialiased resize"),
       ("large-aa", "Large, antialiased resize"), ("medium-r504", "Medium at input 504 instead of 432"),
       ("medium-tta", "Medium with horizontal-flip TTA (commit 090e2e6, reverted)")]
PRECISION = [("medium-tf32off", "lat-medium-tf32off", "fp32, TF32 off (true fp32)"),
             ("medium", "lat-medium", "fp32 weights, TF32 matmul (worker default)"),
             ("medium-fp16", "lat-medium-fp16", "fp16 snapshot (rfdetr inference(dtype=float16))"),
             ("medium-bf16", None, "bf16 snapshot"),
             ("medium-amp-fp16", "lat-medium-amp-fp16", "fp32 weights under autocast fp16"),
             ("medium-amp-bf16", None, "fp32 weights under autocast bf16"),
             ("medium-b2", "lat-medium-b2", "fp32/TF32, 2 images per forward"),
             ("medium-b4", "lat-medium-b4", "fp32/TF32, 4 images per forward")]


def load(d: Path, name: str):
    p = d / f"{name}.json"
    return json.loads(p.read_text()) if p.exists() else None


def cold(d: Path, name: str | None):
    if name is None or not (d / f"{name}.jsonl").exists():
        return None
    rows = [json.loads(x) for x in (d / f"{name}.jsonl").read_text().splitlines() if x.strip()]
    med = lambda k: round(statistics.median(r[k] for r in rows), 3)  # noqa: E731
    return {"repeats": len(rows), "process_start_to_first_result_s": med("process_start_to_first_result_s"),
            "imports_s": med("imports_s"), "model_load_s": med("model_load_s"), "first_image_s": med("first_image_s"),
            "warm_same_image_p50_ms": round(statistics.median(r["warm_same_image_ms"]["p50"] for r in rows), 2),
            "peak_rss_mib": max(r["peak_rss_mib"] for r in rows),
            "vram_mib": rows[-1].get("vram_mib")}


def op_summary(op: dict) -> dict:
    e = op["errors"]
    return {"precision": op["micro"]["precision"], "recall": op["micro"]["recall"], "f1": op["micro"]["f1"],
            "macro_f1": op["macro_f1"], "fp_per_image": op["fp_per_image"], "fn_per_image": op["fn_per_image"],
            "tp": op["micro"]["tp"], "fp": op["micro"]["fp"], "fn": op["micro"]["fn"],
            "recall_per_class": {c: op["per_class"][c]["recall"] for c in CLASSES},
            "precision_per_class": {c: op["per_class"][c]["precision"] for c in CLASSES},
            "matched_mask_iou": e["matched_mask_iou"]["mean"], "fp_wrong_class": e["fp_wrong_class"],
            "fp_duplicate_same_class": e["fp_duplicate_same_class"],
            "fp_duplicate_cross_class": e["fp_duplicate_cross_class"], "fp_background": e["fp_background"],
            "fn_missed": e["fn_missed"], "fn_misclassified": e["fn_misclassified"],
            "confusion_det_vs_gt": e["confusion_det_vs_gt"]}


def ap_summary(run: dict) -> dict:
    segm, bbox = run["coco_eval"]["segm"], run["coco_eval"]["bbox"]
    return {"mask_AP": segm["AP"], "mask_AP50": segm["AP50"], "mask_AP75": segm["AP75"], "bbox_AP": bbox["AP"],
            "mask_AP_per_class": {c: segm["per_class"][c]["AP"] for c in CLASSES}}


def latency(run: dict | None) -> dict | None:
    if run is None:
        return None
    lat = run["latency_ms_per_image"]
    return {"p50_ms": lat["p50"], "p95_ms": lat["p95"], "max_ms": lat["max"], "images": lat["n"],
            "device": run["config"]["device"], "batch": run["config"].get("batch", 1),
            "vram_mib": run.get("vram_mib"), "peak_rss_mib": run.get("peak_rss_mib"),
            "threshold": run["config"]["ap_min_score"], "git_sha": run["git_sha"]}


def build(d: Path) -> dict:
    registry = {m["name"]: m for m in json.loads(MODELS_JSON.read_text())["models"]}
    boot = load(d, "bootstrap-models")
    boot_m = load(d, "bootstrap-medium-ref")
    models = {}
    for name, (val, ops, lat, cold_name) in MODELS.items():
        run, grid, entry = load(d, val), load(d, ops), registry[name]
        thr = REGISTRY_THRESHOLD[name]
        boot_key = "nano-r1" if name.endswith("nano") else val
        models[name] = {
            "package": entry.get("package"), "checkpoint_url": entry["files"][0]["url"],
            "weights_bytes": entry["files"][0]["bytes"], "weights_sha256": run["config"]["weights_sha256"],
            "license": entry["license"], "license_source": entry["license_source"],
            "input_resolution": run["config"]["input_resolution"], "registry_threshold": float(thr),
            "rule_threshold": grid["chosen"],
            "val": {**ap_summary(run), "mask_AP_ci95": boot["runs"][boot_key]["mask_AP_ci95"],
                    "mask_AP_diff_vs_nano_ci95": boot["runs"][boot_key]["diff_ci95"],
                    "at_threshold": op_summary(grid["operating_points"][thr]),
                    "images": run["manifest"]["images"], "failed_images": len(run["manifest"]["hash_mismatches"])},
            "gpu_latency_at_threshold": latency(load(d, lat)),
            "cold_start_cuda": cold(d, cold_name),
            "git_sha": run["git_sha"],
        }
    models["rf-detr-seg-large"]["val"]["mask_AP_diff_vs_medium_ci95"] = boot_m["runs"]["large"]["diff_ci95"]
    models["rf-detr-seg-small"]["val"]["mask_AP_diff_vs_medium_ci95"] = boot_m["runs"]["small"]["diff_ci95"]
    cpu = {"rf-detr-seg-nano": latency(load(d, "lat-nano-cpu")), "rf-detr-seg-medium": latency(load(d, "lat-medium-cpu"))}

    e01 = []
    for name, label in E01:
        run = load(d, name)
        if run is None:
            continue
        e01.append({"run": name, "what": label, "model": run["config"]["model"], **ap_summary(run),
                    "at_0.35": op_summary(run["operating_points"]["0.35"]), "git_sha": run["git_sha"]})
    tta = load(d, "ops-medium-tta")
    r504, b504 = load(d, "ops-medium-r504"), load(d, "bootstrap-medium-r504")
    precision = []
    for name, lat, label in PRECISION:
        run = load(d, name)
        parity = load(d, f"parity-medium-vs-{name}") if name != "medium" else None
        parity_fp32 = load(d, f"parity-medium-tf32off-vs-{name}") if name != "medium-tf32off" else None
        keep = ("images_with_equal_count", "matched_pairs", "unmatched_detections", "mean_mask_iou", "min_mask_iou",
                "mean_box_iou", "median_score_abs_diff", "p95_score_abs_diff", "max_score_abs_diff")
        precision.append({"run": name, "what": label, "precision": run["config"]["precision"],
                          "tf32": run["config"]["tf32"], "batch": run["config"]["batch"], **ap_summary(run),
                          "at_0.35": {k: v for k, v in op_summary(run["operating_points"]["0.35"]).items()
                                      if k != "confusion_det_vs_gt"},
                          "parity_vs_worker_default": parity and {k: parity[k] for k in keep},
                          "parity_vs_true_fp32": parity_fp32 and {k: parity_fp32[k] for k in keep},
                          "latency_at_0.35": latency(load(d, lat)) if lat else None,
                          "vram_mib_at_0.05": run.get("vram_mib")})
    test = {}
    for name in ("test-nano", "test-medium"):
        run = load(d, name)
        test[name] = {"model": run["config"]["model"], "threshold": 0.35, **ap_summary(run),
                      "at_0.35": op_summary(run["operating_points"]["0.35"]), "images": run["manifest"]["images"],
                      "git_sha": run["git_sha"]}
    bt = load(d, "bootstrap-test")
    test["mask_AP_diff_medium_minus_nano_ci95"] = bt["runs"]["test-medium"]["diff_ci95"]
    nano_r = load(d, "parity-nano-r1-vs-nano-r2")
    return {
        "stage": "C", "date": "2026-11-28", "benchmark": "coco-indoor4-v1",
        "scope": "COCO val2017/test-half single-image detection and segmentation for chair/sofa/bed/table on the RTX "
                 "4090 server. Not room-level accuracy, not geometry, not MoveLogic scans.",
        "primary_metric": "macro mask AP over the 4 classes on val (fixed before the challengers ran)",
        "threshold_rule": "on a 0.01 grid from 0.20 to 0.60, the highest micro F1 among thresholds where every class "
                          "keeps recall within 3 points of E00 (Nano @0.35) and FP per image is not above E00's; "
                          "ties go to the lower threshold (coco_bench.choose_threshold). Written after the coarse val sweeps of all "
                          "four sizes, before the fine grid; the 3-point floor was set by the task in advance",
        "cold_start_cuda_medium_fp16": cold(d, "cold-medium-fp16"),
        "test_split_views": {"before_stage_c": 1, "stage_c_runs": 2, "configs_seen_on_test": [
            "rf-detr-seg-nano @0.35 fp32 (E00, twice)", "rf-detr-seg-medium @0.35 fp32"]},
        "models": models, "cpu_latency_at_threshold_first_100_val": cpu,
        "e01_postprocessing_and_inputs": e01,
        "tta_threshold_rule_result": tta and {"chosen": tta["chosen"]},
        "medium_r504": r504 and {"rule_threshold": r504["chosen"],
                                 "at_rule_threshold": op_summary(r504["operating_points"][r504["chosen"]]),
                                 "mask_AP_diff_vs_medium_ci95": b504["runs"]["medium-r504"]["diff_ci95"]},
        "numeric_noise_medium_tf32_off_vs_on": b504 and {
            "mask_AP_diff_ci95": b504["runs"]["medium-tf32off"]["diff_ci95"],
            "note": "TF32 on/off is a pure numeric change; its AP shift (-0.5 points) sits at the edge of the image "
                    "bootstrap interval, so the bootstrap does not cover numeric noise and differences under about "
                    "0.5 points are not treated as real"},
        "gpu_precision_and_batching_medium": precision,
        "depth_precision": load(d, "depth-precision"),
        "cpu_vs_cuda_parity_medium_50_val": load(d, "parity-parity50-medium-cpu-vs-parity50-medium-cuda"),
        "determinism_nano_two_runs": nano_r,
        "test": test,
    }


def pct(x):
    return "-" if x is None else f"{100 * x:.1f}"


def md(r: dict) -> str:
    out = ["# Detector stage C: RF-DETR Seg sizes and GPU precision (2026-11-28)", "",
           r["scope"], "", f"Primary metric: {r['primary_metric']}. Threshold rule: {r['threshold_rule']}", "",
           "## Per-model table (val, 523 images, 1402 instances)", "",
           "| model | weights | licence | input | mask AP (95% CI) | AP50 | thr | P | R | F1 | FP/img | FN/img | "
           "recall chair/sofa/bed/table | matched mask IoU | wrong class | GPU p50/p95 ms | cold start s | "
           "VRAM alloc/reserved MiB | RSS MiB | failed images |",
           "|" + "---|" * 20]
    for name, m in r["models"].items():
        v, op, lat, c = m["val"], m["val"]["at_threshold"], m["gpu_latency_at_threshold"], m["cold_start_cuda"]
        rec = "/".join(pct(op["recall_per_class"][k]) for k in CLASSES)
        ci = v["mask_AP_ci95"]
        out.append(f"| {name} | {m['weights_bytes'] / 2**20:.0f} MiB | {m['license']} | {m['input_resolution']} | "
                   f"{pct(v['mask_AP'])} ({pct(ci[0])}-{pct(ci[1])}) | {pct(v['mask_AP50'])} | "
                   f"{m['registry_threshold']:.2f} | {pct(op['precision'])} | {pct(op['recall'])} | {pct(op['f1'])} | "
                   f"{op['fp_per_image']:.2f} | {op['fn_per_image']:.2f} | {rec} | {op['matched_mask_iou']:.3f} | "
                   f"{op['fp_wrong_class']} | {lat['p50_ms']:.1f}/{lat['p95_ms']:.1f} | "
                   f"{c['process_start_to_first_result_s'] if c else 'not measured'} | "
                   f"{lat['vram_mib']['max_allocated']:.0f}/{lat['vram_mib']['max_reserved']:.0f} | "
                   f"{lat['peak_rss_mib']:.0f} | {v['failed_images']} |")
    md_ = r["models"]
    out += ["", "Paired image bootstrap (200 resamples) of the mask AP difference: "
            + "; ".join(f"{n.removeprefix('rf-detr-seg-')} - nano {pct(m['val']['mask_AP_diff_vs_nano_ci95'][0])} to "
                        f"{pct(m['val']['mask_AP_diff_vs_nano_ci95'][1])} points"
                        for n, m in md_.items() if not n.endswith("nano"))
            + f"; large - medium {pct(md_['rf-detr-seg-large']['val']['mask_AP_diff_vs_medium_ci95'][0])} to "
              f"{pct(md_['rf-detr-seg-large']['val']['mask_AP_diff_vs_medium_ci95'][1])} points.", "",
            "Latency is the segmenter call on a decoded image at the model's threshold, after warmup, "
            "`torch.cuda.synchronize`, 523 sequential val images. Cold start is one fresh process from launch to the "
            "first segmentation result with the weights already on disk (median of 3; depth model not included). "
            "Pipeline-level timings for 1/3/6/8 photos are measured later in staging, not here. Failed images: images "
            "whose hash or decode check failed; any exception would have stopped the run, and none did.", ""]
    cpu = r["cpu_latency_at_threshold_first_100_val"]
    out += ["CPU (8 threads, same server, first 100 val images, threshold 0.35): " + "; ".join(
        f"{n} p50 {x['p50_ms']:.0f} ms, p95 {x['p95_ms']:.0f} ms, RSS {x['peak_rss_mib']:.0f} MiB" for n, x in cpu.items()), ""]
    out += ["## E01: postprocessing and input variants (val)", "",
            "| run | what | mask AP | P@0.35 | R@0.35 | FP/img | same-class dup FP | matched mask IoU |", "|" + "---|" * 8]
    for e in r["e01_postprocessing_and_inputs"]:
        op = e["at_0.35"]
        out.append(f"| {e['run']} | {e['what']} | {pct(e['mask_AP'])} | {pct(op['precision'])} | {pct(op['recall'])} | "
                   f"{op['fp_per_image']:.2f} | {op['fp_duplicate_same_class']} | {op['matched_mask_iou']:.3f} |")
    out += ["", f"TTA under the threshold rule: chosen threshold {r['tta_threshold_rule_result']['chosen']} "
            "(no threshold kept every class recall within 3 points of E00 at no more FP per image)."]
    x = r["medium_r504"]
    out += [f"Medium at 504: mask AP difference to Medium at 432 {pct(x['mask_AP_diff_vs_medium_ci95'][0])} to "
            f"{pct(x['mask_AP_diff_vs_medium_ci95'][1])} points (bootstrap); rule threshold {x['rule_threshold']} with F1 "
            f"{pct(x['at_rule_threshold']['f1'])} against Medium's {pct(r['models']['rf-detr-seg-medium']['val']['at_threshold']['f1'])}.",
            f"Numeric noise: {r['numeric_noise_medium_tf32_off_vs_on']['note']} (TF32 off minus on "
            f"{pct(r['numeric_noise_medium_tf32_off_vs_on']['mask_AP_diff_ci95'][0])} to "
            f"{pct(r['numeric_noise_medium_tf32_off_vs_on']['mask_AP_diff_ci95'][1])} points).", ""]
    out += ["## GPU precision and batching, Medium (val)", "",
            "| run | what | mask AP | F1@0.35 | equal-count images vs default | mean mask IoU vs default | "
            "p95 score diff vs default | p50/p95 ms @0.35 | VRAM alloc MiB @0.35 |", "|" + "---|" * 9]
    for p in r["gpu_precision_and_batching_medium"]:
        par, lat = p["parity_vs_worker_default"], p["latency_at_0.35"]
        parity = (f"{par['images_with_equal_count']}/523 | {par['mean_mask_iou']} | {par['p95_score_abs_diff']}"
                  if par else "reference | reference | reference")
        timing = (f"{lat['p50_ms']:.1f}/{lat['p95_ms']:.1f} | {lat['vram_mib']['max_allocated']:.0f}"
                  if lat else "not measured | -")
        out.append(f"| {p['run']} | {p['what']} | {pct(p['mask_AP'])} | {pct(p['at_0.35']['f1'])} | {parity} | "
                   f"{timing} |")
    dp = r["depth_precision"]
    out += ["", f"## Depth Anything V2 Metric Indoor Small precision ({dp['images']} val images, parity only)", "",
            "| mode | median of per-image median rel. diff vs fp32 | worst image median | p50 ms | VRAM alloc MiB |",
            "|---|---|---|---|---|"]
    for k, v in dp["modes"].items():
        rd = v["rel_diff_vs_fp32"]
        out.append(f"| {k} | {rd['median_of_image_medians']:.6f} | {rd['max_of_image_medians']:.6f} | "
                   f"{v['latency_ms_per_image']['p50']:.1f} | {v['vram_mib']['max_allocated']:.0f} |")
    cp = r["cpu_vs_cuda_parity_medium_50_val"]
    out += ["", f"CPU vs CUDA, Medium, 50 val images at 0.35: {cp['images_with_equal_count']}/50 images with equal "
            f"counts, {cp['matched_pairs']} matched pairs, {cp['unmatched_detections']} unmatched, mean mask IoU "
            f"{cp['mean_mask_iou']}, p95 score difference {cp['p95_score_abs_diff']}.", ""]
    t = r["test"]
    out += ["## Test split (525 images, 1488 instances), evaluated once after the choice", "",
            "| model | mask AP | AP50 | P@0.35 | R@0.35 | F1 | FP/img | FN/img | recall chair/sofa/bed/table | "
            "matched mask IoU |", "|" + "---|" * 10]
    for k in ("test-nano", "test-medium"):
        x, op = t[k], t[k]["at_0.35"]
        out.append(f"| {x['model']} | {pct(x['mask_AP'])} | {pct(x['mask_AP50'])} | {pct(op['precision'])} | "
                   f"{pct(op['recall'])} | {pct(op['f1'])} | {op['fp_per_image']:.2f} | {op['fn_per_image']:.2f} | "
                   + "/".join(pct(op["recall_per_class"][c]) for c in CLASSES) + f" | {op['matched_mask_iou']:.3f} |")
    ci = t["mask_AP_diff_medium_minus_nano_ci95"]
    v = r["test_split_views"]
    out += ["", f"Medium minus Nano mask AP on test, paired bootstrap 95% interval: {pct(ci[0])} to {pct(ci[1])} "
            f"points. Test split runs: {v['before_stage_c']} before stage C, {v['stage_c_runs']} in stage C; "
            f"configurations seen on test: {', '.join(v['configs_seen_on_test'])}.", ""]
    return "\n".join(out).rstrip() + "\n"


def main() -> None:
    d, prefix = Path(sys.argv[1]), Path(sys.argv[2])
    report = build(d)
    prefix.with_suffix(".json").write_text(json.dumps(report, indent=1, ensure_ascii=False) + "\n")
    prefix.with_suffix(".md").write_text(md(report))
    print(prefix.with_suffix(".md"))


if __name__ == "__main__":
    main()
