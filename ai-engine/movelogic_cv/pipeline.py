"""Scan → SceneProposal v2 (contracts/scene-proposal.schema.json), or the v3 superset on request.

v3 (contracts/scene-proposal-v3.schema.json) is produced only when the Reconstructor has an extended detector
(MOVELOGIC_EXTENDED_CATEGORIES=1) and the caller asked for version 3. The v2 part of the superset is built first and
exactly as for a v2 request; extended items are placed with the same floor, walls and world frame and appended after
it. A v2 projection preserves the base geometry and warns when it loses extended obstacles (contract.to_v2)."""

from __future__ import annotations

import hashlib
import math
import time
from dataclasses import dataclass, field
from typing import Callable

import numpy as np
from PIL import Image
from scipy import ndimage

from . import VERSION
from .fusion import Candidate, FusedObject, RoomRect, associate, merge, transform_box, wall_votes
from .geometry import (FloorFrame, Intrinsics, Manhattan, ObjectBox, backproject, ceiling_height, estimate_normals,
                       fit_floor, fit_manhattan, floor_contact, object_box, prior_box)
from .imageio import Photo, decode, dhash, near_duplicates, quality
from .categories import rfdetr_extra_map, rule_for
from .models import Instance, mask_polygon
from .registration import Features, Similarity, extract_features, register

GEOMETRY_SIDE = 512
CATEGORY_ORDER = {"sofa": 0, "bed": 1, "table": 2, "chair": 3}


@dataclass
class FrameState:
    index: int
    frame_id: str
    photo: Photo
    quality: dict
    instances: list[Instance] = field(default_factory=list)
    depth: np.ndarray | None = None  # geometry resolution
    k: Intrinsics | None = None  # geometry resolution
    floor: FloorFrame | None = None
    manhattan: Manhattan | None = None
    ceiling: float | None = None
    boxes: dict[str, ObjectBox] = field(default_factory=dict)  # observation id → box in this photo's floor frame
    flags: dict[str, list[str]] = field(default_factory=dict)
    depth_median: dict[str, float] = field(default_factory=dict)
    features: Features | None = None
    # Extended pass (v3 requests only): new instances (category = canonical, label = categories.py label), their
    # boxes keyed "<frame>-e<n>", and refinements of v2 instances by index.
    ext_instances: list[Instance] = field(default_factory=list)
    ext_boxes: dict[str, ObjectBox] = field(default_factory=dict)
    refined: dict[int, Instance] = field(default_factory=dict)


def _rot_y(angle: float) -> np.ndarray:
    """3D rotation about +Y in the complex convention used by Similarity."""
    c, s = math.cos(angle), math.sin(angle)
    return np.array([[c, 0.0, -s], [0.0, 1.0, 0.0], [s, 0.0, c]])


@dataclass
class _Frame:
    """What the extended items need from the v2 assembly: the world frame and the room it found."""
    order: list[int]
    placed: dict
    theta_ref: float | None
    world: Similarity
    scale: float
    size: tuple[float, float]
    status: dict[int, str]
    frame_uncertainty: float
    reference: int | None


