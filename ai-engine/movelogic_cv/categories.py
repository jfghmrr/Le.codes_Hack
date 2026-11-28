"""Extended furniture categories (stage E): detector label -> canonical category -> subtype -> visual model.

The v2 contract (SceneProposal v2, DetectedCategory chair|sofa|bed|table) is not touched by anything here. With
MOVELOGIC_EXTENDED_CATEGORIES=1 the worker may run an extra detection pass whose results are internal Instances
carrying a SceneDocument canonical category, a semantic subtype and the detector label; wiring them into a response
is the integration stage's job and needs an opt-in contract checked in Python, Rust and TypeScript.

Every rule below cites the measurement it rests on (bench/results/extended-categories-2026-11-28.md). These are
single-photo COCO/LVIS detection numbers, not room-level accuracy, and say nothing about sizes or positions.
"""

from __future__ import annotations

import os
from dataclasses import dataclass

# Mirror of src/scene/types.ts Category (read-only; the contract stage owns it).
CANONICAL_CATEGORIES = ("sofa", "armchair", "chair", "table", "desk", "bed", "wardrobe", "dresser", "nightstand",
                        "shelf", "unknown")
# v2 DetectedCategory: what the v2 response may carry.
LEGACY_CATEGORIES = ("chair", "sofa", "bed", "table")
# asset_id values of src/catalog.ts (read-only mirror), per canonical category.
CATALOG_ASSETS = {
    "sofa": ("sofa_3", "sofa_2"), "armchair": ("armchair",), "chair": ("chair",),
    "table": ("table_coffee", "table_dining"), "desk": ("desk",), "bed": ("bed_double", "bed_single"),
    "nightstand": ("nightstand",), "wardrobe": ("wardrobe",), "dresser": ("dresser",), "shelf": ("shelf",),
}
DECISIONS = ("category", "subtype", "obstacle", "none")


@dataclass(frozen=True)
class ClassRule:
    label: str  # stage E label (the LVIS-derived evaluation label)
    detector: str  # "rf-detr-seg" (the v2 segmenter's own extra classes) or an open-vocabulary model name
    detector_label: str  # the class name or prompt group the detector reports
    decision: str  # category | subtype | obstacle | none (bench/lvis_bench.py decide(), plus "no canonical category")
    canonical: str | None  # SceneDocument category; None when the class is not emitted
    subtype: str | None
    visual_model: str | None  # suggested src/catalog.ts asset_id; None = the editor's generic "unknown" box
    threshold: float | None  # detector score threshold, chosen on val (best F1)
    evidence: str
    refines: tuple[str, ...] = ()  # v2 categories this class may refine when it overlaps a v2 instance


OPEN_VOCAB_MODEL = "owlv2-base-patch16-ensemble"
# The exact prompt set evaluated on LVIS (lvis_bench.py PROMPTS["v1"], chosen on val over "v2"): every label
# stays in the vocabulary because labels compete for each box; only emitted labels are kept afterwards.
OPEN_VOCAB_PROMPTS = {
    "armchair": ["armchair"], "wardrobe": ["wardrobe"], "cabinet": ["cabinet"], "cupboard": ["cupboard"],
    "bookcase": ["bookcase"], "dresser": ["dresser"], "desk": ["desk"], "television": ["television"],
    "refrigerator": ["refrigerator"], "sofa": ["sofa"], "chair": ["chair"], "bed": ["bed"], "table": ["table"],
    "dining_table": ["dining table"], "coffee_table": ["coffee table"], "stool": ["stool"], "ottoman": ["ottoman"],
    "nightstand": ["nightstand"],
}
OPEN_VOCAB_NMS_IOU = 0.5

