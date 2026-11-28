#!/usr/bin/env bash
# Stage E runs (extended furniture categories) on the RTX 4090 server, as they were made on 2026-11-28.
#   bash gpu/run_stage_e.sh SRC_DIR GIT_SHA
# Needs ~/movelogic-cv/{venv-gpu,models,data/coco/val2017,data/lvis/lvis_v1_val.json}; the LVIS manifest step
# downloads the train2017 images it needs into data/coco/train2017. Every GPU job takes ~/movelogic-cv/gpu.lock.
set -u
SRC=${1:?source dir}
SHA=${2:?git sha}
ROOT=$HOME/movelogic-cv
R=$ROOT/results/e
mkdir -p "$R"
cd "$SRC"
export MOVELOGIC_MODEL_DIR=$ROOT/models OMP_NUM_THREADS=8 MKL_NUM_THREADS=8 TOKENIZERS_PARALLELISM=false
PY="$ROOT/venv-gpu/bin/python -I"
G="flock $ROOT/gpu.lock timeout 3600 $PY"
LV="--lvis $ROOT/data/lvis/lvis_v1_val.json --coco $ROOT/data/coco --manifest bench/manifests/lvis-furniture-v1.jsonl --git-sha $SHA"
C6="--class-set indoor6 --manifest bench/manifests/coco-indoor6-v1.jsonl --coco $ROOT/data/coco --device cuda --git-sha $SHA"

# manifests (must reproduce the sha256 in bench/README.md)
timeout 3600 $PY bench/lvis_bench.py manifest --lvis $ROOT/data/lvis/lvis_v1_val.json --coco $ROOT/data/coco --out $R/lvis-check.jsonl > $R/manifest.log 2>&1
timeout 900 $PY bench/coco_bench.py manifest --class-set indoor6 --coco $ROOT/data/coco --out $R/coco6-check.jsonl >> $R/manifest.log 2>&1

# 1. RF-DETR's own tv/refrigerator on COCO (val; test once for the chosen Medium)
for m in rf-detr-seg-medium rf-detr-seg-nano; do
  $G bench/coco_bench.py run $C6 --split val --model $m --sweep --out $R/coco6-$m-val.json > $R/coco6-$m-val.log 2>&1
done
$G bench/coco_bench.py run $C6 --split test --model rf-detr-seg-medium --out $R/coco6-rf-detr-seg-medium-test.json > $R/coco6-medium-test.log 2>&1

# 2. open-vocabulary detectors on LVIS val (prompts v1/v2), RF-DETR on the val2017-sourced images
run() { name=$1; shift; $G bench/lvis_bench.py run $LV "$@" --save-dets $R/$name.dets.json --out $R/$name.json > $R/$name.log 2>&1; echo "== $name $?"; }
run owl-v1-val --split val --detector owlv2 --prompts v1 --masks sam2
run gd-v1-val-chunk --split val --detector gdino --prompts v1 --masks sam2
run rfm-val2017 --split val --detector rf-detr-seg-medium --source val2017
run owl-v2-val --split val --detector owlv2 --prompts v2
run owl-v3-val --split val --detector owlv2 --prompts v3
run owl-v1-val-nonms --split val --detector owlv2 --prompts v1 --nms-iou 0
run owl-v1-val-nms07 --split val --detector owlv2 --prompts v1 --nms-iou 0.7
run gd-v2-val --split val --detector gdino --prompts v2

# 3. the extended pass end to end (Segmenter.detect + ExtendedDetector.from_rules), val then test once
ext() { name=$1; shift; $G bench/lvis_bench.py extended $LV "$@" --save-dets $R/$name.dets.json --out $R/$name.json > $R/$name.log 2>&1; echo "== $name $?"; }
ext ext-val-val2017 --split val --source val2017 --check-v2 614
ext ext-val-all --split val --source all --check-v2 0
ext ext-val-val2017-nano --split val --source val2017 --model rf-detr-seg-nano --check-v2 614
run owl-v1-test --split test --detector owlv2 --prompts v1 --masks sam2 --thresholds-from $R/owl-v1-val.json
ext ext-test-val2017 --split test --source val2017 --check-v2 627
ext ext-test-all --split test --source all --check-v2 0
# CPU latency of the extended pass (no GPU lock needed)
timeout 1800 $PY bench/lvis_bench.py extended $LV --split val --source val2017 --device cpu --limit 40 --check-v2 0 --out $R/ext-val-cpu40.json > $R/ext-val-cpu40.log 2>&1

$PY bench/extended_report.py $R --out $R/extended-categories --preamble bench/results/extended-categories-2026-11-28.findings.md
