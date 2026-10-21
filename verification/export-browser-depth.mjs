// Adds the depth the APP actually computes as one more fixture variant.
//
//   node verification/export-browser-depth.mjs              # base q4f16 (the app's first choice)
//   node verification/export-browser-depth.mjs small q4f16
//
// The Python service runs Depth Anything V2 in fp32. The browser runs the
// onnx-community export through Transformers.js, preferring q4f16 on WebGPU
// (src/depth/DepthAnythingEstimator.js). If fp32 looks clean and the shipped
// quantised model does not, the depth defects this project spent eighteen
// rounds patching were partly a quantisation artefact — so the comparison
// needs the shipped variant next to the reference ones.
//
// Runs on the Node CPU backend: same weights and same dtype as the browser,
// different execution provider. Post-processing (bilinear upsample, min-max
// normalise) is copied from the estimator so the output contract matches.
//
// Writes verification/fixtures/<photo>/depth-web-<model>-<dtype>.f32.

import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { pipeline, RawImage } from '@huggingface/transformers'
import { FIXTURE_ROOT } from './lib/fixtures.mjs'

const [modelKey = 'base', dtype = 'q4f16'] = process.argv.slice(2)
const MODEL_IDS = {
  base: 'onnx-community/depth-anything-v2-base',
  small: 'onnx-community/depth-anything-v2-small'
}
const variant = `web-${modelKey}-${dtype}`

// ORT CPU's graph optimiser crashes on the q4f16 export (SimplifiedLayerNormFusion
// looks up a cast it inserted itself). Optimisation only fuses ops; it does not
// change the numbers, so turning it off keeps the comparison honest.
const estimator = await pipeline('depth-estimation', MODEL_IDS[modelKey], {
  dtype,
  session_options: { graphOptimizationLevel: 'disabled' }
})

for (const name of readdirSync(FIXTURE_ROOT).sort()) {
  const dir = join(FIXTURE_ROOT, name)
  const metaPath = join(dir, 'meta.json')
  if (!existsSync(metaPath) || !existsSync(join(dir, 'photo.png'))) continue
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
  if (meta.synthetic) continue

  const image = await RawImage.read(join(dir, 'photo.png'))
  const start = performance.now()
  const output = await estimator(image.rgb())
  const seconds = (performance.now() - start) / 1000
  const depth = tensorToDepth(output.predicted_depth, meta.width, meta.height)

  writeFileSync(join(dir, `depth-${variant}.f32`), Buffer.from(depth.buffer))
  meta.depth = meta.depth ?? {}
  meta.depth[variant] = {
    label: `DA-V2 ${modelKey === 'base' ? 'Base' : 'Small'} ${dtype}（浏览器同款 ONNX，Node CPU）`,
    seconds: Math.round(seconds * 1000) / 1000
  }
  writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`)
  console.log(`  ok  ${name.padEnd(14)} ${(seconds * 1000).toFixed(0).padStart(6)} ms`)
}

// --- copied from src/depth/DepthAnythingEstimator.js -----------------------
function tensorToDepth(tensor, width, height) {
  const dims = tensor.dims
  const sourceHeight = dims[dims.length - 2]
  const sourceWidth = dims[dims.length - 1]
  const normalized = normalizeDepth(tensor.data)
  const depth = new Float32Array(width * height)
  for (let y = 0; y < height; y += 1) {
    const sy = (y / Math.max(1, height - 1)) * (sourceHeight - 1)
    const y0 = Math.floor(sy)
    const y1 = Math.min(sourceHeight - 1, y0 + 1)
    const fy = sy - y0
    for (let x = 0; x < width; x += 1) {
      const sx = (x / Math.max(1, width - 1)) * (sourceWidth - 1)
      const x0 = Math.floor(sx)
      const x1 = Math.min(sourceWidth - 1, x0 + 1)
      const fx = sx - x0
      const top = normalized[y0 * sourceWidth + x0] * (1 - fx) + normalized[y0 * sourceWidth + x1] * fx
      const bottom = normalized[y1 * sourceWidth + x0] * (1 - fx) + normalized[y1 * sourceWidth + x1] * fx
      depth[y * width + x] = top * (1 - fy) + bottom * fy
    }
  }
  return depth
}

function normalizeDepth(values) {
  let min = Infinity
  let max = -Infinity
  for (const value of values) {
    if (!Number.isFinite(value)) continue
    min = Math.min(min, value)
    max = Math.max(max, value)
  }
  const range = Math.max(0.0001, max - min)
  const normalized = new Float32Array(values.length)
  for (let i = 0; i < values.length; i += 1) {
    normalized[i] = Math.min(1, Math.max(0, (values[i] - min) / range))
  }
  return normalized
}
