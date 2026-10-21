// DEPRECATED — superseded by layerDecomposition.js in P1.
//
// This was the two-layer implementation: one foreground plus one background
// eroded by the full worst-case parallax budget. That erosion radius (69px at
// 576px tall) destroyed all real structure in the background, so holes filled
// with smeared floor colour instead of the machines standing behind them.
//
// The N-layer version derives a separate, much smaller radius per layer from
// that layer's own depth. See decomposeLayers() and layerFillRadius().
//
// The original file is archived at legacy/src/depth/buildLayerData.two-layer.js.
// This module is kept only so nothing imports a missing path; it forwards to
// the current implementation. Do not add to it.

export { fillRadiusFor as resolveFillRadius, layerFillRadius } from '../config/parallaxBudget.js'
export { decomposeLayers } from './layerDecomposition.js'
