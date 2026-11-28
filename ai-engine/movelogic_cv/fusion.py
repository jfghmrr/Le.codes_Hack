"""Fusing per-photo objects and walls in the reference floor frame, and the final room frame."""

from __future__ import annotations

import math
from dataclasses import dataclass, field, replace

import numpy as np
from scipy.optimize import linear_sum_assignment

from .geometry import Manhattan, ObjectBox, yaw_of
from .priors import size_prior
from .registration import Similarity


@dataclass
class Candidate:
    frame: int
    observation_id: str
    category: str
    score: float
    box: ObjectBox  # in the reference floor frame
    camera_xz: np.ndarray  # camera position in the reference floor frame

    @property
    def distance(self) -> float:
        return float(np.linalg.norm(self.box.centre - self.camera_xz))

    @property
    def weight(self) -> float:
        quality = {"estimated": 1.0, "partial": 0.7, "prior": 0.25}[self.box.status]
        return self.score * quality / (0.5 + self.distance)


def transform_box(box: ObjectBox, sim: Similarity) -> ObjectBox:
    s = sim.scale
    return replace(box, centre=sim.apply_xz(box.centre), yaw_deg=(box.yaw_deg + sim.yaw_delta_deg) % 360.0,
                   width=box.width * s, depth=box.depth * s, height=box.height * s)


def _front(yaw_deg: float) -> np.ndarray:
    a = math.radians(yaw_deg)
    return np.array([math.sin(a), math.cos(a)])


def _compatible(a: str, b: str) -> float | None:
    if a == b:
        return 0.0
    if {a, b} == {"chair", "sofa"}:  # armchairs are labelled either way
        return 0.3
    return None


def associate(frames: list[int], candidates: dict[int, list[Candidate]]) -> list[list[Candidate]]:
    """Greedy over photos, Hungarian within a photo; one observation per photo per object."""
    clusters: list[list[Candidate]] = []
    for frame in frames:
        cands = candidates.get(frame, [])
        if not cands:
            continue
        if not clusters:
            clusters = [[c] for c in cands]
            continue
        cost = np.full((len(cands), len(clusters)), 1e6)
        for i, cand in enumerate(cands):
            for k, cluster in enumerate(clusters):
                if any(member.frame == frame for member in cluster):
                    continue
                lead = max(cluster, key=lambda m: m.weight)
                penalty = _compatible(cand.category, lead.category)
                if penalty is None:
                    continue
                centre = np.average([m.box.centre for m in cluster], axis=0, weights=[m.weight for m in cluster])
                reach = 0.35 + 0.35 * max(cand.box.width, cand.box.depth, lead.box.width, lead.box.depth)
                d = float(np.linalg.norm(cand.box.centre - centre))
                if d <= reach:
                    cost[i, k] = d / reach + penalty
        rows, cols = linear_sum_assignment(cost)
        assigned = set()
        for i, k in zip(rows, cols):
            if cost[i, k] < 1e5:
                clusters[k].append(cands[i])
                assigned.add(i)
        clusters.extend([c] for i, c in enumerate(cands) if i not in assigned)
    return clusters


@dataclass
class FusedObject:
    category: str
    centre: np.ndarray
    yaw_deg: float
    yaw_ambiguous: bool
    width: float
    depth: float
    height: float
    status: str
    source: str
    support: str
    score: float
    uncertainty: dict[str, float]
    members: list[Candidate] = field(default_factory=list)


# Which local axis is the long one, where the category makes it unambiguous: a sofa is wider than deep, a bed is
# longer (front = foot end) than wide; for a table the rule is only a labelling convention (front = back).
LONG_AXIS_RULE = {"sofa": "width", "table": "width", "bed": "depth"}
LONG_AXIS_MARGIN = 1.15


def _snap(yaw: float, theta: float | None, limit: float = 20.0) -> float:
    if theta is None:
        return yaw % 360.0
    base = math.degrees(-theta)  # yaw whose front points along a wall direction: 90° - (theta + k·90°)
    best = min((base + 90.0 * k for k in range(-4, 5)), key=lambda c: abs((yaw - c + 180) % 360 - 180))
    return best % 360.0 if abs((yaw - best + 180) % 360 - 180) <= limit else yaw % 360.0


