// Derives every pipeline parameter from the depth map, so the user never has
// to touch a slider.
//
// The sliders were never a feature — they were an admission that nothing knew
// what the right value was. Every constant below is derived from a statistic
// that actually predicts the failure it guards against, and each decision
// carries a human-readable reason so the status bar can explain itself.
//
// Everything here reads the CONDITIONED disparity (post normalisation and
// filtering), because that is what the rest of the pipeline consumes.

import { buildEdgeCutMap } from './edgeCutMap.js'

const HISTOGRAM_BINS = 128

// Only SHAPE statistics are used, never scale.
//
// Two dead ends were tried first, both worth recording:
//
//   "p95 − p5 of the disparity" — meaningless. robustNormalize stretches every
//   image to [0, 1], so a flat shopfront and a deep corridor both measure ~0.9.
//
//   "signal-to-noise of the raw model output" — unmeasurable here. Depth
//   Anything emits relative inverse depth with no units, and the synthetic
//   scenes available for calibration are analytic (zero noise), which sends the
//   ratio to six figures. Nothing could be calibrated against it.
//
// What survives normalisation is the histogram's shape: how many depth
// populations there are, and how much of the image sits outside the dominant
// one. Those are dimensionless fractions, so their thresholds mean the same
// thing on every image.
// Halves each dimension by averaging 2x2 blocks. Used to run the probe pass
// cheaply — see probeScale() below.
function halve(disparity, rgba, width, height) {
  const w = width >> 1
  const h = height >> 1
  const depth = new Float32Array(w * h)
  const pixels = rgba ? new Uint8ClampedArray(w * h * 4) : null
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const a = (y * 2) * width + x * 2
      const b = a + 1
      const c = a + width
      const d = c + 1
      depth[y * w + x] = (disparity[a] + disparity[b] + disparity[c] + disparity[d]) / 4
      if (!pixels) continue
      for (let k = 0; k < 3; k += 1) {
        pixels[(y * w + x) * 4 + k] =
          (rgba[a * 4 + k] + rgba[b * 4 + k] + rgba[c * 4 + k] + rgba[d * 4 + k]) / 4
      }
      pixels[(y * w + x) * 4 + 3] = 255
    }
  }
  return { depth, rgba: pixels, width: w, height: h }
}

// Prepares the inputs for a probe pass at half resolution.
//
// Auto-configuration needs a CONDITIONED depth map to measure, but the map it
// measures is thrown away — the real one is rebuilt with the parameters this
// chooses. At 1024x768 that discarded pass cost 588ms of a 2119ms time to first
// interactive frame: 28% of the wait, for a result nobody sees.
//
// Halving is safe because every statistic here is deliberately scale free:
//
//   describeDepth   histogram shape and diversity — dimensionless fractions
//   describeGradient percentiles compared against buildEdgeCutMap's own floor,
//                   and that floor is already rescaled by scale = size/768, so
//                   gradient/floor is invariant. (Same reason the cut detector
//                   behaves the same at 768 and 1024 — see CUT_REFERENCE_SIZE.)
//
// Below 512 on the long edge it is not worth it: the pass is already fast and
// the histogram starts to lose the small populations layer count depends on.
export function probeInputs(rawDepth, rgba, width, height) {
  if (Math.max(width, height) < 512) return { depth: rawDepth, rgba, width, height }
  return halve(rawDepth, rgba, width, height)
}

export function analyzeAndConfigure(disparity, width, height) {
  const stats = describeDepth(disparity)
  const gradient = describeGradient(disparity, width, height)

  const layers = chooseLayerCount(stats)
  const strength = chooseDepthStrength(stats)
  const sensitivity = chooseCutSensitivity(gradient)
  const smooth = chooseSmoothing(gradient)

  return {
    stats,
    gradient,
    settings: {
      layerCount: layers.value,
      depthStrength: strength.value,
      cutSensitivity: sensitivity.value,
      depthSmooth: smooth.value
      // perspective stays fixed at 52 and inpainter is decided later, once the
      // hole masks exist (see chooseInpainter).
    },
    reasons: {
      layerCount: layers.why,
      depthStrength: strength.why,
      cutSensitivity: sensitivity.why,
      depthSmooth: smooth.why
    }
  }
}

// ---------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------

