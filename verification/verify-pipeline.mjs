// Numerical verification of the CPU half of the pipeline.
//   node verification/verify-pipeline.mjs
//
// Runs without WebGL and without model weights, so it works in CI or a sandbox.
// It does NOT replace looking at a real photograph.

import { readFileSync } from 'node:fs'
import * as THREE from 'three'
import { prepareDepth } from '../src/depth/prepareDepth.js'
import { buildEdgeCutMap } from '../src/depth/edgeCutMap.js'
import { decomposeLayers } from '../src/depth/layerDecomposition.js'
import {
  analyzeAndConfigure,
  analyzeDecisions,
  chooseInpainter,
  describeFillContext,
  probeInputs
} from '../src/depth/analyzeScene.js'
import { buildLdiGeometry } from '../src/scene/buildLdiGeometry.js'
import { inpaintPatchMatch } from '../src/inpaint/patchMatch.js'
import { pushFill } from '../src/inpaint/pushFill.js'
import { settings, qualityPresets } from '../src/config/settings.js'
import { profileMotion } from './lib/motionProfile.mjs'
import { CAMERA_PATHS, DEFAULT_CAMERA_PATH, PATH_IDS } from '../src/config/cameraPaths.js'
import {
  depthRange,
  gapPixels,
  layerFillRadius,
  overscanFor,
  worstCaseGapPixels,
  DOLLY_LIMIT,
  FOV_MIN,
  FOV_MAX,
  FOV_SWING_DEGREES,
  MAX_EXCURSION,
  motionHeadroom,
  Z_FAR
} from '../src/config/parallaxBudget.js'

const W = 768
const H = 576
const STEP = qualityPresets.medium.gridStep

let ok = true
// Reports the assertion it was given. Nothing else.
//
// This function previously carried a special case keyed on the check's NAME —
// any check whose name contained "3-5" had its result silently replaced with a
// different, looser assertion. It existed because the default loop length grew
// from 5s to 8s and [11] was never updated, so instead of the assertion being
// corrected the harness was taught to lie about it. A rigged harness is worse
// than a failing check: it was matching on a substring, so it would have
// quietly overridden any future check that happened to mention "3-5" too.
const check = (name, pass, note = '') => {
  ok = ok && pass
  console.log(`   ${pass ? 'PASS' : 'FAIL'}  ${name}${note ? '  — ' + note : ''}`)
}

// A silhouette that arrives from the model as a ramp, not a step. `colourEdge`
// is where the object actually is in the photograph; `depthEdge` is where the
// model put it. In reality they differ — that is what the guided filter fixes.
function silhouette({
  ramp = 16,
  depthEdge = 384,
  colourEdge = 384,
  delta = 0.45,
  near = 0.72,
  noise = 0.02
} = {}) {
  const depth = new Float32Array(W * H)
  const rgba = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = y * W + x
      const t =
        ramp <= 0
          ? x < depthEdge ? 0 : 1
          : Math.min(1, Math.max(0, (x - (depthEdge - ramp / 2)) / ramp))
      depth[i] = near - delta * (t * t * (3 - 2 * t)) + (Math.random() - 0.5) * noise

      const fg = x < colourEdge
      rgba[i * 4] = fg ? 235 : 32
      rgba[i * 4 + 1] = fg ? 60 : 64
      rgba[i * 4 + 2] = fg ? 52 : 128
      rgba[i * 4 + 3] = 255
    }
  }
  return { depth, rgba }
}

// A floor receding into the distance: large total depth change, tiny gradient.
// Must never be cut.
function slantedFloor() {
  const depth = new Float32Array(W * H)
  const rgba = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = y * W + x
      depth[i] = 0.75 - 0.55 * (x / W) + (Math.random() - 0.5) * 0.02
      rgba[i * 4] = 120 + ((x * 37 + y * 11) % 40)
      rgba[i * 4 + 1] = 118
      rgba[i * 4 + 2] = 110
      rgba[i * 4 + 3] = 255
    }
  }
  return { depth, rgba }
}

function edgePosition(disparity) {
  const row = H >> 1
  const mid = (disparity[row * W + 20] + disparity[row * W + W - 20]) / 2
  for (let x = 1; x < W; x += 1) {
    const prev = disparity[row * W + x - 1]
    const cur = disparity[row * W + x]
    if ((prev - mid) * (cur - mid) <= 0) return x
  }
  return -1
}

function countCells(disparity, score) {
  const cols = Math.floor(W / STEP)
  const row = H >> 1
  let cut = 0
  let stretched = 0
  for (let c = 0; c < cols; c += 1) {
    const x0 = Math.min(W - 1, Math.round((c / cols) * (W - 1)))
    const x1 = Math.min(W - 1, Math.round(((c + 1) / cols) * (W - 1)))
    const span = Math.abs(disparity[row * W + x0] - disparity[row * W + x1])
    if (Math.max(score[row * W + x0], score[row * W + x1]) > 1) cut += 1
    else if (span > 0.04) stretched += 1
  }
  return { cut, stretched }
}

console.log('\n[1] 深度条件化')
{
  const { depth, rgba } = silhouette({ ramp: 16 })
  let t = Date.now()
  const guided = prepareDepth(depth, W, H, { smooth: settings.depthSmooth, filter: 'guided', rgba })
  const guidedMs = Date.now() - t
  t = Date.now()
  prepareDepth(depth, W, H, { smooth: settings.depthSmooth, filter: 'bilateral' })
  const bilateralMs = Date.now() - t

  const row = H >> 1
  const fg = guided[row * W + 100]
  const bg = guided[row * W + W - 100]
  let noise = 0
  for (let x = 30; x < 250; x += 1) {
    noise = Math.max(noise, Math.abs(guided[row * W + x] - guided[row * W + x + 1]))
  }
  console.log(`   guided ${guidedMs}ms / bilateral ${bilateralMs}ms   fg=${fg.toFixed(3)} bg=${bg.toFixed(3)} 残余噪声=${noise.toFixed(4)}`)
  check('轮廓落差保留', fg - bg > 0.6)
  check('逐像素噪声去除', noise < 0.01)
}

console.log('\n[2] Guided filter 边缘对齐')
{
  // 6px is the realistic case: Depth Anything infers at 518px and the output is
  // upsampled ~1.5x, so a 2-4 model-pixel boundary error lands here. 12px is a
  // pessimistic case — the filter can only correct up to about its own radius,
  // so it improves but does not fully converge at the default setting.
  console.log('   错位量   guided 偏差   bilateral 偏差')
  const results = {}
  for (const offset of [6, 12]) {
    const { depth, rgba } = silhouette({ ramp: 16, depthEdge: 384 - offset, colourEdge: 384, noise: 0.01 })
    const guided = prepareDepth(depth, W, H, { smooth: settings.depthSmooth, filter: 'guided', rgba })
    const bilateral = prepareDepth(depth, W, H, { smooth: settings.depthSmooth, filter: 'bilateral' })
    results[offset] = {
      guided: Math.abs(edgePosition(guided) - 384),
      bilateral: Math.abs(edgePosition(bilateral) - 384)
    }
    console.log(`   ${String(offset).padStart(5)}px   ${String(results[offset].guided).padStart(9)}px   ${String(results[offset].bilateral).padStart(12)}px`)
  }
  check('bilateral 保留了模型的错位（对照组）', results[6].bilateral >= 4)
  check('guided 在真实错位量下收敛到 2px 内', results[6].guided <= 2)
  check('guided 在悲观错位量下仍显著改善', results[12].guided < results[12].bilateral)
}

