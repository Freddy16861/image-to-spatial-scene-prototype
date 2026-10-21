import { layerFillRadius } from '../config/parallaxBudget.js'

// Splits one depth map into N Layered Depth Image layers.
//
// ---------------------------------------------------------------------------
// Why more than two
// ---------------------------------------------------------------------------
// With a single background layer, that layer has to be able to hide behind the
// very nearest object in the scene. That means eroding and blurring it by the
// full worst-case parallax budget — 69px on a 576px-tall working image. Almost
// no real structure survives that, so holes cut around the foreground filled
// with smeared floor colour rather than with the machines actually standing
// behind them.
//
// Splitting by depth fixes the economics. A middle layer only has to hide
// behind the near objects, and it sits much closer to them, so the gap it must
// cover is far smaller (see layerFillRadius). It keeps its real detail. The far
// layer absorbs whatever is left.
//
// Layers are returned FAR FIRST. Layer 0 is the backstop and is never cut: if
// every layer had holes there would be nothing behind the last one.
//
// ---------------------------------------------------------------------------
// Band selection
// ---------------------------------------------------------------------------
// Thresholds come from 1D k-means over the disparity histogram rather than from
// fixed constants, so an image with everything at one depth does not get split
// into meaningless bands, and a corridor shot splits where the scene actually
// separates.

const HISTOGRAM_BINS = 256
const KMEANS_ITERATIONS = 24

// A pixel this much in front of a layer's own surface is occluded and must be
// synthesised for that layer.
const OCCLUSION_MARGIN = 0.02

export function decomposeLayers(disparity, rgba, width, height, options = {}) {
  const layerCount = Math.max(2, Math.min(4, Math.round(options.layerCount ?? 3)))
  const fillStrength = options.fillStrength ?? 1
  const count = width * height

  const thresholds = pruneEmptyBands(chooseBands(disparity, layerCount), disparity)
  const layers = []

  const effectiveCount = thresholds.length
  for (let index = 0; index < effectiveCount; index += 1) {
    const isNearest = index === effectiveCount - 1

    if (isNearest) {
      // The nearest layer is the photograph itself. Nothing occludes it, so it
      // needs no erosion and no synthesised colour.
      layers.push({
        index,
        isNearest,
        isBackstop: false,
        upperBound: 1,
        representativeDisparity: 1,
        fillRadius: 0,
        disparity,
        pixels: rgba,
        hole: null,
        holePixels: 0
      })
      continue
    }

    const upperBound = thresholds[index]

    // Representative depth of this layer = the far edge of its band. Using the
    // far edge rather than the median is deliberate: it is the worst case for
    // how much parallax separates this layer from the nearest surface.
    const fillRadius = layerFillRadius(height, upperBound, fillStrength)

    const hole = new Uint8Array(count)
    let holePixels = 0
    for (let i = 0; i < count; i += 1) {
      // Occluded by something that belongs to a nearer layer.
      if (disparity[i] > upperBound + OCCLUSION_MARGIN) {
        hole[i] = 1
        holePixels += 1
      }
    }

    // Colour that must be thrown away = the hole itself, plus the rim outside
    // it that still looks like the occluder. See growContaminatedRim().
    const fillMask = growContaminatedRim(hole, rgba, width, height)
    const band = visibleBand(fillMask, width, height, fillRadius)
    const thickness = maxHoleThickness(hole, width, height)

    layers.push({
      index,
      isNearest: false,
      isBackstop: index === 0,
      upperBound,
      representativeDisparity: upperBound,
      fillRadius,
      disparity: extendSurface(disparity, hole, width, height, fillRadius),
      pixels: rgba, // replaced by the inpainter
      hole,
      // What the preview push-fill must repaint: the hole plus the untrusted
      // rim around it. The geometry still uses `hole` — the rim keeps its own
      // depth, only its colour is discarded.
      fillMask,
      holePixels,
      band: band.mask,
      bandPixels: band.pixels,
      maxThickness: thickness
    })
  }

  return { layers, thresholds }
}

