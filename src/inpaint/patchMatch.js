import { pushFill } from './pushFill.js'

// Coarse-to-fine PatchMatch inpainting (Barnes et al. 2009, applied as in
// Wexler/Simakov image completion). Pure JS, no model weights.
//
// Why it beats the BFS push fill: push fill averages colour inward, so it
// produces a flat wash with no texture. In a hardware store that turns the
// sliver behind a machine into pale floor colour. PatchMatch copies actual
// patches from elsewhere in the same layer, so shelf edges, box stacks and
// floor grain continue across the hole instead of dissolving.
//
// Why it is enough here: the holes are thin bands a few tens of pixels wide,
// created by disocclusion rather than by object removal. Exemplar methods are
// strong on that shape and weak on large semantic holes — which is where LaMa
// would earn its 200MB.
//
// Runs once at load and bakes into a texture. Never per frame.

const PATCH_RADIUS = 3 // 7x7
const SEARCH_ITERATIONS = 4
const EM_PASSES = 2
const MIN_PYRAMID_SIDE = 48

export const patchMatchInpainter = {
  id: 'patchmatch',
  label: 'PatchMatch（纹理连续）',
  instant: false,

  async run({ pixels, hole, width, height }, onProgress) {
    return inpaintPatchMatch(pixels, hole, width, height, onProgress)
  }
}

// `options.random` replaces Math.random. The app leaves it alone; the
// regression suite passes a seeded generator, because a run-to-run difference
// in the fill is indistinguishable from a real regression in the metrics
// (contamination drifted 25.5 -> 21.3 on an identical bicycle input).
export async function inpaintPatchMatch(pixels, hole, width, height, onProgress, options = {}) {
  const random = options.random ?? Math.random
  let holeCount = 0
  for (let i = 0; i < hole.length; i += 1) holeCount += hole[i]
  if (holeCount === 0) return Uint8ClampedArray.from(pixels)

  // Nothing to copy from: fall back rather than produce noise.
  if (holeCount > hole.length * 0.9) {
    return pushFill(pixels, hole, width, height)
  }

  const pyramid = buildPyramid(pixels, hole, width, height)
  let estimate = null

  for (let level = pyramid.length - 1; level >= 0; level -= 1) {
    const { rgb, mask, w, h } = pyramid[level]

    if (estimate === null) {
      estimate = initialise(rgb, mask, w, h)
    } else {
      estimate = upsample(estimate, pyramid[level + 1].w, pyramid[level + 1].h, w, h)
      // Known pixels always win: the estimate only owns the hole.
      for (let i = 0; i < w * h; i += 1) {
        if (!mask[i]) {
          estimate[i * 3] = rgb[i * 3]
          estimate[i * 3 + 1] = rgb[i * 3 + 1]
          estimate[i * 3 + 2] = rgb[i * 3 + 2]
        }
      }
    }

    const sources = buildSourceMap(mask, w, h)
    if (sources.count === 0) continue

    for (let pass = 0; pass < EM_PASSES; pass += 1) {
      estimate = await solveLevel(estimate, rgb, mask, sources, w, h, random)
      onProgress?.({
        stage: 'patchmatch',
        progress: (pyramid.length - level - 1 + (pass + 1) / EM_PASSES) / pyramid.length
      })
      await yieldToUi()
    }
  }

  const output = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i += 1) {
    output[i * 4] = estimate[i * 3]
    output[i * 4 + 1] = estimate[i * 3 + 1]
    output[i * 4 + 2] = estimate[i * 3 + 2]
    output[i * 4 + 3] = 255
  }
  return output
}

// ---------------------------------------------------------------------------

