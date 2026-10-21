"""Depth model adapters.

Every adapter takes an RGB PIL image ALREADY at the app's working resolution
and returns a float32 disparity map of exactly that size, with the same
contract as the browser estimator's output (src/depth/DepthAnythingEstimator.js):

    larger = nearer, min-max normalised to [0, 1], row major, H x W

That contract is what verification/fixtures/*/depth*.f32 stores and what
prepareDepth() expects, so a fixture captured here and one exported from the
app are interchangeable.

Relative vs metric models
-------------------------
Depth Anything V2 already predicts relative inverse depth, so it is used as is.
MoGe-2 and Depth Pro predict metric depth Z in metres; disparity is 1/Z. Pixels
a model marks invalid or infinitely far (sky) get disparity 0. The min-max
normalisation then throws away the metric scale — on purpose for this
comparison, because prepareDepth() percentile-normalises anyway and the point is
to compare the SHAPE of each model's answer under one pipeline. The metric scale
and the estimated field of view are returned in `extras` so a later pipeline can
use them instead of guessing.
"""

from __future__ import annotations

import math
import os
import threading
import time
from dataclasses import dataclass, field
from typing import Callable

import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

DEVICE = "cuda" if torch.cuda.is_available() else "cpu"


@dataclass
class DepthResult:
    disparity: np.ndarray  # float32, H x W, [0, 1], larger = nearer
    model: str
    seconds: float
    extras: dict = field(default_factory=dict)


@dataclass
class ModelSpec:
    key: str
    label: str
    source: str  # Hugging Face repo
    license: str
    loader: Callable[[], Callable[[Image.Image], tuple[np.ndarray, dict]]]


def _normalise(disparity: np.ndarray) -> np.ndarray:
    finite = np.isfinite(disparity)
    if not finite.any():
        return np.zeros_like(disparity, dtype=np.float32)
    lo = float(disparity[finite].min())
    hi = float(disparity[finite].max())
    out = (disparity - lo) / max(hi - lo, 1e-4)
    out[~finite] = 0.0
    return np.clip(out, 0.0, 1.0).astype(np.float32)


def _resize(tensor: torch.Tensor, height: int, width: int) -> torch.Tensor:
    """Bilinear, like the browser path. Nearest leaves staircases on every
    silhouette that the edge-cut gradient detector reads as real structure."""
    t = tensor.float()
    while t.dim() < 4:
        t = t.unsqueeze(0)
    return F.interpolate(t, size=(height, width), mode="bilinear", align_corners=False)[0, 0]


def _metric_to_disparity(depth: np.ndarray, valid: np.ndarray | None = None) -> np.ndarray:
    depth = depth.astype(np.float64)
    ok = np.isfinite(depth) & (depth > 0)
    if valid is not None:
        ok &= valid
    disparity = np.zeros_like(depth)
    disparity[ok] = 1.0 / depth[ok]
    return disparity


# ---------------------------------------------------------------------------
# Depth Anything V2 (relative inverse depth)
# ---------------------------------------------------------------------------
def _depth_anything(repo: str):
    def load():
        from transformers import AutoImageProcessor, AutoModelForDepthEstimation

        processor = AutoImageProcessor.from_pretrained(repo)
        model = AutoModelForDepthEstimation.from_pretrained(repo).to(DEVICE).eval()

        @torch.inference_mode()
        def run(image: Image.Image):
            inputs = processor(images=image, return_tensors="pt").to(DEVICE)
            predicted = model(**inputs).predicted_depth
            disparity = _resize(predicted, image.height, image.width).cpu().numpy()
            return disparity, {}

        return run

    return load


# ---------------------------------------------------------------------------
# MoGe-2 (metric point map + intrinsics)
# ---------------------------------------------------------------------------
def _moge2(repo: str):
    def load():
        from moge.model.v2 import MoGeModel

        model = MoGeModel.from_pretrained(repo).to(DEVICE).eval()

        @torch.inference_mode()
        def run(image: Image.Image):
            rgb = torch.from_numpy(np.asarray(image, dtype=np.float32) / 255.0).permute(2, 0, 1).to(DEVICE)
            output = model.infer(rgb)
            depth = output["depth"].float().cpu().numpy()
            mask = output["mask"].cpu().numpy().astype(bool) if "mask" in output else None
            extras = {}
            if "intrinsics" in output:
                # Normalised intrinsics: fy is in units of image height.
                fy = float(output["intrinsics"][1, 1])
                extras["fovYDegrees"] = round(float(np.degrees(2 * np.arctan(0.5 / fy))), 2)
            if mask is not None:
                extras["invalidFraction"] = round(float(1 - mask.mean()), 4)
            valid = depth[np.isfinite(depth) & (mask if mask is not None else True)]
            if valid.size:
                extras["metricDepthP5P95"] = [round(float(np.percentile(valid, 5)), 3),
                                              round(float(np.percentile(valid, 95)), 3)]
            return _metric_to_disparity(depth, mask), extras

        return run

    return load


