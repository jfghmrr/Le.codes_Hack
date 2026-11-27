"""Проверяет neutral benchmark-контракты без сторонних зависимостей."""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
from pathlib import Path
from typing import Any


SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
SPLITS = {"train", "val", "test"}
FORBIDDEN_OBSERVATION_FIELDS = {
    "position",
    "position_xyz",
    "dimensions",
    "dimensions_whd",
    "rotation",
    "yaw_deg",
    "object_id",
}


class ValidationError(ValueError):
    """Означает нарушение воспроизводимости или контракта данных."""


def load_json(path: Path) -> Any:
    """Загружает JSON и возвращает его корневое значение."""
    with path.open("r", encoding="utf-8") as stream:
        return json.load(stream)


def validate_config(config: dict[str, Any]) -> None:
    """Проверяет минимальный locked benchmark config."""
    if config.get("schema_version") != 1:
        raise ValidationError("config.schema_version должен быть равен 1")
    classes = config.get("classes")
    if not isinstance(classes, list) or not classes or len(classes) != len(set(classes)):
        raise ValidationError("config.classes должен быть непустым списком без дублей")
    runtime = config.get("runtime", {})
    if runtime.get("warmup_iterations", 0) < 1:
        raise ValidationError("нужна минимум одна warmup iteration")
    if runtime.get("measured_iterations", 0) < 1:
        raise ValidationError("нужна минимум одна measured iteration")
    if config.get("split_policy") != "group_by_room_id":
        raise ValidationError("split_policy должен предотвращать утечку кадров комнаты")
    if config.get("raw_retention") != "none_after_inference":
        raise ValidationError("raw_retention должен запрещать хранение исходных кадров")


def read_manifest(path: Path) -> list[dict[str, str]]:
    """Читает manifest CSV и проверяет обязательные поля и provenance."""
    required = {
        "sample_id",
        "room_id",
        "split",
        "shard",
        "source",
        "source_id",
        "local_path",
        "sha256",
        "image_license",
        "annotation_license",
        "attribution_status",
        "consent_status",
        "annotation_kind",
    }
    with path.open("r", encoding="utf-8", newline="") as stream:
        reader = csv.DictReader(stream)
        if not reader.fieldnames or not required.issubset(reader.fieldnames):
            missing = sorted(required - set(reader.fieldnames or []))
            raise ValidationError(f"manifest не содержит поля: {missing}")
        rows = list(reader)
    if not rows:
        raise ValidationError("manifest пуст")

    sample_ids: set[str] = set()
    room_splits: dict[str, str] = {}
    for row in rows:
        sample_id = row["sample_id"]
        if not sample_id or sample_id in sample_ids:
            raise ValidationError(f"пустой или дублированный sample_id: {sample_id!r}")
        sample_ids.add(sample_id)
        if row["split"] not in SPLITS:
            raise ValidationError(f"неизвестный split у {sample_id}: {row['split']}")
        previous = room_splits.setdefault(row["room_id"], row["split"])
        if previous != row["split"]:
            raise ValidationError(f"room_id {row['room_id']} попал в разные split")
        if not SHA256_RE.fullmatch(row["sha256"]):
            raise ValidationError(f"невалидный SHA-256 у {sample_id}")
        if row["attribution_status"] != "verified":
            raise ValidationError(f"атрибуция не проверена у {sample_id}")
        if row["consent_status"] not in {"verified", "not_applicable"}:
            raise ValidationError(f"согласие не подтверждено у {sample_id}")
        if not row["image_license"] or not row["annotation_license"]:
            raise ValidationError(f"не указана лицензия у {sample_id}")
    return rows


def validate_shards(
    shards: dict[str, Any], rows: list[dict[str, str]], manifest_sha256: str
) -> None:
    """Проверяет однозначное покрытие manifest shards и lock теста."""
    if shards.get("schema_version") != 1:
        raise ValidationError("shards.schema_version должен быть равен 1")
    if shards.get("manifest_sha256") != manifest_sha256:
        raise ValidationError("manifest_sha256 не совпадает с фактическим manifest")
    known = {row["sample_id"]: row for row in rows}
    assigned: set[str] = set()
    saw_locked_test = False
    for shard in shards.get("shards", []):
        split = shard.get("split")
        if split not in SPLITS:
            raise ValidationError(f"неизвестный shard split: {split}")
        if split == "test" and shard.get("locked") is True:
            saw_locked_test = True
        for sample_id in shard.get("sample_ids", []):
            if sample_id not in known:
                raise ValidationError(f"shard ссылается на отсутствующий sample_id: {sample_id}")
            if sample_id in assigned:
                raise ValidationError(f"sample_id назначен в несколько shards: {sample_id}")
            if known[sample_id]["split"] != split:
                raise ValidationError(f"split shard/manifest не совпадает у {sample_id}")
            if known[sample_id]["shard"] != shard.get("name"):
                raise ValidationError(f"имя shard/manifest не совпадает у {sample_id}")
            assigned.add(sample_id)
    if assigned != set(known):
        raise ValidationError("shards не покрывают manifest полностью")
    if any(row["split"] == "test" for row in rows) and not saw_locked_test:
        raise ValidationError("test shard обязан быть locked")