async function solveLevel(estimate, rgb, mask, sources, width, height, random) {
  const targets = []
  for (let i = 0; i < width * height; i += 1) if (mask[i]) targets.push(i)

  const nnf = new Int32Array(targets.length * 2)
  const cost = new Float64Array(targets.length)
  const slot = new Int32Array(width * height).fill(-1)
  for (let t = 0; t < targets.length; t += 1) slot[targets[t]] = t

  // Random initialisation over valid patch centres.
  for (let t = 0; t < targets.length; t += 1) {
    const pick = sources.list[(random() * sources.count) | 0]
    nnf[t * 2] = pick % width
    nnf[t * 2 + 1] = (pick / width) | 0
    cost[t] = patchDistance(
      estimate, width, height,
      targets[t] % width, (targets[t] / width) | 0,
      nnf[t * 2], nnf[t * 2 + 1],
      Infinity
    )
  }

  for (let iteration = 0; iteration < SEARCH_ITERATIONS; iteration += 1) {
    const forward = iteration % 2 === 0
    const start = forward ? 0 : targets.length - 1
    const end = forward ? targets.length : -1
    const stepDirection = forward ? 1 : -1

    for (let t = start; t !== end; t += stepDirection) {
      const index = targets[t]
      const x = index % width
      const y = (index / width) | 0

      // Propagate from the neighbour processed just before this one. If that
      // neighbour found a good source, the same source shifted by one is
      // probably good here too — this is what makes copied regions coherent
      // instead of a mosaic of unrelated patches.
      for (const [dx, dy] of forward ? [[-1, 0], [0, -1]] : [[1, 0], [0, 1]]) {
        const nx = x + dx
        const ny = y + dy
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
        const neighbour = slot[ny * width + nx]
        if (neighbour < 0) continue

        const cx = nnf[neighbour * 2] - dx
        const cy = nnf[neighbour * 2 + 1] - dy
        if (!sources.valid[clampIndex(cy, height) * width + clampIndex(cx, width)]) continue

        const d = patchDistance(estimate, width, height, x, y, cx, cy, cost[t])
        if (d < cost[t]) {
          cost[t] = d
          nnf[t * 2] = cx
          nnf[t * 2 + 1] = cy
        }
      }

      // Random search, halving the radius each step.
      let radius = Math.max(width, height)
      while (radius > 1) {
        const cx = nnf[t * 2] + ((random() * 2 - 1) * radius) | 0
        const cy = nnf[t * 2 + 1] + ((random() * 2 - 1) * radius) | 0
        radius = (radius / 2) | 0
        if (cx < 0 || cy < 0 || cx >= width || cy >= height) continue
        if (!sources.valid[cy * width + cx]) continue

        const d = patchDistance(estimate, width, height, x, y, cx, cy, cost[t])
        if (d < cost[t]) {
          cost[t] = d
          nnf[t * 2] = cx
          nnf[t * 2 + 1] = cy
        }
      }
    }
    await yieldToUi()
  }

  // Vote: every patch that covers a hole pixel contributes. Averaging the
  // overlaps is what removes the seams between copied patches.
  const accumulator = new Float64Array(width * height * 3)
  const weight = new Float64Array(width * height)

  for (let t = 0; t < targets.length; t += 1) {
    const index = targets[t]
    const tx = index % width
    const ty = (index / width) | 0
    const sx = nnf[t * 2]
    const sy = nnf[t * 2 + 1]

    for (let oy = -PATCH_RADIUS; oy <= PATCH_RADIUS; oy += 1) {
      const py = ty + oy
      const qy = sy + oy
      if (py < 0 || py >= height || qy < 0 || qy >= height) continue
      for (let ox = -PATCH_RADIUS; ox <= PATCH_RADIUS; ox += 1) {
        const px = tx + ox
        const qx = sx + ox
        if (px < 0 || px >= width || qx < 0 || qx >= width) continue
        const target = py * width + px
        if (!mask[target]) continue
        const source = (qy * width + qx) * 3
        accumulator[target * 3] += estimate[source]
        accumulator[target * 3 + 1] += estimate[source + 1]
        accumulator[target * 3 + 2] += estimate[source + 2]
        weight[target] += 1
      }
    }
  }

  const next = Float32Array.from(estimate)
  for (let i = 0; i < width * height; i += 1) {
    if (!mask[i] || weight[i] === 0) continue
    next[i * 3] = accumulator[i * 3] / weight[i]
    next[i * 3 + 1] = accumulator[i * 3 + 1] / weight[i]
    next[i * 3 + 2] = accumulator[i * 3 + 2] / weight[i]
  }
  return next
}

// Sum of squared RGB differences over the patch, aborting once it exceeds the
// incumbent.
function patchDistance(image, width, height, tx, ty, sx, sy, ceiling) {
  let total = 0
  for (let oy = -PATCH_RADIUS; oy <= PATCH_RADIUS; oy += 1) {
    const py = ty + oy
    const qy = sy + oy
    if (py < 0 || py >= height || qy < 0 || qy >= height) continue
    for (let ox = -PATCH_RADIUS; ox <= PATCH_RADIUS; ox += 1) {
      const px = tx + ox
      const qx = sx + ox
      if (px < 0 || px >= width || qx < 0 || qx >= width) continue
      const a = (py * width + px) * 3
      const b = (qy * width + qx) * 3
      const dr = image[a] - image[b]
      const dg = image[a + 1] - image[b + 1]
      const db = image[a + 2] - image[b + 2]
      total += dr * dr + dg * dg + db * db
    }
    if (total >= ceiling) return total
  }
  return total
}

