// Turns a depth ramp at an occlusion boundary back into a step.
//
// ---------------------------------------------------------------------------
// The cost being removed
// ---------------------------------------------------------------------------
// Depth Anything infers at 518px and the result is upsampled, so an occlusion
// boundary does not arrive as a step — it arrives as a ramp several pixels
// wide, and the guided filter (radius ~9-20px depending on the smoothing
// slider) leaves it that way, only moving it onto the true contour.
//
// The cut detector then fires across the WHOLE ramp, because the gradient is
// high along all of it. That is not wrong — the ramp is not geometry, it is the
// model's blur, and rendering it produces the stretched smear the cut exists to
// remove — but it means the discarded band is as wide as the ramp rather than
// as wide as the boundary. Measured on the reproduction fixture: the cut map
// marked 3.7% of the frame, and 1.77% of the reference view was replaced by the
// layer behind, an average band of 3.3px along a 584px silhouette. Every one of
// those pixels is real photograph thrown away and re-synthesised.
//
// It also looks worse than it needs to. A wide band's outer edge sits where the
// gradient happens to fall back under the threshold, which wanders — that is
// the sawtooth fringe visible along the silhouette in the rendered views.
//
// ---------------------------------------------------------------------------
// The operation
// ---------------------------------------------------------------------------
// A toggle filter (Kramer-Bruckner): in a window, take the local minimum and
// maximum, and snap each pixel to whichever it is nearer. Repeated application
// converges to a step at the ramp's midline. One pass is enough here.
//
// Applied ONLY where the cut detector already fires, which matters: the same
// operation across a slanted floor would staircase it into terraces. The cut
// detector's adaptive threshold and jump gate have already decided that these
// pixels sit on a real discontinuity, so this is a refinement of a decision
// that has been made, not a new one.
//
// The guided filter still runs first and still does its job. It decides WHERE
// the boundary is; this decides how sharp it is.

import { buildEdgeCutMap } from './edgeCutMap.js'

// Window half-width, in pixels at a 768px working size. Must cover the ramp:
// too small and the middle of a wide ramp sees only ramp and does not move.
const RADIUS_AT_768 = 6

export function sharpenDepthEdges(disparity, width, height, options = {}) {
  const count = width * height
  const scale = Math.max(0.5, Math.max(width, height) / 768)
  const radius = Math.max(2, Math.round((options.radius ?? RADIUS_AT_768) * scale))

  // Sensitivity 1 = the calibrated threshold, independent of the user's cut
  // slider. Sharpening should not move when that slider moves; the slider
  // decides how much to CUT, not where the boundaries are.
  const cut = buildEdgeCutMap(disparity, width, height, { sensitivity: 1 })
  const score = cut.score

  const low = new Float32Array(count)
  const high = new Float32Array(count)
  minMaxFilter(disparity, low, high, width, height, radius)

  const output = Float32Array.from(disparity)
  let snapped = 0

  for (let i = 0; i < count; i += 1) {
    if (score[i] <= 1) continue
    const v = disparity[i]
    const target = v - low[i] < high[i] - v ? low[i] : high[i]
    if (target !== v) snapped += 1
    output[i] = target
  }

  return { disparity: output, snapped }
}

// Separable min and max over a square window, computed together.
//
// O(1) per pixel in the radius via the van Herk / Gil-Werman prefix-suffix
// trick, so widening the window costs nothing — which matters because the
// window has to track the guided filter's radius and that follows a slider.
function minMaxFilter(source, low, high, width, height, radius) {
  const tempLow = new Float32Array(source.length)
  const tempHigh = new Float32Array(source.length)
  pass(source, tempLow, tempHigh, width, height, radius, true)
  // The vertical pass runs over the horizontal results: min of mins is the min
  // of the square, likewise for max.
  pass(tempLow, low, null, width, height, radius, false)
  pass(tempHigh, null, high, width, height, radius, false)
}

function pass(src, dstLow, dstHigh, width, height, radius, horizontal) {
  const length = horizontal ? width : height
  const lines = horizontal ? height : width
  const stride = horizontal ? 1 : width
  const lineStride = horizontal ? width : 1
  const window = radius * 2 + 1

  const prefixLow = new Float32Array(length)
  const suffixLow = new Float32Array(length)
  const prefixHigh = new Float32Array(length)
  const suffixHigh = new Float32Array(length)
  const line = new Float32Array(length)

  for (let l = 0; l < lines; l += 1) {
    const base = l * lineStride
    for (let i = 0; i < length; i += 1) line[i] = src[base + i * stride]

    for (let i = 0; i < length; i += 1) {
      const atBlockStart = i % window === 0
      prefixLow[i] = atBlockStart ? line[i] : Math.min(prefixLow[i - 1], line[i])
      prefixHigh[i] = atBlockStart ? line[i] : Math.max(prefixHigh[i - 1], line[i])
    }
    for (let i = length - 1; i >= 0; i -= 1) {
      const atBlockEnd = i % window === window - 1 || i === length - 1
      suffixLow[i] = atBlockEnd ? line[i] : Math.min(suffixLow[i + 1], line[i])
      suffixHigh[i] = atBlockEnd ? line[i] : Math.max(suffixHigh[i + 1], line[i])
    }

    for (let i = 0; i < length; i += 1) {
      const from = i - radius
      const to = i + radius
      const a = from < 0 ? 0 : from
      const b = to > length - 1 ? length - 1 : to
      if (dstLow) dstLow[base + i * stride] = Math.min(suffixLow[a], prefixLow[b])
      if (dstHigh) dstHigh[base + i * stride] = Math.max(suffixHigh[a], prefixHigh[b])
    }
  }
}
