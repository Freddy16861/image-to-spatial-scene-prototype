// Multi-source BFS colour fill. Instant, and the baseline every other
// inpainter is compared against.
//
// Each newly reached pixel takes the mean of the neighbours already resolved,
// so colour propagates smoothly inward rather than streaking in one direction.
// Good enough to look at while a better inpainter runs; not good enough to
// ship, because it produces flat smears with no texture — visible as pale
// washes where a dark machine should be.

export const pushFillInpainter = {
  id: 'bfs',
  label: '推填（即时）',
  instant: true,

  async run({ pixels, hole, width, height }) {
    return pushFill(pixels, hole, width, height)
  }
}

export function pushFill(source, hole, width, height, options = {}) {
  const count = width * height
  const output = new Uint8ClampedArray(source.length)
  const resolved = new Uint8Array(count)
  const queue = new Int32Array(count)
  let head = 0
  let tail = 0

  for (let i = 0; i < count; i += 1) {
    const rgba = i * 4
    output[rgba] = source[rgba]
    output[rgba + 1] = source[rgba + 1]
    output[rgba + 2] = source[rgba + 2]
    output[rgba + 3] = 255
    if (!hole[i]) {
      resolved[i] = 1
      queue[tail++] = i
    }
  }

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
        const other = my * width + mx
        if (!resolved[other]) continue
        const rgba = other * 4
        r += output[rgba]
        g += output[rgba + 1]
        b += output[rgba + 2]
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

  if (options.softenRadius) {
    blurWhere(output, hole, width, height, options.softenRadius)
  }

  return output
}

function blurWhere(pixels, hole, width, height, radius) {
  const copy = Uint8ClampedArray.from(pixels)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x
      if (!hole[index]) continue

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
