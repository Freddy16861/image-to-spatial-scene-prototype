// Repairs depth islands: small regions the model placed at a wildly different
// depth from everything surrounding them, with no visible connection to it.
//
// ---------------------------------------------------------------------------
// The failure this exists for
// ---------------------------------------------------------------------------
// Monocular depth models systematically read DARK as FAR. On an octopus, the
// eye is a dark patch on a bright orange head; Depth Anything V2 Base places it
// ~0.6 disparity behind the head — a gap larger than the distance from the
// animal to the background coral. The same thing happens in the gaps between
// tentacles and inside every sucker ring.
//
// Downstream everything then behaves correctly and produces a broken result:
// layering assigns the eye to a far band, the cut detector sees a genuine depth
// discontinuity and cuts it, the hole exposes another layer, and the eye slides
// at the wrong speed during parallax. Eight experiments went looking for the
// bug in layering, cutting and filtering. It was upstream of all of them.
//
// Filtering cannot fix it. Measured on the reproduction case, raising the
// guided-filter strength from 0.60 to 1.00 moved the gap from 0.883 to 0.864:
// this is not noise, it is a confident wrong answer, and smoothing a confident
// wrong answer just spreads it.
//
// ---------------------------------------------------------------------------
// The discriminator
// ---------------------------------------------------------------------------
// A real recess is visible from the side: its depth ramps toward the
// surrounding surface, so the region touches a range of depths. A hallucinated
// one is a plateau — uniformly far, fully enclosed by a much nearer surface,
// with no ramp. In other words: it is a hole in the depth map that a physical
// object could not cast.
//
// Four conditions, all required:
//   1. ENCLOSED  — the region's border is dominated by much nearer depth
//   2. FLAT      — little internal depth variation, i.e. no ramp to the rim
//   3. DARKER    — the region is darker than what surrounds it
//   4. BOUNDED   — below a share of the frame, as a backstop only
//
// Repair pulls the region toward its own border depth rather than deleting it,
// so a genuinely recessed feature keeps some relief instead of being flattened.
//
// ---------------------------------------------------------------------------
// Why luminance is one of the conditions
// ---------------------------------------------------------------------------
// Conditions 1, 2 and 4 describe a SHAPE. They cannot tell "far because it is
// far" from "far because it is dark", so the only thing standing between this
// repair and a flattened doorway was condition 4 — a size cap, set at 2% of
// frame, which is not a fact about anything. It also left a whole shape
// uncovered: a LARGE dark region read as far sails past the cap untouched.
//
// The bias has a name — dark reads as far — so test for it directly. A region
// that is both FARTHER and DARKER than its surroundings, with no internal
// structure of its own, is the signature. That single test is what lets the
// size cap be relaxed from 2% to 12% instead of guarding everything by itself.
//
// A rejected approach, kept in legacy/albedoBias.js: per-pixel local regression
// of disparity on luma, subtracting the part luma explains. It reads well and
// does not work — the window has to be smaller than the frame to stay local
// (that is its guard against aerial perspective), so inside any region wider
// than the window the luma variance is zero and nothing is corrected. Measured
// on the reproduction fixture it changed 5525 pixels, none of them the ones
// that mattered, and the eye-to-head gap moved 0.722 → 0.722. The mechanism has
// to be tested at REGION level, which is what this function already was.
//
// The honest limit: an unlit window opening at night is far, dark, flat and
// enclosed, and presents image evidence identical to the hallucination. Nothing
// here can separate those — the depth model cannot either. That is what
// condition 4 still exists for, as a bound on the damage rather than as a
// discriminator.

// Backstop only — the luminance test is the discriminator. Was 2%, which had to
// carry the whole decision and blocked every large dark region from repair.
const MAX_ISLAND_SHARE = 0.12

// Below this a region is depth noise, not a feature the model hallucinated.
//
// Without a floor, the pixel-level noise sitting on any sharp silhouette forms
// dozens of 5-15px regions which satisfy every condition — they are farther
// than the bright side, flat, and darker, because a silhouette has bright near
// material on one side and dark far material on the other. Measured on the 4px
// soft-edge regression: 49 fragments totalling 570px were "repaired", which
// perturbed the edge enough to bring back 2 stretched cells that the cut
// detector had eliminated. Repairing noise is not free.
const MIN_ISLAND_SHARE = 0.0002

