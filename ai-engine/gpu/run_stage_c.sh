#!/usr/bin/env bash
# Stage C: detector challengers (E01-E03) and the GPU precision study on the COCO indoor-4 benchmark.
#
#   ai-engine/gpu/run_stage_c.sh SRC_DIR GIT_SHA PHASE [NAME ARGS...]
#
# PHASE val NAME ARGS...   one val run with the sweep, detections saved (ARGS go to coco_bench.py run)
# PHASE lat NAME ARGS...   latency-only val run at the operating point (--ap-threshold = --threshold)
# PHASE test NAME ARGS...  one test-split run (final candidates only)
# PHASE cold NAME ARGS...  cold start of a fresh process (coco_bench.py coldstart), 3 repeats
# PHASE depth              depth model precision parity (bench/depth_precision.py)
# PHASE parity A B         parity of two saved val runs at 0.35
# Results go to ~/movelogic-cv/results/c. Every GPU job takes the shared lock and a timeout.
set -euo pipefail
SRC=${1:?usage: run_stage_c.sh SRC_DIR GIT_SHA PHASE ...}
SHA=${2:?git sha of the code copy}
PHASE=${3:?phase}
shift 3
ROOT=${MOVELOGIC_ROOT:-$HOME/movelogic-cv}
PY=$ROOT/venv-gpu/bin/python
OUT=$ROOT/results/c
COCO=$ROOT/data/coco
export MOVELOGIC_MODEL_DIR=$ROOT/models OMP_NUM_THREADS=8 MKL_NUM_THREADS=8 OPENBLAS_NUM_THREADS=8 MOVELOGIC_GIT_SHA=$SHA
mkdir -p "$OUT"
cd "$SRC"
gpu() { flock "$ROOT/gpu.lock" timeout 3600 "$@"; }
quiet() { grep -v -e '\[INFO\]' -e 'WARNING' -e 'warnings.warn' -e FutureWarning || true; }

case "$PHASE" in
  val)
    NAME=$1; shift
    gpu "$PY" -I bench/coco_bench.py run --coco "$COCO" --split val --device cuda --sweep --progress 0 \
      --git-sha "$SHA" --save-dets "$OUT/$NAME.dets.json" --out "$OUT/$NAME.json" "$@" 2>&1 | quiet ;;
  lat)
    NAME=$1; shift
    gpu "$PY" -I bench/coco_bench.py run --coco "$COCO" --split val --device cuda --progress 0 \
      --git-sha "$SHA" --out "$OUT/$NAME.json" "$@" 2>&1 | quiet ;;
  test)
    NAME=$1; shift
    gpu "$PY" -I bench/coco_bench.py run --coco "$COCO" --split test --device cuda --progress 0 \
      --git-sha "$SHA" --out "$OUT/$NAME.json" "$@" 2>&1 | quiet ;;
  cold)
    NAME=$1; shift
    IMG=$COCO/val2017/$(head -1 bench/manifests/coco-indoor4-v1.jsonl | "$PY" -I -c 'import json,sys; print(json.loads(sys.stdin.read())["file_name"])')
    : > "$OUT/$NAME.jsonl"
    for _ in 1 2 3; do
      gpu bash -c '"$0" -I bench/coco_bench.py coldstart --t0 "$(date +%s.%N)" --image "$1" "${@:2}"' "$PY" "$IMG" "$@" \
        2>/dev/null | tail -1 >> "$OUT/$NAME.jsonl"
    done
    cat "$OUT/$NAME.jsonl" ;;
  depth)
    gpu "$PY" -I bench/depth_precision.py --coco "$COCO" --limit 60 --out "$OUT/depth-precision.json" 2>&1 | quiet ;;
  parity)
    "$PY" -I bench/coco_bench.py parity "$OUT/$1.dets.json" "$OUT/$2.dets.json" > "$OUT/parity-$1-vs-$2.json"
    cat "$OUT/parity-$1-vs-$2.json" ;;
  *) echo "unknown phase $PHASE" >&2; exit 2 ;;
esac
