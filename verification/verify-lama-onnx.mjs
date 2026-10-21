// Standalone ONNX inpainting validation harness.
//
// It was originally written for LaMa, but now intentionally accepts either
// LaMa-like or MI-GAN-like exports. The graph signature printed here is the
// source of truth; do not wire a model into src/inpaint/* until this script has
// run successfully on real image/mask pairs.
//
// Usage:
//   node verification/verify-lama-onnx.mjs <model.onnx> <image.png> <mask.png> [flags]
//
// Flags:
//   --ep wasm|webgpu|auto
//   --out <png>
//   --uint8
//   --nhwc
//   --mask-known   high mask tensor value means known region
//
// Visual mask convention for this harness: white pixels in mask.png are the
// hole to inpaint. If --mask-known is passed, the tensor is inverted for models
// such as MI-GAN that expect 255 = known and 0 = hole.

import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'

const [modelPath, imagePath, maskPath, ...rawFlags] = process.argv.slice(2)

if (!modelPath || !imagePath || !maskPath) {
  console.error('Usage: node verification/verify-lama-onnx.mjs <model.onnx> <image.png> <mask.png> [flags]')
  process.exit(1)
}

const options = parseFlags(rawFlags)
const { ort, runtime, requestedEp, actualEp } = await loadRuntime(options.ep)
const { PNG } = await importOrFail('pngjs', 'npm i pngjs')

const SIDE = 512

console.log(`\nruntime: ${runtime}`)
console.log(`requested EP: ${requestedEp}`)
console.log(`actual EP: ${actualEp}`)
console.log(`model: ${modelPath}`)

let session
const createStarted = performance.now()
try {
  session = await ort.InferenceSession.create(
    fs.readFileSync(modelPath),
    requestedEp === 'auto' ? {} : { executionProviders: [requestedEp] }
  )
} catch (error) {
  console.error(`session create failed for EP=${requestedEp}: ${error.message}`)
  process.exit(2)
}
console.log(`session create ms: ${Math.round(performance.now() - createStarted)}`)

console.log('\n--- graph signature from runtime ---')
console.log('  inputNames :', session.inputNames)
console.log('  outputNames:', session.outputNames)
const meta = Array.isArray(session.inputMetadata) ? session.inputMetadata : []
for (let i = 0; i < session.inputNames.length; i += 1) {
  console.log(`  input ${i} "${session.inputNames[i]}": ${describeMetadata(meta[i])}`)
}

const image = readPng(imagePath, PNG)
const mask = readPng(maskPath, PNG)
if (image.width !== mask.width || image.height !== mask.height) {
  console.error(`image/mask size mismatch: image ${image.width}x${image.height}, mask ${mask.width}x${mask.height}`)
  process.exit(1)
}

let holePixels = 0
for (let i = 0; i < mask.width * mask.height; i += 1) {
  if (mask.data[i * 4] > 127) holePixels += 1
}
console.log(`\ninput image: ${image.width}x${image.height}`)
console.log(`visual hole pixels: ${holePixels} (${((holePixels / (image.width * image.height)) * 100).toFixed(2)}%)`)
if (holePixels === 0) {
  console.error('mask has no white hole pixels; cannot validate inpainting.')
  process.exit(1)
}

const imageMeta = meta[0]
const imageType = imageMeta?.type ?? (options.uint8 ? 'uint8' : 'float32')
const maskType = meta[1]?.type ?? (options.uint8 ? 'uint8' : 'float32')
const imageDims = normalizedDims(imageMeta?.dims ?? imageMeta?.shape)
const nhwc = options.nhwc || (imageDims.length >= 4 && imageDims[3] === 3)
const isUint8 = /uint8/i.test(String(imageType))
const inputH = positiveDim(imageDims[nhwc ? 1 : 2]) ?? SIDE
const inputW = positiveDim(imageDims[nhwc ? 2 : 3]) ?? SIDE
const plane = inputH * inputW

console.log('\n--- feed contract ---')
console.log(`  image dtype: ${isUint8 ? 'uint8 [0,255]' : 'float32 [0,1]'}`)
console.log(`  layout: ${nhwc ? 'NHWC' : 'NCHW'}`)
console.log(`  tensor size: ${inputW}x${inputH}`)
console.log(`  mask tensor polarity: ${options.maskKnown ? 'high=known, low=hole' : 'high=hole, low=known'}`)

const imageData = isUint8 ? new Uint8Array(3 * plane) : new Float32Array(3 * plane)
const maskData = /uint8/i.test(String(maskType)) ? new Uint8Array(plane) : new Float32Array(plane)

