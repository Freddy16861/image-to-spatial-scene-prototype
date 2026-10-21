"""Local GPU depth service.

    .venv/Scripts/python -m uvicorn depth_service.server:app --host 127.0.0.1 --port 8765

Binds to 127.0.0.1 only: photographs never leave this machine, which is the
same promise the browser-only pipeline made.

    GET  /health                  device + loaded models
    GET  /models                  available model keys, labels, licences
    POST /depth?model=moge2       multipart `image` (already at working resolution)
         -> application/octet-stream, Float32 little-endian disparity, H*W
            headers X-Width, X-Height, X-Seconds, X-Model, X-Extras (JSON)
    POST /splat                   multipart `image` (already at working resolution)
         -> application/octet-stream, binary 3DGS PLY (OpenCV axes)
            header X-Splat (JSON): fovYDegrees, fovSource, count, seconds,
            fovSeconds, depthPercentiles, width, height

/depth's body is byte-for-byte the depth.f32 fixture format, so it can go
straight to prepareDepth() and the 导出诊断包 button keeps working.
"""

import io
import json
import threading
from contextlib import asynccontextmanager

import numpy as np
import torch
from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from PIL import Image, ImageOps

from . import sharp
from .models import DEVICE, MODELS, _loaded, estimate

warmup = {"state": "pending", "error": None, "seconds": None}


def _warm():
    """Load MoGe-2 + SHARP and run one throwaway prediction in the background.
    Cold, the first /splat took 31 s (weights from disk + cuDNN autotune +
    SHARP's own warm-up pass); warm it takes ~5 s. Doing that at startup
    means the first photo a user uploads is not the one that pays."""
    import time

    started = time.perf_counter()
    warmup["state"] = "running"
    try:
        dummy = Image.new("RGB", (1024, 768), (128, 128, 128))
        estimate("moge2", dummy)
        sharp.predict(np.asarray(dummy), sharp.FOV_DEFAULT)
        warmup["state"] = "ready"
    except Exception as error:  # noqa: BLE001 — reported through /health, never fatal
        warmup["state"] = "failed"
        warmup["error"] = str(error)
    warmup["seconds"] = round(time.perf_counter() - started, 1)


@asynccontextmanager
async def lifespan(_app):
    if DEVICE == "cuda":
        threading.Thread(target=_warm, name="warmup", daemon=True).start()
    else:
        warmup["state"] = "skipped (no CUDA)"
    yield


app = FastAPI(title="image-to-spatial-scene depth service", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"http://(127\.0\.0\.1|localhost)(:\d+)?",
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
    expose_headers=["X-Width", "X-Height", "X-Seconds", "X-Model", "X-Extras", "X-Splat"],
)


@app.get("/health")
def health():
    return {
        "ok": True,
        "device": DEVICE,
        "gpu": torch.cuda.get_device_name(0) if DEVICE == "cuda" else None,
        "loaded": list(_loaded) + (["sharp"] if sharp._predictor is not None else []),
        # True only with CUDA: SHARP on CPU takes minutes, which is not a
        # usable main path — the app falls back to LDI instead.
        "splat": DEVICE == "cuda",
        "warmup": warmup,
    }


@app.get("/models")
def models():
    return [{"key": s.key, "label": s.label, "source": s.source, "license": s.license} for s in MODELS.values()]


async def _decode(image: UploadFile) -> Image.Image:
    try:
        return ImageOps.exif_transpose(Image.open(io.BytesIO(await image.read()))).convert("RGB")
    except Exception as error:  # noqa: BLE001 — any decode failure is the client's input
        raise HTTPException(400, f"cannot decode image: {error}") from error


@app.post("/depth")
async def depth(image: UploadFile = File(...), model: str = Query("moge2")):
    if model not in MODELS:
        raise HTTPException(400, f"unknown model {model!r}; available: {', '.join(MODELS)}")
    picture = await _decode(image)

    result = estimate(model, picture)
    return Response(
        content=result.disparity.astype("<f4").tobytes(),
        media_type="application/octet-stream",
        headers={
            "X-Width": str(picture.width),
            "X-Height": str(picture.height),
            "X-Seconds": f"{result.seconds:.3f}",
            "X-Model": model,
            "X-Extras": json.dumps(result.extras),
        },
    )


@app.post("/splat")
def splat(image: UploadFile = File(...)):
    # Plain `def`: FastAPI runs it in a worker thread, so /health stays
    # responsive while a ~5 s GPU job is running.
    try:
        picture = ImageOps.exif_transpose(Image.open(image.file)).convert("RGB")
    except Exception as error:  # noqa: BLE001 — any decode failure is the client's input
        raise HTTPException(400, f"cannot decode image: {error}") from error
    fov = estimate("moge2", picture)
    estimated = fov.extras.get("fovYDegrees")
    result = sharp.predict(np.asarray(picture), sharp.clamp_fov(estimated))
    info = {
        "width": picture.width,
        "height": picture.height,
        "fovYDegrees": round(result.fov_y, 3),
        "fovEstimated": estimated,
        "fovSource": "MoGe-2" if estimated else "default",
        "fovSeconds": round(fov.seconds, 3),
        "seconds": round(result.seconds, 3),
        "count": result.count,
        "bytes": len(result.ply),
        "depthPercentiles": result.depth_percentiles,
    }
    return Response(content=result.ply, media_type="application/octet-stream",
                    headers={"X-Splat": json.dumps(info)})