def merge(cluster: list[Candidate], theta: float | None) -> FusedObject:
    totals: dict[str, float] = {}
    for m in cluster:
        totals[m.category] = totals.get(m.category, 0.0) + m.score
    category = max(totals, key=totals.get)
    prior = size_prior(category)
    weights = np.array([m.weight for m in cluster])
    centre = np.average([m.box.centre for m in cluster], axis=0, weights=weights)
    lead = cluster[int(np.argmax(weights))]
    # Heading: every photo votes for one of the four wall-aligned directions (averaging vectors of photos
    # that disagree would land between walls). Without walls, fall back to the weighted mean direction.
    agreement = 1.0
    if theta is not None:
        base = math.degrees(-theta)
        votes = {k: 0.0 for k in range(4)}
        for m, wgt in zip(cluster, weights):
            k = int(round((m.box.yaw_deg - base) / 90.0)) % 4
            if prior.symmetric:
                k %= 2  # a table's front and back are the same
            votes[k] += float(wgt)
        k_best = max(votes, key=votes.get)
        agreement = votes[k_best] / max(sum(votes.values()), 1e-9)
        yaw = (base + 90.0 * k_best) % 360.0
    else:
        fronts = np.array([_front(m.box.yaw_deg) for m in cluster])
        mean_front = (fronts * weights[:, None]).sum(axis=0) / weights.sum()
        yaw = yaw_of(mean_front) if np.linalg.norm(mean_front) > 0.5 else lead.box.yaw_deg
    ambiguous = prior.symmetric or agreement < 0.6 or (lead.box.front_from == "camera" and len(cluster) == 1)
    widths, depths = [], []
    for m in cluster:  # align each member's local axes with the fused heading
        turned = abs(((m.box.yaw_deg - yaw + 45) % 180) - 45) > 45
        w, d = (m.box.depth, m.box.width) if turned else (m.box.width, m.box.depth)
        cw, cd = (m.box.completed[1], m.box.completed[0]) if turned else m.box.completed
        widths.append((w, cw))
        depths.append((d, cd))

    def extent(values: list[tuple[float, bool]]) -> tuple[float, bool]:
        seen = [v for v, done in values if not done]
        if seen:  # each photo sees part of the object: observed extents are lower bounds
            return max(seen), False
        return float(np.median([v for v, _ in values])), True

    width, w_done = extent(widths)
    depth, d_done = extent(depths)
    swapped = False
    if category in LONG_AXIS_RULE and max(width, depth) >= LONG_AXIS_MARGIN * min(width, depth):
        # Photos that disagreed on the heading can leave a sofa 2 m deep and 0.9 m wide: the same footprint, but the
        # editor would draw the model turned sideways. Turn the labels to the category's rule; the footprint stays.
        if (depth > width) != (LONG_AXIS_RULE[category] == "depth"):
            width, depth, w_done, d_done = depth, width, d_done, w_done
            a = math.radians(yaw)
            side = np.array([math.cos(a), -math.sin(a)])  # old local +X becomes the front axis
            towards = np.mean([m.camera_xz for m in cluster], axis=0) - centre
            yaw = yaw_of(side if side @ towards >= 0 else -side)
            swapped = True
    if swapped or max(width, depth) < 1.15 * min(width, depth):
        ambiguous = True  # a near-square footprint does not tell its front from its side
    height = float(np.median([m.box.height for m in cluster]))
    statuses = {m.box.status for m in cluster}
    if statuses == {"prior"}:
        status = "prior"
    elif w_done or d_done:
        status = "partial"
    else:
        status = "estimated"
    if len(cluster) > 1:
        source = "multi_view"
    elif lead.box.status == "prior":
        source = "category_prior"
    else:
        source = "monocular_depth"
    spread = float(np.sqrt(np.average(((np.array([m.box.centre for m in cluster]) - centre) ** 2).sum(axis=1), weights=weights)))
    best = min(m.box.uncertainty["position_m"] for m in cluster)
    n = len(cluster)
    uncertainty = {
        "position_m": round(max(best / math.sqrt(n), spread), 3),
        "width_m": round(min(m.box.uncertainty["depth_m" if swapped else "width_m"] for m in cluster) + (0.25 if w_done else 0.0), 3),
        "depth_m": round(min(m.box.uncertainty["width_m" if swapped else "depth_m"] for m in cluster) + (0.25 if d_done else 0.0), 3),
        "height_m": round(min(m.box.uncertainty["height_m"] for m in cluster), 3),
        "yaw_deg": round(min(m.box.uncertainty["yaw_deg"] for m in cluster), 1),
    }
    supports = {m.box.support for m in cluster}
    support = "floor" if "floor" in supports else ("elevated" if supports == {"elevated"} else "unknown")
    return FusedObject(category, centre, yaw, ambiguous, width, depth, height, status, source, support,
                       max(m.score for m in cluster), uncertainty, cluster)


@dataclass
class WallVote:
    side: int  # direction index in the reference Manhattan frame
    offset: float
    count: int
    distance: float = 1.0  # from the photo's camera to the wall


@dataclass
class RoomRect:
    theta: float  # reference-frame angle of direction(0)
    offsets: dict[int, float]  # side → plane offset (dir · p = offset)
    status: dict[int, str]  # "observed" | "bounded"
    support: dict[int, float]


def wall_votes(manhattan: Manhattan, sim: Similarity, theta_ref: float) -> list[WallVote]:
    votes = []
    for k, wall in manhattan.walls.items():
        d = sim.apply_direction(manhattan.direction(k))
        angle = math.atan2(d[1], d[0])
        side = int(round((angle - theta_ref) / (math.pi / 2))) % 4
        residual = (angle - theta_ref - side * math.pi / 2 + math.pi) % (2 * math.pi) - math.pi
        if abs(residual) > math.radians(15):
            continue
        ref_dir = np.array([math.cos(theta_ref + side * math.pi / 2), math.sin(theta_ref + side * math.pi / 2)])
        # Project the wall's points (their median, in this photo's frame) on the reference direction. Using this
        # photo's own offset would add (distance along the wall) x (angle between the two directions).
        own = manhattan.direction(k)
        middle = wall.offset * own + wall.lateral_median * np.array([-own[1], own[0]])
        offset = float(ref_dir @ sim.apply_xz(middle))
        votes.append(WallVote(side, offset, wall.count, sim.scale * abs(wall.offset)))
    return votes
