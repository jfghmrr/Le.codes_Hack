"""Render the contest evidence table from the committed benchmark results."""

import json
from pathlib import Path

RESULTS = Path(__file__).resolve().with_name("results")


def load(filename):
    return json.loads((RESULTS / filename).read_text())


def render():
    detector_file = "detector-stage-c-2026-11-28.json"
    detector = load(detector_file)["test"]
    nano, medium = detector["test-nano"], detector["test-medium"]
    nd, md = nano["at_0.35"], medium["at_0.35"]
    labels = ", ".join(f"{key} {nd['recall_per_class'][key]:.1%} → {value:.1%}"
                       for key, value in md["recall_per_class"].items())
    base_file = "synthetic-geometry-2026-11-28-base-100x3000.json"
    candidate_file = "synthetic-geometry-2026-11-28-W4-100x3000.json"
    base, candidate = [load(name)["summary"]["room_eval"] for name in (base_file, candidate_file)]
    cpu_file = "pipeline-worker-2026-11-28-cpu-nano.json"
    gpu_file = "pipeline-worker-2026-11-28-gpu-medium.json"
    cpu, gpu = [load(name) for name in (cpu_file, gpu_file)]
    cpu8, gpu8 = cpu["summary"]["8"], gpu["summary"]["8"]
    staging_file = "staging-acceptance-2026-11-28.json"
    staging = load(staging_file)["profiles"]
    scans = sum(profile["scans"] for profile in staging.values())
    failures = sum(profile["errors"] for profile in staging.values())
    staging8 = staging["gpu-medium"]["latency"]["8_photos"]["e2e_ms"]
    base_centre, candidate_centre = base["centre_error_m"], candidate["centre_error_m"]
    delta = detector["mask_AP_diff_medium_minus_nano_ci95"]
    return f"""# Evidence for the MoveLogic demo

Historical experiments recorded on 28 November 2026. Regenerate with `python3 ai-engine/bench/demo_summary.py > docs/DEMO_METRICS.md`.

| Evaluation | Comparison and sample | Result |
| --- | --- | --- |
| Instance segmentation on COCO | RF-DETR Seg Nano → Medium, FP32, threshold 0.35, {medium['images']} single photos, {md['tp'] + md['fn']} labelled instances | Mask AP {nano['mask_AP']:.3f} → {medium['mask_AP']:.3f}. Precision {nd['precision']:.1%} → {md['precision']:.1%}, recall {nd['recall']:.1%} → {md['recall']:.1%}. |
| Synthetic room geometry | Original → W4, {candidate['rooms']} simulated rooms, {candidate['truth_objects']} labelled objects. Ground-truth masks and simulated depth errors. | Centre median {base_centre['median']:.3f} → {candidate_centre['median']:.3f} m, p90 {base_centre['p90']:.3f} → {candidate_centre['p90']:.3f} m. Median footprint IoU {base['footprint_iou']['median']:.3f} → {candidate['footprint_iou']['median']:.3f}. Missed {base['missed']} → {candidate['missed']}. |
| Worker latency on eight photos | CPU Nano ({cpu8['sets']} sets) → RTX 4090 Medium ({gpu8['sets']} sets), FP32, v2, warm worker | p50 {cpu8['v2_ms_p50']:.0f} → {gpu8['v2_ms_p50']:.0f} ms, p95 {cpu8['v2_ms_p95']:.0f} → {gpu8['v2_ms_p95']:.0f} ms. Both hardware and model changed. |
| Worker output format | Prior → updated worker. Forty sets of unrelated COCO photos across 1/3/6/8 frames. | 37/40 → {sum(v['valid'] for v in gpu['summary'].values())}/{len(gpu['sets'])} valid JSON scene proposals. |
| Staging API | {scans} scans across seven GPU and CPU profiles, unrelated COCO photos | {failures} recorded errors. Initial Medium profile on eight photos: p50 {staging8['p50']:.0f} ms, p95 {staging8['p95']:.0f} ms. |
| Measured real rooms | No consented ground truth available | Accuracy unknown. |

Recall by category on COCO: {labels}. Paired mask AP delta interval: {delta}. The bed AP difference is inconclusive.

The synthetic benchmark reports {candidate['planner']['objects_too_uncertain']}/{candidate['predicted_objects']} predicted objects beyond the evaluator's uncertainty limits. Scene editing and the resulting route depend on the observed layout and on the user's verification of dimensions and obstacles. COCO detection results and staging latency cannot establish room accuracy or phone latency.

## Primary artifacts

- [COCO detector comparison](../ai-engine/bench/results/{detector_file})
- [Original synthetic geometry](../ai-engine/bench/results/{base_file}) and [W4 geometry](../ai-engine/bench/results/{candidate_file})
- [CPU worker](../ai-engine/bench/results/{cpu_file}), [GPU worker](../ai-engine/bench/results/{gpu_file}) and [staging API](../ai-engine/bench/results/{staging_file})
"""


if __name__ == "__main__":
    print(render(), end="")
