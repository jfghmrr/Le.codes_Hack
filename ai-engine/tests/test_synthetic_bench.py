"""Synthetic bench option FOCAL_RATIO: photos rendered with another focal length than the one the pipeline assumes.

Synthetic rooms only; nothing here is a real-room accuracy number.
"""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bench"))

import synthetic_bench as sb  # noqa: E402


def test_rendering_intrinsics_scale_the_focal_and_keep_the_default():
    assert sb.rendering_intrinsics() is sb.K
    k = sb.rendering_intrinsics(1.25)
    assert (k.fx, k.fy, k.cx, k.cy) == pytest.approx((sb.K.fx * 1.25, sb.K.fy * 1.25, sb.K.cx, sb.K.cy))
    for bad in (0.0, 0.1, 6.0):
        with pytest.raises(ValueError):
            sb.rendering_intrinsics(bad)


def test_a_wrong_assumed_focal_shows_up_in_the_room_size():
    # The pipeline assumes K whatever the photos were rendered with, so a 1.25x longer lens stretches the
    # observed room axis (seed 1000: 0.007 m error at 1.0, 1.256 m at 1.25 on this code).
    exact = sb.run_room(1000)
    longer = sb.run_room(1000, focal_ratio=1.25)
    assert exact == {**sb.run_room(1000, focal_ratio=1.0), "ms": exact["ms"]}
    assert abs(exact["room_axis_errors_m"][0]) < 0.1
    assert longer["room_axis_errors_m"][0] > 0.5