// A patch centre is usable as a source only if the whole patch is known and
// inside the image. Tested in O(1) via a summed-area table over the mask.
function buildSourceMap(mask, width, height) {
  const integral = new Int32Array((width + 1) * (height + 1))
  for (let y = 0; y < height; y += 1) {
    let rowSum = 0
    for (let x = 0; x < width; x += 1) {
      rowSum += mask[y * width + x]
      integral[(y + 1) * (width + 1) + x + 1] = integral[y * (width + 1) + x + 1] + rowSum
    }
  }
  const boxSum = (x0, y0, x1, y1) =>
    integral[(y1 + 1) * (width + 1) + x1 + 1] -
    integral[y0 * (width + 1) + x1 + 1] -
    integral[(y1 + 1) * (width + 1) + x0] +
    integral[y0 * (width + 1) + x0]

  const valid = new Uint8Array(width * height)
  const list = []
  for (let y = PATCH_RADIUS; y < height - PATCH_RADIUS; y += 1) {
    for (let x = PATCH_RADIUS; x < width - PATCH_RADIUS; x += 1) {
      if (boxSum(x - PATCH_RADIUS, y - PATCH_RADIUS, x + PATCH_RADIUS, y + PATCH_RADIUS) !== 0) continue
      valid[y * width + x] = 1
      list.push(y * width + x)
    }
  }
  return { valid, list, count: list.length }
}

function initialise(rgb, mask, width, height) {
  const rgba = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i += 1) {
    rgba[i * 4] = rgb[i * 3]
    rgba[i * 4 + 1] = rgb[i * 3 + 1]
    rgba[i * 4 + 2] = rgb[i * 3 + 2]
    rgba[i * 4 + 3] = 255
  }
  const filled = pushFill(rgba, mask, width, height)
  const out = new Float32Array(width * height * 3)
  for (let i = 0; i < width * height; i += 1) {
    out[i * 3] = filled[i * 4]
    out[i * 3 + 1] = filled[i * 4 + 1]
    out[i * 3 + 2] = filled[i * 4 + 2]
  }
  return out
}

function buildPyramid(pixels, hole, width, height) {
  const rgb = new Float32Array(width * height * 3)
  for (let i = 0; i < width * height; i += 1) {
    rgb[i * 3] = pixels[i * 4]
    rgb[i * 3 + 1] = pixels[i * 4 + 1]
    rgb[i * 3 + 2] = pixels[i * 4 + 2]
  }

  const levels = [{ rgb, mask: Uint8Array.from(hole), w: width, h: height }]
  while (true) {
    const previous = levels[levels.length - 1]
    const w = previous.w >> 1
    const h = previous.h >> 1
    if (w < MIN_PYRAMID_SIDE || h < MIN_PYRAMID_SIDE) break

    const nextRgb = new Float32Array(w * h * 3)
    const nextMask = new Uint8Array(w * h)
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        let r = 0
        let g = 0
        let b = 0
        let masked = 0
        for (let oy = 0; oy < 2; oy += 1) {
          for (let ox = 0; ox < 2; ox += 1) {
            const source = ((y * 2 + oy) * previous.w + x * 2 + ox) * 3
            r += previous.rgb[source]
            g += previous.rgb[source + 1]
            b += previous.rgb[source + 2]
            masked += previous.mask[(y * 2 + oy) * previous.w + x * 2 + ox]
          }
        }
        const target = (y * w + x) * 3
        nextRgb[target] = r / 4
        nextRgb[target + 1] = g / 4
        nextRgb[target + 2] = b / 4
        // Any masked contributor makes the coarse pixel unreliable as a source.
        nextMask[y * w + x] = masked > 0 ? 1 : 0
      }
    }
    levels.push({ rgb: nextRgb, mask: nextMask, w, h })
  }
  return levels
}

function upsample(source, fromWidth, fromHeight, toWidth, toHeight) {
  const out = new Float32Array(toWidth * toHeight * 3)
  for (let y = 0; y < toHeight; y += 1) {
    const sy = Math.min(fromHeight - 1, (y * fromHeight) / toHeight)
    const y0 = Math.floor(sy)
    const y1 = Math.min(fromHeight - 1, y0 + 1)
    const fy = sy - y0
    for (let x = 0; x < toWidth; x += 1) {
      const sx = Math.min(fromWidth - 1, (x * fromWidth) / toWidth)
      const x0 = Math.floor(sx)
      const x1 = Math.min(fromWidth - 1, x0 + 1)
      const fx = sx - x0
      const target = (y * toWidth + x) * 3
      for (let c = 0; c < 3; c += 1) {
        const a = source[(y0 * fromWidth + x0) * 3 + c] * (1 - fx) + source[(y0 * fromWidth + x1) * 3 + c] * fx
        const b = source[(y1 * fromWidth + x0) * 3 + c] * (1 - fx) + source[(y1 * fromWidth + x1) * 3 + c] * fx
        out[target + c] = a * (1 - fy) + b * fy
      }
    }
  }
  return out
}

function clampIndex(value, limit) {
  return value < 0 ? 0 : value >= limit ? limit - 1 : value
}

function yieldToUi() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}
