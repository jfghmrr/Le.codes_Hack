"""Internal HTTP API of the CV worker. Only the Rust API calls it; it is never exposed publicly.

POST /v2/reconstruct   multipart: `job` = {"job_id", "capture"}, then `frame` parts (file name = frame_id).
                       Header `X-MoveLogic-Proposal-Version: 3` asks for SceneProposal v3; without it the answer is v2.
GET  /v2/progress/{id} {"stage": <stage or null>}
GET  /health           {"status": "ready" | "loading" | "failed", "profile": {...}, "counters": {...}}
                       "ready" only after the models are loaded and one warm-up scan has run. The profile names the
                       models, device and versions (nothing secret); the Rust API reads only "status".
"""

from __future__ import annotations

import contextlib
import gc
import hmac
import io
import json
import logging
import os
import re
import sys
import threading
import time
from collections import OrderedDict
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from . import VERSION, contract
from .imageio import ImageRejected, sniff

log = logging.getLogger("movelogic.cv")
FRAME_LIMIT = 12 * 1024 * 1024
TOTAL_LIMIT = 64 * 1024 * 1024
JOB_ID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
FRAME_ID = re.compile(r"^f[0-9]{1,2}$")


def error(status: int, code: str, retryable: bool, message: str) -> JSONResponse:
    return JSONResponse({"error": {"code": code, "retryable": retryable, "message": message}}, status_code=status)


def is_out_of_memory(exc: BaseException) -> bool:
    """torch.cuda.OutOfMemoryError (also raised as a plain RuntimeError by some kernels), without importing torch."""
    return type(exc).__name__ == "OutOfMemoryError" or "out of memory" in str(exc).lower()


def release_gpu_memory() -> None:
    """After a failed job: drop the job's tensors and return cached blocks, so the next job starts from the
    model weights only. Not done after every job (the cache makes warm jobs faster)."""
    gc.collect()
    torch = sys.modules.get("torch")
    if torch is not None and torch.cuda.is_available():
        torch.cuda.empty_cache()


def inference_context():
    """torch.inference_mode for the whole job when torch is loaded (real models); nothing for test doubles."""
    torch = sys.modules.get("torch")
    return torch.inference_mode() if torch is not None else contextlib.nullcontext()


def warmup_frames() -> list[tuple[str, bytes]]:
    """One textured synthetic photo (no user data) that goes through every stage once before /health is ready."""
    import numpy as np
    from PIL import Image

    rng = np.random.default_rng(0)
    pixels = (rng.random((480, 640, 3)) * 255).astype(np.uint8)
    buffer = io.BytesIO()
    Image.fromarray(pixels).save(buffer, format="JPEG", quality=90)
    return [("f0", buffer.getvalue())]


def warm_up(reconstructor, version: int) -> float:
    """Runs one synthetic scan; returns its duration in ms. Any exception means the worker is not usable."""
    frames = warmup_frames()
    capture = {"schema_version": 2, "request_id": "00000000-0000-4000-8000-000000000000",
               "frames": [{"frame_id": "f0", "order": 0, "source": "gallery", "byte_size": len(frames[0][1])}]}
    started = time.perf_counter()
    with inference_context():
        reconstructor.run(capture, frames, lambda s: None, version=version)
    return (time.perf_counter() - started) * 1000


class State:
    def __init__(self):
        self.reconstructor = None
        self.status = "loading"
        self.profile: dict = {"worker": VERSION}
        self.counters = {"succeeded": 0, "refused": 0, "failed": 0, "out_of_memory": 0, "busy": 0}
        self.busy = threading.Lock()
        self.progress: OrderedDict[str, str | None] = OrderedDict()

    def load(self, factory):
        try:
            started = time.perf_counter()
            self.reconstructor = factory()
            self.profile = {"worker": VERSION, **getattr(self.reconstructor, "profile", {}),
                            "ready_after_ms": round((time.perf_counter() - started) * 1000)}
            self.status = "ready"
            log.info("models ready: %s", self.profile)
        except Exception:  # keep serving /health so the API can report the failure
            log.exception("model loading failed")
            self.status = "failed"

    def stage(self, job_id: str, stage: str | None):
        self.progress[job_id] = stage
        self.progress.move_to_end(job_id)
        while len(self.progress) > 64:
            self.progress.popitem(last=False)


def default_factory():
    import torch

    from .categories import OPEN_VOCAB_MODEL, extended_enabled
    from .models import (BOX_MASK_MODEL, DepthEstimator, ExtendedDetector, Segmenter, config_from_env,
                         resolve_device)
    from .pipeline import Reconstructor

    torch.set_num_threads(max(1, min(32, int(os.getenv("MOVELOGIC_TORCH_THREADS", "4")))))
    config = config_from_env()
    device = resolve_device(config.device)
    extended = extended_enabled()
    log.info("models: %s threshold %.2f on %s (requested %s), extended categories %s", config.seg_model,
             config.seg_threshold, device, config.device, "on" if extended else "off")
    segmenter, depth = Segmenter(config.seg_threshold, device, config.seg_model), DepthEstimator(device)
    reconstructor = Reconstructor(segmenter, depth, extended=ExtendedDetector.from_rules(device) if extended else None)
    versions = [2, 3] if extended else [2]
    reconstructor.profile = {
        "device": segmenter.device_label, "device_requested": config.device,
        "segmentation": {"model": config.seg_model, "threshold": config.seg_threshold, "version": segmenter.version,
                         "precision": "fp32"},
        "depth": {"model": depth.name, "revision": depth.revision},
        "extended_categories": ({"detector": OPEN_VOCAB_MODEL, "masks": BOX_MASK_MODEL} if extended else None),
        "proposal_versions": versions,
    }
    reconstructor.profile["warmup_ms"] = round(warm_up(reconstructor, versions[-1]))
    if device.startswith("cuda"):
        reconstructor.profile["cuda_reserved_mib"] = round(torch.cuda.memory_reserved() / 2**20)
    return reconstructor


