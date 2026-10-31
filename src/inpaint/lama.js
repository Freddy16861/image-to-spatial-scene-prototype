// LaMa (resolution-robust large-mask inpainting) via onnxruntime-web.
//
// ---------------------------------------------------------------------------
// STATUS: VERIFIED AGAINST REAL LaMa ONNX WEIGHTS
// ---------------------------------------------------------------------------
// Verified with public/models/lama_fp32.onnx from Carve/LaMa-ONNX:
//
//   node verification/verify-lama-onnx.mjs public/models/lama_fp32.onnx \
//     public/samples/supermarket.jpg verification/lama-test-mask.png
//
// Runtime: onnxruntime-node
// Signature: inputNames [ 'image', 'mask' ], outputNames [ 'output' ]
// Tensor contract: image [1,3,512,512] float32 in [0,1], mask [1,1,512,512],
// 1 = fill region. Output [1,3,512,512] float32 in [0,255].
//
// PatchMatch remains the default because it is instant and weightless; LaMa is
// opt-in and lazy-loads the 208MB ONNX file.
//
// ---------------------------------------------------------------------------
// Contract when it does work
// ---------------------------------------------------------------------------
// - ~200MB download, lazy: nothing is fetched until the user selects LaMa.
// - The caller shows the PatchMatch (or push fill) result immediately and swaps
//   the texture in when this resolves.
// - Runs ONCE per layer at load and bakes into a texture. Never per frame.

import { t } from '../i18n/index.js'

const WEIGHT_URL = '/models/lama_fp32.onnx'

// LaMa is fully convolutional but the ONNX exports are commonly fixed at
// 512x512. The layer is resized in, and the result composited back at full
// resolution using only the hole pixels, so the known region never softens.
const MODEL_SIDE = 512

let sessionPromise = null
let ortConfigured = false
let activeBackend = 'unknown'

// Sticky. This export's FFT is unrolled into 216 Einsum nodes, and Einsum
// coverage in ort-web's WebGPU EP is incomplete — once a run has failed for
// that reason it will fail identically on every subsequent image. Remembering
// it stops the auto-configurator from selecting a tier that cannot work and
// re-paying the model load each time.
let permanentlyUnavailable = null

export function isLamaUnavailable() {
  return permanentlyUnavailable
}

export function getActiveBackend() {
  return activeBackend
}

// Probed once, before any decision that depends on how expensive LaMa will be.
// `navigator.gpu` existing is not enough — requestAdapter can still return null
// on machines where the browser declines the GPU, which is exactly what
// happened here ("no available backend found" after WebGPU appeared present).
let accelerationProbe = null

export function probeAcceleration() {
  if (accelerationProbe) return accelerationProbe
  accelerationProbe = (async () => {
    // A session that already ran is the only authoritative answer.
    if (activeBackend !== 'unknown') return activeBackend === 'webgpu'

    // Threads are worth roughly as much as the GPU here, so either counts as
    // "accelerated" for the cost decision.
    if (globalThis.crossOriginIsolated === true) return true

    if (typeof navigator === 'undefined' || !navigator.gpu) return false
    try {
      const adapter = await navigator.gpu.requestAdapter()
      return Boolean(adapter)
    } catch {
      return false
    }
  })()
  return accelerationProbe
}

// Why the browser said "no available backend found": ort-web resolves its
// .wasm files relative to its own module URL. Vite's dep optimizer relocates
// the module into .vite/deps/, the wasm files are not there, the wasm backend
// fails to initialise, and if WebGPU also declines there is no backend left.
//
// Two-part fix, both required:
//   1. vite.config.js excludes onnxruntime-web from optimizeDeps.
//   2. wasmPaths pins the wasm location to /ort/ (copied into public/ort/),
//      which is stable in dev and in build.
function configureOrt(ort) {
  if (ortConfigured || !ort.env?.wasm) return
  ort.env.wasm.wasmPaths = '/ort/'

  // WASM threads require SharedArrayBuffer, which requires the document to be
  // cross-origin isolated (COOP + COEP). vite.config.js sends those headers in
  // both dev and preview, so this is normally on; asking for threads without
  // isolation makes ort spawn workers that immediately fail.
  const isolated = globalThis.crossOriginIsolated === true
  const cores = globalThis.navigator?.hardwareConcurrency ?? 4
  ort.env.wasm.numThreads = isolated ? Math.max(1, Math.min(cores - 1, 8)) : 1

  if (!isolated) {
    console.warn(
      '[lama] 文档未处于 cross-origin isolated 状态，wasm 只能单线程。' +
        ' 检查 vite.config.js 的 COOP/COEP 头是否生效（需要重启 dev server）。'
    )
  } else {
    console.log(`[lama] wasm 多线程已启用：${ort.env.wasm.numThreads} 线程（共 ${cores} 核）`)
  }
  ortConfigured = true
}