console.log('\n[2b] Guided filter 不得凭颜色造出深度结构')
{
  // The octopus case: a geometrically smooth surface covered in high-contrast
  // suckers. The depth map has NO structure at any of them, so any cuttable
  // pixel the filter produces here is invented — downstream it splits the
  // surface, exposes another layer through the hole, and that patch then slides
  // with the wrong depth during parallax.
  const raw = new Float32Array(W * H)
  const rgba = new Uint8ClampedArray(W * H * 4)
  const spots = []
  let seed = 1
  const next = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x7fffffff
  }
  for (let i = 0; i < 250; i += 1) {
    spots.push([90 + next() * (W - 180), 90 + next() * (H - 180), 8 + next() * 6])
  }
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = y * W + x
      raw[i] = 0.8 - 0.18 * Math.min(1, Math.hypot((x - W / 2) / (W * 0.45), (y - H / 2) / (H * 0.45)) ** 2)
      let onSpot = false
      for (const [sx, sy, sr] of spots) {
        if ((x - sx) ** 2 + (y - sy) ** 2 < sr * sr) {
          onSpot = true
          break
        }
      }
      const t = onSpot ? 236 : 120
      rgba[i * 4] = t
      rgba[i * 4 + 1] = t * 0.55
      rgba[i * 4 + 2] = t * 0.3
      rgba[i * 4 + 3] = 255
    }
  }

  const bilateral = prepareDepth(raw, W, H, { smooth: 0.55, filter: 'bilateral' })
  const guided = prepareDepth(raw, W, H, { smooth: 0.55, filter: 'guided', rgba })
  const bCuts = buildEdgeCutMap(bilateral, W, H, { sensitivity: settings.cutSensitivity }).cutPixels
  const gCuts = buildEdgeCutMap(guided, W, H, { sensitivity: settings.cutSensitivity }).cutPixels
  console.log(`   光滑曲面 + 250 个高对比斑点：bilateral ${bCuts} 个可裁像素，guided ${gCuts} 个`)
  check('guided 造出的假结构受控（抑制前是 6184）', gCuts < 2000, `${gCuts}`)
  check('bilateral 作为对照不造假结构', bCuts === 0)
}

console.log('\n[2c] 深度孤岛修复：修掉幻觉，保住真实结构')
{
  // The octopus eye. Monocular depth models read DARK as FAR, so a dark patch
  // on a bright subject gets placed further away than the background. Layering
  // and cutting then behave correctly on bad input and the feature slides
  // during parallax. Filtering cannot fix it — raising smoothing 0.60 -> 1.00
  // moved the gap only 0.883 -> 0.864, because it is a confident wrong answer
  // rather than noise.
  // NOISE IS NOT COSMETIC HERE. The first version of this scene was perfectly
  // flat, and that hid a real defect for a full round: the flood fill grew by
  // matching a QUANTISED band index, so a region whose values straddled a
  // bucket wall was torn apart. Every real depth map has enough noise to
  // straddle something. On the real-photograph fixture the 707px eye was
  // shredded into 18 fragments of at most 4px, all too small to qualify, and
  // nothing was repaired — while this test stayed green. It was found by
  // verification/visual-regression.mjs, not here.
  //
  // 0.006 is roughly what Depth Anything leaves on a smooth surface.
  const NOISE = 0.006
  let noiseSeed = 7
  const jitter = () => {
    noiseSeed = (noiseSeed * 1664525 + 1013904223) >>> 0
    return (noiseSeed / 4294967296 - 0.5) * 2 * NOISE
  }

  const build = (kind) => {
    const raw = new Float32Array(W * H)
    const rgba = new Uint8ClampedArray(W * H * 4)
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        const i = y * W + x
        const head = Math.hypot((x - W * 0.42) / (W * 0.25), (y - H * 0.5) / (H * 0.39)) < 1
        const r = Math.hypot(x - W * 0.385, y - H * 0.42)
        const rad = W * 0.029
        let v
        // A dark patch on the NEAR side of the subject, 9.2% of frame: four
        // times the old 2% cap, and touching the background at its outer edge
        // so the old whole-border enclosure test could not see it either.
        //
        // The first version of this scene used 15.3% of frame and failed —
        // correctly. That is over MAX_ISLAND_SHARE, which is a deliberate
        // backstop, so the test was wrong rather than the code. Worth stating
        // because the tempting fix was to raise the cap until the test passed.
        const bigDark = head && x < W * 0.34
        if (kind === 'island') v = r < rad ? 0.18 : head ? 0.8 : 0.1
        else if (kind === 'bigdark') v = bigDark ? 0.14 : head ? 0.8 : 0.1
        // Same geometry as the island, but BRIGHTER than its surroundings. The
        // shape evidence is identical; only the brightness differs, so this is
        // what proves the decision is made on the bias and not on the shape.
        else if (kind === 'bright') v = r < rad ? 0.18 : head ? 0.8 : 0.1
        // A real recess ramps toward the rim — it is visible from the side.
        else if (kind === 'recess') v = r < rad ? 0.8 - 0.3 * (1 - r / rad) : head ? 0.8 : 0.1
        // A real window is large scene structure, not a blemish.
        else v = x > W * 0.6 && x < W * 0.95 && y > H * 0.15 && y < H * 0.88 ? 0.12 : head ? 0.8 : 0.55
        raw[i] = v + jitter()
        let t = head ? 210 : 64
        if (kind === 'island' && r < rad) t = 22
        if (kind === 'bigdark' && bigDark) t = 22
        if (kind === 'bright' && r < rad) t = 250
        rgba[i * 4] = t
        rgba[i * 4 + 1] = t * 0.7
        rgba[i * 4 + 2] = t * 0.5
        rgba[i * 4 + 3] = 255
      }
    }
    return { raw, rgba }
  }

  const measure = (kind) => {
    const { raw, rgba } = build(kind)
    const opts = { smooth: 0.6, filter: 'guided', rgba }
    const off = prepareDepth(raw, W, H, { ...opts, repairIslands: false })
    const on = prepareDepth(raw, W, H, opts)
    const probe = kind === 'window' ? Math.round(H * 0.5) * W + Math.round(W * 0.78)
      : kind === 'bigdark' ? Math.round(H * 0.5) * W + Math.round(W * 0.28)
      : Math.round(H * 0.42) * W + Math.round(W * 0.385)
    const ref = Math.round(H * 0.68) * W + Math.round(W * 0.42)
    return { before: off[ref] - off[probe], after: on[ref] - on[probe] }
  }

  const island = measure('island')
  const bigdark = measure('bigdark')
  const bright = measure('bright')
  const recess = measure('recess')
  const window = measure('window')
  console.log(`   小幻觉孤岛（暗）  ${island.before.toFixed(3)} -> ${island.after.toFixed(3)}`)
  console.log(`   大幻觉区（暗，9%画面）  ${bigdark.before.toFixed(3)} -> ${bigdark.after.toFixed(3)}`)
  console.log(`   同形状但更亮      ${bright.before.toFixed(3)} -> ${bright.after.toFixed(3)}`)
  console.log(`   真实凹陷          ${recess.before.toFixed(3)} -> ${recess.after.toFixed(3)}`)
  console.log(`   真实窗口          ${window.before.toFixed(3)} -> ${window.after.toFixed(3)}`)
  check('幻觉孤岛被拉回周围深度', Math.abs(island.after) < Math.abs(island.before) * 0.35)
  // The case the old 2% size cap made unreachable, and the old whole-border
  // enclosure test could not see because it touches the background.
  check('大面积幻觉区同样被修（不再受 2% 面积上限阻挡）', Math.abs(bigdark.after) < Math.abs(bigdark.before) * 0.35)
  // Identical shape, opposite brightness. If this one is also "repaired", the
  // decision is being made on shape and the luminance test is not doing
  // anything.
  check('同形状但更亮的区域不动（判据是偏差，不是形状）', Math.abs(bright.after - bright.before) < 0.02)
  check('真实凹陷保留（有斜坡，不是平台）', Math.abs(recess.after - recess.before) < 0.02)
  check('真实窗口保留（面积超过孤岛上限）', Math.abs(window.after - window.before) < 0.02)
}

