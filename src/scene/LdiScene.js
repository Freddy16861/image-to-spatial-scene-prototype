import * as THREE from 'three'
import { depthRange, overscanFor } from '../config/parallaxBudget.js'
import { buildEdgeCutMap } from '../depth/edgeCutMap.js'
import { countBoundaryTriangles, reportCutMap } from '../diagnostics/cutReport.js'
import { decomposeLayers } from '../depth/layerDecomposition.js'
import { prepareDepth } from '../depth/prepareDepth.js'
import { getInpainter, PREVIEW_INPAINTER } from '../inpaint/index.js'
import { pushFill } from '../inpaint/pushFill.js'
import { buildLdiGeometry } from './buildLdiGeometry.js'
import { ldiFlatFragmentShader, ldiFragmentShader, ldiVertexShader } from '../shaders/ldi.glsl.js'
import { t } from '../i18n/index.js'

const CUT_COLOUR = new THREE.Color(0xff2d4a) // dropped at a depth discontinuity
const STRETCH_COLOUR = new THREE.Color(0xffd23d) // kept, but spanning enough depth to smear

// Distinct hues for the layer-inspection view, far to near.
const LAYER_TINTS = [
  new THREE.Color(0x3d7dff), // far
  new THREE.Color(0x22c1a0),
  new THREE.Color(0xffb020),
  new THREE.Color(0xff4d6d)  // photo layer
]

// An N-layer Layered Depth Image.
//
// Layers run FAR FIRST. Layer 0 is the backstop: it is never cut, because if
// every layer had holes there would be nothing behind the last one. Every other
// layer gets its own erosion radius (derived from its own depth) and its own
// adaptive cut.
//
// All layers are opaque geometry in true view space, so the depth buffer sorts
// them without any manual render ordering.
export class LdiScene {
  constructor() {
    this.group = new THREE.Group()
    this.group.name = 'ldi'
    this.meshes = []
    this.cutOverlay = null
    this.stretchOverlay = null
    this.aspect = 1
    this.baked = null // retained so the inpainter can be swapped without a rebuild
    this.stats = emptyStats()
  }

