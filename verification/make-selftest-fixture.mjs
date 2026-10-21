// Builds verification/fixtures/_selftest/ — a fabricated fixture whose only
// job is to prove the harness works before any real photograph exists.
//
//   node verification/make-selftest-fixture.mjs
//
// It is NOT a substitute for real photographs and must never be treated as
// one: its depth map is written here, so it has the same blind spot as
// verify-pipeline.mjs. What it does verify is the plumbing — fixture loading,
// the CPU rasteriser, the reprojection identity, the metrics, the baseline
// round trip — so that when a real photograph is dropped in, a failure means
// something about the photograph rather than about the harness.
//
// It carries the octopus defect on purpose: a DARK patch that the depth map
// places far behind the bright surface it sits on. Island repair should find
// it, and the metrics should say so.

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FIXTURE_ROOT, writePng } from './lib/fixtures.mjs'

const W = 384
const H = 288
const NAME = '_selftest'

const rgba = new Uint8ClampedArray(W * H * 4)
const depth = new Float32Array(W * H)

let seed = 20260728
const random = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 4294967296
}

const HEAD = { x: 150, y: 150, r: 78 }
const EYE = { x: 132, y: 126, r: 15 }

for (let y = 0; y < H; y += 1) {
  for (let x = 0; x < W; x += 1) {
    const i = y * W + x
    const toHead = Math.hypot(x - HEAD.x, y - HEAD.y)
    const toEye = Math.hypot(x - EYE.x, y - EYE.y)

    // Background: stochastic texture, receding to the upper edge. Exactly the
    // material PatchMatch is good at, so any fill artefact is the pipeline's.
    let r = 60 + 40 * random()
    let g = 95 + 45 * random()
    let b = 70 + 30 * random()
    let d = 0.12 + 0.16 * (y / H)

    if (toHead < HEAD.r) {
      // Bright rounded surface, genuinely nearer.
      const bulge = Math.sqrt(Math.max(0, 1 - (toHead / HEAD.r) ** 2))
      r = 205 + 30 * bulge
      g = 120 + 30 * bulge
      b = 60 + 20 * bulge
      d = 0.62 + 0.3 * bulge

      // Suckers: strong colour texture with NO depth structure. The guided
      // filter must not promote these into geometry.
      const ring = Math.sin(x * 0.55) * Math.sin(y * 0.55)
      if (ring > 0.55) {
        r -= 55
        g -= 30
        b -= 12
      }
    }

    if (toEye < EYE.r) {
      // THE DEFECT. Dark pixels, and the depth map puts them far away — the
      // failure Depth Anything V2 commits on real dark features. The eye is
      // physically ON the head, so its true disparity is the head's.
      r = 26
      g = 22
      b = 30
      d = 0.17
    }

    rgba[i * 4] = r
    rgba[i * 4 + 1] = g
    rgba[i * 4 + 2] = b
    rgba[i * 4 + 3] = 255
    depth[i] = d + (random() - 0.5) * 0.012
  }
}

const dir = join(FIXTURE_ROOT, NAME)
mkdirSync(dir, { recursive: true })
writePng(join(dir, 'photo.png'), rgba, W, H)
writeFileSync(join(dir, 'depth.f32'), Buffer.from(depth.buffer))
writeFileSync(
  join(dir, 'meta.json'),
  `${JSON.stringify(
    {
      width: W,
      height: H,
      note: '合成自检件，非真实照片。含「暗=远」缺陷：亮头部上的暗色眼睛被写成远景深度。',
      capturedWith: 'make-selftest-fixture.mjs',
      synthetic: true
    },
    null,
    2
  )}\n`
)

console.log(`已生成 ${dir}`)
console.log(`  photo.png   ${W}x${H}`)
console.log(`  depth.f32   ${depth.length * 4} 字节`)
console.log('\n跑：node verification/visual-regression.mjs _selftest')
