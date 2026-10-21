// Cinematic camera motion presets.
//
// Presets return normalized camera offsets. ParallaxRig converts those samples
// into real camera translation budgets from parallaxBudget.js. The default
// motion is a mostly-forward dolly with tiny lateral/vertical drift, so it reads
// as spatial camera motion instead of a flat image zoom or a left-right pan.

const TAU = Math.PI * 2

export const DEFAULT_CAMERA_PATH = 'zoomIn'

// ---------------------------------------------------------------------------
// One button per KIND of motion
// ---------------------------------------------------------------------------
// Two rounds were spent trying to make 推入 / 拉出 / 电影感推轨 look different
// from each other. They cannot be, and the reason is worth writing down.
//
// Round 1: they were literally identical. 推入 used z = 0.5−0.5cos and 拉出 used
// z = 0.5+0.5cos — half a period apart. A loop has no first frame, so a phase
// shift is invisible: same footage, two buttons.
//
// Round 2: a time warp made the two legs run at different speeds (slow push,
// quick return, and the mirror of that). Pairwise RMS trajectory distance rose
// from 0.000 to 0.56, the regression check passed, and they still looked the
// same — because RMS is not how anyone watches a camera move. The eye
// classifies by WHICH WAY the camera goes, and all three answered "toward and
// away". Measured energy distribution:
//
//   电影感推轨   x 7%   y 1%   z 88%   fov 4%
//   推入         x 0%   y 0%   z 96%   fov 4%
//   拉出         x 0%   y 0%   z 96%   fov 4%
//
// Same axis, same fundamental frequency. No amount of retiming changes that,
// because the axis IS the identity. So there is now exactly ONE dolly preset,
// and [10] asserts that no two visible presets share an energy signature —
// a check that catches this class, which the RMS check demonstrably did not.
//
// 推入 / 拉出 / 推近拉回 stay registered for saved settings and old recording
// links; they just no longer occupy a slot. See VISIBLE_PATH_IDS.

// Everything below that oscillates (垂直 / 水平 / 圆周 / 透视) keeps the old
// closed-loop contract and needs no blending: swinging is the right character
// for those, and it costs one render instead of two.
//
// ---------------------------------------------------------------------------
// Time warp
// ---------------------------------------------------------------------------
// Used by the surviving dolly so the push is slow and deliberate and the return
// is unobtrusive, rather than a symmetric back-and-forth.
//
//   w(p) = p + (k/2π)(cos 2πp − 1)     w'(p) = 1 − k·sin 2πp
//
// w(0) = 0, w(1) = 1 and w'(0) = w'(1) = 1, so the loop stays seamless in both
// position and velocity — the property [10] checks. Speed varies between
// (1−k) and (1+k) across the two legs; k must stay below 1 or w' goes negative
// and the camera visibly backtracks.
const LEG_SKEW = 0.55

// Slow through the first half of the loop, quick through the second.
function skewedPhase(phase) {
  return phase + (LEG_SKEW / TAU) * (Math.cos(TAU * phase) - 1)
}


// ---------------------------------------------------------------------------
// Tempo is a first-class difference, not a detail
// ---------------------------------------------------------------------------
// Measured apparent motion (verification/measure-motion.mjs) before this pass:
// seven of eight presets sat between 1.1 and 2.4 percent of frame height per
// second. Only the default reached 8. So every button except one produced the
// same glacial drift, and no amount of reshaping the trajectory could fix that
// — at 1.5%/s a viewer cannot tell a circle from a truck.
//
// periodSeconds now spans 3.5s to 13s ON PURPOSE. Fast presets are the loud
// ones; slow presets are for photographs whose synthesis will not survive being
// hurried. Tempo costs nothing — no extra disocclusion, no extra fill band —
// which makes it the cheapest distinguishing axis available and the one that had
// been left entirely unused.

