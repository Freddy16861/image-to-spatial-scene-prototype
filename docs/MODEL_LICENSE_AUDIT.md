# Model And License Audit

## Status

```text
pending-validation
```

## Code License

This local prototype does not declare a redistribution license. Treat it as personal project code unless the owner chooses a license later.

## Dependencies

| Item | Use | License Notes | Commercial Use |
|---|---|---|---|
| Three.js | WebGL rendering, points, OrbitControls | MIT license in npm package | Generally yes, keep license notice |
| Vite | Development server and build | MIT license in npm package | Generally yes, keep license notice |
| lil-gui | Control panel | MIT license in npm package | Generally yes, keep license notice |

## Depth Model

| Item | Current Use | Source | License Conclusion |
|---|---|---|---|
| Depth Anything V2 Small | Integrated through `onnx-community/depth-anything-v2-small` | Hugging Face model page marks license as Apache-2.0 | Current Small ONNX model route is acceptable for continued prototype validation; keep attribution and license notes |
| Transformers.js | Browser model loading and inference | `@huggingface/transformers` package, Apache-2.0 | Generally yes, keep license notice |
| ONNX Runtime Web | Runtime dependency bundled through Transformers.js | `onnxruntime-web` dependency | Generally yes, keep license notice |

## Inpainting Models

| Item | Current Use | Source | License Conclusion |
|---|---|---|---|
| MI-GAN pipeline v2 ONNX | Optional LDI hole inpainting via WASM | `https://huggingface.co/andraniksargsyan/migan/resolve/main/migan_pipeline_v2.onnx` | **Unknown / unresolved.** Hugging Face API has no license tag, and upstream `README.md` / `LICENSE` raw URLs returned 404 during validation. Keep status `pending-validation`; do not assume commercial redistribution rights. |
| LaMa FP32 ONNX | Optional/manual inpainting tier | Local `public/models/lama_fp32.onnx` | Existing local model; keep as pending-validation unless exact upstream source and license are documented. |

## Current Depth Method

The fallback depth method is custom browser-local heuristic code in `src/depth/HeuristicDepthEstimator.js`. It does not use model weights, does not call a remote service, and does not upload images.

The real model mode uses `src/depth/DepthAnythingEstimator.js`, which loads:

```text
onnx-community/depth-anything-v2-small
dtype: q4f16
device: webgpu first, default wasm fallback
```

This project does not vendor the Hugging Face model files into the repository. The browser downloads them into its cache during first use.

## Sample Images

Built-in samples are procedurally drawn at runtime in `src/depth/createSyntheticSamples.js`. They are not copied from third-party images.

## Shader Noise

The shader uses a compact custom hash/value-noise implementation written for this prototype. It does not copy a third-party noise library.

## Conclusion

The current prototype can continue as an internal/public code experiment from a dependency-license perspective. If model files are later vendored or redistributed, record the exact model commit, file names, and NOTICE requirements.
