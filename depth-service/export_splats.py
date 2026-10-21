"""SHARP single-image 3D Gaussian splats for every fixture photo.

    .venv/Scripts/python export_splats.py
    .venv/Scripts/python export_splats.py --photos cat octopus --force

Input is verification/fixtures/<slug>/photo.png — the SAME working-resolution
pixels the LDI pipeline sees, so a comparison differs only in method.

Field of view: the MoGe-2 estimate recorded by export_fixtures.py, clamped to
[35, 75] — exactly what the /splat endpoint computes for an upload (see
depth_service/sharp.py). compare.html uses the same number for the LDI side.

Output, per photo, in verification/splats/:
    <slug>.ply    3DGS vertex element only, OpenCV axes (x right, y down, z forward)
    <slug>.json   fov, gaussian count, depth percentiles, timing

Licence: SHARP weights are Apple ML Research, non-commercial research only.
"""

import argparse
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

from depth_service.sharp import FOV_DEFAULT, clamp_fov, predict

ROOT = Path(__file__).resolve().parent.parent
FIXTURES = ROOT / "verification" / "fixtures"
OUT = ROOT / "verification" / "splats"


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("--photos", nargs="*", default=None)
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--min-opacity", type=float, default=0.01,
                        help="drop near-invisible gaussians to keep files browser-sized")
    args = parser.parse_args()

    OUT.mkdir(parents=True, exist_ok=True)
    slugs = sorted(p.name for p in FIXTURES.iterdir()
                   if (p / "photo.png").exists() and not json.loads((p / "meta.json").read_text("utf-8")).get("synthetic"))
    if args.photos:
        slugs = [s for s in slugs if s in args.photos]

    for slug in slugs:
        ply_path, info_path = OUT / f"{slug}.ply", OUT / f"{slug}.json"
        if ply_path.exists() and info_path.exists() and not args.force:
            print(f"  skip  {slug}")
            continue
        meta = json.loads((FIXTURES / slug / "meta.json").read_text("utf-8"))
        image = np.asarray(Image.open(FIXTURES / slug / "photo.png").convert("RGB"))
        height, width = image.shape[:2]
        estimated = meta.get("depth", {}).get("moge2", {}).get("fovYDegrees")

        result = predict(image, clamp_fov(estimated), args.min_opacity)
        ply_path.write_bytes(result.ply)
        info = {
            "slug": slug, "width": width, "height": height,
            "fovYDegrees": round(result.fov_y, 3),
            "fovSource": "moge2 (clamped 35-75)" if estimated else f"default {FOV_DEFAULT:g}",
            "fovEstimated": estimated,
            "fPx": round(0.5 * height / np.tan(np.radians(result.fov_y) / 2), 3),
            "seconds": round(result.seconds, 3), "minOpacity": args.min_opacity,
            "count": result.count, "dropped": result.dropped, "bytes": len(result.ply),
            "depthPercentiles": result.depth_percentiles,
            "axes": "OpenCV: x right, y down, z forward; camera at origin",
        }
        info_path.write_text(json.dumps(info, ensure_ascii=False, indent=2) + "\n", "utf-8")
        print(f"  ok    {slug:14s} {result.seconds * 1000:6.0f} ms  {result.count:>9,} gaussians  "
              f"{len(result.ply) / 1e6:6.1f} MB  fov {result.fov_y:.1f}°")

    print(f"\nsplats 在 {OUT}")


if __name__ == "__main__":
    main()
