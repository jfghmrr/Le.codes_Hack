"""Decoding: orientation, intrinsics, pixel formats, size guards, quality flags (no models)."""

import io
import math

import numpy as np
import pytest
from PIL import Image

from movelogic_cv.imageio import FULL_FRAME_DIAGONAL_MM, MAX_SIDE, ImageRejected, decode, dhash, near_duplicates, quality


def encode(image: Image.Image, fmt: str = "PNG", **kwargs) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format=fmt, **kwargs)
    return buffer.getvalue()


def oriented_jpeg(size, orientation, f35=None):
    w, h = size
    image = Image.new("RGB", size)
    image.paste((255, 0, 0), (0, 0, w // 4, h // 4))  # red marker in the stored top-left corner
    exif = image.getexif()
    exif[0x0112] = orientation
    if f35:
        exif.get_ifd(0x8769)[0xA405] = f35  # FocalLengthIn35mmFilm
    return encode(image, "JPEG", exif=exif.tobytes(), quality=95)


@pytest.mark.parametrize("orientation, marker", [(6, "top-right"), (8, "bottom-left"), (3, "bottom-right")])
def test_exif_orientation_is_applied_before_intrinsics(orientation, marker):
    photo = decode("f0", oriented_jpeg((400, 300), orientation, f35=28))
    w, h = photo.image.size
    assert (w, h) == ((300, 400) if orientation in (6, 8) else (400, 300))
    k = photo.intrinsics
    assert k.source == "exif"
    assert (k.cx, k.cy) == ((w - 1) / 2, (h - 1) / 2)  # principal point of the oriented image
    assert math.isclose(k.fx, 28 * math.hypot(w, h) / FULL_FRAME_DIAGONAL_MM) and k.fx == k.fy
    pixels = np.asarray(photo.image)
    corner = {"top-right": pixels[5, -5], "bottom-left": pixels[-5, 5], "bottom-right": pixels[-5, -5]}[marker]
    assert corner[0] > 200 and corner[1] < 60  # the stored top-left marker moved where the orientation says


def test_downscale_keeps_aspect_and_scales_intrinsics():
    photo = decode("f0", encode(Image.new("RGB", (4000, 3000))))
    assert max(photo.image.size) == MAX_SIDE and photo.image.size == (1280, 960)
    assert photo.original_size == (4000, 3000)
    k = photo.intrinsics
    assert k.source == "assumed" and math.isclose(k.cx, (1280 - 1) / 2) and math.isclose(k.cy, (960 - 1) / 2)
    assert math.isclose(k.fx / k.fy, 1.0, rel_tol=1e-3)
    full = decode("f0", encode(Image.new("RGB", (1000, 750)))).intrinsics
    assert math.isclose(k.fx, full.fx * 1.28, rel_tol=1e-3)  # focal in pixels follows the resize


def test_pixel_formats_become_rgb_without_saturation():
    ramp = np.tile(np.linspace(0, 65535, 256).astype(np.uint16), (128, 1))
    gray16 = decode("f0", encode(Image.fromarray(ramp)))
    values = np.asarray(gray16.image)[:, :, 0]
    assert gray16.image.mode == "RGB"
    assert abs(float(values.mean()) - 127.5) < 2 and values.min() == 0 and values.max() == 255  # scaled, not clipped
    for image in (Image.new("L", (128, 96), 90), Image.new("LA", (128, 96), (90, 255)), Image.new("P", (128, 96), 3),
                  Image.new("RGBA", (128, 96), (90, 90, 90, 255))):
        assert decode("f0", encode(image)).image.mode == "RGB"
    cmyk = decode("f0", encode(Image.new("CMYK", (128, 96), (0, 255, 255, 0)), "JPEG"))
    r, g, b = np.asarray(cmyk.image)[48, 64]
    assert r > 200 and g < 60 and b < 60


def test_size_guards_reject_before_decoding():
    with pytest.raises(ImageRejected, match="too large"):
        decode("f0", encode(Image.new("L", (8000, 7000))))  # 56 Mpx: over the 50 Mpx budget
    with pytest.raises(ImageRejected, match="too large"):
        decode("f0", encode(Image.new("L", (12000, 10000))))  # Pillow's own bomb error is also "too large"
    with pytest.raises(ImageRejected, match="too small"):
        decode("f0", encode(Image.new("RGB", (64, 20000))))  # a 64 px strip would shrink to 4 px for analysis
    with pytest.raises(ImageRejected, match="too small"):
        decode("f0", encode(Image.new("RGB", (50, 400))))
    with pytest.raises(ImageRejected, match="unsupported"):
        decode("f0", b"GIF89a" + b"\0" * 100)
    with pytest.raises(ImageRejected, match="malformed"):
        decode("f0", encode(Image.new("RGB", (200, 200)))[:60])


def test_quality_flags_and_duplicates():
    rng = np.random.default_rng(0)
    sharp = Image.fromarray(rng.integers(0, 255, (300, 400, 3), dtype=np.uint8))
    assert quality(sharp)["flags"] == []
    assert "blurry" in quality(Image.new("RGB", (400, 300), (128, 128, 128)))["flags"]
    assert "dark" in quality(Image.fromarray((np.asarray(sharp) * 0.1).astype(np.uint8)))["flags"]
    assert "overexposed" in quality(Image.new("RGB", (400, 300), (255, 255, 255)))["flags"]
    other = Image.fromarray(rng.integers(0, 255, (300, 400, 3), dtype=np.uint8))
    assert near_duplicates([dhash(sharp), dhash(other), dhash(sharp)]) == {2}
