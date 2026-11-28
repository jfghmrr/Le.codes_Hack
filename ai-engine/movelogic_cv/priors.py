"""Category vocabulary and size priors (metres).

Priors are used only to complete extents that the camera could not see; results built from them
are marked `partial` or `prior`, never `estimated`.
"""

from dataclasses import dataclass

# Detector class name → contract category. COCO names as RF-DETR reports them.
COCO_TO_CATEGORY = {"chair": "chair", "couch": "sofa", "bed": "bed", "dining table": "table"}


@dataclass(frozen=True)
class SizePrior:
    width: tuple[float, float, float]  # min, typical, max — along the object's local X
    depth: tuple[float, float, float]  # along local Z, the axis the front faces
    height: tuple[float, float, float]
    front_on_long_axis: bool  # beds face their foot end, along the long side
    symmetric: bool  # front cannot be told apart (tables)


PRIORS: dict[str, SizePrior] = {
    "sofa": SizePrior((1.3, 2.0, 3.2), (0.75, 0.92, 1.1), (0.65, 0.85, 1.05), False, False),
    "chair": SizePrior((0.38, 0.55, 1.0), (0.42, 0.56, 1.0), (0.7, 0.88, 1.15), False, False),
    "bed": SizePrior((0.85, 1.6, 2.1), (1.85, 2.05, 2.3), (0.35, 0.6, 1.3), True, False),
    "table": SizePrior((0.5, 1.2, 2.6), (0.45, 0.8, 1.2), (0.35, 0.74, 0.85), False, True),
}


# Stage E extended classes (MOVELOGIC_EXTENDED_CATEGORIES=1 only), keyed by the categories.py label. Typical retail
# ranges, not measurements; where src/catalog.ts has an item the typical size is the catalog's. The four v2 priors
# above are unchanged. Results completed from these are `prior`/`partial`, never `estimated` or `measured`.
EXTENDED_PRIORS: dict[str, SizePrior] = {
    "armchair": SizePrior((0.6, 0.82, 1.1), (0.65, 0.84, 1.05), (0.7, 0.86, 1.1), False, False),
    "desk": SizePrior((0.8, 1.2, 2.0), (0.45, 0.6, 0.9), (0.7, 0.75, 0.8), False, False),
    "coffee_table": SizePrior((0.4, 1.1, 1.6), (0.4, 0.6, 1.0), (0.3, 0.42, 0.55), False, True),
    "dining_table": SizePrior((0.7, 1.4, 2.6), (0.6, 0.8, 1.2), (0.7, 0.75, 0.8), False, True),
    "television": SizePrior((0.5, 1.0, 1.9), (0.04, 0.08, 0.3), (0.3, 0.6, 1.1), False, False),
    "refrigerator": SizePrior((0.5, 0.6, 0.95), (0.55, 0.65, 0.8), (0.85, 1.8, 2.05), False, False),
    "cupboard": SizePrior((0.4, 0.8, 2.4), (0.3, 0.5, 0.65), (0.6, 0.9, 2.4), False, False),
    "stool": SizePrior((0.28, 0.38, 0.5), (0.28, 0.38, 0.5), (0.4, 0.65, 0.85), False, True),
    "ottoman": SizePrior((0.35, 0.5, 1.2), (0.35, 0.5, 0.8), (0.3, 0.42, 0.5), False, True),
}
assert not set(PRIORS) & set(EXTENDED_PRIORS), "v2 and extended prior keys must not collide"


def size_prior(key: str) -> SizePrior:
    """The prior of a v2 category or of an extended label (the two key sets are disjoint)."""
    return PRIORS[key] if key in PRIORS else EXTENDED_PRIORS[key]