function describeDepth(disparity) {
  const histogram = new Float64Array(HISTOGRAM_BINS)
  for (let i = 0; i < disparity.length; i += 1) {
    const v = disparity[i]
    const bin = v <= 0 ? 0 : v >= 1 ? HISTOGRAM_BINS - 1 : (v * HISTOGRAM_BINS) | 0
    histogram[bin] += 1
  }
  for (let b = 0; b < HISTOGRAM_BINS; b += 1) histogram[b] /= disparity.length

  const quantile = (q) => {
    let running = 0
    for (let b = 0; b < HISTOGRAM_BINS; b += 1) {
      running += histogram[b]
      if (running >= q) return (b + 0.5) / HISTOGRAM_BINS
    }
    return 1
  }

  // Depth diversity: the share of the image that does NOT sit in the dominant
  // depth population. Dimensionless, so its thresholds transfer between images.
  // A flat wall concentrates almost everything in one mode (diversity → 0); a
  // corridor spreads across the range (diversity → 1).
  let dominant = 0
  for (let b = 1; b < HISTOGRAM_BINS; b += 1) {
    if (histogram[b] > histogram[dominant]) dominant = b
  }
  const BAND = 8 // ±6% of the disparity range counts as "the same surface"
  let concentration = 0
  for (let b = Math.max(0, dominant - BAND); b <= Math.min(HISTOGRAM_BINS - 1, dominant + BAND); b += 1) {
    concentration += histogram[b]
  }

  return {
    p5: quantile(0.05),
    p95: quantile(0.95),
    diversity: 1 - concentration,
    peaks: countPeaks(histogram),
    histogram
  }
}

// Peaks of the smoothed histogram. Smoothing first matters: the raw histogram
// of a real depth map is spiky enough that almost every bin is a local maximum.
function countPeaks(histogram) {
  const smooth = new Float64Array(histogram.length)
  const radius = 3
  for (let b = 0; b < histogram.length; b += 1) {
    let sum = 0
    let n = 0
    for (let k = -radius; k <= radius; k += 1) {
      const s = b + k
      if (s < 0 || s >= histogram.length) continue
      sum += histogram[s]
      n += 1
    }
    smooth[b] = sum / n
  }

  let peak = 0
  for (const v of smooth) peak = Math.max(peak, v)
  const floor = peak * 0.18 // ignore ripples that carry almost no pixels

  let count = 0
  let lastPeakBin = -Infinity
  // Bins 0 and N-1 must be included. Normalisation pushes the nearest and
  // furthest populations hard against the ends of the range, so a bimodal
  // scene puts BOTH its modes exactly where an interior-only scan cannot see
  // them — which is why this returned 1 for every image.
  for (let b = 0; b < smooth.length; b += 1) {
    if (smooth[b] < floor) continue
    const left = b === 0 ? -Infinity : smooth[b - 1]
    const right = b === smooth.length - 1 ? -Infinity : smooth[b + 1]
    if (smooth[b] <= left || smooth[b] < right) continue
    // Two maxima a few bins apart are one lobe, not two depth populations.
    if (b - lastPeakBin < 8) continue
    lastPeakBin = b
    count += 1
  }
  return Math.max(1, count)
}

function describeGradient(disparity, width, height) {
  const map = buildEdgeCutMap(disparity, width, height, { sensitivity: 1 })
  const sampled = new Float32Array(Math.ceil(map.gradient.length / 3))
  for (let i = 0, j = 0; i < map.gradient.length; i += 3, j += 1) sampled[j] = map.gradient[i]
  sampled.sort()
  const at = (q) => sampled[Math.min(sampled.length - 1, Math.floor(q * sampled.length))]
  return { p50: at(0.5), p90: at(0.9), p95: at(0.95), p99: at(0.99), floor: map.absoluteFloor }
}

// ---------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------

function chooseLayerCount({ peaks, diversity }) {
  // Layers only pay for themselves when there are distinct depth populations to
  // separate. A flat shopfront split into 4 bands just makes 3 empty layers.
  const pct = (diversity * 100).toFixed(0)
  if (diversity < 0.25) {
    return { value: 2, why: `${pct}% 的画面在同一深度族，接近平面场景，2 层足够` }
  }
  if (peaks >= 3 || diversity > 0.7) {
    return { value: 4, why: `${peaks} 个深度族、${pct}% 分散在主族之外，纵深场景，4 层` }
  }
  return { value: 3, why: `${peaks} 个深度族、${pct}% 分散在主族之外，前后景分明，3 层` }
}

