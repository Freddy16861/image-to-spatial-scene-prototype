// Colour guided filter (He, Sun & Tang 2010), used to snap depth edges onto the
// object contours in the photograph.
//
// Why this replaces the bilateral filter: a bilateral filter only knows about
// the depth map, so it can preserve an edge but cannot move it. Depth Anything
// runs at 518x518 and its output is upsampled, so a silhouette arrives already
// smeared across several pixels and sitting slightly off the real contour. The
// bilateral faithfully preserves that *wrong* soft edge. The guided filter uses
// the full-resolution RGB image as a reference, so the depth edge is pulled
// back onto the colour edge where the object actually is.
//
// Colour guidance rather than luminance: two surfaces at different depths often
// have similar brightness but different hue. The 3-channel version solves a 3x3
// system per pixel and separates those; the grayscale version cannot.
//
// Known failure mode: texture copying. A strong colour edge that is *not* a
// depth edge (a poster on a flat wall) will pull the depth with it. `epsilon`
// controls this — larger is safer, smaller aligns harder.

export function guidedFilter(disparity, rgba, width, height, options = {}) {
  const radius = Math.max(1, Math.round(options.radius ?? 8))
  const epsilon = options.epsilon ?? 1e-3
  const count = width * height

  // Guide channels, normalised.
  const ir = new Float32Array(count)
  const ig = new Float32Array(count)
  const ib = new Float32Array(count)
  for (let i = 0; i < count; i += 1) {
    ir[i] = rgba[i * 4] / 255
    ig[i] = rgba[i * 4 + 1] / 255
    ib[i] = rgba[i * 4 + 2] / 255
  }

  const box = (source) => boxFilter(source, width, height, radius)

  const meanR = box(ir)
  const meanG = box(ig)
  const meanB = box(ib)
  const meanP = box(disparity)

  const meanRp = box(multiply(ir, disparity))
  const meanGp = box(multiply(ig, disparity))
  const meanBp = box(multiply(ib, disparity))

  const meanRR = box(multiply(ir, ir))
  const meanRG = box(multiply(ir, ig))
  const meanRB = box(multiply(ir, ib))
  const meanGG = box(multiply(ig, ig))
  const meanGB = box(multiply(ig, ib))
  const meanBB = box(multiply(ib, ib))

  const aR = new Float32Array(count)
  const aG = new Float32Array(count)
  const aB = new Float32Array(count)
  const b = new Float32Array(count)

  for (let i = 0; i < count; i += 1) {
    const covR = meanRp[i] - meanR[i] * meanP[i]
    const covG = meanGp[i] - meanG[i] * meanP[i]
    const covB = meanBp[i] - meanB[i] * meanP[i]

    // Symmetric 3x3 covariance of the guide within the window, plus eps*I.
    const s00 = meanRR[i] - meanR[i] * meanR[i] + epsilon
    const s01 = meanRG[i] - meanR[i] * meanG[i]
    const s02 = meanRB[i] - meanR[i] * meanB[i]
    const s11 = meanGG[i] - meanG[i] * meanG[i] + epsilon
    const s12 = meanGB[i] - meanG[i] * meanB[i]
    const s22 = meanBB[i] - meanB[i] * meanB[i] + epsilon

    // Closed-form inverse via cofactors.
    const c00 = s11 * s22 - s12 * s12
    const c01 = s02 * s12 - s01 * s22
    const c02 = s01 * s12 - s02 * s11
    let determinant = s00 * c00 + s01 * c01 + s02 * c02

    if (Math.abs(determinant) < 1e-12) {
      aR[i] = 0
      aG[i] = 0
      aB[i] = 0
      b[i] = meanP[i]
      continue
    }
    determinant = 1 / determinant

    const c11 = s00 * s22 - s02 * s02
    const c12 = s02 * s01 - s00 * s12
    const c22 = s00 * s11 - s01 * s01

    aR[i] = (c00 * covR + c01 * covG + c02 * covB) * determinant
    aG[i] = (c01 * covR + c11 * covG + c12 * covB) * determinant
    aB[i] = (c02 * covR + c12 * covG + c22 * covB) * determinant
    b[i] = meanP[i] - aR[i] * meanR[i] - aG[i] * meanG[i] - aB[i] * meanB[i]
  }

  const meanAR = box(aR)
  const meanAG = box(aG)
  const meanAB = box(aB)
  const meanB2 = box(b)

  const output = new Float32Array(count)
  for (let i = 0; i < count; i += 1) {
    const value = meanAR[i] * ir[i] + meanAG[i] * ig[i] + meanAB[i] * ib[i] + meanB2[i]
    output[i] = value < 0 ? 0 : value > 1 ? 1 : value
  }

  return output
}

function multiply(a, b) {
  const out = new Float32Array(a.length)
  for (let i = 0; i < a.length; i += 1) out[i] = a[i] * b[i]
  return out
}

// Separable running-sum box filter, O(1) per pixel in the radius.
function boxFilter(source, width, height, radius) {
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

  for (let line = 0; line < lines; line += 1) {
    const base = line * lineStride
    let sum = 0
    for (let k = -radius; k <= radius; k += 1) {
      sum += src[base + clampIndex(k, last) * stride]
    }
    dst[base] = sum / window
    for (let i = 1; i < length; i += 1) {
      sum += src[base + clampIndex(i + radius, last) * stride]
      sum -= src[base + clampIndex(i - radius - 1, last) * stride]
      dst[base + i * stride] = sum / window
    }
  }
}

function clampIndex(value, last) {
  return value < 0 ? 0 : value > last ? last : value
}
