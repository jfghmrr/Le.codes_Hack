"""Decoding, orientation, intrinsics from EXIF, and photo quality checks."""

from __future__ import annotations

import io
import math
from dataclasses import dataclass

import numpy as np
from PIL import ExifTags, Image, ImageOps, UnidentifiedImageError

from .geometry import Intrinsics

Image.MAX_IMAGE_PIXELS = 50_000_000
FULL_FRAME_DIAGONAL_MM = math.hypot(36.0, 24.0)
ASSUMED_FOCAL_35MM = 26.0  # typical phone main camera; marked "assumed" wherever it is used
MAX_SIDE = 1280  # analysis resolution


class ImageRejected(ValueError):
    """The bytes are not a supported, decodable photo."""


@dataclass
class Photo:
    frame_id: str
    image: Image.Image  # RGB, EXIF orientation applied, longest side <= MAX_SIDE
    original_size: tuple[int, int]  # oriented size before downscaling
    intrinsics: Intrinsics  # for `image`


def sniff(data: bytes) -> str | None:
    if data[:3] == b"\xff\xd8\xff":
        return "JPEG"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "PNG"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "WEBP"
    return None


def _focal_35mm(source: Image.Image) -> float | None:
    try:
        exif = source.getexif()
        values = exif.get_ifd(ExifTags.IFD.Exif)
        f35 = values.get(ExifTags.Base.FocalLengthIn35mmFilm)
    except Exception:  # malformed EXIF must not reject an otherwise valid photo
        return None
    if f35 is None:
        return None
    try:
        f35 = float(f35)
    except (TypeError, ValueError):
        return None
    return f35 if 10.0 <= f35 <= 200.0 else None


def _to_rgb(image: Image.Image) -> Image.Image:
    """8-bit RGB. 16-bit and 32-bit grayscale (PNG "I;16", "I") is scaled, not clipped: Pillow's own conversion
    clips every value above 255, which turns a 16-bit photo almost entirely white."""
    if image.mode.startswith("I;16") or image.mode in ("I", "F"):
        values = np.asarray(image, dtype=np.float64)
        top = 65535.0 if image.mode.startswith("I;16") or float(values.max(initial=0.0)) > 255.0 else 255.0
        gray = np.clip(np.round(values * (255.0 / top)), 0, 255).astype(np.uint8)
        return Image.fromarray(gray).convert("RGB")
    return image.convert("RGB")


def decode(frame_id: str, data: bytes) -> Photo:
    kind = sniff(data)
    if kind is None:
        raise ImageRejected("unsupported media type")
    try:
        with Image.open(io.BytesIO(data), formats=[kind]) as source:  # reads the header only
            if source.width * source.height > Image.MAX_IMAGE_PIXELS:
                raise ImageRejected("image too large")
            f35 = _focal_35mm(source)
            image = _to_rgb(ImageOps.exif_transpose(source))
    except Image.DecompressionBombError as error:  # Pillow refuses twice the budget while opening
        raise ImageRejected("image too large") from error
    except (UnidentifiedImageError, OSError) as error:
        raise ImageRejected("malformed image") from error
    width, height = image.size
    # The shorter side must stay usable after the longest side is reduced to MAX_SIDE (very thin strips would
    # reach the models as a few pixel rows).
    if min(width, height) < 64 or min(width, height) * MAX_SIDE / max(width, height, MAX_SIDE) < 64:
        raise ImageRejected("image too small")
    diagonal = math.hypot(width, height)
    focal = (f35 if f35 is not None else ASSUMED_FOCAL_35MM) * diagonal / FULL_FRAME_DIAGONAL_MM
    k = Intrinsics(focal, focal, (width - 1) / 2, (height - 1) / 2, "exif" if f35 is not None else "assumed")
    original = (width, height)
    if max(width, height) > MAX_SIDE:
        image.thumbnail((MAX_SIDE, MAX_SIDE), Image.Resampling.LANCZOS)
        k = k.resized(original, image.size)
    return Photo(frame_id=frame_id, image=image, original_size=original, intrinsics=k)


def quality(image: Image.Image) -> dict:
    """Sharpness (variance of the Laplacian at 1024 px), brightness and exposure flags."""
    gray = image.convert("L")
    gray.thumbnail((1024, 1024))
    g = np.asarray(gray, dtype=np.float32)
    lap = (-4 * g[1:-1, 1:-1] + g[:-2, 1:-1] + g[2:, 1:-1] + g[1:-1, :-2] + g[1:-1, 2:])
    sharpness = float(lap.var())
    brightness = float(g.mean() / 255.0)
    clipped = float((g >= 250).mean())
    flags = []
    if sharpness < 60:
        flags.append("blurry")
    if brightness < 0.18:
        flags.append("dark")
    if clipped > 0.25:
        flags.append("overexposed")
    return {"sharpness": round(sharpness, 1), "brightness": round(brightness, 3), "flags": flags}


def dhash(image: Image.Image, size: int = 16) -> np.ndarray:
    small = np.asarray(image.convert("L").resize((size + 1, size), Image.Resampling.BILINEAR), dtype=np.int16)
    return (small[:, 1:] > small[:, :-1]).reshape(-1)


def near_duplicates(hashes: list[np.ndarray], max_bits: int = 18) -> set[int]:
    """Indices of photos that repeat an earlier one almost exactly."""
    duplicates = set()
    for i in range(len(hashes)):
        for j in range(i):
            if j not in duplicates and int((hashes[i] != hashes[j]).sum()) <= max_bits:
                duplicates.add(i)
                break
    return duplicates
