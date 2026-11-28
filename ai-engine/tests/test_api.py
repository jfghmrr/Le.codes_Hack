import io
import json
import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from movelogic_cv.api import create_app

JOB = "6d0c4a7e-2f1b-4e8a-9c3d-5b7e1a2f9c04"


def jpeg() -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (320, 240), (120, 110, 100)).save(buffer, format="JPEG")
    return buffer.getvalue()


class Fake:
    def __init__(self):
        self.calls = []

    def run(self, capture, frames, on_stage, version=2):
        on_stage("segmentation")
        self.calls.append((capture, [fid for fid, _ in frames], version))
        return {"schema_version": 2, "kind": "scene_proposal"}


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("MOVELOGIC_WORKER_KEY", "k" * 40)
    fake = Fake()
    app = create_app(factory=lambda: fake, load_in_background=False)
    with TestClient(app) as c:
        c.fake = fake
        yield c


def body(frame_ids=("f0", "f1"), parts=None):
    capture = {"schema_version": 2, "request_id": "3f2b8c1e-5d4a-4c7b-9e21-0a6f4d2c8b17",
               "frames": [{"frame_id": f, "order": i, "source": "camera", "byte_size": 1} for i, f in enumerate(frame_ids)]}
    data = {"job": json.dumps({"job_id": JOB, "capture": capture})}
    files = parts if parts is not None else [("frame", (f, jpeg(), "application/octet-stream")) for f in frame_ids]
    return data, files


HEADERS = {"X-MoveLogic-Worker-Key": "k" * 40}


def test_health_and_auth(client):
    health = client.get("/health").json()
    assert health["status"] == "ready" and health["profile"]["worker"].startswith("movelogic-cv")
    data, files = body()
    assert client.post("/v2/reconstruct", data=data, files=files).status_code == 401
    assert client.get(f"/v2/progress/{JOB}").status_code == 401


def test_reconstruct_passes_frames_in_order(client):
    data, files = body()
    response = client.post("/v2/reconstruct", data=data, files=files, headers=HEADERS)
    assert response.status_code == 200, response.text
    assert response.json()["kind"] == "scene_proposal"
    assert client.fake.calls[0][1] == ["f0", "f1"]
    assert client.get(f"/v2/progress/{JOB}", headers=HEADERS).json() == {"stage": None}


def test_rejects_mismatched_or_unsupported_frames(client):
    data, files = body(parts=[("frame", ("f1", jpeg(), "application/octet-stream")), ("frame", ("f0", jpeg(), "x"))])
    response = client.post("/v2/reconstruct", data=data, files=files, headers=HEADERS)
    assert response.status_code == 422 and response.json()["error"]["code"] == "INVALID_INPUT"
    data, files = body(frame_ids=("f0",), parts=[("frame", ("f0", b"GIF89a....", "image/gif"))])
    response = client.post("/v2/reconstruct", data=data, files=files, headers=HEADERS)
    assert response.status_code == 422 and response.json()["error"]["code"] == "UNSUPPORTED_MEDIA"


def test_busy_worker_is_retryable(client):
    state = client.app.state.cv
    state.busy.acquire()
    try:
        data, files = body()
        response = client.post("/v2/reconstruct", data=data, files=files, headers=HEADERS)
        assert response.status_code == 429 and response.json()["error"]["retryable"] is True
    finally:
        state.busy.release()


ROOT = Path(__file__).resolve().parents[2]
V3_FIXTURE = json.loads((ROOT / "contracts" / "fixtures" / "scene-proposal-v3.valid.json").read_text())
V2_FIXTURE = json.loads((ROOT / "contracts" / "fixtures" / "scene-proposal.valid.json").read_text())


class Superset(Fake):
    """A worker whose pipeline always builds the v3 superset: the API must still answer v2 unless v3 was asked for."""

    def run(self, capture, frames, on_stage, version=2):
        super().run(capture, frames, on_stage, version)
        return json.loads(json.dumps(V3_FIXTURE))


def _client(monkeypatch, fake):
    monkeypatch.setenv("MOVELOGIC_WORKER_KEY", "k" * 40)
    return TestClient(create_app(factory=lambda: fake, load_in_background=False))


