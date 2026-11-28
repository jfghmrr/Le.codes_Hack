# CV benchmarks

Run from `ai-engine/` with the worker environment.

| Benchmark | Command | Measures | Does not measure |
|---|---|---|---|
| Synthetic geometry | `.venv/bin/python -I bench/synthetic_bench.py 20 1000` | floor, walls, registration, fusion, world frame on ray-cast rooms with exact truth; masks are ground truth, depth is ground truth with a ±10 % per-photo scale bias, a 3 % smooth warp and 0.3 % speckle | RF-DETR or Depth Anything accuracy on real photos |
| Real rooms | `.venv/bin/python -I bench/real_bench.py DATA_DIR` | the whole pipeline on real photos against tape-measured sizes, raw and after one reference length | positions (no ground truth for them), anything about rooms without consent |
| COCO indoor-4 | see below | bbox/mask AP (COCOeval), per-class precision/recall/F1, FP/FN per image at the production threshold, a threshold sweep, latency and peak VRAM of the segmenter as the worker calls it | room-level accuracy, multi-view association, depth or geometry; COCO photos are not MoveLogic scans |


Results are stored in `bench/results/` as JSON with the commit and machine. Real photos never enter the repository.

## COCO indoor-4 (`coco_bench.py`)

Reproducible replacement for the earlier COCO threshold tuning recorded in `docs/CHANGES.md` (123/200 at 0.35),
which had no committed script or manifest.

- Data: COCO val2017 `instances_val2017.json` (CC BY 4.0) and `val2017/*.jpg` (Flickr licences per image), used
  for internal evaluation only. Download them outside the repository, e.g. `images.cocodataset.org/annotations/annotations_trainval2017.zip`
  (sha256 `113a836d90195ee1f884e704da6304dfaaecff1f023f49b6ca93c4aaae470268`) and `images.cocodataset.org/zips/val2017.zip`
  (sha256 `4f7e2ccb2866ec5041993c9cf2a952bbed69647b115d0f74da7ce8f4bef82f05`); `instances_val2017.json` sha256
  `e8c7f7908f1d7278341fae127d0da654f102f11bd7b21d8aeefa635b8c810b6f`.
- Subset: every val2017 image with at least one non-crowd chair, couch, bed or dining table (1048 images).
  Only these four classes are evaluated, renamed to chair/sofa/bed/table by category name; all other COCO classes
  are dropped from ground truth and predictions. Crowd regions are ignore regions.
- Frozen manifest: `bench/manifests/coco-indoor4-v1.jsonl` (image_id, file_name, image sha256, split, size,
  per-class counts), sha256 `28abb2a1c727589309c74ef4743f2d64ccf1ffab9ba4bc9b134fc2102bbcc941`. The split is a salted
  hash of the image id: val 523 images (chair 868, sofa 120, bed 82, table 332 instances), test 525 images
  (chair 903, sofa 141, bed 81, table 363). Use val to choose models and thresholds; evaluate test once per final
  candidate and say how often it has been looked at.
- Protocol: images go through `imageio.decode` and the production `Segmenter` (name mapping, 64-pixel mask floor,
  duplicate suppression). AP uses every detection with score >= 0.05 (COCOeval, maxDets 100). Operating points
  take the same detections filtered by score; `--check-direct N` re-runs N images directly at the threshold to
  confirm the filtering is equivalent. Matching at an operating point is one-to-one (Hungarian) on mask IoU >= 0.5
  with the same class. Latency is the segmenter call on an already decoded image after warmup, with
  `torch.cuda.synchronize`; VRAM is `torch.cuda.max_memory_allocated/reserved` after warmup.

- Error breakdown at every operating point (`errors`): unmatched detections are split into wrong class (they
  cover a free ground truth of another class), same-class and cross-class duplicates (they cover an already matched
  ground truth) and background; unmatched ground truth into misclassified and missed. `matched_mask_iou` is the mean
  mask IoU of the true positives.
