"""End-to-end check of the scan backend: token → upload → durable job → worker → proposal → signed preview.

    set -a; . ./.env; set +a
    ai-engine/.venv/bin/python -I prep/labs/e2e/backend_e2e.py PHOTO [PHOTO ...]

Mints contract tokens (contracts/README.md "API token") for two guest sessions, so it also checks that
one owner cannot read another owner's scan. Prints timings and a summary; secrets are never printed.
"""

import base64
import hashlib
import hmac
import json
import os
import sys
import time
import uuid
from pathlib import Path

import requests

API = os.environ.get("PUBLIC_MOVELOGIC_API", "http://127.0.0.1:7318")
SECRET = os.environ["MOVELOGIC_API_SECRET"].encode()


def b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def token(sid: str, uid: str | None = None, ttl: int = 900) -> str:
    now = int(time.time())
    payload = b64url(json.dumps({"v": 1, "aud": "movelogic-api", "sid": sid, "uid": uid, "iat": now, "exp": now + ttl},
                                separators=(",", ":")).encode())
    signed = f"mlt1.{payload}"
    return f"{signed}.{b64url(hmac.new(SECRET, signed.encode(), hashlib.sha256).digest())}"


def main(photos: list[Path]) -> None:
    owner, stranger = token("e2e-session-a"), token("e2e-session-b")
    frames = [(f"f{i}", p.read_bytes()) for i, p in enumerate(photos)]
    capture = {"schema_version": 2, "request_id": str(uuid.uuid4()),
               "frames": [{"frame_id": fid, "order": i, "source": "gallery", "byte_size": len(data)} for i, (fid, data) in enumerate(frames)]}
    files = [("capture", (None, json.dumps(capture), "application/json"))]
    files += [("frame", (fid, data, "application/octet-stream")) for fid, data in frames]
    assert requests.post(f"{API}/api/v2/scans", files=files, timeout=60).status_code == 401, "upload without a token must fail"
    started = time.perf_counter()
    response = requests.post(f"{API}/api/v2/scans", files=files, headers={"Authorization": f"Bearer {owner}"}, timeout=120)
    upload_s = time.perf_counter() - started
    assert response.status_code == 202, (response.status_code, response.text[:300])
    status = response.json()
    scan_id = status["scan_id"]
    again = requests.post(f"{API}/api/v2/scans", files=files, headers={"Authorization": f"Bearer {owner}"}, timeout=120)
    assert again.status_code in (200, 202) and again.json()["scan_id"] == scan_id, "same request_id must return the same scan"
    stages = []
    while status["state"] in ("queued", "running"):
        time.sleep(max(0.2, status["poll_after_ms"] / 1000))
        status = requests.get(f"{API}/api/v2/scans/{scan_id}", headers={"Authorization": f"Bearer {owner}"}, timeout=10).json()
        if status["stage"] and (not stages or stages[-1] != status["stage"]):
            stages.append(status["stage"])
    total_s = time.perf_counter() - started
    foreign = requests.get(f"{API}/api/v2/scans/{scan_id}", headers={"Authorization": f"Bearer {stranger}"}, timeout=10)
    assert foreign.status_code == 404, "another owner must not see the scan"
    preview = status["previews"][0]["url"] if status["previews"] else None
    preview_ok = None
    if preview:
        p = requests.get(preview, timeout=10)
        preview_ok = (p.status_code, p.headers.get("content-type"), len(p.content))
        tampered = requests.get(preview.replace("sig=", "sig=AAAA"), timeout=10)
        assert tampered.status_code == 404, "a tampered preview signature must fail"
    result = status.get("result") or {}
    print(json.dumps({
        "state": status["state"], "error": status["error"], "upload_s": round(upload_s, 2), "total_s": round(total_s, 2),
        "stages_seen": stages, "level": result.get("level"), "objects": [(o["category"], o["dimensions"]) for o in result.get("objects", [])],
        "warnings": [w["code"] for w in result.get("warnings", [])], "preview": preview_ok,
        "checks": ["no-token 401", "idempotent request_id", "foreign owner 404", "tampered preview 404"],
    }, ensure_ascii=False, indent=1))
    requests.delete(f"{API}/api/v2/scans/{scan_id}", headers={"Authorization": f"Bearer {owner}"}, timeout=10)


if __name__ == "__main__":
    main([Path(p) for p in sys.argv[1:]])
