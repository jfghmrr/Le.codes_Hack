"""Registration of photos through their floor frames.

Every photo has its own gravity-aligned floor frame, so two photos differ by a rotation about +Y, a
translation on the floor and a scale (each photo's metric depth is a separate estimate). SIFT matches
lifted to 3D with the depth map give 3D-3D correspondences; a 2-point RANSAC estimates the similarity
on (x, z) and checks heights. Rotations here use the complex convention on (x + i·z): positive `angle`
turns +X towards +Z, so an object's LeCodes yaw changes by -angle.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from scipy import ndimage

from .geometry import FloorFrame, Intrinsics


@dataclass(frozen=True)
class Similarity:
    scale: float
    angle: float  # radians
    tx: float
    tz: float

    @staticmethod
    def identity() -> "Similarity":
        return Similarity(1.0, 0.0, 0.0, 0.0)

    @property
    def _lam(self) -> complex:
        return self.scale * complex(math.cos(self.angle), math.sin(self.angle))

    def apply_xz(self, xz: np.ndarray) -> np.ndarray:
        c = (xz[..., 0] + 1j * xz[..., 1]) * self._lam + complex(self.tx, self.tz)
        return np.stack([c.real, c.imag], axis=-1)

    def apply_direction(self, direction: np.ndarray) -> np.ndarray:
        c = complex(direction[0], direction[1]) * complex(math.cos(self.angle), math.sin(self.angle))
        return np.array([c.real, c.imag])

    def compose(self, inner: "Similarity") -> "Similarity":
        """self ∘ inner: apply `inner` first."""
        lam = self._lam * inner._lam
        t = complex(inner.tx, inner.tz) * self._lam + complex(self.tx, self.tz)
        return Similarity(abs(lam), math.atan2(lam.imag, lam.real), t.real, t.imag)

    def inverse(self) -> "Similarity":
        lam = 1 / self._lam
        t = -complex(self.tx, self.tz) * lam
        return Similarity(abs(lam), math.atan2(lam.imag, lam.real), t.real, t.imag)

    @property
    def yaw_delta_deg(self) -> float:
        return -math.degrees(self.angle)


@dataclass
class Features:
    xy: np.ndarray  # N×2 pixel coordinates on the analysis image
    descriptors: np.ndarray  # N×128 float32
    points: np.ndarray  # N×3 floor-frame points, NaN where the depth is unusable


def extract_features(gray: np.ndarray, depth: np.ndarray, depth_k: Intrinsics, floor: FloorFrame, limit: int = 2500) -> Features:
    """SIFT on the analysis image; depth sampled from the (smaller) geometry depth map."""
    import cv2

    sift = cv2.SIFT_create(nfeatures=limit)
    keypoints, descriptors = sift.detectAndCompute(gray, None)
    if descriptors is None or not keypoints:
        return Features(np.zeros((0, 2)), np.zeros((0, 128), np.float32), np.zeros((0, 3)))
    xy = np.array([kp.pt for kp in keypoints], dtype=np.float64)
    sy, sx = depth.shape[0] / gray.shape[0], depth.shape[1] / gray.shape[1]
    u, v = (xy[:, 0] + 0.5) * sx - 0.5, (xy[:, 1] + 0.5) * sy - 0.5
    z = ndimage.map_coordinates(depth, [v, u], order=1, mode="nearest")
    lo = ndimage.minimum_filter(depth, 5)
    hi = ndimage.maximum_filter(depth, 5)
    iv = np.clip(np.round(v).astype(int), 0, depth.shape[0] - 1)
    iu = np.clip(np.round(u).astype(int), 0, depth.shape[1] - 1)
    ok = np.isfinite(z) & (z > 0.2) & (z < 12) & ((hi[iv, iu] - lo[iv, iu]) < 0.06 * z)
    cam = np.stack([(u - depth_k.cx) * z / depth_k.fx, (v - depth_k.cy) * z / depth_k.fy, z], axis=-1)
    points = floor.to_floor(cam)
    points[~ok] = np.nan
    return Features(xy, descriptors.astype(np.float32), points)


def match(a: Features, b: Features, ratio: float = 0.75) -> tuple[np.ndarray, np.ndarray]:
    """Mutual nearest neighbours that pass Lowe's ratio test."""
    import cv2

    if len(a.descriptors) < 2 or len(b.descriptors) < 2:
        return np.zeros(0, int), np.zeros(0, int)
    matcher = cv2.BFMatcher(cv2.NORM_L2)
    forward = matcher.knnMatch(a.descriptors, b.descriptors, k=2)
    good = {m.queryIdx: m.trainIdx for pair in forward if len(pair) == 2
            for m, n in [pair] if m.distance < ratio * n.distance}
    backward = {m.queryIdx: m.trainIdx for m in matcher.match(b.descriptors, a.descriptors)}
    pairs = [(i, j) for i, j in good.items() if backward.get(j) == i]
    if not pairs:
        return np.zeros(0, int), np.zeros(0, int)
    ia, ib = zip(*pairs)
    return np.array(ia), np.array(ib)


