"""Private manifest and val/test split for measured rooms (format: bench/real-room.schema.json).

    .venv/bin/python -I bench/real_manifest.py DATA_ROOT --out PRIVATE.jsonl [--write-split]   (run from ai-engine/)

DATA_ROOT/<room directory>/truth.json plus the photos it lists. The tool validates every truth.json, checks each
photo's sha256, refuses a photo that appears in two rooms (that would leak between splits), and assigns the split
from a salted hash of building_id: every room of one flat lands in the same split, and adding rooms never moves
an existing one. With --write-split it writes the assigned split into truth.json files that disagree. The
manifest holds hashes and metadata only and must stay outside Git (the tool refuses a path inside the repository).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

SALT = "movelogic-real-room-v1"
TEST_SHARE = 0.4  # of buildings; at least 5 held-out rooms are wanted, the tool warns below that
SCHEMA = Path(__file__).resolve().with_name("real-room.schema.json")
REPO = Path(__file__).resolve().parents[2]


class DatasetError(ValueError):
    """A room directory that cannot be used as ground truth."""


def assign_split(building_id: str, salt: str = SALT, test_share: float = TEST_SHARE) -> str:
    bucket = int(hashlib.sha256(f"{salt}:{building_id}".encode()).hexdigest()[:8], 16) / 0xFFFFFFFF
    return "test" if bucket < test_share else "val"


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def validate_truth(truth: dict) -> None:
    import jsonschema

    schema = json.loads(SCHEMA.read_text())
    errors = sorted(jsonschema.Draft202012Validator(schema).iter_errors(truth), key=lambda e: list(e.path))
    if errors:
        e = errors[0]
        raise DatasetError(f"{'/'.join(map(str, e.path)) or '<root>'}: {e.message}")
    ids = [o["object_id"] for o in truth["objects"]]
    if len(ids) != len(set(ids)):
        raise DatasetError("object_id values repeat")
    orders = [p["order"] for p in truth["photos"]]
    if len(orders) != len(set(orders)):
        raise DatasetError("photo order values repeat")
    poly = truth["room"]["polygon_xz"]
    area = 0.5 * sum(poly[i]["x"] * poly[(i + 1) % len(poly)]["z"] - poly[(i + 1) % len(poly)]["x"] * poly[i]["z"] for i in range(len(poly)))
    if area <= 0:
        raise DatasetError("room polygon must have positive shoelace area on (x, z)")
    for opening in truth["openings"]:
        if opening["wall"] >= len(poly):
            raise DatasetError(f"opening {opening['opening_id']} refers to wall {opening['wall']} of {len(poly)}")
    for obj in truth["objects"]:
        bad = [v for v in obj.get("visible_in", []) if v not in orders]
        if bad:
            raise DatasetError(f"object {obj['object_id']} is visible_in photos {bad} that are not listed")


def load_room(room_dir: Path, check_photos: bool = True) -> tuple[dict, list[Path]]:
    truth_path = room_dir / "truth.json"
    truth = json.loads(truth_path.read_text())
    validate_truth(truth)
    photos = []
    for photo in sorted(truth["photos"], key=lambda p: p["order"]):
        path = (room_dir / photo["file"]).resolve()
        if room_dir.resolve() not in path.parents:
            raise DatasetError(f"{photo['file']} leaves the room directory")
        if check_photos:
            if not path.is_file():
                raise DatasetError(f"missing photo {photo['file']}")
            if sha256_file(path) != photo["sha256"]:
                raise DatasetError(f"sha256 mismatch for {photo['file']}")
        photos.append(path)
    return truth, photos


def build_manifest(root: Path, write_split: bool = False) -> tuple[list[dict], list[str]]:
    rows, notes, seen = [], [], {}
    for room_dir in sorted(p for p in root.iterdir() if (p / "truth.json").is_file()):
        try:
            truth, photos = load_room(room_dir)
        except (DatasetError, json.JSONDecodeError) as error:
            raise DatasetError(f"{room_dir.name}: {error}") from error
        split = assign_split(truth["building_id"])
        if truth["split"] != split:
            if not write_split:
                raise DatasetError(f"{room_dir.name}: truth.json says split {truth['split']!r}, the hash assigns {split!r}"
                                   " (run with --write-split)")
            truth["split"] = split
            (room_dir / "truth.json").write_text(json.dumps(truth, indent=1, ensure_ascii=False) + "\n")
            notes.append(f"{room_dir.name}: split set to {split}")
        for photo in truth["photos"]:
            other = seen.setdefault(photo["sha256"], room_dir.name)
            if other != room_dir.name:
                raise DatasetError(f"photo {photo['sha256'][:12]} is in both {other} and {room_dir.name}")
        rows.append({"room_dir": room_dir.name, "room_id": truth["room_id"], "building_id": truth["building_id"],
                     "session_id": truth["session_id"], "split": split, "synthetic": truth["synthetic"],
                     "truth_sha256": sha256_file(room_dir / "truth.json"),
                     "photos": [{"order": p["order"], "sha256": p["sha256"]} for p in sorted(truth["photos"], key=lambda p: p["order"])],
                     "objects": len(truth["objects"]), "consent_scope": truth["consent"]["scope"],
                     "training_allowed": truth["consent"]["training_allowed"], "lighting": truth["capture"]["lighting"],
                     "device": truth["capture"]["device"]})
    room_ids = [r["room_id"] for r in rows]
    if len(room_ids) != len(set(room_ids)):
        raise DatasetError("room_id values repeat")
    tests = sum(r["split"] == "test" for r in rows)
    if tests < 5:
        notes.append(f"only {tests} held-out test rooms (at least 5 are wanted): report low-N")
    return rows, notes


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("root", type=Path)
    parser.add_argument("--out", type=Path, required=True, help="private manifest (JSONL), outside the repository")
    parser.add_argument("--write-split", action="store_true", help="write the assigned split into truth.json files")
    args = parser.parse_args(argv)
    out = args.out.resolve()
    if REPO in out.parents:
        print(f"refusing to write the private manifest inside the repository ({REPO})", file=sys.stderr)
        return 2
    try:
        rows, notes = build_manifest(args.root, args.write_split)
    except DatasetError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    out.write_text("".join(json.dumps(r, ensure_ascii=False, sort_keys=True) + "\n" for r in rows))
    for note in notes:
        print(note, file=sys.stderr)
    print(json.dumps({"rooms": len(rows), "val": sum(r["split"] == "val" for r in rows), "test": sum(r["split"] == "test" for r in rows),
                      "manifest_sha256": hashlib.sha256(out.read_bytes()).hexdigest()}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