function chooseDepthStrength({ diversity }) {
  // Pushing parallax on a flat scene does not create depth — there is nothing
  // to move relative to anything else — it only widens the disocclusion gaps
  // until the synthesised fill shows.
  const pct = (diversity * 100).toFixed(0)
  if (diversity > 0.6) return { value: 0.95, why: `${pct}% 的画面分布在多个深度上，纵深充足，强度 0.95` }
  if (diversity > 0.3) return { value: 0.8, why: `${pct}% 的画面分布在多个深度上，中等纵深，强度 0.80` }
  return { value: 0.55, why: `仅 ${pct}% 脱离主深度族，硬撑视差只会露馅，强度降到 0.55` }
}

function chooseCutSensitivity({ p95, floor }) {
  // Calibrate so the p95 gradient lands just above the cut threshold: the
  // steepest 5% of the image is what silhouettes are made of.
  const target = 1.15
  const raw = (target * floor) / Math.max(1e-6, p95)
  const value = clamp(round2(raw), 0.35, 1.2)
  return {
    value,
    why: `梯度 p95=${p95.toFixed(4)}，标定灵敏度 ${value}（使最陡的 5% 刚好越过裁切线）`
  }
}

function chooseSmoothing({ p50, floor }) {
  // A noisy depth map has a high median gradient in regions that should be
  // flat. That is the signal for more smoothing, not the peak gradient.
  const noise = p50 / floor
  if (noise > 0.35) return { value: 0.8, why: `中位梯度偏高（${noise.toFixed(2)}×下限），噪声大，平滑 0.80` }
  if (noise > 0.15) return { value: 0.6, why: `噪声中等（${noise.toFixed(2)}×下限），平滑 0.60` }
  return { value: 0.45, why: `深度图干净（${noise.toFixed(2)}×下限），平滑 0.45 保留细节` }
}

// Decided after decomposition, because it needs the actual hole masks.
// Decided on BAND WIDTH, against PatchMatch's own reach.
//
// Two wrong measures were tried first:
//
//   Hole AREA — disocclusion puts a band around every silhouette, so the total
//   is 20–86% of the image on ordinary photographs. A 3% threshold calls
//   everything "large" and always picks the 200MB model.
//
//   Hole THICKNESS — an occluded layer's full hole can be hundreds of pixels
//   thick behind a large foreground object, but that interior is never visible
//   and is never sent to the inpainter. Only the band is.
//
// What is actually inpainted is a ribbon of width ≈ 1.5 × fillRadius, with real
// texture on its outer side. The question is whether PatchMatch can bridge it.
// Its reach is set by its own construction: 7px patches over a 4-level pyramid
// bridges roughly 7 × 2³ ≈ 56px before it starts streaking.
//
// NOTE: this threshold is derived from the algorithm's reach, not calibrated on
// real photographs — the synthetic scenes available here all exceed it, so they
// cannot discriminate. Revisit once there are real results to compare.
const PATCHMATCH_REACH_PX = 56

// ---------------------------------------------------------------------------
// Reading the photograph, not just the depth map
// ---------------------------------------------------------------------------
// Band width alone is a poor predictor. It answers "is the hole wider than
// PatchMatch can bridge", which matters, but it is blind to the question that
// decides the result: is there anything worth copying?
//
// PatchMatch is a COPYING algorithm with no model of the world, so what decides
// its result is not the object's identity but two properties of the pixels
// around the hole. A photo of leaves and a photo of gravel behave identically
// here; two photos of the same building do not. Both are measured from pixels
// already in memory — no classifier, no download, a few milliseconds. A
// semantic label ("this is a kitchen") costs 15-150MB and answers neither.
//
// The rule is a CONJUNCTION, and it took three tries to get there. Measured on
// six synthetic ribbons:
//
//   纹理        拷贝误差   粗尺度结构   PatchMatch 实际表现
//   碎石          1.00       0.00       好 —— 统计上任意一块都能替代
//   白噪声        1.00       0.01       好 —— 同上
//   棋盘          0.00       0.33       好 —— 完全重复，随便抄
//   条纹          0.00       0.03       好 —— 周期性，随便抄
//   平滑团块      0.06       0.99       好 —— 太平滑，抄什么都对
//   人脸          0.84       0.61       坏 —— 有真实形状，且不重复
//
// Two rejected attempts, both worth keeping:
//
//   "拷贝误差高就上重模型" — sends gravel and white noise to a 200MB model.
//   They score 1.00 because no patch repeats EXACTLY, but every patch is
//   statistically interchangeable, which is precisely the case copying is for.
//
//   "方向一致性高就上重模型" — structure-tensor coherence separates lines from
//   isotropic texture beautifully (条纹 1.00 vs 其余 < 0.18) and is still the
//   wrong trigger: perfectly periodic stripes score 1.00 on coherence and 0.00
//   on copy error, i.e. they are trivially copyable. Coherence answers "is
//   there a line", not "will copying break it". It was measured, it did not
//   discriminate, so it is not in the decision.
//
// What survives: copying fails only where there is REAL COARSE STRUCTURE that
// does NOT repeat. Either alone is harmless.
//
// Thresholds sit in the gap the measurements left (人脸 0.84/0.61 on one side,
// 棋盘 0.33 and 平滑团块 0.06 on the other). Calibrated on synthetic ribbons,
// not on real photographs — same caveat as PATCHMATCH_REACH_PX.

