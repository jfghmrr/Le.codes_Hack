"""Pairwise registration on ray-cast photos with known poses: rotation convention, depth warp, degenerate cases."""

import math

import numpy as np
from PIL import Image

from movelogic_cv.geometry import backproject, estimate_normals, fit_floor
from movelogic_cv.registration import Features, PairEstimate, Similarity, essential_yaw, estimate_pair, estimate_similarity, extract_features, match
from tests.synthetic import look_at, render, render_image
from tests.test_pipeline import K, ROOM, SIZE

GEO = (512, 384)


def _features(camera: np.ndarray, warp: float = 0.0) -> Features:
    rgb, _, _ = render_image(ROOM, camera, K, SIZE)
    k_geo = K.resized(SIZE, GEO)
    depth, _ = render(ROOM, camera, k_geo, GEO)
    if warp:  # smooth multiplicative error across the image, like a monocular depth model's
        depth = depth * (1 + warp * np.linspace(-1, 1, GEO[0])[None, :])
    valid = np.isfinite(depth) & (depth > 0.1)
    points = backproject(np.where(valid, depth, 0.0), k_geo)
    normals, ok = estimate_normals(points, valid)
    floor = fit_floor(points, normals, ok, valid, np.ones(valid.shape, bool), np.random.default_rng(0))
    gray = np.asarray(Image.fromarray(rgb).convert("L"))
    return extract_features(gray, depth, k_geo, floor, image_k=K)


def _true_yaw(cam_a: np.ndarray, cam_b: np.ndarray) -> float:
    """Similarity angle from b's floor frame to a's (complex convention: +X turns towards +Z)."""
    def heading(c):
        f = c[:3, 2].copy()
        f[1] = 0
        return f / np.linalg.norm(f)

    fa, fb = heading(cam_a), heading(cam_b)
    # Floor frame: -Z is the heading, X = Y x Z. Express b's +X axis in a's floor frame.
    ez_a, ez_b = -fa, -fb
    ex_a, ex_b = np.cross([0, 1, 0], ez_a), np.cross([0, 1, 0], ez_b)
    return math.atan2(float(ex_b @ ez_a), float(ex_b @ ex_a))


def _angle_error_deg(a: float, b: float) -> float:
    return abs(math.degrees((a - b + math.pi) % (2 * math.pi) - math.pi))


CAM_A = look_at((4.4, 1.45, 3.6), (1.6, 0.4, 0.8))
CAM_B = look_at((2.5, 1.4, 3.8), (2.4, 0.4, 0.6))


def test_essential_yaw_has_the_similarity_convention():
    a, b = _features(CAM_A), _features(CAM_B)
    ia, ib = match(a, b)
    yaw = essential_yaw(a, b, ia, ib)
    assert yaw is not None
    assert _angle_error_deg(yaw[0], _true_yaw(CAM_A, CAM_B)) < 1.0


def test_exact_depth_keeps_the_exact_3d_fit():
    a, b = _features(CAM_A), _features(CAM_B)
    est = estimate_pair(a, b, np.random.default_rng(1))
    assert est is not None and est.accepted
    assert _angle_error_deg(est.transform.angle, _true_yaw(CAM_A, CAM_B)) < 0.3
    truth_t = np.array([CAM_B[0, 3] - CAM_A[0, 3], CAM_B[2, 3] - CAM_A[2, 3]])
    # b's camera in a's floor frame is the transform of b's origin; compare distances (frame-independent).
    assert abs(math.hypot(est.transform.tx, est.transform.tz) - float(np.linalg.norm(truth_t))) < 0.03


def test_smooth_depth_warp_does_not_rotate_the_registration():
    a, b = _features(CAM_A, warp=0.05), _features(CAM_B, warp=-0.05)
    ia, ib = match(a, b)
    depth_only = estimate_similarity(a.points[ia], b.points[ib], np.random.default_rng(1))
    est = estimate_pair(a, b, np.random.default_rng(1))
    truth = _true_yaw(CAM_A, CAM_B)
    assert est is not None and est.accepted
    # The depth-only fit is off by about 7.5 degrees here; the blend gave 1.7 (macOS arm64) and 2.2 (Linux x86-64).
    assert _angle_error_deg(est.transform.angle, truth) < 3.0
    assert _angle_error_deg(est.transform.angle, truth) <= 0.5 * _angle_error_deg(depth_only.transform.angle, truth)


def test_pure_rotation_registers_with_zero_translation():
    # Turning on the spot: with depth, the 3D-3D fit is well posed and must not invent a baseline.
    cam_b = look_at((4.4, 1.45, 3.6), (3.2, 0.4, 0.4))
    a, b = _features(CAM_A), _features(cam_b)
    est = estimate_pair(a, b, np.random.default_rng(1))
    assert est is not None and est.accepted
    assert math.hypot(est.transform.tx, est.transform.tz) < 0.05
    assert _angle_error_deg(est.transform.angle, _true_yaw(CAM_A, cam_b)) < 1.0


def test_weak_geometry_is_not_accepted():
    rng = np.random.default_rng(0)
    assert estimate_similarity(rng.normal(size=(10, 3)), rng.normal(size=(10, 3)), rng) is None  # too few matches
    blob = np.c_[rng.uniform(1.0, 1.15, 40), rng.uniform(0, 1, 40), rng.uniform(-2.0, -1.85, 40)]
    est = estimate_similarity(blob, blob.copy(), rng)
    assert est is None or not est.accepted  # every point inside 15 cm: rotation is not determined
    few = PairEstimate(Similarity.identity(), inliers=12, candidates=20, residual_m=0.01, spread_m=1.0)
    assert not few.accepted
    weak_ratio = PairEstimate(Similarity.identity(), inliers=30, candidates=200, residual_m=0.01, spread_m=1.0)
    assert not weak_ratio.accepted


def test_reference_prefers_largest_connected_group(monkeypatch):
    from movelogic_cv import registration

    frames = {i: object() for i in range(5)}
    ids = {frame: i for i, frame in frames.items()}
    support = {(0, 1): 100, (2, 3): 20, (3, 4): 20}

    def estimate(a, b, rng):
        count = support.get((ids[a], ids[b]))
        return PairEstimate(Similarity.identity(), count, count, 0.05, 1.0) if count else None

    monkeypatch.setattr(registration, "estimate_pair", estimate)
    reference, placed = registration.register(frames, {}, np.random.default_rng(0))
    assert reference == 3
    assert set(placed) == {2, 3, 4}
