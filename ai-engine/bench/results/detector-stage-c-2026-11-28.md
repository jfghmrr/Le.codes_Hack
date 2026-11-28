# Detector stage C: RF-DETR Seg sizes and GPU precision (2026-11-28)

COCO val2017/test-half single-image detection and segmentation for chair/sofa/bed/table on the RTX 4090 server. Not room-level accuracy, not geometry, not MoveLogic scans.

Primary metric: macro mask AP over the 4 classes on val (fixed before the challengers ran). Threshold rule: on a 0.01 grid from 0.20 to 0.60, the highest micro F1 among thresholds where every class keeps recall within 3 points of E00 (Nano @0.35) and FP per image is not above E00's; ties go to the lower threshold (coco_bench.choose_threshold). Written after the coarse val sweeps of all four sizes, before the fine grid; the 3-point floor was set by the task in advance

## Per-model table (val, 523 images, 1402 instances)

| model | weights | licence | input | mask AP (95% CI) | AP50 | thr | P | R | F1 | FP/img | FN/img | recall chair/sofa/bed/table | matched mask IoU | wrong class | GPU p50/p95 ms | cold start s | VRAM alloc/reserved MiB | RSS MiB | failed images |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| rf-detr-seg-nano | 128 MiB | Apache-2.0 | 312 | 39.2 (36.1-42.5) | 61.6 | 0.35 | 68.3 | 50.6 | 58.1 | 0.63 | 1.32 | 49.3/69.2/65.8/43.7 | 0.795 | 7 | 10.5/13.9 | 4.682 | 191/324 | 2363 | 0 |
| rf-detr-seg-small | 129 MiB | Apache-2.0 | 384 | 40.6 (37.9-44.0) | 64.1 | 0.36 | 70.8 | 53.5 | 60.9 | 0.59 | 1.25 | 53.1/69.2/64.6/46.1 | 0.799 | 10 | 10.9/15.0 | not measured | 193/370 | 2357 | 0 |
| rf-detr-seg-medium | 136 MiB | Apache-2.0 | 432 | 42.2 (39.5-45.3) | 65.4 | 0.35 | 70.9 | 55.1 | 62.0 | 0.61 | 1.20 | 54.5/72.5/67.1/47.6 | 0.802 | 8 | 11.8/15.1 | 4.629 | 209/374 | 2357 | 0 |
| rf-detr-seg-large | 138 MiB | Apache-2.0 | 504 | 42.8 (40.1-46.1) | 66.0 | 0.33 | 70.8 | 54.7 | 61.7 | 0.60 | 1.21 | 55.8/66.7/67.1/44.6 | 0.809 | 13 | 12.2/16.4 | not measured | 215/458 | 2355 | 0 |

Paired image bootstrap (200 resamples) of the mask AP difference: small - nano 0.6 to 2.3 points; medium - nano 2.1 to 3.9 points; large - nano 2.6 to 4.7 points; large - medium -0.3 to 1.5 points.

Latency is the segmenter call on a decoded image at the model's threshold, after warmup, `torch.cuda.synchronize`, 523 sequential val images. Cold start is one fresh process from launch to the first segmentation result with the weights already on disk (median of 3; depth model not included). Pipeline-level timings for 1/3/6/8 photos are measured later in staging, not here. Failed images: images whose hash or decode check failed; any exception would have stopped the run, and none did.

CPU (8 threads, same server, first 100 val images, threshold 0.35): rf-detr-seg-nano p50 70 ms, p95 75 ms, RSS 1349 MiB; rf-detr-seg-medium p50 111 ms, p95 118 ms, RSS 1362 MiB

## E01: postprocessing and input variants (val)

| run | what | mask AP | P@0.35 | R@0.35 | FP/img | same-class dup FP | matched mask IoU |
|---|---|---|---|---|---|---|---|
| nano-r1 | production: suppression 0.6, no antialias | 39.2 | 68.3 | 50.6 | 0.63 | 9 | 0.795 |
| nano-r2 | same, second run (determinism) | 39.2 | 68.3 | 50.6 | 0.63 | 9 | 0.795 |
| nano-dedup-off | suppression off | 40.5 | 64.5 | 51.1 | 0.75 | 48 | 0.798 |
| nano-dedup-0.5 | suppression at mask IoU 0.5 | 38.7 | 69.4 | 50.6 | 0.60 | 1 | 0.794 |
| nano-dedup-0.8 | suppression at mask IoU 0.8 | 39.8 | 66.5 | 50.8 | 0.68 | 34 | 0.797 |
| nano-aa | antialiased resize | 38.5 | 69.3 | 51.0 | 0.61 | 9 | 0.795 |
| small-aa | Small, antialiased resize | 40.6 | 70.2 | 54.7 | 0.62 | 4 | 0.797 |
| medium-aa | Medium, antialiased resize | 41.9 | 71.2 | 55.7 | 0.60 | 4 | 0.799 |
| large-aa | Large, antialiased resize | 42.7 | 73.4 | 51.6 | 0.50 | 5 | 0.811 |
| medium-r504 | Medium at input 504 instead of 432 | 42.9 | 69.9 | 55.2 | 0.64 | 7 | 0.806 |
| medium-tta | Medium with horizontal-flip TTA (commit 090e2e6, reverted) | 41.7 | 74.8 | 49.4 | 0.45 | 3 | 0.810 |