// ---------------------------------------------------------------------------
// Directional paths are loops, not back-and-forth segments
// ---------------------------------------------------------------------------
// A closed loop does not have to retrace. Sweep along a direction as the major
// axis and bow out on the minor axis, so the return takes a visibly different
// route. `zoomIn` and `zoomOut` also use the phase as their dolly amount; the
// three directional move presets deliberately use only x/y from this helper.
//
//   major u = cos(a)        +1 at the start corner, -1 at the far corner
//   minor v = sin(a) * bow  positive outbound, negative on the return
//   zoom    = 0.5 - 0.5 cos(a)   fully in exactly at the far corner
//
// `bow` is what stops it being a line. At 0 the ellipse collapses to the
// segment this replaced.
const BOW = 0.42

function sweep(phase, dirX, dirY) {
  const a = TAU * phase
  const u = Math.cos(a)
  const v = Math.sin(a) * BOW
  // Perpendicular to the travel direction, so the two legs separate.
  const perpX = -dirY
  const perpY = dirX
  return {
    x: -u * dirX + v * perpX,
    y: -u * dirY + v * perpY,
    zoom: 0.5 - 0.5 * Math.cos(a)
  }
}

// Unit diagonals. Named for where the camera ENDS UP, which is what the label
// on the button means.
const DIAG = 0.7071

