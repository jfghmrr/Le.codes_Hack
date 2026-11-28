#!/usr/bin/env bash
# Build the CUDA research environment for the CV worker on the RTX 4090 server, without root and
# without touching the system Python. Everything lives under $ROOT (default ~/movelogic-cv).
#
#   ai-engine/gpu/setup_server_env.sh SRC_DIR
#
# SRC_DIR is a copy of ai-engine/ (pyproject.toml + uv.lock). The venv gets exactly the locked
# versions of every package; only torch/torchvision are swapped for the CUDA builds of the SAME
# versions (torch 2.15.0, torchvision 0.29.2) from the official PyTorch cu134 index. cu134 was chosen
# because the host driver 615.71.09 reports CUDA UMD 13.4 and cu134 is the newest index that serves
# torch 2.15.0 (cu132 also does; cu126-cu131 and cu133 do not).
# Idempotent: rerunning only fills in what is missing.
set -euo pipefail

SRC=${1:?usage: setup_server_env.sh SRC_DIR}
ROOT=${MOVELOGIC_ROOT:-$HOME/movelogic-cv}
UV_VERSION=0.11.29
TORCH_INDEX=https://download.pytorch.org/whl/cu134
VENV=$ROOT/venv-gpu
export MOVELOGIC_MODEL_DIR=$ROOT/models

mkdir -p "$ROOT"/{models,data,results} "$HOME/.local/bin"

# 1. uv: official release tarball, checksum verified, user-level binary.
if ! "$HOME/.local/bin/uv" --version 2>/dev/null | grep -q "uv $UV_VERSION"; then
  tmp=$(mktemp -d)
  base=https://github.com/astral-sh/uv/releases/download/$UV_VERSION/uv-x86_64-unknown-linux-gnu.tar.gz
  curl -fsSL -o "$tmp/uv.tar.gz" "$base"
  curl -fsSL -o "$tmp/uv.tar.gz.sha256" "$base.sha256"
  (cd "$tmp" && echo "$(cut -d' ' -f1 uv.tar.gz.sha256)  uv.tar.gz" | sha256sum -c -)
  tar -xzf "$tmp/uv.tar.gz" -C "$tmp"
  install -m 0755 "$tmp"/uv-x86_64-unknown-linux-gnu/uv "$tmp"/uv-x86_64-unknown-linux-gnu/uvx "$HOME/.local/bin/"
  rm -rf "$tmp"
fi
UV=$HOME/.local/bin/uv

# 2. Python 3.12 managed by uv (user-level) and the venv.
"$UV" python install 3.12
[ -x "$VENV/bin/python" ] || "$UV" venv --python 3.12 "$VENV"

# 3. Locked closure (production + dev + bench groups) minus torch/torchvision, then CUDA torch.
req=$ROOT/results/requirements-gpu.txt
"$UV" export --directory "$SRC" --locked --no-hashes --no-emit-project --all-groups \
  | grep -vE '^(torch|torchvision)==' > "$req"
"$UV" pip install --python "$VENV/bin/python" --index-url "$TORCH_INDEX" \
  "torch==2.15.0+cu134" "torchvision==0.29.2+cu134"
"$UV" pip install --python "$VENV/bin/python" --no-deps -r "$req"
"$UV" pip check --python "$VENV/bin/python" || true  # torch +cu134 vs +cpu local tags only

# 4. Pinned weights (production models; add --experimental for the others).
"$VENV/bin/python" -I "$SRC/fetch_models.py"

echo "venv: $VENV"
"$VENV/bin/python" -I -c "import torch, torchvision; print('torch', torch.__version__, 'cuda', torch.version.cuda, 'tv', torchvision.__version__)"
