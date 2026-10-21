// Real-photograph regression suite.
//
//   node verification/visual-regression.mjs            # compare against baseline
//   node verification/visual-regression.mjs --update   # accept current as baseline
//   node verification/visual-regression.mjs octopus    # one photo (all depth variants)
//   node verification/visual-regression.mjs @moge2     # one depth model across all photos
//
// ---------------------------------------------------------------------------
// What this is for, and why verify-pipeline.mjs is not enough
// ---------------------------------------------------------------------------
// verify-pipeline.mjs builds its scenes from depth values written by hand. Those
// values are correct by construction, so the entire class of failure that has
// actually shipped — the depth model being confidently wrong about a real
// photograph — cannot occur in it. Eight attempts to reproduce the octopus eye
// misalignment there failed for that reason, and the bug was eventually found
// by a human looking at a screenshot.
//
// So this suite starts from real photographs and their real depth maps, runs
// the real pipeline, renders real parallax views, and compares everything to a
// committed baseline. It answers "did this change alter what the user sees",
// which is the question the synthetic suite structurally cannot answer.
//
// Both suites are needed. The synthetic one isolates a mechanism and proves it
// behaves; this one notices when something else moved.

import { join } from 'node:path'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import { prepareDepth } from '../src/depth/prepareDepth.js'
import { repairDepthIslands } from '../src/depth/repairDepthIslands.js'
import { decomposeLayers } from '../src/depth/layerDecomposition.js'
import { buildLdiGeometry } from '../src/scene/buildLdiGeometry.js'
import { buildEdgeCutMap } from '../src/depth/edgeCutMap.js'
import { inpaintPatchMatch } from '../src/inpaint/patchMatch.js'
import { pushFill } from '../src/inpaint/pushFill.js'
import { analyzeAndConfigure, chooseInpainter, describeFillContext } from '../src/depth/analyzeScene.js'
import { depthRange, overscanFor, MAX_EXCURSION, DOLLY_LIMIT } from '../src/config/parallaxBudget.js'
import { settings, qualityPresets } from '../src/config/settings.js'
import { makeCamera, rasterize } from './lib/rasterize.mjs'
import {
  BASELINE_ROOT,
  OUTPUT_ROOT,
  disparityToPixels,
  listFixtures,
  loadFixture,
  readBaseline,
  writeBaseline,
  writePng
} from './lib/fixtures.mjs'

const args = process.argv.slice(2)
const update = args.includes('--update')
const only = args.filter((a) => !a.startsWith('--'))

// Tolerances. A regression suite with zero tolerance on floating point is a
// suite people learn to ignore, and one with loose tolerance catches nothing.
// These are set just above the run-to-run noise of the pipeline (which is
// deterministic: PatchMatch gets a generator seeded by fixture name) and well below the size
// of every real defect this project has shipped.
const TOLERANCE = {
  // Mean, not max: the grid samples uv at vertices and interpolates between
  // them, so a single pixel on a hard colour edge can land one column over.
  // That is sub-pixel sampling, not a transform error. A transform error moves
  // the whole frame and shows up in the mean immediately.
  identityMean: 0.6,
  renderMeanDiff: 1.5, // 0-255 per channel, averaged over the frame
  ratio: 0.15 // relative drift allowed on counters
}

let failed = false
const note = (text) => console.log(`   ${text}`)
const verdict = (pass, text, detail = '') => {
  if (!pass) failed = true
  console.log(`   ${pass ? 'PASS' : 'FAIL'}  ${text}${detail ? '  — ' + detail : ''}`)
}

