#!/bin/sh
# GPU worker entry (Dockerfile.gpu): verify the weights the configured profile loads, then start the worker.
# The weights directory is mounted read-only; a missing or changed file stops the container before any model loads.
set -eu
models="${MOVELOGIC_SEG_MODEL:-rf-detr-seg-nano} depth-anything-v2-metric-indoor-small"
case "$(printf '%s' "${MOVELOGIC_EXTENDED_CATEGORIES:-0}" | tr 'A-Z' 'a-z')" in
  1|true|yes|on) models="$models owlv2-base-patch16-ensemble sam2.1-hiera-tiny" ;;
esac
for model in $models; do
  /app/.venv/bin/python -I /app/fetch_models.py --check --only "$model" >/dev/null || {
    echo "weights check failed for $model in $MOVELOGIC_MODEL_DIR (run fetch_models.py --only $model there)" >&2
    exit 1
  }
done
echo "weights verified: $models"
# One process, one job at a time (the API serialises GPU work); bound to all interfaces inside the container only.
exec /app/.venv/bin/uvicorn worker:app --host 0.0.0.0 --port 7317 --workers 1
