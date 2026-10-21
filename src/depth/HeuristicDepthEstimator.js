import { resizeImageToCanvas } from './resizeImageToCanvas.js'

export class HeuristicDepthEstimator {
  constructor(options = {}) {
    this.maxSourceSize = options.maxSourceSize || 960
    this.status = 'fallback-heuristic-depth'
  }

  async estimate(source, options = {}) {
    const started = performance.now()
    const resized = resizeImageToCanvas(source.image || source.canvas || source, options.maxSourceSize || this.maxSourceSize)
    const ctx = resized.canvas.getContext('2d', { willReadFrequently: true })
    const imageData = ctx.getImageData(0, 0, resized.width, resized.height)
    const depth = new Float32Array(resized.width * resized.height)
    const preset = source.depthPreset || 'uploaded'

    for (let y = 0; y < resized.height; y += 1) {
      const v = y / Math.max(1, resized.height - 1)
      for (let x = 0; x < resized.width; x += 1) {
        const u = x / Math.max(1, resized.width - 1)
        const index = y * resized.width + x
        const rgba = index * 4
        const r = imageData.data[rgba] / 255
        const g = imageData.data[rgba + 1] / 255
        const b = imageData.data[rgba + 2] / 255
        const luminance = r * 0.2126 + g * 0.7152 + b * 0.0722
        const saturation = Math.max(r, g, b) - Math.min(r, g, b)

        // This is a browser-local visual fallback, not neural inference. It mixes
        // layout priors and color contrast so the prototype can validate the
        // point-cloud effect before a licensed model is wired in.
        const radial = 1 - Math.min(1, distance(u, v, 0.5, 0.55) * 1.55)
        const foregroundBias = presetDepthPrior(preset, u, v)
        const contrastLift = Math.pow(Math.max(0, saturation * 0.75 + luminance * 0.25), 0.8)
        const edgeDepth = localEdge(imageData.data, resized.width, resized.height, x, y)

        depth[index] = clamp01(
          foregroundBias * 0.58 +
            radial * 0.2 +
            contrastLift * 0.14 +
            edgeDepth * 0.08
        )
      }
    }

    smoothDepth(depth, resized.width, resized.height, 2)
    normalizeDepth(depth)

    return {
      canvas: resized.canvas,
      imageData,
      depth,
      width: resized.width,
      height: resized.height,
      generationMs: performance.now() - started,
      modelStatus: 'Heuristic fallback depth. Switch to real model depth for Depth Anything V2 Small.'
    }
  }
}

function presetDepthPrior(preset, u, v) {
  if (preset === 'interior') {
    const floor = smoothstep(0.44, 1, v)
    const center = 1 - Math.min(1, Math.abs(u - 0.5) * 1.8)
    return clamp01(0.18 + floor * 0.34 + center * 0.3 + smoothstep(0.52, 0.2, v) * 0.14)
  }

  if (preset === 'street') {
    const road = smoothstep(0.5, 1, v) * (1 - Math.abs(u - 0.5) * 0.8)
    return clamp01(0.12 + road * 0.55 + (1 - v) * 0.18)
  }

  if (preset === 'portrait') {
    return clamp01(0.15 + gaussian(u, v, 0.5, 0.4, 0.23, 0.3) * 0.72)
  }

  if (preset === 'product') {
    return clamp01(0.16 + gaussian(u, v, 0.5, 0.48, 0.28, 0.38) * 0.76)
  }

  if (preset === 'nature') {
    return clamp01(0.16 + (1 - v) * 0.28 + Math.sin(u * Math.PI * 4) * 0.05 + gaussian(u, v, 0.5, 0.5, 0.42, 0.5) * 0.28)
  }

  return clamp01(0.2 + (1 - v) * 0.28 + gaussian(u, v, 0.5, 0.55, 0.34, 0.45) * 0.34)
}

function localEdge(data, width, height, x, y) {
  const x0 = Math.max(0, x - 1)
  const x1 = Math.min(width - 1, x + 1)
  const y0 = Math.max(0, y - 1)
  const y1 = Math.min(height - 1, y + 1)
  const a = luminanceAt(data, width, x0, y)
  const b = luminanceAt(data, width, x1, y)
  const c = luminanceAt(data, width, x, y0)
  const d = luminanceAt(data, width, x, y1)
  return clamp01(Math.abs(a - b) + Math.abs(c - d))
}

function luminanceAt(data, width, x, y) {
  const rgba = (y * width + x) * 4
  return (data[rgba] * 0.2126 + data[rgba + 1] * 0.7152 + data[rgba + 2] * 0.0722) / 255
}

function smoothDepth(depth, width, height, iterations) {
  const scratch = new Float32Array(depth.length)
  for (let pass = 0; pass < iterations; pass += 1) {
    scratch.set(depth)
    for (let y = 1; y < height - 1; y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        const i = y * width + x
        depth[i] =
          scratch[i] * 0.48 +
          (scratch[i - 1] + scratch[i + 1] + scratch[i - width] + scratch[i + width]) * 0.13
      }
    }
  }
}

function normalizeDepth(depth) {
  let min = Infinity
  let max = -Infinity
  for (const value of depth) {
    min = Math.min(min, value)
    max = Math.max(max, value)
  }
  const range = Math.max(0.0001, max - min)
  for (let i = 0; i < depth.length; i += 1) {
    depth[i] = clamp01((depth[i] - min) / range)
  }
}

function distance(x1, y1, x2, y2) {
  return Math.hypot(x1 - x2, y1 - y2)
}

function gaussian(u, v, cx, cy, sx, sy) {
  const dx = (u - cx) / sx
  const dy = (v - cy) / sy
  return Math.exp(-(dx * dx + dy * dy))
}

function smoothstep(edge0, edge1, value) {
  const t = clamp01((value - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

function clamp01(value) {
  return Math.min(1, Math.max(0, value))
}