  // Synchronous. Produces geometry plus instant push-fill textures so the scene
  // is interactive immediately; call bakeInpainting() afterwards to upgrade.
  build(raw, settings, qualityPreset) {
    const started = performance.now()
    this.dispose()

    const { width, height } = raw
    this.aspect = width / height

    const disparity = prepareDepth(raw.depth, width, height, {
      smooth: settings.depthSmooth,
      filter: settings.depthFilter,
      rgba: raw.imageData.data
    })

    const { layers, thresholds } = decomposeLayers(disparity, raw.imageData.data, width, height, {
      layerCount: settings.layerCount,
      fillStrength: settings.fillStrength
    })

    const overscan = overscanFor(width, height)
    const step = qualityPreset.gridStep

    let triangles = 0
    let dropped = 0
    let stretched = 0
    let boundary = 0
    let holePixels = 0
    let nearestGeometry = null

    for (const layer of layers) {
      // Instant preview fill. Without this an occluded layer would still carry
      // the occluder's own colour in its holes, which is the exact smear the
      // layering exists to remove. The chosen inpainter replaces it later.
      if (layer.hole && layer.holePixels > 0) {
        // Repaints the untrusted rim as well as the hole — see
        // growContaminatedRim() in layerDecomposition.js. Using `hole` here left
        // the rim showing the occluder's own colour until the real inpainter
        // landed, and on failure it never got repainted at all.
        layer.pixels = pushFill(layer.pixels, layer.fillMask ?? layer.hole, width, height, {
          softenRadius: 2
        })
      }

      // The backstop must stay watertight; everything else is cut at its own
      // depth discontinuities.
      const shouldCut = !layer.isBackstop && (!layer.isNearest || settings.cutNearestLayer !== false)
      const cutMap = shouldCut
        ? buildEdgeCutMap(layer.disparity, width, height, {
            sensitivity: settings.cutSensitivity
          })
        : null
      const cutScore = cutMap?.score ?? null

      const geometry = buildLdiGeometry(layer.disparity, width, height, {
        // Background sheets are smooth and need far less density than the
        // photograph layer.
        step: layer.isNearest ? step : step + 1,
        cutScore,
        overscan,
        diagnostic: layer.isNearest
      })

      const texture = textureFromPixels(layer.pixels, width, height)
      const mesh = this.createMesh(geometry.geometry, texture, `layer-${layer.index}`, layer.index, {
        feather: Boolean(cutScore),
        layerCount: layers.length
      })
      this.meshes.push(mesh)
      this.group.add(mesh)

      triangles += geometry.triangleCount
      dropped += geometry.droppedTriangles
      stretched += geometry.stretchedTriangles
      holePixels += layer.holePixels
      boundary += countBoundaryTriangles(geometry)

      reportCutMap({
        label: `层 ${layer.index}${layer.isNearest ? '（照片层）' : ''}`,
        map: cutMap,
        geometry,
        width,
        height,
        sensitivity: settings.cutSensitivity,
        skipReason: layer.isBackstop
          ? 'backstop 层，必须保持无洞'
          : 'settings.cutNearestLayer = false，照片层被排除在裁切之外'
      })

      if (layer.isNearest) nearestGeometry = geometry
    }

    if (nearestGeometry) {
      this.cutOverlay = this.createOverlay(nearestGeometry, nearestGeometry.droppedIndices, CUT_COLOUR, 'cut-mask')
      this.stretchOverlay = this.createOverlay(
        nearestGeometry,
        nearestGeometry.stretchedIndices,
        STRETCH_COLOUR,
        'stretch-mask'
      )
      this.group.add(this.cutOverlay, this.stretchOverlay)
    }

    this.baked = { layers, width, height }

    this.stats = {
      layerCount: layers.length,
      thresholds,
      fillRadii: layers.map((layer) => layer.fillRadius),
      triangles,
      dropped,
      // Feathered cuts live here, not in `dropped`. Reporting only `dropped`
      // made "裁切 0" read as a broken detector when it merely meant no
      // triangle sat entirely inside the discontinuity band.
      boundary,
      stretched,
      holePixels,
      inpainter: 'bfs',
      inpainterRequested: settings.inpainter,
      executionProvider: null,
      inpaintDetails: [],
      filter: settings.depthFilter,
      buildMs: performance.now() - started,
      inpaintMs: 0
    }

    this.apply(settings)
    return this.stats
  }

