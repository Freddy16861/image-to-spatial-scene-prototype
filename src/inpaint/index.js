import { lamaInpainter } from './lama.js'
import { miganInpainter } from './migan.js'
import { patchMatchInpainter } from './patchMatch.js'
import { pushFillInpainter } from './pushFill.js'

// Inpainting is a BAKE STEP, not a render step.
//
// The pipeline is: image -> depth -> layers -> per-layer hole mask -> inpaint
// each occluded layer once -> upload as a texture. After that, moving the
// camera is pure GPU sampling with zero CPU work, which is what keeps dragging
// at the same frame rate no matter which inpainter was used.
//
// `pushFill` is always run first because it is instant, so the scene is
// interactive immediately. The selected inpainter then runs asynchronously and
// its result replaces the texture in place.

export const INPAINTERS = {
  auto: patchMatchInpainter,
  bfs: pushFillInpainter,
  patchmatch: patchMatchInpainter,
  migan: miganInpainter,
  lama: lamaInpainter
}

export const PREVIEW_INPAINTER = pushFillInpainter

export function getInpainter(id) {
  return INPAINTERS[id] ?? patchMatchInpainter
}