class Reconstructor:
    def __init__(self, segmenter, depth_estimator, seed: int = 7, extended=None):
        """`extended`: an ExtendedDetector-like callable (image, v2 instances, extra RF-DETR instances) ->
        (new instances, [(v2 index, refinement)]), used only for requests that ask for version 3."""
        self.segmenter = segmenter
        self.depth_estimator = depth_estimator
        self.seed = seed
        self.extended = extended

    # ---- stages -------------------------------------------------------------------------------------------
    def _frame_depth(self, fs: FrameState) -> None:
        w, h = fs.photo.image.size
        scale = GEOMETRY_SIDE / max(w, h)
        gw, gh = max(16, round(w * scale)), max(16, round(h * scale))
        fs.k = fs.photo.intrinsics.resized((w, h), (gw, gh))
        fs.depth = self.depth_estimator(fs.photo.image, (gw, gh))

    def _frame_geometry(self, fs: FrameState, rng: np.random.Generator) -> None:
        w, h = fs.photo.image.size
        depth = fs.depth
        gh, gw = depth.shape
        limit = getattr(self.depth_estimator, "max_depth", 20.0) * 0.98
        valid = np.isfinite(depth) & (depth > 0.1) & (depth < limit)
        points = backproject(np.where(valid, depth, 0.0), fs.k)
        normals, ok = estimate_normals(points, valid)
        def resized(instances):
            return [np.asarray(Image.fromarray(inst.mask).resize((gw, gh), Image.Resampling.NEAREST), dtype=bool)
                    for inst in instances]

        masks, ext_masks = resized(fs.instances), resized(fs.ext_instances)
        # Only v2 masks shape the floor and wall fit, so extended items never change the v2 geometry.
        furniture = np.zeros((gh, gw), dtype=bool)
        for m in masks:
            furniture |= m
        for prefix, instances, mask_list in (("o", fs.instances, masks), ("e", fs.ext_instances, ext_masks)):
            for n, (inst, m) in enumerate(zip(instances, mask_list)):
                oid = f"{fs.frame_id}-{prefix}{n}"
                x0, y0, x1, y1 = inst.box
                flags = []
                if x0 <= 0.01 * w or y0 <= 0.01 * h or x1 >= 0.99 * w or y1 >= 0.99 * h:
                    flags.append("touches_border")
                if inst.mask.mean() < 0.004:
                    flags.append("small")
                inside = m & valid
                if inside.any():
                    fs.depth_median[oid] = float(np.median(depth[inside]))
                else:
                    flags.append("no_depth")
                fs.flags[oid] = flags
        fs.floor = fit_floor(points, normals, ok, valid, ~ndimage.binary_dilation(furniture, iterations=3), rng)
        if fs.floor is None:
            for oid in fs.flags:
                fs.flags[oid].append("unplaced")
            return
        sel = valid & ok & ~furniture & ~fs.floor.inliers
        pf = fs.floor.to_floor(points[sel])
        nf = fs.floor.vectors_to_floor(normals[sel])
        fs.manhattan = fit_manhattan(pf, nf, np.zeros(2))
        fs.ceiling = ceiling_height(pf, nf)
        theta = fs.manhattan.theta if fs.manhattan else None
        everything = furniture.copy()
        for m in ext_masks:
            everything |= m
        # v2 instances use their category's prior; extended ones the prior of their label (priors.size_prior).
        for prefix, instances, mask_list, occluding, boxes in (
                ("o", fs.instances, masks, furniture, fs.boxes), ("e", fs.ext_instances, ext_masks, everything, fs.ext_boxes)):
            for n, (inst, m) in enumerate(zip(instances, mask_list)):
                oid = f"{fs.frame_id}-{prefix}{n}"
                key = inst.category if prefix == "o" else inst.label
                # Floor seen through an object (between chair legs, under a table) is not part of it.
                inner = ndimage.binary_erosion(m, iterations=1) & valid & ~fs.floor.inliers
                box = object_box(fs.floor.to_floor(points[inner]), key, np.zeros(2), theta, fs.floor.height,
                                 truncated="touches_border" in fs.flags[oid])
                if box is None:
                    contact = floor_contact(m, fs.k, fs.floor, occluding & ~m)
                    if contact is not None:
                        box = prior_box(contact, key, np.zeros(2), theta)
                if box is None:
                    fs.flags[oid].append("unplaced")
                    continue
                if box.support == "elevated":
                    fs.flags[oid].append("elevated")
                boxes[oid] = box

    # ---- main ---------------------------------------------------------------------------------------------
    def run(self, capture: dict, frames: list[tuple[str, bytes]], on_stage: Callable[[str], None] = lambda s: None,
            version: int = 2) -> dict:
        """SceneProposal v2; the v3 superset only when `version` >= 3 and an extended detector is configured."""
        use_extended = self.extended is not None and version >= 3
        rng = np.random.default_rng(self.seed)
        timings: dict[str, float] = {}
        started = time.perf_counter()

        def stage(name: str):
            on_stage(name)
            return time.perf_counter()

        t = stage("decode")
        states = [FrameState(i, fid, photo, quality(photo.image)) for i, (fid, data) in enumerate(frames)
                  for photo in [decode(fid, data)]]
        first: dict[bytes, FrameState] = {}
        inference_source = [first.setdefault(hashlib.sha256(data).digest(), fs) for fs, (_, data) in zip(states, frames)]
        for i in near_duplicates([dhash(fs.photo.image) for fs in states]):
            states[i].quality["flags"].append("duplicate")
        timings["decode"] = (time.perf_counter() - t) * 1000

        t = stage("segmentation")
        for fs, source in zip(states, inference_source):
            if fs is not source:
                fs.instances, fs.ext_instances, fs.refined = source.instances, source.ext_instances, source.refined
            elif use_extended:
                fs.instances, extra = self._detect(fs.photo.image)
                new, refined = self.extended(fs.photo.image, fs.instances, extra)
                fs.ext_instances, fs.refined = list(new), dict(refined)
            else:
                fs.instances = self.segmenter(fs.photo.image)
        timings["segmentation"] = (time.perf_counter() - t) * 1000

        t = stage("depth")
        for fs, source in zip(states, inference_source):
            if fs is source:
                self._frame_depth(fs)
            else:
                fs.k, fs.depth = source.k, source.depth
        timings["depth"] = (time.perf_counter() - t) * 1000

        t = stage("geometry")
        for fs in states:
            self._frame_geometry(fs, rng)
        timings["geometry"] = (time.perf_counter() - t) * 1000

        t = stage("registration")
        usable = [fs for fs in states if fs.floor is not None and "duplicate" not in fs.quality["flags"]]
        for fs in usable:
            gray = np.asarray(fs.photo.image.convert("L"))
            fs.features = extract_features(gray, fs.depth, fs.k, fs.floor, image_k=fs.photo.intrinsics)
        priority = {fs.index: len(fs.boxes) + (fs.manhattan.support / 1e5 if fs.manhattan else 0.0) for fs in usable}
        reference, placed = register({fs.index: fs.features for fs in usable}, priority, rng) if usable else (None, {})
        if len(placed) > 1:
            # Each photo's metric depth carries its own scale bias; registration measured them relative to the
            # reference, so use their geometric mean instead of trusting the reference photo alone.
            g = math.exp(-float(np.mean([math.log(sim.scale) for sim, _ in placed.values()])))
            placed = {i: (Similarity(g, 0.0, 0.0, 0.0).compose(sim), est) for i, (sim, est) in placed.items()}
        timings["registration"] = (time.perf_counter() - t) * 1000

        t = stage("fusion")
        proposal, frame = self._assemble(capture, states, reference, placed)
        proposal = enforce_references(proposal)
        if use_extended:
            proposal = self._superset(proposal, states, frame)
        timings["fusion"] = (time.perf_counter() - t) * 1000
        timings["total"] = (time.perf_counter() - started) * 1000
        proposal["pipeline"]["timings_ms"] = {k: round(v) for k, v in timings.items()}
        return proposal

    def _detect(self, image) -> tuple[list[Instance], list[Instance]]:
        """v2 instances (exactly what __call__ gives) plus RF-DETR's own extended classes from one forward pass."""
        detect = getattr(self.segmenter, "detect", None)
        if detect is None:
            return self.segmenter(image), []
        return detect(image, rfdetr_extra_map())

    def _assemble(self, capture: dict, states: list[FrameState], reference: int | None,
                  placed: dict[int, tuple[Similarity, object]]) -> tuple[dict, _Frame]:
        warnings: list[dict] = []
        by_index = {fs.index: fs for fs in states}
        order = sorted(placed, key=lambda i: (i != reference, -(placed[i][1].inliers if placed[i][1] else 10**6)))
        # Reference Manhattan angle from every placed photo (registration angles come from image geometry).
        theta_ref = mean_wall_angle([(m.theta + placed[i][0].angle, m.support)
                                     for i in order for m in [by_index[i].manhattan] if m is not None])
        # Candidates in the reference floor frame.
        candidates: dict[int, list[Candidate]] = {}
        for i in order:
            fs, sim = by_index[i], placed[i][0]
            camera = sim.apply_xz(np.zeros(2))
            candidates[i] = [Candidate(i, oid, fs.instances[int(oid.rsplit("o", 1)[1])].category,
                                       fs.instances[int(oid.rsplit("o", 1)[1])].score, transform_box(box, sim), camera)
                             for oid, box in fs.boxes.items()]
        fused: list[FusedObject] = [merge(c, theta_ref) for c in associate(order, candidates)]
        # Room rectangle in the reference floor frame.
        votes = []
        cameras = []
        for i in order:
            fs, sim = by_index[i], placed[i][0]
            cameras.append(sim.apply_xz(np.zeros(2)))
            if fs.manhattan is not None and theta_ref is not None:
                votes.extend(wall_votes(fs.manhattan, sim, theta_ref))
        theta = theta_ref if theta_ref is not None else 0.0
        corners = []
        for obj in fused:
            a = math.radians(obj.yaw_deg)
            front, right = np.array([math.sin(a), math.cos(a)]), np.array([math.cos(a), -math.sin(a)])
            for sx in (-0.5, 0.5):
                for sz in (-0.5, 0.5):
                    corners.append(obj.centre + right * sx * obj.width + front * sz * obj.depth)
        cameras_arr = np.array(cameras) if cameras else np.zeros((0, 2))
        soft = np.array(corners) if corners else np.zeros((0, 2))
        room = self._room(theta, votes, cameras_arr, np.vstack([cameras_arr, soft]) if len(soft) else cameras_arr)
        world = self._world_similarity(room)
        x_size = -room.offsets[2] - room.offsets[0]
        z_size = -room.offsets[3] - room.offsets[1]

        # Optional scale from the person's known room size.
        scale_method, scale_factor = "monocular_metric_prior", 1.0
        hint = capture.get("room_hint") or {}
        if reference is not None and hint:
            observed = []
            if room.status[0] == room.status[2] == "observed":
                observed.append(x_size)
            if room.status[1] == room.status[3] == "observed":
                observed.append(z_size)
            factor = hint_scale([hint.get("width_m"), hint.get("depth_m")], observed)
            if factor is not None:
                scale_factor, scale_method = factor, "user_reference"
        k_s = scale_factor

        # World positions are measured from the room's inner corner, so the walls' uncertainty adds to each object's
        # own (on the synthetic bench the arrangement error is a third of the absolute position error).
        frame_uncertainty = 0.1 + 0.08 * max(x_size, z_size, 0.0)
        frame = _Frame(order, placed, theta_ref, world, k_s, (x_size * k_s, z_size * k_s), dict(room.status),
                       frame_uncertainty, reference)
        objects_json = []
        observation_object: dict[str, str] = {}
        fused.sort(key=lambda o: (CATEGORY_ORDER[o.category], float(world.apply_xz(o.centre)[0])))
        for n, obj in enumerate(fused):
            oid = f"o{n}"
            item, item_warnings = _object_json(obj, oid, frame)
            if not _centre_in_room(item, frame):
                continue  # keep its original masks as unplaced observations, without invented coordinates
            for m in obj.members:
                observation_object[m.observation_id] = oid
            objects_json.append(item)
            warnings.extend(item_warnings)
        warnings.extend(_duplicate_warnings(objects_json, lambda o: o["category"]))

        frames_json, observations_json = [], []
        intrinsics_sources = set()
        for fs in states:
            sim_entry = placed.get(fs.index)
            k_full = fs.photo.intrinsics
            intrinsics_sources.add(k_full.source)
            w, h = fs.photo.image.size
            frame_json = {
                "frame_id": fs.frame_id, "index": fs.index, "width": w, "height": h,
                "intrinsics": {"fx": round(k_full.fx, 2), "fy": round(k_full.fy, 2), "cx": round(k_full.cx, 2),
                               "cy": round(k_full.cy, 2), "source": k_full.source},
                "quality": fs.quality,
                "floor": {"status": "not_found"},
                "pose": {"status": "unregistered"},
            }
            if fs.quality["flags"]:
                warnings.append({"code": "duplicate_frames" if "duplicate" in fs.quality["flags"] else "low_quality_frame",
                                 "frame_id": fs.frame_id})
            if fs.floor is not None:
                s = sim_entry[0].scale if sim_entry else 1.0
                frame_json["floor"] = {"status": "found", "inlier_ratio": round(min(1.0, fs.floor.inlier_ratio), 3),
                                  "camera_height_m": round(min(4.99, fs.floor.height * s * k_s), 3),
                                  "pitch_deg": round(fs.floor.pitch_deg, 2), "roll_deg": round(fs.floor.roll_deg, 2)}
            else:
                warnings.append({"code": "floor_not_found", "frame_id": fs.frame_id})
            if sim_entry is not None:
                sim, est = sim_entry
                rotation = _rot_y(world.angle) @ _rot_y(sim.angle) @ fs.floor.rotation
                cam_xz = world.apply_xz(sim.apply_xz(np.zeros(2))) * k_s
                cam_y = fs.floor.height * sim.scale * k_s
                matrix = np.eye(4)
                matrix[:3, :3] = rotation
                matrix[:3, 3] = [cam_xz[0], cam_y, cam_xz[1]]
                pose = {"status": "reference" if fs.index == reference else "registered",
                        "world_from_camera": [round(float(v), 6) for v in matrix.reshape(-1)]}
                if est is not None:
                    pose.update({"inliers": est.inliers, "inlier_ratio": round(min(1.0, est.inlier_ratio), 3),
                                 "residual_m": round(est.residual_m, 4)})
                pose["scale_to_reference"] = round(sim.scale * k_s, 4)
                frame_json["pose"] = pose
            elif fs.floor is not None:
                warnings.append({"code": "frames_unregistered", "frame_id": fs.frame_id})
            frames_json.append(frame_json)
            for n, inst in enumerate(fs.instances):
                obs = _observation_json(fs, f"{fs.frame_id}-o{n}", inst, inst.category, observation_object.get, sim_entry, k_s)
                if obs is not None:
                    observations_json.append(obs)

        floor_found = reference is not None
        if floor_found:
            polygon = [{"x": 0.0, "z": 0.0}, {"x": round(x_size * k_s, 3), "z": 0.0},
                       {"x": round(x_size * k_s, 3), "z": round(z_size * k_s, 3)}, {"x": 0.0, "z": round(z_size * k_s, 3)}]
            # polygon edges: z = 0 (side 1), x = max (side 2), z = max (side 3), x = 0 (side 0)
            sides = [{"status": room.status[k], **({"support": room.support[k]} if k in room.support else {})} for k in (1, 2, 3, 0)]
            room_status = "partial" if any(s["status"] != "observed" for s in sides) else "estimated"
        else:
            polygon, sides, room_status = None, [], "unknown"
        ceilings = [by_index[i].ceiling * placed[i][0].scale for i in order if by_index[i].ceiling]
        if ceilings:
            height, height_source = float(np.median(ceilings)) * k_s, "ceiling_plane"
        elif hint.get("height_m"):
            height, height_source = float(hint["height_m"]), "room_hint"
        else:
            height, height_source = 2.6, "assumed"
        if not votes and floor_found:
            warnings.append({"code": "walls_not_found"})
        if room_status == "partial":
            warnings.append({"code": "room_partial"})
        if scale_method != "user_reference":
            warnings.append({"code": "scale_unverified"})
        if "assumed" in intrinsics_sources:
            warnings.append({"code": "intrinsics_assumed"})
        if not objects_json:
            warnings.append({"code": "no_objects"})
        registered = sum(1 for fs in states if fs.index in placed)
        level = "L0" if not floor_found else ("L2" if registered >= 2 else "L1")
        complete = (level != "L0" and registered == len(states) and room_status == "estimated"
                    and all(o["geometry_status"] != "prior" for o in objects_json))
        seg_version = getattr(self.segmenter, "version", "unknown")
        models = [{"role": "segmentation", "name": getattr(self.segmenter, "name", "segmentation"), "version": seg_version,
                   "license": "Apache-2.0"},
                  {"role": "depth", "name": getattr(self.depth_estimator, "name", "depth"),
                   "version": getattr(self.depth_estimator, "revision", "unknown"), "license": "Apache-2.0"},
                  {"role": "features", "name": "opencv-sift", "version": _cv_version(), "license": "Apache-2.0"}]
        unique_warnings = []
        for w_ in warnings:
            if w_ not in unique_warnings:
                unique_warnings.append(w_)
        return {
            "schema_version": 2,
            "kind": "scene_proposal",
            "level": level,
            "quality": "complete" if complete else "partial",
            "pipeline": {"version": VERSION, "device": self._device(), "models": models, "timings_ms": {}},
            "frames": frames_json,
            "observations": observations_json,
            "room": {"floor_polygon_xz": polygon, "height_m": round(float(np.clip(height, 1.8, 6.0)), 3),
                     "height_source": height_source, "sides": sides, "geometry_status": room_status,
                     "uncertainty_m": round(0.1 + 0.08 * max(x_size, z_size, 0.0) * k_s, 3) if floor_found else 1.0},
            "objects": objects_json,
            "calibration": {"scale_method": scale_method if floor_found else "none", "scale_factor": round(scale_factor, 4),
                            "intrinsics_source": "mixed" if len(intrinsics_sources) > 1 else intrinsics_sources.pop(),
                            "reference_frame_id": by_index[reference].frame_id if reference is not None else None},
            "warnings": unique_warnings[:64],
        }, frame

    def _superset(self, v2: dict, states: list[FrameState], frame: _Frame) -> dict:
        """The v3 superset of a finished v2 proposal: v2 items get their canonical category (refined where the extended
        pass says so), extended-only items are placed in the same world frame and appended within the remaining
        size limits. The base geometry stays the same; contract.to_v2 may mark obstacle coverage partial."""
        by_index = {fs.index: fs for fs in states}
        refinements = {f"{fs.frame_id}-o{n}": inst for fs in states for n, inst in fs.refined.items()}
        candidates: dict[int, list[Candidate]] = {}
        for i in frame.order:
            fs, sim = by_index[i], frame.placed[i][0]
            camera = sim.apply_xz(np.zeros(2))
            candidates[i] = [Candidate(i, oid, fs.ext_instances[int(oid.rsplit("e", 1)[1])].label,
                                       fs.ext_instances[int(oid.rsplit("e", 1)[1])].score, transform_box(box, sim), camera)
                             for oid, box in fs.ext_boxes.items()]
        # Fused by label only: an extended item never merges into a v2 object or into another extended label.
        fused = [merge(c, frame.theta_ref) for c in associate(frame.order, candidates)]
        # A photo refines a v2 instance only when the masks overlap (IoU >= 0.6); otherwise the same table can come
        # back as a second, extended "dining table" (4 of 41 extended objects on the 40 COCO sets of the GPU run).
        # In the room the duplicate shows: drop an extended object standing where a v2 object it could refine stands
        # (the v2 duplicate rule: centres closer than 0.35 x the wider width).
        fused = [obj for obj in fused if not _duplicates_v2(_object_json(obj, "e", frame)[0],
                                                            rule_for(obj.category).refines, v2["objects"])]
        fused.sort(key=lambda o: (o.category, float(frame.world.apply_xz(o.centre)[0])))
        ext_objects, ext_warnings, owner = [], [], {}
        for n, obj in enumerate(fused):
            oid = f"e{n}"
            rule = rule_for(obj.category)
            item, item_warnings = _object_json(obj, oid, frame)
            if not _centre_in_room(item, frame):
                continue
            for m in obj.members:
                owner[m.observation_id] = oid
            # The extended class map and its size ranges are checked on single photos only (stage E), and these items
            # are often wall-mounted or built in: never claim more than a partial estimate for them.
            if item["geometry_status"] == "estimated":
                item["geometry_status"] = "partial"
            ext_objects.append(_with_v3_fields(item, rule.canonical, None, rule.subtype, rule.visual_model))
            ext_warnings.extend(item_warnings)
        ext_warnings.extend(_duplicate_warnings(ext_objects, lambda o: (o["category"], o.get("subtype"))))
        ext_observations = []
        for fs in states:
            sim_entry = frame.placed.get(fs.index)
            for n, inst in enumerate(fs.ext_instances):
                obs = _observation_json(fs, f"{fs.frame_id}-e{n}", inst, inst.category, owner.get, sim_entry, frame.scale)
                if obs is not None:
                    ext_observations.append(_with_v3_fields(obs, inst.category, None, inst.subtype))
        extended = enforce_references({"frames": v2["frames"], "objects": ext_objects, "observations": ext_observations,
                                       "warnings": ext_warnings},
                                      max_objects=40 - len(v2["objects"]), max_observations=160 - len(v2["observations"]))

        observations = []
        for ob in v2["observations"]:
            r = refinements.get(ob["observation_id"])
            observations.append(_with_v3_fields(ob, r.category if r else ob["category"], ob["category"],
                                                r.subtype if r else None))
        objects = []
        for obj in v2["objects"]:
            r = _object_refinement(obj["observation_ids"], refinements)
            if r is None:
                objects.append(_with_v3_fields(obj, obj["category"], obj["category"], None))
            else:
                objects.append(_with_v3_fields(obj, r.category, obj["category"], r.subtype, rule_for(r.label).visual_model))
        warnings = list(v2["warnings"])
        if extended["objects"]:
            # v2 lists no_objects last; to_v2 adds it back at the end when the v2 part has no object.
            warnings = [w for w in warnings if w["code"] != "no_objects"]
        for w_ in extended["warnings"]:
            if w_["code"] != "no_objects" and w_ not in warnings:
                warnings.append(w_)
        superset = dict(v2)
        superset.update(schema_version=3, observations=observations + extended["observations"],
                        objects=objects + extended["objects"], warnings=warnings[:64])
        return superset

    def _device(self) -> str:
        """Where inference ran, from the model adapters ("cpu" for test doubles that do not say)."""
        labels = {str(getattr(m, "device_label", "cpu"))[:32] for m in (self.segmenter, self.depth_estimator)}
        return labels.pop() if len(labels) == 1 else "+".join(sorted(labels))[:32]

    @staticmethod
    def _room(theta: float, votes, cameras: np.ndarray, interior: np.ndarray, margin: float = 0.3) -> RoomRect:
        offsets, status, support = {}, {}, {}
        for side in range(4):
            d = np.array([math.cos(theta + side * math.pi / 2), math.sin(theta + side * math.pi / 2)])
            mine = [v for v in votes if v.side == side]
            if mine:
                values = np.array([v.offset for v in mine])
                counts = np.array([v.count / max(0.5, v.distance) ** 2 for v in mine], dtype=float)
                order = np.argsort(values)
                cumulative = np.cumsum(counts[order]) / counts.sum()
                offset = float(values[order][min(len(values) - 1, int(np.searchsorted(cumulative, 0.5)))])
                if len(cameras):  # a wall cannot stand behind a camera that looked at it
                    offset = min(offset, float((cameras @ d).min()) - 0.2)
                offsets[side], status[side] = offset, "observed"
                support[side] = round(min(1.0, sum(v.count for v in mine) / 3000.0), 3)
            else:
                inside = float((interior @ d).min()) if len(interior) else 0.0
                offsets[side], status[side] = inside - margin, "bounded"
        return RoomRect(theta, offsets, status, support)

    @staticmethod
    def _world_similarity(room: RoomRect) -> Similarity:
        """Reference floor frame → contract world frame: rotate walls onto the axes, then move the inner corner to 0."""
        return Similarity(1.0, 0.0, -room.offsets[0], -room.offsets[1]).compose(Similarity(1.0, -room.theta, 0.0, 0.0))