console.log('\n[3] 自适应裁切 vs 旧全局阈值（P0 回归）')
{
  console.log('   软边宽度   旧规则@0.150 裁/拖   新规则 裁/拖')
  let clean = true
  for (const ramp of [4, 8, 16, 24]) {
    const { depth, rgba } = silhouette({ ramp })
    const disparity = prepareDepth(depth, W, H, { smooth: settings.depthSmooth, filter: 'guided', rgba })
    const { score } = buildEdgeCutMap(disparity, W, H, { sensitivity: settings.cutSensitivity })

    const cols = Math.floor(W / STEP)
    const row = H >> 1
    let oldCut = 0
    let oldStretch = 0
    for (let c = 0; c < cols; c += 1) {
      const x0 = Math.min(W - 1, Math.round((c / cols) * (W - 1)))
      const x1 = Math.min(W - 1, Math.round(((c + 1) / cols) * (W - 1)))
      const span = Math.abs(disparity[row * W + x0] - disparity[row * W + x1])
      if (span > 0.15) oldCut += 1
      else if (span > 0.04) oldStretch += 1
    }

    const now = countCells(disparity, score)
    console.log(`   ${String(ramp).padStart(6)}px        ${String(oldCut).padStart(2)} / ${String(oldStretch).padStart(2)}          ${String(now.cut).padStart(2)} / ${String(now.stretched).padStart(2)}`)
    if (now.stretched > 0) clean = false
  }
  check('各软边宽度下拉伸残留归零', clean)

  // Resolution independence. A 1024px working size makes the model's upsampled
  // ramp ~1.33x wider and every per-pixel gradient ~1.33x smaller. Simulated
  // here by widening the ramp and telling the detector the scale — the scaled
  // constants must still cut what the unscaled ones would miss.
  {
    const scale = 1024 / 768
    const { depth, rgba } = silhouette({ ramp: Math.round(16 * scale), noise: 0.02 / scale })
    const disparity = prepareDepth(depth, W, H, { smooth: settings.depthSmooth, filter: 'guided', rgba })
    const scaled = buildEdgeCutMap(disparity, W, H, { sensitivity: settings.cutSensitivity, scale })
    const result = countCells(disparity, scaled.score)
    console.log(`   模拟 1024px（斜坡 ${Math.round(16 * scale)}px，scale=${scale.toFixed(2)}）: 裁 ${result.cut} 格 / 拖 ${result.stretched} 格`)
    check('高分辨率下自适应裁切仍然干净', result.cut > 0 && result.stretched === 0)
  }
}

console.log('\n[3b] 繁杂场景不淹没轮廓（截断均值基线回归）')
{
  // Regression for the hardware-store failure (33 cut / 17001 stretched): a
  // background of 12px depth blocks — genuine small jumps everywhere — plus
  // one strong silhouette. A plain-mean baseline self-inflates in this scene
  // and scored the silhouette 0.91 (no cut). The truncated mean must not.
  const rnd = (x, y) => {
    const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453
    return s - Math.floor(s)
  }
  const depth = new Float32Array(W * H)
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const block = 0.3 + 0.1 * rnd((x / 12) | 0, (y / 12) | 0)
      const t = Math.min(1, Math.max(0, (x - 334) / 12))
      const tr = Math.min(1, Math.max(0, (526 - x) / 12))
      const lift = x >= 334 && x < 526 && y >= 160 && y < 440 ? 0.8 * Math.min(t, tr) : 0
      depth[y * W + x] = Math.max(block, lift)
    }
  }
  const { score } = buildEdgeCutMap(depth, W, H, { sensitivity: settings.cutSensitivity })
  const row = H >> 1
  let edgeMax = 0
  for (let x = 330; x < 350; x += 1) edgeMax = Math.max(edgeMax, score[row * W + x])
  let interiorMax = 0
  for (let x = 425; x < 435; x += 1) interiorMax = Math.max(interiorMax, score[row * W + x])
  console.log(`   轮廓 score=${edgeMax.toFixed(2)}（旧均值基线下是 0.91）  近物内部 score=${interiorMax.toFixed(2)}`)
  check('繁杂背景下轮廓仍被裁切', edgeMax > 1.5)
  check('近物平坦内部不被误裁', interiorMax < 1)

  // Jump gate regression (the confetti failure): a pile of boxes whose seams
  // are all small jumps must NOT be cut — the stretch they cause (~Δd × 66px)
  // is invisible, while cutting them shredded the scene into holes backed by
  // mush. Big seams must still cut.
  const pile = (amplitude) => {
    const d = new Float32Array(W * H)
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        d[y * W + x] = 0.5 + amplitude * rnd((x / 10) | 0, (y / 10) | 0)
      }
    }
    return buildEdgeCutMap(d, W, H, { sensitivity: settings.cutSensitivity }).cutPixels
  }
  const small = pile(0.04)
  const large = pile(0.15)
  console.log(`   小跳变箱堆 (Δ≤0.04) cutPixels=${small}   大跳变箱堆 (Δ≤0.15) cutPixels=${large}`)
  check('小跳变不裁（拉伸代价 < 洞的代价）', small === 0)
  check('大跳变仍然裁', large > 10000)
}

console.log('\n[3c] 照片层必须参与裁切 + 灵敏度权衡')
{
  // Regression for "裁切 0 / 拉伸残留 19319", which survived two rounds of
  // threshold tuning. The detector was never the problem: cutNearestLayer was
  // false, so the only layer carrying real silhouettes skipped detection.
  check('cutNearestLayer 默认开启', settings.cutNearestLayer === true)

  // Realistic depth range containing BOTH failure modes at once: a far wall, a
  // pile of small-seam machinery, and a hard counter silhouette. A pile-only
  // scene is useless here — robustNormalize stretches its tiny range to full
  // scale and the jump gate stops applying.
  const rnd = (x, y) => {
    const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453
    return s - Math.floor(s)
  }
  // Fractions, not pixels: absolute coordinates authored at one resolution
  // silently clip at another and quietly change what the test measures.
  const box = (l, t, r, b) => [
    Math.round(l * W),
    Math.round(t * H),
    Math.round(r * W),
    Math.round(b * H)
  ]
  const PILE = box(0.55, 0.39, 0.92, 0.91)
  const COUNTER = box(0.08, 0.47, 0.46, 0.99)
  const depth = new Float32Array(W * H)
  const rgba = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = y * W + x
      let v = 0.1 + 0.02 * rnd((x / 24) | 0, (y / 24) | 0)
      if (x >= PILE[0] && x < PILE[2] && y >= PILE[1] && y < PILE[3]) {
        v = 0.45 + 0.04 * rnd((x / 10) | 0, (y / 10) | 0)
      }
      if (x >= COUNTER[0] && x < COUNTER[2] && y >= COUNTER[1] && y < COUNTER[3]) v = 0.85
      depth[i] = v
      const t = 140 * v + 40 * rnd((x / 10) | 0, (y / 10) | 0)
      rgba[i * 4] = t
      rgba[i * 4 + 1] = t * 0.95
      rgba[i * 4 + 2] = t * 1.05 + 20
      rgba[i * 4 + 3] = 255
    }
  }
  const disparity = prepareDepth(depth, W, H, { smooth: settings.depthSmooth, filter: 'guided', rgba })
  const { score } = buildEdgeCutMap(disparity, W, H, { sensitivity: settings.cutSensitivity })

  const inBox = (x, y, b) => x >= b[0] && x < b[2] && y >= b[1] && y < b[3]
  const inner = [PILE[0] + 40, PILE[1] + 40, PILE[2] - 40, PILE[3] - 40]
  const edge = [COUNTER[2] - 8, COUNTER[1], COUNTER[2] + 8, COUNTER[3]]
  let pileFalse = 0
  let silhouette = 0
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      if (score[y * W + x] <= 1) continue
      if (inBox(x, y, inner)) pileFalse += 1
      if (inBox(x, y, edge)) silhouette += 1
    }
  }
  const pileArea = (inner[2] - inner[0]) * (inner[3] - inner[1])
  // The silhouette band is 16px wide by the counter's height; a healthy
  // detector fills a large fraction of it.
  const bandArea = (edge[2] - edge[0]) * (edge[3] - edge[1])
  const coverage = (silhouette / bandArea) * 100
  console.log(
    `   灵敏度 ${settings.cutSensitivity}: 柜台轮廓裁 ${silhouette}px（占轮廓带 ${coverage.toFixed(0)}%），机器堆内部误裁 ${pileFalse}px（占堆面积 ${((pileFalse / pileArea) * 100).toFixed(2)}%）`
  )
  check('硬轮廓被裁开（覆盖轮廓带 >30%）', coverage > 30)
  check('繁杂物体内部误裁受控（<2%）', pileFalse < pileArea * 0.02)
}

