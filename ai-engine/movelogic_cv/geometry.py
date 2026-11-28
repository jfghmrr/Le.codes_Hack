"""Single-frame geometry in metres.

Camera frame: OpenCV (x right, y down, z forward); depth is planar Z along the optical axis.
Floor frame of one photo: origin on the floor right below the camera, +Y is the floor normal,
-Z is the camera heading projected on the floor, X = Y x Z (camera right when the phone is level).
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from scipy import ndimage

from .priors import size_prior


@dataclass(frozen=True)
class Intrinsics:
    fx: float
    fy: float
    cx: float
    cy: float
    source: str  # "exif" | "assumed"

    def resized(self, from_size: tuple[int, int], to_size: tuple[int, int]) -> "Intrinsics":
        (w0, h0), (w1, h1) = from_size, to_size
        sx, sy = w1 / w0, h1 / h0
        return Intrinsics(self.fx * sx, self.fy * sy, (self.cx + 0.5) * sx - 0.5, (self.cy + 0.5) * sy - 0.5, self.source)

    def ray(self, u: float, v: float) -> np.ndarray:
        return np.array([(u - self.cx) / self.fx, (v - self.cy) / self.fy, 1.0])


def backproject(depth: np.ndarray, k: Intrinsics) -> np.ndarray:
    """H×W planar depth → H×W×3 camera-frame points."""
    h, w = depth.shape
    z = depth.astype(np.float64)
    u = np.arange(w, dtype=np.float64)[None, :]
    v = np.arange(h, dtype=np.float64)[:, None]
    return np.stack([(u - k.cx) * z / k.fx, (v - k.cy) * z / k.fy, z], axis=-1)


def estimate_normals(points: np.ndarray, valid: np.ndarray, step: int = 2, max_jump: float = 0.06) -> tuple[np.ndarray, np.ndarray]:
    """Camera-facing unit normals from central differences over `step` pixels."""
    h, w, _ = points.shape
    normals = np.zeros_like(points)
    ok = np.zeros((h, w), dtype=bool)
    s = step
    if h <= 2 * s or w <= 2 * s:
        return normals, ok
    centre = points[s:-s, s:-s]
    dx = points[s:-s, 2 * s:] - points[s:-s, :-2 * s]
    dy = points[2 * s:, s:-s] - points[:-2 * s, s:-s]
    n = np.cross(dy, dx)
    norm = np.linalg.norm(n, axis=-1)
    z = centre[..., 2]
    jump = np.maximum(np.abs(dx[..., 2]), np.abs(dy[..., 2]))
    good = (valid[s:-s, s:-s] & valid[s:-s, 2 * s:] & valid[s:-s, :-2 * s] & valid[2 * s:, s:-s] & valid[:-2 * s, s:-s]
            & (norm > 1e-12) & (jump < max_jump * z * s))
    n = n / np.maximum(norm, 1e-12)[..., None]
    flip = np.einsum("ijk,ijk->ij", n, centre) > 0
    n[flip] *= -1
    normals[s:-s, s:-s] = n
    ok[s:-s, s:-s] = good
    return normals, ok


@dataclass
class FloorFrame:
    normal: np.ndarray  # camera frame, unit, from the floor towards the camera
    height: float  # camera height above the floor plane
    rotation: np.ndarray  # floor_from_camera, rows are the floor axes in camera coordinates
    origin: np.ndarray  # floor-frame origin in camera coordinates
    inliers: np.ndarray  # H×W bool
    inlier_ratio: float

    def to_floor(self, points: np.ndarray) -> np.ndarray:
        return (points - self.origin) @ self.rotation.T

    def vectors_to_floor(self, vectors: np.ndarray) -> np.ndarray:
        return vectors @ self.rotation.T

    @property
    def floor_from_camera(self) -> np.ndarray:
        m = np.eye(4)
        m[:3, :3] = self.rotation
        m[:3, 3] = -self.rotation @ self.origin
        return m

    @property
    def pitch_deg(self) -> float:
        """Negative when the camera looks down."""
        return math.degrees(math.asin(float(np.clip(self.normal[2], -1, 1))))

    @property
    def roll_deg(self) -> float:
        return math.degrees(math.atan2(float(self.normal[0]), float(-self.normal[1])))


def _frame_from_plane(normal: np.ndarray, height: float) -> tuple[np.ndarray, np.ndarray]:
    forward = np.array([0.0, 0.0, 1.0])
    heading = forward - (forward @ normal) * normal
    if np.linalg.norm(heading) < 0.15:  # looking straight down: use the top edge of the photo
        top = np.array([0.0, -1.0, 0.0])
        heading = top - (top @ normal) * normal
    e_y = normal
    e_z = -heading / np.linalg.norm(heading)
    e_x = np.cross(e_y, e_z)
    return np.stack([e_x, e_y, e_z]), -height * normal


def fit_floor(points: np.ndarray, normals: np.ndarray, normals_ok: np.ndarray, valid: np.ndarray,
              candidates: np.ndarray, rng: np.random.Generator, iterations: int = 400) -> FloorFrame | None:
    """Lowest well-supported horizontal plane below the camera.

    `candidates` excludes detected furniture. Normals must lie within 60° of the camera's up axis,
    which holds for any photo taken with the phone roughly upright.
    """
    up_guess = np.array([0.0, -1.0, 0.0])
    flat_points = points.reshape(-1, 3)
    flat_normals = normals.reshape(-1, 3)
    mask = (candidates & normals_ok & valid).reshape(-1)
    mask &= flat_normals @ up_guess > math.cos(math.radians(60))
    index = np.flatnonzero(mask)
    if index.size < 200:
        return None
    if index.size > 25000:
        index = rng.choice(index, 25000, replace=False)
    pts, nrm = flat_points[index], flat_normals[index]
    tol = 0.02 + 0.015 * pts[:, 2]

    def score(n: np.ndarray, d: float) -> np.ndarray:
        return (np.abs(pts @ n + d) < tol) & (nrm @ n > 0.9)

    planes: list[tuple[int, np.ndarray, float]] = []
    remaining = np.ones(len(pts), dtype=bool)
    for _ in range(3):  # a table top can outscore the floor; collect up to three parallel planes
        best: tuple[int, np.ndarray, float] | None = None
        live = np.flatnonzero(remaining)
        if live.size < 150:
            break
        for _ in range(iterations):
            i, j, k = rng.choice(live, 3, replace=False)
            n = np.cross(pts[j] - pts[i], pts[k] - pts[i])
            length = np.linalg.norm(n)
            if length < 1e-9:
                continue
            n = n / length
            if n @ up_guess < 0:
                n = -n
            if n @ up_guess < math.cos(math.radians(60)):
                continue
            d = float(-n @ pts[i])
            if d < 0.25:  # the camera must be above the plane
                continue
            count = int((score(n, d) & remaining).sum())
            if best is None or count > best[0]:
                best = (count, n, d)
        if best is None or best[0] < 100:
            break
        count, n, d = best
        inl = score(n, d) & remaining
        centroid = pts[inl].mean(axis=0)
        _, _, vt = np.linalg.svd(pts[inl] - centroid, full_matrices=False)
        n = vt[-1] if vt[-1] @ up_guess > 0 else -vt[-1]
        d = float(-n @ centroid)
        planes.append((int(score(n, d).sum()), n, d))
        remaining &= ~score(n, d)
    if not planes:
        return None
    strongest = max(count for count, _, _ in planes)
    # Floor: the lowest (largest camera height) plane with real support, parallel to the strongest.
    reference = max(planes, key=lambda p: p[0])[1]
    usable = [p for p in planes if p[0] >= 0.25 * strongest and p[1] @ reference > math.cos(math.radians(8)) and p[2] > 0.3]
    # The fallback keeps the camera-above-floor rule too: the SVD refit can move a plane that RANSAC accepted at
    # d >= 0.25 to d <= 0 (seen on a real photo: camera_height_m -0.001, which the contract rejects).
    usable = usable or [p for p in planes if p[2] > 0.3]
    if not usable:
        return None
    count, n, d = max(usable, key=lambda p: p[2])
    if d > 3.5:
        return None
    full_tol = 0.02 + 0.015 * points[..., 2]
    inliers = valid & normals_ok & (np.abs(points @ n + d) < full_tol) & (normals @ n > 0.85)
    rotation, origin = _frame_from_plane(n, d)
    return FloorFrame(normal=n, height=d, rotation=rotation, origin=origin, inliers=inliers,
                      inlier_ratio=float(count / max(1, len(pts))))


@dataclass
class WallObservation:
    offset: float  # wall plane: dir · p_xz = offset; the room lies where dir · p_xz > offset
    count: int
    lateral: tuple[float, float]  # extent along the wall, coordinate along the next direction
    vertical: float  # visible height span
    lateral_median: float = 0.0  # median coordinate of the wall's points along the wall


@dataclass
class Manhattan:
    theta: float  # radians, angle of the first inward wall normal in the floor frame's (x, z)
    walls: dict[int, WallObservation]  # k → wall whose inward normal is direction(k)
    support: int

    def direction(self, k: int) -> np.ndarray:
        a = self.theta + k * math.pi / 2
        return np.array([math.cos(a), math.sin(a)])


def fit_manhattan(points_f: np.ndarray, normals_f: np.ndarray, camera_xz: np.ndarray) -> Manhattan | None:
    """Dominant wall directions and the outermost wall plane per direction (flattened inputs)."""
    horizontal = np.abs(normals_f[:, 1]) < 0.3
    pts, nrm = points_f[horizontal], normals_f[horizontal]
    if len(pts) < 150:
        return None
    nxz = nrm[:, [0, 2]]
    nxz = nxz / np.maximum(np.linalg.norm(nxz, axis=1, keepdims=True), 1e-9)
    phi = np.arctan2(nxz[:, 1], nxz[:, 0])
    folded = np.mod(phi, math.pi / 2)
    hist, _ = np.histogram(folded, bins=90, range=(0, math.pi / 2))
    smooth = ndimage.convolve1d(hist.astype(float), np.array([1, 2, 3, 2, 1], float), mode="wrap")
    peak = (int(np.argmax(smooth)) + 0.5) * math.pi / 180
    delta = np.angle(np.exp(4j * (phi - peak))) / 4
    near = np.abs(delta) < math.radians(10)
    if near.sum() < 120:
        return None
    theta = float(np.mod(peak + np.angle(np.exp(4j * delta[near]).mean()) / 4, math.pi / 2))
    walls: dict[int, WallObservation] = {}
    for k in range(4):
        a = theta + k * math.pi / 2
        d = np.array([math.cos(a), math.sin(a)])
        lateral_dir = np.array([-d[1], d[0]])
        sel = nxz @ d > math.cos(math.radians(20))
        if sel.sum() < 60:
            continue
        c = pts[sel][:, [0, 2]] @ d
        lat = pts[sel][:, [0, 2]] @ lateral_dir
        ys = pts[sel][:, 1]
        lo, hi = float(c.min()), float(c.max())
        if hi - lo < 1e-6:
            bins = np.array([c.size])
            edges = np.array([lo - 0.02, lo + 0.02])
        else:
            bins, edges = np.histogram(c, bins=max(1, int(math.ceil((hi - lo) / 0.04))), range=(lo, hi + 1e-6))
        smooth_c = ndimage.convolve1d(bins.astype(float), np.array([1, 2, 1], float), mode="constant")
        threshold = max(40.0, 0.02 * len(pts))
        camera_side = float(camera_xz @ d)
        for b in np.argsort(edges[:-1]):  # outermost first
            if smooth_c[b] < threshold or (b > 0 and smooth_c[b - 1] > smooth_c[b]) or (b + 1 < len(bins) and smooth_c[b + 1] > smooth_c[b]):
                continue
            centre = 0.5 * (edges[b] + edges[b + 1])
            member = np.abs(c - centre) < 0.06
            if member.sum() < threshold:
                continue
            span = float(np.percentile(ys[member], 92) - np.percentile(ys[member], 8))
            if span < 0.7 or centre > camera_side - 0.25:
                continue
            offset = float(np.median(c[member]))
            walls[k] = WallObservation(offset, int(member.sum()),
                                       (float(np.percentile(lat[member], 3)), float(np.percentile(lat[member], 97))), span,
                                       float(np.median(lat[member])))
            break
    return Manhattan(theta=theta, walls=walls, support=int(near.sum()))


def ceiling_height(points_f: np.ndarray, normals_f: np.ndarray) -> float | None:
    sel = (normals_f[:, 1] < -0.85) & (points_f[:, 1] > 1.7) & (points_f[:, 1] < 6)
    # Undersides of shelves, TVs or frames also face down: demand broad support, not a few points.
    if sel.sum() < max(120, 0.015 * len(points_f)):
        return None
    xz = points_f[sel][:, [0, 2]]
    spread = np.percentile(xz, 90, axis=0) - np.percentile(xz, 10, axis=0)
    if float(spread[0] * spread[1]) < 1.0:
        return None
    return float(np.median(points_f[sel, 1]))


@dataclass
class ObjectBox:
    centre: np.ndarray  # floor frame (x, z)
    yaw_deg: float  # in the floor frame, LeCodes convention: front = (sin yaw, cos yaw)
    width: float
    depth: float
    height: float
    status: str  # "estimated" | "partial" | "prior"
    front_from: str  # "camera" | "wall" | "symmetric"
    support: str  # "floor" | "elevated" | "unknown"
    axis_from: str  # "manhattan" | "pca" | "prior"
    points: int
    uncertainty: dict[str, float]
    completed: tuple[bool, bool] = (False, False)  # width, depth filled from the prior


def largest_cluster(points_f: np.ndarray, cell: float = 0.05) -> np.ndarray:
    """Points of the largest connected blob on a floor grid.

    A mask also covers what is seen through an object (the wall between chair legs, the floor under a
    table); those points land elsewhere on the floor plan and form separate blobs.
    """
    if len(points_f) < 30:
        return points_f
    xz = points_f[:, [0, 2]]
    lo = xz.min(axis=0)
    idx = np.floor((xz - lo) / cell).astype(int)
    shape = idx.max(axis=0) + 1
    if shape[0] * shape[1] > 4_000_000:  # absurd spread: nothing sensible to cluster
        return points_f
    grid = np.zeros(shape, dtype=bool)
    grid[idx[:, 0], idx[:, 1]] = True
    labels, count = ndimage.label(ndimage.binary_dilation(grid, iterations=1), structure=np.ones((3, 3)))
    if count <= 1:
        return points_f
    point_labels = labels[idx[:, 0], idx[:, 1]]
    sizes = np.bincount(point_labels, minlength=count + 1)
    sizes[0] = 0
    return points_f[point_labels == int(np.argmax(sizes))]


def yaw_of(front_xz: np.ndarray) -> float:
    return math.degrees(math.atan2(float(front_xz[0]), float(front_xz[1]))) % 360.0


def _range_penalty(value: float, bounds: tuple[float, float, float]) -> float:
    lo, _, hi = bounds
    if value < lo:
        return math.log(lo / max(value, 1e-3))
    if value > hi:
        return math.log(value / hi)
    return 0.0


def object_box(points_f: np.ndarray, category: str, camera_xz: np.ndarray, theta: float | None,
               camera_height: float | None = None, truncated: bool = False) -> ObjectBox | None:
    """Footprint, height and heading of one object from its visible surface points (floor frame).

    Extents along the viewing direction count as hidden (and may be completed from the category
    prior) only when the camera cannot see over the object's top.
    """
    prior = size_prior(category)
    if len(points_f) < 40:
        return None
    xz = points_f[:, [0, 2]]
    med = np.median(xz, axis=0)
    dist = np.linalg.norm(xz - med, axis=1)
    mad = 1.4826 * np.median(dist) + 1e-6
    keep = dist < 3 * mad + 0.15
    pts = largest_cluster(points_f[keep])
    if len(pts) < 30:
        return None
    xz = pts[:, [0, 2]]
    ys = pts[:, 1]
    top = float(np.percentile(ys, 97))
    bottom = float(np.percentile(ys, 3))
    if theta is not None:
        u = np.array([math.cos(theta), math.sin(theta)])
        axis_from = "manhattan"
    else:
        centred = xz - xz.mean(axis=0)
        _, _, vt = np.linalg.svd(centred, full_matrices=False)
        u = vt[0]
        axis_from = "pca"
    w = np.array([-u[1], u[0]])
    a, b = xz @ u, xz @ w
    intervals = {0: [float(np.percentile(a, 1)), float(np.percentile(a, 99))],
                 1: [float(np.percentile(b, 1)), float(np.percentile(b, 99))]}
    axes = {0: u, 1: w}
    centre0 = u * np.mean(intervals[0]) + w * np.mean(intervals[1])
    view = centre0 - camera_xz
    distance = float(np.linalg.norm(view))
    view = view / max(distance, 1e-6)

    sees_top = camera_height is not None and camera_height > top + 0.15
    # Depth bleed: monocular depth smears thin or distant objects (chair legs, open frames) along the line
    # of sight into the background. An extent along the view that no object of this category can have is
    # bleed, not size: keep the camera-side edge, which was seen, and take the rest from the prior.
    longest = max(prior.width[2], prior.depth[2])
    bled = {0: False, 1: False}
    for axis in (0, 1):
        lo, hi = intervals[axis]
        if abs(float(view @ axes[axis])) > 0.6 and hi - lo > longest:
            size = max(prior.width[1], prior.depth[1])
            intervals[axis] = [lo, lo + size] if view @ axes[axis] > 0 else [hi - size, hi]
            bled[axis] = True

    def completed(axis: int, bounds: tuple[float, float, float]) -> tuple[float, bool]:
        observed = intervals[axis][1] - intervals[axis][0]
        hidden = abs(float(view @ axes[axis])) > 0.5 and not sees_top  # far side along this axis is not visible
        if hidden and observed < 0.7 * bounds[1]:
            return max(observed, min(bounds[1], bounds[2])), True
        if truncated and observed < bounds[0]:  # cut by the photo border: the visible part is only a lower bound
            return bounds[1], True
        return observed, False

    best = None
    for depth_axis in (0, 1):  # which floor axis is the object's local Z (front/back)
        width_axis = 1 - depth_axis
        wd, w_done = completed(width_axis, prior.width)
        dd, d_done = completed(depth_axis, prior.depth)
        penalty = _range_penalty(wd, prior.width) + _range_penalty(dd, prior.depth)
        penalty += 0.2 * (w_done + d_done)  # prefer explaining what was seen over inventing hidden extent
        if not prior.front_on_long_axis:
            penalty += 0.05 if dd > wd else 0.0
        else:
            penalty += 0.05 if dd < wd else 0.0
        if best is None or penalty < best[0]:
            best = (penalty, depth_axis, wd, dd, w_done, d_done)
    _, depth_axis, width_m, depth_m, w_done, d_done = best
    width_axis = 1 - depth_axis
    w_done = w_done or bled[width_axis]
    d_done = d_done or bled[depth_axis]
    for axis, size, done in ((width_axis, width_m, w_done), (depth_axis, depth_m, d_done)):
        if done:
            lo, hi = intervals[axis]
            if abs(float(view @ axes[axis])) <= 0.5:  # truncated across the view: grow both ways
                pad = (size - (hi - lo)) / 2
                intervals[axis] = [lo - pad, hi + pad]
            elif view @ axes[axis] > 0:  # grow away from the camera, where the object is hidden
                intervals[axis] = [lo, lo + size]
            else:
                intervals[axis] = [hi - size, hi]
    centre = u * np.mean(intervals[0]) + w * np.mean(intervals[1])
    z_axis = axes[depth_axis]
    if prior.symmetric:
        front_from = "symmetric"
    else:
        front_from = "camera"
        if (camera_xz - centre) @ z_axis < 0:
            z_axis = -z_axis
    if prior.symmetric and (camera_xz - centre) @ z_axis < 0:
        z_axis = -z_axis
    height = max(top, 0.2)
    support = "floor" if bottom < 0.2 else "elevated"
    partial = w_done or d_done
    base = 0.08 + 0.07 * distance
    uncertainty = {
        "position_m": round(base + (0.15 if partial else 0.0), 3),
        "width_m": round(0.06 + 0.04 * distance + (0.25 if w_done else 0.0), 3),
        "depth_m": round(0.06 + 0.04 * distance + (0.25 if d_done else 0.0), 3),
        "height_m": round(0.05 + 0.03 * distance, 3),
        "yaw_deg": 8.0 if axis_from == "manhattan" else 25.0,
    }
    return ObjectBox(centre=centre, yaw_deg=yaw_of(z_axis), width=float(width_m), depth=float(depth_m), height=height,
                     status="partial" if partial else "estimated", front_from=front_from, support=support,
                     axis_from=axis_from, points=int(len(pts)), uncertainty=uncertainty, completed=(bool(w_done), bool(d_done)))


def prior_box(contact_xz: np.ndarray, category: str, camera_xz: np.ndarray, theta: float | None) -> ObjectBox:
    """Object placed from the floor contact under its mask, with category-typical size."""
    prior = size_prior(category)
    view = contact_xz - camera_xz
    distance = float(np.linalg.norm(view))
    view = view / max(distance, 1e-6)
    if theta is not None:
        candidates = [np.array([math.cos(theta + k * math.pi / 2), math.sin(theta + k * math.pi / 2)]) for k in range(4)]
        front = max(candidates, key=lambda d: float(d @ -view))
    else:
        front = -view
    centre = contact_xz + view * prior.depth[1] / 2
    return ObjectBox(centre=centre, yaw_deg=yaw_of(front), width=prior.width[1], depth=prior.depth[1], height=prior.height[1],
                     status="prior", front_from="camera", support="unknown", axis_from="prior", points=0,
                     uncertainty={"position_m": round(0.25 + 0.1 * distance, 3), "width_m": 0.3, "depth_m": 0.3,
                                  "height_m": 0.15, "yaw_deg": 45.0}, completed=(True, True))


def floor_contact(mask: np.ndarray, k: Intrinsics, floor: FloorFrame, occluders: np.ndarray | None = None) -> np.ndarray | None:
    """Centre of the object's front floor edge in floor-frame (x, z).

    Uses only columns whose lowest mask pixel sits on visible floor (not on another object), so an
    object partly hidden behind another one is not dragged sideways.
    """
    h, w = mask.shape
    cols = np.flatnonzero(mask.any(axis=0))
    if cols.size == 0:
        return None
    lowest = h - 1 - np.argmax(mask[::-1, cols], axis=0)
    below = np.minimum(lowest + 2, h - 1)
    grounded = lowest < h - 2
    if occluders is not None:
        grounded &= ~occluders[below, cols]
    if grounded.sum() < 3:
        return None
    points = []
    for u, v in zip(cols[grounded], lowest[grounded]):
        ray = k.ray(float(u), float(v))
        denom = float(floor.normal @ ray)
        if denom >= -1e-6:
            continue
        t = -floor.height / denom
        if 0 < t < 25:
            points.append(floor.to_floor(ray * t)[[0, 2]])
    if len(points) < 3:
        return None
    points = np.array(points)
    # Central azimuth of the whole silhouette: occluders may hide parts of the base, not its outline.
    v_ref = float(np.median(lowest[grounded]))
    axis = np.zeros(2)
    for u in (float(cols.min()), float(cols.max())):
        direction = floor.vectors_to_floor(k.ray(u, v_ref))[[0, 2]]
        axis += direction / max(np.linalg.norm(direction), 1e-9)
    axis /= max(np.linalg.norm(axis), 1e-9)
    # Nearest grounded points mark the front edge; side edges reach further back.
    return axis * float(np.percentile(points @ axis, 10))
