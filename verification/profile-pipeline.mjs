// Stage timings on a realistic working size.
//
//   node verification/profile-pipeline.mjs [宽 高]
//
// Time to first interactive frame is a feature: everything here runs before the
// user sees anything move. Numbers, not guesses — the 10-minute freeze that
// shipped once was four separate causes, and three of them were invisible
// without per-stage timing.

import { prepareDepth } from '../src/depth/prepareDepth.js'
import { repairDepthIslands } from '../src/depth/repairDepthIslands.js'
import { decomposeLayers } from '../src/depth/layerDecomposition.js'
import { buildEdgeCutMap } from '../src/depth/edgeCutMap.js'
import { buildLdiGeometry } from '../src/scene/buildLdiGeometry.js'
import { analyzeAndConfigure, chooseInpainter, probeInputs } from '../src/depth/analyzeScene.js'
import { inpaintPatchMatch } from '../src/inpaint/patchMatch.js'
import { pushFill } from '../src/inpaint/pushFill.js'
import { overscanFor } from '../src/config/parallaxBudget.js'
import { settings, qualityPresets } from '../src/config/settings.js'

const W = Number(process.argv[2] ?? 1024)
const H = Number(process.argv[3] ?? 768)

const raw = new Float32Array(W * H)
const rgba = new Uint8ClampedArray(W * H * 4)
let seed = 4242
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 }
for (let y = 0; y < H; y += 1) {
  for (let x = 0; x < W; x += 1) {
    const i = y * W + x
    const subject = Math.hypot((x - W * 0.45) / (W * 0.22), (y - H * 0.55) / (H * 0.34)) < 1
    raw[i] = subject ? 0.75 + 0.15 * rnd() : 0.15 + 0.3 * (y / H) + 0.05 * rnd()
    const t = subject ? 190 + 50 * rnd() : 70 + 60 * rnd()
    rgba[i * 4] = t; rgba[i * 4 + 1] = t * 0.8; rgba[i * 4 + 2] = t * 0.6; rgba[i * 4 + 3] = 255
  }
}

const timings = []
const time = async (label, fn) => {
  const t = performance.now()
  const value = await fn()
  timings.push([label, performance.now() - t])
  return value
}

console.log(`工作分辨率 ${W}x${H}，quality=${settings.quality}\n`)

const small = probeInputs(raw, rgba, W, H)
const probe = await time(`探针条件化（${small.width}x${small.height} 半分辨率）`, () =>
  prepareDepth(small.depth, small.width, small.height, { smooth: 0.6, filter: 'guided', rgba: small.rgba }))
const analysis = await time('参数决策 analyzeAndConfigure', () =>
  analyzeAndConfigure(probe, small.width, small.height))
const tuned = { ...settings, ...analysis.settings }
const disparity = await time('深度条件化（正式）', () =>
  prepareDepth(raw, W, H, { smooth: tuned.depthSmooth, filter: tuned.depthFilter, rgba }))
await time('  └ 其中孤岛修复', () => repairDepthIslands(disparity, W, H, rgba))
const { layers } = await time('分层分解（含污染边缘检测）', () =>
  decomposeLayers(disparity, rgba, W, H, { layerCount: tuned.layerCount, fillStrength: tuned.fillStrength }))
await time('填充器选型（读洞边纹理）', () => chooseInpainter(layers, W, H))

const step = qualityPresets[tuned.quality]?.gridStep ?? 2
const overscan = overscanFor(W, H)
await time('裁切图 + 几何构建（逐层）', () => {
  for (const layer of layers) {
    const cutMap = layer.isBackstop ? null : buildEdgeCutMap(layer.disparity, W, H, { sensitivity: tuned.cutSensitivity })
    buildLdiGeometry(layer.disparity, W, H, { step: layer.isNearest ? step : step + 1, cutScore: cutMap?.score ?? null, overscan })
  }
})
await time('即时推填预览（逐层）', () => {
  for (const layer of layers) {
    if (layer.hole && layer.holePixels > 0) pushFill(layer.pixels, layer.fillMask ?? layer.hole, W, H, { softenRadius: 2 })
  }
})
await time('PatchMatch 烘焙（逐层，异步）', async () => {
  for (const layer of layers) {
    if (layer.band && layer.bandPixels > 0) await inpaintPatchMatch(layer.pixels, layer.band, W, H)
  }
})

let interactive = 0
let total = 0
for (const [label, ms] of timings) {
  const blocking = !label.startsWith('PatchMatch') && !label.startsWith('  └')
  if (blocking) interactive += ms
  if (!label.startsWith('  └')) total += ms
  console.log(`  ${label.padEnd(34)} ${ms.toFixed(0).padStart(6)}ms`)
}
console.log(`\n  ${'可交互前的阻塞总计'.padEnd(30)} ${interactive.toFixed(0).padStart(6)}ms`)
console.log(`  ${'全部完成'.padEnd(34)} ${total.toFixed(0).padStart(6)}ms`)
console.log('\n不含模型推理（Base 首次含下载约 60s，缓存后 5-6s）。\n')