// The camera positions each fixture is judged at. Reference first: it is the
// identity check, and if it fails nothing else means anything.
function viewsFor(zNear) {
  const lateral = zNear * MAX_EXCURSION * settings.motionAmount
  const forward = zNear * DOLLY_LIMIT * settings.motionAmount
  return [
    { id: 'reference', offset: { x: 0, y: 0, z: 0 } },
    { id: 'left', offset: { x: -lateral, y: 0, z: 0 } },
    { id: 'right', offset: { x: lateral, y: 0, z: 0 } },
    { id: 'up', offset: { x: 0, y: lateral, z: 0 } },
    { id: 'dolly', offset: { x: 0, y: 0, z: -forward } }
  ]
}

function meanAbsDiff(a, b) {
  let sum = 0
  let n = 0
  for (let i = 0; i < a.length; i += 4) {
    sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])
    n += 3
  }
  return sum / n
}

function maxAbsDiff(a, b) {
  let worst = 0
  for (let i = 0; i < a.length; i += 4) {
    worst = Math.max(
      worst,
      Math.abs(a[i] - b[i]),
      Math.abs(a[i + 1] - b[i + 1]),
      Math.abs(a[i + 2] - b[i + 2])
    )
  }
  return worst
}

// Pixels the geometry never covered, i.e. the clear colour showing through.
//
// This is the 露底 defect that overscanFor() exists to prevent, and nothing was
// watching for its return. It must be exactly zero at every camera position the
// rig can reach; anything else means the sheet is smaller than the view.
//
// Counted from the depth buffer, not by matching the clear colour. The colour
// test was a false alarm on real photographs: dark scenes contain pixels that
// are exactly RGB(16,16,20) (bicycle has 7 in the source photo itself), and
// they were reported as uncovered at every view, the reference view included.
// A pixel no triangle reached still has depth Infinity — that cannot collide
// with anything in the photo.
function backgroundLeak(depthBuffer) {
  let leak = 0
  for (let i = 0; i < depthBuffer.length; i += 1) {
    if (depthBuffer[i] === Infinity) leak += 1
  }
  return leak
}

// How much of the photograph the cut destroys.
//
// At the reference position the photo layer covers the frame, so anything that
// differs from the source is a place where the cut removed it and the layer
// behind showed through. That is structurally necessary at a genuine depth
// discontinuity — the alternative is the stretched rubber sheet the cut exists
// to remove — but it is a COST, and it was untracked. Over-cutting shows up
// here as a widening band before anyone notices it on screen, which is the
// whole point: the confetti regression was found by a user, twice.
function cutLoss(rendered, source) {
  let lost = 0
  for (let i = 0; i < source.length; i += 4) {
    const delta =
      Math.abs(rendered[i] - source[i]) +
      Math.abs(rendered[i + 1] - source[i + 1]) +
      Math.abs(rendered[i + 2] - source[i + 2])
    if (delta > 60) lost += 1
  }
  return lost
}

// How different the synthesised band is from the real background around it.
//
// This is the strawberry red arc, expressed as a number. The fill band is
// supposed to continue the background; when the depth model misclassifies an
// object's shadowed rim into the background layer, the inpainter copies the
// OBJECT's colour into the band instead, and the band's colour distribution
// pulls away from the true background's.
function bandContamination(filled, original, band, fillMask, width, height) {
  const inside = [0, 0, 0]
  let insideCount = 0
  const outside = [0, 0, 0]
  let outsideCount = 0
  const count = width * height
  for (let i = 0; i < count; i += 1) {
    if (band[i]) {
      inside[0] += filled[i * 4]
      inside[1] += filled[i * 4 + 1]
      inside[2] += filled[i * 4 + 2]
      insideCount += 1
    } else if (!fillMask[i]) {
      outside[0] += original[i * 4]
      outside[1] += original[i * 4 + 1]
      outside[2] += original[i * 4 + 2]
      outsideCount += 1
    }
  }
  if (insideCount === 0 || outsideCount === 0) return 0
  let sum = 0
  for (let k = 0; k < 3; k += 1) sum += (inside[k] / insideCount - outside[k] / outsideCount) ** 2
  return Math.sqrt(sum)
}

