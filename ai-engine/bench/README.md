# CV benchmarks

Run from `ai-engine/` with the worker environment.

| Benchmark | Command | Measures | Does not measure |
|---|---|---|---|
| Synthetic geometry | `.venv/bin/python -I bench/synthetic_bench.py 20 1000` (also `60 2000`, `100 3000`) | floor, walls, registration, fusion, world frame on ray-cast rooms with exact truth; masks are ground truth, depth is ground truth with a ±10 % per-photo scale bias, a 3 % smooth warp and 0.3 % speckle. `summary.room_eval` is the same room-level evaluation as for real rooms (`room_eval.py`). The photos have no EXIF and are rendered with exactly the focal length the pipeline then assumes; a third argument `FOCAL_RATIO` (e.g. `20 1000 1.25`) renders them with that multiple of it instead (`synthetic-geometry-2026-11-28-F*-20x1000.json`) | RF-DETR or Depth Anything accuracy on real photos; by default, the error of an assumed focal length |
| Real rooms | `.venv/bin/python -I bench/real_bench.py run DATA_ROOT --manifest M --split val` | the whole pipeline on measured rooms: object recall/precision, duplicates, merges, centre, size, yaw and footprint errors, room size, registration, uncertainty coverage, planner checks; raw and after one reference length | anything about rooms without consent; depth or pose accuracy (no independent reference for them) |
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

## Extended categories (`lvis_bench.py`, `coco_bench.py --class-set indoor6`, stage E)

Per-class detection on single COCO 2017 photos for classes beyond the four v2 categories. Results:
`results/extended-categories-2026-11-28.md` (tables) and `.json` (numbers only); runs: `gpu/run_stage_e.sh`.

- COCO indoor-6: `coco_bench.py --class-set indoor6` adds COCO `tv` and `refrigerator` (renamed television and
  refrigerator) to the four classes. Frozen manifest `manifests/coco-indoor6-v1.jsonl`, sha256
  `ed65e2c1afc6acfd95b5648e17ad2721beb3b1d4a3543ae9809f8c0ea8945c24`: 1196 val2017 images with any of the six
  classes, val 585 (television 118, refrigerator 64 instances), test 611 (television 170, refrigerator 62). The
  split salt is the indoor-4 one, so every image has the same split in both benchmarks. The default class set stays
  `indoor4` and reproduces the indoor-4 manifest.
- LVIS v1 val: `lvis_v1_val.json` from `dl.fbaipublicfiles.com/LVIS/lvis_v1_val.json.zip` (zip sha256
  `5cae9a3c79aadb667550c2b5dcf7f4d86e059a41ec91ef690225b667e28e9ba5`; annotations CC BY 4.0, images keep their
  Flickr licences, internal evaluation only). Seventeen LVIS categories are evaluated, mapped by name: armchair,
  wardrobe, cabinet, cupboard, bookcase, dresser, desk, television_set, refrigerator, sofa, chair, bed, table,
  dining_table, coffee_table, stool, ottoman. LVIS v1 has no nightstand and no chest-of-drawers category, wardrobe
  has no annotation in val, and "dresser" is WordNet dresser.n.05 ("a cabinet with shelves").
- Manifest `manifests/lvis-furniture-v1.jsonl`, sha256 `50577630a37c54c40ddb5ce06e6d428fe9150fc2c31e0f196d621cf69d0cb602`:
  4946 images where at least one of these classes is verified (annotated or in `neg_category_ids`), with image
  sha256, source (`val2017` or `train2017`), positive counts, negative and not-exhaustive labels. Split by the same
  salted image-id hash: val 2489 images (614 from val2017), test 2457 (627). `manifest` downloads the 3705
  train2017 images it needs from `images.cocodataset.org` into the data directory; nothing enters Git.
- Federated protocol (as in the LVIS evaluation): a class is scored only on images where it is verified; there an
  unmatched detection is a false positive, except on images listing the class as not exhaustive, where it is
  ignored. Matching is COCO-style greedy in score order; AP is the 101-point COCO interpolation over IoU 0.50:0.95
  (box, and mask when the run has masks); the operating point is precision/recall at box IoU 0.5. A false positive
  covering a ground truth of another evaluated class is counted in `confused_with`, and `agnostic_precision` counts
  those as correct furniture. Federated precision is only measured on verified images and is not the precision on
  arbitrary rooms.
- Detectors: `--detector owlv2|gdino|rf-detr-seg-nano|rf-detr-seg-medium`, `--prompts v1|v2`, `--nms-iou`,
  `--masks sam2` (SAM 2.1 hiera-tiny on boxes with score >= `--mask-min-score`). RF-DETR is evaluated only on
  `--source val2017` images, because it was trained on COCO train2017. OWLv2 base ensemble was fine-tuned on LVIS
  base classes (scenic OWL-ViT README), so its LVIS numbers for these classes are not zero-shot.
