"""Real-room tooling end to end on a SYNTHETIC room: schema, manifest and split, pipeline run, room-level report.

No real data exists yet; this only proves the code path. Nothing here is a real-room accuracy result.
"""

import copy
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import pytest

BENCH = Path(__file__).resolve().parents[1] / "bench"
sys.path.insert(0, str(BENCH))

import real_bench  # noqa: E402
import real_manifest  # noqa: E402
import synthetic_bench as sb  # noqa: E402
from movelogic_cv.models import Instance  # noqa: E402
from movelogic_cv.pipeline import Reconstructor  # noqa: E402
from tests.synthetic import render, room_truth  # noqa: E402


def make_room(root: Path, seed: int, building: str | None = None):
    """Writes DATA_ROOT/<room>/{f*.png, truth.json} for a synthetic room; returns the fake models for its photos."""
    rng = np.random.default_rng(seed)
    room = sb.random_room(rng)
    scenes = sb.Scenes(room, sb.cameras(room, rng), rng)
    room_dir = root / f"room-{seed}"
    room_dir.mkdir(parents=True)
    truth = room_truth(room, f"synthetic-{seed}")
    if building:
        truth["building_id"] = building
    for i, data in enumerate(scenes.frames):
        (room_dir / f"f{i}.png").write_bytes(data)
        truth["photos"].append({"order": i, "file": f"f{i}.png", "sha256": hashlib.sha256(data).hexdigest()})
    for obj in truth["objects"]:
        obj["visible_in"] = [0, 1, 2]
    (room_dir / "truth.json").write_text(json.dumps(truth))

    class Seg:
        name, version = "ground-truth-masks", "synthetic"

        def __call__(self, image):
            _, masks, _, _ = scenes.lookup(image)
            out = []
            for box, mask in zip(room.boxes, masks):
                if mask.sum() >= 64:
                    ys, xs = np.nonzero(mask)
                    out.append(Instance(box.category, 0.9, (float(xs.min()), float(ys.min()), float(xs.max()) + 1, float(ys.max()) + 1), mask))
            return out

    class Depth:
        name, revision, max_depth = "exact-depth", "synthetic", 20.0

        def __call__(self, image, size):
            camera, _, _, _ = scenes.lookup(image)
            return render(room, camera, sb.K.resized(sb.SIZE, size), size)[0]

    return room_dir, truth, Reconstructor(Seg(), Depth())


def test_synthetic_truth_follows_the_schema_and_bad_truth_is_rejected():
    rng = np.random.default_rng(5)
    truth = room_truth(sb.random_room(rng), "synthetic-5")
    real_manifest.validate_truth(truth)
    broken = []
    t = copy.deepcopy(truth)
    t["consent"]["scope"] = ["training"]  # evaluation consent is required
    broken.append(t)
    t = copy.deepcopy(truth)
    t["synthetic"] = False  # a real room must list its photos
    broken.append(t)
    t = copy.deepcopy(truth)
    t["objects"].append(copy.deepcopy(t["objects"][0]))  # repeated object_id
    broken.append(t)
    t = copy.deepcopy(truth)
    t["room"]["polygon_xz"].reverse()  # clockwise outline
    broken.append(t)
    t = copy.deepcopy(truth)
    t["objects"][0]["category"] = "television"  # subtypes go in "subtype", the category is canonical
    broken.append(t)
    t = copy.deepcopy(truth)
    t["openings"] = [{"opening_id": "d0", "kind": "door", "wall": 7, "offset_m": 0.2, "width_m": 0.8, "height_m": 2.0, "status": "measured"}]
    broken.append(t)
    for bad in broken:
        with pytest.raises(real_manifest.DatasetError):
            real_manifest.validate_truth(bad)


def test_split_is_a_stable_hash_of_the_building():
    assert real_manifest.assign_split("flat-a") == real_manifest.assign_split("flat-a")
    splits = {real_manifest.assign_split(f"flat-{i}") for i in range(40)}
    assert splits == {"val", "test"}
    share = sum(real_manifest.assign_split(f"flat-{i}") == "test" for i in range(2000)) / 2000
    assert abs(share - real_manifest.TEST_SHARE) < 0.04
    assert real_manifest.assign_split("flat-a", salt="other") in ("val", "test")


def test_manifest_assigns_splits_checks_hashes_and_stays_out_of_git(tmp_path):
    root = tmp_path / "data"
    make_room(root, 11, building="flat-1")
    make_room(root, 12, building="flat-1")
    out = tmp_path / "private.jsonl"
    expected = real_manifest.assign_split("flat-1")
    # room_truth writes split "val": without --write-split a disagreeing hash is an error, not a silent change.
    assert real_manifest.main([str(root), "--out", str(out)]) == (0 if expected == "val" else 1)
    assert real_manifest.main([str(root), "--out", str(out), "--write-split"]) == 0
    rows = [json.loads(line) for line in out.read_text().splitlines()]
    assert len(rows) == 2 and rows[0]["split"] == rows[1]["split"] == real_manifest.assign_split("flat-1")
    assert all(json.loads((root / r["room_dir"] / "truth.json").read_text())["split"] == r["split"] for r in rows)
    first = out.read_bytes()
    assert real_manifest.main([str(root), "--out", str(out)]) == 0 and out.read_bytes() == first  # deterministic
    assert real_manifest.main([str(root), "--out", str(real_manifest.REPO / "ai-engine" / "private.jsonl")]) == 2
    (root / "room-12" / "f1.png").write_bytes(b"changed")
    with pytest.raises(real_manifest.DatasetError, match="sha256"):
        real_manifest.build_manifest(root)
    (root / "room-12" / "f1.png").write_bytes((root / "room-11" / "f1.png").read_bytes())
    truth = json.loads((root / "room-12" / "truth.json").read_text())
    truth["photos"][1]["sha256"] = hashlib.sha256((root / "room-11" / "f1.png").read_bytes()).hexdigest()
    (root / "room-12" / "truth.json").write_text(json.dumps(truth))
    with pytest.raises(real_manifest.DatasetError, match="both"):
        real_manifest.build_manifest(root)