def _centre_in_room(item: dict, frame: _Frame) -> bool:
    x, z = item["position"]["x"], item["position"]["z"]
    return frame.reference is None or (0 <= x <= frame.size[0] and 0 <= z <= frame.size[1])


def _object_json(obj: FusedObject, oid: str, frame: _Frame) -> tuple[dict, list[dict]]:
    """One fused object in the contract world frame, and its object-scoped warnings."""
    k_s, world = frame.scale, frame.world
    yaw = (obj.yaw_deg + world.yaw_delta_deg) % 360.0
    width, depth = float(np.clip(obj.width * k_s, 0.2, 4.0)), float(np.clip(obj.depth * k_s, 0.2, 4.0))
    centre = world.apply_xz(obj.centre) * k_s
    if frame.reference is not None:
        centre = inside_observed_walls(centre, yaw, width, depth, frame.size, frame.status)
    item = {
        "object_id": oid,
        "category": obj.category,
        "position": {"x": round(float(centre[0]), 3), "y": 0.0, "z": round(float(centre[1]), 3)},
        "yaw_deg": round(yaw, 2) % 360.0,
        "yaw_ambiguous": bool(obj.yaw_ambiguous),
        "dimensions": {"width_m": round(width, 3), "depth_m": round(depth, 3),
                       "height_m": round(float(np.clip(obj.height * k_s, 0.2, 3.0)), 3)},
        "geometry_status": obj.status,
        "geometry_source": obj.source,
        "observation_ids": [m.observation_id for m in obj.members],
        "category_confidence": round(float(obj.score), 3),
        "uncertainty": {k: (round(v * k_s, 3) if k != "yaw_deg" else v) for k, v in obj.uncertainty.items()}
                       | {"position_m": round(math.hypot(obj.uncertainty["position_m"], frame.frame_uncertainty) * k_s, 3)},
        "support": obj.support,
        "frames_seen": len({m.frame for m in obj.members}),
    }
    warnings = []
    if obj.status == "prior":
        warnings.append({"code": "object_from_prior", "object_id": oid})
    x, z = centre
    angle = math.radians(yaw)
    hx = (abs(math.cos(angle)) * width + abs(math.sin(angle)) * depth) / 2
    hz = (abs(math.sin(angle)) * width + abs(math.cos(angle)) * depth) / 2
    if frame.reference is not None and (x - hx < -0.05 or z - hz < -0.05
                                        or x + hx > frame.size[0] + 0.05 or z + hz > frame.size[1] + 0.05):
        warnings.append({"code": "object_outside_room", "object_id": oid})
    return item, warnings