# ---------------------------------------------------------------------------
# Depth Pro (metric depth + focal length)
# ---------------------------------------------------------------------------
def _depth_pro(repo: str):
    def load():
        from transformers import DepthProForDepthEstimation, DepthProImageProcessor

        processor = DepthProImageProcessor.from_pretrained(repo)
        model = DepthProForDepthEstimation.from_pretrained(repo, dtype=torch.float16).to(DEVICE).eval()

        @torch.inference_mode()
        def run(image: Image.Image):
            inputs = processor(images=image, return_tensors="pt").to(DEVICE, torch.float16)
            outputs = model(**inputs)
            post = processor.post_process_depth_estimation(outputs, target_sizes=[(image.height, image.width)])[0]
            depth = post["predicted_depth"].float().cpu().numpy()
            extras = {}
            if post.get("field_of_view") is not None:
                # Depth Pro reports the HORIZONTAL fov; convert to vertical to
                # match the app's `perspective` setting.
                fov_x = np.radians(float(post["field_of_view"]))
                fov_y = 2 * np.arctan(np.tan(fov_x / 2) * image.height / image.width)
                extras["fovYDegrees"] = round(float(np.degrees(fov_y)), 2)
            valid = depth[np.isfinite(depth) & (depth > 0)]
            if valid.size:
                extras["metricDepthP5P95"] = [round(float(np.percentile(valid, 5)), 3),
                                              round(float(np.percentile(valid, 95)), 3)]
            return _metric_to_disparity(depth), extras

        return run

    return load


MODELS: dict[str, ModelSpec] = {
    spec.key: spec
    for spec in [
        ModelSpec("da2-small", "Depth Anything V2 Small", "depth-anything/Depth-Anything-V2-Small-hf",
                  "Apache-2.0", _depth_anything("depth-anything/Depth-Anything-V2-Small-hf")),
        ModelSpec("da2-base", "Depth Anything V2 Base", "depth-anything/Depth-Anything-V2-Base-hf",
                  "CC-BY-NC-4.0", _depth_anything("depth-anything/Depth-Anything-V2-Base-hf")),
        ModelSpec("moge2", "MoGe-2 ViT-L (normal)", "Ruicheng/moge-2-vitl-normal",
                  "MIT (check model card)", _moge2("Ruicheng/moge-2-vitl-normal")),
        ModelSpec("depth-pro", "Depth Pro", "apple/DepthPro-hf",
                  "Apple ML Research (non-commercial)", _depth_pro("apple/DepthPro-hf")),
    ]
}

_loaded: dict[str, Callable] = {}
_lock = threading.Lock()  # one GPU, one model call at a time


def estimate(key: str, image: Image.Image) -> DepthResult:
    if key not in MODELS:
        raise KeyError(f"unknown model {key!r}; available: {', '.join(MODELS)}")
    with _lock:
        if key not in _loaded:
            _loaded[key] = MODELS[key].loader()
            # Untimed warm-up: the first call pays for cuDNN autotuning and
            # lazy CUDA init, which would otherwise land on whichever photo
            # happens to be first and make per-model timings incomparable.
            _loaded[key](image.convert("RGB"))
        start = time.perf_counter()
        disparity, extras = _loaded[key](image.convert("RGB"))
        if DEVICE == "cuda":
            torch.cuda.synchronize()
        seconds = time.perf_counter() - start
    return DepthResult(_normalise(disparity), key, seconds, extras)


def unload(key: str | None = None) -> None:
    """Free VRAM. 12 GB holds any one of these comfortably, not all four."""
    with _lock:
        for k in [key] if key else list(_loaded):
            _loaded.pop(k, None)
        if DEVICE == "cuda":
            torch.cuda.empty_cache()


def working_size(width: int, height: int, max_side: int) -> tuple[int, int]:
    """Same rounding as src/depth/resizeImageToCanvas.js."""
    scale = min(1.0, max_side / max(width, height))
    # Math.round, not Python's banker's rounding: x.5 must go up.
    return max(1, math.floor(width * scale + 0.5)), max(1, math.floor(height * scale + 0.5))