// Median best-match error between a patch in the ring around the hole and the
// rest of the known region, normalised by the patch's own variance. 0 = a
// near-identical patch exists elsewhere; 1 = nothing resembles it.
const COPY_ERROR_MAX = 0.5

// Share of local contrast that survives a 4x blur. Fine stochastic texture
// averages away; real shapes do not.
const STRUCTURE_MAX = 0.45

const RING_RADIUS = 12
const PATCH = 7
const PROBE_PATCHES = 48
const CANDIDATES_PER_PROBE = 160

// Deterministic, so the same photograph always produces the same decision and
// the regression suite is not flaky. Math.random() here would mean the HUD
// occasionally disagreed with itself on a reload.
function seededRandom(seed) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 4294967296
  }
}

// Describes the photograph immediately around one layer's fill band.
// Returns null when pixel data is not available (the regression suite feeds
// fabricated layer stubs, and band width alone still has to work).
export function describeFillContext(layer, width, height) {
  const { pixels, band } = layer
  if (!pixels || !band) return null
  const mask = layer.fillMask ?? band
  const count = width * height

  const luma = new Float32Array(count)
  for (let i = 0; i < count; i += 1) {
    luma[i] = (pixels[i * 4] * 0.2126 + pixels[i * 4 + 1] * 0.7152 + pixels[i * 4 + 2] * 0.0722) / 255
  }

  // The ring: known pixels within RING_RADIUS of the band. This is exactly the
  // material PatchMatch would be copying FROM, so it is the material to judge.
  const distance = new Int32Array(count).fill(-1)
  const queue = new Int32Array(count)
  let head = 0
  let tail = 0
  for (let i = 0; i < count; i += 1) {
    if (band[i]) {
      distance[i] = 0
      queue[tail++] = i
    }
  }
  const ring = []
  while (head < tail) {
    const index = queue[head++]
    const d = distance[index]
    if (d >= RING_RADIUS) continue
    const x = index % width
    const y = (index / width) | 0
    for (let n = 0; n < 4; n += 1) {
      const nx = x + (n === 0 ? -1 : n === 1 ? 1 : 0)
      const ny = y + (n === 2 ? -1 : n === 3 ? 1 : 0)
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
      const neighbour = ny * width + nx
      if (distance[neighbour] >= 0) continue
      distance[neighbour] = d + 1
      queue[tail++] = neighbour
      if (!mask[neighbour]) ring.push(neighbour)
    }
  }
  if (ring.length < PATCH * PATCH * 4) return null

  return {
    copyError: measureCopyError(luma, ring, mask, width, height),
    structure: measureStructureRetention(luma, ring, width, height),
    ringPixels: ring.length
  }
}