def validate_model_registry(registry: dict[str, Any]) -> None:
    """Проверяет явный лицензионный gate каждой модели."""
    if registry.get("schema_version") != 1:
        raise ValidationError("model registry schema_version должен быть равен 1")
    models = registry.get("models")
    if not isinstance(models, list) or not models:
        raise ValidationError("model registry пуст")
    names: set[str] = set()
    for model in models:
        name = model.get("name")
        if not name or name in names:
            raise ValidationError("имя модели пусто или дублируется")
        names.add(name)
        for field in ("code_license", "weights_license", "production_gate"):
            if not model.get(field):
                raise ValidationError(f"у {name} отсутствует {field}")
        gate = str(model["production_gate"])
        if model["weights_license"] in {"unknown", "not-clearly-granted-by-code-license"}:
            if not gate.startswith("blocked"):
                raise ValidationError(f"модель {name} без ясной лицензии весов должна быть blocked")


def validate_observations(payload: dict[str, Any], allowed_classes: set[str]) -> None:
    """Гарантирует, что vision не возвращает физическую геометрию."""
    if payload.get("schema_version") != 1:
        raise ValidationError("observations.schema_version должен быть равен 1")
    size = payload.get("image_size", {})
    if size.get("width", 0) <= 0 or size.get("height", 0) <= 0:
        raise ValidationError("image_size должен быть положительным")
    observations = payload.get("observations")
    if not isinstance(observations, list):
        raise ValidationError("observations должен быть списком")
    ids: set[str] = set()
    for observation in observations:
        forbidden = FORBIDDEN_OBSERVATION_FIELDS.intersection(observation)
        if forbidden:
            raise ValidationError(f"vision вернул физическую геометрию: {sorted(forbidden)}")
        observation_id = observation.get("observation_id")
        if not observation_id or observation_id in ids:
            raise ValidationError("observation_id пуст или дублируется")
        ids.add(observation_id)
        if observation.get("category") not in allowed_classes:
            raise ValidationError(f"категория вне class map: {observation.get('category')}")
        bbox = observation.get("bbox_xyxy_normalized")
        if not isinstance(bbox, list) or len(bbox) != 4:
            raise ValidationError(f"bbox должен иметь четыре координаты: {observation_id}")
        x_min, y_min, x_max, y_max = bbox
        if not all(isinstance(value, (int, float)) and 0 <= value <= 1 for value in bbox):
            raise ValidationError(f"bbox вне [0, 1]: {observation_id}")
        if x_min >= x_max or y_min >= y_max:
            raise ValidationError(f"bbox имеет неверный порядок: {observation_id}")
        confidence = observation.get("confidence")
        if not isinstance(confidence, (int, float)) or not 0 <= confidence <= 1:
            raise ValidationError(f"confidence вне [0, 1]: {observation_id}")


def validate_all(
    config_path: Path,
    manifest_path: Path,
    shards_path: Path,
    models_path: Path,
    observations_path: Path,
) -> None:
    """Выполняет полный набор нейтральных контрактных проверок."""
    config = load_json(config_path)
    validate_config(config)
    rows = read_manifest(manifest_path)
    manifest_sha256 = hashlib.sha256(manifest_path.read_bytes()).hexdigest()
    validate_shards(load_json(shards_path), rows, manifest_sha256)
    validate_model_registry(load_json(models_path))
    validate_observations(load_json(observations_path), set(config["classes"]))


def main() -> int:
    """CLI entry point."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--shards", type=Path, required=True)
    parser.add_argument("--models", type=Path, required=True)
    parser.add_argument("--observations", type=Path, required=True)
    args = parser.parse_args()
    try:
        validate_all(args.config, args.manifest, args.shards, args.models, args.observations)
    except (OSError, json.JSONDecodeError, ValidationError) as error:
        print(f"INVALID: {error}")
        return 1
    print("VALID: config, manifest, shards и observations согласованы")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