// A region must be this much surrounded by nearer surface to count as a hole in
// one. Replaces the old whole-border enclosure test, which a region touching the
// background could never pass however wrong its depth was.
const MIN_NEAR_BORDER_SHARE = 0.3

// How much darker the region must be than its border, in luma [0, 1]. Below
// this the depth difference is not explained by brightness and the region is
// left alone whatever its shape.
const MIN_LUMA_DROP = 0.06

// Border must be at least this much nearer, in disparity, to count as enclosed.
const MIN_ENCLOSURE_GAP = 0.25

// Internal spread above this means the region ramps toward its rim and is real
// structure rather than a plateau.
//
// Was 0.22, which was unreachable under the old growth rule and therefore never
// once rejected anything. Now that regions can genuinely span, it is set from
// the measured cases: a hallucinated plateau spreads ~0.01 (its own noise), a
// real recess ramps across 0.22. 0.10 sits between them with room on both
// sides.
const MAX_INTERNAL_SPREAD = 0.1

// How far to pull a confirmed island toward its border depth.
const REPAIR_STRENGTH = 0.85

// `rgba` is optional. Without it the luminance test cannot run, so the size cap
// tightens back to its old conservative value rather than silently letting
// every large region through — a missing input must not loosen a guard.
export function repairDepthIslands(disparity, width, height, rgba = null, options = {}) {
  const count = width * height
  const luma = rgba ? new Float32Array(count) : null
  if (luma) {
    for (let i = 0; i < count; i += 1) {
      luma[i] = (rgba[i * 4] * 0.2126 + rgba[i * 4 + 1] * 0.7152 + rgba[i * 4 + 2] * 0.0722) / 255
    }
  }
  const defaultShare = luma ? MAX_ISLAND_SHARE : 0.02
  const maxIslandPixels = Math.round(count * (options.maxShare ?? defaultShare))
  const minIslandPixels = Math.max(24, Math.round(count * MIN_ISLAND_SHARE))
  const minLumaDrop = options.minLumaDrop ?? MIN_LUMA_DROP
  const enclosureGap = options.enclosureGap ?? MIN_ENCLOSURE_GAP
  const strength = options.strength ?? REPAIR_STRENGTH

  const output = Float32Array.from(disparity)
  const visited = new Uint8Array(count)
  const queue = new Int32Array(count)
  const region = new Int32Array(count)

  // ---------------------------------------------------------------------------
  // How a region is grown, and why it took three attempts
  // ---------------------------------------------------------------------------
  // v1, QUANTISED BANDS: grow while floor(v / 0.06) matches. Buckets have hard
  // walls at fixed values, so a region whose depth straddles one is torn in
  // half — and every real depth map has enough noise to straddle something. The
  // 707px eye in the real-photograph fixture came out as 18 fragments of at
  // most 4px, all too small to qualify, and nothing was repaired.
  //
  // v2, TOLERANCE FROM THE SEED: grow while |v − seed| < 0.06. No walls, so the
  // eye survived intact. But it silently disabled the FLAT test: a region grown
  // this way cannot span more than 2 x tolerance by construction, so
  // "spread < MAX_INTERNAL_SPREAD" was unfalsifiable — dead code that had
  // looked like a guard since the day it was written. A ramped recess was
  // simply sliced into several flat-looking bands, each of which passed.
  //
  // v3, LOCAL STEP WITH A SPAN LIMIT: grow across neighbours that are close to
  // EACH OTHER, up to a bounded distance from the seed. A ramp is locally
  // smooth, so it comes out as ONE region carrying its full spread, and the
  // flat test can finally see it. The span limit is what stops a gradient
  // walking across the whole photograph.
  //
  // The lesson is about the test, not the algorithm: a threshold that the
  // surrounding code makes unreachable reads exactly like a threshold that
  // works.
  //
  // Growth also has to consult the PHOTOGRAPH, not only the depth map. The
  // whole failure being repaired is the model placing a dark region AT
  // background depth — so there is no depth boundary between them to find, and
  // depth-only growth walks straight out of the region into the background and
  // over the size cap. Measured: the 8.6%-of-frame dark patch merged with the
  // entire background and was skipped as an overflow, repairing 757px of
  // unrelated speckle instead. Requiring colour continuity as well stops the
  // flood at the visible edge, which is where the region actually ends.
  const STEP_TOLERANCE = 0.03
  const LUMA_STEP = 0.12
  const SPAN_LIMIT = 0.35

  const repaired = []

  for (let seed = 0; seed < count; seed += 1) {
    if (visited[seed]) continue

    const reference = disparity[seed]
    let head = 0
    let tail = 0
    let size = 0
    queue[tail++] = seed
    visited[seed] = 1

    // Border pixels are collected rather than summed, because they have to be
    // split into "nearer than this region" and "not" once the region's own
    // depth is known, and that is not known until the flood finishes.
    const border = []
    let insideLuma = 0
    let minInside = Infinity
    let maxInside = -Infinity
    let overflowed = false

    while (head < tail) {
      const index = queue[head++]
      region[size++] = index

      const v = disparity[index]
      if (v < minInside) minInside = v
      if (v > maxInside) maxInside = v
      if (luma) insideLuma += luma[index]

      // Too big to be a blemish. Do NOT stop flooding — keep going purely to
      // mark the region visited.
      //
      // Stopping here fragmented it instead of excluding it: the pixels the
      // flood had not reached yet were still unvisited, so a later seed started
      // a fresh, SMALLER region inside the same structure, and that one passed
      // the size cap. Measured on a ramped doorway 20% of frame — over the cap
      // and correctly rejected — whose unreached lower third came back as an
      // 8401px region and was flattened from 0.15 to 0.74. A cap that can be
      // beaten by being interrupted is not a cap.
      if (size > maxIslandPixels) overflowed = true

      const x = index % width
      const y = (index / width) | 0

      for (let n = 0; n < 4; n += 1) {
        const nx = x + (n === 0 ? -1 : n === 1 ? 1 : 0)
        const ny = y + (n === 2 ? -1 : n === 3 ? 1 : 0)

        // Touching the frame edge means the region continues out of view, so
        // it cannot be judged enclosed.
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
          border.push(index)
          continue
        }

        const neighbour = ny * width + nx
        // Locally smooth in depth AND in colour, and still within reach of the
        // seed's depth.
        if (
          Math.abs(disparity[neighbour] - disparity[index]) < STEP_TOLERANCE &&
          Math.abs(disparity[neighbour] - reference) < SPAN_LIMIT &&
          (!luma || Math.abs(luma[neighbour] - luma[index]) < LUMA_STEP)
        ) {
          if (!visited[neighbour]) {
            visited[neighbour] = 1
            queue[tail++] = neighbour
          }
        } else {
          border.push(neighbour)
        }
      }
    }

    if (overflowed) continue
    if (border.length === 0) continue

    if (size < minIslandPixels) continue

    const inside = (minInside + maxInside) / 2
    const spread = maxInside - minInside
    const flat = spread < MAX_INTERNAL_SPREAD
    if (!flat) continue

    // Split the border. Only the part that is NEARER than this region is
    // evidence about it; the rest is whatever else it happens to touch.
    //
    // The original test compared against the border as a WHOLE, which meant a
    // dark patch sitting at an object's EDGE could never qualify — one side of
    // it touches the distant background, that drags the border mean down, and
    // the enclosure test fails. Measured on the reproduction: an 8.6%-of-frame
    // dark region on the near half of a subject kept its full 0.71 error while
    // the identical patch in the middle of the subject was repaired. Being at
    // the edge of an object is not a reason to be wrong about its depth.
    let nearSum = 0
    let nearLuma = 0
    let nearCount = 0
    for (const index of border) {
      if (disparity[index] - inside <= enclosureGap) continue
      nearSum += disparity[index]
      if (luma) nearLuma += luma[index]
      nearCount += 1
    }

    // A region has to be substantially against a nearer surface to be a hole in
    // one. Below this it is just part of the background.
    if (nearCount / border.length < MIN_NEAR_BORDER_SHARE) continue

    // The bias test. Without it the shape tests cannot say WHY the region reads
    // as far, and the size cap has to carry the whole decision.
    let lumaDrop = null
    if (luma) {
      lumaDrop = nearLuma / nearCount - insideLuma / size
      if (lumaDrop < minLumaDrop) continue
    }

    // Pull toward the NEAR border only. Averaging in the far border would drag
    // the target back toward the wrong answer.
    const target = nearSum / nearCount
    for (let i = 0; i < size; i += 1) {
      const index = region[i]
      output[index] = disparity[index] + (target - disparity[index]) * strength
    }
    repaired.push({ size, inside, target, gap: target - inside, lumaDrop })
  }

  return { disparity: output, islands: repaired }
}
