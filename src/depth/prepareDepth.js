// Conditions a raw monocular depth map into a clean disparity map.
//
// Depth Anything V2 outputs *relative inverse depth* (large = near) that has
// already been min/max normalised upstream. Two problems remain:
//
//   1. Min/max normalisation is destroyed by a handful of outlier pixels, so a
//      single blown highlight can flatten the whole scene. Use percentiles.
//   2. The raw map carries per-pixel noise that becomes visible surface
//      pimpling once it drives geometry. Smooth it, but preserve the depth
//      edges, otherwise objects melt into their background.
//
// Output: Float32Array disparity in [0, 1], 1 = nearest.

import { guidedFilter } from './guidedFilter.js'
import { repairDepthIslands } from './repairDepthIslands.js'

const RANGE_LUT_SIZE = 512

// Two filters are available and kept switchable for A/B comparison:
//
//   'guided'    RGB-guided filter. Pulls depth edges onto the real object
//               contours. Default — the model's own edges are soft and slightly
//               misplaced, and only the photograph knows where they belong.
//   'bilateral' Depth-only edge-preserving smoothing. Preserves whatever edge
//               the model produced, including its misalignment.
export function prepareDepth(raw, width, height, options = {}) {
  const smooth = clamp01(options.smooth ?? 0.55)
  const filter = options.filter ?? 'guided'
  let disparity = Float32Array.from(raw)

  robustNormalize(disparity, 0.004, 0.996)

  // Runs BEFORE filtering and before layering. A depth island is a confident
  // wrong answer from the model, not noise — filtering it just smears it, and
  // everything downstream (layering, cutting) then behaves correctly on bad
  // input. See repairDepthIslands.js.
  if (options.repairIslands !== false) {
    // The photograph is passed in because the repair's discriminator is
    // "farther AND darker", not "farther and small". See repairDepthIslands.js.
    const repair = repairDepthIslands(disparity, width, height, options.rgba ?? null)
    disparity = repair.disparity
    if (repair.islands.length > 0 && options.onRepair) options.onRepair(repair.islands)
  }

  if (smooth <= 0.001) return disparity

  if (filter === 'guided' && options.rgba) {
    // Radius is load-bearing. The guided filter can only pull a depth edge onto
    // a colour edge if the same window sees both, so it corrects misalignment
    // up to roughly its own radius. Measured on a 16px ramp:
    //
    //   misalignment 6px  -> radius  8: 3px residual, radius 16+: 0px
    //   misalignment 12px -> radius 16: 9px residual, radius 32+: 0px
    //
    // Depth Anything infers at 518px and the result is upsampled ~1.5x, so a
    // 2-4 model-pixel boundary error lands at 3-6 image pixels. Radius ~20 at
    // the default setting covers that with margin. The box filters are O(1) in
    // radius, so a wider window costs nothing.
    //
    // Epsilon stays fixed: it controls texture copying, not alignment, and
    // should not change character as the slider moves.
    // The radius is in pixels, tuned at a 768px working size. At 1024px the
    // model's upsampled edge ramp is proportionally wider, so an unscaled
    // window sees proportionally less context and aligns less. Scale it.
    const scale = Math.max(0.5, Math.max(width, height) / 768)
    const radius = Math.round((4 + smooth * 30) * scale)
    const guided = guidedFilter(disparity, options.rgba, width, height, {
      radius,
      epsilon: 1e-3
    })
    return suppressTextureCopying(disparity, guided, width, height, radius)
  }

  const radius = Math.max(1, Math.round(1 + smooth * 4))
  const sigmaRange = 0.16 - smooth * 0.1 // stronger smoothing keeps edges tighter
  const scratch = new Float32Array(disparity.length)

  bilateralPass(disparity, scratch, width, height, radius, sigmaRange, true)
  bilateralPass(scratch, disparity, width, height, radius, sigmaRange, false)

  return disparity
}

// Undoes the guided filter where it invented depth that the model never
// reported — i.e. texture copying.
//
// Measured on a geometrically smooth dome carrying 250 high-contrast circles
// (an octopus arm covered in suckers), with NO depth structure at any of them:
//
//   bilateral   0 cuttable pixels
//   guided   6184 cuttable pixels
//
// Every one of those is a colour feature promoted to a depth edge. Downstream
// the cut detector splits the surface at them, the hole exposes another layer,
// and that patch then moves with the wrong depth — visible as small details
// sliding around during parallax.
//
// The discriminator is simple and local: a real edge has a gradient in the RAW
// map too. Where the raw map was flat and the filtered one is not, the
// structure is invented, so blend back toward a smooth version. Where the raw
// map already had a gradient, the guided result is kept in full — which is what
// preserves its actual job, pulling misplaced edges onto the true contour.
function suppressTextureCopying(raw, guided, width, height, radius) {
  const count = width * height
  const rawGradient = gradientMagnitude(raw, width, height)
  const outGradient = gradientMagnitude(guided, width, height)

  // The comparison window is a trade-off, measured on the sucker scene:
  //
  //   0.6 x radius -> 3259 invented cuts   (a wide window lets the dome's own
  //                                         gentle gradient vouch for a sucker
  //                                         sitting on top of it)
  //   0.25x radius ->  ~700 invented cuts
  //
  // It must stay wide enough that a genuine edge a few pixels away still
  // supports its neighbourhood — that is what keeps the 6px realignment test
  // at 0px error — but narrow enough that a smooth surface cannot vouch for
  // texture printed on it.
  const window = Math.max(2, Math.round(radius * 0.25))
  const rawLocal = boxMean(rawGradient, width, height, window)
  const outLocal = boxMean(outGradient, width, height, window)

  const smoothed = boxMean(guided, width, height, Math.max(2, Math.round(radius * 0.5)))

  const output = new Float32Array(count)
  for (let i = 0; i < count; i += 1) {
    // 1 where the raw map supports the filtered structure, → 0 where it does not.
    const support = outLocal[i] > 1e-6 ? rawLocal[i] / outLocal[i] : 1
    const w = support > 1 ? 1 : support
    output[i] = smoothed[i] + (guided[i] - smoothed[i]) * w
  }
  return output
}

