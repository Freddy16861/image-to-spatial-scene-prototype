"""SHARP single-image 3D Gaussian splats (Apple ml-sharp).

Shared by the HTTP service (/splat) and the offline exporter
(export_splats.py), so the app and the comparison fixtures come out of the
same code.

Field of view: SHARP needs a focal length and the browser has no EXIF to give
it. The service estimates one with MoGe-2 and clamps it to the LDI pipeline's
legal range [FOV_MIN, FOV_MAX] = [35, 75] (src/config/parallaxBudget.js), so a
fallback to LDI on the same photo keeps the same camera.

Output: a minimal binary 3DGS PLY (vertex element only, OpenCV axes: x right,
y down, z forward, camera at origin). SHARP's own extra PLY elements are left
out because some browser loaders reject unknown elements; the metadata travels
separately.

Licence: SHARP weights are Apple ML Research, non-commercial research only.
"""

from __future__ import annotations

import io
import math
import time
from dataclasses import dataclass

import numpy as np
import torch

from .models import DEVICE, _lock

FOV_MIN, FOV_MAX, FOV_DEFAULT = 35.0, 75.0, 58.0
MODEL_URL = "https://ml-site.cdn-apple.com/models/sharp/sharp_2572gikvuh.pt"
PLY_FIELDS = ["x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity",
              "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"]

_predictor = None


@dataclass
class SplatResult:
    ply: bytes
    count: int
    dropped: int
    seconds: float
    fov_y: float
    depth_percentiles: dict


def clamp_fov(estimated: float | None) -> float:
    return min(FOV_MAX, max(FOV_MIN, estimated)) if estimated else FOV_DEFAULT


def _load():
    global _predictor
    if _predictor is None:
        from sharp.models import PredictorParams, create_predictor

        state = torch.hub.load_state_dict_from_url(MODEL_URL, progress=True)
        predictor = create_predictor(PredictorParams())
        predictor.load_state_dict(state)
        _predictor = predictor.eval().to(DEVICE)
    return _predictor


def predict(image: np.ndarray, fov_y: float, min_opacity: float = 0.01) -> SplatResult:
    """image: H x W x 3 uint8 RGB at the app's working resolution."""
    from sharp.cli.predict import predict_image

    height = image.shape[0]
    f_px = 0.5 * height / math.tan(math.radians(fov_y) / 2)
    with _lock:
        fresh = _predictor is None
        predictor = _load()
        if fresh:
            predict_image(predictor, image, f_px, torch.device(DEVICE))  # untimed warm-up
        start = time.perf_counter()
        gaussians = predict_image(predictor, image, f_px, torch.device(DEVICE))
        if DEVICE == "cuda":
            torch.cuda.synchronize()
        seconds = time.perf_counter() - start
        ply, stats = to_ply(gaussians, min_opacity)
        del gaussians
        if DEVICE == "cuda":
            # Without this PyTorch keeps ~8 GB of SHARP activations cached
            # (measured 11.9 / 12.2 GB in use after one request), and the
            # browser rendering the result on the same GPU is left with nothing.
            torch.cuda.empty_cache()
    return SplatResult(ply, stats["count"], stats["dropped"], seconds, fov_y, stats["depthPercentiles"])


def to_ply(gaussians, min_opacity: float) -> tuple[bytes, dict]:
    """Binary little-endian 3DGS PLY. Same attribute encoding as
    sharp.utils.gaussians.save_ply: sRGB colour as SH DC, logit opacity, log
    scale. Gaussians below `min_opacity` are dropped to keep files smaller."""
    from sharp.utils import color_space as cs_utils

    xyz = gaussians.mean_vectors.flatten(0, 1).float()
    scales = gaussians.singular_values.flatten(0, 1).float()
    quats = gaussians.quaternions.flatten(0, 1).float()
    colors = cs_utils.linearRGB2sRGB(gaussians.colors.flatten(0, 1).float())
    opacity = gaussians.opacities.flatten(0, 1).float().reshape(-1)

    keep = opacity >= min_opacity
    xyz, scales, quats, colors, opacity = xyz[keep], scales[keep], quats[keep], colors[keep], opacity[keep]

    c0 = 0.28209479177387814
    clamped = opacity.clamp(1e-6, 1 - 1e-6)
    logit = torch.log(clamped / (1 - clamped))
    data = torch.cat([xyz, (colors - 0.5) / c0, logit[:, None], torch.log(scales), quats], dim=1)
    data = data.cpu().numpy().astype("<f4")

    header = ("ply\nformat binary_little_endian 1.0\n" + f"element vertex {len(data)}\n"
              + "".join(f"property float {n}\n" for n in PLY_FIELDS) + "end_header\n")
    buffer = io.BytesIO()
    buffer.write(header.encode("ascii"))
    buffer.write(data.tobytes())

    z = xyz[:, 2]
    solid = z[opacity > 0.5] if (opacity > 0.5).any() else z
    solid = solid.cpu().numpy()
    return buffer.getvalue(), {
        "count": int(len(data)),
        "dropped": int((~keep).sum()),
        "depthPercentiles": {str(p): round(float(np.percentile(solid, p)), 4) for p in (1, 5, 50, 95, 99)},
    }


def unload() -> None:
    global _predictor
    with _lock:
        _predictor = None
        if DEVICE == "cuda":
            torch.cuda.empty_cache()