TTA under the threshold rule: chosen threshold None (no threshold kept every class recall within 3 points of E00 at no more FP per image).
Medium at 504: mask AP difference to Medium at 432 -0.3 to 1.5 points (bootstrap); rule threshold 0.36 with F1 61.1 against Medium's 62.0.
Numeric noise: TF32 on/off is a pure numeric change; its AP shift (-0.5 points) sits at the edge of the image bootstrap interval, so the bootstrap does not cover numeric noise and differences under about 0.5 points are not treated as real (TF32 off minus on -1.0 to -0.0 points).

## GPU precision and batching, Medium (val)

| run | what | mask AP | F1@0.35 | equal-count images vs default | mean mask IoU vs default | p95 score diff vs default | p50/p95 ms @0.35 | VRAM alloc MiB @0.35 |
|---|---|---|---|---|---|---|---|---|
| medium-tf32off | fp32, TF32 off (true fp32) | 41.7 | 62.3 | 470/523 | 0.9902 | 0.04066 | 12.1/15.4 | 208 |
| medium | fp32 weights, TF32 matmul (worker default) | 42.2 | 62.0 | reference | reference | reference | 11.8/15.1 | 209 |
| medium-fp16 | fp16 snapshot (rfdetr inference(dtype=float16)) | 42.0 | 62.7 | 455/523 | 0.9876 | 0.05247 | 10.0/13.3 | 113 |
| medium-bf16 | bf16 snapshot | 42.2 | 62.4 | 422/523 | 0.9773 | 0.07429 | not measured | - |
| medium-amp-fp16 | fp32 weights under autocast fp16 | 42.0 | 62.4 | 469/523 | 0.9882 | 0.05092 | 14.3/17.7 | 212 |
| medium-amp-bf16 | fp32 weights under autocast bf16 | 41.8 | 62.0 | 431/523 | 0.9799 | 0.06603 | not measured | - |
| medium-b2 | fp32/TF32, 2 images per forward | 42.2 | 62.0 | 519/523 | 0.9998 | 0.0006 | 7.8/11.4 | 240 |
| medium-b4 | fp32/TF32, 4 images per forward | 41.7 | 62.4 | 470/523 | 0.9914 | 0.03593 | 6.0/8.7 | 335 |

## Depth Anything V2 Metric Indoor Small precision (60 val images, parity only)

| mode | median of per-image median rel. diff vs fp32 | worst image median | p50 ms | VRAM alloc MiB |
|---|---|---|---|---|
| fp32-tf32-off | 0.000000 | 0.000000 | 13.3 | 321 |
| fp32-tf32-on | 0.000170 | 0.000824 | 9.9 | 266 |
| fp16 | 0.000527 | 0.001388 | 7.9 | 172 |
| bf16 | 0.005024 | 0.013155 | 7.8 | 172 |
| amp-fp16 | 0.000490 | 0.001180 | 8.9 | 272 |
| amp-bf16 | 0.004595 | 0.011226 | 9.2 | 272 |

CPU vs CUDA, Medium, 50 val images at 0.35: 45/50 images with equal counts, 123 matched pairs, 5 unmatched, mean mask IoU 0.9928, p95 score difference 0.05377.

## Test split (525 images, 1488 instances), evaluated once after the choice

| model | mask AP | AP50 | P@0.35 | R@0.35 | F1 | FP/img | FN/img | recall chair/sofa/bed/table | matched mask IoU |
|---|---|---|---|---|---|---|---|---|---|
| rf-detr-seg-nano | 35.5 | 59.2 | 67.7 | 51.1 | 58.3 | 0.69 | 1.38 | 52.4/58.9/65.4/41.9 | 0.786 |
| rf-detr-seg-medium | 37.8 | 63.3 | 72.5 | 57.0 | 63.8 | 0.61 | 1.22 | 59.4/62.4/70.4/46.0 | 0.789 |

Medium minus Nano mask AP on test, paired bootstrap 95% interval: 1.1 to 3.5 points. Test split runs: 1 before stage C, 2 in stage C; configurations seen on test: rf-detr-seg-nano @0.35 fp32 (E00, twice), rf-detr-seg-medium @0.35 fp32.