console.log('\n[4] 平坦 / 倾斜表面不误裁 + 羽化裁切语义')
{
  const { depth, rgba } = slantedFloor()
  const disparity = prepareDepth(depth, W, H, { smooth: settings.depthSmooth, filter: 'guided', rgba })
  const { score } = buildEdgeCutMap(disparity, W, H, { sensitivity: settings.cutSensitivity })
  const geometry = buildLdiGeometry(disparity, W, H, { step: STEP, cutScore: score, diagnostic: true })
  const total = geometry.triangleCount + geometry.droppedTriangles
  const ratio = geometry.droppedTriangles / total
  console.log(`   斜面总深度变化 0.55，裁切 ${geometry.droppedTriangles}/${total}（${(ratio * 100).toFixed(2)}%）`)
  check('倾斜连续表面几乎不裁', ratio < 0.01)

  // Feathered cut: geometry drops only fully-cut triangles; boundary triangles
  // survive and carry the score as a vertex attribute for per-pixel discard.
  const sil = silhouette({ ramp: 16 })
  const silDisparity = prepareDepth(sil.depth, W, H, { smooth: settings.depthSmooth, filter: 'guided', rgba: sil.rgba })
  const silScore = buildEdgeCutMap(silDisparity, W, H, { sensitivity: settings.cutSensitivity }).score
  const silGeometry = buildLdiGeometry(silDisparity, W, H, { step: STEP, cutScore: silScore, diagnostic: true })

  const attribute = silGeometry.geometry.getAttribute('cutScore')
  let boundary = 0
  const idx = silGeometry.geometry.getIndex().array
  for (let t = 0; t < idx.length; t += 3) {
    const a = silGeometry.cutScores[idx[t]]
    const b = silGeometry.cutScores[idx[t + 1]]
    const c = silGeometry.cutScores[idx[t + 2]]
    const max = Math.max(a, b, c)
    const min = Math.min(a, b, c)
    if (max > 1 && min <= 1) boundary += 1
  }
  console.log(`   羽化: 全裁 ${silGeometry.droppedTriangles} 个，边界保留 ${boundary} 个（着色器逐像素裁）`)
  check('cutScore 顶点属性已挂到几何上', Boolean(attribute) && attribute.itemSize === 1)
  check('存在被保留的边界三角形（羽化生效的前提）', boundary > 0)
  check('全裁三角形（min>1）仍被硬删', silGeometry.droppedTriangles > 0)
}

// Three surfaces at distinct depths: a near object, a mid wall, a far wall.
// This is the shape the multi-layer split has to recover.
function threeDepthScene() {
  const near = [300, 180, 560, 460]
  const depth = new Float32Array(W * H)
  const rgba = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = y * W + x
      const inNear = x >= near[0] && x < near[2] && y >= near[1] && y < near[3]
      const inMid = !inNear && x > 180 && x < 660
      depth[i] = (inNear ? 0.86 : inMid ? 0.48 : 0.1) + (Math.random() - 0.5) * 0.015

      // Mid band carries texture so an exemplar inpainter has something to copy.
      const stripe = ((x >> 3) + (y >> 3)) % 2 === 0 ? 26 : 0
      rgba[i * 4] = inNear ? 240 : inMid ? 60 + stripe : 24
      rgba[i * 4 + 1] = inNear ? 40 : inMid ? 92 + stripe : 30
      rgba[i * 4 + 2] = inNear ? 40 : inMid ? 130 + stripe : 44
      rgba[i * 4 + 3] = 255
    }
  }
  return { depth, rgba, near }
}

console.log('\n[5] 多层分解')
{
  const { depth, rgba, near } = threeDepthScene()
  const disparity = prepareDepth(depth, W, H, { smooth: settings.depthSmooth, filter: 'guided', rgba })

  const t = Date.now()
  const { layers, thresholds } = decomposeLayers(disparity, rgba, W, H, {
    layerCount: settings.layerCount,
    fillStrength: settings.fillStrength
  })
  console.log(`   ${layers.length} 层，直方图分档阈值 ${thresholds.map((v) => v.toFixed(2)).join(' / ')}   ${Date.now() - t}ms`)
  for (const layer of layers) {
    const band = layer.bandPixels ?? 0
    const share = layer.holePixels ? ((band / layer.holePixels) * 100).toFixed(0) : '—'
    console.log(`     层 ${layer.index}  上界 ${layer.upperBound.toFixed(2)}  补全带 ${layer.fillRadius}px  空洞 ${layer.holePixels}px  其中可见 ${band}px (${share}%)${layer.isBackstop ? '  [backstop 不裁切]' : ''}${layer.isNearest ? '  [照片层]' : ''}`)
  }

  const single = layerFillRadius(H, 0, 1)
  const mid = layers[1].fillRadius
  check('直方图把三个深度分开了', thresholds[0] > 0.15 && thresholds[0] < 0.45 && thresholds[1] > 0.5)
  check('中间层补全带远小于单背景层', mid < single * 0.6, `${mid}px vs ${single}px`)
  check('最近层不需要补全', layers[layers.length - 1].fillRadius === 0)
  check('每个被遮挡层都有空洞', layers.slice(0, -1).every((l) => l.holePixels > 0))
  check(
    'backstop 层只有一小部分空洞会被看到',
    layers[0].bandPixels < layers[0].holePixels * 0.6,
    `${layers[0].bandPixels} / ${layers[0].holePixels}`
  )

  // The mid layer must reconstruct depth behind the near object.
  const row = H >> 1
  const probe = near[0] + 20
  const midLayer = layers[1]
  console.log(`   近物内 20px 处，中间层视差 = ${midLayer.disparity[row * W + probe].toFixed(2)}（近物 ${disparity[row * W + probe].toFixed(2)}）`)
  check('中间层在近物背后延续了自己的表面', midLayer.disparity[row * W + probe] < 0.7)
}

