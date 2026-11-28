"""GPU smoke test: CUDA visible, a tensor op, both production models run forward on the GPU.

    MOVELOGIC_MODEL_DIR=... python -I gpu/smoke_test.py [cuda|cpu]

Prints one JSON object. Exit code 1 if CUDA was requested and is missing or a model fails.
"""

import json
import platform
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np  # noqa: E402
import torch  # noqa: E402
from PIL import Image  # noqa: E402

from movelogic_cv.models import DepthEstimator, Segmenter, resolve_device  # noqa: E402


def main(requested: str) -> int:
    device = resolve_device(requested)
    report: dict = {"python": platform.python_version(), "torch": torch.__version__, "torch_cuda": torch.version.cuda,
                    "cuda_available": torch.cuda.is_available(), "device": device}
    if device == "cuda":
        report["gpu"] = torch.cuda.get_device_name(0)
        report["capability"] = ".".join(map(str, torch.cuda.get_device_capability(0)))
        report["bf16_supported"] = torch.cuda.is_bf16_supported()
        report["cudnn"] = torch.backends.cudnn.version()
        a = torch.randn(1024, 1024, device="cuda")
        report["matmul_ok"] = bool(torch.allclose((a @ a.T).cpu(), a.cpu() @ a.cpu().T, rtol=1e-3, atol=1e-2))
    rng = np.random.default_rng(0)
    image = Image.fromarray(rng.integers(0, 255, (480, 640, 3), dtype=np.uint8))
    seg = Segmenter(device=device)
    depth = DepthEstimator(device=device)
    for _ in range(2):  # second pass is warm
        t = time.perf_counter()
        instances = seg(image)
        d = depth(image, (512, 384))
        if device == "cuda":
            torch.cuda.synchronize()
        elapsed = (time.perf_counter() - t) * 1000
    report.update({"seg_device_label": seg.device_label, "depth_device_label": depth.device_label,
                   "seg_instances_on_noise": len(instances), "depth_shape": list(d.shape),
                   "depth_finite": bool(np.isfinite(d).all()), "warm_ms_seg_plus_depth": round(elapsed, 1)})
    if device == "cuda":
        report["max_memory_allocated_mib"] = round(torch.cuda.max_memory_allocated() / 2**20, 1)
    print(json.dumps(report, indent=1))
    return 0 if report["depth_finite"] else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1] if len(sys.argv) > 1 else "cuda"))
