#!/bin/sh
# Appends one line every INTERVAL seconds until killed: total GPU memory used, per-process GPU memory (nvidia-smi) and
# the memory of the named containers (docker stats). Used around staging runs to find peaks and growth.
#   sh deploy/staging/sample-resources.sh OUT INTERVAL CONTAINER...
set -u
out=$1; interval=$2; shift 2
while :; do
  gpu=$(nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits | head -n 1)
  apps=$(nvidia-smi --query-compute-apps=pid,used_memory --format=csv,noheader,nounits | tr -d ' ' | tr '\n' ';')
  mem=$(docker stats --no-stream --format '{{.Name}}={{.MemUsage}}' "$@" | tr -d ' ' | tr '\n' ';')
  echo "$(date +%s) gpu_used_mib=$gpu apps=$apps mem=$mem" >> "$out"
  sleep "$interval"
done