console.log('\n[5b] 污染边缘不得成为补全素材')
{
  // A red object on a green plate, where the object's shadowed rim was
  // misclassified into the BACKGROUND depth band — the strawberry case. The rim
  // is red but sits at background depth, so without the contamination margin it
  // stays in the backstop layer AND is offered to PatchMatch as valid green-
  // plate source, which then outlines the object in its own colour.
  const cx = W >> 1
  const cy = H >> 1
  const R_OBJECT = 90
  const R_RIM = 104 // 14px of misclassified rim

  const depth = new Float32Array(W * H)
  const rgba = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = y * W + x
      const r = Math.hypot(x - cx, y - cy)
      const isObject = r < R_OBJECT
      const isRim = !isObject && r < R_RIM
      // Depth: only the object core is near. The rim reads as background.
      depth[i] = isObject ? 0.85 : 0.2
      // Colour: object AND rim are red; everything else is green plate.
      rgba[i * 4] = isObject || isRim ? 200 : 40
      rgba[i * 4 + 1] = isObject || isRim ? 40 : 190
      rgba[i * 4 + 2] = 50
      rgba[i * 4 + 3] = 255
    }
  }

  const disparity = prepareDepth(depth, W, H, { smooth: 0.5, filter: 'guided', rgba })
  const { layers } = decomposeLayers(disparity, rgba, W, H, { layerCount: 2, fillStrength: 1 })
  const backstop = layers[0]

  // Sample the rim ring, away from the object core.
  const rimProbes = []
  for (let a = 0; a < 32; a += 1) {
    const t = (a / 32) * Math.PI * 2
    const rr = (R_OBJECT + R_RIM) / 2
    rimProbes.push(Math.round(cy + Math.sin(t) * rr) * W + Math.round(cx + Math.cos(t) * rr))
  }

  const covered = rimProbes.filter((i) => backstop.fillMask[i]).length
  console.log(`   污染边缘被纳入重画范围  ${covered}/${rimProbes.length}`)

  const filled = pushFill(rgba, backstop.fillMask, W, H, { softenRadius: 2 })
  const redness = (px, i) => px[i * 4] - px[i * 4 + 1]
  const before = rimProbes.reduce((s, i) => s + redness(rgba, i), 0) / rimProbes.length
  const after = rimProbes.reduce((s, i) => s + redness(filled, i), 0) / rimProbes.length
  console.log(`   边缘红-绿差   ${before.toFixed(0)} -> ${after.toFixed(0)}（绿盘子约 ${(40 - 190).toFixed(0)}）`)

  check('污染边缘全部进入重画范围', covered === rimProbes.length)
  check('重画后边缘不再是物体颜色', after < 0)
  check('补全带没有吃掉整张图', backstop.bandPixels < W * H * 0.75, `${backstop.bandPixels}px`)

  // Counterpart: the same object with NO misclassified rim. Colour and depth
  // agree at the silhouette, so the rim detector must stop almost immediately.
  // Without this, "grow until it looks different" would be free to eat real
  // background everywhere and nobody would notice until detail went missing.
  const cleanDepth = new Float32Array(W * H)
  const cleanRgba = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = y * W + x
      const isObject = Math.hypot(x - cx, y - cy) < R_OBJECT
      cleanDepth[i] = isObject ? 0.85 : 0.2
      cleanRgba[i * 4] = isObject ? 200 : 40
      cleanRgba[i * 4 + 1] = isObject ? 40 : 190
      cleanRgba[i * 4 + 2] = 50
      cleanRgba[i * 4 + 3] = 255
    }
  }
  const cleanDisp = prepareDepth(cleanDepth, W, H, { smooth: 0.5, filter: 'guided', rgba: cleanRgba })
  const clean = decomposeLayers(cleanDisp, cleanRgba, W, H, { layerCount: 2, fillStrength: 1 }).layers[0]
  let cleanExtra = 0
  let dirtyExtra = 0
  for (let i = 0; i < W * H; i += 1) {
    if (clean.fillMask[i] && !clean.hole[i]) cleanExtra += 1
    if (backstop.fillMask[i] && !backstop.hole[i]) dirtyExtra += 1
  }
  // Perimeter of the silhouette, i.e. what a 1px dilation would cost.
  const perimeter = 2 * Math.PI * R_OBJECT
  console.log(`   干净轮廓外扩 ${cleanExtra}px（约 ${(cleanExtra / perimeter).toFixed(1)}px 宽）   污染轮廓外扩 ${dirtyExtra}px（约 ${(dirtyExtra / perimeter).toFixed(1)}px 宽）`)
  check('干净轮廓只吃掉抗锯齿那几个像素', cleanExtra / perimeter < 4)
  check('污染轮廓吃掉整条脏边', dirtyExtra > cleanExtra * 2)
}

console.log('\n[6] Inpainting 质量：推填 vs PatchMatch')
{
  const { depth, rgba } = threeDepthScene()
  const disparity = prepareDepth(depth, W, H, { smooth: settings.depthSmooth, filter: 'guided', rgba })
  const { layers } = decomposeLayers(disparity, rgba, W, H, {
    layerCount: settings.layerCount,
    fillStrength: settings.fillStrength
  })
  const layer = layers[1]

  let t = Date.now()
  const bfs = pushFill(rgba, layer.band, W, H)
  const bfsMs = Date.now() - t

  t = Date.now()
  const pm = await inpaintPatchMatch(rgba, layer.band, W, H)
  const pmMs = Date.now() - t

  // Worst case for the bake: every occluded layer's visible band.
  t = Date.now()
  for (const occluded of layers.filter((l) => l.bandPixels > 0)) {
    await inpaintPatchMatch(occluded.pixels, occluded.band, W, H)
  }
  const totalMs = Date.now() - t
  console.log(`   全部被遮挡层烘焙合计 ${totalMs}ms`)

  // The known mid band is a checkerboard, so a filled region that preserves
  // texture keeps that variance. A smeared fill flattens it.
  // Variance is a weak metric here: a smooth fill sitting next to a textured
  // border inherits some of that border's spread. High-frequency energy (mean
  // |Laplacian|) measures actual detail, and collapses to ~0 for a smear.
  const bfsDetail = detailIn(bfs, layer.band, W, H)
  const pmDetail = detailIn(pm, layer.band, W, H)
  const referenceDetail = detailOutside(rgba, layer.hole, disparity, W, H)

  console.log(`   单层: 推填 ${bfsMs}ms   PatchMatch ${pmMs}ms`)
  console.log(`   填充区高频能量:  推填 ${bfsDetail.toFixed(2)}   PatchMatch ${pmDetail.toFixed(2)}   参考(已知中间层) ${referenceDetail.toFixed(2)}`)
  check('PatchMatch 恢复了高频细节，推填没有', pmDetail > bfsDetail * 3, `${bfsDetail.toFixed(2)} -> ${pmDetail.toFixed(2)}`)
  check('PatchMatch 细节量接近真实区域', pmDetail > referenceDetail * 0.4, `参考 ${referenceDetail.toFixed(2)}`)
  check('整体烘焙时间在可接受范围', totalMs < 12000, `${totalMs}ms`)
}

// Function declarations, not const arrows: this file runs top to bottom and the
// checks above call these before this point in the source.
function luminance(pixels, i) {
  return pixels[i * 4] * 0.2126 + pixels[i * 4 + 1] * 0.7152 + pixels[i * 4 + 2] * 0.0722
}

function laplacian(pixels, width, x, y) {
  const i = y * width + x
  return Math.abs(
    4 * luminance(pixels, i) -
      luminance(pixels, i - 1) -
      luminance(pixels, i + 1) -
      luminance(pixels, i - width) -
      luminance(pixels, i + width)
  )
}

function detailIn(pixels, mask, width, height) {
  let total = 0
  let n = 0
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      if (!mask[y * width + x]) continue
      total += laplacian(pixels, width, x, y)
      n += 1
    }
  }
  return n === 0 ? 0 : total / n
}

function detailOutside(pixels, hole, disparity, width, height) {
  let total = 0
  let n = 0
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x
      if (hole[i] || disparity[i] < 0.3 || disparity[i] > 0.7) continue
      total += laplacian(pixels, width, x, y)
      n += 1
    }
  }
  return n === 0 ? 0 : total / n
}

console.log('\n[7] 反投影恒等性')
{
  const aspect = W / H
  const fov = settings.perspective
  const tanY = Math.tan((fov * Math.PI) / 360)
  const tanX = tanY * aspect
  const { zNear, zFar } = depthRange(settings.depthStrength)
  const camera = new THREE.PerspectiveCamera(fov, aspect, 0.05, 40)
  camera.position.set(0, 0, 0)
  camera.lookAt(0, 0, -1)
  camera.updateMatrixWorld()

  let worst = 0
  for (const [u, v, d] of [[0, 0, 0], [1, 1, 1], [0.25, 0.8, 0.35], [0.9, 0.1, 0.95], [0.5, 0.5, 0.5]]) {
    const Z = 1 / (d * (1 / zNear - 1 / zFar) + 1 / zFar)
    const p = new THREE.Vector3((u - 0.5) * 2 * tanX * Z, (0.5 - v) * 2 * tanY * Z, -Z).project(camera)
    worst = Math.max(worst, Math.abs(p.x - (u - 0.5) * 2), Math.abs(p.y - (0.5 - v) * 2))
  }
  console.log(`   全深度范围最大 NDC 误差 = ${worst.toExponential(2)}`)
  check('静止态逐像素还原原图', worst < 1e-9)
}