// How much of the local contrast survives being blurred to a quarter scale.
//
// This exists because `copyError` alone cannot tell the two cases apart that
// matter most. Measured on synthetic ribbons:
//
//   gravel  copyError 1.00     noise  copyError 1.00     face  copyError 0.84
//
// The first two are exactly what PatchMatch is FOR — no exact patch repeats,
// but every patch is statistically interchangeable, so copying is invisible.
// The third is the case where copying visibly fails. An unrepeatable-patch test
// scores all three the same and would send stochastic texture to a 200MB model
// for nothing.
//
// Scale separates them. Fine stochastic texture averages away under a 4x blur;
// real shapes — a face, a sign, a window frame — survive it. So "nothing to
// copy" only counts as a problem when there is coarse structure there to get
// wrong.
function measureStructureRetention(luma, ring, width, height) {
  const blur = boxBlur(luma, width, height, 4)
  let meanFull = 0
  let meanCoarse = 0
  for (const index of ring) {
    meanFull += luma[index]
    meanCoarse += blur[index]
  }
  meanFull /= ring.length
  meanCoarse /= ring.length

  let varFull = 0
  let varCoarse = 0
  for (const index of ring) {
    varFull += (luma[index] - meanFull) ** 2
    varCoarse += (blur[index] - meanCoarse) ** 2
  }
  if (varFull < 1e-9) return 0
  return Math.min(1, varCoarse / varFull)
}

