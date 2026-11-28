import math

import numpy as np
from scipy import ndimage

from movelogic_cv.geometry import (Intrinsics, backproject, ceiling_height, estimate_normals, fit_floor,
                                   fit_manhattan, floor_contact, object_box)
from tests.synthetic import Box, Room, look_at, render

K = Intrinsics(fx=330.0, fy=330.0, cx=255.5, cy=191.5, source="assumed")  # ~75° horizontal FOV, a phone main camera
SIZE = (512, 384)
ROOM = Room(width=5.0, depth=4.0, height=2.7, boxes=[
    Box("sofa", (2.5, 0.6), (2.0, 0.85, 0.9), 0.0),
    Box("table", (2.5, 2.0), (1.0, 0.45, 0.6), 0.0),
    Box("chair", (4.2, 1.5), (0.55, 0.9, 0.55), 270.0),
])
CAMERA = look_at((2.5, 1.4, 3.9), (2.4, 0.4, 0.8))


def _frame(noise=0.0, seed=0):
    depth, masks = render(ROOM, CAMERA, K, SIZE)
    if noise:
        depth = depth * (1 + np.random.default_rng(seed).normal(0, noise, depth.shape))
    valid = np.isfinite(depth) & (depth > 0.1) & (depth < 30)
    points = backproject(np.where(valid, depth, 0), K)
    normals, ok = estimate_normals(points, valid)
    furniture = np.zeros(depth.shape, bool)
    for m in masks:
        furniture |= m
    candidates = ~ndimage.binary_dilation(furniture, iterations=3)
    floor = fit_floor(points, normals, ok, valid, candidates, np.random.default_rng(seed))
    return depth, masks, valid, points, normals, ok, floor


def _to_floor(floor, world_xyz):
    rot, origin = CAMERA[:3, :3], CAMERA[:3, 3]
    p_cam = (np.asarray(world_xyz, float) - origin) @ rot
    return floor.to_floor(p_cam)


def test_floor_plane_and_camera_height():
    *_, floor = _frame()
    assert floor is not None
    assert abs(floor.height - 1.4) < 0.02
    up_world = CAMERA[:3, :3].T @ np.array([0, 1.0, 0])  # world up in camera coordinates
    assert floor.normal @ up_world > math.cos(math.radians(1))
    assert floor.pitch_deg < -10  # camera looks down
    # Floor frame keeps the camera above its origin.
    cam = floor.to_floor(np.zeros(3))
    assert abs(cam[0]) < 1e-6 and abs(cam[2]) < 1e-6 and abs(cam[1] - 1.4) < 0.02


def test_walls_and_ceiling_in_floor_frame():
    depth, masks, valid, points, normals, ok, floor = _frame()
    furniture = np.zeros(depth.shape, bool)
    for m in masks:
        furniture |= m
    sel = valid & ok & ~furniture & ~floor.inliers
    pf = floor.to_floor(points[sel])
    nf = floor.vectors_to_floor(normals[sel])
    manhattan = fit_manhattan(pf, nf, np.zeros(2))
    assert manhattan is not None
    corners = np.array([_to_floor(floor, p)[[0, 2]] for p in ([0, 0, 0], [5, 0, 0], [5, 0, 4], [0, 0, 4])])
    found = 0
    for k, wall in manhattan.walls.items():
        d = manhattan.direction(k)
        proj = corners @ d
        # The wall must coincide with the outermost room boundary in that direction.
        assert abs(wall.offset - proj.min()) < 0.05, (k, wall.offset, proj.min())
        found += 1
    assert found == 3  # left, right and back walls are visible; the wall behind the camera is not
    assert ceiling_height(pf, nf) is None  # this camera looks down and never sees the ceiling


def test_ceiling_height_when_visible():
    global CAMERA
    saved, CAMERA = CAMERA, look_at((2.5, 1.4, 3.9), (2.4, 1.3, 0.8))
    try:
        depth, masks, valid, points, normals, ok, floor = _frame()
        sel = valid & ok & ~floor.inliers
        height = ceiling_height(floor.to_floor(points[sel]), floor.vectors_to_floor(normals[sel]))
        assert height is not None and abs(height - 2.7) < 0.05
    finally:
        CAMERA = saved


def test_object_boxes_recover_pose_and_size():
    depth, masks, valid, points, normals, ok, floor = _frame()
    furniture = np.zeros(depth.shape, bool)
    for m in masks:
        furniture |= m
    sel = valid & ok & ~furniture & ~floor.inliers
    manhattan = fit_manhattan(floor.to_floor(points[sel]), floor.vectors_to_floor(normals[sel]), np.zeros(2))
    for box, mask in zip(ROOM.boxes, masks):
        inner = ndimage.binary_erosion(mask, iterations=1) & valid
        est = object_box(floor.to_floor(points[inner]), box.category, np.zeros(2), manhattan.theta, floor.height)
        assert est is not None, box.category
        truth = _to_floor(floor, [box.centre[0], 0, box.centre[1]])[[0, 2]]
        dims_true = sorted([box.size[0], box.size[2]])
        dims_est = sorted([est.width, est.depth])
        # Visible-surface extents plus prior completion: position within 20 cm, footprint within 25 cm.
        assert np.linalg.norm(est.centre - truth) < 0.2, (box.category, est.centre, truth)
        assert all(abs(a - b) < 0.25 for a, b in zip(dims_est, dims_true)), (box.category, dims_est, dims_true)
        assert abs(est.height - box.size[1]) < 0.08, (box.category, est.height)
        assert est.support == "floor"


def test_sofa_front_faces_camera_and_contact_point():
    depth, masks, valid, points, normals, ok, floor = _frame()
    sofa_mask = masks[0]
    est = object_box(floor.to_floor(points[sofa_mask & valid]), "sofa", np.zeros(2), None)
    front = np.array([math.sin(math.radians(est.yaw_deg)), math.cos(math.radians(est.yaw_deg))])
    assert front @ (np.zeros(2) - est.centre) > 0
    others = masks[1] | masks[2]
    contact = floor_contact(sofa_mask, K, floor, others)
    truth_front_edge = _to_floor(floor, [2.5, 0, 0.6 + 0.45])[[0, 2]]
    assert np.linalg.norm(contact - truth_front_edge) < 0.15


def test_noise_tolerance():
    *_, floor = _frame(noise=0.02, seed=3)
    assert floor is not None and abs(floor.height - 1.4) < 0.06


def _floor_scene(height: float, size: int = 60):
    """Camera-frame points of one horizontal plane `height` below the camera (y down), with upward normals."""
    from movelogic_cv.geometry import fit_floor

    x, z = np.meshgrid(np.linspace(-1.5, 1.5, size), np.linspace(1.0, 4.0, size))
    points = np.stack([x, np.full_like(x, height), z], axis=-1)
    normals = np.broadcast_to(np.array([0.0, -1.0, 0.0]), points.shape).copy()
    ok = np.ones(x.shape, dtype=bool)
    return fit_floor(points, normals, ok, ok, ok, np.random.default_rng(0))


def test_floor_must_be_clearly_below_the_camera():
    found = _floor_scene(1.4)
    assert found is not None and abs(found.height - 1.4) < 1e-6
    # A plane RANSAC accepts (d >= 0.25) but no usable floor (d <= 0.3) used to be returned by the fallback; its
    # refit can even put the camera under the floor (camera_height_m -0.001 on a real photo, rejected by the contract).
    assert _floor_scene(0.27) is None
    assert _floor_scene(0.1) is None
