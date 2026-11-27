import io
import json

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

    def run(self, capture, frames, on_stage):
        on_stage("segmentation")
        self.calls.append((capture, [fid for fid, _ in frames]))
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
    assert client.get("/health").json() == {"status": "ready"}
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
