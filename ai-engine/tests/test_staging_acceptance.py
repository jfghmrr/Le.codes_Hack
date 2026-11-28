import base64
import copy
import hashlib
import hmac
import importlib.util
import io
import json
import warnings
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("staging_acceptance", ROOT / "ai-engine" / "bench" / "staging_acceptance.py")
acc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(acc)

FIXTURES = ROOT / "contracts" / "fixtures" / "worker"


def fixture(name):
    return json.loads((FIXTURES / name).read_text())


def jpeg_bytes():
    buf = io.BytesIO()
    Image.new("RGB", (64, 48), (120, 90, 60)).save(buf, "JPEG")
    return buf.getvalue()


def test_token_is_a_signed_contract_token():
    secret = b"s" * 48
    tok = acc.token(secret, "sid-1", ttl=60, now=1000)
    prefix, payload, sig = tok.split(".")
    assert prefix == "mlt1"
    claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    assert claims == {"v": 1, "aud": "movelogic-api", "sid": "sid-1", "uid": None, "iat": 1000, "exp": 1060}
    expected = hmac.new(secret, f"mlt1.{payload}".encode(), hashlib.sha256).digest()
    assert base64.urlsafe_b64decode(sig + "=" * (-len(sig) % 4)) == expected


def test_png_header_claims_the_size_and_is_well_formed(monkeypatch):
    data = acc.png_header_only(13000, 12001)
    # This fixture checks header parsing, not the worker's lower production pixel limit.
    monkeypatch.setattr(Image, "MAX_IMAGE_PIXELS", 100_000_000)
    with warnings.catch_warnings():  # Pillow warns about the claimed size, which is the point of the case
        warnings.simplefilter("ignore", Image.DecompressionBombWarning)
        image = Image.open(io.BytesIO(data))  # header parse only: the size check must not need the pixels
    assert image.size == (13000, 12001)


def test_malformed_cases_break_exactly_one_rule_each():
    jpeg = jpeg_bytes()
    cases = {c["name"]: c for c in acc.malformed_cases(jpeg)}
    assert len(cases["nine_frames"]["frames"]) == 9
    assert len(cases["frame_over_12_mib"]["frames"][0][1]) == 12 * 1024 * 1024 + 1
    assert cases["wrong_magic_bytes"]["frames"][0][1][:6] == b"GIF89a"
    assert len(cases["truncated_jpeg"]["frames"][0][1]) == len(jpeg) // 2
    assert cases["byte_size_mismatch"]["capture"]["frames"][0]["byte_size"] == len(jpeg) + 1
    assert cases["no_frames"]["frames"] == [] and len(cases["no_frames"]["capture"]["frames"]) == 1
    for case in cases.values():
        capture = case.get("capture") or acc.capture_for(case["frames"])
        parts = acc.multipart(capture, case["frames"])
        assert parts[0][0] == "capture" and len(parts) == 1 + len(case["frames"])


def test_judge_separates_exact_and_clean_refusals():
    case = {"name": "x", "expect": (415, "UNSUPPORTED_MEDIA")}
    assert acc.judge(case, 415, {"error": {"code": "UNSUPPORTED_MEDIA"}})["exact"]
    other = acc.judge(case, 422, {"error": {"code": "INVALID_INPUT"}})
    assert not other["exact"] and other["clean_refusal"]
    crash = acc.judge(case, 500, {"error": {"code": "INTERNAL"}})
    assert not crash["exact"] and not crash["clean_refusal"]


def test_an_accepted_bad_upload_must_end_as_a_clean_failed_job():
    case = {"name": "truncated_jpeg", "expect": (422, "INVALID_INPUT")}
    failed = {"state": "failed", "error": {"code": "INVALID_INPUT", "retryable": False}}
    assert acc.judge_job(acc.judge(case, 202, {"scan_id": "s"}), case, failed)["exact"]
    retryable = {"state": "failed", "error": {"code": "INVALID_INPUT", "retryable": True}}
    assert not acc.judge_job({}, case, retryable)["exact"]
    assert not acc.judge_job({}, case, {"state": "ready", "error": None})["exact"]


def test_check_views_accepts_real_worker_pairs_and_catches_changes():
    v2_schema, v3_schema = acc.validators()
    v2, v3 = fixture("gpu-3f.v2.json"), fixture("gpu-3f.v3.json")
    checks = acc.check_views(v2, v3, v2_schema, v3_schema)
    assert checks and all(checks.values()), checks
    assert acc.check_views(v2, None, v2_schema, v3_schema).keys() == {"v2_schema", "v2_four_classes", "v2_contract"}
    moved = copy.deepcopy(v2)
    moved["objects"][0]["position"]["x"] += 0.5
    assert not acc.check_views(moved, v3, v2_schema, v3_schema)["v3_to_v2_equals_v2_view"]
    foreign = copy.deepcopy(v2)
    foreign["objects"][0]["category"] = "armchair"
    bad = acc.check_views(foreign, None, v2_schema, v3_schema)
    assert not bad["v2_four_classes"] and not bad["v2_schema"] and not bad["v2_contract"]


