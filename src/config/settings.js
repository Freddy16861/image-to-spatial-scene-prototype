// Runtime settings for the v2 (LDI) pipeline.
// Everything here is tuned for one goal: upload a photo, get believable parallax.

export const settings = {
  // Geometry
  depthStrength: 0.9, // strong depth, held together by a mostly-forward dolly path
  // A wider FOV reduces disocclusion gaps while preserving a strong aisle-depth
  // read. The strong default comes from depth separation plus dolly motion, not
  // from exposing more hidden background than the inpaint can plausibly cover.
  perspective: 58, // reference vertical FOV in degrees used for unprojection
  frameZoom: 1.3, // crop in enough that high-depth motion keeps sheet edges hidden

  // Motion. Preset paths are the product surface; pointer and drag are manual overrides.
  motionMode: 'zoomIn',
  motionAmount: 0.95, // strong dolly motion without forcing wide lateral reveal
  motionSpeed: 0.42, // 0..1
  autoMotion: true,
  safeMotion: true,
  subjectLock: true,

  // Export
  loopSeconds: 8, // 4 | 6 | 8 | 12
  exportFormat: 'mp4', // mp4 | webm

  // Depth conditioning
  depthFilter: 'guided', // 'guided' | 'bilateral' (bilateral kept for A/B)
  depthSmooth: 0.72, // enough smoothing to stabilize shelves without flattening the aisle
  // Knee of the measured trade-off curve. On a scene containing both a hard
  // counter silhouette and a pile of small-seam machinery (verification
  // scene C):
  //
  //   sens   pile false cuts   silhouette cuts   stretched
  //   0.4          0px             3006px          15073
  //   0.7        725px             3854px           6222   <- here
  //   1.0       2321px             4208px           2776
  //   1.5       4595px             4514px           1286
  //
  // Above 0.7 each extra percent of silhouette cutting costs several times as
  // much false cutting inside cluttered objects — that is the direction that
  // shredded the scene into confetti.
  cutSensitivity: 0.7,
  // 1.0 = exactly the band the derivation in parallaxBudget.js calls for, with
  // no discount. It was 0.75, justified as "the path now reveals very little
  // sideways" — which was circular: the path revealed little BECAUSE the budget
  // was small, and the budget was small because the path revealed little. The
  // loop kept apparent motion at 4-13% of frame height and made every preset
  // read as the same slow ooze. Discounting the band now costs motion directly,
  // because motionHeadroom() spends whatever the band can cover.
  fillStrength: 1.0,
  // MUST stay true. The photo layer is the only layer that carries real object
  // silhouettes; excluding it from break detection means nothing is ever cut,
  // the front sheet stretches across every occlusion boundary, and the back
  // layers can never show through. That is the entire point of an LDI.
  //
  // It was false, which is why "裁切 0 / 拉伸残留 19319" persisted across two
  // rounds of threshold tuning: the detector was fine, it just never ran on
  // the only layer that mattered.
  cutNearestLayer: true,

  // Layering
  layerCount: 3, // 2..4 LDI layers, split by depth histogram
  inpainter: 'patchmatch', // 'bfs' | 'patchmatch' | 'lama' — baked once at load

  // Pipeline
  // 'auto': SHARP 3D Gaussians on the local GPU service when it is up, else
  // the in-browser LDI. 'sharp' / 'ldi' force one; a forced SHARP that cannot
  // run still falls back to LDI, with the reason shown.
  renderEngine: 'auto',
  depthModel: 'base', // 'base' | 'small'
  quality: 'high',
  instantPreview: true, // show heuristic depth while the model downloads

  // Debug
  backgroundOnly: false,
  showDepth: false,
  showLayers: false, // tint each LDI layer so layer assignment is directly visible
  showCutMask: false // red = dropped at a depth edge, yellow = kept but stretched
}

export const qualityPresets = {
  low: { maxSourceSize: 512, gridStep: 3 },
  medium: { maxSourceSize: 768, gridStep: 2 },
  high: { maxSourceSize: 1024, gridStep: 2 }
}

// Geometry constants live in parallaxBudget.js, where the camera excursion and
// the fill band width are derived from each other. Re-exported here so callers
// have one import site.
export { Z_FAR, depthRange, FOV_MIN, FOV_MAX } from './parallaxBudget.js'
