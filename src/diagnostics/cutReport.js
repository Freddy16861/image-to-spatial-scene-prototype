// Console diagnostics for the adaptive cut.
//
// Exists because the HUD counter lied twice in a row. "裁切 0" was read as
// "cutting is broken" when it actually meant "no triangle has all three
// vertices inside the discontinuity band" — feathered cuts happen on boundary
// triangles, which the counter never included. Debugging by adjusting sliders
// against a lying metric wasted a full round trip.
//
// Everything here is observation only: it must never change a threshold.

const SAMPLE_STRIDE = 3 // percentiles from every 3rd pixel; ~10x cheaper, same shape

export function reportCutMap({ label, map, geometry, width, height, sensitivity, skipReason }) {
  if (!map) {
    // The reason matters. "backstop by design" and "switched off by a setting
    // the user cannot see" look identical on screen and are completely
    // different problems — conflating them is what made 裁切 0 unreadable.
    console.warn(`[cut] ${label}: 未做断裂检测 — ${skipReason ?? '原因未知'}`)
    return null
  }

  const gradient = percentiles(map.gradient)
  const threshold = percentiles(map.threshold)
  const jump = percentiles(map.jumpSpan)
  const pixels = width * height

  const gateSuppressed = map.ungatedCutPixels - map.cutPixels
  const suppression = map.ungatedCutPixels > 0 ? (gateSuppressed / map.ungatedCutPixels) * 100 : 0

  const rows = {
    '梯度 disparity/px': format(gradient),
    '自适应阈值': format(threshold),
    '跳变窗口跨度': format(jump)
  }

  console.groupCollapsed(
    `[cut] ${label} — score>1: ${map.cutPixels}px (${pct(map.cutPixels, pixels)}), 门控前 ${map.ungatedCutPixels}px, 被门控压掉 ${suppression.toFixed(1)}%`
  )
  console.table(rows)
  console.log(
    `scale=${map.scale.toFixed(3)}  ABSOLUTE_FLOOR/scale=${map.absoluteFloor.toFixed(5)}  sensitivity=${sensitivity}`
  )

  // The single diagnostic that separates "threshold wrong" from "gate too
  // aggressive": if the ungated score already fails, the threshold is the
  // problem; if only the gated score fails, the jump gate is.
  if (map.ungatedCutPixels === 0) {
    console.warn('阈值问题：门控前就没有任何像素越过阈值。检查梯度量纲或 ABSOLUTE_FLOOR。')
  } else if (map.cutPixels === 0) {
    console.warn(
      `门控问题：门控前有 ${map.ungatedCutPixels}px 越过阈值，门控后归零。` +
        ` 场景最大跳变仅 ${jump.max.toFixed(3)}，低于 JUMP_GATE_LOW。`
    )
  }

  if (geometry) {
    const breakdown = triangleBreakdown(geometry)
    console.table(breakdown)
    if (breakdown['全裁 min>1'] === 0 && breakdown['边界 max>1'] > 0) {
      console.warn(
        `注意：HUD 的「裁切」只统计全裁三角形（${breakdown['全裁 min>1']}），` +
          ` 但有 ${breakdown['边界 max>1']} 个边界三角形正在被着色器逐像素裁掉。裁切并没有失效。`
      )
    }
  }
  console.groupEnd()

  return {
    gradient,
    threshold,
    jump,
    cutPixels: map.cutPixels,
    ungatedCutPixels: map.ungatedCutPixels
  }
}

// Triangles kept by the geometry but clipped per-pixel by the shader. This is
// where feathered cuts actually happen, and it is the number the HUD was
// missing when "裁切 0" was mistaken for "cutting is broken".
export function countBoundaryTriangles(geometry) {
  const index = geometry?.geometry?.getIndex()?.array
  const scores = geometry?.cutScores
  if (!index || !scores) return 0

  let boundary = 0
  for (let t = 0; t < index.length; t += 3) {
    const a = scores[index[t]]
    const b = scores[index[t + 1]]
    const c = scores[index[t + 2]]
    if (Math.max(a, b, c) > 1 && Math.min(a, b, c) <= 1) boundary += 1
  }
  return boundary
}

function triangleBreakdown(geometry) {
  const boundary = countBoundaryTriangles(geometry)
  return {
    '全裁 min>1': geometry.droppedTriangles,
    '边界 max>1': boundary,
    '拉伸残留': geometry.stretchedTriangles,
    '保留总数': geometry.triangleCount
  }
}

function percentiles(values) {
  const sampled = new Float32Array(Math.ceil(values.length / SAMPLE_STRIDE))
  for (let i = 0, j = 0; i < values.length; i += SAMPLE_STRIDE, j += 1) sampled[j] = values[i]
  sampled.sort()
  const at = (p) => sampled[Math.min(sampled.length - 1, Math.floor(p * sampled.length))]
  return { min: at(0), p50: at(0.5), p90: at(0.9), p99: at(0.99), max: at(0.9999) }
}

function format(p) {
  return {
    min: p.min.toFixed(5),
    p50: p.p50.toFixed(5),
    p90: p.p90.toFixed(5),
    p99: p.p99.toFixed(5),
    max: p.max.toFixed(5)
  }
}

function pct(value, total) {
  return `${((value / total) * 100).toFixed(2)}%`
}