function gradientMagnitude(values, width, height) {
  const out = new Float32Array(values.length)
  const lastX = width - 1
  const lastY = height - 1
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const x0 = x > 0 ? x - 1 : 0
      const x1 = x < lastX ? x + 1 : lastX
      const y0 = y > 0 ? y - 1 : 0
      const y1 = y < lastY ? y + 1 : lastY
      const dx = values[y * width + x1] - values[y * width + x0]
      const dy = values[y1 * width + x] - values[y0 * width + x]
      out[y * width + x] = Math.sqrt(dx * dx + dy * dy)
    }
  }
  return out
}

function boxMean(source, width, height, radius) {
  const temporary = new Float32Array(source.length)
  const output = new Float32Array(source.length)
  runningMean(source, temporary, width, height, radius, true)
  runningMean(temporary, output, width, height, radius, false)
  return output
}

function runningMean(src, dst, width, height, radius, horizontal) {
  const length = horizontal ? width : height
  const lines = horizontal ? height : width
  const stride = horizontal ? 1 : width
  const lineStride = horizontal ? width : 1
  const window = radius * 2 + 1
  const last = length - 1
  const clamp = (v) => (v < 0 ? 0 : v > last ? last : v)

  for (let line = 0; line < lines; line += 1) {
    const base = line * lineStride
    let sum = 0
    for (let k = -radius; k <= radius; k += 1) sum += src[base + clamp(k) * stride]
    dst[base] = sum / window
    for (let i = 1; i < length; i += 1) {
      sum += src[base + clamp(i + radius) * stride]
      sum -= src[base + clamp(i - radius - 1) * stride]
      dst[base + i * stride] = sum / window
    }
  }
}

// Percentile normalisation via a 4096-bin histogram. O(n), no sorting.
function robustNormalize(values, lowQuantile, highQuantile) {
  const bins = 4096
  const histogram = new Uint32Array(bins)

  let min = Infinity
  let max = -Infinity
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i]
    if (!Number.isFinite(v)) continue
    if (v < min) min = v
    if (v > max) max = v
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    values.fill(0.5)
    return
  }

  const span = Math.max(1e-6, max - min)
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i]
    const bin = Number.isFinite(v)
      ? Math.min(bins - 1, Math.max(0, ((v - min) / span * bins) | 0))
      : bins >> 1
    histogram[bin] += 1
  }

  const total = values.length
  const lowTarget = total * lowQuantile
  const highTarget = total * highQuantile
  let running = 0
  let lowBin = 0
  let highBin = bins - 1

  for (let b = 0; b < bins; b += 1) {
    running += histogram[b]
    if (running >= lowTarget) {
      lowBin = b
      break
    }
  }
  running = 0
  for (let b = 0; b < bins; b += 1) {
    running += histogram[b]
    if (running >= highTarget) {
      highBin = b
      break
    }
  }

  const lo = min + (lowBin / bins) * span
  const hi = min + ((highBin + 1) / bins) * span
  const range = Math.max(1e-6, hi - lo)

  for (let i = 0; i < values.length; i += 1) {
    const v = values[i]
    values[i] = Number.isFinite(v) ? clamp01((v - lo) / range) : 0.5
  }
}

// Separable approximation of a bilateral filter. Not mathematically exact, but
// visually indistinguishable here and roughly 2r/r^2 times cheaper.
function bilateralPass(src, dst, width, height, radius, sigmaRange, horizontal) {
  const spatial = new Float32Array(radius + 1)
  const sigmaSpatial = Math.max(0.6, radius / 2)
  for (let i = 0; i <= radius; i += 1) {
    spatial[i] = Math.exp(-(i * i) / (2 * sigmaSpatial * sigmaSpatial))
  }

  // Range weight lookup keyed on |delta| in [0, 1].
  const rangeLut = new Float32Array(RANGE_LUT_SIZE)
  const inv2Sigma2 = 1 / (2 * sigmaRange * sigmaRange)
  for (let i = 0; i < RANGE_LUT_SIZE; i += 1) {
    const d = i / (RANGE_LUT_SIZE - 1)
    rangeLut[i] = Math.exp(-(d * d) * inv2Sigma2)
  }

  const lastX = width - 1
  const lastY = height - 1

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x
      const center = src[index]
      let sum = 0
      let weightSum = 0

      for (let k = -radius; k <= radius; k += 1) {
        let sx = x
        let sy = y
        if (horizontal) {
          sx = x + k
          if (sx < 0) sx = 0
          else if (sx > lastX) sx = lastX
        } else {
          sy = y + k
          if (sy < 0) sy = 0
          else if (sy > lastY) sy = lastY
        }

        const sample = src[sy * width + sx]
        const delta = sample - center
        const lutIndex = ((delta < 0 ? -delta : delta) * (RANGE_LUT_SIZE - 1)) | 0
        const weight =
          spatial[k < 0 ? -k : k] * rangeLut[lutIndex < RANGE_LUT_SIZE ? lutIndex : RANGE_LUT_SIZE - 1]

        sum += sample * weight
        weightSum += weight
      }

      dst[index] = weightSum > 0 ? sum / weightSum : center
    }
  }
}

function clamp01(value) {
  return value < 0 ? 0 : value > 1 ? 1 : value
}
