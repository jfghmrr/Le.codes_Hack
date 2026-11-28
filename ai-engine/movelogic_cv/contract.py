"""SceneProposal v3 next to v2: version negotiation, the v3 rules and the v3 -> v2 down-conversion.

v3 (contracts/scene-proposal-v3.schema.json) is v2 plus, on every observation and object, a SceneDocument canonical
`category`, the v2 label `v2_category` (null when v2 has no class for the item) and an optional `subtype`; objects may
also carry a `visual_model`. A client gets v3 only when it asks for it. The Rust API is the gateway and owns the
down-conversion in production (backend/src/schema/proposal.rs `downgrade`); this module mirrors it byte for byte so
the worker can answer a caller that did not ask for v3 with a valid v2 document, and so tests can compare the two.

The worker may answer v3 only when the request carries `X-MoveLogic-Proposal-Version: 3`. Without the header it
answers v2: build the superset, then `for_version(proposal, requested_version(header))`.

`check` covers the rules that differ between the versions and the cross references that the down-conversion must
keep. Shapes and ranges (JSON Schema) and the v2 geometry rules (polygons, rigid poses) stay with the schema files
and the Rust validator, which checks every response before it is stored.
"""

from __future__ import annotations

import copy
import re
from typing import Any

PROPOSAL_VERSION_HEADER = "x-movelogic-proposal-version"
SUPPORTED_VERSIONS = (2, 3)
# SceneDocument category enum (contracts/scene-document.schema.json, src/scene/types.ts Category).
CANONICAL_CATEGORIES = ("sofa", "armchair", "chair", "table", "desk", "bed", "wardrobe", "dresser", "nightstand",
                        "shelf", "unknown")
# SceneProposal v2 DetectedCategory.
V2_CATEGORIES = ("chair", "sofa", "bed", "table")
V3_ONLY_KEYS = ("v2_category", "subtype", "visual_model")
SUBTYPE = re.compile(r"^[a-z][a-z0-9_]{0,31}$")
ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
MAX_WARNINGS = 64

Proposal = dict[str, Any]


class ContractError(ValueError):
    pass


def requested_version(raw: str | None) -> int:
    """Version to answer for a `X-MoveLogic-Proposal-Version` value: absent -> 2, otherwise the highest supported
    version not above the request (a later client asking for 4 gets 3). Anything but an integer >= 2 is an error."""
    if raw is None:
        return 2
    text = raw.strip()
    if not text.isascii() or not text.isdigit() or len(text) > 4 or int(text) < 2:
        raise ContractError(f"proposal version must be an integer >= 2, got {raw!r}")
    return min(int(text), SUPPORTED_VERSIONS[-1])


def v2_label_allowed(category: str, v2_category: str | None) -> bool:
    """A canonical v2 category keeps its own v2 label or none; any other canonical category may carry the v2 label the
    v2 detector gave the same instance (an armchair seen as a v2 chair or sofa, a desk as a table) or none."""
    if v2_category is None:
        return True
    if v2_category not in V2_CATEGORIES:
        return False
    return category not in V2_CATEGORIES or category == v2_category


def _fail(path: str, message: str):
    raise ContractError(f"{path}: {message}")


def _check_item(item: dict, path: str, version: int, *, is_object: bool) -> None:
    category = item.get("category")
    if version == 2:
        if category not in V2_CATEGORIES:
            _fail(f"{path}.category", f"{category!r} is not a v2 category")
        extra = [key for key in V3_ONLY_KEYS if key in item]
        if extra:
            _fail(path, f"{', '.join(extra)} exist only in schema_version 3")
        return
    if category not in CANONICAL_CATEGORIES:
        _fail(f"{path}.category", f"{category!r} is not a SceneDocument category")
    if "v2_category" not in item:
        _fail(f"{path}.v2_category", "missing (null when v2 has no class for the item)")
    if not v2_label_allowed(category, item["v2_category"]):
        _fail(f"{path}.v2_category", f"{item['v2_category']!r} is not allowed for category {category!r}")
    if "subtype" in item and not (isinstance(item["subtype"], str) and SUBTYPE.match(item["subtype"])):
        _fail(f"{path}.subtype", "must match ^[a-z][a-z0-9_]{0,31}$")
    if "visual_model" in item:
        if not is_object:
            _fail(f"{path}.visual_model", "only objects carry a visual model")
        if not (isinstance(item["visual_model"], str) and ID.match(item["visual_model"])):
            _fail(f"{path}.visual_model", "must be an id")