def _duplicate_warnings(objects: list[dict], kind: Callable[[dict], object]) -> list[dict]:
    """possible_duplicate for an object whose centre is close to an earlier object of the same kind."""
    warnings = []
    for a in range(len(objects)):
        for b in range(a):
            oa, ob = objects[a], objects[b]
            if kind(oa) == kind(ob):
                d = math.hypot(oa["position"]["x"] - ob["position"]["x"], oa["position"]["z"] - ob["position"]["z"])
                if d < 0.35 * max(oa["dimensions"]["width_m"], ob["dimensions"]["width_m"]):
                    warnings.append({"code": "possible_duplicate", "object_id": oa["object_id"]})
    return warnings


def _duplicates_v2(item: dict, refines: tuple[str, ...], v2_objects: list[dict]) -> bool:
    """True when a v2 object of a category this extended class refines stands where `item` stands."""
    for o in v2_objects:
        if o["category"] in refines:
            d = math.hypot(item["position"]["x"] - o["position"]["x"], item["position"]["z"] - o["position"]["z"])
            if d < 0.35 * max(item["dimensions"]["width_m"], o["dimensions"]["width_m"]):
                return True
    return False


def _observation_json(fs: FrameState, oid: str, inst: Instance, category: str, owner: Callable[[str], str | None],
                      sim_entry, k_s: float) -> dict | None:
    """One per-photo observation; None when its box is degenerate after clipping."""
    w, h = fs.photo.image.size
    x0, y0, x1, y1 = inst.box
    bbox = [round(min(1.0, max(0.0, v)), 4) for v in (x0 / w, y0 / h, x1 / w, y1 / h)]
    if bbox[0] >= bbox[2] or bbox[1] >= bbox[3]:
        return None
    flags = list(dict.fromkeys(fs.flags.get(oid, [])))
    if owner(oid) is None and "unplaced" not in flags:
        flags.append("unplaced")
    obs = {"observation_id": oid, "frame_id": fs.frame_id, "category": category,
           "category_confidence": round(float(inst.score), 3), "bbox": bbox,
           "mask": mask_polygon(inst.mask), "flags": flags[:8],
           "object_id": owner(oid)}
    if oid in fs.depth_median:
        s = sim_entry[0].scale if sim_entry else 1.0
        obs["depth_median_m"] = round(min(29.9, fs.depth_median[oid] * s * k_s), 3)
    return obs


