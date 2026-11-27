"""Закрытый CPU-вход распознавания комнат для Rust API."""

from contextlib import asynccontextmanager
from io import BytesIO
from threading import Lock
import os

from fastapi import FastAPI, File, HTTPException, UploadFile
from PIL import Image, ImageOps, UnidentifiedImageError
from rfdetr import RFDETRSegNano

LIMIT = 8 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = 30_000_000
CATEGORIES = {"chair": "chair", "couch": "sofa", "bed": "bed", "dining table": "table"}
LOCK = Lock()


@asynccontextmanager
async def lifespan(app: FastAPI):
    import torch

    torch.set_num_threads(max(1, min(8, int(os.getenv("MOVELOGIC_TORCH_THREADS", "2")))))
    app.state.model = RFDETRSegNano(device="cpu")
    yield


app = FastAPI(lifespan=lifespan)


@app.get("/health")
def health():
    return {"status": "ready"}


@app.post("/infer")
def infer(photos: list[UploadFile] = File(...)):
    if not 1 <= len(photos) <= 3:
        raise HTTPException(422, "expected 1–3 images")
    if not LOCK.acquire(blocking=False):
        raise HTTPException(429, "worker busy")
    observations = []
    try:
        for photo_index, upload in enumerate(photos):
            raw = upload.file.read(LIMIT + 1)
            if not raw or len(raw) > LIMIT:
                raise HTTPException(413, "image size")
            try:
                with Image.open(BytesIO(raw), formats=["JPEG", "PNG", "WEBP"]) as source:
                    if source.width * source.height > Image.MAX_IMAGE_PIXELS:
                        raise HTTPException(413, "image dimensions")
                    image = ImageOps.exif_transpose(source).convert("RGB")
                image.thumbnail((1568, 1568))
            except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as error:
                raise HTTPException(422, "unsupported or malformed image") from error

            model = app.state.model
            result = model.predict(image, threshold=0.40)
            labels = result.data.get("class_name")
            for index, (coords, class_id, score) in enumerate(zip(result.xyxy, result.class_id, result.confidence, strict=True)):
                category_name = str(labels[index]) if labels is not None else model.class_names[int(class_id)]
                category = CATEGORIES.get(category_name)
                if category is None:
                    continue
                x0, y0, x1, y1 = coords
                normalized = [max(0.0, min(1.0, float(value / side)))
                              for value, side in zip((x0, y0, x1, y1), (image.width, image.height) * 2, strict=True)]
                if not (normalized[0] < normalized[2] and normalized[1] < normalized[3]):
                    continue
                observations.append({
                    "photo_index": photo_index,
                    "category": category,
                    "confidence": float(score),
                    "bbox": dict(zip(("x_min", "y_min", "x_max", "y_max"), normalized, strict=True)),
                })
    finally:
        LOCK.release()
    return {"schema_version": 1, "observations": sorted(observations, key=lambda row: -row["confidence"])[:80]}