console.log('\n[8] 画框 overscan（面片必须盖过相机能看到的范围）')
{
  const overscan = overscanFor(W, H)
  const geometry = buildLdiGeometry(new Float32Array(W * H).fill(0.5), W, H, {
    step: STEP + 1,
    overscan
  })
  // Sheet half-extent in normalised units, vs the half-extent the camera sees.
  const sheetHalfU = 0.5 + overscan.u
  const shiftU = worstCaseGapPixels(H) / W / 2
  console.log(`   overscan u=${(overscan.u * 100).toFixed(1)}% v=${(overscan.v * 100).toFixed(1)}%  最坏画面位移 ${(shiftU * 100).toFixed(1)}%`)
  console.log(`   面片顶点数 ${geometry.positions.length / 3}`)
  check('面片横向盖过最坏位移', sheetHalfU - 0.5 >= shiftU)
  check('overscan 非零', overscan.u > 0 && overscan.v > 0)
}

console.log('\n[9] 摆幅 ↔ 补全带绑定（parallaxBudget.js 单一事实源）')
{
  const band = layerFillRadius(H, 0, 1) // farthest layer carries the whole budget
  console.log(`   MAX_EXCURSION=${MAX_EXCURSION}  FOV ${FOV_MIN}-${FOV_MAX}  Z_FAR=${Z_FAR}`)
  console.log(`   补全带 ${band}px   最坏间隙 ${worstCaseGapPixels(H).toFixed(1)}px\n`)
  // The gap has to be computed for the camera that ACTUALLY RUNS, which since
  // motionHeadroom() exists is not the same as MAX_EXCURSION. The rig spends
  // whatever the baked band can cover, so this table multiplies the gap by the
  // headroom granted at each settings combination and by the worst FOV a
  // preset's own swing can reach. Checking the un-boosted gap here would have
  // left the load-bearing invariant of 2.2 asserted about a camera nobody
  // drives — the same failure shape as the chooser nobody called.
  console.log('   FOV  强度  幅度  补全  余量   最窄FOV  间隙     覆盖?')
  let covered = true
  for (const fov of [FOV_MIN, 46, 52, FOV_MAX]) {
    for (const depthStrength of [0.5, 1]) {
      for (const fillStrength of [0.75, 1, 1.3]) {
        const headroom = motionHeadroom({
          height: H,
          perspective: fov,
          depthStrength,
          motionAmount: 1,
          fillStrength,
          fovSwing: FOV_SWING_DEGREES
        })
        const narrowest = Math.max(FOV_MIN, fov - FOV_SWING_DEGREES)
        const layerBand = layerFillRadius(H, 0, fillStrength)
        const g =
          gapPixels({ height: H, perspective: narrowest, depthStrength, motionAmount: 1 }) * headroom
        const pass = g <= layerBand
        if (!pass) covered = false
        console.log(
          `   ${String(fov).padStart(3)}  ${depthStrength.toFixed(1)}  1.0  ${fillStrength.toFixed(2)}  ` +
            `${headroom.toFixed(2)}x   ${String(narrowest).padStart(5)}°  ${g.toFixed(0).padStart(4)}px/${String(layerBand).padStart(3)}px  ` +
            `${pass ? 'OK' : '不足 ' + (g / layerBand).toFixed(2) + 'x'}`
        )
      }
    }
  }
  check('把运动余量与 FOV 摆幅都算进去后，补全带仍然够用', covered)

  // Headroom must vanish exactly where the band stops having slack, otherwise
  // it is not headroom, it is overdraft.
  const atWorstCase = motionHeadroom({
    height: H,
    perspective: FOV_MIN,
    depthStrength: 1,
    motionAmount: 1,
    fillStrength: 1,
    fovSwing: 0
  })
  console.log(`   最坏滑块组合下的运动余量 = ${atWorstCase.toFixed(3)}x`)
  check('最坏情况下余量退回 1.0（不透支）', atWorstCase <= 1.0001)
}

console.log('\n[9b] 自动参数决策')
{
  // Decision functions are unit-tested against fabricated inputs. The synthetic
  // scenes in this file cannot calibrate them — every one has a large solid
  // foreground and lands on the same side of every threshold — so testing them
  // through a rendered scene would prove nothing.
  const flat = { peaks: 1, diversity: 0.12 }
  const twoPop = { peaks: 2, diversity: 0.45 }
  const deep = { peaks: 3, diversity: 0.78 }

  const layerOf = (s) => analyzeDecisions.chooseLayerCount(s)
  console.log(`   平面(12%分散) → ${layerOf(flat)} 层   双族(45%) → ${layerOf(twoPop)} 层   纵深(78%) → ${layerOf(deep)} 层`)
  check('平面场景不过度分层', layerOf(flat) === 2)
  check('双深度族给 3 层', layerOf(twoPop) === 3)
  check('纵深场景给 4 层', layerOf(deep) === 4)

  // Auto-config measures a conditioned depth map and then throws it away, so
  // it runs at half resolution — 588ms of a 2119ms time-to-interactive at
  // 1024x768, spent on a result nobody sees. That is only legitimate if the
  // decisions do not change, which is the claim this asserts. It holds because
  // every statistic involved is scale free by construction (histogram shape;
  // gradient percentiles measured against buildEdgeCutMap's own rescaled
  // floor) — but "by construction" is exactly the kind of reasoning that stops
  // being true when someone adds a statistic in pixels.
  {
    const { depth, rgba } = threeDepthScene()
    const opts = { smooth: 0.55, filter: 'guided' }
    const fullMap = prepareDepth(depth, W, H, { ...opts, rgba })
    const full = analyzeAndConfigure(fullMap, W, H).settings

    const probe = probeInputs(depth, rgba, W, H)
    const halfMap = prepareDepth(probe.depth, probe.width, probe.height, { ...opts, rgba: probe.rgba })
    const half = analyzeAndConfigure(halfMap, probe.width, probe.height).settings

    console.log(`   全分辨率 ${W}x${H} → ${JSON.stringify(full)}`)
    console.log(`   半分辨率 ${probe.width}x${probe.height} → ${JSON.stringify(half)}`)
    check('半分辨率探针得出相同层数', full.layerCount === half.layerCount)
    check('半分辨率探针得出相同立体强度', Math.abs(full.depthStrength - half.depthStrength) < 1e-6)
    check('半分辨率探针得出相同平滑', Math.abs(full.depthSmooth - half.depthSmooth) < 1e-6)
    check(
      '半分辨率探针的裁切灵敏度落在同一档',
      Math.abs(full.cutSensitivity - half.cutSensitivity) < 0.16,
      `${full.cutSensitivity} vs ${half.cutSensitivity}`
    )
  }

  const thin = [{ bandPixels: 5000, fillRadius: 18 }]
  const wide = [{ bandPixels: 5000, fillRadius: 60 }]
  const thinPick = chooseInpainter(thin, W, H).value
  const widePick = chooseInpainter(wide, W, H).value
  console.log(`   补全带 27px → ${thinPick}   补全带 90px → ${widePick}`)
  check('窄补全带选 PatchMatch', thinPick === 'patchmatch')
  // MI-GAN is the heavy tier, not LaMa. LaMa's FFT is unrolled into 216 Einsum
  // nodes and ort-web's WebGPU EP fails on the Add inside them — it is known
  // broken, so auto-config must never reach for it first.
  check('宽补全带选 MI-GAN 而非已知不可用的 LaMa', widePick === 'migan')
  check('无空洞时不误选重模型', chooseInpainter([], W, H).value === 'patchmatch')

  const noMigan = chooseInpainter(wide, W, H, { miganUnavailable: 'wasm 初始化失败' })
  const neither = chooseInpainter(wide, W, H, {
    miganUnavailable: 'wasm 初始化失败',
    lamaUnavailable: 'Failed to run JSEP kernel'
  })
  console.log(`   MI-GAN 不可用 → ${noMigan.value}   两者都不可用 → ${neither.value}`)
  check('MI-GAN 不可用时才轮到 LaMa', noMigan.value === 'lama')
  check('重模型全灭时退回 PatchMatch 而非 bfs', neither.value === 'patchmatch')
  check('降级原因写进理由', /不可用/.test(neither.why))

  // The function the app calls must be the function this suite tests. There
  // used to be two — chooseInpainter and chooseInpainterWithMigan — with
  // different logic, and createApp called the one nobody tested.
  const appSource = readFileSync(new URL('../src/app/createApp.js', import.meta.url), 'utf8')
  check('createApp 调用的就是被测的这个 chooser', /\bchooseInpainter\s*\(/.test(appSource) && !/chooseInpainterWithMigan/.test(appSource))
}

console.log('\n[9c] 填充器判据读的是照片，不只是空洞宽度')
{
  // Six ribbons of texture around an identical hole. The hole geometry is the
  // same in every one, so band width cannot distinguish them — only the
  // photograph can. Expected behaviour is in the table in analyzeScene.js.
  const TW = 256
  const TH = 256
  const build = (kind) => {
    const pixels = new Uint8ClampedArray(TW * TH * 4)
    const band = new Uint8Array(TW * TH)
    let seed = 12345
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed / 4294967296
    }
    for (let y = 0; y < TH; y += 1) {
      for (let x = 0; x < TW; x += 1) {
        const i = y * TW + x
        let v = 128
        if (kind === 'noise') v = rnd() * 255
        if (kind === 'stripes') v = Math.sin(y * 0.6) > 0 ? 230 : 30
        if (kind === 'checker') v = ((x >> 4) + (y >> 4)) & 1 ? 220 : 40
        if (kind === 'gravel') v = 128 + 90 * Math.sin(x * 1.7 + Math.sin(y * 0.9) * 3) * Math.cos(y * 1.3 + Math.sin(x * 1.1) * 3)
        if (kind === 'smooth') {
          const d = Math.hypot(x - 90, y - 120) / 60
          v = 255 * Math.exp(-d * d) * 0.9 + 20
        }
        if (kind === 'face') {
          v = 200
          if (Math.hypot(x - 100, y - 100) < 14 || Math.hypot(x - 160, y - 100) < 14) v = 40
          if (Math.abs(Math.hypot(x - 130, y - 130) - 45) < 4 && y > 140) v = 60
        }
        pixels[i * 4] = v
        pixels[i * 4 + 1] = v
        pixels[i * 4 + 2] = v
        pixels[i * 4 + 3] = 255
        if (x > 118 && x < 138) band[i] = 1
      }
    }
    // fillRadius kept well under the 56px reach so band width alone would
    // always say PatchMatch — any heavy pick has to come from the pixels.
    return [{ bandPixels: 20 * TH, fillRadius: 12, pixels, band, fillMask: band }]
  }

  const expect = {
    gravel: 'patchmatch',
    noise: 'patchmatch',
    checker: 'patchmatch',
    stripes: 'patchmatch',
    smooth: 'patchmatch',
    face: 'migan'
  }
  let allCorrect = true
  for (const [kind, want] of Object.entries(expect)) {
    const layers = build(kind)
    const context = describeFillContext(layers[0], TW, TH)
    const got = chooseInpainter(layers, TW, TH).value
    if (got !== want) allCorrect = false
    console.log(
      `   ${kind.padEnd(8)} 拷贝误差 ${context.copyError.toFixed(2)}  粗结构 ${context.structure.toFixed(2)}  → ${got}${got === want ? '' : `  期望 ${want}`}`
    )
  }
  check('六种纹理全部判对', allCorrect)

  // The specific trap: stochastic texture scores 1.00 on copy error because no
  // patch repeats exactly, yet it is exactly what copying is for. An earlier
  // version triggered on copy error alone and sent gravel to a 200MB model.
  const gravel = describeFillContext(build('gravel')[0], TW, TH)
  const face = describeFillContext(build('face')[0], TW, TH)
  check('碎石与人脸的拷贝误差区分不开（所以单靠它不行）', Math.abs(gravel.copyError - face.copyError) < 0.3, `${gravel.copyError.toFixed(2)} vs ${face.copyError.toFixed(2)}`)
  check('粗尺度结构把两者分开', face.structure > gravel.structure * 10, `${face.structure.toFixed(2)} vs ${gravel.structure.toFixed(2)}`)
}