def _with_v3_fields(item: dict, category: str, v2_category: str | None, subtype: str | None,
                    visual_model: str | None = None) -> dict:
    """The v3 form of an item: canonical `category`, then `v2_category`, `subtype`, `visual_model` right after it, so
    that contract.to_v2 gives back the v2 item with its key order."""
    out = {}
    for key, value in item.items():
        if key == "category":
            out["category"] = category
            out["v2_category"] = v2_category
            if subtype is not None:
                out["subtype"] = subtype
            if visual_model is not None:
                out["visual_model"] = visual_model
        else:
            out[key] = value
    return out


def _object_refinement(observation_ids: list[str], refinements: dict[str, Instance]) -> Instance | None:
    """The refinement an object takes from its observations: at least half of them must carry the same one (count,
    then summed score, decides between refinements). One photo seeing an armchair is not enough when two others saw
    a plain chair."""
    votes: dict[tuple, list[Instance]] = {}
    for oid in observation_ids:
        r = refinements.get(oid)
        if r is not None:
            votes.setdefault((r.category, r.subtype, r.label), []).append(r)
    if not votes:
        return None
    best = max(votes.values(), key=lambda rs: (len(rs), sum(r.score for r in rs)))
    if 2 * len(best) < len(observation_ids):
        return None
    return max(best, key=lambda r: r.score)