@dataclass
class PairEstimate:
    transform: Similarity  # maps the second photo's floor frame into the first's
    inliers: int
    candidates: int
    residual_m: float
    spread_m: float

    @property
    def inlier_ratio(self) -> float:
        return self.inliers / max(1, self.candidates)

    @property
    def accepted(self) -> bool:
        return self.inliers >= 15 and self.inlier_ratio >= 0.2 and self.spread_m >= 0.25 and self.residual_m < 0.2


def _fit(ca: np.ndarray, cb: np.ndarray) -> tuple[complex, complex]:
    ma, mb = ca.mean(), cb.mean()
    da, db = ca - ma, cb - mb
    lam = (da * np.conj(db)).sum() / max(float((np.abs(db) ** 2).sum()), 1e-12)
    return lam, ma - lam * mb


def estimate_similarity(pa: np.ndarray, pb: np.ndarray, rng: np.random.Generator, iterations: int = 1500,
                        scale_range: tuple[float, float] = (0.7, 1.4)) -> PairEstimate | None:
    """pa ≈ S(pb) for floor-frame points; NaN rows are ignored."""
    valid = np.isfinite(pa).all(axis=1) & np.isfinite(pb).all(axis=1)
    a, b = pa[valid], pb[valid]
    n = len(a)
    if n < 12:
        return None
    ca, cb = a[:, 0] + 1j * a[:, 2], b[:, 0] + 1j * b[:, 2]
    tol = 0.08 + 0.04 * np.maximum(np.abs(ca), np.abs(cb))

    def inliers_of(lam: complex, t: complex) -> np.ndarray:
        planar = np.abs(ca - (lam * cb + t))
        vertical = np.abs(a[:, 1] - abs(lam) * b[:, 1])
        return (planar < tol) & (vertical < tol)

    best: np.ndarray | None = None
    for _ in range(iterations):
        i, j = rng.choice(n, 2, replace=False)
        db = cb[j] - cb[i]
        if abs(db) < 0.3:
            continue
        lam = (ca[j] - ca[i]) / db
        if not scale_range[0] <= abs(lam) <= scale_range[1]:
            continue
        inl = inliers_of(lam, ca[i] - lam * cb[i])
        if best is None or inl.sum() > best.sum():
            best = inl
    if best is None or best.sum() < 6:
        return None
    inl = best
    for _ in range(3):
        lam, t = _fit(ca[inl], cb[inl])
        refined = inliers_of(lam, t)
        if refined.sum() < 6:
            break
        inl = refined
    lam, t = _fit(ca[inl], cb[inl])
    if not scale_range[0] <= abs(lam) <= scale_range[1]:
        return None
    residual = float(np.median(np.abs(ca[inl] - (lam * cb[inl] + t))))
    spread = float(np.sqrt(np.var(ca[inl].real) + np.var(ca[inl].imag)))
    transform = Similarity(float(abs(lam)), float(math.atan2(lam.imag, lam.real)), float(t.real), float(t.imag))
    return PairEstimate(transform, int(inl.sum()), n, residual, spread)


def register(features: dict[int, Features], priority: dict[int, float], rng: np.random.Generator):
    """Register photos into one floor frame.

    Returns (reference index, {index: (Similarity reference←index, PairEstimate | None)}). Photos
    without an accepted chain to the reference are left out.
    """
    indices = sorted(features)
    if not indices:
        return None, {}
    pairs: dict[tuple[int, int], PairEstimate] = {}
    for x, i in enumerate(indices):
        for j in indices[x + 1:]:
            ia, ib = match(features[i], features[j])
            if len(ia) < 12:
                continue
            est = estimate_similarity(features[i].points[ia], features[j].points[ib], rng)
            if est is not None and est.accepted:
                pairs[(i, j)] = est
    degree = {i: sum(e.inliers for (a, b), e in pairs.items() if i in (a, b)) for i in indices}
    reference = max(indices, key=lambda i: (degree[i], priority.get(i, 0.0), -i))
    placed: dict[int, tuple[Similarity, PairEstimate | None]] = {reference: (Similarity.identity(), None)}
    while True:  # Prim's maximum spanning tree on inlier counts
        best = None
        for (i, j), est in pairs.items():
            for known, new, transform in ((i, j, est.transform), (j, i, est.transform.inverse())):
                if known in placed and new not in placed and (best is None or est.inliers > best[2].inliers):
                    best = (known, new, est, transform)
        if best is None:
            break
        known, new, est, transform = best
        placed[new] = (placed[known][0].compose(transform), est)
    return reference, placed
