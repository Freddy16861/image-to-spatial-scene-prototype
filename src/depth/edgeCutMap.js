// Adaptive depth-discontinuity detection.
//
// ---------------------------------------------------------------------------
// Why the global threshold failed
// ---------------------------------------------------------------------------
// The old rule cut a triangle when the disparity *span across that one triangle*
// exceeded a global constant. That measurement is blind to ramps.
//
// Depth Anything infers at 518x518 and its output is upsampled, so a silhouette
// does not arrive as a step — it arrives as a ramp 8-24px wide. A 0.45 disparity
// jump spread over a 24px ramp is only ~0.037 per 2px grid cell. At a global
// threshold of 0.150 *nothing* on that ramp gets cut, and all ten cells across
// it stretch into the grey smear. Measured, on this exact code:
//
//   model ramp   cut cells @0.150   stretched cells @0.150
//        4px            2                  1  (=  2px smear)
//       16px            3                  4  (=  8px smear)
//       24px            0                 10  (= 20px smear)
//
// Lowering the global threshold instead over-cuts every gently slanted surface,
// because a receding floor also accumulates span over distance.
//
// ---------------------------------------------------------------------------
// What replaces it
// ---------------------------------------------------------------------------
// Measure the depth GRADIENT (disparity per pixel), not the span. A ramp has a
// large gradient along its entire width, so every cell across it is caught. A
// slanted floor has a small, steady gradient no matter how much total depth it
// covers, so it is never cut.
//
// The threshold is local, not global: a surface is discontinuous when its
// gradient is much larger than the gradient typical of its own neighbourhood.
//
//   threshold(x) = max(ABSOLUTE_FLOOR, RELATIVE_K * localMeanGradient(x))
//   score(x)     = gradient(x) / threshold(x) * sensitivity
//   cut          = score > 1
//
// ABSOLUTE_FLOOR stops noise in a flat wall from being read as structure.
// RELATIVE_K is what makes it adaptive: in a busy region the bar rises, in a
// smooth region it drops.

// ---------------------------------------------------------------------------
// Resolution independence
// ---------------------------------------------------------------------------
// All three constants below are in PIXELS or per-pixel units, tuned at a
// 768px working resolution. The same physical silhouette at 1024px has a
// proportionally wider ramp and therefore a proportionally SMALLER per-pixel
// gradient — measured in the field as 15k+ stretched triangles at the High
// preset while Medium was clean.
//
// The RELATIVE_K term survives resolution changes on its own (both the local
// gradient and its baseline shrink by the same factor, the ratio cancels).
// What breaks is everything with pixel units: ABSOLUTE_FLOOR (per-pixel
// gradient), GRADIENT_STEP and BASELINE_RADIUS (pixel windows). Those are
// rescaled by `scale` = workingResolution / 768, supplied by the caller.

// ---------------------------------------------------------------------------
// Why the baseline is a TRUNCATED mean (post-mortem of a real failure)
// ---------------------------------------------------------------------------
// The first version used a plain local mean of the gradient as the baseline.
// That worked on test scenes with smooth backgrounds and failed completely on
// a real hardware-store interior: 33 triangles cut, 17001 left stretching.
//
// The flaw is self-inflation. In a cluttered scene (shelves of boxes at
// slightly different depths) genuine small discontinuities are EVERYWHERE, so
// the mean gradient in any window is high, the relative threshold K*mean rises
// above the silhouette's own gradient, and the detector concludes that nothing
// is an outlier — precisely because everything is an edge. Measured: the
// counter silhouette scored 0.91 in clutter with the old K=6 mean baseline.
//
// The fix: clamp the gradient at the absolute floor BEFORE averaging. Strong
// edges then contribute at most FLOOR to the baseline, so they cannot raise
// their own bar; what remains of the relative term is its actual job —
// detecting when the whole map is noisy (heuristic preview depth) — for which
// the clamped mean is exactly the right statistic. The bar is bounded at
// RELATIVE_K * FLOOR regardless of scene business.

// Disparity-per-pixel below which nothing is ever a discontinuity, AT THE
// 768px reference. A receding floor spans ~0.55 disparity over ~700px
// (0.0008/px); real occlusion edges after guided filtering run 0.02+/px.
const ABSOLUTE_FLOOR = 0.008

// Multiplier on the clamped baseline. Bounds the busiest-scene threshold at
// RELATIVE_K * ABSOLUTE_FLOOR, which must stay below real silhouette
// gradients (~0.02/px) — that ceiling is why this is 2, not 6.
const RELATIVE_K = 2

// Pixel windows at the 768px reference.
const BASELINE_RADIUS = 24
const GRADIENT_STEP = 2

// ---------------------------------------------------------------------------
// The jump gate: cutting is a trade, not a detection
// ---------------------------------------------------------------------------
// A cut replaces a stretched triangle with a hole plus synthesised fill. That
// trade only pays off when the stretch would be large. The parallax error a
// stretched triangle causes is proportional to the disparity JUMP it spans:
// at the maximum camera excursion the on-screen smear is roughly
//
//   smear_px ≈ Δdisparity × worstCaseGap ≈ Δd × 66px  (768-tall image)
//
// So a Δd = 0.03 seam between two boxes on a shelf smears ~2px — invisible —
// while cutting it opens a hole that some layer has to fill. A pile of
// machines contains hundreds of such seams; cutting them all shredded the
// scene into confetti backed by mush (measured: 23.5k cuts, image unusable).
//
// Gradient alone cannot tell these apart: a small step over 2px has a huge
// gradient. The gate therefore measures the local disparity SPAN (max − min
// in a window wide enough to straddle the whole ramp) and scales the score to
// zero when the total jump is too small to be worth a hole.
const JUMP_WINDOW = 8 // px at reference; straddles a 16px ramp from its centre
const JUMP_GATE_LOW = 0.05 // below this Δd, never cut (smear ≤ ~3px)
const JUMP_GATE_HIGH = 0.1 // above this Δd, gate fully open (smear ≥ ~7px)