export const lamaInpainter = {
  id: 'lama',
  label: 'LaMa（真实 ONNX，约 200MB）',
  instant: false,

  // Throws on failure. The old version fell back to pushFill internally, which
  // is exactly what buried "no available backend found" behind a BFS smear
  // while the HUD kept claiming lama ran. The caller (LdiScene) owns both the
  // fallback and the reporting now.
  async run({ pixels, hole, width, height }, onProgress) {
    if (permanentlyUnavailable) throw new Error(permanentlyUnavailable)
    try {
      return await inpaintLama(pixels, hole, width, height, onProgress)
    } catch (error) {
      const message = error?.message ?? String(error)
      // Kernel-level failures are a property of this model + this runtime, not
      // of the image. Retrying them on the next upload only wastes the load.
      if (/JSEP|kernel|backend|Einsum/i.test(message)) {
        permanentlyUnavailable = message
        console.warn('[lama] 判定为本运行时不可用，后续将直接走 PatchMatch：', message)
      }
      throw error
    }
  }
}

// Tight bounding box of the mask, padded with context. Cropping does NOT make
// inference faster — 512x512 is a fixed cost regardless of what is fed in —
// but it raises the model's effective resolution over the region that matters.
// Sending a full 1024px frame through a 512px model halves the detail exactly
// where the holes are.
//
// Returns null when the mask is empty, so the caller can skip the layer.
function holeBounds(hole, width, height, padFraction = 0.18) {
  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!hole[y * width + x]) continue
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  if (maxX < 0) return null

  const padX = Math.max(24, Math.round((maxX - minX) * padFraction))
  const padY = Math.max(24, Math.round((maxY - minY) * padFraction))
  const x0 = Math.max(0, minX - padX)
  const y0 = Math.max(0, minY - padY)
  const x1 = Math.min(width - 1, maxX + padX)
  const y1 = Math.min(height - 1, maxY + padY)

  return { x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1 }
}

async function inpaintLama(pixels, hole, width, height, onProgress) {
  const bounds = holeBounds(hole, width, height)
  if (!bounds) return Uint8ClampedArray.from(pixels)

  onProgress?.({ stage: 'lama', text: t('inpaint.loadOrt') })
  // MUST be the /webgpu subpath. In ort-web 1.20 the default entry
  // (ort.bundle.min.mjs) is a WASM-ONLY build with the WebGPU execution
  // provider compiled out — which is why asking for it returned
  // "webgpu backend not found" on a machine where requestAdapter() had just
  // succeeded. Nothing was wrong with the GPU; the EP simply was not in the
  // bundle.
  const ort = await import('onnxruntime-web/webgpu')
  configureOrt(ort)

  const session = await loadSession(ort, onProgress)

  const coverage = ((bounds.w * bounds.h) / (width * height)) * 100
  onProgress?.({
    stage: 'lama',
    text: t('inpaint.region', { w: bounds.w, h: bounds.h, pct: coverage.toFixed(0) })
  })

  const { image, mask } = toModelInput(pixels, hole, width, bounds)

  // ASSUMPTION: NCHW float32, image in [0,1], mask 1 = fill.
  const imageTensor = new ort.Tensor('float32', image, [1, 3, MODEL_SIDE, MODEL_SIDE])
  const maskTensor = new ort.Tensor('float32', mask, [1, 1, MODEL_SIDE, MODEL_SIDE])

  const inputNames = session.inputNames ?? ['image', 'mask']
  const feeds = {
    [inputNames[0]]: imageTensor,
    [inputNames[1]]: maskTensor
  }

  // ort-web's wasm backend runs synchronously on this thread despite the
  // await, so the frame that shows "推理中" must be painted BEFORE run() is
  // called — otherwise the UI freezes on whatever was on screen 75s earlier
  // and looks hung.
  onProgress?.({
    stage: 'lama',
    text: activeBackend === 'wasm' ? t('inpaint.inferWasm') : t('inpaint.infer')
  })
  await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))

  const started = performance.now()
  const results = await session.run(feeds)
  const output = results[session.outputNames?.[0] ?? Object.keys(results)[0]]
  console.log(
    `[lama] 推理 ${Math.round(performance.now() - started)}ms  区域 ${bounds.w}×${bounds.h}  后端 ${activeBackend}`
  )

  return composite(output.data, pixels, hole, width, height, bounds)
}