- Rules, fixed before any detector ran on LVIS (`lvis_bench.decide`): on val, at each class's best-F1 threshold,
  "category" needs >= 30 val instances, precision >= 0.70 and recall >= 0.40 (and a SceneDocument category),
  "subtype" precision >= 0.50 and recall >= 0.25, "obstacle" class-agnostic precision >= 0.70; anything else, or
  fewer than 30 instances, is "none". Prompts and thresholds are chosen on val only; test is run once.
- `extended` runs the worker's extended pass end to end (`Segmenter.detect` + `ExtendedDetector.from_rules`) and
  checks on `--check-v2` images that the v2 instances equal a plain `Segmenter.__call__`.

```sh
python -I bench/lvis_bench.py manifest --lvis LVIS/lvis_v1_val.json --coco COCO_DIR --out /tmp/check.jsonl
python -I bench/lvis_bench.py run --lvis LVIS/lvis_v1_val.json --coco COCO_DIR --split val --detector owlv2 --masks sam2 --out R.json --save-dets D.json
python -I bench/lvis_bench.py run ... --split test --thresholds-from R.json --out T.json
python -I bench/lvis_bench.py extended --lvis ... --coco COCO_DIR --split val --source val2017 --out E.json
python -I bench/coco_bench.py run --class-set indoor6 --coco COCO_DIR --split val --model rf-detr-seg-medium --sweep --out C.json
python -I bench/extended_report.py RESULTS_DIR --out bench/results/extended-categories-2026-11-28
```

## Whole worker (`pipeline_bench.py`)

Runs the production factory (`movelogic_cv.api.default_factory`: the `MOVELOGIC_*` profile, models loaded once, one warm-up scan) on fixed sets of 1, 3, 6 and 8 COCO val2017 photos from the frozen indoor-4 manifest, sequentially in one process. Each set is answered at the highest version the profile serves and as v2; every answer is checked against its JSON Schema and `contract.check`, and the v3 answer's `contract.to_v2` must equal the v2 answer apart from timings. `--save-proposals DIR` keeps the answers (numbers only) for the Rust and TypeScript validators. The photos are unrelated, so this measures latency, memory, stability and contract validity, never reconstruction accuracy.

```sh
MOVELOGIC_DEVICE=cuda MOVELOGIC_SEG_MODEL=rf-detr-seg-medium MOVELOGIC_EXTENDED_CATEGORIES=1 \
  flock ~/movelogic-cv/gpu.lock ~/movelogic-cv/venv-gpu/bin/python -I bench/pipeline_bench.py \
  --coco ~/movelogic-cv/data/coco --sizes 1,3,6,8 --sets 10 --out RESULT.json --save-proposals DIR --git-sha SHA
```

Results of 2026-11-28: `results/pipeline-worker-2026-11-28.md` and `-gpu-medium-ext.json`, `-gpu-medium.json`, `-gpu-nano.json`, `-cpu-nano.json`.

## Staging through the Rust API (`staging_acceptance.py`)

Runs against a running stack (deploy/README.md, "Staging on the RTX 4090 server"), so every scan goes through upload, the PostgreSQL queue, the job runner and the worker. Same photo sets as `pipeline_bench.py`, interleaved by size; one guest session per 25 scans because the API allows 30 per owner in 24 hours. Subcommands: `series` (latency, contract checks of the legacy view, and with `--ask-v3` of the v3 view and `to_v2`), `malformed` (bad uploads and tokens, expected status and code), `cancel` (while queued and while running), `submit` and `wait` (for restart tests driven from the shell). The API secret comes from the environment and is never written out.

```sh
set -a; . <staging secrets>; set +a
flock ~/movelogic-cv/gpu.lock ~/movelogic-cv/venv-gpu/bin/python -I bench/staging_acceptance.py series \
  --api http://127.0.0.1:7418 --coco ~/movelogic-cv/data/coco --sets 5 --label LABEL --out RESULT.json
```

`deploy/staging/sample-resources.sh` samples nvidia-smi and docker stats beside a run; `parse_samples`, `resource_peaks` and `content_totals` in the script summarise it. Results of 2026-11-28: `results/staging-acceptance-2026-11-28.md` and `.json`.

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

## Real rooms: ground-truth format and tools

No measured room has been provided yet, so there are no real-room results. The tools below are tested on synthetic
rooms only (`tests/test_real_bench.py`), and those outputs are marked `"synthetic": true`.

Layout, outside Git (a private data root on the server or a local disk):

```
DATA_ROOT/<room directory>/truth.json      # format below, schema bench/real-room.schema.json
DATA_ROOT/<room directory>/<photos>        # 1-8 photos, listed in truth.json with their sha256
```

`truth.json` (`format: movelogic-real-room`, `format_version: 1`) holds:

