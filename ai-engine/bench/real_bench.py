"""Room-level benchmark against measured ground truth (format: bench/real-room.schema.json).

    .venv/bin/python -I bench/real_bench.py run  DATA_ROOT --manifest PRIVATE.jsonl --split val --out REPORT.json
    .venv/bin/python -I bench/real_bench.py eval DATA_ROOT --manifest PRIVATE.jsonl --split val --proposals DIR --out REPORT.json
                                                                                     (run from ai-engine/)

`run` processes each room's photos with the worker's own models and settings (MOVELOGIC_DEVICE, MOVELOGIC_SEG_MODEL,
MOVELOGIC_SEG_THRESHOLD, as in the API) and can keep the proposals with --save-proposals; `eval` scores saved
proposals (<room_id>.proposal.json) without loading any model. Only rooms of the requested split are touched; the
manifest from bench/real_manifest.py is the authority for the split and the photo hashes.

Every room is scored twice: raw (monocular metric scale) and after one reference length (the room's longer side,
which is what the app asks the person for). Metrics are per room and pooled per split; confidence intervals
resample whole rooms and are given only for at least 5 rooms. Synthetic rooms are reported as synthetic and never
mixed with real ones. Photos never leave the machine; the report holds numbers and ids only.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from real_manifest import DatasetError, load_room  # noqa: E402
from room_eval import evaluate_room, reference_factor, summarize  # noqa: E402


def capture_for(frames: list[tuple[str, bytes]], source: str = "gallery") -> dict:
    return {"schema_version": 2, "request_id": "00000000-0000-4000-8000-000000000000",
            "frames": [{"frame_id": fid, "order": i, "source": source, "byte_size": len(d)} for i, (fid, d) in enumerate(frames)]}


def score_room(proposal: dict, truth: dict) -> dict:
    raw = evaluate_room(proposal, truth)
    factor = reference_factor(proposal, truth)
    return {"room_id": truth["room_id"], "split": truth["split"], "synthetic": truth["synthetic"],
            "photos": len(proposal["frames"]), "level": proposal["level"], "quality": proposal["quality"],
            "warnings": sorted({w["code"] for w in proposal["warnings"]}),
            "timings_ms": proposal["pipeline"].get("timings_ms", {}),
            "raw": raw, "reference_factor": round(factor, 4) if factor else None,
            "after_one_reference_length": evaluate_room(proposal, truth, factor=factor) if factor else None}


def report(rooms: list[dict], split: str, mode: str) -> dict:
    kinds = {r["synthetic"] for r in rooms}
    if len(kinds) > 1:
        raise DatasetError("synthetic and real rooms must be evaluated separately")
    corrected = [r["after_one_reference_length"] for r in rooms if r["after_one_reference_length"]]
    try:
        commit = subprocess.run(["git", "rev-parse", "--short", "HEAD"], capture_output=True, text=True, check=True,
                                cwd=Path(__file__).parent).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        commit = "unknown"
    return {"benchmark": "real-rooms-v2", "synthetic": kinds == {True}, "split": split, "mode": mode, "commit": commit,
            "rooms": len(rooms),
            "note": ("SYNTHETIC rooms rendered by tests/synthetic.py: checks the tooling, says nothing about real photos"
                     if kinds == {True} else "real measured rooms; geometry is estimated by the pipeline, never measured"),
            "summary_raw": summarize([r["raw"] for r in rooms]) if rooms else None,
            "summary_after_one_reference_length": summarize(corrected) if corrected else None,
            "per_room": rooms}


def read_manifest(path: Path, split: str) -> list[dict]:
    rows = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
    return [r for r in rows if r["split"] == split]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("mode", choices=["run", "eval"])
    parser.add_argument("root", type=Path)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--split", choices=["val", "test"], required=True)
    parser.add_argument("--proposals", type=Path, help="eval: directory with <room_id>.proposal.json")
    parser.add_argument("--save-proposals", type=Path, help="run: keep the proposals here (private data)")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args(argv)
    if args.mode == "eval" and not args.proposals:
        parser.error("eval needs --proposals")
    reconstructor = None
    rooms = []
    try:
        for row in read_manifest(args.manifest, args.split):
            room_dir = args.root / row["room_dir"]
            truth, photos = load_room(room_dir, check_photos=args.mode == "run")
            if truth["split"] != row["split"] or truth["room_id"] != row["room_id"]:
                raise DatasetError(f"{row['room_dir']}: truth.json does not match the manifest")
            if args.mode == "run":
                if [p["sha256"] for p in sorted(truth["photos"], key=lambda p: p["order"])] != [p["sha256"] for p in row["photos"]]:
                    raise DatasetError(f"{row['room_dir']}: photos changed since the manifest was built")
                if reconstructor is None:
                    from movelogic_cv.api import default_factory

                    reconstructor = default_factory()
                frames = [(f"f{i}", p.read_bytes()) for i, p in enumerate(photos)]
                proposal = reconstructor.run(capture_for(frames), frames)
                if args.save_proposals:
                    args.save_proposals.mkdir(parents=True, exist_ok=True)
                    (args.save_proposals / f"{truth['room_id']}.proposal.json").write_text(json.dumps(proposal))
            else:
                proposal = json.loads((args.proposals / f"{truth['room_id']}.proposal.json").read_text())
            rooms.append(score_room(proposal, truth))
    except (DatasetError, FileNotFoundError, json.JSONDecodeError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    text = json.dumps(report(rooms, args.split, args.mode), indent=1, ensure_ascii=False)
    if args.out:
        args.out.write_text(text + "\n")
    else:
        print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
