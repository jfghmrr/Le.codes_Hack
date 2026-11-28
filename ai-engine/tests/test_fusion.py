"""Multi-view association: identical neighbours stay apart, one object seen from several photos becomes one."""

import hashlib
import io

import numpy as np
from PIL import Image

from movelogic_cv.fusion import Candidate, associate, merge
from movelogic_cv.geometry import ObjectBox
from movelogic_cv.models import Instance
from movelogic_cv.pipeline import Reconstructor
from tests.synthetic import Box, Room, look_at, render, render_image
from tests.test_pipeline import K, SIZE


def reconstruct(room: Room, cameras: list[np.ndarray]) -> dict:
    scenes, frames = {}, []
    for camera in cameras:
        rgb, _, masks = render_image(room, camera, K, SIZE)
        buffer = io.BytesIO()
        Image.fromarray(rgb).save(buffer, format="PNG")
        frames.append(buffer.getvalue())
        scenes[hashlib.sha256(np.asarray(Image.fromarray(rgb)).tobytes()).hexdigest()] = (camera, masks)

    def lookup(image):
        return scenes[hashlib.sha256(np.asarray(image).tobytes()).hexdigest()]

    class Seg:
        name, version = "fake-seg", "fake"

        def __call__(self, image):
            _, masks = lookup(image)
            out = []
            for box, mask in zip(room.boxes, masks):
                if mask.sum() >= 64:
                    ys, xs = np.nonzero(mask)
                    out.append(Instance(box.category, 0.9, (float(xs.min()), float(ys.min()), float(xs.max()) + 1, float(ys.max()) + 1), mask))
            return out

    class Depth:
        name, revision, max_depth = "fake-depth", "fake", 20.0

        def __call__(self, image, size):
            camera, _ = lookup(image)
            return render(room, camera, K.resized(SIZE, size), size)[0]

    named = [(f"f{i}", data) for i, data in enumerate(frames)]
    capture = {"schema_version": 2, "request_id": "3f2b8c1e-5d4a-4c7b-9e21-0a6f4d2c8b17",
               "frames": [{"frame_id": fid, "order": i, "source": "camera", "byte_size": len(d)} for i, (fid, d) in enumerate(named)]}
    return Reconstructor(Seg(), Depth()).run(capture, named)


def test_two_identical_chairs_side_by_side_stay_two_objects():
    room = Room(5.0, 4.0, 2.7, [Box("chair", (2.2, 1.4), (0.55, 0.9, 0.55), 0.0), Box("chair", (2.85, 1.4), (0.55, 0.9, 0.55), 0.0),
                                Box("sofa", (2.5, 0.6), (2.0, 0.85, 0.9), 0.0)])
    cameras = [look_at((4.0, 1.45, 3.7), (2.3, 0.4, 1.0)), look_at((1.2, 1.4, 3.7), (2.8, 0.4, 1.0))]
    proposal = reconstruct(room, cameras)
    chairs = [o for o in proposal["objects"] if o["category"] == "chair"]
    assert proposal["level"] == "L2" and len(chairs) == 2, [(o["category"], o["position"]) for o in proposal["objects"]]
    assert all(o["frames_seen"] == 2 for o in chairs)
    xs = sorted(o["position"]["x"] for o in chairs)
    assert abs((xs[1] - xs[0]) - 0.65) < 0.1
    assert not any(w["code"] == "possible_duplicate" for w in proposal["warnings"])
    ids = [o["object_id"] for o in proposal["objects"]]
    assert len(ids) == len(set(ids))
    observations = [i for o in proposal["objects"] for i in o["observation_ids"]]
    assert len(observations) == len(set(observations))  # every observation belongs to one object


def test_one_sofa_from_three_angles_is_one_object():
    room = Room(5.0, 4.0, 2.7, [Box("sofa", (2.5, 0.6), (2.0, 0.85, 0.9), 0.0)])
    cameras = [look_at((4.4, 1.45, 3.6), (1.6, 0.4, 0.8)), look_at((2.5, 1.4, 3.8), (2.4, 0.4, 0.6)),
               look_at((0.6, 1.35, 3.6), (3.4, 0.4, 0.8))]
    proposal = reconstruct(room, cameras)
    assert len(proposal["objects"]) == 1
    sofa = proposal["objects"][0]
    assert sofa["frames_seen"] == 3 and sofa["geometry_source"] == "multi_view" and len(sofa["observation_ids"]) == 3
    assert abs(sofa["position"]["x"] - 2.5) < 0.1 and abs(sofa["position"]["z"] - 0.6) < 0.15


def _cand(frame, oid, category, x, z, w=0.55, d=0.55, score=0.9):
    box = ObjectBox(np.array([x, z]), 0.0, w, d, 0.9, "estimated", "camera", "floor", "manhattan", 500,
                    {"position_m": 0.1, "width_m": 0.08, "depth_m": 0.08, "height_m": 0.06, "yaw_deg": 8.0})
    return Candidate(frame, oid, category, score, box, np.array([x, z + 3.0]))


