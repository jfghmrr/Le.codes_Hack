# Evidence for the MoveLogic demo

Historical experiments recorded on 28 November 2026. Regenerate with `python3 ai-engine/bench/demo_summary.py > docs/DEMO_METRICS.md`.

| Evaluation | Comparison and sample | Result |
| --- | --- | --- |
| Instance segmentation on COCO | RF-DETR Seg Nano → Medium, FP32, threshold 0.35, 525 single photos, 1488 labelled instances | Mask AP 0.355 → 0.378. Precision 67.7% → 72.5%, recall 51.1% → 57.0%. |
| Synthetic room geometry | Original → W4, 100 simulated rooms, 273 labelled objects. Ground-truth masks and simulated depth errors. | Centre median 0.317 → 0.201 m, p90 0.658 → 0.456 m. Median footprint IoU 0.446 → 0.601. Missed 3 → 0. |
| Worker latency on eight photos | CPU Nano (3 sets) → RTX 4090 Medium (10 sets), FP32, v2, warm worker | p50 2961 → 1366 ms, p95 3137 → 1532 ms. Both hardware and model changed. |
| Worker output format | Prior → updated worker. Forty sets of unrelated COCO photos across 1/3/6/8 frames. | 37/40 → 40/40 valid JSON scene proposals. |
| Staging API | 296 scans across seven GPU and CPU profiles, unrelated COCO photos | 0 recorded errors. Initial Medium profile on eight photos: p50 1679 ms, p95 1898 ms. |
| Measured real rooms | No consented ground truth available | Accuracy unknown. |

Recall by category on COCO: chair 52.4% → 59.4%, sofa 58.9% → 62.4%, bed 65.4% → 70.4%, table 41.9% → 46.0%. Paired mask AP delta interval: [0.0107, 0.0354]. The bed AP difference is inconclusive.

The synthetic benchmark reports 281/281 predicted objects beyond the evaluator's uncertainty limits. Scene editing and the resulting route depend on the observed layout and on the user's verification of dimensions and obstacles. COCO detection results and staging latency cannot establish room accuracy or phone latency.

## Primary artifacts

- [COCO detector comparison](../ai-engine/bench/results/detector-stage-c-2026-11-28.json)
- [Original synthetic geometry](../ai-engine/bench/results/synthetic-geometry-2026-11-28-base-100x3000.json) and [W4 geometry](../ai-engine/bench/results/synthetic-geometry-2026-11-28-W4-100x3000.json)
- [CPU worker](../ai-engine/bench/results/pipeline-worker-2026-11-28-cpu-nano.json), [GPU worker](../ai-engine/bench/results/pipeline-worker-2026-11-28-gpu-medium.json) and [staging API](../ai-engine/bench/results/staging-acceptance-2026-11-28.json)