def test_interleave_mixes_sizes_in_a_fixed_order():
    sets = [(1, False, ["a"]), (1, False, ["b"]), (3, False, ["c"]), (3, True, ["d"]), (8, False, ["e"])]
    assert [s[2][0] for s in acc.interleave(sets)] == ["a", "c", "e", "b", "d"]


def test_series_sessions_stay_under_the_daily_quota():
    parts = acc.chunks(list(range(60)), acc.SCANS_PER_SESSION)
    assert [len(p) for p in parts] == [25, 25, 10] and sum(parts, []) == list(range(60))
    assert acc.SCANS_PER_SESSION < 30  # the API's scans per owner in 24 hours


def test_summarize_counts_categories_and_statuses():
    proposal = fixture("gpu-8f.v2.json")
    summary = acc.summarize_proposal(proposal)
    assert summary["objects"] == len(proposal["objects"]) == sum(summary["categories"].values())
    assert sum(summary["geometry_status"].values()) == summary["objects"]
    assert summary["timings_ms"]["total"] == proposal["pipeline"]["timings_ms"]["total"]


class FakeClient:
    """Answers like the API: 202 on upload, then a ready status with a stored worker answer."""

    def __init__(self, v2, v3, refuse_size=None):
        self.v2, self.v3, self.refuse_size, self.posted = v2, v3, refuse_size, []

    def post(self, capture, frames, auth=True):
        self.posted.append(len(frames))
        if len(frames) == self.refuse_size:
            return 422, {"error": {"code": "PHOTO_LIMIT", "retryable": False}}
        return 202, {"scan_id": f"s{len(self.posted)}"}

    def wait(self, scan_id, until=acc.TERMINAL, deadline_s=900):
        return {"state": "ready", "stage": None, "error": None, "result": self.v2}, [("running", "segmentation")]

    def get(self, scan_id, version=None):
        return 200, {"result": self.v3 if version == 3 else self.v2}


def test_run_series_records_checks_timings_and_refusals(tmp_path):
    v2_schema, v3_schema = acc.validators()
    paths = []
    for i in range(4):
        p = tmp_path / f"{i}.jpg"
        p.write_bytes(jpeg_bytes())
        paths.append(p)
    sets = [(1, False, paths[:1]), (3, False, paths[1:4]), (3, True, [paths[1], paths[2], paths[1]])]
    client = FakeClient(fixture("gpu-3f.v2.json"), fixture("gpu-3f.v3.json"))
    rows = acc.run_series(client, sets, v2_schema, v3_schema, ask_v3=True)
    assert client.posted == [1, 3, 3]
    assert [r["state"] for r in rows] == ["ready"] * 3
    assert all(all(r["checks"].values()) for r in rows) and rows[0]["latest_version"] == 3
    assert rows[0]["v2_fingerprint"] == rows[1]["v2_fingerprint"]
    summary = acc.series_summary(rows)
    assert summary["all_checks_pass"] and summary["states"] == {"ready": 3}
    assert summary["3_photos"]["worker_ms"]["n"] == 2
    refused = acc.run_series(FakeClient(fixture("gpu-3f.v2.json"), None, refuse_size=1), sets[:1], v2_schema, v3_schema,
                             ask_v3=False)
    assert refused[0]["state"] == "refused" and refused[0]["error"]["code"] == "PHOTO_LIMIT"


def test_parse_samples_and_peaks():
    text = ("100 gpu_used_mib=988 apps=391045,970; mem=w=1.488GiB/8GiB;api=9.152MiB/62.78GiB;\n"
            "103 gpu_used_mib=1386 apps=391045,1368; mem=w=1.862GiB/8GiB;api=512KiB/62.78GiB;\n"
            "106 gpu_used_mib=9 apps= mem=api=19.25MiB/62.78GiB;\n")
    samples = acc.parse_samples(text)
    assert [s["t"] for s in samples] == [100, 103, 106]
    assert samples[0]["gpu_process_mib"] == {"391045": 970} and samples[2]["gpu_process_mib"] == {}
    assert samples[1]["container_mib"] == {"w": round(1.862 * 1024, 1), "api": 0.5}
    peaks = acc.resource_peaks(samples)
    assert peaks["gpu_used_mib_max"] == 1386 and peaks["gpu_process_mib_max"] == 1368
    assert peaks["container_mib_max"] == {"api": round(19.25, 1), "w": round(1.862 * 1024, 1)}


def test_content_totals_sum_ready_scans_only():
    v2 = acc.summarize_proposal(fixture("gpu-3f.v2.json"))
    rows = [{"state": "ready", "v2": v2}, {"state": "ready", "v2": v2}, {"state": "refused"}]
    totals = acc.content_totals(rows)
    assert totals["objects"] == 2 * v2["objects"]
    assert sum(totals["categories"].values()) == totals["objects"] == sum(totals["geometry_status"].values())
    assert totals["quality"] == {v2["quality"]: 2}
