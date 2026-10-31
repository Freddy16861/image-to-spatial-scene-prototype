// MI-GAN v2 ONNX inpainting via onnxruntime-web WASM.
//
// STATUS: VERIFIED AGAINST REAL WEIGHTS, WASM ONLY
// Model: public/models/mi-gan/migan_pipeline_v2.onnx
// SHA-256: 6f1f3530a1a2324b19752018ce756088b07973cda8d7d890034ace5c8a48c40b
// Verified command:
//   node verification/verify-lama-onnx.mjs public/models/mi-gan/migan_pipeline_v2.onnx \
//     public/samples/supermarket.jpg verification/outputs/mi-gan/mask-small.png \
//     --ep wasm --uint8 --mask-known
//
// True tensor contract:
// - inputs: image [1,3,H,W] uint8 NCHW, mask [1,1,H,W] uint8 NCHW
// - mask polarity: 255 = known region, 0 = hole
// - output: result [1,3,H,W] uint8 NCHW
// - validated runtime: onnxruntime-web WASM
// - WebGPU status: static FAIL (NonZero/Round unsupported) and Node WebGPU
//   backend could not be created; do not report it as WebGPU.

import { t } from '../i18n/index.js'

const WEIGHT_URL = '/models/mi-gan/migan_pipeline_v2.onnx'
const MODEL_SIDE = 512

let sessionPromise = null
let ortConfigured = false
let activeBackend = 'wasm'
let permanentlyUnavailable = null

export function isMiganUnavailable() {
  return permanentlyUnavailable
}

export function getMiganBackend() {
  return activeBackend
}

export const miganInpainter = {
  id: 'migan',
  label: 'MI-GAN（真实 ONNX / WASM）',
  instant: false,

  async run({ pixels, hole, width, height }, onProgress) {
    if (permanentlyUnavailable) throw new Error(permanentlyUnavailable)
    try {
      const started = performance.now()
      const pixelsOut = await inpaintMigan(pixels, hole, width, height, onProgress)
      return {
        pixels: pixelsOut,
        meta: {
          requestedInpainter: 'migan',
          actualInpainter: 'migan',
          executionProvider: activeBackend,
          ms: performance.now() - started,
          fallbackReason: null
        }
      }
    } catch (error) {
      permanentlyUnavailable = error?.message ?? String(error)
      throw error
    }
  }
}

async function inpaintMigan(pixels, hole, width, height, onProgress) {
  let holeCount = 0
  for (let i = 0; i < hole.length; i += 1) holeCount += hole[i] ? 1 : 0
  if (holeCount === 0) return Uint8ClampedArray.from(pixels)

  onProgress?.({ stage: 'migan', text: t('inpaint.loadOrtWasm') })
  const ort = await import('onnxruntime-web')
  configureOrt(ort)
  const session = await loadSession(ort, onProgress)

  const plane = MODEL_SIDE * MODEL_SIDE
  const imageData = new Uint8Array(3 * plane)
  const maskData = new Uint8Array(plane)

  for (let y = 0; y < MODEL_SIDE; y += 1) {
    const sy = Math.min(height - 1, Math.round((y / Math.max(1, MODEL_SIDE - 1)) * (height - 1)))
    for (let x = 0; x < MODEL_SIDE; x += 1) {
      const sx = Math.min(width - 1, Math.round((x / Math.max(1, MODEL_SIDE - 1)) * (width - 1)))
      const source = sy * width + sx
      const target = y * MODEL_SIDE + x

      imageData[target] = pixels[source * 4]
      imageData[plane + target] = pixels[source * 4 + 1]
      imageData[plane * 2 + target] = pixels[source * 4 + 2]
      maskData[target] = hole[source] ? 0 : 255
    }
  }

  onProgress?.({ stage: 'migan', text: t('inpaint.inferMigan') })
  await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))

  const feeds = {
    [session.inputNames[0]]: new ort.Tensor('uint8', imageData, [1, 3, MODEL_SIDE, MODEL_SIDE]),
    [session.inputNames[1]]: new ort.Tensor('uint8', maskData, [1, 1, MODEL_SIDE, MODEL_SIDE])
  }
  const results = await session.run(feeds)
  const output = results[session.outputNames[0]]
  if (!output || output.type !== 'uint8' || output.dims?.[1] !== 3) {
    throw new Error(`MI-GAN output contract mismatch: ${output?.type ?? 'none'} ${JSON.stringify(output?.dims ?? [])}`)
  }

  return composite(output.data, pixels, hole, width, height)
}

async function loadSession(ort, onProgress) {
  if (sessionPromise) return sessionPromise

  sessionPromise = (async () => {
    onProgress?.({ stage: 'migan', text: t('inpaint.download', { url: WEIGHT_URL }) })
    const response = await fetch(WEIGHT_URL)
    if (!response.ok) throw new Error(t('err.miganMissing', { url: WEIGHT_URL, status: response.status }))
    const buffer = await response.arrayBuffer()

    onProgress?.({ stage: 'migan', text: t('inpaint.sessionWasm') })
    activeBackend = 'wasm'
    return ort.InferenceSession.create(buffer, { executionProviders: ['wasm'] })
  })().catch((error) => {
    sessionPromise = null
    throw error
  })

  return sessionPromise
}

function configureOrt(ort) {
  if (ortConfigured || !ort.env?.wasm) return
  ort.env.wasm.wasmPaths = '/ort/'
  const isolated = globalThis.crossOriginIsolated === true
  const cores = globalThis.navigator?.hardwareConcurrency ?? 4
  ort.env.wasm.numThreads = isolated ? Math.max(1, Math.min(cores - 1, 8)) : 1
  ortConfigured = true
}

function composite(modelOutput, pixels, hole, width, height) {
  const out = Uint8ClampedArray.from(pixels)
  const plane = MODEL_SIDE * MODEL_SIDE

  for (let y = 0; y < height; y += 1) {
    const my = Math.min(MODEL_SIDE - 1, Math.round((y / Math.max(1, height - 1)) * (MODEL_SIDE - 1)))
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x
      if (!hole[index]) continue

      const mx = Math.min(MODEL_SIDE - 1, Math.round((x / Math.max(1, width - 1)) * (MODEL_SIDE - 1)))
      const m = my * MODEL_SIDE + mx
      out[index * 4] = modelOutput[m]
      out[index * 4 + 1] = modelOutput[plane + m]
      out[index * 4 + 2] = modelOutput[plane * 2 + m]
      out[index * 4 + 3] = 255
    }
  }

  return out
}
