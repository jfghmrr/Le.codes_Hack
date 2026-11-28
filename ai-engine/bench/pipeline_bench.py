"""Whole-worker benchmark: the production factory (api.default_factory, profile from MOVELOGIC_* variables) on sets
of 1, 3, 6 and 8 open photos, every proposal checked against the contracts.

    python -I bench/pipeline_bench.py --coco DIR --manifest bench/manifests/coco-indoor4-v1.jsonl \
        --sizes 1,3,6,8 --sets 5 --out RESULT.json [--save-proposals DIR] [--git-sha SHA]

Photos are COCO val2017 images of the frozen manifest's val split, in image-id order; a set is consecutive images, and
the last set of each size repeats its first photo (an identical upload, which the worker must flag as a duplicate).
Unrelated photos do not register with each other, so this measures latency, memory, stability and contract validity
of the worker, not reconstruction accuracy. Nothing here is a room-level or geometric accuracy number.

For every set the worker answers a v3 request (the superset, when MOVELOGIC_EXTENDED_CATEGORIES=1) and a v2 request.
Checks per set: both contracts, exact comparison apart from timings, and compatibility when the v3 projection
warns about obstacles the direct v2 run could not observe. Saved proposals (numbers only, no pixels) feed the Rust and TypeScript validators.
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import resource
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from movelogic_cv import contract  # noqa: E402

ROOT = HERE.parents[1]


def percentile(values: list[float], q: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    k = (len(ordered) - 1) * q
    lo, hi = int(k), min(int(k) + 1, len(ordered) - 1)
    return round(ordered[lo] + (ordered[hi] - ordered[lo]) * (k - lo), 1)


def capture_for(frames: list[tuple[str, bytes]]) -> dict:
    return {"schema_version": 2, "request_id": "00000000-0000-4000-8000-0000000000b1",
            "frames": [{"frame_id": fid, "order": i, "source": "gallery", "byte_size": len(data)}
                       for i, (fid, data) in enumerate(frames)]}


def frame_sets(images: list[Path], sizes: list[int], sets: int) -> list[tuple[int, bool, list[Path]]]:
    """(size, has_duplicate, paths) in a fixed order; consecutive images, wrapping around the list."""
    out, cursor = [], 0
    for size in sizes:
        for k in range(sets):
            duplicate = k == sets - 1 and size > 1
            unique = size - 1 if duplicate else size
            chosen = [images[(cursor + j) % len(images)] for j in range(unique)]
            cursor += unique
            out.append((size, duplicate, chosen + ([chosen[0]] if duplicate else [])))
    return out


def without_timings(proposal: dict) -> str:
    copy = json.loads(json.dumps(proposal))
    copy["pipeline"]["timings_ms"] = {}
    return json.dumps(copy)


def expected_legacy_projection(latest: dict, direct_v2: dict) -> dict:
    """The direct v2 answer plus the expected loss warning for an older client."""
    if latest["schema_version"] != 3:
        return direct_v2
    retained_ids = {obj["object_id"] for obj in direct_v2["objects"]}
    hidden_objects = any(obj["object_id"] not in retained_ids for obj in latest["objects"])
    hidden_detections = any(
        ob["object_id"] is None and ob["v2_category"] is None for ob in latest["observations"]
    )
    if not (hidden_objects or hidden_detections):
        return direct_v2
    expected = copy.deepcopy(direct_v2)
    expected["quality"] = "partial"
    warnings = expected["warnings"]
    warning = {"code": "room_partial"}
    if len(warnings) < contract.MAX_WARNINGS and warning not in warnings:
        warnings.append(warning)
    return expected


def validators():
    import jsonschema

    def load(name):
        return jsonschema.Draft202012Validator(json.loads((ROOT / "contracts" / name).read_text()))

    return load("scene-proposal.schema.json"), load("scene-proposal-v3.schema.json")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--coco", type=Path, required=True)
    parser.add_argument("--manifest", type=Path, default=HERE / "manifests" / "coco-indoor4-v1.jsonl")
    parser.add_argument("--sizes", default="1,3,6,8")
    parser.add_argument("--sets", type=int, default=5)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--save-proposals", type=Path)
    parser.add_argument("--git-sha", default="unknown")
    args = parser.parse_args()

    started = time.perf_counter()
    import torch

    from movelogic_cv import api

    rows = [json.loads(line) for line in args.manifest.read_text().splitlines() if line.strip()]
    images = [args.coco / "val2017" / r["file_name"] for r in sorted(rows, key=lambda r: r["image_id"]) if r["split"] == "val"]
    sizes = [int(s) for s in args.sizes.split(",")]
    v2_schema, v3_schema = validators()

    import_s = time.perf_counter() - started
    factory_started = time.perf_counter()
    reconstructor = api.default_factory()  # models load + one warm-up scan, exactly what the worker does
    factory_s = time.perf_counter() - factory_started
    profile = getattr(reconstructor, "profile", {})
    versions = profile.get("proposal_versions", [2])
    cuda = torch.cuda.is_available() and str(profile.get("device", "cpu")).startswith("cuda")
    if args.save_proposals:
        args.save_proposals.mkdir(parents=True, exist_ok=True)

    def timed(frames, version):
        if cuda:
            torch.cuda.synchronize()
        t = time.perf_counter()
        with api.inference_context():
            proposal = reconstructor.run(capture_for(frames), frames, lambda s: None, version=version)
        if cuda:
            torch.cuda.synchronize()
        return proposal, (time.perf_counter() - t) * 1000

    results, errors = [], []
    if cuda:
        torch.cuda.reset_peak_memory_stats()
    for n, (size, duplicate, paths) in enumerate(frame_sets(images, sizes, args.sets)):
        frames = [(f"f{i}", p.read_bytes()) for i, p in enumerate(paths)]
        row = {"set": n, "frames": size, "duplicate_upload": duplicate}
        try:
            v3, v3_ms = timed(frames, versions[-1])
            v2, v2_ms = timed(frames, 2)
            row.update(ms_latest=round(v3_ms, 1), ms_v2=round(v2_ms, 1), timings_latest=v3["pipeline"]["timings_ms"],
                       schema_version_latest=v3["schema_version"])
            checks = {}
            for name, proposal, validator in (("latest", v3, v3_schema if v3["schema_version"] == 3 else v2_schema),
                                              ("v2", v2, v2_schema)):
                bad = [e.message for e in validator.iter_errors(proposal)][:3]
                try:
                    contract.check(proposal)
                except contract.ContractError as exc:
                    bad.append(str(exc))
                checks[name] = bad
            projected = without_timings(contract.to_v2(v3))
            checks["to_v2_equals_v2"] = projected == without_timings(v2)
            checks["to_v2_compatible_with_v2"] = projected == without_timings(expected_legacy_projection(v3, v2))
            row["checks"] = checks
            row["valid"] = not checks["latest"] and not checks["v2"] and checks["to_v2_compatible_with_v2"]
            row["counts"] = {
                "objects": len(v3["objects"]), "objects_v2": len(v2["objects"]),
                "extended_objects": sum(1 for o in v3["objects"] if o.get("v2_category", o["category"]) is None),
                "refined_objects": sum(1 for o in v3["objects"] if o.get("v2_category") not in (None, o["category"])),
                "observations": len(v3["observations"]), "level": v3["level"],
                "registered": sum(1 for f in v3["frames"] if f["pose"]["status"] != "unregistered"),
                "duplicate_flagged": sum(1 for f in v3["frames"] if "duplicate" in f["quality"]["flags"]),
            }
            if args.save_proposals:
                for name, proposal in (("latest", v3), ("v2", v2)):
                    (args.save_proposals / f"set{n:02d}-{size}f-{name}.json").write_text(json.dumps(proposal))
        except Exception as exc:  # recorded, never hidden: the error count is a reported metric
            row["error"] = f"{type(exc).__name__}: {exc}"[:300]
            errors.append(row["error"])
        results.append(row)
        print(json.dumps({k: row.get(k) for k in ("set", "frames", "ms_latest", "ms_v2", "valid", "error")}), flush=True)

    summary = {}
    for size in sizes:
        ok = [r for r in results if r["frames"] == size and "error" not in r]
        summary[str(size)] = {
            "sets": len([r for r in results if r["frames"] == size]), "errors": len([r for r in results if r["frames"] == size]) - len(ok),
            "latest_ms_p50": percentile([r["ms_latest"] for r in ok], 0.5), "latest_ms_p95": percentile([r["ms_latest"] for r in ok], 0.95),
            "v2_ms_p50": percentile([r["ms_v2"] for r in ok], 0.5), "v2_ms_p95": percentile([r["ms_v2"] for r in ok], 0.95),
            "valid": sum(1 for r in ok if r["valid"]),
        }
    memory = {"peak_rss_mib": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024)}  # Linux: KiB
    if cuda:
        memory.update(cuda_max_allocated_mib=round(torch.cuda.max_memory_allocated() / 2**20),
                      cuda_max_reserved_mib=round(torch.cuda.max_memory_reserved() / 2**20))
    report = {
        "benchmark": "pipeline_bench v1: whole worker on unrelated COCO val2017 photos (latency, memory, validity; "
                     "not accuracy)",
        "git_sha": args.git_sha, "profile": profile,
        "env": {k: v for k, v in os.environ.items() if k.startswith("MOVELOGIC_") and "KEY" not in k and "SECRET" not in k},
        "torch": torch.__version__, "cuda": torch.version.cuda, "threads": torch.get_num_threads(),
        "cold": {"imports_s": round(import_s, 2), "factory_s": round(factory_s, 2),
                 "warmup_ms": profile.get("warmup_ms")},
        "summary": summary, "errors": errors, "memory": memory, "sets": results,
        "all_valid": all(r.get("valid") for r in results),
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=1))
    print(json.dumps({"summary": summary, "memory": memory, "cold": report["cold"], "all_valid": report["all_valid"]}))


if __name__ == "__main__":
    main()
