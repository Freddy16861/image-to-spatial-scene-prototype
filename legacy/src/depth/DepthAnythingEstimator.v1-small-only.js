import { pipeline, RawImage } from '@huggingface/transformers'
import { resizeImageToCanvas } from './resizeImageToCanvas.js'

const MODEL_ID = 'onnx-community/depth-anything-v2-small'
const MODEL_DTYPE = 'q4f16'

export class DepthAnythingEstimator {
  constructor(options = {}) {
    this.maxSourceSize = options.maxSourceSize || 960
    this.estimator = null
    this.loadingPromise = null
    this.modelId = MODEL_ID
  }

  async estimate(source, options = {}) {
    const started = performance.now()
    const maxSourceSize = options.maxSourceSize || this.maxSourceSize
    const resized = resizeImageToCanvas(source.image || source.canvas || source, maxSourceSize)
    const ctx = resized.canvas.getContext('2d', { willReadFrequently: true })
    const imageData = ctx.getImageData(0, 0, resized.width, resized.height)

    const estimator = await this.loadEstimator(options.onStatus)
    const rawImage = RawImage.fromCanvas(resized.canvas)
    const output = await estimator(rawImage)
    const depth = tensorToDepth(output, resized.width, resized.height)

    return {
      canvas: resized.canvas,
      imageData,
      depth,
      width: resized.width,
      height: resized.height,
      generationMs: performance.now() - started,
      modelStatus: `Real depth: Depth Anything V2 Small (${MODEL_ID})`
    }
  }

  async loadEstimator(onStatus) {
    if (this.estimator) return this.estimator

    if (!this.loadingPromise) {
      onStatus?.(`loading ${MODEL_ID}`)
      this.loadingPromise = createPipeline(onStatus).then((estimator) => {
        this.estimator = estimator
        return estimator
      })
    }

    return this.loadingPromise
  }
}

async function createPipeline(onStatus) {
  try {
    onStatus?.(`loading ${MODEL_ID} (${MODEL_DTYPE}, webgpu)`)
    return await pipeline('depth-estimation', MODEL_ID, {
      dtype: MODEL_DTYPE,
      device: 'webgpu',
      progress_callback: createProgressCallback(onStatus)
    })
  } catch (error) {
    onStatus?.(`webgpu ${MODEL_DTYPE} failed; retrying default wasm`)
    return pipeline('depth-estimation', MODEL_ID, {
      progress_callback: createProgressCallback(onStatus)
    })
  }
}

function createProgressCallback(onStatus) {
  return (progress) => {
    if (!progress?.status) return
    const file = progress.file ? ` ${progress.file}` : ''
    const percent =
      typeof progress.progress === 'number'
        ? ` ${Math.round(progress.progress)}%`
        : ''
    onStatus?.(`${progress.status}${file}${percent}`)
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

  for (let y = 0; y < height; y += 1) {
    const sourceY = Math.min(sourceHeight - 1, Math.round((y / Math.max(1, height - 1)) * (sourceHeight - 1)))
    for (let x = 0; x < width; x += 1) {
      const sourceX = Math.min(sourceWidth - 1, Math.round((x / Math.max(1, width - 1)) * (sourceWidth - 1)))
      depth[y * width + x] = normalized[sourceY * sourceWidth + sourceX]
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
    const sourceY = Math.min(sourceHeight - 1, Math.round((y / Math.max(1, height - 1)) * (sourceHeight - 1)))
    for (let x = 0; x < width; x += 1) {
      const sourceX = Math.min(sourceWidth - 1, Math.round((x / Math.max(1, width - 1)) * (sourceWidth - 1)))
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
