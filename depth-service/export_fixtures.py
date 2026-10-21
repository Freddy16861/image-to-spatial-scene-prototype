"""Turn photographs into regression fixtures, one depth map per model.

    .venv/Scripts/python export_fixtures.py                       # all photos, all models
    .venv/Scripts/python export_fixtures.py --models moge2 depth-pro
    .venv/Scripts/python export_fixtures.py --photos octopus cat --force

For each photo in verification/photos/ this writes

    verification/fixtures/<slug>/
      photo.png              RGBA at the app's working resolution (default 1024)
      depth-<model>.f32      Float32 disparity, same contract as the app export
      meta.json              size, note, source/licence, per-model timing + extras

verification/lib/fixtures.mjs expands each depth-<model>.f32 into its own
fixture name `<slug>@<model>`, so visual-regression.mjs runs the exact same
pipeline once per model and the only thing that differs is the depth.

Models run one at a time over every photo and are unloaded in between: 12 GB
holds any single model with room to spare, not all of them at once.
"""

import argparse
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

from depth_service.models import MODELS, estimate, unload, working_size

ROOT = Path(__file__).resolve().parent.parent
PHOTOS = ROOT / "verification" / "photos"
FIXTURES = ROOT / "verification" / "fixtures"


def load_photo(path: Path, max_side: int) -> Image.Image:
    image = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
    size = working_size(image.width, image.height, max_side)
    return image.resize(size, Image.LANCZOS) if size != image.size else image


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("--models", nargs="*", default=list(MODELS))
    parser.add_argument("--photos", nargs="*", default=None, help="slugs; default all in verification/photos")
    parser.add_argument("--max-side", type=int, default=1024, help="app quality preset: 512 / 768 / 1024")
    parser.add_argument("--force", action="store_true", help="recompute depth files that already exist")
    args = parser.parse_args()

    sources = json.loads((PHOTOS / "SOURCES.json").read_text("utf-8")) if (PHOTOS / "SOURCES.json").exists() else {}
    paths = sorted(p for p in PHOTOS.iterdir() if p.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"})
    if args.photos:
        paths = [p for p in paths if p.stem in args.photos]
    if not paths:
        sys.exit(f"没有照片：先运行 fetch_benchmark_photos.py，或把照片放进 {PHOTOS}")

    # Photo + meta first, so every model writes into an already-valid fixture.
    images = {}
    for path in paths:
        slug = path.stem
        image = load_photo(path, args.max_side)
        images[slug] = image
        folder = FIXTURES / slug
        folder.mkdir(parents=True, exist_ok=True)
        image.convert("RGBA").save(folder / "photo.png")
        meta_path = folder / "meta.json"
        meta = json.loads(meta_path.read_text("utf-8")) if meta_path.exists() else {}
        source = sources.get(slug, {})
        meta.update({
            "width": image.width,
            "height": image.height,
            "note": meta.get("note") or source.get("purpose", ""),
            "capturedWith": "depth-service/export_fixtures.py",
            "source": {k: source[k] for k in ("title", "page", "license", "artist") if k in source},
        })
        meta.setdefault("depth", {})
        meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", "utf-8")

    for key in args.models:
        spec = MODELS[key]
        print(f"\n== {spec.label}  ({spec.source}, {spec.license})")
        for slug, image in images.items():
            folder = FIXTURES / slug
            target = folder / f"depth-{key}.f32"
            meta_path = folder / "meta.json"
            meta = json.loads(meta_path.read_text("utf-8"))
            if target.exists() and not args.force and key in meta["depth"]:
                print(f"  skip  {slug}")
                continue
            result = estimate(key, image)
            assert result.disparity.shape == (image.height, image.width)
            result.disparity.astype("<f4").tofile(target)
            meta["depth"][key] = {"label": spec.label, "seconds": round(result.seconds, 3), **result.extras}
            meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", "utf-8")
            extra = "  ".join(f"{k}={v}" for k, v in result.extras.items())
            print(f"  ok    {slug:14s} {image.width}x{image.height}  {result.seconds * 1000:7.0f} ms  {extra}")
        unload(key)

    print(f"\nfixture 在 {FIXTURES}\n下一步：node verification/visual-regression.mjs")


if __name__ == "__main__":
    main()