// Which hole pixels can ever actually be seen.
//
// A layer is only revealed through the disocclusion gap, and that gap is at
// most `fillRadius` wide by construction. Hole pixels further inside than that
// stay covered by a nearer layer at every camera position the rig can reach.
//
// This matters for cost, not correctness: the backstop layer's hole can be 60%
// of the image, and running an exemplar inpainter over all of it would take
// tens of seconds to synthesise pixels nobody will ever see. The deep interior
// keeps the instant push-fill; only the visible band gets the expensive
// treatment.
//
// The margin over fillRadius covers patch overlap at the band's inner edge.
//
// `filled` is hole ∪ contaminated rim — everything whose colour must be
// discarded. The band is measured inward from OUTSIDE that region, so the
// untrusted rim is part of what gets repainted rather than part of what the
// inpainter copies from.
function visibleBand(filled, width, height, fillRadius) {
  const count = width * height
  const reach = Math.round(fillRadius * 1.5)
  const distance = new Int32Array(count).fill(-1)
  const queue = new Int32Array(count)
  let head = 0
  let tail = 0

  const mask = new Uint8Array(count)
  let pixels = 0

  for (let i = 0; i < count; i += 1) {
    if (!filled[i]) {
      distance[i] = 0
      queue[tail++] = i
    }
  }

  while (head < tail) {
    const index = queue[head++]
    const d = distance[index]
    if (d >= reach) continue

    const x = index % width
    const y = (index / width) | 0
    for (let n = 0; n < 4; n += 1) {
      const nx = x + (n === 0 ? -1 : n === 1 ? 1 : 0)
      const ny = y + (n === 2 ? -1 : n === 3 ? 1 : 0)
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
      const neighbour = ny * width + nx
      if (distance[neighbour] >= 0) continue
      distance[neighbour] = d + 1
      mask[neighbour] = 1
      pixels += 1
      queue[tail++] = neighbour
    }
  }

  return { mask, pixels }
}

// ---------------------------------------------------------------------------
// Contaminated rim
// ---------------------------------------------------------------------------
// The pixels just OUTSIDE a depth discontinuity are not trustworthy, for three
// reasons that all land in the same place:
//
//   1. Resampling. The depth map is inferred at 518px and upsampled, so its
//      silhouette lands within a few pixels of the true one, not on it.
//   2. Antialiasing. The photograph's own edge pixels are a blend of the
//      foreground and the background, so they are neither.
//   3. Model bias. Monocular depth reads DARK as FAR, so an object's shadowed
//      rim is classified into the background band and stays in the background
//      layer as a crescent of the object itself. (Same root cause as the depth
//      islands repairDepthIslands.js handles, different shape: a rim connects
//      to the real background, so the enclosure test cannot see it.)
//
// (3) is the expensive one. Left in place, the exemplar inpainter treats that
// crescent as valid background and copies it into the fill band — a strawberry
// outlined in its own red against a green plate. PatchMatch is not at fault;
// its source material was poisoned.
//
// A FIXED margin cannot solve this and was tried first: contamination width is
// a property of the object (how far its shadow falls, how dark its rim is), not
// of the image resolution. A 7px margin against a 14px rim left a 2px ring of
// object colour outside the mask, and the fill promptly flooded the entire hole
// with it — measurably worse than not dilating at all.
//
// So the rim is DETECTED rather than assumed: flood outward from the hole
// boundary, keeping pixels whose colour still matches the occluder they were
// reached from. On a clean silhouette the flood stops immediately and almost
// nothing is added; on a strawberry with a dark rim it follows the rim to the
// true colour edge. The cap only bounds the damage on a background that happens
// to share the object's colour.

// Hard ceiling on the rim, as a share of image height. Bounds the cost of a
// colour coincidence; not the normal stopping condition.
const RIM_MAX_SHARE = 0.025

// Unconditional dilation, in pixels. Covers (1) and (2), which are present at
// every silhouette regardless of colour.
const RIM_MIN = 2

// Squared RGB distance below which two pixels are still "the same surface".
// 45 per channel: loose enough to follow a shadowed rim across its own falloff,
// tight enough to stop at a red-on-green boundary.
const RIM_TOLERANCE_SQ = 45 * 45 * 3

export function rimLimit(height) {
  return Math.max(RIM_MIN, Math.round(height * RIM_MAX_SHARE))
}