  // Asynchronous upgrade. Runs the selected inpainter once per occluded layer
  // and swaps the baked textures in. Safe to abandon: `token` lets the caller
  // discard results from a superseded image.
  async bakeInpainting(settings, { onProgress, isCurrent = () => true } = {}) {
    if (!this.baked) return this.stats

    const inpainter = getInpainter(settings.inpainter)
    if (inpainter === PREVIEW_INPAINTER) {
      this.stats = { ...this.stats, inpainter: inpainter.id }
      return this.stats
    }

    const started = performance.now()
    const { layers, width, height } = this.baked
    const occluded = layers.filter((layer) => layer.bandPixels > 0)
    let failure = null
    const usedIds = new Set()
    const providers = new Set()
    const layerRuns = []

    // A heavy inpainter is charged per layer, and only the layer with the
    // widest band actually needs one — narrower bands are inside PatchMatch's
    // copy reach and it finishes in ~1s instead of ~75s. Running LaMa on all
    // three occluded layers cost 300s to improve two of them imperceptibly.
    const widest = Math.max(...occluded.map((layer) => layer.fillRadius))
    const needsHeavy = (layer) => layer.fillRadius >= widest

    for (const [position, layer] of occluded.entries()) {
      if (!isCurrent()) return this.stats

      const heavy = inpainter.id === 'lama' || inpainter.id === 'migan'
      const perLayer = heavy && !needsHeavy(layer)
        ? getInpainter('patchmatch')
        : inpainter

      // Only the visible band is worth the expensive inpainter — see
      // visibleBand() in layerDecomposition.js. The deep interior keeps the
      // push-fill it already has, and stays a valid source for exemplar search.
      // Falling all the way back to the push-fill preview threw away a working
      // weightless inpainter for no reason: PatchMatch needs no model, runs in
      // ~1s, and recovers most of the texture the preview flattens. LaMa is the
      // only tier that can fail for reasons outside our control.
      const chain = (perLayer.id === 'lama' || perLayer.id === 'migan') ? [perLayer, getInpainter('patchmatch')] : [perLayer]

      let pixels = null
      for (const candidate of chain) {
        try {
          const layerStarted = performance.now()
          const result = await candidate.run(
            { pixels: layer.pixels, hole: layer.band, width, height },
            (update) => {
              onProgress?.({
                ...update,
                layer: layer.index,
                progress: (position + (update?.progress ?? 0)) / occluded.length
              })
            }
          )
          const meta = result?.pixels ? result.meta : null
          pixels = result?.pixels ?? result
          const actualId = meta?.actualInpainter ?? candidate.id
          usedIds.add(actualId)
          if (meta?.executionProvider) providers.add(meta.executionProvider)
          layerRuns.push({
            layer: layer.index,
            requested: candidate.id,
            actual: actualId,
            ep: meta?.executionProvider ?? null,
            ms: meta?.ms ?? (performance.now() - layerStarted)
          })
          break
        } catch (error) {
          // Record the first failure only; a later tier succeeding does not
          // erase the fact that the selected one could not run.
          if (!failure) failure = `${candidate.id}: ${error.message}`
          console.warn(`[inpaint] 层 ${layer.index} 的 ${candidate.id} 失败：`, error?.message ?? error)
        }
      }

      if (!isCurrent()) return this.stats

      // Every tier failed — the layer keeps the push-fill it was built with.
      if (!pixels) {
        usedIds.add('bfs')
        continue
      }

      layer.pixels = pixels
      const mesh = this.meshes.find((candidate) => candidate.name === `layer-${layer.index}`)
      if (!mesh) continue

      const previous = mesh.material.uniforms.uMap.value
      mesh.material.uniforms.uMap.value = textureFromPixels(pixels, width, height)
      previous?.dispose()
    }

    // Report what ACTUALLY filled the holes. When layers ended up on different
    // tiers, name them all rather than picking one and implying uniformity.
    const actual = [...usedIds].join('+') || 'bfs'
    const provider = [...providers].join('+') || null
    this.stats = {
      ...this.stats,
      inpainter: actual,
      inpainterRequested: settings.inpainter,
      executionProvider: provider,
      inpaintDetails: layerRuns,
      inpaintError: failure ? t('err.inpaintDowngraded', { failure, actual }) : null,
      inpaintMs: performance.now() - started
    }
    return this.stats
  }

  createMesh(geometry, texture, name, index, { feather = false, layerCount = 1 } = {}) {
    // Tints run far -> near regardless of how many layers survived pruning.
    const tintIndex = layerCount <= 1
      ? LAYER_TINTS.length - 1
      : Math.round((index / (layerCount - 1)) * (LAYER_TINTS.length - 1))
    const material = new THREE.ShaderMaterial({
      vertexShader: ldiVertexShader,
      fragmentShader: ldiFragmentShader,
      uniforms: {
        uMap: { value: texture },
        uOpacity: { value: 1 },
        uShowDepth: { value: 0 },
        uFeather: { value: feather ? 1 : 0 },
        uShowLayers: { value: 0 },
        uLayerTint: { value: LAYER_TINTS[tintIndex].clone() },
        uInvNear: { value: 1 / 2.2 },
        uInvFar: { value: 1 / 5 },
        uTanX: { value: 0.5 },
        uTanY: { value: 0.5 }
      },
      transparent: false,
      depthTest: true,
      depthWrite: true,
      side: THREE.FrontSide
    })

    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    mesh.frustumCulled = false
    mesh.renderOrder = index
    return mesh
  }