_OWL = "LVIS v1 val (federated, box IoU 0.5), OWLv2 base ensemble, prompts v1"
EXTENDED_RULES: tuple[ClassRule, ...] = (
    ClassRule("television", "rf-detr-seg", "tv", "subtype", "unknown", "television", None, 0.35,
              "COCO indoor-6 val (118 instances), Seg Medium @0.35: mask AP 0.697, P 0.839, R 0.839, no wrong-class "
              "detections (Nano @0.35: P 0.808, R 0.822); LVIS val2017 images (51): P 0.907, R 0.961 at 0.30. "
              "SceneDocument has no television category: canonical unknown (a geometric obstacle), subtype television"),
    ClassRule("refrigerator", "rf-detr-seg", "refrigerator", "subtype", "unknown", "refrigerator", None, 0.35,
              "COCO indoor-6 val (64 instances, low N), Seg Medium @0.35: mask AP 0.764, P 0.841, R 0.828 (Nano: P "
              "0.873, R 0.859); LVIS val2017 images (54): P 0.943, R 0.926 at 0.33. Canonical unknown, subtype "
              "refrigerator"),
    ClassRule("armchair", OPEN_VOCAB_MODEL, "armchair", "category", "armchair", None, "armchair", 0.19,
              f"{_OWL}: 102 instances, AP 0.555, @0.19 P 0.868, R 0.647; SAM 2.1 mask IoU median 0.929 (66 TPs)",
              ("chair", "sofa")),
    ClassRule("desk", OPEN_VOCAB_MODEL, "desk", "category", "desk", None, "desk", 0.25,
              f"{_OWL}: 204 instances, AP 0.485, @0.25 P 0.781, R 0.627; SAM mask IoU median 0.713 (128 TPs)",
              ("table",)),
    ClassRule("coffee_table", OPEN_VOCAB_MODEL, "coffee_table", "subtype", "table", "coffee_table", "table_coffee",
              0.23, f"{_OWL}: 93 instances, AP 0.670, @0.23 P 0.937, R 0.796; SAM mask IoU median 0.840", ("table",)),
    ClassRule("dining_table", OPEN_VOCAB_MODEL, "dining_table", "subtype", "table", "dining_table", "table_dining",
              0.34, f"{_OWL}: 51 instances, AP 0.257, @0.34 P 1.000, R 0.333 (recall below the category bar)",
              ("table",)),
    ClassRule("cupboard", OPEN_VOCAB_MODEL, "cupboard", "subtype", "unknown", "cupboard", None, 0.18,
              f"{_OWL}: 150 instances (LVIS synonyms cupboard, closet), AP 0.247, "
              "@0.18 P 0.579, R 0.440; 6 of its false positives are LVIS cabinets. Not a wardrobe or dresser: "
              "canonical unknown"),
    ClassRule("stool", OPEN_VOCAB_MODEL, "stool", "subtype", "unknown", "stool", None, 0.29,
              f"{_OWL}: 54 instances, AP 0.603, @0.29 P 0.816, R 0.741. No SceneDocument stool: canonical unknown",
              ("chair",)),
    ClassRule("ottoman", OPEN_VOCAB_MODEL, "ottoman", "subtype", "unknown", "ottoman", None, 0.34,
              f"{_OWL}: 30 instances (the minimum), AP 0.616, @0.34 P 1.000, R 0.667. Canonical unknown"),
    ClassRule("cabinet", OPEN_VOCAB_MODEL, "cabinet", "none", None, None, None, None,
              f"{_OWL}: 838 instances, AP 0.191, best F1 @0.11 P 0.451, R 0.422 (fails every bar). Grounding DINO tiny "
              "reached P 0.541, R 0.616 but is the slower detector and worse on the other classes"),
    ClassRule("bookcase", OPEN_VOCAB_MODEL, "bookcase", "none", None, None, None, None,
              f"{_OWL}: 8 val instances, insufficient data (P 0.727, R 1.0 on 8 is not evidence)"),
    ClassRule("dresser", OPEN_VOCAB_MODEL, "dresser", "none", None, None, None, None,
              f"{_OWL}: 22 val instances, insufficient data (P 0.895, R 0.773); LVIS dresser is WordNet dresser.n.05 "
              "'a cabinet with shelves', not necessarily a chest of drawers"),
    ClassRule("wardrobe", OPEN_VOCAB_MODEL, "wardrobe", "none", None, None, None, None,
              "LVIS v1 val has no wardrobe annotation (76 negative images only): not measurable"),
    ClassRule("nightstand", OPEN_VOCAB_MODEL, "nightstand", "none", None, None, None, None,
              "no LVIS v1 category and no COCO class: not measurable"),
)


