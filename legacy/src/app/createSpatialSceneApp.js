import * as THREE from 'three'
import { createCamera } from '../camera/createCamera.js'
import { createControls } from '../controls/createControls.js'
import { params, qualityPresets, sampleCatalog } from '../config/params.js'
import { createSyntheticSampleImage } from '../depth/createSyntheticSamples.js'
import { DepthAnythingEstimator } from '../depth/DepthAnythingEstimator.js'
import { HeuristicDepthEstimator } from '../depth/HeuristicDepthEstimator.js'
import { loadImageSample } from '../depth/loadImageSample.js'
import { loadUserImage } from '../depth/loadUserImage.js'
import { PointerTracker } from '../interaction/PointerTracker.js'
import { LayeredSpatialScene } from '../layered/LayeredSpatialScene.js'
import { TexturedDepthMesh } from '../mesh/TexturedDepthMesh.js'
import { FpsMeter } from '../performance/FpsMeter.js'
import { getCapabilities } from '../performance/getCapabilities.js'
import { SpatialPointCloud } from '../pointcloud/SpatialPointCloud.js'
import { createRenderer } from '../renderer/createRenderer.js'
import { createScene } from '../scene/createScene.js'
import { createGui } from '../ui/createGui.js'
import { createStatusPanel } from '../ui/createStatusPanel.js'
import { animateValue } from '../utils/animateValue.js'
import { resizeRenderer } from '../utils/resizeRenderer.js'