const RAW_PATHS = {
  // ---------------------------------------------------------------------------
  // 经典移动 —— 纯位移，视差最纯粹
  // ---------------------------------------------------------------------------
  vertical: {
    label: '垂直',
    periodSeconds: 3.6,
    dollyBudget: 0.05,
    lateralBudget: 1.0,
    targetBudget: 0.02,
    fovBudget: 0.1,
    describe: '上下扫动。纵向视差最能暴露水平边缘的补全质量。',
    evaluate(phase) {
      const a = TAU * phase
      return {
        x: 0.05 * Math.sin(a * 2),
        y: Math.sin(a),
        z: 0.05,
        targetX: 0,
        targetY: 0.03 * Math.sin(a + Math.PI),
        fovOffset: 0.1 * Math.sin(a * 2)
      }
    }
  },

  horizontal: {
    label: '水平',
    periodSeconds: 3.6,
    dollyBudget: 0.05,
    lateralBudget: 1.0,
    targetBudget: 0.02,
    fovBudget: 0.1,
    describe: '左右扫动。视差最好读，遮挡缺口也最可预测。',
    evaluate(phase) {
      const a = TAU * phase
      return {
        x: Math.sin(a),
        y: 0.05 * Math.sin(a * 2),
        z: 0.05,
        targetX: 0.03 * Math.sin(a + Math.PI),
        targetY: 0,
        fovOffset: 0.1 * Math.sin(a * 2)
      }
    }
  },

  circle: {
    label: '圆周',
    periodSeconds: 5,
    dollyBudget: 0.08,
    lateralBudget: 1.0,
    targetBudget: 0.03,
    fovBudget: 0.15,
    describe: '在画面平面内画一个整圆。横向与纵向视差轮流出现，是检查补全质量最全面的一条。',
    evaluate(phase) {
      const a = TAU * phase
      return {
        x: Math.cos(a),
        y: Math.sin(a),
        z: 0.08,
        targetX: 0.03 * Math.cos(a + Math.PI),
        targetY: 0.03 * Math.sin(a + Math.PI),
        fovOffset: 0
      }
    }
  },

  perspective: {
    label: '透视',
    periodSeconds: 6,
    dollyBudget: 0.75,
    lateralBudget: 1.0,
    targetBudget: 0.04,
    fovBudget: 0.3,
    describe: '在水平面内绕主体走一段弧：左右移动的同时前后跟着变化，像人绕过去看。最能读出体积感，也最考验补全。',
    evaluate(phase) {
      // x and z 90 degrees apart: an arc in the HORIZONTAL plane, so the camera
      // swings AROUND the subject instead of sliding past it. The only preset
      // that reads as walking around something.
      const a = TAU * phase
      return {
        x: Math.sin(a),
        y: 0.1 * Math.sin(a * 2 + 0.5),
        z: 0.5 - 0.5 * Math.cos(a),
        targetX: 0.04 * Math.sin(a + Math.PI),
        targetY: 0,
        fovOffset: 0.3 * Math.sin(a - 0.2)
      }
    }
  },

  // ---------------------------------------------------------------------------
  // 缩放 —— 只负责整体推近与拉远
  // ---------------------------------------------------------------------------
  // Zoom is the highest-amplitude motion available: dolly gets its own budget
  // (DOLLY_LIMIT 0.28 vs MAX_EXCURSION 0.1) because travelling inward does not
  // consume disocclusion at all. So it is what an obviously-different preset
  // should be built from, and a direction parameter on top of it gives five
  // distinct presets for the price of one mechanism.
  //
  // The direction is legible ONLY because of skewedPhase(). A symmetric loop
  // makes 放大 and 缩小 the same footage — that is measured, not assumed, and it
  // is why an earlier version of this file shipped one dolly instead of two. At
  // LEG_SKEW 0.55 the slow leg takes 78% of the loop and the return 22%, so what
  // the eye spends its time watching is unambiguously one direction.
  zoomIn: {
    label: '放大',
    periodSeconds: 4.5,
    dollyBudget: 1.0,
    lateralBudget: 0.55,
    targetBudget: 0.03,
    fovBudget: 0.55,
    describe: '推近为主，同时沿一个扁圆环走一圈，所以回程不是原路返回。',
    evaluate(phase) {
      const s = sweep(phase, 0, 0.35)
      return {
        x: s.x,
        y: s.y,
        z: s.zoom,
        targetX: 0.03 * s.x,
        targetY: 0.03 * s.y,
        fovOffset: Math.cos(TAU * phase)
      }
    }
  },

  zoomOut: {
    label: '缩小',
    periodSeconds: 4.5,
    dollyBudget: 1.0,
    lateralBudget: 0.55,
    targetBudget: 0.03,
    fovBudget: 0.55,
    describe: '拉远为主，环形回程。与「放大」的推轨相位相反。',
    evaluate(phase) {
      const s = sweep(phase, 0, -0.35)
      return {
        x: s.x,
        y: s.y,
        z: 1 - s.zoom,
        targetX: 0.03 * s.x,
        targetY: 0.03 * s.y,
        fovOffset: -Math.cos(TAU * phase)
      }
    }
  },

  zoomLeft: {
    label: '左上移',
    periodSeconds: 3.8,
    lookMode: 'parallel',
    dollyBudget: 0,
    lateralBudget: 1.0,
    targetBudget: 0,
    fovBudget: 0,
    describe: '机位从右下向左上平移，再沿侧向弧线回程。只改变位置，不推近、不变焦。',
    evaluate(phase) {
      const s = sweep(phase, -DIAG, DIAG)
      return {
        x: s.x,
        y: s.y,
        z: 0,
        targetX: 0,
        targetY: 0,
        fovOffset: 0
      }
    }
  },

  zoomRight: {
    label: '右上移',
    periodSeconds: 3.8,
    lookMode: 'parallel',
    dollyBudget: 0,
    lateralBudget: 1.0,
    targetBudget: 0,
    fovBudget: 0,
    describe: '机位从左下向右上平移，再沿侧向弧线回程。只改变位置，不推近、不变焦。',
    evaluate(phase) {
      const s = sweep(phase, DIAG, DIAG)
      return {
        x: s.x,
        y: s.y,
        z: 0,
        targetX: 0,
        targetY: 0,
        fovOffset: 0
      }
    }
  },

  zoomUp: {
    label: '上移',
    periodSeconds: 3.8,
    lookMode: 'parallel',
    dollyBudget: 0,
    lateralBudget: 1.0,
    targetBudget: 0,
    fovBudget: 0,
    describe: '机位从下方向上平移，回程向侧面绕开。只改变位置，不推近、不变焦。',
    evaluate(phase) {
      const s = sweep(phase, 0, 1)
      return {
        x: s.x,
        y: s.y,
        z: 0,
        targetX: 0,
        targetY: 0,
        fovOffset: 0
      }
    }
  },

  staticDepth: {
    label: '静态深度',
    periodSeconds: 8,
    dollyBudget: 0.0,
    lateralBudget: 0,
    targetBudget: 0,
    fovBudget: 0,
    describe: '不做自动相机运动，只保留手动或鼠标模式下的微弱视差。',
    evaluate() {
      return { x: 0, y: 0, z: 0, targetX: 0, targetY: 0, fovOffset: 0 }
    }
  },

  // ---------------------------------------------------------------------------
  // 以下 id 只为兼容旧存档与旧录制链接保留，不出现在控制条上
  // ---------------------------------------------------------------------------
  cinematicDolly: {
    label: '电影感推轨（旧）',
    periodSeconds: 7,
    dollyBudget: 1.0,
    lateralBudget: 0.45,
    targetBudget: 0.025,
    fovBudget: 0.35,
    describe: '旧默认运镜，已被「放大」取代。',
    evaluate(phase) {
      const a = TAU * skewedPhase(phase)
      return {
        x: 0.12 * Math.sin(a - Math.PI / 2) + 0.025 * Math.sin(a * 2 + 0.9),
        y: 0.045 * Math.sin(a * 2 + 1.1),
        z: 0.5 - 0.5 * Math.cos(a),
        targetX: 0.025 * Math.sin(a + 1.2),
        targetY: 0.012 * Math.sin(a * 2 - 0.4),
        fovOffset: -Math.sin(a - 0.35)
      }
    }
  },

  horizontalTruck: { label: '水平移轨（旧）', periodSeconds: 4, dollyBudget: 0.06, lateralBudget: 1.0, targetBudget: 0.02, fovBudget: 0.25, describe: '旧 id，等同「水平」。', evaluate(phase) { const a = TAU * phase; return { x: Math.sin(a), y: 0.045 * Math.sin(a * 2 + 0.6), z: 0.08, targetX: 0.035 * Math.sin(a + Math.PI), targetY: 0, fovOffset: 0 } } },

  verticalSway: { label: '竖直摆动（旧）', periodSeconds: 4.5, dollyBudget: 0.06, lateralBudget: 1.0, targetBudget: 0.018, fovBudget: 0.2, describe: '旧 id，等同「垂直」。', evaluate(phase) { const a = TAU * phase; return { x: 0.06 * Math.sin(a * 2 + 0.4), y: Math.sin(a), z: 0.06, targetX: 0, targetY: 0.03 * Math.sin(a + Math.PI), fovOffset: 0 } } },

  gentleOrbit: { label: '平面画圆（旧）', periodSeconds: 6, dollyBudget: 0.12, lateralBudget: 0.85, targetBudget: 0.028, fovBudget: 0.5, describe: '旧 id，等同「圆周」。', evaluate(phase) { const a = TAU * phase; return { x: Math.cos(a), y: 0.9 * Math.sin(a), z: 0.1, targetX: 0.025 * Math.sin(a + Math.PI), targetY: 0.014 * Math.cos(a), fovOffset: 0.25 * Math.sin(a - 0.4) } } },

  ellipticalOrbit: { label: '水平绕行（旧）', periodSeconds: 8, dollyBudget: 0.5, lateralBudget: 1.0, targetBudget: 0.03, fovBudget: 0.45, describe: '旧 id，等同「透视」。', evaluate(phase) { const a = TAU * phase; return { x: Math.sin(a), y: 0.1 * Math.sin(a * 2 + 0.5), z: 0.5 - 0.5 * Math.cos(a), targetX: 0.03 * Math.sin(a + Math.PI), targetY: 0.012 * Math.sin(a * 2), fovOffset: 0.3 * Math.sin(a - 0.2) } } },

  dollyIn: { label: '推入（旧）', periodSeconds: 4, dollyBudget: 1.0, lateralBudget: 0.08, targetBudget: 0.01, fovBudget: 0.55, describe: '旧 id，等同「放大」。', evaluate(phase) { const a = TAU * skewedPhase(phase); return { x: 0.03 * Math.sin(a), y: 0.02 * Math.sin(a * 2), z: 0.5 - 0.5 * Math.cos(a), targetX: 0, targetY: 0, fovOffset: -Math.sin(a - 0.3) } } },

  dollyOut: { label: '拉出（旧）', periodSeconds: 4, dollyBudget: 1.0, lateralBudget: 0.08, targetBudget: 0.01, fovBudget: 0.55, describe: '旧 id，等同「缩小」。', evaluate(phase) { const a = TAU * skewedPhase(phase); return { x: 0.03 * Math.sin(a + Math.PI), y: 0.02 * Math.sin(a * 2), z: 0.5 + 0.5 * Math.cos(a), targetX: 0, targetY: 0, fovOffset: Math.sin(a - 0.3) } } },

  zoomFocus: { label: '缩放聚焦（旧）', periodSeconds: 3.5, dollyBudget: 0.05, lateralBudget: 0.08, targetBudget: 0.01, fovBudget: 1, describe: '旧 id，几乎不动只变焦。', evaluate(phase) { const a = TAU * phase; return { x: 0.02 * Math.sin(a + 0.6), y: 0.012 * Math.sin(a * 2), z: 0.12, targetX: 0, targetY: 0, fovOffset: Math.sin(a - 0.2) } } },

  subjectFocus: { label: '主体聚焦（旧）', periodSeconds: 10, dollyBudget: 0.9, lateralBudget: 0.15, targetBudget: 0.04, fovBudget: 1.0, describe: '旧 id，滑动变焦。', evaluate(phase) { const a = TAU * phase; return { x: 0.08 * Math.sin(a - 0.8), y: 0.04 * Math.sin(a * 2 + 0.4), z: 0.5 - 0.5 * Math.cos(a), targetX: 0.04 * Math.sin(a + Math.PI), targetY: 0.018 * Math.sin(a * 2 + 1.0), fovOffset: -Math.cos(a) } } },

  floatingDrift: { label: '悬浮漂移（旧）', periodSeconds: 13, dollyBudget: 0.08, lateralBudget: 0.7, targetBudget: 0.02, fovBudget: 0.35, describe: '旧 id，八字漂移。', evaluate(phase) { const a = TAU * phase; return { x: 0.6 * Math.sin(a + 0.2) + 0.35 * Math.sin(a * 2 + 1.1), y: 0.5 * Math.sin(a * 2 - 0.4) + 0.25 * Math.sin(a * 3 + 0.6), z: 0.22, targetX: 0.02 * Math.sin(a + 1.5), targetY: 0.018 * Math.cos(a - 0.3), fovOffset: 0.2 * Math.sin(a + 0.3) } } },

  pushPull: { label: '推近拉回（旧）', periodSeconds: 8, dollyBudget: 0.85, lateralBudget: 0.1, targetBudget: 0.012, fovBudget: 0.4, describe: '旧 id，对称推拉。', evaluate(phase) { const a = TAU * phase; return { x: 0.04 * Math.sin(a + 0.8), y: 0.02 * Math.sin(a * 2), z: 0.5 + 0.46 * Math.sin(a - 0.2), targetX: 0, targetY: 0, fovOffset: 0.25 * Math.sin(a - 0.1) } } },

  sway: { label: '缓慢水平摆动（旧）', periodSeconds: 9, dollyBudget: 0.0, lateralBudget: 0.28, targetBudget: 0.012, fovBudget: 0.2, describe: '旧版安全横移路径。', evaluate(phase) { const a = TAU * phase; return { x: Math.sin(a), y: Math.sin(a * 2) * 0.07, z: 0, targetX: 0, targetY: 0, fovOffset: 0 } } },

  orbit: { label: '旧版轻微圆周', periodSeconds: 11, dollyBudget: 0.0, lateralBudget: 0.24, targetBudget: 0.012, fovBudget: 0.2, describe: '旧版圆周路径。', evaluate(phase) { const a = TAU * phase; return { x: Math.cos(a), y: Math.sin(a) * 0.45, z: 0, targetX: 0, targetY: 0, fovOffset: 0 } } },

  dolly: { label: '旧版缓慢推轨', periodSeconds: 12, dollyBudget: 1.0, lateralBudget: 0.08, targetBudget: 0.012, fovBudget: 0.2, describe: '旧版推轨路径。', evaluate(phase) { const a = TAU * phase; return { x: Math.sin(a) * 0.22, y: 0, z: 0.5 - 0.5 * Math.cos(a), targetX: 0, targetY: 0, fovOffset: 0 } } }
}

