"""Unit-тесты нейтрального benchmark-валидатора."""

from __future__ import annotations

import copy
import importlib.util
import tempfile
import unittest
from pathlib import Path


MODULE_PATH = Path(__file__).with_name("validate_benchmark.py")
SPEC = importlib.util.spec_from_file_location("validate_benchmark", MODULE_PATH)
assert SPEC and SPEC.loader
VALIDATOR = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(VALIDATOR)


class ValidatorTests(unittest.TestCase):
    """Проверяет happy path и критические запреты контракта."""

    def test_repository_examples_are_valid(self) -> None:
        base = Path(__file__).parent
        VALIDATOR.validate_all(
            base / "benchmark.config.json",
            base / "manifest.example.csv",
            base / "shards.example.json",
            base / "model-registry.json",
            base / "observations.example.json",
        )

    def test_vision_cannot_return_physical_coordinates(self) -> None:
        base = Path(__file__).parent
        payload = copy.deepcopy(VALIDATOR.load_json(base / "observations.example.json"))
        payload["observations"][0]["position_xyz"] = [1.0, 0.0, 2.0]
        with self.assertRaisesRegex(VALIDATOR.ValidationError, "физическую геометрию"):
            VALIDATOR.validate_observations(payload, {"chair", "sofa", "bed", "table"})

    def test_bbox_must_be_normalized(self) -> None:
        base = Path(__file__).parent
        payload = copy.deepcopy(VALIDATOR.load_json(base / "observations.example.json"))
        payload["observations"][0]["bbox_xyxy_normalized"] = [10, 20, 200, 300]
        with self.assertRaisesRegex(VALIDATOR.ValidationError, "bbox вне"):
            VALIDATOR.validate_observations(payload, {"sofa"})

    def test_room_cannot_leak_between_splits(self) -> None:
        manifest = """sample_id,room_id,split,shard,source,source_id,local_path,sha256,image_license,annotation_license,attribution_status,consent_status,annotation_kind
a,room-1,train,train-0,synthetic,a,a.jpg,aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,fixture,fixture,verified,not_applicable,instance_mask
b,room-1,test,test-0,synthetic,b,b.jpg,bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb,fixture,fixture,verified,not_applicable,instance_mask
"""
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", newline="", delete=False) as stream:
            stream.write(manifest)
            path = Path(stream.name)
        try:
            with self.assertRaisesRegex(VALIDATOR.ValidationError, "разные split"):
                VALIDATOR.read_manifest(path)
        finally:
            path.unlink(missing_ok=True)

    def test_unclear_weights_license_requires_block(self) -> None:
        registry = {
            "schema_version": 1,
            "models": [
                {
                    "name": "unsafe",
                    "code_license": "BSD-2-Clause",
                    "weights_license": "unknown",
                    "production_gate": "allowed",
                }
            ],
        }
        with self.assertRaisesRegex(VALIDATOR.ValidationError, "должна быть blocked"):
            VALIDATOR.validate_model_registry(registry)


if __name__ == "__main__":
    unittest.main()