export function createSpatialSceneApp({ root }) {
  const shell = document.createElement('main')
  shell.className = 'spatial-shell'

  const canvas = document.createElement('canvas')
  canvas.className = 'spatial-canvas'
  shell.append(canvas)

  const notice = document.createElement('aside')
  notice.className = 'notice'
  notice.textContent =
    'Layered Spatial Scene validation: independent floor, ceiling, shelving, counter, display, and background meshes use the same image with Depth Anything median depth per layer.'
  shell.append(notice)

  root.append(shell)

  const scene = createScene()
  const camera = createCamera()
  const renderer = createRenderer(canvas)
  const controls = createControls(camera, canvas)
  const pointer = new PointerTracker(canvas)
  const fpsMeter = new FpsMeter()
  const heuristicEstimator = new HeuristicDepthEstimator()
  const realEstimator = new DepthAnythingEstimator()
  const layeredScene = new LayeredSpatialScene(params)
  const depthMesh = new TexturedDepthMesh(params)
  const pointCloud = new SpatialPointCloud(params)
  let previousFrameTime = performance.now()
  const startedAt = previousFrameTime

  const state = {
    animationFrame: 0,
    currentSource: null,
    currentSampleId: params.sample,
    generationMs: 0,
    inferenceMs: 0,
    loading: false,
    cancelScatterAnimation: null
  }

  const statusPanel = createStatusPanel(shell, {
    onSampleChange: async (sampleId) => {
      params.sample = sampleId
      state.currentSampleId = sampleId
      await loadSample(sampleId)
    },
    onDepthModeChange: async (mode) => {
      params.depthMode = mode
      statusPanel.setDepthMode(mode)
      await regenerateCurrent()
    },
    onRenderModeChange: (mode) => {
      params.renderMode = mode
      statusPanel.setRenderMode(mode)
      applyRenderMode()
    },
    onUpload: async (file) => {
      await loadUploaded(file)
    },
    onGather: () => {
      gather()
    },
    onView: (view) => {
      setFixedView(view)
    },
    onScatter: (value) => {
      setScatter(value)
    },
    onRestore: () => {
      restore()
    }
  })

  const gui = createGui(params, {
    restore,
    reloadCurrent: async () => {
      statusPanel.setDepthMode(params.depthMode)
      await regenerateCurrent()
    },
    applyRenderMode: (mode) => {
      params.renderMode = mode
      statusPanel.setRenderMode(mode)
      applyRenderMode()
    },
    resetCamera
  })

  const capabilities = getCapabilities(renderer)
  statusPanel.update({
    modelStatus: 'starting',
    capability: `${capabilities.webgpu} / ${capabilities.graphics}`
  })

  async function start() {
    statusPanel.setDepthMode(params.depthMode)
    statusPanel.setRenderMode(params.renderMode)
    await loadSample(params.sample)
    animate()
    window.addEventListener('resize', onResize)
  }

  async function loadSample(sampleId) {
    const sampleMeta = sampleCatalog.find((item) => item.id === sampleId) || sampleCatalog[0]
    const sample = sampleMeta.imageUrl
      ? await loadImageSample(sampleMeta)
      : createSyntheticSampleImage(sampleId, qualityPresets[params.quality].maxSourceSize)
    state.currentSource = sample
    statusPanel.setSample(sampleId)
    await generatePointCloud(sample)
  }

  async function loadUploaded(file) {
    try {
      statusPanel.update({ modelStatus: 'loading local image' })
      const source = await loadUserImage(file)
      state.currentSource = source
      await generatePointCloud(source)
    } catch (error) {
      statusPanel.update({ modelStatus: error.message })
    }
  }

  async function regenerateCurrent() {
    if (state.loading) return
    if (state.currentSource?.id === 'uploaded-image') {
      await generatePointCloud(state.currentSource)
    } else {
      await loadSample(state.currentSampleId)
    }
  }

  async function generatePointCloud(source) {
    state.loading = true
    const preset = qualityPresets[params.quality]
    statusPanel.update({
      modelStatus:
        params.depthMode === 'real'
          ? 'loading real depth model'
          : 'generating browser-local heuristic depth',
      resolution: `${source.width} x ${source.height}`
    })

    await nextFrame()
    const activeEstimator = params.depthMode === 'real' ? realEstimator : heuristicEstimator
    const depthResult = await activeEstimator.estimate(source, {
      maxSourceSize: preset.maxSourceSize,
      onStatus: (modelStatus) => {
        statusPanel.update({ modelStatus })
      }
    })

    const createdAt = performance.now()
    const layeredGroup = layeredScene.create(depthResult)
    const mesh = depthMesh.create(depthResult)
    const points = pointCloud.create(depthResult, {
      targetPoints: preset.targetPoints
    })
    scene.add(layeredGroup)
    scene.add(mesh)
    scene.add(points)
    applyRenderMode()

    state.generationMs = performance.now() - createdAt
    state.inferenceMs = depthResult.generationMs
    params.scatter = 0

    statusPanel.update({
      modelStatus: depthResult.modelStatus,
      resolution: `${depthResult.width} x ${depthResult.height}`,
      pointCount: `${layeredScene.layerCount} layers / ${Math.round(layeredScene.triangleCount).toLocaleString()} layer tris`,
      generationTime: `${Math.round(state.inferenceMs + state.generationMs)} ms`
    })

    state.loading = false
  }

  function setScatter(target) {
    state.cancelScatterAnimation?.()
    state.cancelScatterAnimation = animateValue({
      from: params.scatter,
      to: target,
      duration: 1.2,
      onUpdate: (value) => {
        params.scatter = value
      }
    })
  }

  function gather() {
    state.cancelScatterAnimation?.()
    params.scatter = 0
    applyRenderMode()
  }

  function restore() {
    state.cancelScatterAnimation?.()
    state.cancelScatterAnimation = animateValue({
      from: params.scatter,
      to: 0,
      duration: params.restoreSeconds,
      onUpdate: (value) => {
        params.scatter = value
      },
      onComplete: () => {
        params.scatter = 0
      }
    })
  }

  function resetCamera() {
    setFixedView('front')
  }

  function setFixedView(view) {
    const angle =
      view === 'left'
        ? THREE.MathUtils.degToRad(-5)
        : view === 'right'
          ? THREE.MathUtils.degToRad(5)
          : 0
    const radius = view === 'dolly' ? 5.72 : 6.6
    camera.position.set(Math.sin(angle) * radius, 0.14, Math.cos(angle) * radius)
    controls.target.set(0, 0, 0)
    controls.update()
  }

  function applyRenderMode() {
    if (params.renderMode === 'layered') {
      layeredScene.setVisible(true)
      if (depthMesh.mesh) depthMesh.mesh.visible = false
      if (pointCloud.points) pointCloud.points.visible = false
      depthMesh.setOpacity(0)
      pointCloud.setOpacity(0)
      params.scatter = 0
      params.noiseStrength = 0
      params.localForceEnabled = false
      return
    }

    layeredScene.setVisible(false)

    if (params.renderMode === 'mesh') {
      if (depthMesh.mesh) depthMesh.mesh.visible = true
      if (pointCloud.points) pointCloud.points.visible = false
      depthMesh.setOpacity(1)
      pointCloud.setOpacity(0)
      return
    }

    if (params.renderMode === 'points') {
      if (depthMesh.mesh) depthMesh.mesh.visible = false
      if (pointCloud.points) pointCloud.points.visible = true
      depthMesh.setOpacity(0)
      pointCloud.setOpacity(1)
      return
    }

    if (depthMesh.mesh) depthMesh.mesh.visible = true
    if (pointCloud.points) pointCloud.points.visible = true
    depthMesh.setOpacity(1)
    pointCloud.setOpacity(smoothstep(0.08, 0.42, params.scatter))
  }

  function animate() {
    state.animationFrame = requestAnimationFrame(animate)
    const now = performance.now()
    const delta = Math.min(0.1, (now - previousFrameTime) / 1000)
    const elapsed = (now - startedAt) / 1000
    previousFrameTime = now

    const pointerUv = pointer.update(delta)
    pointCloud.setPointer(pointerUv)
    pointCloud.update(elapsed)
    depthMesh.update()
    layeredScene.update()
    applyRenderMode()
    gui.updateDisplay()

    controls.enableRotate = params.renderMode !== 'layered' && params.cameraParallax > 0
    controls.rotateSpeed = params.cameraParallax * 0.55
    controls.update()

    renderer.render(scene, camera)

    const fps = fpsMeter.update(delta)
    statusPanel.update({
      fps: `${Math.round(fps)}`
    })
  }

  function onResize() {
    resizeRenderer(renderer, camera)
  }

  function dispose() {
    cancelAnimationFrame(state.animationFrame)
    state.cancelScatterAnimation?.()
    window.removeEventListener('resize', onResize)
    gui.destroy()
    statusPanel.dispose()
    pointer.dispose()
    layeredScene.dispose()
    depthMesh.dispose()
    pointCloud.dispose()
    controls.dispose()
    renderer.dispose()
    shell.remove()
  }

  return {
    start,
    dispose
  }
}

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(resolve))
}

function smoothstep(edge0, edge1, value) {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}