function boxBlur(source, width, height, radius) {
  const temporary = new Float32Array(source.length)
  const output = new Float32Array(source.length)
  const pass = (src, dst, horizontal) => {
    const length = horizontal ? width : height
    const lines = horizontal ? height : width
    const stride = horizontal ? 1 : width
    const lineStride = horizontal ? width : 1
    const last = length - 1
    const clamp = (v) => (v < 0 ? 0 : v > last ? last : v)
    const window = radius * 2 + 1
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
  pass(source, temporary, true)
  pass(temporary, output, false)
  return output
}

// "If PatchMatch ran here, would it find anything?" Take patches from the ring,
// search the known region for the best match, and report the median normalised
// error. This is the same question PatchMatch asks, answered once, cheaply,
// before committing to it.
function measureCopyError(luma, ring, mask, width, height) {
  const half = PATCH >> 1
  const random = seededRandom(0x5eed)
  const usable = ring.filter((index) => {
    const x = index % width
    const y = (index / width) | 0
    return x >= half && y >= half && x < width - half && y < height - half
  })
  if (usable.length === 0) return 1

  const patchAt = (index, out) => {
    const x = index % width
    const y = (index / width) | 0
    let mean = 0
    let k = 0
    for (let dy = -half; dy <= half; dy += 1) {
      for (let dx = -half; dx <= half; dx += 1) {
        const s = (y + dy) * width + (x + dx)
        if (mask[s]) return false // never sample invented pixels
        out[k] = luma[s]
        mean += out[k]
        k += 1
      }
    }
    mean /= k
    // Mean-removed: matching should be about texture, not exposure.
    for (let i = 0; i < k; i += 1) out[i] -= mean
    return true
  }

  const probe = new Float32Array(PATCH * PATCH)
  const candidate = new Float32Array(PATCH * PATCH)
  const errors = []

  for (let p = 0; p < PROBE_PATCHES && errors.length < PROBE_PATCHES; p += 1) {
    const source = usable[(random() * usable.length) | 0]
    if (!patchAt(source, probe)) continue

    let variance = 0
    for (const v of probe) variance += v * v
    if (variance < 1e-6) continue // flat patch: trivially copyable, uninformative

    let best = Infinity
    for (let c = 0; c < CANDIDATES_PER_PROBE; c += 1) {
      const x = half + ((random() * (width - PATCH)) | 0)
      const y = half + ((random() * (height - PATCH)) | 0)
      const index = y * width + x
      if (Math.abs(index - source) < PATCH) continue // do not match a patch to itself
      if (!patchAt(index, candidate)) continue
      let ssd = 0
      for (let i = 0; i < probe.length; i += 1) ssd += (probe[i] - candidate[i]) ** 2
      if (ssd < best) best = ssd
    }
    if (best < Infinity) errors.push(best / variance)
  }

  if (errors.length === 0) return 1
  errors.sort((a, b) => a - b)
  return Math.min(1, errors[errors.length >> 1])
}

// Without GPU acceleration LaMa costs ~75s per layer instead of ~3s. A quality
// decision that ignores a 25x cost difference is not a decision, it is a trap:
// a band 1px over the threshold bought a five-minute wait for an improvement
// nobody asked for. When the only backend is single-threaded wasm, LaMa has to
// be clearly necessary, not marginally better.
const SLOW_BACKEND_MULTIPLIER = 2

// ONE chooser. There were two — `chooseInpainter` and `chooseInpainterWithMigan`
// — with divergent logic (only one handled a known-dead LaMa), divergent
// languages in their reasons, and one fatal property: the app called
// `chooseInpainterWithMigan` while the regression suite tested `chooseInpainter`.
// The suite was green about a function nobody ran. Same failure shape as the
// rigged `check()` and the hardcoded HUD lines: an assumption sitting between
// what is asserted and what actually happens.
export function chooseInpainter(
  layers,
  width,
  height,
  { accelerated = true, lamaUnavailable = null, miganUnavailable = null } = {}
) {
  const occluded = layers.filter((layer) => layer.bandPixels > 0)
  if (occluded.length === 0) {
    return { value: 'patchmatch', why: '没有可见空洞，填充器无关紧要' }
  }

  const widestRadius = Math.max(...occluded.map((layer) => layer.fillRadius))
  const bandWidth = Math.round(widestRadius * 1.5)
  const bandPixels = occluded.reduce((sum, layer) => sum + layer.bandPixels, 0)
  const share = ((bandPixels / (width * height)) * 100).toFixed(0)
  const bar = accelerated ? PATCHMATCH_REACH_PX : PATCHMATCH_REACH_PX * SLOW_BACKEND_MULTIPLIER
  const backendNote = accelerated ? '' : `（无 GPU 加速，重模型门槛提高到 ${bar}px）`

  // Judge the widest band's surroundings — that is the layer a heavy model
  // would be spent on. Null when there is no pixel data (unit tests).
  const widest = occluded.find((layer) => layer.fillRadius === widestRadius)
  const context = describeFillContext(widest, width, height)

  const reasons = []
  let needsHeavy = false
  if (bandWidth > bar) {
    needsHeavy = true
    reasons.push(`补全带 ${bandWidth}px 超过 PatchMatch 射程 ${bar}px${backendNote}`)
  }
  // Conjunction, not two independent triggers: unrepeatable fine texture is
  // what PatchMatch is for, and repeating coarse structure is trivial for it.
  // Only both together defeat copying. See the table above.
  if (context && context.copyError > COPY_ERROR_MAX && context.structure > STRUCTURE_MAX) {
    needsHeavy = true
    reasons.push(
      `洞边有不重复的粗尺度结构（拷贝误差 ${context.copyError.toFixed(2)} > ${COPY_ERROR_MAX}，` +
        `粗结构 ${context.structure.toFixed(2)} > ${STRUCTURE_MAX}），拷贝没有可用素材`
    )
  }

  if (!needsHeavy) {
    const detail = context
      ? `补全带 ${bandWidth}px；洞边拷贝误差 ${context.copyError.toFixed(2)}、粗结构 ${context.structure.toFixed(2)}，属于可拷贝纹理`
      : `补全带 ${bandWidth}px，未超过阈值 ${bar}px${backendNote}`
    return { value: 'patchmatch', why: `${detail} → PatchMatch（约 1s）。补全带占画面 ${share}%` }
  }

  const cause = reasons.join('；')
  if (!miganUnavailable) {
    return { value: 'migan', why: `${cause} → MI-GAN。补全带占画面 ${share}%` }
  }
  // LaMa is last, not second: its FFC unrolls FFT into Einsum and the WebGPU EP
  // fails on the Add inside it. It is only worth attempting where MI-GAN is the
  // thing that broke.
  if (!lamaUnavailable) {
    return { value: 'lama', why: `${cause}；MI-GAN 不可用（${miganUnavailable}）→ LaMa。补全带占画面 ${share}%` }
  }
  return {
    value: 'patchmatch',
    why: `${cause}，但 MI-GAN（${miganUnavailable}）与 LaMa（${lamaUnavailable}）都不可用 → 退回 PatchMatch`
  }
}

// Exposed so verification can unit-test the decisions against fabricated
// statistics. The synthetic scenes cannot calibrate these thresholds.
export const analyzeDecisions = {
  chooseLayerCount: (stats) => chooseLayerCount(stats).value,
  chooseDepthStrength: (stats) => chooseDepthStrength(stats).value,
  chooseCutSensitivity: (gradient) => chooseCutSensitivity(gradient).value,
  chooseSmoothing: (gradient) => chooseSmoothing(gradient).value
}

function clamp(value, low, high) {
  return value < low ? low : value > high ? high : value
}

function round2(value) {
  return Math.round(value * 100) / 100
}