async function runFixture(fixture) {
  const { name, width, height, rgba, depth } = fixture
  console.log(`\n[${name}] ${width}x${height}  ${fixture.meta.note ?? ''}`)

  // Auto-configure exactly as the app does, so the baseline reflects what a
  // user actually gets rather than whatever the defaults happen to be.
  const probe = prepareDepth(depth, width, height, { smooth: 0.6, filter: 'guided', rgba })
  const analysis = analyzeAndConfigure(probe, width, height)
  const tuned = { ...settings, ...analysis.settings }

  // Island repair, measured separately so a change to it is visible on its own.
  const normalised = prepareDepth(depth, width, height, {
    smooth: tuned.depthSmooth,
    filter: tuned.depthFilter,
    rgba,
    repairIslands: false
  })
  const repair = repairDepthIslands(normalised, width, height, rgba)
  const islandPixels = repair.islands.reduce((sum, island) => sum + island.size, 0)

  const disparity = prepareDepth(depth, width, height, {
    smooth: tuned.depthSmooth,
    filter: tuned.depthFilter,
    rgba
  })

  const { layers } = decomposeLayers(disparity, rgba, width, height, {
    layerCount: tuned.layerCount,
    fillStrength: tuned.fillStrength
  })

  let rimPixels = 0
  for (const layer of layers) {
    if (!layer.hole || !layer.fillMask) continue
    for (let i = 0; i < width * height; i += 1) {
      if (layer.fillMask[i] && !layer.hole[i]) rimPixels += 1
    }
  }

  // Fill, then build geometry — same order as LdiScene.
  let contamination = 0
  for (const layer of layers) {
    if (!layer.hole || layer.holePixels === 0) continue
    const original = layer.pixels
    const preview = pushFill(original, layer.fillMask ?? layer.hole, width, height, { softenRadius: 2 })
    const filled = await inpaintPatchMatch(preview, layer.band, width, height, undefined, {
      random: seededRandom(`${name}:${layers.indexOf(layer)}`)
    })
    contamination = Math.max(
      contamination,
      bandContamination(filled, rgba, layer.band, layer.fillMask ?? layer.hole, width, height)
    )
    layer.pixels = filled
  }

  const step = qualityPresets[tuned.quality]?.gridStep ?? qualityPresets.medium.gridStep
  const overscan = overscanFor(width, height)
  const renderLayers = []
  let triangles = 0
  let dropped = 0
  let stretched = 0

  for (const layer of layers) {
    const shouldCut = !layer.isBackstop && (!layer.isNearest || tuned.cutNearestLayer !== false)
    const cutMap = shouldCut
      ? buildEdgeCutMap(layer.disparity, width, height, { sensitivity: tuned.cutSensitivity })
      : null
    const geometry = buildLdiGeometry(layer.disparity, width, height, {
      step: layer.isNearest ? step : step + 1,
      cutScore: cutMap?.score ?? null,
      overscan
    })
    triangles += geometry.triangleCount
    dropped += geometry.droppedTriangles
    stretched += geometry.stretchedTriangles
    renderLayers.push({
      geometry: geometry.geometry,
      positions: geometry.positions,
      uvs: geometry.uvs,
      cutScores: geometry.cutScores,
      feather: Boolean(cutMap?.score),
      pixels: layer.pixels,
      sourceWidth: width,
      sourceHeight: height
    })
  }

  const { zNear, zFar } = depthRange(tuned.depthStrength)
  const tanY = Math.tan((tuned.perspective * Math.PI) / 360)
  const tanX = tanY * (width / height)
  const aspect = width / height

  const metrics = {
    settings: {
      layerCount: layers.length,
      depthStrength: round(tuned.depthStrength),
      cutSensitivity: round(tuned.cutSensitivity),
      depthSmooth: round(tuned.depthSmooth)
    },
    islands: repair.islands.length,
    islandPixels,
    rimPixels,
    triangles,
    dropped,
    stretched,
    contamination: round(contamination),
    inpainter: chooseInpainter(layers, width, height).value,
    views: {}
  }

  const context = describeFillContext(layers[0], width, height)
  if (context) {
    metrics.copyError = round(context.copyError)
    metrics.structure = round(context.structure)
  }

  const baseline = readBaseline(name)
  const outputDir = join(OUTPUT_ROOT, name)

  writePng(join(outputDir, 'depth.png'), disparityToPixels(disparity, width, height), width, height)

  // ---------------------------------------------------------------------------
  // Reprojection identity, isolated
  // ---------------------------------------------------------------------------
  // The naive version of this check — "render everything at the reference
  // position and compare to the photograph" — is wrong, and failed at a max
  // channel difference of 209 before the reason became clear: WHERE THE PHOTO
  // LAYER IS CUT, the reference view is supposed to show the synthesised layer
  // behind it. That difference is the pipeline working, not breaking.
  //
  // What the identity actually claims is narrower and still worth asserting:
  // the transform puts every surviving vertex back where it came from. So
  // render the photograph layer ALONE, with cutting disabled, at frameZoom 1.
  // Nothing is removed and nothing is synthesised, so any difference left is
  // the transform or the rasteriser drifting from ldi.glsl.js.
  {
    const photoLayer = layers[layers.length - 1]
    const plain = buildLdiGeometry(photoLayer.disparity, width, height, {
      step,
      cutScore: null,
      overscan
    })
    const camera = makeCamera({
      zNear,
      zFar,
      tanX,
      tanY,
      aspect,
      frameZoom: 1,
      offset: { x: 0, y: 0, z: 0 },
      pivotZ: zNear
    })
    const { pixels } = rasterize(
      [
        {
          geometry: plain.geometry,
          positions: plain.positions,
          uvs: plain.uvs,
          cutScores: null,
          feather: false,
          pixels: rgba,
          sourceWidth: width,
          sourceHeight: height
        }
      ],
      { width, height, invNear: 1 / zNear, invFar: 1 / zFar, tanX, tanY, camera }
    )
    writePng(join(outputDir, 'identity.png'), pixels, width, height)
    const worst = maxAbsDiff(pixels, rgba)
    const mean = meanAbsDiff(pixels, rgba)
    metrics.identityMax = worst
    metrics.identityMean = round(mean)
    verdict(
      mean <= TOLERANCE.identityMean,
      '参考视角逐像素还原原图（照片层单独、不裁切）',
      `平均差 ${mean.toFixed(3)}，最大 ${worst}`
    )
  }

  for (const view of viewsFor(zNear)) {
    // frameZoom crops IN so the sheet edges stay off screen, so a normal view
    // is a centre crop of the photograph, not the photograph. The reference
    // view drops it to 1 — that is the only setting at which the projection is
    // the identity and the pixel-exact comparison means anything.
    const camera = makeCamera({
      zNear,
      zFar,
      tanX,
      tanY,
      aspect,
      frameZoom: view.id === 'reference' ? 1 : tuned.frameZoom,
      offset: view.offset,
      pivotZ: zNear
    })
    const CLEAR = [16, 16, 20]
    const { pixels, depthBuffer } = rasterize(renderLayers, {
      width,
      height,
      invNear: 1 / zNear,
      invFar: 1 / zFar,
      tanX,
      tanY,
      camera,
      background: CLEAR
    })
    writePng(join(outputDir, `${view.id}.png`), pixels, width, height)

    const leak = backgroundLeak(depthBuffer)
    metrics.leak = (metrics.leak ?? 0) + leak
    if (leak > 0) verdict(false, `${view.id} 视角画框露底`, `${leak}px 没有被面片盖住`)

    if (view.id === 'reference') {
      metrics.cutLoss = cutLoss(pixels, rgba)
    }

    const goldenPath = join(BASELINE_ROOT, name, `${view.id}.png`)
    if (existsSync(goldenPath) && !update) {
      const golden = PNG.sync.read(readFileSync(goldenPath))
      const diff = meanAbsDiff(pixels, new Uint8ClampedArray(golden.data))
      metrics.views[view.id] = round(diff)
      verdict(diff <= TOLERANCE.renderMeanDiff, `${view.id} 视角与基线一致`, `平均差 ${diff.toFixed(2)}`)
    } else {
      writePng(goldenPath, pixels, width, height)
      note(`${view.id} 视角基线已写入`)
    }
  }

  note(
    `分层 ${metrics.settings.layerCount}  裁切 ${dropped} 全裁  拉伸残留 ${stretched}  ` +
      `孤岛 ${metrics.islands} 块/${islandPixels}px  脏边 ${rimPixels}px  补全带偏色 ${metrics.contamination}`
  )
  note(
    `裁切代价 ${metrics.cutLoss}px（占画面 ${((metrics.cutLoss / (width * height)) * 100).toFixed(2)}%）` +
      `  画框露底 ${metrics.leak}px`
  )
  verdict(metrics.leak === 0, '五个视角都没有画框露底')
  if (context) note(`洞边纹理：拷贝误差 ${metrics.copyError}  粗结构 ${metrics.structure} → ${metrics.inpainter}`)

  if (baseline && !update) {
    // `islands` is printed but NOT drift-checked. It counts how the repair
    // partitions the frame, not how good the result is: when region growing was
    // fixed it went 40 -> 1 for an identical and better outcome (one eye found
    // whole instead of 40 fragments found piecemeal). A metric that changes
    // loudly on every algorithm change while saying nothing about the output
    // trains people to run --update without looking, which costs more than it
    // catches. `islandPixels` measures the same thing and is stable.
    for (const key of ['islandPixels', 'rimPixels', 'dropped', 'stretched', 'contamination', 'cutLoss']) {
      const before = baseline[key]
      const now = metrics[key]
      if (typeof before !== 'number') continue
      const drift = before === 0 ? (now === 0 ? 0 : 1) : Math.abs(now - before) / before
      verdict(drift <= TOLERANCE.ratio, `${key} 未漂移`, `${before} → ${now}`)
    }
  }

  if (update || !baseline) {
    writeBaseline(name, metrics)
    note(update ? '基线已更新' : '基线已创建')
  }
  // Always, baseline or not: compare-depth-models.mjs reads this run's numbers.
  writeFileSync(join(outputDir, 'metrics.json'), `${JSON.stringify(metrics, null, 2)}\n`)

  return metrics
}

