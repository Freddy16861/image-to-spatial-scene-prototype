// Screen-space motion profile — the single authority on whether two presets
// look different.
//
// ---------------------------------------------------------------------------
// Why this replaced two earlier checks
// ---------------------------------------------------------------------------
// verify-pipeline [10] used to judge distinguishability twice in CAMERA space:
// an RMS distance between trajectories, then an energy signature over the x/y/z/
// fov axes. Both were retired here, and the reason is the same mistake showing
// up a third time.
//
// In world units the dolly budget (DOLLY_LIMIT 0.28 of zNear) dwarfs the lateral
// one (MAX_EXCURSION 0.1, plus headroom). So ANY preset that both pushes in and
// drifts sideways puts 80%+ of its energy on z, and the sideways component — the
// part a viewer immediately reads as "this one goes left" — lands at 10%, below
// any sane dominance threshold. Measured:
//
//   zoomIn      x  0%  y  0%  z 84%  fov 16%   -> z1
//   zoomLeft    x 10%  y  0%  z 81%  fov  8%   -> z1
//   zoomUp      x  0%  y 10%  z 81%  fov  8%   -> z1
//   zoomRight   x 10%  y  0%  z 81%  fov  8%   -> z1
//
// Four presets, one signature, and they are plainly different on screen. The
// energy check was not wrong about the camera; it was answering a question
// nobody asked. Keeping a weaker instrument alongside a better one that
// contradicts it only teaches people to ignore failures.
//
// So the fingerprint is built from what the projection actually does:
//
//   direction  which axis the mean motion runs along, or whether it scales
//   lean       SIGNED direction of the slow leg — the only thing that separates
//              a mirror pair like 左推 / 右推
//   scaling    signed radial motion — separates 放大 from 缩小, which barely
//              translate at all
//   coupling   whether the sideways drift is locked to the zoom or a quarter
//              turn out of phase with it — separates a directional zoom (推)
//              from an arc (透视), identical on every other measure
//
import * as THREE from 'three'
import { CAMERA_PATHS, PATH_IDS } from '../../src/config/cameraPaths.js'
import {
  depthRange,
  DOLLY_LIMIT,
  FOV_SWING_DEGREES,
  MAX_EXCURSION,
  motionHeadroom
} from '../../src/config/parallaxBudget.js'
import { settings } from '../../src/config/settings.js'

// Mirrors ParallaxRig's own constant. Duplicated deliberately rather than
// exported, because this tool must break loudly if the rig changes it.
const PIVOT_BLEND = 0.42

const ASPECT = 4 / 3
const PHASES = 96
const { zNear, zFar } = depthRange(settings.depthStrength)
const tanY = Math.tan((settings.perspective * Math.PI) / 360)
const tanX = tanY * ASPECT
const baseFov = (2 * Math.atan(Math.max(tanY, tanX / ASPECT) / settings.frameZoom) * 180) / Math.PI

// A grid of points at each depth, spread over the frame — a single centre point
// would miss rotation entirely.
function samples(depth) {
  const points = []
  for (let v = -0.35; v <= 0.351; v += 0.35) {
    for (let u = -0.35; u <= 0.351; u += 0.35) {
      points.push(new THREE.Vector3(u * 2 * tanX * depth, v * 2 * tanY * depth, -depth))
    }
  }
  return points
}

const NEAR_POINTS = samples(zNear)
const FAR_POINTS = samples(zFar)

// Vector3.applyMatrix4 divides by w and throws it away, which silently produced
// NaN here; a projection needs the homogeneous coordinate.
function project(point, camera) {
  const p = new THREE.Vector4(point.x, point.y, point.z, 1)
    .applyMatrix4(camera.matrixWorldInverse)
    .applyMatrix4(camera.projectionMatrix)
  if (p.w <= 1e-6) return null
  // NDC x spans the WIDTH and y spans the HEIGHT, so x has to be scaled by the
  // aspect ratio to make the two comparable in units of frame height.
  return { x: (p.x / p.w) * 0.5 * 100 * ASPECT, y: (p.y / p.w) * 0.5 * 100 }
}

// Same headroom the rig grants in estimateSafeMotion(). Without it this tool
// would report the motion of a camera nobody is driving.
const HEADROOM = motionHeadroom({
  height: 576,
  perspective: settings.perspective,
  depthStrength: settings.depthStrength,
  motionAmount: settings.motionAmount,
  fillStrength: settings.fillStrength,
  fovSwing: FOV_SWING_DEGREES
})