def test_proposal_version_header_is_negotiated(monkeypatch):
    fake = Superset()
    with _client(monkeypatch, fake) as c:
        data, files = body()
        plain = c.post("/v2/reconstruct", data=data, files=files, headers=HEADERS)
        assert plain.status_code == 200 and plain.json() == V2_FIXTURE  # down-converted, exactly the v2 golden
        for asked, answered in (("3", 3), ("4", 3), ("2", 2)):
            data, files = body()
            r = c.post("/v2/reconstruct", data=data, files=files, headers=HEADERS | {"X-MoveLogic-Proposal-Version": asked})
            assert r.status_code == 200 and r.json()["schema_version"] == answered, asked
        assert [call[2] for call in fake.calls] == [2, 3, 3, 2]
        for bad in ("1", "x", "", "99999", "3.0"):
            data, files = body()
            r = c.post("/v2/reconstruct", data=data, files=files, headers=HEADERS | {"X-MoveLogic-Proposal-Version": bad})
            assert r.status_code == 422 and r.json()["error"]["code"] == "INVALID_INPUT", bad
        assert len(fake.calls) == 4  # a bad header never reaches the models


class OutOfMemory(Fake):
    def __init__(self, failures):
        super().__init__()
        self.failures = failures

    def run(self, capture, frames, on_stage, version=2):
        if self.failures:
            self.failures -= 1
            raise self.failures_type("CUDA out of memory. Tried to allocate 2.00 GiB" if self.failures_type is not ValueError
                                     else "bad geometry")
        return super().run(capture, frames, on_stage, version)


def test_out_of_memory_is_retryable_frees_memory_and_keeps_serving(monkeypatch):
    import movelogic_cv.api as api

    released = []
    monkeypatch.setattr(api, "release_gpu_memory", lambda: released.append(True))
    fake = OutOfMemory(failures=1)
    fake.failures_type = type("OutOfMemoryError", (RuntimeError,), {})
    with _client(monkeypatch, fake) as c:
        data, files = body()
        r = c.post("/v2/reconstruct", data=data, files=files, headers=HEADERS)
        assert r.status_code == 503 and r.json()["error"] == {"code": "RECOGNITION_UNAVAILABLE", "retryable": True,
                                                              "message": "out of GPU memory"}
        assert released == [True]
        assert not c.app.state.cv.busy.locked()
        data, files = body()
        assert c.post("/v2/reconstruct", data=data, files=files, headers=HEADERS).status_code == 200
        counters = c.get("/health").json()["counters"]
        assert counters["out_of_memory"] == 1 and counters["succeeded"] == 1 and counters["failed"] == 0


def test_other_failures_are_final_and_release_the_worker(monkeypatch):
    fake = OutOfMemory(failures=1)
    fake.failures_type = ValueError  # not a memory error: the job fails for good
    with _client(monkeypatch, fake) as c:
        data, files = body()
        r = c.post("/v2/reconstruct", data=data, files=files, headers=HEADERS)
        assert r.status_code == 500 and r.json()["error"]["retryable"] is False
        assert not c.app.state.cv.busy.locked()
        assert c.get("/health").json()["counters"]["failed"] == 1


def test_health_is_loading_until_the_factory_including_warmup_returns(monkeypatch):
    gate = threading.Event()

    def factory():
        gate.wait(5)
        return Fake()

    monkeypatch.setenv("MOVELOGIC_WORKER_KEY", "k" * 40)
    with TestClient(create_app(factory=factory, load_in_background=True)) as c:
        assert c.get("/health").json()["status"] == "loading"
        data, files = body()
        r = c.post("/v2/reconstruct", data=data, files=files, headers=HEADERS)
        assert r.status_code == 503 and r.json()["error"]["retryable"] is True
        gate.set()
        for _ in range(100):
            if c.get("/health").json()["status"] == "ready":
                break
            time.sleep(0.02)
        assert c.get("/health").json()["status"] == "ready"


def test_failed_factory_reports_failed(monkeypatch):
    def factory():
        raise FileNotFoundError("missing weights")

    monkeypatch.setenv("MOVELOGIC_WORKER_KEY", "k" * 40)
    with TestClient(create_app(factory=factory, load_in_background=False)) as c:
        assert c.get("/health").json()["status"] == "failed"


def test_warm_up_runs_one_synthetic_scan_in_inference_mode():
    import torch

    from movelogic_cv.api import warm_up

    seen = []

    class Recorder:
        def run(self, capture, frames, on_stage, version=2):
            seen.append((capture["frames"][0]["frame_id"], frames[0][0], len(frames), version,
                         torch.is_inference_mode_enabled()))
            assert frames[0][1][:3] == b"\xff\xd8\xff"  # a JPEG the real decoder accepts
            return {}

    assert warm_up(Recorder(), 3) >= 0
    assert seen == [("f0", "f0", 1, 3, True)]
