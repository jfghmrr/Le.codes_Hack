"""Internal HTTP API of the CV worker. Only the Rust API calls it; it is never exposed publicly.

POST /v2/reconstruct   multipart: `job` = {"job_id", "capture"}, then `frame` parts (file name = frame_id)
GET  /v2/progress/{id} {"stage": <stage or null>}
GET  /health           {"status": "ready" | "loading" | "failed"}
"""

from __future__ import annotations

import hmac
import json
import logging
import os
import re
import threading
from collections import OrderedDict
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from .imageio import ImageRejected, sniff

log = logging.getLogger("movelogic.cv")
FRAME_LIMIT = 12 * 1024 * 1024
TOTAL_LIMIT = 64 * 1024 * 1024
JOB_ID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
FRAME_ID = re.compile(r"^f[0-9]{1,2}$")


def error(status: int, code: str, retryable: bool, message: str) -> JSONResponse:
    return JSONResponse({"error": {"code": code, "retryable": retryable, "message": message}}, status_code=status)


class State:
    def __init__(self):
        self.reconstructor = None
        self.status = "loading"
        self.busy = threading.Lock()
        self.progress: OrderedDict[str, str | None] = OrderedDict()

    def load(self, factory):
        try:
            self.reconstructor = factory()
            self.status = "ready"
            log.info("models ready")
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

    from .models import DepthEstimator, Segmenter, config_from_env, resolve_device
    from .pipeline import Reconstructor

    torch.set_num_threads(max(1, min(32, int(os.getenv("MOVELOGIC_TORCH_THREADS", "4")))))
    config = config_from_env()
    device = resolve_device(config.device)
    log.info("models: %s threshold %.2f on %s (requested %s)", config.seg_model, config.seg_threshold, device,
             config.device)
    return Reconstructor(Segmenter(config.seg_threshold, device, config.seg_model), DepthEstimator(device))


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
        return {"status": state.status}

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
        if not state.busy.acquire(blocking=False):
            return error(429, "RATE_LIMIT", True, "worker busy")
        try:
            state.stage(job_id, None)
            proposal = await run_in_threadpool(state.reconstructor.run, capture, frames, lambda s: state.stage(job_id, s))
        except ImageRejected as rejected:
            return error(422, "INVALID_INPUT", False, str(rejected))
        except Exception:
            log.exception("reconstruction failed for job %s", job_id)
            return error(500, "INTERNAL", False, "reconstruction failed")
        finally:
            state.stage(job_id, None)
            state.busy.release()
        return proposal

    return app
