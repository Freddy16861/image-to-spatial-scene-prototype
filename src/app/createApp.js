import * as THREE from 'three'
import { ParallaxRig } from '../camera/ParallaxRig.js'
import { qualityPresets, settings } from '../config/settings.js'
import { DEPTH_MODELS, DepthAnythingEstimator } from '../depth/DepthAnythingEstimator.js'
import { analyzeAndConfigure, chooseInpainter, probeInputs } from '../depth/analyzeScene.js'
import { isLamaUnavailable, probeAcceleration } from '../inpaint/lama.js'
import { isMiganUnavailable } from '../inpaint/migan.js'
import { prepareDepth } from '../depth/prepareDepth.js'
import { HeuristicDepthEstimator } from '../depth/HeuristicDepthEstimator.js'
import { loadUserImage } from '../depth/loadUserImage.js'
import { FpsMeter } from '../performance/FpsMeter.js'
import { LdiScene } from '../scene/LdiScene.js'
import { SplatScene } from '../scene/SplatScene.js'
import { probeGpuService, requestSplat } from '../gpu/gpuService.js'
import { resizeImageToCanvas } from '../depth/resizeImageToCanvas.js'
import { createInterface, sampleTitle } from '../ui/createInterface.js'
import { t, text, tOr } from '../i18n/index.js'
import { downloadBlob, extensionFor, isSupported as canRecord, recordLoop } from '../export/recordLoop.js'
import { CAMERA_PATHS, DEFAULT_CAMERA_PATH, isPresetPath } from '../config/cameraPaths.js'

// No sample is auto-loaded: the pipeline only runs on an image the user chose,
// either an upload or one of the home page samples (src/config/samples.js).

// How often the sidebar re-checks the GPU service. Cheap (one small GET), and
// it is how "预热中" turns into "就绪" without a reload.
const GPU_POLL_MS = 8000

const MOTION_AND_DEBUG_KEYS = new Set([
  'motionMode',
  'motionAmount',
  'motionSpeed',
  'perspective',
  'backgroundOnly',
  'showDepth',
  'showCutMask',
  'loopSeconds',
  'exportFormat',
  'renderEngine'
])