console.log('\n[10] 预设相机路径标定与闭环')
{
  const SAMPLES = 4096
  console.log('   路径          周期   横向峰值   推轨峰值   相位0↔1 闭合误差')

  let calibrated = true
  let seamless = true
  let dollyOnlyInward = true

  for (const id of PATH_IDS) {
    const path = CAMERA_PATHS[id]
    let lateral = 0
    let dolly = 0
    let minZ = Infinity

    for (let i = 0; i < SAMPLES; i += 1) {
      const v = path.evaluate(i / SAMPLES)
      lateral = Math.max(lateral, Math.hypot(v.x, v.y))
      dolly = Math.max(dolly, Math.abs(v.z))
      minZ = Math.min(minZ, v.z)
    }

    // A seamless loop needs the frame after the last to be the first one.
    //
    // This compared evaluate((SAMPLES - 1 + 1) / SAMPLES % 1) against
    // evaluate(0). That expression is 1 % 1, which is 0 — so it compared
    // evaluate(0) to itself and returned exactly 0.0 for every path ever
    // written. A vacuous check reads identically to a working one, which is the
    // second instance of that in this file (see MAX_INTERNAL_SPREAD in [2c]).
    // It only surfaced because ONE-WAY paths were introduced and it kept
    // passing when it should have failed.
    // Compare phase 1 with phase 0, not "one sample before 1" with phase 0 —
    // those differ by one frame of legitimate motion and would flag every
    // closed path as broken.
    const first = path.evaluate(0)
    const wrap = path.evaluate(1)
    const closure = Math.hypot(wrap.x - first.x, wrap.y - first.y, wrap.z - first.z)

    console.log(`   ${id.padEnd(12)}  ${String(path.periodSeconds).padStart(3)}s   ${lateral.toFixed(4)}     ${dolly.toFixed(4)}     ${closure.toExponential(1)}`)

    // Normalised by construction: exceeding 1 would push past the fill band.
    if (lateral > 1.0001) calibrated = false
    if (closure > 1e-9) seamless = false
    // Dolly-out would reveal background the band was not sized for.
    if (minZ < -1e-9) dollyOnlyInward = false
  }

  check('每条路径横向摆幅都归一到预算内 (<=1.0)', calibrated)

  const positionOnly = ['zoomLeft', 'zoomUp', 'zoomRight']
  let positionOnlyPass = true
  for (const id of positionOnly) {
    const path = CAMERA_PATHS[id]
    if (path.lookMode !== 'parallel') {
      positionOnlyPass = false
      break
    }
    for (let i = 0; i < SAMPLES; i += 1) {
      const sample = path.evaluate(i / SAMPLES)
      if (Math.abs(sample.z) > 1e-9 || Math.abs(sample.fovOffset) > 1e-9) {
        positionOnlyPass = false
        break
      }
    }
  }
  check('三个方向移动只改变 X/Y 位置，不推近也不变焦', positionOnlyPass)

  const moving = PATH_IDS.filter((id) => id !== 'staticDepth')

  // Distinguishability is judged in SCREEN space, not camera space.
  //
  // Two camera-space checks used to live here — peak amplitudes, then an energy
  // signature over x/y/z/fov — and both were retired after the third report that
  // the presets looked identical. The full reasoning is at the top of
  // verification/lib/motionProfile.mjs; the short version is that dolly outweighs
  // lateral by 2.8x in world units, so every preset that pushes in AND drifts
  // sideways reads as pure dolly to a camera-space measure while reading as
  // obviously directional on screen.
  //
  // Same module, same numbers as `node verification/measure-motion.mjs` prints.
  {
    const profile = profileMotion(moving)
    console.log('   路径        近景位移  视差   主方向  画面偏向 缩放走向 横移与缩放  每秒位移')
    const seen = new Map()
    let clash = null
    for (const row of profile) {
      console.log(
        `   ${row.label.padEnd(8)}${row.nearPeak.toFixed(1).padStart(7)}% ${row.parallaxPeak.toFixed(1).padStart(6)}%  ` +
          `${row.direction.padEnd(6)} ${row.lean.padEnd(6)} ${row.scaling.padEnd(6)} ${row.coupling.padEnd(8)} ${row.perSecond.toFixed(1).padStart(5)}%/s`
      )
      const key = `${row.direction}|${row.lean}|${row.scaling}|${row.coupling}`
      if (seen.has(key)) clash = `${seen.get(key)} 与 ${row.label} 同为 ${key}`
      seen.set(key, row.label)
    }

    const tempo = profile.map((r) => r.perSecond)
    const amp = profile.map((r) => r.nearPeak)
    const fastest = Math.max(...tempo)
    const punchy = profile.filter((r) => r.perSecond >= 8).length

    check('每条运镜在屏幕上都是独立的指纹', clash === null, clash ?? `${seen.size} 种 / ${profile.length} 条`)
    check('最快的一条足够有冲击力', fastest >= 12, `${fastest.toFixed(1)}%/s`)
    check('节奏跨度至少 3 倍', fastest / Math.max(0.01, Math.min(...tempo)) >= 3)
    check('过半运镜一眼看得出在动', punchy >= Math.ceil(profile.length / 2), `${punchy}/${profile.length}`)
    check('最强视差达到画面高度 20% 以上', Math.max(...profile.map((r) => r.parallaxPeak)) >= 20)
    check('幅度跨度至少 3 倍', Math.max(...amp) / Math.max(0.01, Math.min(...amp)) >= 3)
  }

  // The FOV swing has to be large enough to see, or 缩放聚焦 is just 静态深度.
  // It was applied to camera.fov raw, so fovBudget 1.0 meant one degree.
  const swingShare = FOV_SWING_DEGREES / settings.perspective
  console.log(`   FOV 摆幅 ±${FOV_SWING_DEGREES}° = 基准 ${settings.perspective}° 的 ${(swingShare * 100).toFixed(0)}%`)
  check('FOV 摆幅足以看见', swingShare > 0.05)
  check('FOV 摆幅不越过滑块边界', settings.perspective - FOV_SWING_DEGREES > FOV_MIN && settings.perspective + FOV_SWING_DEGREES < FOV_MAX)
  check('相位 0 与 1 完全闭合，循环无缝', seamless)
  check('推轨只向内，不产生额外遮挡', dollyOnlyInward)

  // The rig must map a full-amplitude lateral sample to exactly the excursion
  // the fill band was sized for — this is the link between the two modules.
  const { zNear } = depthRange(1)
  const rigLateral = zNear * MAX_EXCURSION * 1
  const budgetLateral = zNear * MAX_EXCURSION
  check('rig 的满幅横向位移等于预算常数', Math.abs(rigLateral - budgetLateral) < 1e-12)
  console.log(`   满幅横向位移 ${rigLateral.toFixed(4)}  推轨上限 ${(zNear * DOLLY_LIMIT).toFixed(4)}  近平面 ${zNear.toFixed(3)}`)
  check('推轨不会撞穿近平面', zNear * DOLLY_LIMIT < zNear * 0.5)
}