  // Diagnostic overlays get their own attribute objects wrapping the same typed
  // arrays, so they can be disposed independently of the layer mesh.
  createOverlay(source, indices, colour, name) {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(source.positions, 3))
    geometry.setAttribute('uv', new THREE.BufferAttribute(source.uvs, 2))
    geometry.setAttribute('cutScore', new THREE.BufferAttribute(source.cutScores, 1))
    geometry.setIndex(new THREE.BufferAttribute(indices ?? new Uint32Array(0), 1))
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1000)

    const material = new THREE.ShaderMaterial({
      vertexShader: ldiVertexShader,
      fragmentShader: ldiFlatFragmentShader,
      uniforms: {
        uColor: { value: colour.clone() },
        uOpacity: { value: 0.85 },
        uInvNear: { value: 1 / 2.2 },
        uInvFar: { value: 1 / 5 },
        uTanX: { value: 0.5 },
        uTanY: { value: 0.5 }
      },
      transparent: true,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2
    })

    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    mesh.frustumCulled = false
    mesh.renderOrder = 100
    mesh.visible = false
    return mesh
  }

  // Cheap per-slider update. Never rebuilds geometry or re-runs inpainting.
  apply(settings) {
    if (this.meshes.length === 0) return null

    const { zNear, zFar } = depthRange(settings.depthStrength)
    const tanY = Math.tan((settings.perspective * Math.PI) / 360)
    const tanX = tanY * this.aspect

    const all = [...this.meshes, this.cutOverlay, this.stretchOverlay].filter(Boolean)
    for (const mesh of all) {
      const u = mesh.material.uniforms
      u.uInvNear.value = 1 / zNear
      u.uInvFar.value = 1 / zFar
      u.uTanX.value = tanX
      u.uTanY.value = tanY
      if (u.uShowDepth) u.uShowDepth.value = settings.showDepth ? 1 : 0
      if (u.uShowLayers) u.uShowLayers.value = settings.showLayers ? 1 : 0
    }

    // "Background only" hides the photograph layer so the synthesised layers
    // underneath can be inspected directly.
    const nearest = this.meshes[this.meshes.length - 1]
    if (nearest) nearest.visible = !settings.backgroundOnly

    if (this.cutOverlay) this.cutOverlay.visible = Boolean(settings.showCutMask)
    if (this.stretchOverlay) this.stretchOverlay.visible = Boolean(settings.showCutMask)

    return { zNear, zFar, tanX, tanY }
  }

  dispose() {
    for (const mesh of [...this.meshes, this.cutOverlay, this.stretchOverlay]) {
      if (!mesh) continue
      this.group.remove(mesh)
      mesh.geometry.dispose()
      mesh.material.uniforms.uMap?.value?.dispose()
      mesh.material.dispose()
    }
    this.meshes = []
    this.cutOverlay = null
    this.stretchOverlay = null
    this.baked = null
    this.stats = emptyStats()
  }
}

function emptyStats() {
  return {
    layerCount: 0,
    thresholds: [],
    fillRadii: [],
    triangles: 0,
    dropped: 0,
    stretched: 0,
    holePixels: 0,
    inpainter: 'bfs',
    inpainterRequested: 'bfs',
    executionProvider: null,
    inpaintDetails: [],
    filter: 'guided',
    buildMs: 0,
    inpaintMs: 0
  }
}

function textureFromPixels(pixels, width, height) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  const clamped = pixels instanceof Uint8ClampedArray ? pixels : new Uint8ClampedArray(pixels)
  ctx.putImageData(new ImageData(clamped, width, height), 0, 0)

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.minFilter = THREE.LinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.generateMipmaps = false
  texture.wrapS = THREE.ClampToEdgeWrapping
  texture.wrapT = THREE.ClampToEdgeWrapping
  texture.needsUpdate = true
  return texture
}
