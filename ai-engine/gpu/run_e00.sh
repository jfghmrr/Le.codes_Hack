#!/usr/bin/env bash
# E00: the exact production segmenter (RF-DETR Seg Nano, threshold 0.35, FP32) on the COCO indoor-4 benchmark,
# on the GPU for val and test, a CPU-vs-GPU parity check on 20 val images, and the synthetic geometry bench.
#
#   ai-engine/gpu/run_e00.sh SRC_DIR GIT_SHA
#
# Runs from a copy of ai-engine/ with the venv from setup_server_env.sh. GPU jobs take the shared lock.
set -euo pipefail
SRC=${1:?usage: run_e00.sh SRC_DIR GIT_SHA}
SHA=${2:?git sha of the code copy}
ROOT=${MOVELOGIC_ROOT:-$HOME/movelogic-cv}
PY=$ROOT/venv-gpu/bin/python
OUT=$ROOT/results/e00
COCO=$ROOT/data/coco
export MOVELOGIC_MODEL_DIR=$ROOT/models OMP_NUM_THREADS=8 MKL_NUM_THREADS=8 OPENBLAS_NUM_THREADS=8
mkdir -p "$OUT"
cd "$SRC"
gpu() { flock "$ROOT/gpu.lock" timeout 3600 "$@"; }

gpu "$PY" -I bench/coco_bench.py run --coco "$COCO" --split val --device cuda --sweep --check-direct 200 \
  --git-sha "$SHA" --out "$OUT/val-cuda.json"
gpu "$PY" -I bench/coco_bench.py run --coco "$COCO" --split test --device cuda --check-direct 100 \
  --git-sha "$SHA" --out "$OUT/test-cuda.json"
gpu "$PY" -I bench/coco_bench.py run --coco "$COCO" --split val --limit 20 --device cuda --warmup 2 --progress 0 \
  --git-sha "$SHA" --save-dets "$OUT/parity-cuda.dets.json" --out "$OUT/parity-cuda.json"
timeout 3600 "$PY" -I bench/coco_bench.py run --coco "$COCO" --split val --limit 20 --device cpu --warmup 2 \
  --progress 0 --git-sha "$SHA" --save-dets "$OUT/parity-cpu.dets.json" --out "$OUT/parity-cpu.json"
"$PY" -I bench/coco_bench.py parity "$OUT/parity-cpu.dets.json" "$OUT/parity-cuda.dets.json" > "$OUT/parity.json"
timeout 3600 "$PY" -I bench/synthetic_bench.py 20 1000 > "$OUT/synthetic.txt" 2>&1
echo E00 done