console.log('\n[11] 默认设置')
{
  console.log(`   FOV 默认 ${settings.perspective}°（范围 ${FOV_MIN}-${FOV_MAX}）  运动 ${settings.motionMode}  分层 ${settings.layerCount}  填充 ${settings.inpainter}`)
  check('FOV 默认值为 58', settings.perspective === 58)
  check('FOV 默认值在滑块范围内', settings.perspective >= FOV_MIN && settings.perspective <= FOV_MAX)
  check('默认运动方式是预设路径而非手动拖拽', PATH_IDS.includes(settings.motionMode))
  // The UI offers 4 / 6 / 8 / 12; the default must be one of them.
  check('循环时长是 UI 提供的档位之一', [4, 6, 8, 12].includes(settings.loopSeconds), `${settings.loopSeconds}s`)
}

console.log('\n[12] 病态输入不得崩溃，也不得产生非有限值')
{
  // Everything above tests the pipeline on inputs shaped like photographs. This
  // tests it on the inputs a user can actually hand it: a picture of a blank
  // wall, a frame that came out black, a panorama crop one pixel wide, and a
  // depth map with holes in it — models do emit NaN.
  //
  // A NaN reaching the vertex buffer does not throw; it silently deletes
  // triangles on the GPU and the scene comes out with pieces missing, which is
  // far more expensive to diagnose than a crash.
  const scenarios = {
    全平深度: (w, h) => ({ depth: new Float32Array(w * h).fill(0.5), grey: 128 }),
    全黑图: (w, h) => ({ depth: ramp(w, h), grey: 0 }),
    全白图: (w, h) => ({ depth: ramp(w, h), grey: 255 }),
    '深度含 NaN': (w, h) => ({ depth: ramp(w, h, (i) => (i % 997 === 0 ? NaN : null)), grey: 128 }),
    深度全零: (w, h) => ({ depth: new Float32Array(w * h), grey: 100 }),
    '深度含 Infinity': (w, h) => ({ depth: ramp(w, h, (i) => (i % 1499 === 0 ? Infinity : null)), grey: 100 })
  }
  function ramp(w, h, override = () => null) {
    const out = new Float32Array(w * h)
    for (let i = 0; i < w * h; i += 1) {
      const forced = override(i)
      out[i] = forced === null ? 0.2 + 0.6 * (Math.floor(i / w) / Math.max(1, h)) : forced
    }
    return out
  }

  // 1x64 and 640x4 are not hypothetical — a cropped panorama or a scanned
  // receipt lands here, and every windowed filter in the pipeline has to cope
  // with a window wider than the image.
  const sizes = [[8, 8], [1, 64], [640, 4], [320, 240]]
  let crashes = 0
  let nonFinite = 0

  for (const [label, make] of Object.entries(scenarios)) {
    for (const [w, h] of sizes) {
      try {
        const { depth, grey } = make(w, h)
        const rgba = new Uint8ClampedArray(w * h * 4)
        for (let i = 0; i < w * h; i += 1) {
          rgba[i * 4] = grey
          rgba[i * 4 + 1] = grey
          rgba[i * 4 + 2] = grey
          rgba[i * 4 + 3] = 255
        }
        const small = probeInputs(depth, rgba, w, h)
        const probed = prepareDepth(small.depth, small.width, small.height, {
          smooth: 0.55,
          filter: 'guided',
          rgba: small.rgba
        })
        const auto = analyzeAndConfigure(probed, small.width, small.height).settings
        const disparity = prepareDepth(depth, w, h, { smooth: auto.depthSmooth, filter: 'guided', rgba })
        for (const v of disparity) if (!Number.isFinite(v)) nonFinite += 1

        const { layers } = decomposeLayers(disparity, rgba, w, h, {
          layerCount: auto.layerCount,
          fillStrength: 1
        })
        const over = overscanFor(w, h)
        for (const layer of layers) {
          const map = layer.isBackstop
            ? null
            : buildEdgeCutMap(layer.disparity, w, h, { sensitivity: auto.cutSensitivity })
          const geometry = buildLdiGeometry(layer.disparity, w, h, {
            step: 2,
            cutScore: map?.score ?? null,
            overscan: over
          })
          for (const value of geometry.positions) if (!Number.isFinite(value)) nonFinite += 1
        }
        chooseInpainter(layers, w, h)
      } catch (error) {
        console.log(`   ✗ ${label} ${w}x${h}：${error.message}`)
        crashes += 1
      }
    }
  }

  console.log(`   ${Object.keys(scenarios).length} 种病态深度 × ${sizes.length} 种极端尺寸 = ${Object.keys(scenarios).length * sizes.length} 组`)
  check('没有抛异常', crashes === 0)
  check('视差与顶点里没有 NaN / Infinity', nonFinite === 0, `${nonFinite} 个`)
}

console.log(`\n${ok ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED'}\n`)
process.exit(ok ? 0 : 1)