def mean_wall_angle(angles: list[tuple[float, float]]) -> float | None:
    """Support-weighted mean of wall directions on the 90-degree circle (walls repeat every quarter turn).

    Smooth monocular depth errors tilt each photo's walls independently, so the mean of all registered photos is
    better than the best-supported one alone (synthetic bench, `…-E9-*`)."""
    if not angles:
        return None
    total = sum(weight * np.exp(4j * angle) for angle, weight in angles)
    if abs(total) < 1e-12:
        return float(angles[0][0] % (math.pi / 2))
    return float(np.angle(total) / 4) % (math.pi / 2)


WALL_PUSH_LIMIT_M = 0.35


def inside_observed_walls(centre: np.ndarray, yaw_deg: float, width: float, depth: float, size: tuple[float, float],
                          status: dict[int, str], limit: float = WALL_PUSH_LIMIT_M) -> np.ndarray:
    """Move a footprint that crosses an observed wall by at most `limit` back inside: furniture does not stand in a
    wall, and the wall plane is better supported than one object's extent. Bounded sides already enclose the
    furniture; larger crossings are left alone (the object or the wall is simply wrong, and a warning follows)."""
    a = math.radians(yaw_deg)
    hx = abs(math.cos(a)) * width / 2 + abs(math.sin(a)) * depth / 2
    hz = abs(math.sin(a)) * width / 2 + abs(math.cos(a)) * depth / 2
    out = np.array(centre, dtype=float)
    # side 0: wall x = 0, side 2: x = max, side 1: z = 0, side 3: z = max (see Reconstructor._room)
    for axis, half, low_side, high_side in ((0, hx, 0, 2), (1, hz, 1, 3)):
        low_cross = half - out[axis] if status.get(low_side) == "observed" else 0.0
        high_cross = out[axis] + half - size[axis] if status.get(high_side) == "observed" else 0.0
        if low_cross > 0 and high_cross > 0:
            continue  # wider than the room between two observed walls: nothing sensible to do
        if 0 < low_cross <= limit:
            out[axis] += low_cross
        elif 0 < high_cross <= limit:
            out[axis] -= high_cross
    return out