for (let y = 0; y < inputH; y += 1) {
  const sy = Math.min(image.height - 1, Math.round((y / Math.max(1, inputH - 1)) * (image.height - 1)))
  for (let x = 0; x < inputW; x += 1) {
    const sx = Math.min(image.width - 1, Math.round((x / Math.max(1, inputW - 1)) * (image.width - 1)))
    const source = (sy * image.width + sx) * 4
    const target = y * inputW + x
    const rgb = [image.data[source], image.data[source + 1], image.data[source + 2]]

    for (let c = 0; c < 3; c += 1) {
      const value = isUint8 ? rgb[c] : rgb[c] / 255
      if (nhwc) imageData[target * 3 + c] = value
      else imageData[c * plane + target] = value
    }

    const visualHole = mask.data[source] > 127
    const high = options.maskKnown ? !visualHole : visualHole
    maskData[target] = maskData instanceof Uint8Array ? (high ? 255 : 0) : (high ? 1 : 0)
  }
}

const feeds = {
  [session.inputNames[0]]: new ort.Tensor(
    isUint8 ? 'uint8' : 'float32',
    imageData,
    nhwc ? [1, inputH, inputW, 3] : [1, 3, inputH, inputW]
  ),
  [session.inputNames[1]]: new ort.Tensor(
    maskData instanceof Uint8Array ? 'uint8' : 'float32',
    maskData,
    nhwc ? [1, inputH, inputW, 1] : [1, 1, inputH, inputW]
  )
}

console.log('\n--- inference ---')
let results
const started = performance.now()
try {
  results = await session.run(feeds)
} catch (error) {
  console.error(`inference failed for EP=${requestedEp}: ${error.message}`)
  process.exit(3)
}
const inferenceMs = Math.round(performance.now() - started)
console.log(`inference ms: ${inferenceMs}`)

const output = results[session.outputNames[0]]
if (!output) {
  console.error('model returned no output tensor for the first output name')
  process.exit(4)
}

const outputInfo = analyzeTensor(output)
console.log('\n--- output ---')
console.log('  dims :', output.dims)
console.log('  type :', output.type)
console.log(`  range: ${outputInfo.min.toFixed(3)} .. ${outputInfo.max.toFixed(3)}`)
console.log(`  nan/inf: ${outputInfo.nanInf}`)
console.log(`  constant: ${outputInfo.constant}`)
console.log(`  all zero: ${outputInfo.allZero}`)
console.log(`  inferred value range: ${outputInfo.scale === 1 ? '[0,255]' : '[0,1]'} -> composite scale ${outputInfo.scale}`)

const layout = outputLayout(output.dims)
console.log(`  inferred layout: ${layout.kind} ${layout.width}x${layout.height}`)
if (!layout.ok) {
  console.error(`unsupported output layout: ${JSON.stringify(output.dims)}`)
  process.exit(4)
}

const composite = new PNG({ width: image.width, height: image.height })
image.data.copy(composite.data)

let outsideChanged = 0
let insideMeanDelta = 0
let insideCount = 0

for (let y = 0; y < image.height; y += 1) {
  const oy = Math.min(layout.height - 1, Math.round((y / Math.max(1, image.height - 1)) * (layout.height - 1)))
  for (let x = 0; x < image.width; x += 1) {
    const index = (y * image.width + x) * 4
    const isHole = mask.data[index] > 127
    if (!isHole) continue

    const ox = Math.min(layout.width - 1, Math.round((x / Math.max(1, image.width - 1)) * (layout.width - 1)))
    const rgb = sampleOutputRgb(output.data, layout, ox, oy, outputInfo.scale)
    insideMeanDelta += Math.abs(rgb[0] - image.data[index]) +
      Math.abs(rgb[1] - image.data[index + 1]) +
      Math.abs(rgb[2] - image.data[index + 2])
    insideCount += 3
    composite.data[index] = rgb[0]
    composite.data[index + 1] = rgb[1]
    composite.data[index + 2] = rgb[2]
    composite.data[index + 3] = 255
  }
}

for (let i = 0; i < image.width * image.height; i += 1) {
  const p = i * 4
  if (mask.data[p] > 127) continue
  if (
    composite.data[p] !== image.data[p] ||
    composite.data[p + 1] !== image.data[p + 1] ||
    composite.data[p + 2] !== image.data[p + 2] ||
    composite.data[p + 3] !== image.data[p + 3]
  ) {
    outsideChanged += 1
  }
}

const outPath = options.out ?? path.join(path.dirname(imagePath), 'verify-lama-output.png')
fs.mkdirSync(path.dirname(outPath), { recursive: true })
fs.writeFileSync(outPath, PNG.sync.write(composite))

console.log('\n--- composite checks ---')
console.log(`  outside changed pixels: ${outsideChanged}`)
console.log(`  mean absolute RGB delta inside mask: ${(insideMeanDelta / Math.max(1, insideCount)).toFixed(2)}`)
console.log(`output png: ${outPath}`)

if (outputInfo.nanInf || outputInfo.constant || outputInfo.allZero || outsideChanged !== 0) {
  console.log('conclusion: FAIL')
  process.exit(5)
}

console.log('conclusion: needs visual review')

