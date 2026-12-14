# Fredepth

**Upload one photo and get a believable 3D parallax scene.** Inference runs on your own machine, so the photo never leaves it.

[中文说明](README.zh-CN.md)

Fredepth picks one of two render paths automatically:

```text
Main path (NVIDIA GPU + local GPU service)
photo -> local service: MoGe-2 estimates FOV -> SHARP single-image 3D Gaussians -> Spark renders in the browser -> camera presets / loop recording

Fallback (no GPU service, or SHARP failed)
photo -> Depth Anything in the browser -> depth conditioning -> N-layer LDI + hole filling -> perspective unprojection -> camera presets / loop recording
```

Both paths share one camera rig (`ParallaxRig`), the camera presets and loop recording. The fallback is never silent: the HUD shows which renderer is active and the status bar says why SHARP wasn't used.

## Run

First-time setup:

```bash
npm install
cd depth-service && uv sync
```

Then double-click `start-server.bat`. It starts the front end (Vite, <http://127.0.0.1:5180/>) and the local GPU service (<http://127.0.0.1:8767/>, proxied at `/gpu`), and opens the browser when both are ready. `stop-server.bat` stops only the processes it started. Logs are in `.local-server/`.

- The GPU service warms up MoGe-2 and SHARP in the background (about 30 seconds, about 5 GB of VRAM), then each photo takes about 5 to 7 seconds. SHARP weights (2.6 GB) download on first run.
- `npm run dev` alone also works: with no GPU service it falls back to the browser LDI path.
- Advanced settings > Render mode can force SHARP or LDI.
- `compare.html` shows the LDI pipeline and SHARP side by side with one shared camera.

## Controls

Depth strength, perspective FOV, motion mode (auto sway, follow mouse, drag), motion amplitude and speed, edge cut threshold, occlusion fill width, depth smoothing, working resolution (512, 768 or 1024 px), background-layer only, and a depth-map view.

The UI is in English (default), Simplified Chinese, Japanese, Korean, Spanish, French, German and Arabic (right-to-left), and switches without losing the current scene.

## Layout

```text
src/app/          app orchestration and two-stage loading
src/camera/       ParallaxRig camera motion
src/depth/        Depth Anything estimator, heuristic preview depth, depth conditioning, layer building
src/scene/        LDI scene and geometry with depth-break cutting
src/shaders/      perspective unprojection
src/i18n/         UI languages
depth-service/    local GPU service (MoGe-2 + SHARP)
verification/     pipeline and visual regression checks
docs/             architecture, model comparisons, license audit
legacy/           v1 point cloud and scatter versions, archive only
```

## Verification

```bash
node verification/verify-pipeline.mjs
node verification/visual-regression.mjs
node verification/compare-depth-models.mjs
node verification/capture-ldi-vs-sharp.mjs
```

## Known limits

- Occlusion fill pushes colour outward; it is not an inpainting model, so large camera moves show smearing.
- Depth is relative, not metric, so depth strength is a look, not a real scale.
- The project status is still `pending-validation`.

## License

Fredepth's own code is [MIT](LICENSE).

Models and data keep their own licenses (see `docs/MODEL_LICENSE_AUDIT.md`):

- **SHARP and Depth Pro weights are under Apple's research license, non-commercial only.** For commercial use, lock the render mode to LDI with Depth Anything V2 Small (Apache-2.0).
- The sample photos in `public/samples/` are from Wikimedia Commons under CC BY / BY-SA. Their authors and licenses are listed in `src/config/samples.js` and shown with each thumbnail.
