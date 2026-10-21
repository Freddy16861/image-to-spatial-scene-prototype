// Prints the screen-space motion profile of every visible preset, and asserts
// that they are actually distinguishable.
//
//   node verification/measure-motion.mjs
//
// The measurement itself lives in lib/motionProfile.mjs so that verify-pipeline
// [10] asserts against the same numbers this prints. Two implementations of
// "are these different" is how the project ended up with a camera-space check
// that passed while the user was telling me the presets looked identical.

import { PATH_IDS } from '../src/config/cameraPaths.js'
import { MOTION_CONTEXT, profileMotion } from './lib/motionProfile.mjs'

const { aspect: ASPECT, baseFov, headroom: HEADROOM, fovSwing, motionAmount } = MOTION_CONTEXT

const rows = profileMotion(PATH_IDS)

console.log(`视口 ${ASPECT.toFixed(2)}:1，FOV ${baseFov.toFixed(0)}°，运动幅度 ${motionAmount}，横向余量 ${HEADROOM.toFixed(2)}x，FOV 摆幅 ±${fovSwing}°`)
console.log('位移单位 = 画面高度的百分比\n')
console.log('  路径              周期   近景位移   视差差值   主方向   画面偏向  缩放走向  横移与缩放  每秒位移')
for (const r of rows) {
  console.log(
    `  ${r.label.padEnd(12)}${String(r.period).padStart(4)}s   ` +
      `${r.nearPeak.toFixed(1).padStart(6)}%   ` +
      `${r.parallaxPeak.toFixed(1).padStart(6)}%   ${r.direction.padEnd(7)}  ${r.lean.padEnd(7)}  ${r.scaling.padEnd(7)}  ${r.coupling.padEnd(9)}  ${r.perSecond.toFixed(1).padStart(5)}%/s`
  )
}

const moving = rows.filter((r) => r.id !== 'staticDepth')
const amp = moving.map((r) => r.nearPeak)
const tempo = moving.map((r) => r.perSecond)
const dirs = new Set(moving.map((r) => r.direction))
console.log(
  `\n  近景位移范围 ${Math.min(...amp).toFixed(1)}% – ${Math.max(...amp).toFixed(1)}%` +
    `（最大/最小 = ${(Math.max(...amp) / Math.max(0.01, Math.min(...amp))).toFixed(1)}x）`
)
console.log(`  节奏范围 ${Math.min(...tempo).toFixed(1)} – ${Math.max(...tempo).toFixed(1)} %/s`)
console.log(`  主方向种类 ${dirs.size}：${[...dirs].join(' / ')}`)
console.log(
  '\n观感差别来自三件事：位移幅度、节奏、方向。' +
    '如果所有预设的幅度和节奏都挤在一起，它们就只剩方向可比，\n而慢速小幅度下的方向差别是看不出来的。\n'
)

// ---------------------------------------------------------------------------
// Assertions
// ---------------------------------------------------------------------------
// Three rounds of "they still look the same" is enough. The thresholds below
// are the conditions under which the complaint was true, turned into failures:
//
//   - seven of eight presets sat inside 1.1-2.4 %/s, so nothing read as fast
//   - the parallax that makes any of it look three-dimensional was ~8% of frame
//     height, i.e. barely present
//   - the loudest preset was only 7x the quietest, and that one outlier was the
//     only preset the user ever described as different
let ok = true
const check = (name, pass, note = '') => {
  ok = ok && pass
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${name}${note ? '  — ' + note : ''}`)
}

const fastest = Math.max(...tempo)
const slowest = Math.min(...tempo)
const loudCount = moving.filter((r) => r.perSecond >= 3.5).length
const parallaxMax = Math.max(...moving.map((r) => r.parallaxPeak))

// Thresholds encode the CURRENT intent, which changed: the reference product's
// presets are all punchy, so "must include a very slow one" is no longer a goal
// — 静态深度 covers the no-motion case. What still matters is that they are
// loud and that they are not all loud in the same way.
const punchy = moving.filter((r) => r.perSecond >= 8).length
check('最快的一条足够有冲击力', fastest >= 12, `最快 ${fastest.toFixed(1)}%/s`)
check('存在明显更克制的一端', slowest <= 6, `最慢 ${slowest.toFixed(1)}%/s`)
check('节奏跨度至少 3 倍', fastest / Math.max(0.01, slowest) >= 3, `${(fastest / slowest).toFixed(1)}x`)
check('过半运镜一眼就看得出在动', punchy >= Math.ceil(moving.length / 2), `${punchy}/${moving.length} 条 ≥ 8%/s`)
check('最强视差达到画面高度的 20% 以上', parallaxMax >= 20, `${parallaxMax.toFixed(1)}%`)
check('幅度跨度至少 3 倍', Math.max(...amp) / Math.max(0.01, Math.min(...amp)) >= 3)
check('主方向至少三类', dirs.size >= 3, [...dirs].join(' / '))

// Mirror pairs are the case magnitudes cannot see, so check the signed lean.
const fingerprints = new Map()
let clash = null
for (const r of moving) {
  const key = `${r.direction}|${r.lean}|${r.scaling}|${r.coupling}`
  if (fingerprints.has(key)) clash = `${fingerprints.get(key)} 与 ${r.label} 同为 ${key}`
  fingerprints.set(key, r.label)
}
check('没有两条运镜在方向+偏向+缩放+相位上完全撞车', clash === null, clash ?? `${fingerprints.size} 种 / ${moving.length} 条`)

console.log(`\n${ok ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED'}\n`)
process.exit(ok ? 0 : 1)
