// Builds the second layer of a Layered Depth Image.
//
// This is the piece the v1 prototype was missing, and the reason its parallax
// looked cheap. A single depth map describes exactly one surface. The moment
// the camera moves, the region behind a foreground object has no pixels, and
// you are forced to choose between:
//
//   - stretching the foreground into the gap (rubber-sheet smearing), or
//   - cutting the mesh at the depth edge (black cracks).
//
// v1 did both and shipped the cracks. The fix is to synthesise a background
// layer: a smooth surface that continues *behind* the foreground, painted with
// colour pushed inward from the surrounding background. At the small camera
// excursions this prototype uses, the disoccluded band is only a few dozen
// pixels wide, so a push-fill is enough — no inpainting network required.
//
// Returns:
//   backgroundDisparity : Float32Array, foreground eroded away and smoothed
//   backgroundPixels    : Uint8ClampedArray RGBA, holes filled

// The band width is derived in config/parallaxBudget.js, which owns the binding
// between camera excursion and fill coverage. It is a function of image HEIGHT
// and the narrowest permitted FOV — not image width. Re-exported here because
// this is where it is consumed.
export { fillRadiusFor as resolveFillRadius } from '../config/parallaxBudget.js'

export function buildLayerData(imageData, disparity, width, height, options = {}) {
  const fillRadius = Math.max(2, Math.round(options.fillRadius ?? 24))
  const holeThreshold = options.holeThreshold ?? 0.02

  // 1. Push every surface back to the furthest thing near it. A min filter on
  //    disparity erodes foreground objects out of the depth map.
  const eroded = new Float32Array(disparity.length)
  const scratch = new Float32Array(disparity.length)
  minFilterPass(disparity, scratch, width, height, fillRadius, true)
  minFilterPass(scratch, eroded, width, height, fillRadius, false)

  // 2. Smooth it hard. The background layer must not carry depth edges of its
  //    own, or it produces its own rubber-sheet artefacts where the erosion
  //    window ends.
  const backgroundDisparity = new Float32Array(disparity.length)
  boxBlurPass(eroded, scratch, width, height, fillRadius, true)
  boxBlurPass(scratch, backgroundDisparity, width, height, fillRadius, false)

  // 3. Any pixel that sits noticeably in front of the background surface is a
  //    foreground pixel, and its colour is wrong for the background layer.
  const valid = new Uint8Array(disparity.length)
  for (let i = 0; i < disparity.length; i += 1) {
    valid[i] = disparity[i] - backgroundDisparity[i] > holeThreshold ? 0 : 1
  }

  // 4. Flood the surrounding background colour into those pixels.
  const backgroundPixels = pushFill(imageData.data, valid, width, height)

  // 5. Soften only the invented pixels so the smear reads as out-of-focus
  //    background rather than as a texture artefact.
  blurWhere(backgroundPixels, valid, width, height, 2)

  return { backgroundDisparity, backgroundPixels }
}

// Multi-source BFS outward from the known-good pixels. Each newly reached pixel
// takes the average of the neighbours that were already resolved, so colour
// propagates smoothly instead of streaking in one direction.
function pushFill(source, valid, width, height) {
  const count = width * height
  const output = new Uint8ClampedArray(source.length)
  const resolved = Uint8Array.from(valid)
  const queue = new Int32Array(count)
  let head = 0
  let tail = 0

  for (let i = 0; i < count; i += 1) {
    const rgba = i * 4
    output[rgba] = source[rgba]
    output[rgba + 1] = source[rgba + 1]
    output[rgba + 2] = source[rgba + 2]
    output[rgba + 3] = 255
    if (resolved[i]) queue[tail++] = i
  }

  // Fully opaque foreground with no background anywhere: nothing to do.
  if (tail === 0) return output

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

      let r = 0
      let g = 0
      let b = 0
      let taken = 0
      for (let m = 0; m < 4; m += 1) {
        const mx = nx + (m === 0 ? -1 : m === 1 ? 1 : 0)
        const my = ny + (m === 2 ? -1 : m === 3 ? 1 : 0)
        if (mx < 0 || my < 0 || mx >= width || my >= height) continue
        const source2 = my * width + mx
        if (!resolved[source2]) continue
        const rgba2 = source2 * 4
        r += output[rgba2]
        g += output[rgba2 + 1]
        b += output[rgba2 + 2]
        taken += 1
      }
      if (taken === 0) continue

      const rgba = neighbour * 4
      output[rgba] = r / taken
      output[rgba + 1] = g / taken
      output[rgba + 2] = b / taken
      output[rgba + 3] = 255

      resolved[neighbour] = 1
      queue[tail++] = neighbour
    }
  }

  return output
}

function blurWhere(pixels, valid, width, height, radius) {
  if (radius < 1) return
  const copy = Uint8ClampedArray.from(pixels)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x
      if (valid[index]) continue

      let r = 0
      let g = 0
      let b = 0
      let taken = 0
      for (let oy = -radius; oy <= radius; oy += 1) {
        const sy = y + oy
        if (sy < 0 || sy >= height) continue
        for (let ox = -radius; ox <= radius; ox += 1) {
          const sx = x + ox
          if (sx < 0 || sx >= width) continue
          const rgba = (sy * width + sx) * 4
          r += copy[rgba]
          g += copy[rgba + 1]
          b += copy[rgba + 2]
          taken += 1
        }
      }

      const rgba = index * 4
      pixels[rgba] = r / taken
      pixels[rgba + 1] = g / taken
      pixels[rgba + 2] = b / taken
    }
  }
}

// Sliding-window minimum via a monotonic deque: O(1) per pixel regardless of
// radius. The fill radius has to scale with the camera excursion (tens of
// pixels), so a naive O(r) filter would dominate the rebuild time.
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
      const low = i - radius
      while (deque[head] < low) head += 1
      dst[base + i * stride] = src[base + deque[head] * stride]
    }
  }
}

// Running-sum box blur, also O(1) per pixel. Edges clamp.
function boxBlurPass(src, dst, width, height, radius, horizontal) {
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