function cameraAt(path, phase) {
  const sample = path.evaluate(phase)
  const lateral = zNear * MAX_EXCURSION * settings.motionAmount * HEADROOM
  const forward = zNear * DOLLY_LIMIT * settings.motionAmount
  const camera = new THREE.PerspectiveCamera(
    baseFov + sample.fovOffset * FOV_SWING_DEGREES * settings.motionAmount,
    ASPECT,
    0.05,
    zFar * 4
  )
  camera.position.set(sample.x * lateral, sample.y * lateral, -sample.z * forward)
  // Same pivot the rig uses in place(). Getting this wrong makes content at the
  // pivot depth appear stationary, which flips which depth looks like it is
  // moving — the first run of this tool put the pivot at zNear and reported far
  // content moving MORE than near content on a pure lateral truck.
  const pivotZ = zNear + (zFar - zNear) * PIVOT_BLEND
  const focusScale = settings.subjectLock === false ? 1.45 : 0.75
  const lookScale = lateral * focusScale
  if (path.lookMode === 'parallel') {
    camera.lookAt(camera.position.x, camera.position.y, -pivotZ)
  } else {
    camera.lookAt(sample.targetX * lookScale, sample.targetY * lookScale, -pivotZ)
  }
  camera.updateMatrixWorld(true)
  camera.updateProjectionMatrix()
  return camera
}

// Correlation coefficient. Zero-length or zero-variance inputs return 0 rather
// than NaN, because a preset with no lateral motion is uncoupled, not undefined.
function pearson(a, b) {
  const n = Math.min(a.length, b.length)
  if (n === 0) return 0
  let ma = 0
  let mb = 0
  for (let i = 0; i < n; i += 1) {
    ma += a[i] / n
    mb += b[i] / n
  }
  let num = 0
  let va = 0
  let vb = 0
  for (let i = 0; i < n; i += 1) {
    num += (a[i] - ma) * (b[i] - mb)
    va += (a[i] - ma) ** 2
    vb += (b[i] - mb) ** 2
  }
  if (va < 1e-12 || vb < 1e-12) return 0
  return num / Math.sqrt(va * vb)
}

