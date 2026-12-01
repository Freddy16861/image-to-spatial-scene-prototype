"""Fredepth research GPU worker. Deploy separately from FreMover."""
from pathlib import Path
import modal

app = modal.App("fredepth-gpu")
root = Path(__file__).resolve().parents[2] if modal.is_local() else Path("/opt/fredepth")

def download_weights():
    import torch
    from huggingface_hub import hf_hub_download
    hf_hub_download("Ruicheng/moge-2-vitl-normal", "model.pt")
    torch.hub.load_state_dict_from_url(
        "https://ml-site.cdn-apple.com/models/sharp/sharp_2572gikvuh.pt", progress=False)

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("git", "libgl1", "libglib2.0-0")
    .pip_install("torch==2.8.0", "torchvision==0.23.0", index_url="https://download.pytorch.org/whl/cu128")
    .pip_install("transformers==4.57.1", "accelerate", "numpy", "pillow", "huggingface_hub",
                 "git+https://github.com/microsoft/MoGe.git@74fbce054ebed49800de42d0ad0e83495065719a",
                 "git+https://github.com/apple/ml-sharp.git@aed6527499ef91cba3b54c18d49a870f25947190")
    .run_commands("python -c \"from huggingface_hub import hf_hub_download; hf_hub_download('Ruicheng/moge-2-vitl-normal', 'model.pt')\"",
                  "python -c \"import torch; torch.hub.load_state_dict_from_url('https://ml-site.cdn-apple.com/models/sharp/sharp_2572gikvuh.pt', progress=False)\"")
    .env({"PYTHONPATH": "/opt/fredepth", "HF_HUB_DISABLE_TELEMETRY": "1"})

)

if modal.is_local():
    image = image.add_local_dir(root / "depth-service" / "depth_service", "/opt/fredepth/depth_service")

@app.cls(image=image, gpu="L4", cpu=4, memory=16384, max_containers=1,
         min_containers=0, scaledown_window=60, timeout=300)
class FredepthGpu:
    @modal.enter()
    def load(self):
        import numpy as np
        from PIL import Image
        from depth_service.models import estimate
        from depth_service import sharp
        dummy = Image.new("RGB", (768, 512), (128, 128, 128))
        estimate("moge2", dummy)
        sharp.predict(np.asarray(dummy), sharp.FOV_DEFAULT)

    @modal.method()
    def predict(self, photo: bytes):
        import io
        import time
        import numpy as np
        import torch
        from PIL import Image, ImageOps
        from depth_service.models import estimate
        from depth_service import sharp
        started = time.perf_counter()
        with Image.open(io.BytesIO(photo)) as raw:
            if raw.width * raw.height > 16_000_000:
                raise ValueError("Image exceeds pixel limit")
            picture = ImageOps.exif_transpose(raw).convert("RGB")
        picture.thumbnail((1024, 1024))
        fov = estimate("moge2", picture)
        estimated = fov.extras.get("fovYDegrees")
        result = sharp.predict(np.asarray(picture), sharp.clamp_fov(estimated))
        return {"ply": result.ply, "info": {
            "width": picture.width, "height": picture.height,
            "fovYDegrees": round(result.fov_y, 3), "fovEstimated": estimated,
            "fovSource": "MoGe-2" if estimated else "default",
            "fovSeconds": round(fov.seconds, 3), "seconds": round(result.seconds, 3),
            "count": result.count, "bytes": len(result.ply),
            "depthPercentiles": result.depth_percentiles,
            "gpu": torch.cuda.get_device_name(0),
            "totalSeconds": round(time.perf_counter() - started, 3)}}
