"""Stage E report: tables of the extended-category runs (lvis_bench.py, coco_bench.py --class-set indoor6).

    python -I bench/extended_report.py RESULTS_DIR --out bench/results/extended-categories-2026-11-28

Reads the result JSONs by the names gpu/run_stage_e.sh gives them and writes OUT.json (numbers only) and OUT.md.
`--preamble FILE` inserts a hand-written findings section (Markdown) after the scope paragraph.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from movelogic_cv import categories as cat  # noqa: E402

LVIS_RUNS = {  # file stem -> description
    "owl-v1-val": "OWLv2 base ensemble, prompts v1, SAM 2.1 tiny masks (val)",
    "owl-v2-val": "OWLv2 base ensemble, prompts v2 (val)",
    "owl-v3-val": "OWLv2 base ensemble, prompts v3 (v1 + cabinet synonyms) (val)",
    "owl-v1-val-nonms": "OWLv2 base ensemble, prompts v1, no NMS (val)",
    "owl-v1-val-nms07": "OWLv2 base ensemble, prompts v1, NMS at box IoU 0.7 (val)",
    "gd-v1-val": "Grounding DINO tiny, prompts v1, SAM 2.1 tiny masks, unchunked (val)",
    "gd-v1-val-chunk": "Grounding DINO tiny, prompts v1, SAM 2.1 tiny masks, chunked 16 (val)",
    "gd-v2-val": "Grounding DINO tiny, prompts v2 (val)",
    "rfm-val2017": "RF-DETR Seg Medium, COCO classes, val2017-sourced images only (val)",
    "owl-v1-test": "OWLv2 v1 + SAM at the val thresholds (test, once)",
}
EXT_RUNS = {
    "ext-val-val2017": "extended pass, val, val2017-sourced images (RF-DETR never trained on them)",
    "ext-val-val2017-nano": "extended pass with Seg Nano (the CPU production segmenter), val, val2017-sourced images",
    "ext-val-all": "extended pass, val, all images (RF-DETR saw the train2017 ones in training)",
    "ext-test-val2017": "extended pass, test (once), val2017-sourced images",
    "ext-test-all": "extended pass, test (once), all images",
    "ext-val-cpu40": "extended pass on CPU (8 threads), first 40 val2017-sourced val images (latency only, low N)",
}
COCO_RUNS = {"coco6-rf-detr-seg-medium-val": "Seg Medium, val", "coco6-rf-detr-seg-nano-val": "Seg Nano, val",
             "coco6-rf-detr-seg-medium-test": "Seg Medium, test (once)"}


def _load(results: Path, stem: str) -> dict | None:
    path = results / f"{stem}.json"
    return json.loads(path.read_text()) if path.is_file() else None


def lvis_row(entry: dict) -> dict:
    b = entry["bbox"]
    op = b["op"] or {}
    s = entry.get("segm") or {}
    return {"support": b["support"], "box_AP": b["AP"], "box_AP50": b["AP50"], "mask_AP": s.get("AP"),
            "threshold": b["threshold"], "precision": op.get("precision"), "recall": op.get("recall"),
            "f1": op.get("f1"), "agnostic_precision": op.get("agnostic_precision"),
            "confused_with": op.get("confused_with"), "decision_rule": entry.get("decision_rule")}


def run_cost(run: dict) -> dict:
    keys = ("latency_ms_per_image", "mask_latency_ms_per_image", "v2_latency_ms_per_image", "vram_mib", "peak_rss_mib",
            "images", "hash_mismatches", "git_sha", "v2_check", "emitted")
    out = {k: run.get(k) for k in keys if k in run}
    for k in ("latency_ms_per_image", "mask_latency_ms_per_image", "v2_latency_ms_per_image"):
        if out.get(k):
            out[k] = {m: out[k].get(m) for m in ("n", "p50", "p95", "max")}
    return out


def coco_rows(result: dict) -> dict:
    out = {}
    op = result["operating_points"]["0.35"]
    for c in ("television", "refrigerator"):
        pc = op["per_class"][c]
        out[c] = {"support": pc["support"], "mask_AP": result["coco_eval"]["segm"]["per_class"][c]["AP"],
                  "box_AP": result["coco_eval"]["bbox"]["per_class"][c]["AP"], "precision": pc["precision"],
                  "recall": pc["recall"], "f1": pc["f1"],
                  "wrong_class_as": op["errors"]["confusion_det_vs_gt"][c],
                  "missed": op["errors"]["missed_per_class"][c]}
    return out


def collect(results: Path) -> dict:
    summary: dict = {"scope": "single COCO 2017 photos (COCO and LVIS v1 labels); not rooms, not geometry, not sizes",
                     "coco_indoor6": {}, "lvis": {}, "extended_pass": {}, "class_map": []}
    for stem, what in COCO_RUNS.items():
        r = _load(results, stem)
        if r:
            summary["coco_indoor6"][stem] = {"what": what, "images": r["manifest"]["images"],
                                             "manifest_sha256": r["manifest"]["sha256"], "git_sha": r["git_sha"],
                                             "per_class_at_0.35": coco_rows(r),
                                             "latency_ms_per_image": {k: r["latency_ms_per_image"].get(k)
                                                                      for k in ("p50", "p95")},
                                             "vram_mib": r.get("vram_mib")}
    for group, runs in (("lvis", LVIS_RUNS), ("extended_pass", EXT_RUNS)):
        for stem, what in runs.items():
            r = _load(results, stem)
            if r:
                summary[group][stem] = {"what": what, "manifest_sha256": r["manifest"]["sha256"],
                                        "thresholds": r["thresholds_from"], "cost": run_cost(r["run"]),
                                        "mask_quality": (r.get("mask_quality") or {}).get("overall"),
                                        "per_label": {k: lvis_row(v) for k, v in r["per_label"].items()}}
    for rule in cat.EXTENDED_RULES:
        summary["class_map"].append({"label": rule.label, "detector": rule.detector, "detector_label": rule.detector_label,
                                     "decision": rule.decision, "canonical": rule.canonical, "subtype": rule.subtype,
                                     "visual_model": rule.visual_model, "threshold": rule.threshold,
                                     "refines": list(rule.refines), "evidence": rule.evidence})
    return summary


def _f(v, digits=3) -> str:
    return "-" if v is None else (f"{v:.{digits}f}" if isinstance(v, float) else str(v))


def markdown(s: dict, preamble: str = "") -> str:
    lines = ["# Extended furniture categories (stage E), 2026-11-28", "",
             "Single COCO 2017 photos with COCO or LVIS v1 labels, run on the RTX 4090 server. These are per-class "
             "detection numbers on photos, not room-level accuracy, and they say nothing about sizes, positions or "
             "orientation. LVIS is federated: a class counts only on images where it is verified, so its precision "
             "is not the precision on arbitrary rooms. OWLv2 base ensemble was fine-tuned on LVIS base classes "
             "(scenic README), so its LVIS numbers are not zero-shot. Classes with fewer than 30 val instances are "
             "reported but not decided on.", ""]
    if preamble.strip():
        lines += [preamble.strip(), ""]
    lines += ["## COCO indoor-6: RF-DETR's own television and refrigerator classes (threshold 0.35)", "",
              "| run | class | support | box AP | mask AP | P | R | F1 | missed |", "|---|---|---|---|---|---|---|---|---|"]
    for stem, r in s["coco_indoor6"].items():
        for c, v in r["per_class_at_0.35"].items():
            lines.append(f"| {r['what']} | {c} | {v['support']} | {_f(v['box_AP'])} | {_f(v['mask_AP'])} | "
                         f"{_f(v['precision'])} | {_f(v['recall'])} | {_f(v['f1'])} | {v['missed']} |")
    lines.append("")
    for stem, r in s["lvis"].items():
        lines += [f"## LVIS: {r['what']}", "", f"Thresholds: {r['thresholds']}. Cost: {json.dumps(r['cost'])}. "
                  f"Mask quality of true positives: {json.dumps(r['mask_quality'])}.", "",
                  "| label | support | box AP | AP50 | mask AP | thr | P | R | F1 | agnostic P | rule |",
                  "|---|---|---|---|---|---|---|---|---|---|---|"]
        for label, v in r["per_label"].items():
            lines.append(f"| {label} | {v['support']} | {_f(v['box_AP'])} | {_f(v['box_AP50'])} | {_f(v['mask_AP'])} | "
                         f"{_f(v['threshold'], 2)} | {_f(v['precision'])} | {_f(v['recall'])} | {_f(v['f1'])} | "
                         f"{_f(v['agnostic_precision'])} | {v['decision_rule']} |")
        lines.append("")
    for stem, r in s["extended_pass"].items():
        lines += [f"## End to end: {r['what']}", "", f"Cost: {json.dumps(r['cost'])}.", "",
                  "| label | support | P | R | F1 | confused with |", "|---|---|---|---|---|---|"]
        for label, v in r["per_label"].items():
            if v["support"] or v["precision"] is not None:
                lines.append(f"| {label} | {v['support']} | {_f(v['precision'])} | {_f(v['recall'])} | {_f(v['f1'])} | "
                             f"{json.dumps(v['confused_with'] or {})} |")
        lines.append("")
    lines += ["## Class map (movelogic_cv/categories.py)", "",
              "| label | detector | decision | canonical | subtype | visual model | thr | refines v2 |",
              "|---|---|---|---|---|---|---|---|"]
    for r in s["class_map"]:
        lines.append(f"| {r['label']} | {r['detector']} | {r['decision']} | {r['canonical'] or '-'} | "
                     f"{r['subtype'] or '-'} | {r['visual_model'] or '-'} | {_f(r['threshold'], 2)} | "
                     f"{', '.join(r['refines']) or '-'} |")
    return "\n".join(lines) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("results")
    parser.add_argument("--out", required=True)
    parser.add_argument("--preamble", default="")
    args = parser.parse_args()
    s = collect(Path(args.results))
    Path(args.out + ".json").write_text(json.dumps(s, indent=1) + "\n")
    Path(args.out + ".md").write_text(markdown(s, Path(args.preamble).read_text() if args.preamble else ""))
    print(f"wrote {args.out}.json and {args.out}.md")


if __name__ == "__main__":
    main()
