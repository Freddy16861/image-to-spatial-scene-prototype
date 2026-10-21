// Removes depth that is a function of BRIGHTNESS rather than of geometry.
//
// ---------------------------------------------------------------------------
// The bias, stated precisely
// ---------------------------------------------------------------------------
// Monocular depth models read DARK as FAR. Three separate repairs already exist
// for three shapes it takes:
//
//   suppressTextureCopying   a colour edge with no depth edge under it
//   repairDepthIslands       a small enclosed flat plateau (the octopus eye)
//   growContaminatedRim      a dark rim attached to a bright object
//
// Each was written after the previous one failed to cover a new photograph, and
// a fourth shape — a LARGE dark region read as far — is still uncovered because
// repairDepthIslands caps island size at 2% of frame. Adding a fourth patch
// would be the same mistake a fourth time.
//
// So attack the bias itself. "Dark reads as far" is a statement that disparity
// is partly a linear function of luminance. That is directly measurable: in a
// local window, regress disparity on luma and look at how much of the variance
// luma explains. Real geometry has no reason to correlate with albedo — a white
// mug and a black mug at the same distance are at the same distance.
//
// Where luma explains the depth, subtract the part it explains:
//
//   d' = d - w * slope * (luma - localMeanLuma)
//
// This is size-agnostic (no 2% cap), shape-agnostic (no enclosure test), and
// aimed at the mechanism instead of at one of its silhouettes.
//
// ---------------------------------------------------------------------------
// What could go wrong, and the guards
// ---------------------------------------------------------------------------
// Two things genuinely correlate brightness with depth, and flattening them
// would be worse than the bias:
//
//   SHADING. A curved surface darkens toward its silhouette, where it is also
//   receding. The correlation is real and removing it would flatten every
//   sphere in every photograph. Guard: shading is SMOOTH and small in
//   amplitude. Only deviations above MIN_JUMP are touched, which is far above
//   any shading gradient across a window this size.
//
//   AERIAL PERSPECTIVE. Distant things are hazier and often darker, so the
//   correlation exists globally across a landscape. Guard: the window is local
//   (~3% of image height), so a gradient that takes the whole frame to develop
//   never appears inside one window.
//
// A third case is not a false positive but a genuine limit: a dark doorway into
// an unlit room IS far, and its pixels ARE dark. What separates it from the
// hallucination is that its depth is not PREDICTED by its brightness — inside
// the doorway the floor recedes while the luminance stays uniformly low, so the
// correlation is weak. The hallucination has depth tracking luma almost
// exactly. That is why the gate is on correlation strength rather than on
// darkness.
//
// NOT YET VALIDATED ON REAL PHOTOGRAPHS. The thresholds below are set from the
// reproduction fixtures only. See verification/fixtures/README.md — this is
// exactly the kind of change that needs real fixtures before it is trusted, and
// it is off by default until it has them.

// Correlation below this is treated as coincidence and left alone. High on
// purpose: the cost of a false positive here is a flattened surface.
const CORR_MIN = 0.72

// Luma-explained deviation below this is shading or noise, not the bias.
// 0.12 disparity is roughly 8px of parallax smear at the default budget, i.e.
// the point where a mistake becomes visible.
const MIN_JUMP = 0.12

// How much of the explained component to remove once both gates open.
const STRENGTH = 0.9

export function windowRadius(height) {
  return Math.max(3, Math.round(height * 0.03))
}

export function removeAlbedoBias(disparity, rgba, width, height, options = {}) {
  const count = width * height
  const radius = options.radius ?? windowRadius(height)
  const corrMin = options.corrMin ?? CORR_MIN
  const minJump = options.minJump ?? MIN_JUMP
  const strength = options.strength ?? STRENGTH

  const luma = new Float32Array(count)
  for (let i = 0; i < count; i += 1) {
    luma[i] = (rgba[i * 4] * 0.2126 + rgba[i * 4 + 1] * 0.7152 + rgba[i * 4 + 2] * 0.0722) / 255
  }

  const lumaSquared = new Float32Array(count)
  const depthSquared = new Float32Array(count)
  const product = new Float32Array(count)
  for (let i = 0; i < count; i += 1) {
    lumaSquared[i] = luma[i] * luma[i]
    depthSquared[i] = disparity[i] * disparity[i]
    product[i] = luma[i] * disparity[i]
  }

  const meanL = boxMean(luma, width, height, radius)
  const meanD = boxMean(disparity, width, height, radius)
  const meanLL = boxMean(lumaSquared, width, height, radius)
  const meanDD = boxMean(depthSquared, width, height, radius)
  const meanLD = boxMean(product, width, height, radius)

  const output = Float32Array.from(disparity)
  let corrected = 0
  let strongest = 0

  for (let i = 0; i < count; i += 1) {
    const varL = meanLL[i] - meanL[i] * meanL[i]
    const varD = meanDD[i] - meanD[i] * meanD[i]
    if (varL < 1e-6 || varD < 1e-8) continue

    const cov = meanLD[i] - meanL[i] * meanD[i]
    const corr = cov / Math.sqrt(varL * varD)
    // Only the bias direction: brighter reading as nearer. A negative
    // correlation (dark thing in front of a bright wall) is ordinary and must
    // not be "corrected" into nonsense.
    if (corr < corrMin) continue

    const slope = cov / varL
    const explained = slope * (luma[i] - meanL[i])
    if (Math.abs(explained) < minJump) continue

    output[i] = disparity[i] - strength * explained
    corrected += 1
    strongest = Math.max(strongest, Math.abs(explained))
  }

  return { disparity: output, corrected, strongest, radius }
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
