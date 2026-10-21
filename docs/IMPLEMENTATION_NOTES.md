# Implementation Notes

## Status

```text
pending-validation
```

## Architecture

The runtime is split into:

- `src/app/createSpatialSceneApp.js`: application orchestration.
- `src/depth/`: sample generation, upload loading, image resizing, fallback depth.
- `src/pointcloud/`: point cloud geometry and object lifecycle.
- `src/shaders/`: vertex and fragment shaders.
- `src/ui/`: status panel and lil-gui.
- `src/interaction/`: pointer tracking.
- `src/performance/`: FPS and capability helpers.

## Depth To Point Cloud

The point-cloud back projection uses a simplified FOV camera model:

```text
X = (u - cx) * cameraZ / fx
Y = -(v - cy) * cameraZ / fy
Z = normalized depth
```

The source aspect ratio affects `fx`, so portrait and wide images do not collapse into the same shape.

## Shader Animation

Per-frame JavaScript updates uniforms only:

- `uTime`
- `uScatter`
- `uDepthScale`
- `uPointSize`
- `uNoiseStrength`
- `uNoiseFrequency`
- `uLocalForce`
- `uPointer`

Point movement happens in the vertex shader. Scatter combines random direction, depth-layer speed, local noise, Z separation, and time-varying flow.

## Textured Depth Mesh

Textured mesh mode is implemented in:

```text
src/mesh/TexturedDepthMesh.js
src/mesh/createDepthMeshGeometry.js
src/shaders/depthMeshVertex.glsl.js
src/shaders/depthMeshFragment.glsl.js
```

It uses the same `depthResult` as the point cloud:

- `depthResult.canvas` becomes a continuous `CanvasTexture`.
- `depthResult.depth` becomes a `DataTexture`.
- The vertex shader samples the depth texture and displaces Z.
- The fragment shader samples the original image texture, so Gather state preserves the image without point grain.

The mesh geometry is custom `BufferGeometry`. It creates a high-subdivision grid and skips triangles where local depth range exceeds `params.depthDiscontinuityThreshold`. This prevents large foreground/background depth jumps from being connected by stretched rubber-sheet triangles.

## Render Modes

The app supports:

```text
Textured Depth Mesh
Point Cloud
Mesh + Point Cloud Hybrid
```

Hybrid mode keeps the textured mesh visible at Gather. The point cloud layer uses shader opacity and stays invisible at `scatter = 0`; it gradually appears as Scatter increases.

## Resource Management

When a new sample or upload is loaded, previous point-cloud geometry/material and mesh geometry/material/textures are disposed before new render objects are created.

## Browser Verification

Verified locally on:

```text
http://127.0.0.1:5173/
```

Observed Medium preset:

```text
Resolution: 960 x 768
Point count / mesh triangles: about 299,880 points / 217,475-217,710 triangles
Generation time: about 199-221 ms for synthetic samples
FPS: about 19-30 in the in-app browser
Capability: WebGPU available / WebGL2 rendering
```

## Real Depth Mode

Real model mode is implemented in:

```text
src/depth/DepthAnythingEstimator.js
```

It uses:

```text
@huggingface/transformers
onnx-community/depth-anything-v2-small
dtype: q4f16
device: webgpu first
fallback: default pipeline
```

The first attempted default model path downloaded `onnx/model_quantized.onnx` slowly and stalled around 35% in the browser. The implementation was changed to prefer `model_q4f16.onnx`, which completed and produced real depth output.

The Codex in-app browser emitted unrelated Statsig network errors from its own shell. The local app build completed and the page rendered the WebGL scene.

## Dark Scene Readability Strategy

The scene uses layered dark colors instead of pure black. Particles keep original image colors with modest depth tinting. There is no Bloom pass in this prototype, so readability does not depend on overexposed glow.
