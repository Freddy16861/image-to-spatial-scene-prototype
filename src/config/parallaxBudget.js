// SINGLE SOURCE OF TRUTH for the parallax budget.
//
// The camera excursion and the width of the background layer's fill band are
// bound to each other: move the camera further than the band can cover and the
// viewer sees invented pixels. Every constant involved lives in this file so
// the binding cannot drift. Do not hardcode any of these numbers elsewhere.
//
// ---------------------------------------------------------------------------
// Derivation
// ---------------------------------------------------------------------------
// A point at view distance Z shifts in NDC by (s / tanX) * (1/Z - 1/Zpivot)
// when the camera translates sideways by s and keeps looking at Zpivot. The gap
// that opens behind a foreground object is the *difference* between the nearest
// and furthest surface, and the pivot term cancels:
//
//   gap_ndc = (s / tanX) * (1/zNear - 1/zFar)
//
// With s = zNear * MAX_EXCURSION * amount, and tanX = tanY * (W / H):
//
//   gap_px = gap_ndc * W/2
//          = MAX_EXCURSION * amount * (1 - zNear/zFar) * H / (2 * tanY)
//
// Note what survives: the gap scales with image *HEIGHT* over tan(fov/2). It is
// independent of image width. An earlier version sized the fill band from the
// width, which under-covered narrow-FOV / high-strength settings by up to 2.1x.
//
// The band must be baked at rebuild time, but FOV, depth strength and motion
// amount are all live sliders. So the band is sized for the worst case those
// sliders can reach — which is why FOV_MIN matters: lowering it widens the
// required band quadratically-ish and makes the background mostly invented.

export const Z_FAR = 5
export const DEPTH_RATIO_MAX = 2.6

// Fraction of zNear the camera may travel LATERALLY at motionAmount = 1.
// This is the number the fill band is sized against.
export const MAX_EXCURSION = 0.1

// Fraction of zNear the camera may travel FORWARD at motionAmount = 1.
//
// Dolly is on its own budget because it does not consume disocclusion at all:
// moving toward the scene magnifies near objects faster than far ones, so they
// cover MORE background, not less. (Dolly-out would reveal, which is why the
// preset paths only ever travel inward from the reference position.) The limit
// here is purely about not driving the camera into the near plane.
export const DOLLY_LIMIT = 0.28

// Reference FOV bounds. FOV_MIN is a load-bearing constraint, not a taste
// choice: at 25 deg the required fill band grows to ~16% of image height and
// the background layer becomes mostly smear.
export const FOV_MIN = 35
export const FOV_MAX = 75

// Degrees of FOV a path may swing at fovBudget = 1, motionAmount = 1.
//
// Paths declare `fovBudget` on the same 0..1 scale as their lateral and dolly
// budgets, but the value was being added to camera.fov RAW — so a budget of 1.0
// meant one degree, a 1.7% change on a 58 deg base. Invisible. The whole point
// of 缩放聚焦 is that it zooms rather than moves, and it was doing neither.
//
// 7 deg is ~12% apparent scale — clearly readable rather than merely present.
// It is not free: narrowing the lens widens the required disocclusion gap, so
// every degree here is charged against motionHeadroom() below. 7 leaves 1.5x of
// lateral headroom at the defaults; 9 would leave 1.45x, 12 would leave 1.35x.
// 58 ± 7 stays inside FOV_MIN/FOV_MAX — which matters because the fill band is sized for the
// worst FOV the sliders can reach, and verification [9] tests that whole range.
export const FOV_SWING_DEGREES = 7

// Safety margin on the computed band.
const FILL_MARGIN = 1.05

// ---------------------------------------------------------------------------
// Motion headroom
// ---------------------------------------------------------------------------
// The fill band is baked for the WORST case the live sliders can reach: FOV_MIN,
// full depth strength, full motion amount. At the defaults nothing is anywhere
// near that — 69px is baked at 576px tall while the actual gap is 35px. The
// other 34px of synthesised background is paid for on every image and then never
// used, because the camera is limited to the same MAX_EXCURSION regardless of
// how much of the band the current settings actually consume.
//
// That is why the motion presets read as a slow ooze. Measured apparent motion
// at the defaults was 4-13% of frame height for seven of eight presets, and the
// parallax that makes them read as three-dimensional at all was 8%.
//
// So: allow the camera to use the capacity that already exists. This returns how
// much further than MAX_EXCURSION it may travel while the disocclusion gap
// still fits inside the baked band. It collapses to 1 as the sliders approach
// the worst case, and goes BELOW 1 when the band has been discounted — see
// HEADROOM_FLOOR. That two-way behaviour is what keeps 2.2 intact.
//
// The FOV swing has to be charged against this budget, not treated as free: a
// preset that narrows the lens widens the required gap by 1/tan(fov/2). Using
// the NARROWEST FOV a preset can reach is what stops the two drama levers from
// quietly overdrawing the same account.