// Grows `hole` outward into pixels that still look like the occluder.
// Returns a new mask; `hole` is not modified.
function growContaminatedRim(hole, rgba, width, height) {
  const count = width * height
  const limit = rimLimit(height)
  const grown = new Uint8Array(hole)
  const distance = new Int32Array(count).fill(-1)
  const queue = new Int32Array(count)
  // Colour each frontier pixel is being compared against — carried from the
  // occluder pixel the flood started at, not from the immediate neighbour, so
  // it cannot drift across a gradient into the real background.
  const refR = new Uint8Array(count)
  const refG = new Uint8Array(count)
  const refB = new Uint8Array(count)
  let head = 0
  let tail = 0

  for (let i = 0; i < count; i += 1) {
    if (!hole[i]) continue
    distance[i] = 0
    refR[i] = rgba[i * 4]
    refG[i] = rgba[i * 4 + 1]
    refB[i] = rgba[i * 4 + 2]
    queue[tail++] = i
  }

  while (head < tail) {
    const index = queue[head++]
    const d = distance[index]
    if (d >= limit) continue

    const x = index % width
    const y = (index / width) | 0
    for (let n = 0; n < 4; n += 1) {
      const nx = x + (n === 0 ? -1 : n === 1 ? 1 : 0)
      const ny = y + (n === 2 ? -1 : n === 3 ? 1 : 0)
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
      const neighbour = ny * width + nx
      if (distance[neighbour] >= 0) continue

      if (d >= RIM_MIN) {
        // Past the unconditional margin, colour decides.
        const dr = rgba[neighbour * 4] - refR[index]
        const dg = rgba[neighbour * 4 + 1] - refG[index]
        const db = rgba[neighbour * 4 + 2] - refB[index]
        if (dr * dr + dg * dg + db * db > RIM_TOLERANCE_SQ) continue
      }

      distance[neighbour] = d + 1
      refR[neighbour] = refR[index]
      refG[neighbour] = refG[index]
      refB[neighbour] = refB[index]
      grown[neighbour] = 1
      queue[tail++] = neighbour
    }
  }

  return grown
}

// Radius of the largest disc that fits inside a hole — i.e. how far the
// deepest hole pixel is from any known pixel.
//
// This, not hole AREA, is what decides whether an exemplar method can cope.
// Disocclusion always produces bands whose total area is a large share of the
// image (the band is a ring around every silhouette), so an area threshold
// classifies everything as "large". Thickness separates the cases that matter:
// a 15px ribbon has known pixels on both sides for PatchMatch to copy from; a
// 60px blob has an interior with no nearby source, and only a model that can
// invent content will do.
function maxHoleThickness(hole, width, height) {
  const count = width * height
  const distance = new Int32Array(count).fill(-1)
  const queue = new Int32Array(count)
  let head = 0
  let tail = 0

  for (let i = 0; i < count; i += 1) {
    if (!hole[i]) {
      distance[i] = 0
      queue[tail++] = i
    }
  }
  if (tail === 0) return Math.max(width, height)

  let deepest = 0
  while (head < tail) {
    const index = queue[head++]
    const d = distance[index]
    if (d > deepest) deepest = d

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
    }
  }
  return deepest
}

// Continues a layer's surface underneath whatever occludes it.
//
// Occluded pixels are excluded from the minimum, so any pixel within `radius`
// of visible surface inherits that surface's depth. Pixels deeper inside a
// large occluder are then flooded from whatever got resolved. Finally the
// result is blurred: a background sheet must not carry depth edges of its own,
// or it produces its own rubber-sheet artefacts where the erosion window ends.
function extendSurface(disparity, hole, width, height, radius) {
  const count = width * height
  const masked = new Float32Array(count)
  for (let i = 0; i < count; i += 1) {
    masked[i] = hole[i] ? Infinity : disparity[i]
  }

  const scratch = new Float32Array(count)
  const eroded = new Float32Array(count)
  minFilterPass(masked, scratch, width, height, radius, true)
  minFilterPass(scratch, eroded, width, height, radius, false)

  floodUnresolved(eroded, width, height)

  const blurred = new Float32Array(count)
  boxBlurPass(eroded, scratch, width, height, radius, true)
  boxBlurPass(scratch, blurred, width, height, radius, false)
  return blurred
}

// Multi-source BFS over anything the min filter could not reach.
function floodUnresolved(values, width, height) {
  const count = width * height
  const queue = new Int32Array(count)
  let head = 0
  let tail = 0
  const resolved = new Uint8Array(count)

  for (let i = 0; i < count; i += 1) {
    if (Number.isFinite(values[i])) {
      resolved[i] = 1
      queue[tail++] = i
    }
  }

  if (tail === 0) {
    values.fill(0)
    return
  }

  while (head < tail) {
    const index = queue[head++]
    const x = index % width
    const y = (index / width) | 0

    for (let n = 0; n < 4; n += 1) {
      const nx = x + (n === 0 ? -1 : n === 1 ? 1 : 0)
      const ny = y + (n === 2 ? -1 : n === 3 ? 1 : 0)
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
      const neighbour = ny * width + nx
      if (resolved[neighbour]) continue
      values[neighbour] = values[index]
      resolved[neighbour] = 1
      queue[tail++] = neighbour
    }
  }
}

// Drops bands that carry almost no pixels.
//
// k-means minimises within-cluster distance, not usefulness. On a photo whose
// background is one flat mass, it happily spends three of four thresholds
// subdividing that mass — measured on the octopus image as bands with upper
// bounds 0.02 / 0.04 / 0.51 / 1.00, where the first two hold essentially
// nothing. Those empty layers still allocate geometry, still carry a full hole
// mask (everything nearer is a hole), and still get sent to the inpainter —
// a large share of a 400s MI-GAN bake was spent synthesising layers with no
// content to reveal.
//
// A band is worth keeping only if enough of the image actually sits in it.
const MIN_BAND_SHARE = 0.02 // 2% of pixels