// mulberry32 seeded from the fixture name: same fixture, same fill, every run.
function seededRandom(key) {
  let state = 2166136261
  for (let i = 0; i < key.length; i += 1) state = Math.imul(state ^ key.charCodeAt(i), 16777619)
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function round(value) {
  return Math.round(value * 1000) / 1000
}

// `octopus` selects every depth variant of that photo, `@moge2` selects one
// model across all photos, `octopus@moge2` selects exactly one.
const names = listFixtures().filter(
  (name) =>
    only.length === 0 ||
    only.includes(name) ||
    only.includes(name.split('@')[0]) ||
    only.some((o) => o.startsWith('@') && name.endsWith(o))
)

if (names.length === 0) {
  console.log('\n没有 fixture。')
  console.log('用应用里的「导出诊断包」按钮抓一张真实照片，解压到 verification/fixtures/<名字>/。')
  console.log('详见 verification/fixtures/README.md\n')
  process.exit(0)
}

console.log(`真实照片回归：${names.length} 个 fixture${update ? '（更新基线）' : ''}`)
for (const name of names) await runFixture(loadFixture(name))

console.log(`\n${failed ? 'SOME CHECKS FAILED' : 'ALL CHECKS PASSED'}`)
console.log(`渲染结果在 verification/outputs/，基线在 verification/baseline/\n`)
process.exit(failed ? 1 : 0)