def test_run_and_eval_report_one_synthetic_room(tmp_path, monkeypatch):
    root = tmp_path / "data"
    _, truth, reconstructor = make_room(root, 1003)
    manifest = tmp_path / "private.jsonl"
    assert real_manifest.main([str(root), "--out", str(manifest), "--write-split"]) == 0
    split = json.loads(manifest.read_text())["split"]
    import movelogic_cv.api

    monkeypatch.setattr(movelogic_cv.api, "default_factory", lambda: reconstructor)
    report_path, proposals = tmp_path / "run.json", tmp_path / "proposals"
    assert real_bench.main(["run", str(root), "--manifest", str(manifest), "--split", split,
                            "--save-proposals", str(proposals), "--out", str(report_path)]) == 0
    run = json.loads(report_path.read_text())
    assert run["synthetic"] is True and run["note"].startswith("SYNTHETIC") and run["rooms"] == 1
    room = run["per_room"][0]
    assert room["room_id"] == truth["room_id"] and room["level"] == "L2"
    raw = room["raw"]
    assert raw["truth_objects"] == len(truth["objects"]) and raw["recall"] >= 0.75 and raw["false_positives"] == []
    assert raw["registered_fraction"] == 1.0 and raw["room"]["x"]["observed"] in (True, False)
    assert all(o["centre_error_m"] < 0.6 for o in raw["objects"])
    assert room["reference_factor"] is not None and room["after_one_reference_length"]["matched"] == raw["matched"]
    summary = run["summary_raw"]
    assert summary["rooms"] == 1 and summary["bootstrap_ci95_over_rooms"] is None and "fewer than 5" in summary["note"]
    # Scoring the saved proposal without models gives the same numbers.
    eval_path = tmp_path / "eval.json"
    assert real_bench.main(["eval", str(root), "--manifest", str(manifest), "--split", split,
                            "--proposals", str(proposals), "--out", str(eval_path)]) == 0
    assert json.loads(eval_path.read_text())["per_room"] == run["per_room"]
    other = "test" if split == "val" else "val"
    assert real_bench.main(["eval", str(root), "--manifest", str(manifest), "--split", other,
                            "--proposals", str(proposals), "--out", str(eval_path)]) == 0
    assert json.loads(eval_path.read_text())["rooms"] == 0  # the other split is never touched


def test_paired_photo_counts_keep_fixed_inputs_and_separate_summaries(tmp_path, monkeypatch):
    assert [real_bench.select_photo_indices(8, n) for n in (1, 3, 6, 8)] == [
        [0], [0, 3, 7], [0, 1, 2, 4, 5, 7], list(range(8)),
    ]
    root = tmp_path / "data"
    _, _, reconstructor = make_room(root, 1103)
    manifest = tmp_path / "private.jsonl"
    assert real_manifest.main([str(root), "--out", str(manifest), "--write-split"]) == 0
    split = json.loads(manifest.read_text())["split"]
    import movelogic_cv.api

    monkeypatch.setattr(movelogic_cv.api, "default_factory", lambda: reconstructor)
    common = [str(root), "--manifest", str(manifest), "--split", split]
    proposals = tmp_path / "proposals"
    run_path, eval_path = tmp_path / "run.json", tmp_path / "eval.json"
    assert real_bench.main(["run", *common, "--frames", "1", "3", "--save-proposals", str(proposals), "--out", str(run_path)]) == 0
    assert real_bench.main(["eval", *common, "--frames", "1", "3", "--proposals", str(proposals), "--out", str(eval_path)]) == 0
    runs = json.loads(run_path.read_text())["by_frame_count"]
    replay = json.loads(eval_path.read_text())["by_frame_count"]
    for count in (1, 3):
        run = runs[str(count)]
        assert run["synthetic"] and run["rooms"] == 1
        assert run["per_room"][0]["photo_orders"] == list(range(count))
        assert run["per_room"] == replay[str(count)]["per_room"]
    assert real_bench.main(["run", *common, "--frames", "1", "8"]) == 1


def test_synthetic_and_real_rooms_are_never_pooled():
    with pytest.raises(real_manifest.DatasetError):
        real_bench.report([{"synthetic": True, "raw": {}, "after_one_reference_length": None},
                           {"synthetic": False, "raw": {}, "after_one_reference_length": None}], "val", "eval")
