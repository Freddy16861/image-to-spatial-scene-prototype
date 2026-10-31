// LDI vs SHARP, side by side, under ONE camera.
//
//   npm run dev  ->  http://127.0.0.1:5180/compare.html?photo=cat&depth=web-base-q4f16
//
// Left: the production LDI pipeline (auto-configure, N layers, PatchMatch
// bake), exactly as the app builds it, from a cached fixture depth map.
// Right: the SHARP 3D Gaussian splat of the same photograph
// (depth-service/export_splats.py), rendered by Spark.
//
// Fairness rules, each one load-bearing:
//
// 1. One camera. ParallaxRig drives a single PerspectiveCamera and both
//    renderers draw with it, so every frame is the same pose, FOV and aspect.
// 2. One field of view. SHARP was predicted with the MoGe-2 FOV clamped to
//    [FOV_MIN, FOV_MAX]; the LDI unprojects with that same `perspective`. At
//    the reference pose both must therefore reproduce the photograph.
// 3. One scale anchor. The LDI world is unitless: its nearest surface sits at
//    zNear. SHARP is metric. The splat is scaled uniformly about the camera so
//    its near surface (1st percentile depth of opaque gaussians) also sits at
//    zNear. Uniform scaling about the projection centre leaves the reference
//    view unchanged, and the camera paths are defined relative to zNear, so the
//    foreground moves the same on both sides. What differs is everything the
//    methods disagree on: background parallax, and what appears in the gaps.

import * as THREE from 'three'
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark'
import { ParallaxRig } from '../camera/ParallaxRig.js'
import { CAMERA_PATHS, PATH_IDS, DEFAULT_CAMERA_PATH } from '../config/cameraPaths.js'
import { DOLLY_LIMIT, MAX_EXCURSION } from '../config/parallaxBudget.js'
import { settings as appSettings, qualityPresets } from '../config/settings.js'
import { analyzeAndConfigure, probeInputs } from '../depth/analyzeScene.js'
import { prepareDepth } from '../depth/prepareDepth.js'
import { LdiScene } from '../scene/LdiScene.js'
import { applyTranslations, createLanguageSelect, onLanguageChange, t, text, tOr } from '../i18n/index.js'
import '../styles.css'
import './compare.css'

const PIVOT_BLEND = 0.42 // must match ParallaxRig.place()
const CLEAR = 0xe9edf0 // = --stage, so the canvas reads as part of the light theme

const splatInfo = import.meta.glob('/verification/splats/*.json', { eager: true, import: 'default' })
const fixtureMeta = import.meta.glob('/verification/fixtures/*/meta.json', { eager: true, import: 'default' })

const $ = (selector) => document.querySelector(selector)
const ui = {
  photo: $('[data-photo]'),
  depth: $('[data-depth]'),
  path: $('[data-path]'),
  play: $('[data-play]'),
  phase: $('[data-phase]'),
  amp: $('[data-amp]'),
  ampValue: $('[data-amp-value]'),
  safe: $('[data-safe]'),
  status: $('[data-status]'),
  ldiCanvas: $('[data-ldi]'),
  splatCanvas: $('[data-splat]'),
  ldiCaption: $('[data-ldi-caption]'),
  splatCaption: $('[data-splat-caption]')
}

// Text shown in the status line and pane captions, as thunks so a language
// switch can re-render them; see renderText().
const captions = { status: () => t('cmp.loading'), ldi: 'LDI', splat: 'SHARP' }
function renderText() {
  ui.status.textContent = text(captions.status)
  ui.ldiCaption.textContent = text(captions.ldi)
  ui.splatCaption.textContent = text(captions.splat)
  ui.play.textContent = t(state.playing ? 'cmp.pause' : 'cmp.play')
  for (const option of ui.path.options) option.textContent = tOr(`path.${option.value}`, CAMERA_PATHS[option.value]?.label ?? option.value)
}

const photos = Object.values(splatInfo)
  .map((info) => info.slug)
  .sort()

const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 40)
const rig = new ParallaxRig(camera, ui.ldiCanvas)

function makeRenderer(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.NoToneMapping
  renderer.setClearColor(CLEAR, 1)
  return renderer
}

const ldiRenderer = makeRenderer(ui.ldiCanvas)
const splatRenderer = makeRenderer(ui.splatCanvas)
const ldiScene = new THREE.Scene()
const splatScene = new THREE.Scene()
const ldi = new LdiScene()
ldiScene.add(ldi.group)
splatScene.add(new SparkRenderer({ renderer: splatRenderer }))