function parseFlags(args) {
  const parsed = {
    ep: 'auto',
    out: null,
    uint8: false,
    nhwc: false,
    maskKnown: false
  }
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--ep') parsed.ep = args[++i] ?? 'auto'
    else if (arg === '--out') parsed.out = args[++i] ?? null
    else if (arg === '--uint8') parsed.uint8 = true
    else if (arg === '--nhwc') parsed.nhwc = true
    else if (arg === '--mask-known') parsed.maskKnown = true
    else {
      console.error(`unknown flag: ${arg}`)
      process.exit(1)
    }
  }
  if (!['auto', 'wasm', 'webgpu'].includes(parsed.ep)) {
    console.error(`unsupported --ep value: ${parsed.ep}`)
    process.exit(1)
  }
  return parsed
}

function readPng(file, PNG) {
  return PNG.sync.read(fs.readFileSync(file))
}

function describeMetadata(meta) {
  if (!meta) return '(runtime did not expose metadata; using CLI/model defaults)'
  return `${meta.type ?? '?'} ${JSON.stringify(meta.dims ?? meta.shape ?? [])}`
}

function normalizedDims(dims) {
  if (!Array.isArray(dims)) return []
  return dims.map((dim) => (typeof dim === 'number' && dim > 0 ? dim : null))
}

function positiveDim(dim) {
  return typeof dim === 'number' && dim > 0 ? dim : null
}

function analyzeTensor(tensor) {
  let min = Infinity
  let max = -Infinity
  let nanInf = 0
  let nonZero = 0
  const first = tensor.data[0]
  let constant = true
  for (let i = 0; i < tensor.data.length; i += 1) {
    const value = tensor.data[i]
    if (!Number.isFinite(Number(value))) nanInf += 1
    if (value !== 0) nonZero += 1
    if (value !== first) constant = false
    if (value < min) min = value
    if (value > max) max = value
  }
  return {
    min,
    max,
    nanInf,
    constant,
    allZero: nonZero === 0,
    scale: max > 1.5 ? 1 : 255
  }
}

function outputLayout(dims) {
  if (!Array.isArray(dims) || dims.length !== 4) return { ok: false }
  if (dims[1] === 3) {
    return { ok: true, kind: 'NCHW', channels: 3, height: dims[2], width: dims[3] }
  }
  if (dims[3] === 3) {
    return { ok: true, kind: 'NHWC', channels: 3, height: dims[1], width: dims[2] }
  }
  return { ok: false }
}

function sampleOutputRgb(data, layout, x, y, scale) {
  const plane = layout.width * layout.height
  const offset = y * layout.width + x
  if (layout.kind === 'NHWC') {
    const base = offset * 3
    return [
      clamp255(data[base] * scale),
      clamp255(data[base + 1] * scale),
      clamp255(data[base + 2] * scale)
    ]
  }
  return [
    clamp255(data[offset] * scale),
    clamp255(data[plane + offset] * scale),
    clamp255(data[plane * 2 + offset] * scale)
  ]
}

function clamp255(value) {
  const rounded = Math.round(Number(value))
  return rounded < 0 ? 0 : rounded > 255 ? 255 : rounded
}

async function importOrFail(name, hint) {
  try {
    return await import(name)
  } catch {
    console.error(`missing dependency ${name}. Run: ${hint}`)
    process.exit(1)
  }
}

async function loadRuntime(ep) {
  if (ep === 'webgpu') {
    const mod = await importOrFail(
      '../node_modules/onnxruntime-web/dist/ort.webgpu.bundle.min.mjs',
      'npm i onnxruntime-web@1.20.1'
    )
    const ort = mod.default ?? mod
    if (ort.env?.wasm) {
      ort.env.wasm.numThreads = 1
      ort.env.wasm.wasmPaths = pathToFileURL(path.resolve('node_modules/onnxruntime-web/dist/')).href + '/'
    }
    return { ort, runtime: 'onnxruntime-web/webgpu', requestedEp: 'webgpu', actualEp: 'webgpu-or-fail' }
  }

  if (ep === 'wasm') {
    const mod = await importOrFail('onnxruntime-web', 'npm i onnxruntime-web@1.20.1')
    const ort = mod.default ?? mod
    if (ort.env?.wasm) ort.env.wasm.numThreads = 1
    return { ort, runtime: 'onnxruntime-web', requestedEp: 'wasm', actualEp: 'wasm' }
  }

  try {
    const mod = await import('onnxruntime-node')
    return { ort: mod.default ?? mod, runtime: 'onnxruntime-node', requestedEp: 'auto', actualEp: 'node-cpu' }
  } catch {
    const mod = await importOrFail('onnxruntime-web', 'npm i onnxruntime-web@1.20.1')
    const ort = mod.default ?? mod
    if (ort.env?.wasm) ort.env.wasm.numThreads = 1
    return { ort, runtime: 'onnxruntime-web', requestedEp: 'auto', actualEp: 'wasm' }
  }
}
