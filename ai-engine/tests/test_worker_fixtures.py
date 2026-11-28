"""contracts/fixtures/worker: real worker answers (GPU profile, extended categories on) that the Rust and TypeScript
suites also check. Here: both schemas, contract.check, the v3 -> v2 down-conversion against the worker's own v2 answer
for the same photos, and the byte-identical copies the TypeScript unit entry reads."""

import json
from pathlib import Path

import jsonschema
import pytest

from movelogic_cv import contract

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "contracts" / "fixtures" / "worker"
NAMES = sorted(p.name[: -len(".v3.json")] for p in FIXTURES.glob("*.v3.json"))
V2 = jsonschema.Draft202012Validator(json.loads((ROOT / "contracts" / "scene-proposal.schema.json").read_text()))
V3 = jsonschema.Draft202012Validator(json.loads((ROOT / "contracts" / "scene-proposal-v3.schema.json").read_text()))


def _without_timings(p):
    p = json.loads(json.dumps(p))
    p["pipeline"]["timings_ms"] = {}
    return json.dumps(p)


def test_there_are_fixtures_for_1_3_6_and_8_photos():
    assert NAMES == ["gpu-1f", "gpu-3f", "gpu-6f", "gpu-8f"]
    for name in NAMES:
        assert len(json.loads((FIXTURES / f"{name}.v3.json").read_text())["frames"]) == int(name[4:-1])


@pytest.mark.parametrize("name", NAMES)
def test_worker_answers_are_valid_and_down_convert_to_the_v2_answer(name):
    v3 = json.loads((FIXTURES / f"{name}.v3.json").read_text())
    v2 = json.loads((FIXTURES / f"{name}.v2.json").read_text())
    V3.validate(v3)
    V2.validate(v2)
    contract.check(v3)
    contract.check(v2)
    assert _without_timings(contract.to_v2(v3)) == _without_timings(v2)
    assert any(o["v2_category"] is None for o in v3["objects"]) or any(
        o["v2_category"] != o["category"] for o in v3["objects"])  # each fixture exercises the extension


@pytest.mark.parametrize("name", [f"{n}.{v}.json" for n in NAMES for v in ("v2", "v3")])
def test_typescript_copy_is_byte_identical(name):
    assert (ROOT / "tests-unit" / "fixtures" / "worker" / name).read_bytes() == (FIXTURES / name).read_bytes()