async function loadSession(ort, onProgress) {
  if (sessionPromise) return sessionPromise

  sessionPromise = (async () => {
    onProgress?.({ stage: 'lama', text: t('inpaint.download', { url: WEIGHT_URL }) })
    const response = await fetch(WEIGHT_URL)
    if (!response.ok) {
      throw new Error(t('err.lamaMissing', { url: WEIGHT_URL, status: response.status }))
    }
    const buffer = await response.arrayBuffer()

    // Try each backend explicitly rather than passing a list, so we know which
    // one actually ran. WebGPU is ~10x faster than single-threaded wasm here;
    // silently landing on wasm is the difference between 5s and 60s, and the
    // old code could not tell you which happened.
    for (const provider of ['webgpu', 'wasm']) {
      try {
        onProgress?.({ stage: 'lama', text: t('inpaint.session', { provider }) })
        const session = await ort.InferenceSession.create(buffer, {
          executionProviders: [provider]
        })
        activeBackend = provider
        if (provider === 'wasm') {
          console.warn(
            '[lama] 回退到 wasm 单线程后端，推理会慢一个数量级。' +
              ' 提速需要 WebGPU 可用，或为 dev server 加 COOP/COEP 头以启用 wasm 多线程。'
          )
        }
        return session
      } catch (error) {
        console.warn(`[lama] ${provider} 后端不可用：`, error?.message ?? error)
      }
    }
    throw new Error(t('err.noBackend'))
  })().catch((error) => {
    sessionPromise = null
    throw error
  })

  return sessionPromise
}

function toModelInput(pixels, hole, width, bounds) {
  const image = new Float32Array(3 * MODEL_SIDE * MODEL_SIDE)
  const mask = new Float32Array(MODEL_SIDE * MODEL_SIDE)
  const plane = MODEL_SIDE * MODEL_SIDE

  for (let y = 0; y < MODEL_SIDE; y += 1) {
    const sy = bounds.y0 + Math.min(bounds.h - 1, Math.round((y / (MODEL_SIDE - 1)) * (bounds.h - 1)))
    for (let x = 0; x < MODEL_SIDE; x += 1) {
      const sx = bounds.x0 + Math.min(bounds.w - 1, Math.round((x / (MODEL_SIDE - 1)) * (bounds.w - 1)))
      const source = sy * width + sx
      const target = y * MODEL_SIDE + x

      image[target] = pixels[source * 4] / 255
      image[plane + target] = pixels[source * 4 + 1] / 255
      image[plane * 2 + target] = pixels[source * 4 + 2] / 255
      mask[target] = hole[source] ? 1 : 0
    }
  }
  return { image, mask }
}

// Only hole pixels take the model's output. Known pixels keep their original
// values at full resolution, so the 512px round trip never softens them.
function composite(modelOutput, pixels, hole, width, height, bounds) {
  const out = Uint8ClampedArray.from(pixels)
  const plane = MODEL_SIDE * MODEL_SIDE

  // ASSUMPTION: output is [0,1]. Some exports emit [0,255]; detect and rescale.
  let peak = 0
  for (let i = 0; i < Math.min(modelOutput.length, 4096); i += 1) {
    if (modelOutput[i] > peak) peak = modelOutput[i]
  }
  const scale = peak > 1.5 ? 1 : 255

  // Only pixels inside the cropped region were inferred; everything else keeps
  // its original value at full resolution.
  for (let y = bounds.y0; y <= bounds.y1; y += 1) {
    const my = Math.min(MODEL_SIDE - 1, Math.round(((y - bounds.y0) / Math.max(1, bounds.h - 1)) * (MODEL_SIDE - 1)))
    for (let x = bounds.x0; x <= bounds.x1; x += 1) {
      const index = y * width + x
      if (!hole[index]) continue
      const mx = Math.min(MODEL_SIDE - 1, Math.round(((x - bounds.x0) / Math.max(1, bounds.w - 1)) * (MODEL_SIDE - 1)))
      const m = my * MODEL_SIDE + mx

      out[index * 4] = modelOutput[m] * scale
      out[index * 4 + 1] = modelOutput[plane + m] * scale
      out[index * 4 + 2] = modelOutput[plane * 2 + m] * scale
      out[index * 4 + 3] = 255
    }
  }
  return out
}