// Reference the constants were tuned at (longest image side).
export const CUT_REFERENCE_SIZE = 768

export function buildEdgeCutMap(disparity, width, height, options = {}) {
  const sensitivity = Math.max(0.05, options.sensitivity ?? 1)
  const scale = Math.max(0.5, options.scale ?? Math.max(width, height) / CUT_REFERENCE_SIZE)
  const gradientStep = Math.max(1, Math.round(GRADIENT_STEP * scale))
  const baselineRadius = Math.max(4, Math.round(BASELINE_RADIUS * scale))
  const absoluteFloor = ABSOLUTE_FLOOR / scale
  const count = width * height

  const gradient = new Float32Array(count)
  const lastX = width - 1
  const lastY = height - 1

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const x0 = x - gradientStep < 0 ? 0 : x - gradientStep
      const x1 = x + gradientStep > lastX ? lastX : x + gradientStep
      const y0 = y - gradientStep < 0 ? 0 : y - gradientStep
      const y1 = y + gradientStep > lastY ? lastY : y + gradientStep

      const dx = (disparity[y * width + x1] - disparity[y * width + x0]) / Math.max(1, x1 - x0)
      const dy = (disparity[y1 * width + x] - disparity[y0 * width + x]) / Math.max(1, y1 - y0)

      gradient[y * width + x] = Math.sqrt(dx * dx + dy * dy)
    }
  }

  // Truncated mean: strong edges saturate at the floor and cannot inflate the
  // baseline. See the header comment for why the plain mean failed.
  const clamped = new Float32Array(count)
  for (let i = 0; i < count; i += 1) {
    clamped[i] = gradient[i] < absoluteFloor ? gradient[i] : absoluteFloor
  }
  const baseline = boxMean(clamped, width, height, baselineRadius)

  // Local disparity span for the jump gate.
  const jumpRadius = Math.max(3, Math.round(JUMP_WINDOW * scale))
  const scratch = new Float32Array(count)
  const localMax = new Float32Array(count)
  const localMin = new Float32Array(count)
  extremaPass(disparity, scratch, width, height, jumpRadius, true, true)
  extremaPass(scratch, localMax, width, height, jumpRadius, false, true)
  extremaPass(disparity, scratch, width, height, jumpRadius, true, false)
  extremaPass(scratch, localMin, width, height, jumpRadius, false, false)

  const score = new Float32Array(count)
  // Retained for diagnostics: the score the pixel would have had if the jump
  // gate had not intervened. The difference between cutPixels and
  // ungatedCutPixels is exactly how much the gate is suppressing — the single
  // most useful number when cuts unexpectedly go to zero.
  const ungatedScore = new Float32Array(count)
  const threshold = new Float32Array(count)
  const jumpSpan = new Float32Array(count)

  let cutPixels = 0
  let ungatedCutPixels = 0

  for (let i = 0; i < count; i += 1) {
    const local = RELATIVE_K * baseline[i]
    const bar = local > absoluteFloor ? local : absoluteFloor
    threshold[i] = bar

    const jump = localMax[i] - localMin[i]
    jumpSpan[i] = jump
    const t = (jump - JUMP_GATE_LOW) / (JUMP_GATE_HIGH - JUMP_GATE_LOW)
    const gate = t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t)

    const ungated = (gradient[i] / bar) * sensitivity
    ungatedScore[i] = ungated
    if (ungated > 1) ungatedCutPixels += 1

    const value = ungated * gate
    score[i] = value
    if (value > 1) cutPixels += 1
  }

  return {
    score,
    gradient,
    baseline,
    threshold,
    jumpSpan,
    ungatedScore,
    cutPixels,
    ungatedCutPixels,
    scale,
    absoluteFloor
  }
}

// Sliding-window max/min via a monotonic deque, O(1) per pixel in the radius.
function extremaPass(src, dst, width, height, radius, horizontal, wantMax) {
  const length = horizontal ? width : height
  const lines = horizontal ? height : width
  const stride = horizontal ? 1 : width
  const lineStride = horizontal ? width : 1
  const deque = new Int32Array(length)

  for (let line = 0; line < lines; line += 1) {
    const base = line * lineStride
    let head = 0
    let tail = 0
    let next = 0

    for (let i = 0; i < length; i += 1) {
      const high = Math.min(length - 1, i + radius)
      while (next <= high) {
        const value = src[base + next * stride]
        while (tail > head) {
          const incumbent = src[base + deque[tail - 1] * stride]
          if (wantMax ? incumbent <= value : incumbent >= value) tail -= 1
          else break
        }
        deque[tail++] = next
        next += 1
      }
      while (deque[head] < i - radius) head += 1
      dst[base + i * stride] = src[base + deque[head] * stride]
    }
  }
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
