"""Acceptance checks against a running staging stack through the real Rust API (upload, queue, worker, result).

    set -a; . STAGING_ENV; set +a      # MOVELOGIC_API_SECRET; never printed
    python -I bench/staging_acceptance.py series --api http://127.0.0.1:7418 --coco DIR --sizes 1,3,6,8 --sets 5 \
        --label gpu-medium --out RESULT.json
    python -I bench/staging_acceptance.py malformed --api URL --coco DIR --out RESULT.json
    python -I bench/staging_acceptance.py cancel --api URL --coco DIR --out RESULT.json
    python -I bench/staging_acceptance.py submit --api URL --coco DIR --size 8 --until running   # prints the scan id
    python -I bench/staging_acceptance.py wait --api URL --scan ID --out RESULT.json

Photos are COCO val2017 images of the frozen manifest's val split in image-id order, the same sets as
bench/pipeline_bench.py (the last set of each size repeats its first photo). They are unrelated open photos, so these
runs measure the service (latency, stability, errors, contract validity), never spatial accuracy.

A scan's end-to-end time runs from the start of the upload to the first poll that sees a terminal state; polls are
POLL_S apart, so it is at most POLL_S late. The worker time is the proposal's pipeline.timings_ms.total.
Output files hold numbers, states and codes only: no tokens, secrets, photos or host names.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import json
import os
import re
import struct
import sys
import time
import uuid
import zlib
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent))

from pipeline_bench import frame_sets, percentile, validators, without_timings  # noqa: E402

from movelogic_cv import contract  # noqa: E402

POLL_S = 0.05
SCANS_PER_SESSION = 25
TERMINAL = ("ready", "failed", "cancelled")


def b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def token(secret: bytes, sid: str, ttl: int = 900, now: int | None = None) -> str:
    """A contract API token (contracts/README.md "API token") for a guest session."""
    now = int(time.time()) if now is None else now
    claims = {"v": 1, "aud": "movelogic-api", "sid": sid, "uid": None, "iat": now, "exp": now + ttl}
    signed = f"mlt1.{b64url(json.dumps(claims, separators=(',', ':')).encode())}"
    return f"{signed}.{b64url(hmac.new(secret, signed.encode(), hashlib.sha256).digest())}"


def capture_for(frames: list[tuple[str, bytes]], request_id: str | None = None) -> dict:
    return {"schema_version": 2, "request_id": request_id or str(uuid.uuid4()),
            "frames": [{"frame_id": fid, "order": i, "source": "gallery", "byte_size": len(data)}
                       for i, (fid, data) in enumerate(frames)]}


def multipart(capture: dict | str, frames: list[tuple[str, bytes]]) -> list:
    body = capture if isinstance(capture, str) else json.dumps(capture)
    return [("capture", (None, body, "application/json"))] + [
        ("frame", (fid, data, "application/octet-stream")) for fid, data in frames]


def png_header_only(width: int, height: int) -> bytes:
    """A PNG whose header claims width x height with one tiny IDAT: the size check must refuse it before decoding."""
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(b"\0" * 64)) + chunk(b"IEND", b"")


def malformed_cases(jpeg: bytes) -> list[dict]:
    """Requests the API must refuse at upload (status, code), each with frames and the capture that goes with them."""
    one = [("f0", jpeg)]
    nine = [(f"f{i}", jpeg) for i in range(9)]
    oversize = [("f0", jpeg + b"\0" * (12 * 1024 * 1024 + 1 - len(jpeg)))]
    mismatch = capture_for(one)
    mismatch["frames"][0]["byte_size"] = len(jpeg) + 1
    return [
        {"name": "wrong_magic_bytes", "frames": [("f0", b"GIF89a" + jpeg[6:])], "expect": (415, "UNSUPPORTED_MEDIA")},
        {"name": "not_an_image", "frames": [("f0", b"plain text, not a photo " * 64)], "expect": (415, "UNSUPPORTED_MEDIA")},
        {"name": "truncated_jpeg", "frames": [("f0", jpeg[: len(jpeg) // 2])], "expect": (422, "INVALID_INPUT")},
        {"name": "header_claims_13000px", "frames": [("f0", png_header_only(13000, 13000))], "expect": (413, "PAYLOAD_TOO_LARGE")},
        {"name": "nine_frames", "frames": nine, "expect": (422, "PHOTO_LIMIT")},
        {"name": "frame_over_12_mib", "frames": oversize, "expect": (413, "PAYLOAD_TOO_LARGE")},
        {"name": "byte_size_mismatch", "frames": one, "capture": mismatch, "expect": (400, "INVALID_INPUT")},
        {"name": "capture_not_json", "frames": one, "capture": "{not json", "expect": (400, "INVALID_INPUT")},
        {"name": "no_frames", "frames": [], "capture": capture_for(one), "expect": (400, "INVALID_INPUT")},
    ]


def judge(case: dict, status: int, body: dict | None) -> dict:
    """Pass when the status and error code are the expected ones; any other 4xx is a clean refusal but recorded."""
    code = ((body or {}).get("error") or {}).get("code")
    want_status, want_code = case["expect"]
    return {"name": case["name"], "status": status, "code": code, "expected": [want_status, want_code],
            "exact": status == want_status and code == want_code, "clean_refusal": 400 <= status < 500 and code is not None}


def judge_job(outcome: dict, case: dict, status: dict) -> dict:
    """An upload the API accepted after all (it can decode a truncated JPEG) must end as a failed job with the expected
    code and retryable false: a clean refusal one step later."""
    error = status.get("error") or {}
    outcome.update(job_state=status["state"], job_error=error or None,
                   exact=status["state"] == "failed" and error.get("code") == case["expect"][1]
                   and error.get("retryable") is False)
    return outcome


def summarize_proposal(proposal: dict) -> dict:
    objects = proposal.get("objects", [])
    return {
        "quality": proposal.get("quality"),
        "objects": len(objects),
        "categories": dict(sorted(Counter(o["category"] for o in objects).items())),
        "geometry_status": dict(sorted(Counter(o["geometry_status"] for o in objects).items())),
        "support": dict(sorted(Counter(o.get("support") for o in objects).items())),
        "warnings": sorted({w["code"] for w in proposal.get("warnings", [])}),
        "timings_ms": proposal["pipeline"]["timings_ms"],
        "device": proposal["pipeline"]["device"],
        "models": [m["name"] for m in proposal["pipeline"]["models"]],
    }


def check_views(v2: dict, v3: dict | None, v2_schema, v3_schema) -> dict:
    """The legacy view (no proposal_version) must be a valid v2 with the four classes only; a v3 view must be valid
    v3 and down-convert to exactly the legacy view."""
    checks = {"v2_schema": not list(v2_schema.iter_errors(v2)),
              "v2_four_classes": all(o["category"] in contract.V2_CATEGORIES for o in v2.get("objects", []))}
    try:
        contract.check(v2)
        checks["v2_contract"] = v2.get("schema_version") == 2
    except Exception:  # contract.check raises on any violation
        checks["v2_contract"] = False
    if v3 is not None and v3.get("schema_version") == 3:
        checks["v3_schema"] = not list(v3_schema.iter_errors(v3))
        checks["v3_to_v2_equals_v2_view"] = without_timings(contract.to_v2(v3)) == without_timings(v2)
    return checks


def stats(values: list[float]) -> dict:
    return {"n": len(values), "p50": percentile(values, 0.5), "p95": percentile(values, 0.95),
            "min": round(min(values), 1) if values else None, "max": round(max(values), 1) if values else None}


def interleave(sets: list[tuple[int, bool, list[Path]]]) -> list[tuple[int, bool, list[Path]]]:
    """Mixed sizes in a fixed order: the k-th set of every size, then the (k+1)-th, ..."""
    by_size: dict[int, list] = {}
    for item in sets:
        by_size.setdefault(item[0], []).append(item)
    out, k = [], 0
    while any(k < len(v) for v in by_size.values()):
        out += [v[k] for v in by_size.values() if k < len(v)]
        k += 1
    return out


def chunks(items: list, size: int) -> list[list]:
    return [items[i:i + size] for i in range(0, len(items), size)]


class Client:
    def __init__(self, api: str, secret: bytes, session: str):
        import requests

        self.http, self.api = requests.Session(), api.rstrip("/")
        self.headers = {"Authorization": f"Bearer {token(secret, session)}"}

    def post(self, capture, frames, auth=True):
        r = self.http.post(f"{self.api}/api/v2/scans", files=multipart(capture, frames),
                           headers=self.headers if auth else {}, timeout=120)
        return r.status_code, (r.json() if r.headers.get("content-type", "").startswith("application/json") else None)

    def get(self, scan_id: str, version: int | None = None):
        query = f"?proposal_version={version}" if version else ""
        r = self.http.get(f"{self.api}/api/v2/scans/{scan_id}{query}", headers=self.headers, timeout=30)
        return r.status_code, r.json()

    def cancel(self, scan_id: str):
        r = self.http.post(f"{self.api}/api/v2/scans/{scan_id}/cancel", headers=self.headers, timeout=30)
        return r.status_code, r.json()

    def wait(self, scan_id: str, until=TERMINAL, deadline_s: float = 900):
        end, seen = time.monotonic() + deadline_s, []
        while True:
            _, status = self.get(scan_id)
            if status["state"] != "queued" and (not seen or seen[-1] != (status["state"], status["stage"])):
                seen.append((status["state"], status["stage"]))
            if status["state"] in until or time.monotonic() > end:
                return status, seen
            time.sleep(POLL_S)


def load_images(coco: Path) -> list[Path]:
    rows = [json.loads(line) for line in (HERE / "manifests" / "coco-indoor4-v1.jsonl").read_text().splitlines() if line]
    return [coco / "val2017" / r["file_name"] for r in sorted(rows, key=lambda r: r["image_id"]) if r["split"] == "val"]


def frames_of(paths: list[Path]) -> list[tuple[str, bytes]]:
    return [(f"f{i}", p.read_bytes()) for i, p in enumerate(paths)]


def run_series(client: Client, sets, v2_schema, v3_schema, ask_v3: bool) -> list[dict]:
    rows = []
    for index, (size, duplicate, paths) in enumerate(sets):
        frames = frames_of(paths)
        started = time.perf_counter()
        code, created = client.post(capture_for(frames), frames)
        upload_ms = (time.perf_counter() - started) * 1000
        row = {"index": index, "size": size, "duplicate_photo": duplicate, "upload_status": code,
               "upload_ms": round(upload_ms, 1), "photos": [p.name for p in paths]}
        if code != 202:
            row.update(state="refused", error=(created or {}).get("error"))
            rows.append(row)
            continue
        status, seen = client.wait(created["scan_id"])
        row.update(state=status["state"], error=status["error"], e2e_ms=round((time.perf_counter() - started) * 1000, 1),
                   stages_seen=[s for _, s in seen if s], scan_id=created["scan_id"])
        if status["state"] == "ready":
            v2 = status["result"]
            v3 = client.get(created["scan_id"], 3)[1]["result"] if ask_v3 else None
            # The fingerprint compares the legacy answer across runs on the same photos (apart from timings).
            row.update(worker_ms=v2["pipeline"]["timings_ms"]["total"], v2=summarize_proposal(v2),
                       checks=check_views(v2, v3, v2_schema, v3_schema),
                       v2_fingerprint=hashlib.sha256(without_timings(v2).encode()).hexdigest()[:16])
            if v3 is not None:
                row.update(latest_version=v3["schema_version"], latest=summarize_proposal(v3))
        rows.append(row)
        print(json.dumps({k: row.get(k) for k in ("index", "size", "state", "e2e_ms", "worker_ms")}), flush=True)
    return rows


def series_summary(rows: list[dict]) -> dict:
    out = {"scans": len(rows), "states": dict(Counter(r["state"] for r in rows)),
           "all_checks_pass": all(all(r.get("checks", {}).values()) for r in rows if r["state"] == "ready")}
    for size in sorted({r["size"] for r in rows}):
        ready = [r for r in rows if r["size"] == size and r["state"] == "ready"]
        out[f"{size}_photos"] = {"e2e_ms": stats([r["e2e_ms"] for r in ready]),
                                 "worker_ms": stats([r["worker_ms"] for r in ready]),
                                 "upload_ms": stats([r["upload_ms"] for r in ready])}
    return out


def mib(text: str) -> float:
    """docker stats sizes such as 857.4MiB, 1.922GiB or 512KiB, in MiB."""
    number, unit = re.fullmatch(r"([0-9.]+)\s*([KMG]i?B|B)", text.strip()).groups()
    return float(number) * {"B": 1 / 2**20, "KiB": 1 / 1024, "kB": 1 / 1024, "MiB": 1, "MB": 1, "GiB": 1024, "GB": 1024}[unit]


def parse_samples(text: str) -> list[dict]:
    """Lines of deploy/staging/sample-resources.sh: time, total GPU memory, per-process GPU memory, container memory."""
    out = []
    for line in text.splitlines():
        fields = dict(part.split("=", 1) for part in line.split()[1:] if "=" in part)
        apps = [a.split(",") for a in fields.get("apps", "").split(";") if "," in a]
        mem = dict(m.split("=", 1) for m in fields.get("mem", "").split(";") if "=" in m)
        out.append({"t": int(line.split()[0]), "gpu_used_mib": int(fields["gpu_used_mib"]),
                    "gpu_process_mib": {pid: int(used) for pid, used in apps},
                    "container_mib": {name: round(mib(usage.split("/")[0]), 1) for name, usage in mem.items()}})
    return out


def resource_peaks(samples: list[dict]) -> dict:
    containers = sorted({name for s in samples for name in s["container_mib"]})
    return {"samples": len(samples),
            "gpu_used_mib_max": max((s["gpu_used_mib"] for s in samples), default=None),
            "gpu_process_mib_max": max((v for s in samples for v in s["gpu_process_mib"].values()), default=None),
            "container_mib_max": {c: max(s["container_mib"].get(c, 0) for s in samples) for c in containers}}


def content_totals(rows: list[dict], view: str = "v2") -> dict:
    """Objects found over a series: categories, geometry statuses and support, summed over the ready scans."""
    totals = {"objects": 0, "categories": Counter(), "geometry_status": Counter(), "support": Counter(),
              "quality": Counter()}
    for row in rows:
        if view not in row:
            continue
        summary = row[view]
        totals["objects"] += summary["objects"]
        for key in ("categories", "geometry_status", "support"):
            totals[key].update(summary[key])
        totals["quality"][summary["quality"]] += 1
    return {k: dict(sorted(v.items())) if isinstance(v, Counter) else v for k, v in totals.items()}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["series", "malformed", "cancel", "submit", "wait"])
    parser.add_argument("--api", required=True)
    parser.add_argument("--coco", type=Path)
    parser.add_argument("--sizes", default="1,3,6,8")
    parser.add_argument("--sets", type=int, default=5)
    parser.add_argument("--size", type=int, default=8)
    parser.add_argument("--offset", type=int, default=0, help="skip this many photos of the list (submit)")
    parser.add_argument("--until", choices=["running", "terminal"], default="terminal")
    parser.add_argument("--scan")
    parser.add_argument("--ask-v3", action="store_true", help="also read the v3 view of every ready scan")
    parser.add_argument("--session", default="staging-acceptance")
    parser.add_argument("--label", default="")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    client = Client(args.api, os.environ["MOVELOGIC_API_SECRET"].encode(), args.session)
    result: dict = {"command": args.command, "label": args.label, "started_unix": int(time.time())}

    if args.command == "series":
        v2_schema, v3_schema = validators()
        sets = interleave(frame_sets(load_images(args.coco), [int(s) for s in args.sizes.split(",")], args.sets))
        rows = []
        # One guest session per SCANS_PER_SESSION scans: the API allows 30 scans per owner in 24 hours.
        for k, chunk in enumerate(chunks(sets, SCANS_PER_SESSION)):
            session = Client(args.api, os.environ["MOVELOGIC_API_SECRET"].encode(), f"{args.session}-{k}")
            for row in run_series(session, chunk, v2_schema, v3_schema, args.ask_v3):
                rows.append({**row, "index": len(rows)})
        result.update(summary=series_summary(rows), rows=rows)
    elif args.command == "malformed":
        jpeg = load_images(args.coco)[0].read_bytes()
        outcomes = []
        for case in malformed_cases(jpeg):
            code, body = client.post(case.get("capture") or capture_for(case["frames"]), case["frames"])
            outcome = judge(case, code, body)
            if code == 202:  # accepted after all: follow the job, it must end cleanly
                status, _ = client.wait(body["scan_id"])
                judge_job(outcome, case, status)["scan_id"] = body["scan_id"]
            outcomes.append(outcome)
        frames = frames_of(load_images(args.coco)[:1])
        no_token = client.post(capture_for(frames), frames, auth=False)[0]
        expired = Client.__new__(Client)
        expired.http, expired.api = client.http, client.api
        expired.headers = {"Authorization": f"Bearer {token(os.environ['MOVELOGIC_API_SECRET'].encode(), args.session, ttl=60, now=int(time.time()) - 3600)}"}
        outcomes.append({"name": "no_token", "status": no_token, "exact": no_token == 401})
        expired_status = expired.post(capture_for(frames), frames)[0]
        outcomes.append({"name": "expired_token", "status": expired_status, "exact": expired_status == 401})
        bad_version = client.http.get(f"{client.api}/api/v2/scans/{uuid.uuid4()}?proposal_version=x",
                                      headers=client.headers, timeout=10).status_code
        outcomes.append({"name": "proposal_version_x", "status": bad_version, "exact": bad_version == 400})
        result.update(outcomes=outcomes)
    elif args.command == "cancel":
        images = load_images(args.coco)
        running_frames, queued_frames = frames_of(images[:8]), frames_of(images[8:16])
        code_a, a = client.post(capture_for(running_frames), running_frames)
        code_b, b = client.post(capture_for(queued_frames), queued_frames)
        assert code_a == 202 and code_b == 202, (code_a, code_b)
        state_b_before = client.get(b["scan_id"])[1]["state"]
        cancel_b = client.cancel(b["scan_id"])[1]
        status_a, _ = client.wait(a["scan_id"], until=("running",) + TERMINAL)
        state_a_before = status_a["state"]
        cancel_a = client.cancel(a["scan_id"])[1]
        final_a, _ = client.wait(a["scan_id"])
        final_b, _ = client.wait(b["scan_id"])
        again = client.cancel(a["scan_id"])[1]
        result.update(queued={"scan_id": b["scan_id"], "state_before_cancel": state_b_before,
                              "state_after_cancel": cancel_b["state"], "final": final_b["state"],
                              "error": final_b["error"]},
                      running={"scan_id": a["scan_id"], "state_before_cancel": state_a_before,
                               "state_after_cancel": cancel_a["state"], "final": final_a["state"],
                               "error": final_a["error"], "result_served": final_a["result"] is not None,
                               "state_after_second_cancel": again["state"]})
    elif args.command == "submit":
        images = load_images(args.coco)
        frames = frames_of(images[args.offset: args.offset + args.size])
        code, created = client.post(capture_for(frames), frames)
        assert code == 202, code
        if args.until == "running":
            client.wait(created["scan_id"], until=("running",) + TERMINAL)
        print(created["scan_id"], flush=True)
        return
    elif args.command == "wait":
        started = time.perf_counter()
        status, seen = client.wait(args.scan)
        result.update(scan_id=args.scan, state=status["state"], error=status["error"],
                      waited_ms=round((time.perf_counter() - started) * 1000, 1), seen=seen,
                      result=summarize_proposal(status["result"]) if status["result"] else None)
    text = json.dumps(result, ensure_ascii=False, indent=1)
    if args.out:
        args.out.write_text(text + "\n")
    print(text[-1500:] if args.command != "series" else json.dumps(result["summary"], indent=1))


if __name__ == "__main__":
    main()