const state = {
  settings: { ...appSettings },
  projection: null,
  photo: null,
  aspect: 1,
  splat: null,
  playing: true,
  amp: 1,
  view: null, // static regression view id, or null for the camera path
  far: 40,
  loadToken: 0,
  metrics: null
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------
const params = new URLSearchParams(location.search)

for (const slug of photos) ui.photo.add(new Option(slug, slug))
for (const id of PATH_IDS) ui.path.add(new Option(id, id))
ui.photo.value = photos.includes(params.get('photo')) ? params.get('photo') : photos[0]
ui.path.value = PATH_IDS.includes(params.get('path')) ? params.get('path') : DEFAULT_CAMERA_PATH

function depthVariants(slug) {
  const meta = fixtureMeta[`/verification/fixtures/${slug}/meta.json`]
  return Object.keys(meta?.depth ?? {})
}

function fillDepthOptions(preferred) {
  const variants = depthVariants(ui.photo.value)
  ui.depth.replaceChildren(...variants.map((v) => new Option(v, v)))
  ui.depth.value = variants.includes(preferred) ? preferred : variants.includes('web-base-q4f16') ? 'web-base-q4f16' : variants[0]
}
fillDepthOptions(params.get('depth'))

ui.photo.addEventListener('change', () => {
  fillDepthOptions(ui.depth.value)
  load()
})
ui.depth.addEventListener('change', () => load())
ui.path.addEventListener('change', () => {
  state.settings.motionMode = ui.path.value
  rig.needsSnap = true
})
ui.play.addEventListener('click', () => setPlaying(!state.playing))
ui.phase.addEventListener('input', () => {
  setPlaying(false)
  state.view = null
  rig.setPhase(Number(ui.phase.value), state.settings, state.metrics)
})
ui.amp.addEventListener('input', () => {
  state.amp = Number(ui.amp.value)
  ui.ampValue.textContent = `${state.amp}×`
})
ui.safe.addEventListener('change', () => {
  state.settings.safeMotion = ui.safe.checked
})
for (const button of document.querySelectorAll('[data-view]')) {
  button.addEventListener('click', () => {
    state.view = button.dataset.view || null
    if (state.view) setPlaying(false)
    else setPlaying(true)
  })
}
addEventListener('keydown', (event) => {
  if (event.target instanceof HTMLSelectElement) return
  if (event.key === ' ') {
    event.preventDefault()
    setPlaying(!state.playing)
  }
  const views = ['reference', 'left', 'right', 'up', 'dolly']
  const n = Number(event.key)
  if (n >= 1 && n <= views.length) {
    state.view = views[n - 1]
    setPlaying(false)
  }
  if (event.key === '0') {
    state.view = null
    setPlaying(true)
  }
})

function setPlaying(playing) {
  state.playing = playing
  ui.play.textContent = t(playing ? 'cmp.pause' : 'cmp.play')
}

document.querySelector('[data-topbar-end]').prepend(createLanguageSelect())
applyTranslations(document)
renderText()
onLanguageChange(renderText)

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------
async function loadPhoto(slug) {
  const image = new Image()
  image.src = `/verification/fixtures/${slug}/photo.png`
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(image, 0, 0)
  return ctx.getImageData(0, 0, canvas.width, canvas.height)
}

async function load() {
  const token = ++state.loadToken
  const slug = ui.photo.value
  const variant = ui.depth.value
  const info = splatInfo[`/verification/splats/${slug}.json`]
  history.replaceState(null, '', `?photo=${slug}&depth=${variant}&path=${ui.path.value}`)
  captions.status = () => t('cmp.loadingSlug', { slug })
  renderText()

  const [imageData, depthBuffer] = await Promise.all([
    loadPhoto(slug),
    fetch(`/verification/fixtures/${slug}/depth-${variant}.f32`).then((r) => r.arrayBuffer())
  ])
  if (token !== state.loadToken) return
  const { width, height } = imageData
  const raw = { width, height, imageData, depth: new Float32Array(depthBuffer) }

  // --- LDI, configured exactly as the app does -----------------------------
  const settings = { ...appSettings, motionMode: ui.path.value, safeMotion: ui.safe.checked }
  const probe = probeInputs(raw.depth, imageData.data, width, height)
  const probeDisparity = prepareDepth(probe.depth, probe.width, probe.height, {
    smooth: settings.depthSmooth,
    filter: settings.depthFilter,
    rgba: probe.rgba
  })
  Object.assign(settings, analyzeAndConfigure(probeDisparity, probe.width, probe.height).settings)
  settings.perspective = info.fovYDegrees // rule 2: shared FOV
  settings.inpainter = 'patchmatch'
  state.settings = settings

  const t0 = performance.now()
  const stats = ldi.build(raw, settings, qualityPresets[settings.quality] ?? qualityPresets.high)
  state.projection = ldi.apply(settings)
  state.aspect = width / height
  state.metrics = { stats, width, height }
  rig.setProjection(state.projection)
  resize()
  rig.needsSnap = true

  // --- SHARP -----------------------------------------------------------------
  if (state.splat) {
    splatScene.remove(state.splat)
    state.splat.dispose?.()
  }
  const splat = new SplatMesh({ url: `/verification/splats/${slug}.ply` })
  splat.quaternion.set(1, 0, 0, 0) // OpenCV (y down, z forward) -> three (y up, z back)
  const anchor = state.projection.zNear / info.depthPercentiles['1'] // rule 3
  splat.scale.setScalar(anchor)
  // Twice the splat's 99th-percentile depth, never less than the LDI's own far.
  state.far = Math.max(state.projection.zFar * 4, info.depthPercentiles['99'] * anchor * 2)
  state.splat = splat
  splatScene.add(splat)

  const depthLabel = fixtureMeta[`/verification/fixtures/${slug}/meta.json`].depth[variant].label
  const mb = (info.bytes / 1e6).toFixed(0)
  const zNear = state.projection.zNear.toFixed(2)
  captions.ldi = () => t('cmp.ldiBaking', { depth: depthLabel, n: stats.layerCount ?? settings.layerCount })
  captions.splat = () => t('cmp.splatLoading', { mb })
  captions.status = () =>
    t('cmp.status', { slug, fov: info.fovYDegrees, source: info.fovSource, depth: info.depthPercentiles['1'], zNear })
  renderText()

  await Promise.all([
    ldi.bakeInpainting(settings, { isCurrent: () => token === state.loadToken }).then((baked) => {
      if (token !== state.loadToken) return
      const ms = Math.round(performance.now() - t0)
      captions.ldi = () => t('cmp.ldiDone', { depth: depthLabel, n: settings.layerCount, inpainter: baked.inpainter, ms })
      renderText()
    }),
    splat.initialized.then(() => {
      if (token !== state.loadToken) return
      captions.splat = () => t('cmp.splatDone', { count: info.count.toLocaleString(), mb, seconds: info.seconds })
      renderText()
    })
  ])
  if (token === state.loadToken) document.body.dataset.ready = slug
}

// ---------------------------------------------------------------------------
// Camera
// ---------------------------------------------------------------------------
function resize() {
  const panes = document.querySelector('.panes')
  const gap = 12
  const maxWidth = (panes.clientWidth - gap) / 2
  const maxHeight = window.innerHeight - panes.getBoundingClientRect().top - 72
  let w = maxWidth
  let h = w / state.aspect
  if (h > maxHeight) {
    h = maxHeight
    w = h * state.aspect
  }
  // No layout (hidden tab / headless capture): render at a fixed size so the
  // canvas never stays at the 300x150 default with the wrong aspect.
  if (!(w > 32 && h > 32)) {
    w = state.aspect >= 1 ? 768 : 768 * state.aspect
    h = w / state.aspect
  }
  for (const renderer of [ldiRenderer, splatRenderer]) renderer.setSize(Math.floor(w), Math.floor(h))
  if (state.projection) rig.fit(state.aspect, state.view === 'reference' ? 1 : state.settings.frameZoom)
}
addEventListener('resize', resize)

// Same poses as verification/visual-regression.mjs viewsFor(), so a frame
// here and a regression PNG can be compared directly.
function placeStaticView(id) {
  const { zNear } = state.projection
  const lateral = zNear * MAX_EXCURSION * state.settings.motionAmount * state.amp
  const forward = zNear * DOLLY_LIMIT * state.settings.motionAmount * state.amp
  const offsets = {
    reference: [0, 0, 0],
    left: [-lateral, 0, 0],
    right: [lateral, 0, 0],
    up: [0, lateral, 0],
    dolly: [0, 0, -forward]
  }
  // The path's FOV swing must not leak into a static pose: at `reference` it
  // widened the view past the photograph and showed the overscan edges.
  rig.fovOffset = 0
  rig.fit(state.aspect, id === 'reference' ? 1 : state.settings.frameZoom)
  camera.position.set(...offsets[id])
  camera.lookAt(0, 0, -zNear)
  camera.updateProjectionMatrix()
}

// Amplify the rig's pose without touching its internal state, so changing the
// amplitude never compounds frame to frame.
function placeAmplified() {
  const { zNear, zFar } = state.projection
  const pivotZ = zNear + (zFar - zNear) * PIVOT_BLEND
  camera.position.copy(rig.offset).multiplyScalar(state.amp)
  camera.lookAt(rig.lookDrift.x * state.amp, rig.lookDrift.y * state.amp, -pivotZ)
}

let last = performance.now()
function frame(now) {
  draw(Math.min(0.1, (now - last) / 1000))
  last = now
  requestAnimationFrame(frame)
}

// rig.fit() sets far = zFar * 4, which is right for the LDI (nothing lies
// beyond zFar) but clips SHARP: its background is metric, so sky and distant
// trees sit tens to hundreds of metres out (girl-dog p99 = 99 m). The shared
// camera gets a far plane that covers both.
function extendFarPlane() {
  if (camera.far !== state.far) {
    camera.far = state.far
    camera.updateProjectionMatrix()
  }
}

function draw(delta) {
  if (state.projection) {
    if (state.view) {
      placeStaticView(state.view)
    } else {
      rig.fit(state.aspect, state.settings.frameZoom)
      if (state.playing) {
        rig.update(delta, state.settings, state.metrics)
        ui.phase.value = String(rig.phase)
      } else {
        rig.setPhase(Number(ui.phase.value), state.settings, state.metrics)
      }
      placeAmplified()
    }
    extendFarPlane()
    ldiRenderer.render(ldiScene, camera)
    splatRenderer.render(splatScene, camera)
  }
}

// Test hook: pose both panes deterministically and wait for Spark's async sort.
window.compare = {
  async pose({ view = null, phase = 0, path = null, amp = 1 } = {}) {
    if (path) {
      ui.path.value = path
      state.settings.motionMode = path
    }
    state.amp = amp
    ui.amp.value = String(amp)
    ui.ampValue.textContent = `${amp}×`
    state.view = view
    setPlaying(false)
    ui.phase.value = String(phase)
    // Timers, not requestAnimationFrame: rAF stops while the tab is hidden,
    // and Spark sorts splats in a worker, so the first frames after a pose
    // change can still be sorted for the previous one.
    for (let i = 0; i < 20; i += 1) {
      draw(0)
      await new Promise((r) => setTimeout(r, 40))
    }
  },
  snapshot() {
    return [ui.ldiCanvas.toDataURL('image/png'), ui.splatCanvas.toDataURL('image/png')]
  },
  // Load a photo, pose each view, write "<slug>@<view>@<amp>x.png" (LDI left,
  // SHARP right) through the dev server's /__save-capture endpoint.
  async capture(slug, poses = [{ view: 'left', amp: 1 }]) {
    if (ui.photo.value !== slug || document.body.dataset.ready !== slug) {
      ui.photo.value = slug
      fillDepthOptions(ui.depth.value)
      delete document.body.dataset.ready
      load()
      while (document.body.dataset.ready !== slug) await new Promise((r) => setTimeout(r, 250))
    }
    const written = []
    for (const pose of poses) {
      await this.pose(pose)
      const w = ui.ldiCanvas.width
      const h = ui.ldiCanvas.height
      const sheet = document.createElement('canvas')
      sheet.width = w * 2 + 8
      sheet.height = h
      const ctx = sheet.getContext('2d')
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, sheet.width, sheet.height)
      ctx.drawImage(ui.ldiCanvas, 0, 0)
      ctx.drawImage(ui.splatCanvas, w + 8, 0)
      const blob = await new Promise((r) => sheet.toBlob(r, 'image/png'))
      const name = `${slug}@${pose.view ?? `phase${pose.phase}`}@${pose.amp ?? 1}x.png`
      await fetch(`/__save-capture?name=${encodeURIComponent(name)}`, { method: 'POST', body: blob })
      written.push(name)
    }
    return written
  },
  state
}

load()
requestAnimationFrame(frame)