def hint_scale(values: list[float | None], observed: list[float], plausible: tuple[float, float] = (0.6, 1.6),
               axes: int = 2) -> float | None:
    """Scale from the person's room lengths, using only axes whose two opposite walls were observed.

    The person does not know which axis the reconstruction calls x, so lengths are assigned to observed axes
    one-to-one: every value to at most one axis and every axis to at most one value. Among assignments whose
    ratios are all plausible, the one with the most pairs wins, then the most consistent ratios (two lengths of
    one room must give the same scale), then the ratio closest to 1. A value with no observed axis is unused.

    A length is used only when the lengths left over can cover every axis that was not observed: one typed length
    with one observed axis may just as well be the other side of the room. Assigning it anyway was a coin flip; on
    60 synthetic rooms the wrong side tripled the observed room-size error (0.155 -> 0.658 m median) while the scale
    was reported as user_reference. Such a hint is not used and the scale stays unverified.
    """
    import itertools

    values = [float(v) for v in values if v]
    observed = [float(v) for v in observed if v > 0]
    best = None
    for n in range(min(len(values), len(observed)), 0, -1):
        for chosen in itertools.permutations(values, n):
            for lengths in itertools.combinations(observed, n):
                ratios = [v / a for v, a in zip(chosen, lengths)]
                if not all(plausible[0] < r < plausible[1] for r in ratios):
                    continue
                logs = [math.log(r) for r in ratios]
                key = (-n, max(logs) - min(logs), abs(float(np.mean(logs))))
                if best is None or key < best[0]:
                    best = (key, float(math.exp(np.mean(logs))))
        if best is not None:
            return best[1] if len(values) - n >= axes - len(observed) else None
    return None