// It scales BOTH ways, and that turned out to matter more than the boost.
//
// Writing the check that guards this function exposed a defect that predates
// it: `fillStrength` is a user slider documented as "trade guaranteed coverage
// for less invented content", and at its old default of 0.75 with full depth
// strength the band was 52px while the required gap was 66px. A 27% shortfall,
// meaning invented pixels on screen, reachable by moving a slider — and the old
// coverage check never saw it because it only ever tested fillStrength = 1.
//
// So there is no floor at 1. If the band is short, the camera travels LESS.
// The slider now means "how much synthesis to bake", and the motion adapts to
// whatever that buys, which makes the 2.2 binding hold by construction across
// every slider combination instead of only the ones that were tested.
const HEADROOM_FLOOR = 0.25

// Ceiling regardless of arithmetic. PatchMatch's quality falls off toward the
// inner edge of a band, so consuming the last of it is not free even when the
// geometry says it fits.
const HEADROOM_CAP = 1.8

// Keep a tenth of the band in reserve for the layer-to-layer rounding in
// layerFillRadius.
const HEADROOM_SAFETY = 0.9

export function depthRange(depthStrength) {
  const ratio = 1 + Math.max(0, Math.min(1, depthStrength)) * DEPTH_RATIO_MAX
  return { zNear: Z_FAR / ratio, zFar: Z_FAR }
}

// Disocclusion gap in pixels for a specific settings combination.
export function gapPixels({ height, perspective, depthStrength, motionAmount }) {
  const { zNear, zFar } = depthRange(depthStrength)
  const tanY = Math.tan((perspective * Math.PI) / 360)
  return (MAX_EXCURSION * motionAmount * (1 - zNear / zFar) * height) / (2 * tanY)
}

// Worst case the live sliders can produce: max amplitude, max depth strength,
// narrowest FOV.
export function worstCaseGapPixels(height) {
  return gapPixels({
    height,
    perspective: FOV_MIN,
    depthStrength: 1,
    motionAmount: 1
  })
}

// The band the background layer must be built with. fillStrength lets the user
// trade guaranteed coverage for less invented content.
export function fillRadiusFor(height, fillStrength = 1) {
  const required = worstCaseGapPixels(height) * FILL_MARGIN
  return Math.max(4, Math.min(200, Math.round(required * fillStrength)))
}

// How much further than MAX_EXCURSION the camera may travel at these settings.
//
// `fovSwing` is the widest the preset will pull the lens away from `perspective`;
// the narrow end of that swing is what sets the requirement.
export function motionHeadroom({
  height,
  perspective,
  depthStrength,
  motionAmount,
  fillStrength = 1,
  fovSwing = 0
}) {
  const narrowest = Math.max(FOV_MIN, perspective - fovSwing)
  const needed = gapPixels({ height, perspective: narrowest, depthStrength, motionAmount })
  if (!Number.isFinite(needed) || needed <= 0.5) return 1
  const baked = fillRadiusFor(height, fillStrength)
  return Math.max(HEADROOM_FLOOR, Math.min(HEADROOM_CAP, (baked / needed) * HEADROOM_SAFETY))
}

// ---------------------------------------------------------------------------
// Multi-layer re-derivation (P1)
// ---------------------------------------------------------------------------
// With a single background layer, that layer has to hide behind the very
// nearest surface in the scene, so it needs the full worst-case band — 69px at
// 576px tall. Eroding and blurring by 69px destroys essentially all real
// structure, which is why holes over the right-hand machines filled with
// smeared floor colour instead of machine.
//
// With N layers the gap a layer must cover is only the gap between the nearest
// surface and ITSELF, not the whole depth range:
//
//   gap(Z_layer) = MAX_EXCURSION * amount * (1 - zNear/Z_layer) * H / (2 tanY)
//
// Sanity: a layer sitting at zFar reduces to the old whole-range formula; a
// layer sitting at zNear needs no fill at all, because nothing occludes it.
// A mid layer therefore needs a much narrower band and keeps its real detail.
export function layerFillRadius(height, layerDisparity, fillStrength = 1) {
  const { zNear, zFar } = depthRange(1) // worst case: maximum depth strength
  const d = Math.max(0, Math.min(1, layerDisparity))
  const zLayer = 1 / (d * (1 / zNear - 1 / zFar) + 1 / zFar)
  const tanY = Math.tan((FOV_MIN * Math.PI) / 360)

  const required = ((MAX_EXCURSION * (1 - zNear / zLayer) * height) / (2 * tanY)) * FILL_MARGIN
  return Math.max(4, Math.min(200, Math.round(required * fillStrength)))
}

// How far the depth sheet must extend beyond the photograph.
//
// The sheet is exactly the size of the image, so once the camera translates far
// enough the frustum sees past its edge and the clear colour shows through —
// visible as dark bands at the frame edges. Extending the grid past the image
// and clamping the texture there replicates the border pixels instead.
//
// Sized from the same worst-case excursion as the fill band.
export function overscanFor(width, height) {
  const pixels = worstCaseGapPixels(height)
  return {
    u: pixels / width,
    v: pixels / height
  }
}
