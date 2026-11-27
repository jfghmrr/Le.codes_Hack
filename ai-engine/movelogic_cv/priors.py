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