def enforce_references(proposal: dict, max_objects: int = 40, max_observations: int = 160) -> dict:
    """Keep ids consistent after filtering and size limits; the Rust API rejects dangling references."""
    objects = proposal["objects"][:max_objects]
    kept = {o["object_id"] for o in objects}
    observations = proposal["observations"]
    for obs in observations:
        if obs["object_id"] not in kept:
            obs["object_id"] = None
    observations = sorted(observations, key=lambda o: o["object_id"] is None)[:max_observations]  # stable
    by_obs = {o["observation_id"]: o for o in observations}
    for obj in objects:
        obj["observation_ids"] = [i for i in obj["observation_ids"] if i in by_obs and by_obs[i]["object_id"] == obj["object_id"]]
        obj["frames_seen"] = max(1, len({by_obs[i]["frame_id"] for i in obj["observation_ids"]}))
    objects = [o for o in objects if o["observation_ids"]]
    kept = {o["object_id"] for o in objects}
    for obs in observations:
        if obs["object_id"] is not None and obs["object_id"] not in kept:
            obs["object_id"] = None
        if obs["object_id"] is None and "unplaced" not in obs["flags"] and len(obs["flags"]) < 8:
            obs["flags"].append("unplaced")
    frame_ids = {f["frame_id"] for f in proposal["frames"]}
    warnings = [w for w in proposal["warnings"]
                if ("object_id" not in w or w["object_id"] in kept) and ("frame_id" not in w or w["frame_id"] in frame_ids)]
    if not objects and not any(w["code"] == "no_objects" for w in warnings):
        warnings.append({"code": "no_objects"})
    if "quality" in proposal and any(ob["object_id"] is None for ob in observations):
        proposal["quality"] = "partial"
    proposal.update(objects=objects, observations=observations, warnings=warnings[:64])
    return proposal


def _cv_version() -> str:
    try:
        import cv2

        return cv2.__version__
    except ImportError:
        return "unknown"