def extended_enabled(env: dict | None = None) -> bool:
    """MOVELOGIC_EXTENDED_CATEGORIES: "1"/"true"/"yes"/"on" enables the extended pass; unset or "0" (the default)
    keeps the worker exactly as before. Anything else is an error, not a silent default."""
    env = os.environ if env is None else env
    raw = (env.get("MOVELOGIC_EXTENDED_CATEGORIES") or "0").strip().lower()
    if raw in ("1", "true", "yes", "on"):
        return True
    if raw in ("0", "false", "no", "off", ""):
        return False
    raise ValueError(f"MOVELOGIC_EXTENDED_CATEGORIES must be 0 or 1, got {raw!r}")


def emitted_rules(detector: str | None = None) -> tuple[ClassRule, ...]:
    """Rules that produce instances (decision other than none), optionally for one detector."""
    return tuple(r for r in EXTENDED_RULES if r.decision != "none" and (detector is None or r.detector == detector))


def rfdetr_extra_map() -> dict[str, str]:
    """RF-DETR class name -> stage E label for the extended classes RF-DETR itself detects."""
    return {r.detector_label: r.label for r in emitted_rules("rf-detr-seg")}


def rule_for(label: str) -> ClassRule:
    for r in EXTENDED_RULES:
        if r.label == label:
            return r
    raise KeyError(label)


def validate_rules(rules: tuple[ClassRule, ...] = EXTENDED_RULES) -> None:
    """Invariants of the class map: canonical categories exist in SceneDocument; an emitted class lands on a v2
    category only as a subtype of that same category (coffee_table -> table), never on another one; refinements
    name v2 categories; visual models exist in the catalog of their category; obstacles are canonical unknown;
    labels are unique."""
    seen = set()
    for r in rules:
        if r.label in seen:
            raise ValueError(f"duplicate label {r.label}")
        seen.add(r.label)
        if r.decision not in DECISIONS:
            raise ValueError(f"{r.label}: unknown decision {r.decision}")
        if r.decision == "none":
            if r.canonical is not None or r.threshold is not None:
                raise ValueError(f"{r.label}: a class that is not emitted has no canonical category or threshold")
            continue
        if r.canonical not in CANONICAL_CATEGORIES:
            raise ValueError(f"{r.label}: {r.canonical!r} is not a SceneDocument category")
        if r.canonical in LEGACY_CATEGORIES and (r.decision != "subtype" or r.refines != (r.canonical,)):
            raise ValueError(f"{r.label}: a v2 category ({r.canonical}) is allowed only as a subtype refining it")
        if any(c not in LEGACY_CATEGORIES for c in r.refines):
            raise ValueError(f"{r.label}: refines must name v2 categories")
        if r.decision == "obstacle" and r.canonical != "unknown":
            raise ValueError(f"{r.label}: an obstacle is canonical unknown")
        if r.decision == "category" and r.canonical == "unknown":
            raise ValueError(f"{r.label}: decision category needs a real SceneDocument category")
        if r.visual_model is not None and r.visual_model not in CATALOG_ASSETS.get(r.canonical, ()):
            raise ValueError(f"{r.label}: visual model {r.visual_model} is not a {r.canonical} catalog asset")
        if r.threshold is None or not 0.0 < r.threshold < 1.0:
            raise ValueError(f"{r.label}: threshold must be in (0, 1)")


validate_rules()
