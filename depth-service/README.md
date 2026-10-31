# depth-service

本地 GPU 深度估计服务。图片不出本机（只绑定 `127.0.0.1`）。

| key | 模型 | 输出 | 许可 |
|---|---|---|---|
| `da2-small` | Depth Anything V2 Small | 相对逆深度 | Apache-2.0 |
| `da2-base` | Depth Anything V2 Base（应用当前默认） | 相对逆深度 | CC-BY-NC-4.0 |
| `moge2` | MoGe-2 ViT-L normal | 度量深度 + 内参 | MIT（以模型卡为准） |
| `depth-pro` | Apple Depth Pro | 度量深度 + 焦距 | Apple 研究许可，非商用 |

另有 **SHARP**（Apple，单图 → 3D 高斯）：`export_splats.py` 为每个 fixture 生成 `verification/splats/<图>.ply`（约 62MB）+ `.json`。权重 2.6GB，首次运行自动下载；**仅限非商用研究**。

所有模型的输出统一成应用的深度契约：Float32、H×W、行优先、**越大越近**、min-max 归一到 [0,1]。度量模型取 `1/Z`，天空/无效像素记 0。度量尺度和估计出的 FOV 放在 `extras` 里，暂未被管线使用。

## 安装

需要 NVIDIA 显卡（RTX 50 系要 CUDA 12.8+ 的 torch；这里用 cu130）和 [uv](https://docs.astral.sh/uv/)。

```bash
cd depth-service
uv sync
```

首次推理时从 Hugging Face 下载权重（Small ~100MB、Base ~400MB、MoGe-2 ~1.3GB、Depth Pro ~1.9GB），之后走本地缓存。

## 深度模型对比（真实照片基准）

```bash
cd depth-service
.venv/Scripts/python fetch_benchmark_photos.py     # 13 张 Commons 优质图 → verification/photos/
.venv/Scripts/python export_fixtures.py            # 每张图 × 每个模型 → verification/fixtures/<图>/depth-<模型>.f32
cd ..
node verification/visual-regression.mjs            # 同一条管线跑 <图>@<模型>
node verification/compare-depth-models.mjs         # 汇总表 + verification/outputs/depth-comparison.html
```

`export_splats.py` 支持 `--photos`、`--force`、`--min-opacity`（默认 0.01）。

`export_fixtures.py` 支持 `--models moge2 depth-pro`、`--photos cat octopus`、`--max-side 768`、`--force`。
`visual-regression.mjs` 支持 `octopus`（该图全部模型）、`@moge2`（该模型全部图）、`octopus@moge2`。

照片来源与许可见 `verification/photos/SOURCES.json`（CC BY / BY-SA 需署名）。

## HTTP 服务

由根目录 `start-server.bat` 和前端一起启动，也可以单独运行：

```bash
.venv/Scripts/python -m uvicorn depth_service.server:app --host 127.0.0.1 --port 8767
```

```text
GET  /health                 设备与已加载模型
GET  /models                 可用模型
POST /depth?model=moge2      multipart 字段 image（已缩放到工作分辨率）
     → application/octet-stream，Float32 视差，H*W
       响应头 X-Width X-Height X-Seconds X-Model X-Extras(JSON)
POST /splat                  multipart 字段 image（已缩放到工作分辨率）
     → application/octet-stream，二进制 3DGS PLY（OpenCV 坐标：x 右 y 下 z 前）
       响应头 X-Splat(JSON)：fovYDegrees fovEstimated count seconds fovSeconds depthPercentiles …
```

`/splat` 是应用的主路径：先用 MoGe-2 估计 FOV（夹到 35–75°，与 LDI 回退一致），再跑 SHARP。服务启动时在后台线程预热两个模型（冷启动首个请求实测 31 秒，预热后约 5 秒），`/health` 的 `warmup` 字段报告进度；没有 CUDA 时 `splat: false`，应用据此回退 LDI。每次请求后释放 PyTorch 显存缓存——不释放时一次请求后占用 11.9 / 12.2GB，会挤占同一块 GPU 上浏览器渲染高斯所需的显存。

响应体与 `depth.f32` fixture 逐字节同格式。模型按需加载、常驻显存；12GB 放得下任意一个，四个同时加载会吃紧。
