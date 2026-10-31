import { pipeline, RawImage } from '@huggingface/transformers'
import { resizeImageToCanvas } from './resizeImageToCanvas.js'
import { t } from '../i18n/index.js'

// Base is the default. It roughly doubles inference time (5-6s vs 2-3s on a
// warm cache) but produces noticeably tighter object boundaries, which is what
// the adaptive edge cut downstream depends on.
//
// dtype order matters: the original default path used `onnx/model_quantized.onnx`,
// which downloads slowly and stalled around 35% in the browser. Preferring an
// explicit quantised variant avoids that.
export const DEPTH_MODELS = {
  base: {
    id: 'onnx-community/depth-anything-v2-base',
    label: 'Depth Anything V2 Base',
    approxMb: 100,
    dtypes: ['q4f16', 'fp16', 'q8']
  },
  small: {
    id: 'onnx-community/depth-anything-v2-small',
    label: 'Depth Anything V2 Small',
    approxMb: 50,
    dtypes: ['q4f16', 'fp16', 'q8']
  }
}

const DEFAULT_MODEL = 'base'

export class DepthAnythingEstimator {
  constructor(options = {}) {
    this.maxSourceSize = options.maxSourceSize || 960
    this.pipelines = new Map() // model key -> loaded pipeline
    this.loading = new Map() // model key -> in-flight promise
  }

  // True once any model is warm, so the caller can skip the heuristic preview.
  get estimator() {
    return this.pipelines.size > 0 ? this.pipelines.values().next().value : null
  }

  isWarm(modelKey) {
    return this.pipelines.has(modelKey ?? DEFAULT_MODEL)
  }

  async estimate(source, options = {}) {
    const started = performance.now()
    const requested = DEPTH_MODELS[options.model] ? options.model : DEFAULT_MODEL
    const maxSourceSize = options.maxSourceSize || this.maxSourceSize

    const resized = resizeImageToCanvas(source.image || source.canvas || source, maxSourceSize)
    const ctx = resized.canvas.getContext('2d', { willReadFrequently: true })
    const imageData = ctx.getImageData(0, 0, resized.width, resized.height)

    let modelKey = requested
    let estimator
    let fallbackReason = null
    try {
      estimator = await this.load(requested, options.onStatus)
    } catch (error) {
      if (requested === 'small') throw error
      // Base can fail if that repo lacks a usable ONNX variant. Fall back to
      // Small rather than dropping all the way to heuristic depth — but carry
      // the reason out, so the UI can say WHY instead of silently showing a
      // different model than the one selected.
      fallbackReason = error?.message ?? String(error)
      console.warn(`[depth] ${DEPTH_MODELS[requested].label} 加载失败，回退 Small：`, fallbackReason)
      options.onStatus?.({ text: t('depth.modelFallback', { model: DEPTH_MODELS[requested].label }) })
      modelKey = 'small'
      estimator = await this.load('small', options.onStatus)
    }

    const output = await estimator(RawImage.fromCanvas(resized.canvas))
    const depth = tensorToDepth(output, resized.width, resized.height)

    return {
      canvas: resized.canvas,
      imageData,
      depth,
      width: resized.width,
      height: resized.height,
      modelKey,
      requestedModel: requested,
      fallbackReason,
      generationMs: performance.now() - started,
      modelStatus: DEPTH_MODELS[modelKey].label
    }
  }

  async load(modelKey, onStatus) {
    if (this.pipelines.has(modelKey)) return this.pipelines.get(modelKey)
    if (this.loading.has(modelKey)) return this.loading.get(modelKey)

    const promise = createPipeline(DEPTH_MODELS[modelKey], onStatus)
      .then((loaded) => {
        this.pipelines.set(modelKey, loaded)
        this.loading.delete(modelKey)
        return loaded
      })
      .catch((error) => {
        this.loading.delete(modelKey)
        throw error
      })

    this.loading.set(modelKey, promise)
    return promise
  }
}

// Walk the dtype list on WebGPU, then retry the list on the default (wasm)
// device, then the bare default, before giving up.
async function createPipeline(model, onStatus) {
  const attempts = [
    ...model.dtypes.map((dtype) => ({ dtype, device: 'webgpu' })),
    ...model.dtypes.map((dtype) => ({ dtype })),
    {}
  ]

  let lastError
  for (const attempt of attempts) {
    const where = attempt.device ?? 'wasm'
    const what = attempt.dtype ?? 'default'
    try {
      onStatus?.({ text: t('depth.loading', { model: model.label, what, where }) })
      return await pipeline('depth-estimation', model.id, {
        ...attempt,
        progress_callback: createProgressCallback(onStatus, model)
      })
    } catch (error) {
      lastError = error
      // Every failed attempt is diagnosable from the console. Diagnosing a
      // wrong dtype list is impossible when the failures are swallowed.
      console.warn(`[depth] ${model.id} ${what}/${where} 失败：`, error?.message ?? error)
    }
  }
  throw lastError ?? new Error(t('err.loadModel', { model: model.id }))
}

function createProgressCallback(onStatus, model) {
  return (progress) => {
    if (!progress?.status || !onStatus) return

    if (progress.status === 'progress' && typeof progress.progress === 'number') {
      const mb = progress.total ? (progress.total / 1048576).toFixed(0) : model.approxMb
      onStatus({
        text: t('depth.download', { file: progress.file ?? '', pct: Math.round(progress.progress), mb }),
        progress: progress.progress / 100
      })
      return
    }

    onStatus({ text: `${progress.status} ${progress.file ?? ''}`.trim() })
  }
}

function tensorToDepth(output, width, height) {
  const tensor = output.predicted_depth
  const data = tensor?.data
  const dims = tensor?.dims || []

  if (!data || dims.length < 2) {
    return imageToDepth(output.depth, width, height)
  }

  const sourceHeight = dims[dims.length - 2]
  const sourceWidth = dims[dims.length - 1]
  const normalized = normalizeDepth(data)
  const depth = new Float32Array(width * height)

  // Bilinear rather than nearest. The model output is lower resolution than the
  // working canvas; nearest sampling puts a staircase on every silhouette, and
  // the gradient-based edge detector downstream reads that staircase as real
  // structure.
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

      const top =
        normalized[y0 * sourceWidth + x0] * (1 - fx) + normalized[y0 * sourceWidth + x1] * fx
      const bottom =
        normalized[y1 * sourceWidth + x0] * (1 - fx) + normalized[y1 * sourceWidth + x1] * fx

      depth[y * width + x] = top * (1 - fy) + bottom * fy
    }
  }

  return depth
}

function imageToDepth(image, width, height) {
  const sourceWidth = image.width
  const sourceHeight = image.height
  const depth = new Float32Array(width * height)
  const channels = image.channels || 1

  for (let y = 0; y < height; y += 1) {
    const sourceY = Math.min(
      sourceHeight - 1,
      Math.round((y / Math.max(1, height - 1)) * (sourceHeight - 1))
    )
    for (let x = 0; x < width; x += 1) {
      const sourceX = Math.min(
        sourceWidth - 1,
        Math.round((x / Math.max(1, width - 1)) * (sourceWidth - 1))
      )
      depth[y * width + x] = image.data[(sourceY * sourceWidth + sourceX) * channels] / 255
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