- identity: `room_id`, `building_id` (all rooms of one flat or house), `session_id`, `split` (`val` or `test`, written by the manifest tool), `synthetic`;
- consent: `scope` (must include `evaluation`; `training` and `publication` are separate), `training_allowed`, `recorded_by`, `date`;
- capture: `device`, `exif_focal_present`, `lighting` (`daylight`, `artificial`, `low`, `mixed`), `captured_at`, `notes`;
- photos: `order`, `file` (relative path inside the room directory), `sha256`;
- room: `polygon_xz` (inner floor outline, counter-clockwise, positive shoelace area), `height_m`, `status` per field, `measurement` (`method`, `tolerance_m`);
- openings: `opening_id`, `kind` (`door`, `window`, `passage`), `wall` (polygon edge from vertex i to i + 1), `offset_m` along that edge, `width_m`, `height_m`, `sill_m`, `status`;
- objects: stable `object_id`, canonical `category` (the SceneDocument list: sofa, armchair, chair, table, desk, bed, wardrobe, dresser, nightstand, shelf, unknown) and free `subtype` (cabinet, bookshelf, television, refrigerator...), `width_m` (local +X), `depth_m` (local +Z, the front), `height_m`, `position` (footprint centre), `yaw_deg`, `front_identifiable`, `tolerance_m`, `visible_in` (photo orders), and `status` for dimensions, position and yaw.

Status values are `measured` (tape or laser), `estimated` (judged by eye) and `unknown`. Unknown fields are skipped by
the evaluation. The room frame follows `contracts/README.md`: origin at the inner corner named in `frame.origin`,
+Y up, yaw +90 degrees maps local +X to world -Z.

```sh
python -I bench/real_manifest.py DATA_ROOT --out ~/movelogic-cv/data/real-rooms.jsonl --write-split
python -I bench/real_bench.py run  DATA_ROOT --manifest ~/movelogic-cv/data/real-rooms.jsonl --split val --save-proposals P --out R.json
python -I bench/real_bench.py eval DATA_ROOT --manifest ~/movelogic-cv/data/real-rooms.jsonl --split val --proposals P --out R.json
```

- `real_manifest.py` validates every `truth.json` against the schema and the domain checks (unique ids, polygon
  orientation, openings on existing walls), checks each photo's sha256, refuses a photo used in two rooms, and
  assigns the split from a salted sha256 of `building_id` (40 % test). It writes the private JSONL manifest and
  refuses a path inside the repository. It warns when fewer than 5 test rooms exist.
- `real_bench.py run` uses the worker's own model factory and environment (`MOVELOGIC_DEVICE`, `MOVELOGIC_SEG_MODEL`,
  `MOVELOGIC_SEG_THRESHOLD`); `eval` scores saved proposals without loading models. Only the requested split is read.
- Scoring (`room_eval.py`): the reconstruction's frame is aligned to the truth frame by the one of four quarter turns
  that matches the most objects; matching is one-to-one (Hungarian) on centre distance, at most 1 m, with the
  category gate chair/armchair/sofa, table/desk, bed. Reported per room and pooled per split: recall, precision,
  missed, merged (an unmatched truth object inside a matched prediction's footprint), duplicates and split objects,
  false positives, detections on furniture the v2 contract cannot name, centre error, arrangement error (mean offset
  removed), centre-to-nearest-wall error, width/depth/height and long/short side errors (signed and absolute),
  footprint IoU, yaw error modulo the object's symmetry (front compared only when the truth says it is
  identifiable and the proposal did not mark it ambiguous), room size per axis with whether both walls were
  observed, registered fraction, uncertainty coverage (share of errors within the declared `uncertainty`), and
  planner checks (overlapping footprints, objects outside the room polygon, objects whose uncertainty exceeds
  0.25 m or 30 degrees). Everything is reported raw and after one reference length (the truth's longer room side
  over the same estimated side). Bootstrap 95 % intervals resample whole rooms and appear only with 5 or more rooms.
- Test rooms are for the final check of a chosen configuration; record in `docs/CHANGES.md` how often the test split
  has been evaluated.

## Capturing a real room for `real_bench.py`

1. Ask the owner for consent (evaluation only unless training is agreed separately) and write it into `truth.json`.
2. Take 3–6 photos walking along one or two walls, each overlapping the previous by about a third, phone upright at chest height, floor and wall corners visible, no people.
3. Choose an inner corner as the origin and describe it in `frame.origin`. Measure the floor outline, the room height and the doors and windows from that corner.
4. For each piece of furniture measure width, depth and height, the distance of its footprint centre from the two walls through the origin, and its heading (which wall its front faces). Mark anything judged by eye as `estimated`.
5. Put the photos and `truth.json` in `DATA_ROOT/<room-name>/` and run `real_manifest.py`.
