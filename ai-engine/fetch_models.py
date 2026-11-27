"""Download the pinned model files from models.json into MOVELOGIC_MODEL_DIR, resumably, and verify them.

    python -I fetch_models.py [--check] [--experimental] [--only NAME]

Interrupted downloads continue from the partial file (HTTP Range). A file whose size or checksum
differs from the manifest is never moved into place. `--check` only verifies what is there.
Models marked "experimental" are skipped unless `--experimental` is given (the production image never has them).
"""

import hashlib
import json
import os
import sys
import time
from pathlib import Path

import requests

MANIFEST = Path(__file__).with_name("models.json")


def model_dir() -> Path:
    return Path(os.environ.get("MOVELOGIC_MODEL_DIR", Path.home() / ".cache" / "movelogic-models")).expanduser()


def digest(path: Path, algorithm: str) -> str:
    h = hashlib.new(algorithm)
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def verified(path: Path, entry: dict) -> bool:
    if not path.is_file() or path.stat().st_size != entry["bytes"]:
        return False
    for algorithm in ("sha256", "md5"):
        if algorithm in entry and digest(path, algorithm) != entry[algorithm]:
            return False
    return True


def fetch(entry: dict, target: Path, attempts: int = 40) -> None:
    partial = target.with_name(target.name + ".part")
    target.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(1, attempts + 1):
        have = partial.stat().st_size if partial.exists() else 0
        if have > entry["bytes"]:
            partial.unlink()
            have = 0
        if have < entry["bytes"]:
            headers = {"Range": f"bytes={have}-"} if have else {}
            try:
                with requests.get(entry["url"], headers=headers, stream=True, timeout=(15, 60)) as response:
                    if have and response.status_code != 206:  # server ignored the range: start over
                        have = 0
                        partial.unlink(missing_ok=True)
                    response.raise_for_status()
                    with partial.open("ab") as out:
                        for chunk in response.iter_content(1 << 16):
                            out.write(chunk)
            except (requests.RequestException, OSError) as error:
                print(f"  {target.name}: attempt {attempt} interrupted at {partial.stat().st_size if partial.exists() else 0} bytes ({type(error).__name__})", flush=True)
                time.sleep(min(30, 2 * attempt))
                continue
        if verified(partial, entry):
            partial.replace(target)
            return
        print(f"  {target.name}: checksum mismatch, restarting", flush=True)
        partial.unlink(missing_ok=True)
    raise SystemExit(f"could not download {entry['url']}")


def main(check_only: bool, experimental: bool, only: str | None = None) -> int:
    root = model_dir()
    ok = True
    for model in json.loads(MANIFEST.read_text())["models"]:
        if only is not None and model["name"] != only:
            continue
        if model.get("experimental") and not experimental and only is None:
            continue
        for entry in model["files"]:
            target = root / entry["path"]
            if verified(target, entry):
                print(f"ok      {entry['path']}")
                continue
            if check_only:
                print(f"missing {entry['path']}")
                ok = False
                continue
            print(f"fetch   {entry['path']} ({entry['bytes']} bytes)", flush=True)
            fetch(entry, target)
            print(f"ok      {entry['path']}", flush=True)
    return 0 if ok else 1


if __name__ == "__main__":
    argv = sys.argv[1:]
    only = argv[argv.index("--only") + 1] if "--only" in argv and argv.index("--only") + 1 < len(argv) else None
    sys.exit(main("--check" in argv, "--experimental" in argv, only))