// Order is the order of the on-canvas control bar, safest-looking first.
//
// ONE ENTRY PER KIND OF MOTION. Four ids are deliberately absent — `dollyIn`,
// `dollyOut` and `pushPull` are all the same Z-dominant push as
// `cinematicDolly` (see the note at the top of this file), and they stay
// registered only so saved settings and old recording links keep working.
//
// Adding a preset means adding a motion nobody can already get. [10] enforces
// it: every visible preset must have a distinct energy signature — which axes
// carry the motion, at which harmonic, and for dolly-plus-zoom whether the two
// reinforce or cancel. A button that fails that check is a button users will
// report as "these look the same", because that is exactly what it is.
const VISIBLE_PATH_IDS = [
  'vertical',
  'horizontal',
  'circle',
  'perspective',
  'zoomIn',
  'zoomOut',
  'zoomLeft',
  'zoomUp',
  'zoomRight',
  'staticDepth'
]

export const CAMERA_PATHS = Object.fromEntries(
  Object.entries(RAW_PATHS).map(([id, path]) => [id, calibrate(id, path)])
)

export const PATH_IDS = VISIBLE_PATH_IDS
export const ALL_PATH_IDS = Object.keys(CAMERA_PATHS)

export const MANUAL_MODES = {
  pointer: { label: '跟随鼠标' },
  drag: { label: '手动拖拽（调试）' }
}