def create_app(factory=default_factory, load_in_background: bool = True) -> FastAPI:
    state = State()

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        if load_in_background:  # /health answers "loading" until the models are in memory
            threading.Thread(target=state.load, args=(factory,), daemon=True).start()
        else:
            state.load(factory)
        yield

    app = FastAPI(title="MoveLogic CV worker", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    app.state.cv = state
    key = os.getenv("MOVELOGIC_WORKER_KEY", "")
    if not key:
        log.warning("MOVELOGIC_WORKER_KEY is not set: only loopback callers are accepted")

    def authorized(request: Request) -> bool:
        if key:
            return hmac.compare_digest(request.headers.get("x-movelogic-worker-key", ""), key)
        return request.client is not None and request.client.host in {"127.0.0.1", "::1"}

    @app.get("/health")
    def health():
        return {"status": state.status, "profile": state.profile, "counters": state.counters}

    @app.get("/v2/progress/{job_id}")
    def progress(job_id: str, request: Request):
        if not authorized(request):
            return error(401, "UNAUTHENTICATED", False, "worker key")
        return {"stage": state.progress.get(job_id)}

    @app.post("/v2/reconstruct")
    async def reconstruct(request: Request):
        if not authorized(request):
            return error(401, "UNAUTHENTICATED", False, "worker key")
        if state.status != "ready":
            return error(503, "RECOGNITION_UNAVAILABLE", True, f"models {state.status}")
        try:
            version = contract.requested_version(request.headers.get(contract.PROPOSAL_VERSION_HEADER))
        except contract.ContractError as bad:
            return error(422, "INVALID_INPUT", False, str(bad))
        try:
            form = await request.form(max_files=8, max_fields=1)
        except Exception:
            return error(422, "INVALID_INPUT", False, "malformed multipart body")
        items = list(form.multi_items())
        if not items or items[0][0] != "job" or not isinstance(items[0][1], str):
            return error(422, "INVALID_INPUT", False, "first part must be the job JSON")
        try:
            job = json.loads(items[0][1])
            job_id, capture = job["job_id"], job["capture"]
            declared = [f["frame_id"] for f in sorted(capture["frames"], key=lambda f: f["order"])]
        except (ValueError, KeyError, TypeError):
            return error(422, "INVALID_INPUT", False, "invalid job JSON")
        if not JOB_ID.match(str(job_id)) or not 1 <= len(declared) <= 8 or not all(FRAME_ID.match(str(f)) for f in declared):
            return error(422, "INVALID_INPUT", False, "invalid job identifiers")
        frames, total = [], 0
        for name, value in items[1:]:
            if name != "frame" or isinstance(value, str):
                return error(422, "INVALID_INPUT", False, "unexpected part")
            data = await value.read(FRAME_LIMIT + 1)
            total += len(data)
            if len(data) > FRAME_LIMIT or total > TOTAL_LIMIT:
                return error(422, "INVALID_INPUT", False, "frame too large")
            if sniff(data) is None:
                return error(422, "UNSUPPORTED_MEDIA", False, "unsupported image type")
            frames.append((value.filename, data))
        if [fid for fid, _ in frames] != declared:
            return error(422, "INVALID_INPUT", False, "frames do not match the capture")
        if not state.busy.acquire(blocking=False):  # one job at a time: the API retries later, with backoff
            state.counters["busy"] += 1
            return error(429, "RATE_LIMIT", True, "worker busy")

        def job():
            with inference_context():
                return state.reconstructor.run(capture, frames, lambda s: state.stage(job_id, s), version=version)

        out_of_memory = False
        try:
            state.stage(job_id, None)
            proposal = contract.for_version(await run_in_threadpool(job), version)
            state.counters["succeeded"] += 1
            return proposal
        except ImageRejected as rejected:
            state.counters["refused"] += 1
            return error(422, "INVALID_INPUT", False, str(rejected))
        except Exception as exc:
            if not is_out_of_memory(exc):
                state.counters["failed"] += 1
                log.exception("reconstruction failed for job %s", job_id)
                return error(500, "INTERNAL", False, "reconstruction failed")
            # The API retries a 503 (bounded by its MAX_ATTEMPTS); the worker stays up and frees the job's memory
            # below, once the exception and its traceback (which hold the job's tensors) are gone.
            state.counters["out_of_memory"] += 1
            out_of_memory = True
            log.error("out of GPU memory in job %s; the attempt is retryable", job_id)
        finally:
            state.stage(job_id, None)
            if not out_of_memory:
                state.busy.release()
        try:
            release_gpu_memory()
        finally:
            state.busy.release()  # the next job may start only after the memory is back
        return error(503, "RECOGNITION_UNAVAILABLE", True, "out of GPU memory")

    return app