def test_association_is_one_to_one_per_photo_and_merges_armchair_labels():
    # Photo 1 sees two chairs 0.3 m apart (closer than the association reach): they must not merge with each other.
    clusters = associate([0, 1], {0: [_cand(0, "f0-o0", "chair", 1.0, 1.0)],
                                  1: [_cand(1, "f1-o0", "chair", 1.05, 1.0), _cand(1, "f1-o1", "chair", 1.3, 1.0)]})
    assert sorted(len(c) for c in clusters) == [1, 2]
    for cluster in clusters:
        assert len({m.frame for m in cluster}) == len(cluster)  # one observation per photo per object
    # An armchair labelled sofa in one photo and chair in another is one object.
    clusters = associate([0, 1], {0: [_cand(0, "f0-o0", "sofa", 2.0, 1.0, w=0.9, d=0.85, score=0.6)],
                                  1: [_cand(1, "f1-o0", "chair", 2.05, 1.0, w=0.85, d=0.85, score=0.8)]})
    assert len(clusters) == 1
    fused = merge(clusters[0], 0.0)
    assert fused.category == "chair" and len(fused.members) == 2  # summed score decides the label
    # A bed and a table never merge, however close.
    clusters = associate([0, 1], {0: [_cand(0, "f0-o0", "bed", 2.0, 1.0, w=1.6, d=2.0)],
                                  1: [_cand(1, "f1-o0", "table", 2.0, 1.0, w=1.2, d=0.8)]})
    assert len(clusters) == 2


def test_sofa_and_bed_labels_follow_the_long_axis_without_moving_the_footprint():
    import math

    from bench.room_eval import footprint

    def fused(category, w, d, yaw):
        box = ObjectBox(np.array([2.0, 1.0]), yaw, w, d, 0.8, "estimated", "camera", "floor", "manhattan", 500,
                        {"position_m": 0.1, "width_m": 0.05, "depth_m": 0.2, "height_m": 0.06, "yaw_deg": 8.0})
        return merge([Candidate(0, "f0-o0", category, 0.9, box, np.array([2.0, 4.0]))], 0.0), box

    sofa, box = fused("sofa", 0.9, 2.0, 90.0)  # labelled 2 m deep: the editor would draw it sideways
    assert (sofa.width, sofa.depth) == (2.0, 0.9) and sofa.yaw_ambiguous
    assert sofa.uncertainty["width_m"] == 0.2 and sofa.uncertainty["depth_m"] == 0.05  # uncertainties travel along
    a = math.radians(sofa.yaw_deg)
    assert np.array([math.sin(a), math.cos(a)]) @ np.array([0.0, 3.0]) > 0  # front towards the camera
    before = footprint(2.0, 1.0, box.yaw_deg, box.width, box.depth)
    after = footprint(2.0, 1.0, sofa.yaw_deg, sofa.width, sofa.depth)
    assert sorted(map(tuple, np.round(before, 6))) == sorted(map(tuple, np.round(after, 6)))
    bed, _ = fused("bed", 2.0, 1.6, 0.0)
    assert (bed.width, bed.depth) == (1.6, 2.0)
    chair, _ = fused("chair", 0.45, 0.6, 0.0)  # chairs may be deeper than wide: left alone
    assert (chair.width, chair.depth, chair.yaw_deg) == (0.45, 0.6, 0.0)


def test_wall_votes_project_the_wall_points_on_the_reference_direction():
    import math

    from movelogic_cv.fusion import wall_votes
    from movelogic_cv.geometry import Manhattan, WallObservation
    from movelogic_cv.registration import Similarity

    # A wall 2 m from the camera whose points lie 1.5 m along it, seen with a direction 3 degrees off the reference.
    delta = math.radians(3.0)
    wall = WallObservation(offset=-2.0, count=500, lateral=(0.5, 2.5), vertical=1.5, lateral_median=1.5)
    photo = Manhattan(theta=delta, walls={0: wall}, support=1000)
    (vote,) = wall_votes(photo, Similarity.identity(), 0.0)
    middle = -2.0 * np.array([math.cos(delta), math.sin(delta)]) + 1.5 * np.array([-math.sin(delta), math.cos(delta)])
    assert vote.side == 0 and math.isclose(vote.offset, middle[0])  # not the photo's own -2.0
    # Directions that agree reduce to scale · offset + translation along the wall normal, as before.
    aligned = Manhattan(theta=0.0, walls={0: wall}, support=1000)
    (vote,) = wall_votes(aligned, Similarity(1.1, 0.0, 0.3, -0.2), 0.0)
    assert math.isclose(vote.offset, 1.1 * -2.0 + 0.3)


def test_nearer_wall_observation_outweighs_a_far_one_with_more_points():
    from movelogic_cv.fusion import WallVote
    from movelogic_cv.pipeline import Reconstructor

    # The same wall seen 1.5 m away (900 points) and 4.5 m away (1500 points): depth errors grow with distance.
    votes = [WallVote(0, -1.50, 900, 1.5), WallVote(0, -1.80, 1500, 4.5)]
    room = Reconstructor._room(0.0, votes, np.zeros((1, 2)), np.zeros((1, 2)))
    assert room.offsets[0] == -1.50 and room.status[0] == "observed"
    assert room.support[0] == round(2400 / 3000, 3)  # reported support still counts every point