def check(proposal: Proposal) -> None:
    """Raises ContractError unless the version-specific rules and the id references hold."""
    version = proposal.get("schema_version")
    if version not in SUPPORTED_VERSIONS or isinstance(version, bool):
        _fail("schema_version", f"must be one of {SUPPORTED_VERSIONS}")
    frames = [f["frame_id"] for f in proposal["frames"]]
    if len(set(frames)) != len(frames):
        _fail("frames.frame_id", "has duplicates")
    observations: dict[str, dict] = {}
    for i, ob in enumerate(proposal["observations"]):
        path = f"observations[{i}]"
        _check_item(ob, path, version, is_object=False)
        if ob["observation_id"] in observations:
            _fail(f"{path}.observation_id", "is a duplicate")
        observations[ob["observation_id"]] = ob
        if ob["frame_id"] not in frames:
            _fail(f"{path}.frame_id", "is not a frame")
    objects: dict[str, dict] = {}
    for i, obj in enumerate(proposal["objects"]):
        path = f"objects[{i}]"
        _check_item(obj, path, version, is_object=True)
        if obj["object_id"] in objects:
            _fail(f"{path}.object_id", "is a duplicate")
        objects[obj["object_id"]] = obj
        if not obj["observation_ids"]:
            _fail(f"{path}.observation_ids", "is empty")
        if len(set(obj["observation_ids"])) != len(obj["observation_ids"]):
            _fail(f"{path}.observation_ids", "has duplicates")
        for oid in obj["observation_ids"]:
            if oid not in observations or observations[oid]["object_id"] != obj["object_id"]:
                _fail(f"{path}.observation_ids", f"{oid!r} is not an observation of this object")
    for i, ob in enumerate(proposal["observations"]):
        owner = ob["object_id"]
        if owner is not None and (owner not in objects or ob["observation_id"] not in objects[owner]["observation_ids"]):
            _fail(f"observations[{i}].object_id", "does not list this observation")
    for i, warning in enumerate(proposal["warnings"]):
        if "frame_id" in warning and warning["frame_id"] not in frames:
            _fail(f"warnings[{i}].frame_id", "is not a frame")
        if "object_id" in warning and warning["object_id"] not in objects:
            _fail(f"warnings[{i}].object_id", "is not an object")
    reference = proposal["calibration"]["reference_frame_id"]
    if reference is not None and reference not in frames:
        _fail("calibration.reference_frame_id", "is not a frame")


def _as_v2(item: dict) -> dict:
    out = {key: value for key, value in item.items() if key not in V3_ONLY_KEYS}
    out["category"] = item["v2_category"]
    return out


def to_v2(proposal: Proposal) -> Proposal:
    """The v2 document of a checked v3 proposal; the input is not modified. Items without a v2 label are dropped with
    everything that points at them:

    1. objects with v2_category null are dropped;
    2. observations are kept when they have a v2 label and do not belong to a dropped object;
    3. a kept object lists only its kept observations; one left with none is dropped; frames_seen is recounted as
       the distinct frames of the kept observations when its list changed;
    4. warnings about a dropped object are dropped. If a placed object or unassigned extended detection is lost,
       mark the result partial and add `room_partial` if there is room for another warning. Add `no_objects` when
       no object remains and the warning fits;
    5. each kept item takes its v2 label as `category` and loses v2_category, subtype and visual_model.

    Frames, room, calibration, pipeline and level are unchanged. A v2 proposal comes back as a copy."""
    if proposal.get("schema_version") == 2:
        return copy.deepcopy(proposal)
    if proposal.get("schema_version") != 3:
        raise ContractError("schema_version must be 2 or 3")
    dropped = {o["object_id"] for o in proposal["objects"] if o["v2_category"] is None}
    observations = [ob for ob in proposal["observations"]
                    if ob["v2_category"] is not None and (ob["object_id"] is None or ob["object_id"] not in dropped)]
    kept_frames = {ob["observation_id"]: ob["frame_id"] for ob in observations}
    objects = []
    for obj in proposal["objects"]:
        if obj["object_id"] in dropped:
            continue
        ids = [oid for oid in obj["observation_ids"] if oid in kept_frames]
        if not ids:
            dropped.add(obj["object_id"])
            continue
        out = _as_v2(obj)
        if ids != obj["observation_ids"]:
            out["observation_ids"] = ids
            out["frames_seen"] = len({kept_frames[oid] for oid in ids})
        objects.append(out)
    incomplete_coverage = bool(dropped) or any(
        ob["object_id"] is None and ob["v2_category"] is None for ob in proposal["observations"]
    )
    warnings = [dict(w) for w in proposal["warnings"] if w.get("object_id") not in dropped]
    if not objects and not any(w["code"] == "no_objects" for w in warnings) and len(warnings) < MAX_WARNINGS:
        warnings.append({"code": "no_objects"})
    if incomplete_coverage and {"code": "room_partial"} not in warnings and len(warnings) < MAX_WARNINGS:
        warnings.append({"code": "room_partial"})
    result = {key: copy.deepcopy(value) for key, value in proposal.items()
              if key not in ("observations", "objects", "warnings")}
    result["schema_version"] = 2
    if incomplete_coverage:
        result["quality"] = "partial"
    result["observations"] = [copy.deepcopy(_as_v2(ob)) for ob in observations]
    result["objects"] = [copy.deepcopy(o) for o in objects]
    result["warnings"] = warnings
    # Keep the v2 key order: observations, room, objects, calibration, warnings follow frames.
    return {key: result[key] for key in proposal}


def for_version(proposal: Proposal, version: int) -> Proposal:
    """What to answer a caller that accepts `version` (from requested_version): v3 as it is when 3 was asked for,
    otherwise v2."""
    if version not in SUPPORTED_VERSIONS:
        raise ContractError(f"unsupported proposal version {version}")
    if proposal.get("schema_version") == 3 and version >= 3:
        return proposal
    return to_v2(proposal)
