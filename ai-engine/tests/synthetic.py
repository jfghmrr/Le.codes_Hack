"""Ray-cast synthetic rooms with exact ground truth: planar depth, instance masks, camera pose.

World frame here is the contract frame: metres, +Y up, floor at Y = 0, room [0, W] × [0, D].
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

from movelogic_cv.geometry import Intrinsics


@dataclass
class Box:
    category: str
    centre: tuple[float, float]  # x, z
    size: tuple[float, float, float]  # width (local X), height, depth (local Z)
    yaw_deg: float = 0.0


@dataclass
class Room:
    width: float
    depth: float
    height: float
    boxes: list[Box]


def look_at(position: tuple[float, float, float], target: tuple[float, float, float]) -> np.ndarray:
    """world_from_camera for an OpenCV camera (x right, y down, z forward), no roll."""
    p, t = np.array(position, float), np.array(target, float)
    forward = (t - p) / np.linalg.norm(t - p)
    right = np.cross(forward, [0.0, 1.0, 0.0])
    right /= np.linalg.norm(right)
    down = np.cross(forward, right)
    m = np.eye(4)
    m[:3, 0], m[:3, 1], m[:3, 2], m[:3, 3] = right, down, forward, p
    return m


def _yaw_matrix(yaw_deg: float) -> np.ndarray:
    a = math.radians(yaw_deg)  # local +X -> (cos, 0, -sin): LeCodes convention
    return np.array([[math.cos(a), 0, math.sin(a)], [0, 1, 0], [-math.sin(a), 0, math.cos(a)]])


def render(room: Room, world_from_camera: np.ndarray, k: Intrinsics, size: tuple[int, int]):
    w, h = size
    u, v = np.meshgrid(np.arange(w, dtype=float), np.arange(h, dtype=float))
    dirs_cam = np.stack([(u - k.cx) / k.fx, (v - k.cy) / k.fy, np.ones_like(u)], axis=-1)
    rot, origin = world_from_camera[:3, :3], world_from_camera[:3, 3]
    dirs = dirs_cam @ rot.T
    best_t = np.full((h, w), np.inf)
    label = np.full((h, w), -1, dtype=int)  # -1 floor/walls/ceiling, i = box index
    # Room shell: inside of an axis-aligned box.
    lo, hi = np.array([0, 0, 0.0]), np.array([room.width, room.height, room.depth])
    with np.errstate(divide="ignore", invalid="ignore"):
        t_hi = np.where(dirs > 0, (hi - origin) / dirs, np.where(dirs < 0, (lo - origin) / dirs, np.inf))
    best_t = np.minimum(best_t, np.min(t_hi, axis=-1))
    for index, box in enumerate(room.boxes):
        r = _yaw_matrix(box.yaw_deg)
        centre = np.array([box.centre[0], box.size[1] / 2, box.centre[1]])
        o_local = (origin - centre) @ r  # world → local: r^T applied as row-vector product
        d_local = dirs @ r
        half = np.array([box.size[0] / 2, box.size[1] / 2, box.size[2] / 2])
        with np.errstate(divide="ignore", invalid="ignore"):
            t1 = (-half - o_local) / d_local
            t2 = (half - o_local) / d_local
        t_near = np.nanmax(np.minimum(t1, t2), axis=-1)
        t_far = np.nanmin(np.maximum(t1, t2), axis=-1)
        hit = (t_far >= t_near) & (t_near > 1e-6) & (t_near < best_t)
        best_t = np.where(hit, t_near, best_t)
        label = np.where(hit, index, label)
    depth = best_t  # dirs_cam has z = 1, so the ray parameter is planar depth
    masks = [label == i for i in range(len(room.boxes))]
    return depth, masks


_FREQ = np.concatenate([np.random.default_rng(42).normal(0, 12.0, (24, 3)), np.random.default_rng(44).normal(0, 45.0, (24, 3))])
_PHASE = np.random.default_rng(43).uniform(0, 2 * np.pi, 48)


def render_image(room: Room, world_from_camera: np.ndarray, k: Intrinsics, size: tuple[int, int]):
    """Grayscale-textured RGB image (texture is a function of the world point) plus depth and masks."""
    depth, masks = render(room, world_from_camera, k, size)
    w, h = size
    u, v = np.meshgrid(np.arange(w, dtype=float), np.arange(h, dtype=float))
    cam = np.stack([(u - k.cx) / k.fx * depth, (v - k.cy) / k.fy * depth, depth], axis=-1)
    world = cam @ world_from_camera[:3, :3].T + world_from_camera[:3, 3]
    texture = np.sin(world @ _FREQ.T + _PHASE).sum(axis=-1)
    shade = np.zeros((h, w))
    for i, m in enumerate(masks):
        shade[m] = 25 * ((i % 3) - 1)
    gray = np.clip(128 + 70 * np.tanh(texture / 2) + shade, 0, 255).astype(np.uint8)
    return np.repeat(gray[..., None], 3, axis=-1), depth, masks


def room_truth(room: Room, room_id: str, split: str = "val") -> dict:
    """Ground truth in the real-room format (bench/real-room.schema.json), marked synthetic.

    Synthetic furniture is a plain box: nothing in the image tells its front from its back, so the front is
    marked as not identifiable and yaw is compared modulo 180 degrees.
    """
    return {
        "format": "movelogic-real-room", "format_version": 1, "synthetic": True,
        "room_id": room_id, "building_id": f"synthetic-{room_id}", "session_id": f"{room_id}-s0", "split": split,
        "consent": {"scope": ["evaluation"], "training_allowed": False, "recorded_by": "synthetic generator"},
        "capture": {"device": "ray-cast camera", "exif_focal_present": False, "lighting": "synthetic"},
        "frame": {"origin": "inner corner with minimum x and z", "units": "m"},
        "photos": [],
        "room": {"polygon_xz": [{"x": 0.0, "z": 0.0}, {"x": room.width, "z": 0.0}, {"x": room.width, "z": room.depth},
                                {"x": 0.0, "z": room.depth}],
                 "height_m": room.height, "status": {"polygon": "measured", "height": "measured"},
                 "measurement": {"method": "synthetic", "tolerance_m": 0.0}},
        "openings": [],
        "objects": [{"object_id": f"t{i}", "category": b.category, "width_m": b.size[0], "depth_m": b.size[2],
                     "height_m": b.size[1], "position": {"x": b.centre[0], "z": b.centre[1]}, "yaw_deg": b.yaw_deg % 360.0,
                     "front_identifiable": False,
                     "status": {"dimensions": "measured", "position": "measured", "yaw": "measured"}}
                    for i, b in enumerate(room.boxes)],
    }