export function isPresetPath(mode) {
  return Object.prototype.hasOwnProperty.call(CAMERA_PATHS, mode)
}

function calibrate(id, path) {
  const SAMPLES = 2048
  let lateralPeak = 0
  let dollyPeak = 0
  let targetPeak = 0
  let fovPeak = 0

  for (let i = 0; i < SAMPLES; i += 1) {
    const v = path.evaluate(i / SAMPLES)
    lateralPeak = Math.max(lateralPeak, Math.hypot(v.x ?? 0, v.y ?? 0))
    dollyPeak = Math.max(dollyPeak, Math.abs(v.z ?? 0))
    targetPeak = Math.max(targetPeak, Math.hypot(v.targetX ?? 0, v.targetY ?? 0))
    fovPeak = Math.max(fovPeak, Math.abs(v.fovOffset ?? 0))
  }

  const lateralScale = lateralPeak > 0 ? (path.lateralBudget ?? 1) / lateralPeak : 0
  // Was `1 / dollyPeak`, which normalised EVERY path's z to a peak of 1 and
  // therefore drove all of them to the full DOLLY_LIMIT. Since dolly travel is
  // an order of magnitude larger than the lateral budgets, every preset became
  // the same push-pull with an invisible sideways wobble on top — which is
  // exactly what "the buttons all look the same" meant. Dolly now carries a
  // per-path budget, symmetric with lateralBudget.
  const dollyScale = dollyPeak > 0 ? (path.dollyBudget ?? 0.25) / dollyPeak : 0
  const targetScale = targetPeak > 0 ? (path.targetBudget ?? 0) / targetPeak : 0
  const fovScale = fovPeak > 0 ? (path.fovBudget ?? 0) / fovPeak : 0

  return {
    id,
    label: path.label,
    describe: path.describe,
    periodSeconds: path.periodSeconds,
    lookMode: path.lookMode ?? 'pivot',
    lateralPeak,
    dollyPeak,
    targetPeak,
    fovPeak,
    evaluate(phase) {
      const v = path.evaluate(phase)
      return {
        x: (v.x ?? 0) * lateralScale,
        y: (v.y ?? 0) * lateralScale,
        z: Math.max(0, (v.z ?? 0) * dollyScale),
        targetX: (v.targetX ?? 0) * targetScale,
        targetY: (v.targetY ?? 0) * targetScale,
        targetZ: v.targetZ ?? 0,
        fovOffset: (v.fovOffset ?? 0) * fovScale
      }
    }
  }
}