function describe(id) {
  const path = CAMERA_PATHS[id]
  const reference = cameraAt(path, 0)
  const nearBase = NEAR_POINTS.map((p) => project(p, reference))
  const farBase = FAR_POINTS.map((p) => project(p, reference))

  let nearPeak = 0
  let farPeak = 0
  let parallaxPeak = 0
  // Parallax is a SIGNED difference. Lateral camera motion slides near content
  // one way and far content the other, so the relative shift the eye reads as
  // depth is the sum of the two magnitudes, not their difference. The first
  // version of this took |nearMax - farMax| and reported 1.1% where the true
  // relative shift was 8.6% — it was measuring how UNEQUAL the two speeds were
  // rather than how much they separated.
  let sumX = 0
  let sumY = 0
  let sumScale = 0

  for (let i = 1; i < PHASES; i += 1) {
    const camera = cameraAt(path, i / PHASES)
    let nearMax = 0
    let farMax = 0
    let dx = 0
    let dy = 0
    let radial = 0
    let nearX = 0
    let nearY = 0
    let farX = 0
    let farY = 0

    NEAR_POINTS.forEach((p, k) => {
      const now = project(p, camera)
      const was = nearBase[k]
      if (!now || !was) return
      const mx = now.x - was.x
      const my = now.y - was.y
      nearMax = Math.max(nearMax, Math.hypot(mx, my))
      nearX += mx / NEAR_POINTS.length
      nearY += my / NEAR_POINTS.length
      dx += mx
      dy += my
      // Motion pointing away from centre = a scale change, not a slide.
      const r = Math.hypot(was.x, was.y)
      if (r > 1e-6) radial += (mx * was.x + my * was.y) / r
    })
    FAR_POINTS.forEach((p, k) => {
      const now = project(p, camera)
      const was = farBase[k]
      if (!now || !was) return
      farMax = Math.max(farMax, Math.hypot(now.x - was.x, now.y - was.y))
      farX += (now.x - was.x) / FAR_POINTS.length
      farY += (now.y - was.y) / FAR_POINTS.length
    })

    nearPeak = Math.max(nearPeak, nearMax)
    farPeak = Math.max(farPeak, farMax)
    parallaxPeak = Math.max(parallaxPeak, Math.hypot(nearX - farX, nearY - farY))
    // Translation is the MEAN motion of the grid (everything slides the same
    // way); scale is the mean motion ALONG each point's own radius from centre
    // (everything spreads outward). A slide has near-zero radial component and
    // a zoom has near-zero mean, so the larger of the two names the character.
    sumX = Math.max(sumX, Math.abs(dx / NEAR_POINTS.length))
    sumY = Math.max(sumY, Math.abs(dy / NEAR_POINTS.length))
    sumScale = Math.max(sumScale, Math.abs(radial / NEAR_POINTS.length))
  }

  // Signed direction of the SLOW leg.
  //
  // 左推 and 右推 produced byte-identical rows in the first version of this
  // table — same amplitude, same parallax, same tempo, same "缩放" label —
  // because every quantity above is a MAGNITUDE. They are mirror images, which
  // is a real difference a viewer sees immediately and no absolute value can
  // represent. The slow leg is the part the eye spends its time on, so that is
  // the part whose sign matters.
  let leanX = 0
  let leanY = 0
  // Signed SCALE over the slow leg. 放大 and 缩小 are the other mirror pair, and
  // a translation lean cannot see them at all — they barely translate. What
  // separates them is whether the frame is growing or shrinking, which is the
  // sign of the radial motion, and without it the two share a fingerprint.
  let grow = 0
  const slowEnd = Math.round(PHASES * 0.45)
  for (let i = 1; i <= slowEnd; i += 1) {
    const camera = cameraAt(path, i / PHASES)
    NEAR_POINTS.forEach((p, k) => {
      const now = project(p, camera)
      const was = nearBase[k]
      if (!now || !was) return
      leanX += (now.x - was.x) / (NEAR_POINTS.length * slowEnd)
      leanY += (now.y - was.y) / (NEAR_POINTS.length * slowEnd)
      const r = Math.hypot(was.x, was.y)
      if (r > 1e-6) {
        grow += ((now.x - was.x) * was.x + (now.y - was.y) * was.y) / r / (NEAR_POINTS.length * slowEnd)
      }
    })
  }
  // A parallel truck translates the whole projection without changing camera
  // distance, FOV, or orientation. Measuring radial motion against a phase-0
  // frame whose optical centre is already offset can misclassify that uniform
  // slide as scale, so use the path's stronger geometric guarantee here.
  const scaling =
    path.lookMode === 'parallel'
      ? '—'
      : Math.abs(grow) < 0.5
        ? '—'
        : grow > 0
          ? '放大'
          : '缩小'

  // Whether the sideways drift is LOCKED TO the zoom or a quarter-turn out of
  // phase with it. This is the difference between 透视 and 右推, which are
  // otherwise identical on every measure above: both zoom in, both drift the
  // same way, both at the same speed. A directional zoom pushes in and sideways
  // together, so its lateral and radial motion rise and fall as one; an arc
  // swings sideways while the depth is mid-travel, so they are 90 degrees apart
  // and uncorrelated.
  const lat = []
  const rad = []
  for (let i = 1; i < PHASES; i += 1) {
    const camera = cameraAt(path, i / PHASES)
    let l = 0
    let r = 0
    NEAR_POINTS.forEach((p, k) => {
      const now = project(p, camera)
      const was = nearBase[k]
      if (!now || !was) return
      l += (now.x - was.x) / NEAR_POINTS.length
      const d = Math.hypot(was.x, was.y)
      if (d > 1e-6) r += ((now.x - was.x) * was.x + (now.y - was.y) * was.y) / d / NEAR_POINTS.length
    })
    lat.push(l)
    rad.push(r)
  }
  const correlation = pearson(lat, rad)
  const coupling = Math.abs(correlation) > 0.55 ? '同步' : '错相'
  const lean =
    Math.hypot(leanX, leanY) < 0.4
      ? '—'
      : Math.abs(leanX) > Math.abs(leanY)
        ? (leanX < 0 ? '偏左' : '偏右')
        : (leanY < 0 ? '偏下' : '偏上')

  const strongest = Math.max(sumX, sumY, sumScale)
  const direction =
    strongest < 0.3 ? '几乎不动' : sumScale === strongest ? '缩放' : sumX === strongest ? '横向' : '纵向'

  return {
    id,
    label: path.label,
    period: path.periodSeconds,
    nearPeak,
    farPeak,
    parallaxPeak,
    direction,
    lean,
    scaling,
    coupling,
    perSecond: (nearPeak * 2) / path.periodSeconds
  }
}


export function profileMotion(ids = PATH_IDS) {
  return ids.map(describe)
}

export const MOTION_CONTEXT = {
  aspect: ASPECT,
  baseFov,
  headroom: HEADROOM,
  fovSwing: FOV_SWING_DEGREES,
  motionAmount: settings.motionAmount
}