- Model choice (stage C, fixed on 2026-11-28 before any challenger was run): the primary metric is macro mask AP
  over the four classes on val (COCOeval `segm` AP, which averages the per-class AP). Reported next to it, and
  required for a switch: precision/recall at the operating threshold, FP and FN per image, wrong-class detections,
  matched mask IoU, and per-class recall, where no class may lose more than 3 points against E00.
- Options for experiments: `--model`, `--precision fp32|fp16|bf16|amp-fp16|amp-bf16`, `--tf32 default|on|off`
  (importing rfdetr turns TF32 matmul on, so `default` is what the worker does), `--dedup-iou` (0 disables the
  cross-class suppression), `--antialias`, `--resolution`, `--batch`. `coldstart` times one fresh process from
  launch to the first result. `gpu/run_stage_c.sh` holds the stage C runs; `depth_precision.py` compares depth maps
  between precisions (parity only, no depth ground truth).

```sh
uv sync --group bench                       # pycocotools; not installed by the production image
python -I bench/coco_bench.py manifest --coco COCO_DIR --out /tmp/check.jsonl   # must reproduce the sha256 above
python -I bench/coco_bench.py run --coco COCO_DIR --split val --device cuda --sweep --check-direct 200 --out RESULT.json
python -I bench/coco_bench.py run --coco COCO_DIR --split test --device cuda --out RESULT.json
python -I bench/coco_bench.py run --coco COCO_DIR --split val --limit 20 --device cpu --save-dets cpu.dets.json --out cpu.json
python -I bench/coco_bench.py parity cpu.dets.json cuda.dets.json
```

COCO numbers are single-image detection metrics on Flickr photos. They are not room-level recall and are not
comparable with AP figures that other papers report on full COCO.

## GPU environment

`gpu/setup_server_env.sh SRC_DIR` builds a CUDA venv from `uv.lock` with the CUDA builds of the locked torch and
torchvision versions (PyTorch cu134 index) and fetches the weights; `gpu/smoke_test.py` checks CUDA and runs both
production models forward. The worker picks the device with `MOVELOGIC_DEVICE=cpu|cuda|auto` (default `cpu`), the
segmenter with `MOVELOGIC_SEG_MODEL` (default `rf-detr-seg-nano`; also `rf-detr-seg-small|medium|large`) and
the score threshold with `MOVELOGIC_SEG_THRESHOLD`; unset, it is the selected model's registry value (Nano 0.35,
Small 0.36, Medium 0.35, Large 0.33, chosen on val in stage C). `pipeline.device` reports where it ran, for
example `cuda:NVIDIA GeForce RTX 4090`. Inference stays fp32 with the TF32 matmul that importing rfdetr enables on
CUDA; fp16/bf16/autocast were measured and not adopted, so there is no precision variable.

Stage C result (`results/detector-stage-c-2026-11-28.md`): the GPU candidate profile is
`MOVELOGIC_DEVICE=cuda MOVELOGIC_SEG_MODEL=rf-detr-seg-medium` (threshold 0.35 from the registry). It is not the
production default; the production profile stays CPU + Nano. Reproduce the runs with `gpu/run_stage_c.sh`, the
threshold grid with `coco_bench.py ops`, the paired bootstrap with `coco_bench.py bootstrap`, and the tables with
`stage_c_report.py RESULTS_DIR results/detector-stage-c-2026-11-28`.

## Capturing a real room for `real_bench.py`

1. Ask the owner for consent and write it into `truth.json`.
2. Take 3–6 photos walking along one or two walls, each overlapping the previous by about a third, phone upright at chest height, floor and wall corners visible, no people.
3. Measure the inner room width and length wall to wall and the width/depth/height of the main furniture with a tape.
4. Put the photos and `truth.json` (format in the script header) in `DATA_DIR/<room-name>/`.