function pruneEmptyBands(thresholds, disparity) {
  const counts = new Array(thresholds.length).fill(0)
  for (let i = 0; i < disparity.length; i += 1) {
    const v = disparity[i]
    let band = thresholds.length - 1
    for (let b = 0; b < thresholds.length; b += 1) {
      if (v <= thresholds[b]) {
        band = b
        break
      }
    }
    counts[band] += 1
  }

  const floor = disparity.length * MIN_BAND_SHARE
  // The nearest band is the photograph layer and is never dropped.
  const kept = thresholds.filter((_, b) => b === thresholds.length - 1 || counts[b] >= floor)

  // Always leave at least a backstop plus the photograph layer.
  return kept.length >= 2 ? kept : thresholds.slice(-2)
}

// 1D k-means over the disparity histogram. Returns the upper bound of each
// layer's band, far to near; the last entry is always 1.
function chooseBands(disparity, layerCount) {
  const histogram = new Float64Array(HISTOGRAM_BINS)
  for (let i = 0; i < disparity.length; i += 1) {
    const v = disparity[i]
    const bin = v <= 0 ? 0 : v >= 1 ? HISTOGRAM_BINS - 1 : (v * HISTOGRAM_BINS) | 0
    histogram[bin] += 1
  }

  // Initialise centres on evenly spaced population quantiles so k-means starts
  // somewhere sensible even for very skewed histograms.
  const total = disparity.length
  const centres = new Float64Array(layerCount)
  {
    let running = 0
    let centre = 0
    for (let bin = 0; bin < HISTOGRAM_BINS && centre < layerCount; bin += 1) {
      running += histogram[bin]
      const target = (total * (centre + 0.5)) / layerCount
      if (running >= target) {
        centres[centre] = (bin + 0.5) / HISTOGRAM_BINS
        centre += 1
      }
    }
    for (; centre < layerCount; centre += 1) {
      centres[centre] = (centre + 0.5) / layerCount
    }
  }

  for (let iteration = 0; iteration < KMEANS_ITERATIONS; iteration += 1) {
    const sums = new Float64Array(layerCount)
    const weights = new Float64Array(layerCount)

    for (let bin = 0; bin < HISTOGRAM_BINS; bin += 1) {
      const weight = histogram[bin]
      if (weight === 0) continue
      const value = (bin + 0.5) / HISTOGRAM_BINS

      let best = 0
      let bestDistance = Infinity
      for (let c = 0; c < layerCount; c += 1) {
        const distance = Math.abs(value - centres[c])
        if (distance < bestDistance) {
          bestDistance = distance
          best = c
        }
      }
      sums[best] += value * weight
      weights[best] += weight
    }

    let moved = 0
    for (let c = 0; c < layerCount; c += 1) {
      if (weights[c] === 0) continue
      const next = sums[c] / weights[c]
      moved = Math.max(moved, Math.abs(next - centres[c]))
      centres[c] = next
    }
    if (moved < 1e-5) break
  }

  centres.sort()

  // Band boundary sits midway between adjacent cluster centres.
  const thresholds = new Array(layerCount)
  for (let c = 0; c < layerCount - 1; c += 1) {
    thresholds[c] = (centres[c] + centres[c + 1]) / 2
  }
  thresholds[layerCount - 1] = 1

  // Degenerate scenes (everything at one depth) can collapse the bands. Spread
  // them apart so layers stay distinguishable rather than producing empty ones.
  for (let c = 1; c < layerCount - 1; c += 1) {
    if (thresholds[c] - thresholds[c - 1] < 0.02) {
      thresholds[c] = Math.min(0.98, thresholds[c - 1] + 0.02)
    }
  }

  return thresholds
}

function minFilterPass(src, dst, width, height, radius, horizontal) {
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
        while (tail > head && src[base + deque[tail - 1] * stride] >= value) tail -= 1
        deque[tail++] = next
        next += 1
      }
      while (deque[head] < i - radius) head += 1
      dst[base + i * stride] = src[base + deque[head] * stride]
    }
  }
}

function boxBlurPass(src, dst, width, height, radius, horizontal) {
  const length = horizontal ? width : height
  const lines = horizontal ? height : width
  const stride = horizontal ? 1 : width
  const lineStride = horizontal ? width : 1
  const window = radius * 2 + 1
  const last = length - 1
  const clamp = (value) => (value < 0 ? 0 : value > last ? last : value)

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