export function createApp({ root }) {
  const ui = createInterface(root, settings, {
    onFile: (file) => loadFile(file),
    onSample: (sample) => loadSample(sample),
    onLayout: () => resize(),
    onRecenter: () => rig.reset(),
    onScreenshot: () => saveScreenshot(),
    onExportFixture: () => exportFixture(),
    onRecord: () => exportLoop(),
    onRestoreAuto: () => {
      state.autoConfigure = true
      ui.setAutoState(true)
      if (state.raw) adopt(state.raw, state.depthLabel)
    },
    onSettingChange: (key, value, cost) => applySetting(key, value, cost)
  })

  const renderer = new THREE.WebGLRenderer({
    canvas: ui.canvas,
    antialias: true,
    preserveDrawingBuffer: true, // needed for the diagnostic PNG export
    powerPreference: 'high-performance'
  })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  renderer.outputColorSpace = THREE.SRGBColorSpace
  // No tone mapping: at rest the render must be the photograph, not a graded
  // version of it.
  renderer.toneMapping = THREE.NoToneMapping
  // Same as --stage in styles.css, so any sliver the camera reveals past the
  // photo reads as the letterbox, not as a black hole.
  renderer.setClearColor(0xe9edf0, 1)

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(46, 1, 0.05, 40)
  const rig = new ParallaxRig(camera, ui.canvas)
  const ldi = new LdiScene()
  // Main path when the local GPU service is up: SHARP 3D Gaussians, rendered
  // by Spark in the same world, camera and render loop as the LDI.
  const splat = new SplatScene(renderer)
  const fpsMeter = new FpsMeter()

  const heuristicEstimator = new HeuristicDepthEstimator()
  const realEstimator = new DepthAnythingEstimator()

  scene.add(ldi.group)
  scene.add(splat.group)

  const state = {
    frame: 0,
    source: null,
    raw: null,
    depthLabel: '—',
    inferenceMs: 0,
    generation: 0,
    bake: 0,
    stats: null,
    recording: false,
    // Every parameter is derived from the depth map until the user touches a
    // slider; from then on their values win until they press 恢复自动.
    autoConfigure: true,
    analysis: null,
    previewOnly: false,
    // Assume no GPU until proven otherwise: guessing "accelerated" and being
    // wrong costs minutes, guessing "slow" and being wrong costs a slightly
    // more conservative inpainter choice.
    accelerated: false,
    // Which representation is on screen: 'ldi' or 'sharp'. `fallbackReason`
    // says why a requested SHARP run ended up on LDI — it is shown, always.
    engine: 'ldi',
    fallbackReason: null,
    // The source that fell back only because the GPU service was not up yet
    // (it starts in the background and loads torch for up to a minute after a
    // reboot). The status poll redoes it with SHARP once the service answers.
    awaitingGpu: null,
    gpu: { available: false, reason: () => t('err.gpuUnchecked') },
    // This session's results, for the home page.
    processStartedAt: 0,
    recents: new Set(),
    readyTimes: [],
    lastTime: performance.now()
  }

  probeAcceleration().then((accelerated) => {
    state.accelerated = accelerated
    console.log(`[gpu] WebGPU 加速：${accelerated ? '可用' : '不可用（LaMa 将走 wasm，约 75s/层）'}`)
  })

  if (!canRecord()) {
    ui.disableRecording()
  }

  function preset() {
    return qualityPresets[settings.quality] ?? qualityPresets.medium
  }

  async function loadFile(file) {
    try {
      const source = await loadUserImage(file)
      await process(source)
    } catch (error) {
      ui.setBusy(() => t('busy.cantReadImage'), error.message)
      setTimeout(() => ui.setBusy(null), 2400)
    }
  }

  async function loadSample(sample) {
    try {
      const source = await loadImageUrl(`/samples/${sample.file}`, () => sampleTitle(sample))
      await process(source)
    } catch (error) {
      ui.setBusy(() => t('busy.cantLoadSample'), error.message)
      setTimeout(() => ui.setBusy(null), 2400)
    }
  }

  async function refreshGpuStatus() {
    if (settings.renderEngine === 'ldi') {
      ui.setGpuStatus({ state: 'down', detail: () => t('gpuDetail.ldiChosen') })
      return
    }
    const gpu = await probeGpuService()
    const warmup = gpu.warmup?.state
    if (gpu.available && state.awaitingGpu && state.awaitingGpu === state.source) {
      const source = state.awaitingGpu
      state.awaitingGpu = null
      process(source)
    }
    if (!gpu.available) {
      ui.setGpuStatus({ state: 'down', gpu: gpu.gpu, detail: gpu.reason })
    } else if (warmup && warmup !== 'ready' && warmup !== 'failed') {
      ui.setGpuStatus({ state: 'warming', gpu: gpu.gpu, detail: () => t('gpuDetail.warming') })
    } else {
      ui.setGpuStatus({ state: 'ready', gpu: gpu.gpu, detail: () => t('gpuDetail.ready', { gpu: gpu.gpu }) })
    }
  }

  // Called once per photo, when it first becomes interactive with its real
  // representation — not for the instant preview.
  function recordResult(source, engine) {
    const seconds = (performance.now() - state.processStartedAt) / 1000
    state.readyTimes.push(seconds)
    const averageSeconds = state.readyTimes.reduce((a, b) => a + b, 0) / state.readyTimes.length
    ui.setSessionStats({ count: state.readyTimes.length, averageSeconds })
    if (state.recents.has(source)) return
    state.recents.add(source)
    ui.addRecent({
      thumbnail: thumbnailOf(source.image),
      label: source.label,
      engine,
      seconds,
      onOpen: () => process(source)
    })
  }

  // Load order:
  //   1. heuristic LDI preview (~100ms) so something spatial is on screen at once
  //   2. SHARP on the local GPU service, if it is up and not switched off
  //   3. otherwise, or if SHARP fails, the in-browser Depth Anything LDI
  // A fallback is never silent: the reason goes to the status line and HUD.
  async function process(source) {
    const generation = ++state.generation
    state.source = source
    state.fallbackReason = null
    state.awaitingGpu = null
    state.processStartedAt = performance.now()
    splat.clear()
    setEngine('ldi')
    ui.setTitle(source.label ?? (() => t('viewer.title')))
    ui.hideDropzone()
    ui.setMotionBarVisible(true)

    const { maxSourceSize } = preset()
    const wantSharp = settings.renderEngine !== 'ldi'
    // Probe BEFORE the preview: the heuristic estimate blocks the main thread
    // for seconds on a large photo, and a probe left in flight across it was
    // judged timed out — a healthy service, reported as unresponsive, and the
    // photo silently went to LDI. Locally the probe answers in milliseconds.
    const gpuProbe = wantSharp ? await probeGpuService({ timeoutMs: 10000 }) : null
    if (generation !== state.generation) return

    const warm = realEstimator.isWarm(settings.depthModel)
    if (settings.instantPreview && (wantSharp || !warm)) {
      ui.setBusy(() => t('busy.preview'), () => t('busy.previewDetail'))
      const preview = await heuristicEstimator.estimate(source, { maxSourceSize })
      if (generation !== state.generation) return
      // Preview only. The real result replaces this within seconds, so
      // baking the expensive inpainter here is pure waste — it burned ~300s of
      // LaMa on a result that was about to be thrown away.
      adopt(preview, () => t('depth.heuristicPreview'), { preview: true })
    }

    if (wantSharp) {
      state.gpu = gpuProbe
      if (state.gpu.available) {
        try {
          await runSharp(source, generation, maxSourceSize)
          return
        } catch (error) {
          if (generation !== state.generation) return
          state.fallbackReason = error.message
          console.warn('[sharp] 失败，回退 LDI：', error)
        }
      } else {
        state.fallbackReason = state.gpu.reason
        state.awaitingGpu = source
      }
      console.warn(`[engine] 使用 LDI 回退：${text(state.fallbackReason)}`)
    }

    await runLdi(source, generation, maxSourceSize, warm)
  }

  async function runSharp(source, generation, maxSourceSize) {
    ui.setBusy(() => t('busy.sharp'), () => t('busy.sharpDetail', { gpu: state.gpu.gpu ?? '' }))
    const { canvas } = resizeImageToCanvas(source.image, maxSourceSize)
    const { bytes, info } = await requestSplat(canvas, { onStatus: (detail) => ui.setBusyDetail(detail) })
    if (generation !== state.generation) return
    ui.setBusy(() => t('busy.loadSplat'), () => `${t('fmt.gaussians', { count: info.count })} · ${(info.bytes / 1048576).toFixed(0)}MB`)
    await splat.load(bytes, info)
    if (generation !== state.generation) {
      splat.clear()
      return
    }

    // SHARP was predicted with this FOV; rendering at any other value would
    // zoom the reconstruction off the photograph at rest.
    settings.perspective = info.fovYDegrees
    ui.syncControls(settings)
    setEngine('sharp')
    syncProjection()
    publishSplatHud()
    ui.setStatus(() => t('status.sharp', { label: text(state.source?.label) }))
    ui.setBusy(null)
    recordResult(source, 'SHARP')
  }

  async function runLdi(source, generation, maxSourceSize, warm) {
    const approxMb = DEPTH_MODELS[settings.depthModel].approxMb
    ui.setBusy(
      () => t('busy.depth'),
      () => (warm ? t('busy.depthWarm') : t('busy.depthDownload', { mb: approxMb }))
    )

    try {
      const real = await realEstimator.estimate(source, {
        maxSourceSize,
        model: settings.depthModel,
        onStatus: (update) => ui.setBusyDetail(update)
      })
      if (generation !== state.generation) return

      // Never let a fallback pass for the selected model. The ⚠ label flows
      // into the HUD and the status line so a downgraded run is unmistakable.
      const label = real.fallbackReason
        ? () => t('depth.fallbackLabel', { status: real.modelStatus, model: DEPTH_MODELS[real.requestedModel].label })
        : real.modelStatus
      adopt(real, label)
      recordResult(source, 'LDI')
    } catch (error) {
      if (generation !== state.generation) return
      if (!state.raw) {
        const fallback = await heuristicEstimator.estimate(source, { maxSourceSize })
        adopt(fallback, () => t('depth.heuristicFailed'))
      }
      ui.setStatus(() => t('status.modelUnavailable', { error: error.message }))
    } finally {
      if (generation === state.generation) ui.setBusy(null)
    }
  }

  function setEngine(engine) {
    state.engine = engine
    ldi.group.visible = engine === 'ldi'
    splat.group.visible = engine === 'sharp'
  }

  function sceneMetrics() {
    // The LDI's hole/cut statistics scale the motion down on risky scenes.
    // They describe the LDI, not the splat, so SHARP gets the plain headroom.
    return state.engine === 'sharp'
      ? { width: splat.info?.width, height: splat.info?.height }
      : { stats: state.stats, width: state.raw?.width, height: state.raw?.height }
  }

  function adopt(raw, label, { preview = false } = {}) {
    state.raw = raw
    state.depthLabel = label
    state.inferenceMs = raw.generationMs
    state.previewOnly = preview

    // Auto-configure from the depth map unless the user has taken manual
    // control. Sliders exist to override, not to be required.
    if (state.autoConfigure) {
      // Probe at half resolution. This conditioned map is measured and then
      // discarded — the real one is rebuilt below with the parameters chosen
      // here — and every statistic involved is scale free. See probeInputs().
      const probe = probeInputs(raw.depth, raw.imageData.data, raw.width, raw.height)
      const disparity = prepareDepth(probe.depth, probe.width, probe.height, {
        smooth: settings.depthSmooth,
        filter: settings.depthFilter,
        rgba: probe.rgba
      })
      const analysis = analyzeAndConfigure(disparity, probe.width, probe.height)
      Object.assign(settings, analysis.settings)
      state.analysis = analysis
      ui.syncControls(settings)
      console.groupCollapsed('[auto] 自动参数决策')
      for (const [key, why] of Object.entries(analysis.reasons)) console.log(`${key}: ${why}`)
      console.groupEnd()
    }

    rebuild()
  }

  function rebuild() {
    if (!state.raw) return
    const stats = ldi.build(state.raw, settings, preset())

    // The inpainter can only be chosen once the hole masks exist.
    if (state.autoConfigure && ldi.baked) {
      const pick = chooseInpainter(ldi.baked.layers, state.raw.width, state.raw.height, {
        accelerated: state.accelerated,
        lamaUnavailable: isLamaUnavailable(),
        miganUnavailable: isMiganUnavailable()
      })
      settings.inpainter = pick.value
      state.analysis = { ...(state.analysis ?? {}), reasons: { ...(state.analysis?.reasons ?? {}), inpainter: pick.why } }
      ui.syncControls(settings)
      console.log(`[auto] inpainter: ${pick.why}`)
    }

    state.stats = stats
    if (state.engine === 'sharp') {
      // The LDI is only a hidden fallback here; do not let it take the HUD.
      syncProjection()
      return
    }
    syncProjection()
    const { depthLabel, source, fallbackReason } = state
    ui.setStatus(
      () =>
        `${text(depthLabel)} · ${text(source?.label)}` +
        (fallbackReason ? t('status.noSharp', { reason: text(fallbackReason) }) : '')
    )
    publishHud(stats)
    // The push-fill preview textures are already in place; a throwaway depth
    // map does not earn a bake.
    if (!state.previewOnly) scheduleInpaint()
  }

  function publishHud(stats) {
    state.stats = stats
    const requested = stats.inpainterRequested && stats.inpainterRequested !== stats.inpainter
      ? `${stats.inpainterRequested} -> `
      : ''
    const provider = stats.executionProvider ? ` / ${stats.executionProvider}` : ''
    const fillValue =
      `${requested}${stats.inpainter}${provider}${stats.inpaintMs ? ` ${Math.round(stats.inpaintMs)}ms` : ''}` +
      (stats.inpaintError ? ' ⚠' : '')
    stats = { ...stats, inpainter: fillValue, inpaintMs: 0, inpaintError: null }
    const { depthLabel, raw, fallbackReason } = state
    ui.setHud(fallbackReason ? 'fallback' : 'ldi', () => [
      { engine: true, value: fallbackReason ? t('hud.ldiFallback') : t('hud.ldiBrowser') },
      { label: t('hud.depth'), value: text(depthLabel) },
      { label: t('hud.resolution'), value: `${raw.width}×${raw.height}` },
      {
        label: t('hud.layers'),
        value: t('hud.layersValue', { n: stats.layerCount, bands: stats.fillRadii.filter(Boolean).join('/') })
      },
      { label: t('hud.triangles'), value: `${Math.round(stats.triangles / 1000)}k` },
      { label: t('hud.cut'), value: t('hud.cutValue', { dropped: stats.dropped, feathered: stats.boundary ?? 0 }) },
      { label: t('hud.stretch'), value: `${stats.stretched}` },
      {
        // NEVER hardcode a tier name here. `stats.inpainter` is set by
        // bakeInpainting from what actually ran; this line previously said
        // "降级 bfs" whenever anything failed, which reported a BFS fallback
        // while PatchMatch was in fact doing the work. Third time this class of
        // bug shipped — the rule is now: display the value, annotate the error.
        label: t('hud.fill'),
        value:
          `${stats.inpainter}${stats.inpaintMs ? ` ${Math.round(stats.inpaintMs)}ms` : ''}` +
          (stats.inpaintError ? ' ⚠' : '')
      },
      { label: t('hud.rebuild'), value: `${Math.round(stats.buildMs)} ms` },
      { label: 'FPS', value: '—', fps: true }
    ])
  }

  function publishSplatHud() {
    const info = splat.info
    const transferMs = Math.max(0, info.roundTripMs - (info.seconds + info.fovSeconds) * 1000)
    const clamped = info.fovEstimated && Math.abs(info.fovEstimated - info.fovYDegrees) > 0.01
    const gpu = state.gpu.gpu
    ui.setHud('sharp', () => [
      { engine: true, value: t('hud.sharp') },
      { label: 'GPU', value: gpu ?? '—' },
      { label: t('hud.resolution'), value: `${info.width}×${info.height}` },
      {
        label: t('hud.gaussians'),
        value: `${t('fmt.gaussians', { count: info.count })} · ${(info.bytes / 1048576).toFixed(0)}MB`
      },
      {
        label: 'FOV',
        value: clamped
          ? t('hud.fovClamped', { fov: info.fovYDegrees, estimated: info.fovEstimated })
          : `${info.fovYDegrees}° (${info.fovSource})`
      },
      {
        label: t('hud.inference'),
        value: t('hud.inferenceValue', { sharp: info.seconds, fov: info.fovSeconds, transfer: Math.round(transferMs) })
      },
      { label: 'FPS', value: '—', fps: true }
    ])
  }

  // Inpainting is baked once per build, off the critical path. A newer build
  // invalidates an in-flight bake via the generation token.
  function scheduleInpaint() {
    const generation = state.generation
    const bakeId = ++state.bake

    ldi
      .bakeInpainting(settings, {
        isCurrent: () => generation === state.generation && bakeId === state.bake,
        onProgress: (update) => {
          if (update?.error) {
            ui.setStatus(() => t('status.fillFailed', { error: update.error }))
            return
          }
          ui.setBusy(() => t('busy.fill'), update?.text ?? (() => t('busy.layer', { n: update?.layer ?? '' })))
          if (typeof update?.progress === 'number') {
            ui.setBusyDetail({ text: update.text ?? (() => t('busy.bake')), progress: update.progress })
          }
        }
      })
      .then((stats) => {
        if (generation !== state.generation || bakeId !== state.bake) return
        ui.setBusy(null)
        if (state.engine !== 'ldi') return
        publishHud(stats)
        if (stats.inpaintError) {
          ui.setStatus(() => t('status.inpaintDowngrade', { error: stats.inpaintError }))
        }
      })
      .catch((error) => {
        ui.setBusy(null)
        ui.setStatus(() => t('status.fillFailed', { error: error.message }))
      })
  }

  function syncProjection() {
    fitCanvas()
    ui.setLegendVisible(Boolean(settings.showCutMask))
    const projection = state.engine === 'sharp' ? splat.apply(settings) : ldi.apply(settings)
    if (!projection) return
    rig.setProjection(projection)
    rig.fit(sizeAspect(), settings.frameZoom)
    if (state.engine === 'sharp') splat.fitCamera(camera)
  }

  // The canvas is drawn with preserveDrawingBuffer off, so grab it straight
  // after a render rather than on the next tick.
  function saveScreenshot() {
    renderer.render(scene, camera)
    ui.canvas.toBlob((blob) => {
      if (!blob) return
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      const tag = settings.showCutMask ? 'cutmask' : 'render'
      link.href = url
      link.download = `fredepth-${tag}-${Date.now()}.png`
      link.click()
      URL.revokeObjectURL(url)
    }, 'image/png')
  }

  // Exports everything verification/visual-regression.mjs needs to reproduce
  // this exact image offline: the working-resolution photograph and the RAW
  // depth the model produced, before any conditioning.
  //
  // The raw depth is the point. Caching it turns a real photograph into a
  // fixture the regression suite can replay without downloading a 100MB model,
  // and — more importantly — pins the model's answer so that a pipeline change
  // is measured against a fixed input instead of a moving one.
  //
  // Three files, because the browser cannot write a directory: drop them into
  // verification/fixtures/<name>/ and the suite picks them up.
  function exportFixture() {
    if (!state.raw) {
      ui.setStatus(() => t('status.uploadFirst'))
      return
    }
    const { width, height, imageData, depth } = state.raw
    if (!depth) {
      ui.setStatus(() => t('status.noRawDepth'))
      return
    }

    const stamp = Date.now()
    const download = (blob, filename) => {
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      link.click()
      URL.revokeObjectURL(url)
    }

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    canvas.getContext('2d').putImageData(imageData, 0, 0)
    canvas.toBlob((blob) => blob && download(blob, `photo-${stamp}.png`), 'image/png')

    download(new Blob([Float32Array.from(depth).buffer]), `depth-${stamp}.f32`)
    download(
      new Blob([
        JSON.stringify(
          {
            width,
            height,
            note: '',
            capturedWith: `${text(state.depthLabel) || 'unknown depth source'} @ ${new Date().toISOString()}`
          },
          null,
          2
        )
      ]),
      `meta-${stamp}.json`
    )

    ui.setStatus(() => t('status.fixtureExported', { stamp }))
  }

  // Debug views that repaint the whole frame cannot be combined — enabling one
  // silently turns the others into noise. Turning the others off is clearer
  // than letting the user produce an unreadable screenshot.
  const EXCLUSIVE_VIEWS = ['showDepth', 'showLayers', 'showCutMask', 'backgroundOnly']

  function applySetting(key, value, cost) {
    settings[key] = value
    if (key === 'renderEngine') refreshGpuStatus()

    if (value === true && EXCLUSIVE_VIEWS.includes(key)) {
      for (const other of EXCLUSIVE_VIEWS) {
        if (other !== key) settings[other] = false
      }
      ui.syncControls(settings)
      if (state.engine === 'sharp') ui.setStatus(() => t('status.debugLdiOnly'))
    }

    if (key === 'inpainter' && value === 'auto') {
      state.autoConfigure = true
      ui.setAutoState(true)
      rebuild()
      return
    }

    // Touching any pipeline slider hands control to the user. Motion and
    // debug toggles do not count — they do not affect the derivation.
    if (!MOTION_AND_DEBUG_KEYS.has(key) && state.autoConfigure) {
      state.autoConfigure = false
      ui.setAutoState(false)
    }

    if (cost === 'reload') {
      if (state.source) process(state.source)
      return
    }
    if (cost === 'rebuild') {
      rebuild()
      return
    }
    if (cost === 'inpaint') {
      // Geometry and masks are unchanged; only re-bake the textures.
      scheduleInpaint()
      return
    }
    syncProjection()
  }

  // The canvas takes the PHOTO's aspect, letterboxed inside the 16:9 stage.
  //
  // It used to fill the stage, so a portrait photo was framed with a wide
  // camera: everything left and right of the photograph was on screen — the
  // LDI's clamped edge texels as stretched stripes, SHARP's missing data as
  // ragged black — and the exported loop recorded all of it.
  function contentAspect() {
    if (state.engine === 'sharp' && splat.info) return splat.info.width / splat.info.height
    if (state.raw) return state.raw.width / state.raw.height
    return null
  }

  function sizeAspect() {
    const rect = ui.stageFrame.getBoundingClientRect()
    return contentAspect() ?? Math.max(0.1, rect.width / Math.max(1, rect.height))
  }

  function fitCanvas() {
    const rect = ui.stageFrame.getBoundingClientRect()
    const aspect = sizeAspect()
    let width = rect.width
    let height = width / aspect
    if (height > rect.height) {
      height = rect.height
      width = height * aspect
    }
    width = Math.max(1, Math.floor(width))
    height = Math.max(1, Math.floor(height))
    if (ui.canvas.style.width !== `${width}px` || ui.canvas.style.height !== `${height}px`) {
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
      renderer.setSize(width, height, false)
      ui.canvas.style.width = `${width}px`
      ui.canvas.style.height = `${height}px`
    }
  }

  function resize() {
    syncProjection()
  }

  // Source-photo resolution, long edge capped at 2560 (safe for hardware
  // H.264), both sides even as video encoders require.
  function exportResolution() {
    const aspect = sizeAspect()
    const source = state.raw ?? splat.info
    const sourceLong = source ? Math.max(source.width, source.height) : 1920
    const long = Math.min(2560, Math.max(1280, sourceLong))
    const even = (value) => Math.max(2, Math.round(value / 2) * 2)
    return aspect >= 1
      ? { width: even(long), height: even(long / aspect) }
      : { width: even(long * aspect), height: even(long) }
  }

  // Records exactly one period of the current preset path, so the first and
  // last frames join without a cut. Manual modes have no period, so the export
  // falls back to the default cinematic dolly path rather than recording a still.
  async function exportLoop() {
    if (state.recording) return
    state.recording = true
    ui.setRecording(true)

    const path = isPresetPath(settings.motionMode) ? settings.motionMode : DEFAULT_CAMERA_PATH
    const previousMode = settings.motionMode
    settings.motionMode = path

    // The on-screen canvas is only as big as the stage, so a recording of it is
    // visibly softer than the photo. Render the take at the source resolution
    // instead (long edge capped for the video encoder), then put the canvas back.
    const cssWidth = parseInt(ui.canvas.style.width, 10) || ui.canvas.clientWidth
    const cssHeight = parseInt(ui.canvas.style.height, 10) || ui.canvas.clientHeight
    const exportSize = exportResolution()
    renderer.setPixelRatio(1)
    renderer.setSize(exportSize.width, exportSize.height, false)
    ui.canvas.style.width = `${cssWidth}px`
    ui.canvas.style.height = `${cssHeight}px`
    const fps = 30
    // ~0.2 bits per pixel per frame, i.e. the old 12 Mbps at 1080p30.
    const bitrate = Math.round(Math.min(40e6, Math.max(8e6, exportSize.width * exportSize.height * fps * 0.2)))

    try {
      const { blob, mimeType, totalFrames } = await recordLoop({
        canvas: ui.canvas,
        fps,
        bitrate,
        format: settings.exportFormat,
        seconds: settings.loopSeconds,
        renderFrame: async (phase) => {
          rig.setPhase(phase, settings, sceneMetrics())
          renderer.render(scene, camera)
          if (state.engine === 'sharp') {
            // Spark sorts splats asynchronously. Without waiting, each frame
            // would be drawn with the depth order of the previous pose.
            await splat.waitForSort()
            renderer.render(scene, camera)
          }
        },
        onProgress: ({ progress }) => {
          const seconds = settings.loopSeconds
          ui.setBusy(() => t('busy.record'), () => `${tOr(`path.${path}`, CAMERA_PATHS[path].label)} · ${seconds}s`)
          ui.setBusyDetail({ text: () => t('busy.recordFrames'), progress })
        }
      })

      downloadBlob(blob, `fredepth-loop-${path}-${settings.loopSeconds}s-${Date.now()}.${extensionFor(mimeType)}`)
      const mb = (blob.size / 1048576).toFixed(1)
      ui.setStatus(() => t('status.exported', { frames: totalFrames, fps, mb }))
    } catch (error) {
      ui.setStatus(() => t('status.recordFailed', { error: error.message }))
    } finally {
      settings.motionMode = previousMode
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
      renderer.setSize(cssWidth, cssHeight, false)
      ui.canvas.style.width = `${cssWidth}px`
      ui.canvas.style.height = `${cssHeight}px`
      state.recording = false
      ui.setRecording(false)
      ui.setBusy(null)
    }
  }

  let hudCounter = 0
  function animate() {
    state.frame = requestAnimationFrame(animate)

    const now = performance.now()
    const delta = Math.min(0.05, (now - state.lastTime) / 1000)
    state.lastTime = now

    // While recording, the exporter owns the camera and the render loop.
    if (state.recording) return

    rig.update(delta, settings, sceneMetrics())
    renderer.render(scene, camera)

    const fps = fpsMeter.update(delta)
    if (++hudCounter % 30 === 0) ui.setFps(Math.round(fps))
  }

  async function start() {
    resize()
    window.addEventListener('resize', resize)
    ui.setAutoState(true)
    // The motion bar has nothing to drive until an image is loaded.
    ui.setMotionBarVisible(false)
    animate()
    ui.setStatus(() => t('status.waiting'))
    refreshGpuStatus()
    state.gpuTimer = setInterval(refreshGpuStatus, GPU_POLL_MS)
  }

  function dispose() {
    cancelAnimationFrame(state.frame)
    clearInterval(state.gpuTimer)
    window.removeEventListener('resize', resize)
    rig.dispose()
    ldi.dispose()
    splat.dispose()
    renderer.dispose()
  }

  return { start, dispose }
}

function thumbnailOf(image) {
  const canvas = document.createElement('canvas')
  const scale = 160 / Math.max(image.naturalWidth || image.width, image.naturalHeight || image.height)
  canvas.width = Math.max(1, Math.round((image.naturalWidth || image.width) * scale))
  canvas.height = Math.max(1, Math.round((image.naturalHeight || image.height) * scale))
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.8)
}

function loadImageUrl(url, label) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.onload = () =>
      resolve({
        image,
        label,
        width: image.naturalWidth,
        height: image.naturalHeight,
        depthPreset: 'uploaded'
      })
    image.onerror = () => reject(new Error(t('err.loadUrl', { url })))
    image.src = url
  })
}
