# MI-GAN ONNX Model Info

Status: `pending-validation`

## Source

- Model file: `migan_pipeline_v2.onnx`
- Official URL: `https://huggingface.co/andraniksargsyan/migan/resolve/main/migan_pipeline_v2.onnx`
- Hugging Face repo: `andraniksargsyan/migan`
- Repo SHA from Hugging Face API: `1538c135034b8cfe7a8472f34d09c8a5a45b17a7`
- Last modified from Hugging Face API: `2023-11-25T21:04:59.000Z`

## File Integrity

- Local path: `public/models/mi-gan/migan_pipeline_v2.onnx`
- Size: `28,079,181` bytes (`26.78 MiB`)
- SHA-256: `6f1f3530a1a2324b19752018ce756088b07973cda8d7d890034ace5c8a48c40b`
- First bytes decode as ONNX protobuf metadata (`pytorch`, graph node names), not HTML and not a Git LFS pointer.

## Static ONNX Contract

Static precheck command:

```bash
python verification/check-onnx-webgpu.py public/models/mi-gan/migan_pipeline_v2.onnx
```

- Opset: `ai.onnx` 17
- Node count: `1218`
- Input `image`: `UINT8`, shape `[batch_size, 3, height, width]`
- Input `mask`: `UINT8`, shape `[batch_size, 1, height, width]`
- Output `result`: `UINT8`, shape `[batch, 3, height, width]`
- Layout: `NCHW`, not `NHWC`
- Dynamic input/output dims: `9`
- Static WebGPU conclusion: `FAIL`
- Static WebGPU blockers: `NonZero x2`, `Round x2`
- Risky ops also present: `Add`, `Resize`, `Pad`, `ScatterND`

Static operator pass is not a real WebGPU pass; in this case the static result already fails WebGPU coverage.

## Real Runtime Validation

Validation fixtures are saved under `verification/outputs/mi-gan/`.

Validated successful command:

```bash
node verification/verify-lama-onnx.mjs public/models/mi-gan/migan_pipeline_v2.onnx public/samples/supermarket.jpg verification/outputs/mi-gan/mask-small.png --ep wasm --uint8 --mask-known --out verification/outputs/mi-gan/migan-wasm-small.png
```

Successful WASM observations:

- Runtime: `onnxruntime-web`
- Requested EP: `wasm`
- Actual EP: `wasm`
- Output: `[1, 3, 512, 512]`, `uint8`, range `0..255`
- NaN/Inf: `0`
- Constant output: `false`
- All-zero output: `false`
- Composite outside changed pixels: `0`
- Small mask inference: about `1960ms`
- Medium mask inference: about `2927ms`

Contract confirmed for frontend adapter:

- `image`: `uint8 NCHW [1,3,512,512]`
- `mask`: `uint8 NCHW [1,1,512,512]`
- Mask polarity: `255 = known`, `0 = hole`
- `result`: `uint8 NCHW [1,3,512,512]`
- Composite rule: apply model output only inside the hole mask; preserve known pixels from the original layer.

Negative checks:

- `--nhwc` fails with dimension mismatch: input index 1 expected `3`, got `512`.
- Opposite mask polarity runs but mostly preserves/reuses original hole pixels, so it is not a valid inpainting contract.
- `--ep webgpu` did not create a backend in Node; static precheck also fails WebGPU due unsupported ops. Do not report MI-GAN as WebGPU-backed.

## License

The Hugging Face API response has no `license` tag, and `README.md` / `LICENSE` raw URLs returned 404 at validation time. Treat this model as license-unknown until the upstream repository provides a license or the owner obtains explicit permission.
