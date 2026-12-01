// App UI. Controls are declared as data so each one knows whether
// it is free (uniform update) or expensive (CPU rebuild / re-inference).
// Their wording lives in src/i18n: `ctl.<key>` and `ctl.<key>.<option value>`.

import { FOV_MAX, FOV_MIN } from '../config/parallaxBudget.js'
import { createMotionBar } from './createMotionBar.js'
import { SAMPLES } from '../config/samples.js'
import { formatSupported } from '../export/recordLoop.js'
import { applyTranslations, createLanguageSelect, onLanguageChange, t, text } from '../i18n/index.js'

const CONTROLS = [
  {
    key: 'renderEngine',
    type: 'select',
    cost: 'reload',
    options: [
      { value: 'auto' },
      { value: 'sharp' },
      { value: 'ldi' }
    ]
  },
  { key: 'depthStrength', type: 'range', min: 0, max: 1, step: 0.01, cost: 'live' },
  {
    key: 'perspective',
    type: 'range',
    min: FOV_MIN,
    max: FOV_MAX,
    step: 1,
    cost: 'live',
    suffix: '°'
  },
  // 运动方式 moved to the on-canvas control bar (createMotionBar.js) — it is
  // adjusted while watching the image, so it does not belong in a side list.
  { key: 'motionAmount', type: 'range', min: 0, max: 1, step: 0.01, cost: 'live' },
  { key: 'motionSpeed', type: 'range', min: 0, max: 1, step: 0.01, cost: 'live' },
  { key: 'autoMotion', type: 'toggle', cost: 'live' },
  { key: 'safeMotion', type: 'toggle', cost: 'live' },
  { key: 'subjectLock', type: 'toggle', cost: 'live' },
  // Max 1.5, not 3: past ~1.0 each extra percent of silhouette cutting costs
  // several times as much false cutting inside cluttered objects. 3.0 only
  // produced confetti. See the trade-off table in settings.js.
  { key: 'cutSensitivity', type: 'range', min: 0.2, max: 1.5, step: 0.05, cost: 'rebuild' },
  // Was a hidden constant. A switch that silently decides whether the whole
  // LDI works has no business being invisible.
  { key: 'cutNearestLayer', type: 'toggle', cost: 'rebuild' },
  { key: 'fillStrength', type: 'range', min: 0.5, max: 1.3, step: 0.05, cost: 'rebuild' },
  { key: 'depthSmooth', type: 'range', min: 0, max: 1, step: 0.05, cost: 'rebuild' },
  {
    key: 'depthFilter',
    type: 'select',
    cost: 'rebuild',
    options: [
      { value: 'guided' },
      { value: 'bilateral' }
    ]
  },
  {
    key: 'layerCount',
    type: 'select',
    cost: 'rebuild',
    options: [
      { value: '2' },
      { value: '3' },
      { value: '4' }
    ],
    parse: Number
  },
  {
    key: 'inpainter',
    type: 'select',
    cost: 'inpaint',
    options: [
      { value: 'auto' },
      { value: 'patchmatch' },
      { value: 'migan' },
      { value: 'bfs' },
      { value: 'lama' }
    ]
  },
  {
    key: 'depthModel',
    type: 'select',
    cost: 'reload',
    options: [
      { value: 'base' },
      { value: 'small' }
    ]
  },
  {
    key: 'quality',
    type: 'select',
    cost: 'reload',
    options: [
      { value: 'low' },
      { value: 'medium' },
      { value: 'high' }
    ]
  },
  { key: 'backgroundOnly', type: 'toggle', cost: 'live' },
  { key: 'showDepth', type: 'toggle', cost: 'live' },
  { key: 'showCutMask', type: 'toggle', cost: 'live' },
  { key: 'showLayers', type: 'toggle', cost: 'live' }
]

// Lucide-style line icons, currentColor stroke, sized by CSS.
const ICON = {
  cube: '<path d="M12 3 4 7.5v9L12 21l8-4.5v-9z"/><path d="m4 7.5 8 4.5 8-4.5"/><path d="M12 12v9"/>',
  home: '<path d="M4 11.5 12 5l8 6.5"/><path d="M6 10v9h12v-9"/>',
  play: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="m10 9.5 4.5 2.5-4.5 2.5z"/>',
  split: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M12 5v14"/>',
  upload: '<path d="M12 15V4"/><path d="m7.5 8.5 4.5-4.5 4.5 4.5"/><path d="M4.5 15v3.5a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5V15"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m20.5 16-5-5-8 8.5"/>',
  shield: '<path d="M12 3.5 5 6v5.5c0 4.2 3 7.4 7 9 4-1.6 7-4.8 7-9V6z"/>',
  camera: '<path d="M4 8h3l1.5-2h7L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  refresh: '<path d="M19.5 8A8 8 0 1 0 20 13"/><path d="M20 4v4h-4"/>',
  download: '<path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M4.5 19.5h15"/>',
  target: '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="2.5"/>',
  sliders: '<path d="M5 6h9M18 6h1M5 12h3M12 12h7M5 18h11M20 18h-1"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
  film: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M7.5 4.5v15M16.5 4.5v15M3.5 9.5h4M3.5 14.5h4M16.5 9.5h4M16.5 14.5h4"/>'
}

const icon = (name, size = 18) =>
  `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name]}</svg>`

const escapeHtml = (text) =>
  String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

// Two pages in one shell, in the layout the user's other local tools share
// (Pulse_Radar, freddeliver, Freddeazy): white sidebar with brand, navigation
// and live service status; sticky header; content on a light neutral ground.
//
//   home    — what this is, service status, upload, samples, this session's results
//   viewer  — stage + camera-path toolbar, with render info / export / settings beside it
//
// Static text is tagged with data-i18n and re-translated in place. Dynamic
// text (status, HUD, title, GPU state…) is kept as the last value passed in —
// a string or a thunk — and re-rendered when the language changes, so
// switching never needs a reload that would throw away the current scene.
export function createInterface(root, settings, handlers) {
  const shell = document.createElement('div')
  shell.className = 'app-shell'
  shell.innerHTML = `
    <aside class="sidebar">
      <button class="brand" data-nav="home" type="button">
        <span class="brand-icon">${icon('cube', 22)}</span>
        <span>Fredepth<small data-i18n="brand.tagline"></small></span>
      </button>

      <div class="nav-label" data-i18n="nav.workspace"></div>
      <button class="nav active" data-nav="home" type="button">${icon('home')}<span data-i18n="nav.home"></span></button>
      <button class="nav" data-nav="viewer" type="button" disabled>${icon('play')}<span data-i18n="nav.viewer"></span><span class="count" data-recent-count hidden>0</span></button>

      ${import.meta.env?.VITE_DEPLOYMENT !== 'cloud' ? '<div class="nav-label" data-i18n="nav.tools"></div>' : ''}
      ${import.meta.env?.VITE_DEPLOYMENT !== 'cloud' ? `<a class="nav" href="/compare.html" target="_blank" rel="noopener">${icon('split')}<span data-i18n="nav.compare"></span></a>` : ''}

      <div class="sidebar-bottom">
        <span class="dot gray" data-gpu-dot></span>
        <span data-gpu-title></span>
        <small data-gpu-detail></small>
      </div>
    </aside>

    <main class="main">
      <header class="topbar">
        <div class="breadcrumb" data-crumb></div>
        <p class="slogan"><strong dir="ltr">Give every photo depth.</strong><span data-i18n="slogan.sub"></span></p>
        <div class="topbar-end" data-topbar-end>
          <div class="local-badge">${icon('shield', 14)}${import.meta.env?.VITE_DEPLOYMENT === 'cloud' ? 'CLOUD GPU' : 'LOCAL ONLY'}</div>
        </div>
      </header>

      <div class="content">
        <section class="page" data-page="home">
          <div class="page-title">
            <div>
              <h1 data-i18n="home.title"></h1>
              <p class="muted" data-i18n="home.lead"></p>
            </div>
          </div>

          <div class="home-layout">
            <div class="home-main">
              <div class="dropzone" data-dropzone tabindex="0" role="button" data-i18n-aria="drop.aria">
                <span class="dropzone-icon">${icon('image', 28)}</span>
                <h2 data-i18n="drop.title"></h2>
                <p class="muted" data-i18n="drop.hint"></p>
                <button class="primary" type="button" data-pick>${icon('upload', 16)}<span data-i18n="drop.pick"></span></button>
                <ul class="tips">
                  <li><span class="dot"></span><span data-i18n="drop.tipGood"></span></li>
                  <li><span class="dot gray"></span><span data-i18n="drop.tipBad"></span></li>
                </ul>
              </div>

              <div class="samples-block">
                <div class="section-head">
                  <h2 data-i18n="samples.title"></h2>
                  <span class="muted" data-i18n="samples.hint"></span>
                </div>
                <div class="sample-grid" data-samples></div>
              </div>
            </div>

            <aside class="home-side">
              <div class="stats">
                <div><span data-i18n="stats.engine"></span><strong data-stat-engine></strong><small data-stat-engine-note>&nbsp;</small></div>
                <div><span data-i18n="stats.gpu"></span><strong class="stat-text" data-stat-gpu dir="ltr">—</strong><small data-stat-gpu-note>&nbsp;</small></div>
                <div><span data-i18n="stats.count"></span><strong data-stat-count>0</strong><small data-i18n="stats.countUnit"></small></div>
                <div><span data-i18n="stats.avg"></span><strong data-stat-time>—</strong><small data-i18n="stats.avgNote"></small></div>
              </div>

              <div class="panel steps">
                <h2 data-i18n="steps.title"></h2>
                <ol>
                  <li><b>1</b><div><strong data-i18n="steps.1.title"></strong><small data-i18n="steps.1.desc"></small></div></li>
                  <li><b>2</b><div><strong data-i18n="steps.2.title"></strong><small data-i18n="steps.2.desc"></small></div></li>
                  <li><b>3</b><div><strong data-i18n="steps.3.title"></strong><small data-i18n="steps.3.desc"></small></div></li>
                </ol>
                <p class="footnote" data-i18n="steps.footnote"></p>
              </div>

              <div class="panel recents">
                <div class="panel-heading">
                  <h3 data-i18n="recents.title"></h3>
                  <span class="muted" data-i18n="recents.note"></span>
                </div>
                <div class="recent-grid" data-recents>
                  <div class="empty compact" data-recent-empty>
                    ${icon('film', 26)}
                    <p data-i18n="recents.empty"></p>
                  </div>
                </div>
              </div>
            </aside>
          </div>
        </section>

        <section class="page" data-page="viewer" hidden>
          <div class="page-title compact">
            <div>
              <h1 data-viewer-title></h1>
              <p class="muted status-line" data-status dir="auto"></p>
            </div>
            <div class="title-actions">
              <button type="button" data-recenter>${icon('target', 16)}<span data-i18n="viewer.recenter"></span></button>
              <button type="button" data-shot data-i18n-title="viewer.shotTitle">${icon('camera', 16)}<span data-i18n="viewer.shot"></span></button>
              <button class="primary" type="button" data-pick>${icon('upload', 16)}<span data-i18n="viewer.replace"></span></button>
            </div>
          </div>

          <div class="viewer-grid">
            <div class="panel stage-panel">
              <section class="stage-frame" data-stage data-i18n-aria="viewer.stage"></section>
              <div class="legend" data-legend hidden>
                <span><i style="background:#ff2d4a"></i><span data-i18n="legend.cut"></span></span>
                <span><i style="background:#ffd23d"></i><span data-i18n="legend.stretch"></span></span>
              </div>
              <div class="motion-host" data-motion-host></div>
            </div>

            <aside class="side-column">
              <div class="panel">
                <div class="panel-heading">
                  <h3 data-i18n="info.title"></h3>
                  <span class="engine-badge" data-engine-badge>—</span>
                </div>
                <dl class="info-list" data-hud></dl>
              </div>

              <div class="panel">
                <div class="panel-heading"><h3 data-i18n="export.title"></h3></div>
                <p class="muted" data-i18n="export.desc"></p>
                <div class="export-row">
                  <select data-seconds data-i18n-aria="export.secondsLabel">
                    ${[4, 6, 8, 12]
                      .map((n) => `<option value="${n}" data-i18n="export.seconds" data-i18n-vars='{"n":${n}}'></option>`)
                      .join('')}
                  </select>
                  <select data-format data-i18n-aria="export.formatLabel">
                    <option value="mp4">MP4</option>
                    <option value="webm">WebM</option>
                  </select>
                  <button class="primary grow" type="button" data-record></button>
                </div>
                <button class="link-button" type="button" data-fixture data-i18n="export.fixture" data-i18n-title="export.fixtureTitle"></button>
              </div>

              <details class="panel settings" data-panel>
                <summary>
                  <h3>${icon('sliders', 16)}<span data-i18n="settings.title"></span></h3>
                  <span class="auto-badge" data-auto-badge></span>
                </summary>
                <div class="panel-body" data-controls>
                  <button class="link-button restore" type="button" data-restore-auto data-i18n="settings.restore"></button>
                </div>
              </details>
            </aside>
          </div>
        </section>
      </div>
    </main>

    <div class="busy" data-busy hidden>
      <div class="busy-card">
        <div class="spinner"></div>
        <strong data-busy-title></strong>
        <small data-busy-detail dir="auto"></small>
        <div class="progress" data-progress hidden><i data-progress-bar></i></div>
      </div>
    </div>

    <div class="drop-overlay" aria-hidden="true"><div>${icon('upload', 30)}<strong data-i18n="drop.release"></strong></div></div>
    <input type="file" accept="image/jpeg,image/png,image/webp" hidden data-file />
  `
  root.append(shell)

  const query = (selector) => shell.querySelector(selector)
  const queryAll = (selector) => [...shell.querySelectorAll(selector)]

  query('[data-topbar-end]').prepend(createLanguageSelect())

  const stageFrame = query('[data-stage]')
  const canvas = document.createElement('canvas')
  canvas.className = 'stage'
  stageFrame.append(canvas)

  const motionBar = createMotionBar(query('[data-motion-host]'), settings, (mode) => {
    settings.motionMode = mode
    handlers.onSettingChange('motionMode', mode, 'live')
  })

  const fileInput = query('[data-file]')
  const controlsHost = query('[data-controls]')
  const statusLabel = query('[data-status]')
  const hud = query('[data-hud]')
  const engineBadge = query('[data-engine-badge]')
  const busy = query('[data-busy]')
  const busyTitle = query('[data-busy-title]')
  const busyDetail = query('[data-busy-detail]')
  const progress = query('[data-progress]')
  const progressBar = query('[data-progress-bar]')
  const recordButton = query('[data-record]')
  const viewerNav = query('.nav[data-nav="viewer"]')

  // Keep a handle per control so auto-derived values can be written back into
  // the widgets — otherwise the panel would show stale numbers that disagree
  // with what the pipeline is actually using.
  const controlNodes = new Map()
  for (const control of CONTROLS) {
    const { row, sync } = buildControl(control, settings, handlers.onSettingChange)
    controlNodes.set(control.key, sync)
    controlsHost.append(row)
  }

  // The last dynamic values, re-rendered on language change.
  const view = {
    title: () => t('viewer.title'),
    status: () => t('status.waiting'),
    hud: null,
    gpu: { state: 'checking' },
    auto: true,
    recording: 'idle',
    busy: null
  }

  // --- navigation ------------------------------------------------------------
  let page = 'home'
  function renderCrumb() {
    query('[data-crumb]').innerHTML =
      page === 'home'
        ? escapeHtml(t('nav.home'))
        : `${escapeHtml(t('nav.home'))}<span>/</span>${escapeHtml(text(view.title))}`
  }
  function showPage(next) {
    page = next
    for (const section of queryAll('[data-page]')) section.hidden = section.dataset.page !== next
    for (const nav of queryAll('.nav[data-nav]')) nav.classList.toggle('active', nav.dataset.nav === next)
    renderCrumb()
    // The stage only has a size once it is visible; let the app re-fit.
    requestAnimationFrame(() => handlers.onLayout?.())
  }
  for (const nav of queryAll('[data-nav]')) {
    nav.addEventListener('click', () => !nav.disabled && showPage(nav.dataset.nav))
  }

  // --- upload ----------------------------------------------------------------
  const pick = () => fileInput.click()
  for (const button of queryAll('[data-pick]')) {
    button.addEventListener('click', (event) => {
      event.stopPropagation()
      pick()
    })
  }
  const dropzone = query('[data-dropzone]')
  dropzone.addEventListener('click', pick)
  dropzone.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      pick()
    }
  })
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0]
    if (file) handlers.onFile(file)
    fileInput.value = ''
  })

  // Drop anywhere on the window, on either page.
  let dragDepth = 0
  shell.addEventListener('dragenter', (event) => {
    if (![...(event.dataTransfer?.types ?? [])].includes('Files')) return
    dragDepth += 1
    shell.classList.add('dragging')
  })
  shell.addEventListener('dragover', (event) => event.preventDefault())
  shell.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1)
    if (dragDepth === 0) shell.classList.remove('dragging')
  })
  shell.addEventListener('drop', (event) => {
    event.preventDefault()
    dragDepth = 0
    shell.classList.remove('dragging')
    const file = event.dataTransfer?.files?.[0]
    if (file) handlers.onFile(file)
  })

  // --- samples ---------------------------------------------------------------
  const samplesHost = query('[data-samples]')
  for (const sample of SAMPLES) {
    const card = document.createElement('article')
    card.className = 'sample-card'
    card.innerHTML = `
      <button type="button" class="sample-open" data-sample-open>
        <img src="/samples/${sample.file}" alt="" loading="lazy" />
        <span class="sample-tag" data-i18n="sample.${sample.id}.tag"></span>
      </button>
      <div class="sample-meta">
        <strong data-i18n="sample.${sample.id}.title"></strong>
        <a href="${sample.page}" target="_blank" rel="noopener" dir="ltr" title="© ${escapeHtml(sample.artist)} · ${escapeHtml(sample.license)} · Wikimedia Commons">© ${escapeHtml(sample.artist)} · ${escapeHtml(sample.license)}</a>
      </div>`
    const open = card.querySelector('[data-sample-open]')
    open.addEventListener('click', () => handlers.onSample(sample))
    open.setAttribute('aria-label', t('samples.use', { title: sampleTitle(sample) }))
    open.dataset.sampleId = sample.id
    samplesHost.append(card)
  }

  // --- viewer controls ---------------------------------------------------------
  query('[data-restore-auto]').addEventListener('click', () => handlers.onRestoreAuto())
  query('[data-recenter]').addEventListener('click', () => handlers.onRecenter())
  query('[data-shot]').addEventListener('click', () => handlers.onScreenshot())
  query('[data-fixture]').addEventListener('click', () => handlers.onExportFixture())
  const secondsSelect = query('[data-seconds]')
  secondsSelect.value = String(settings.loopSeconds)
  secondsSelect.addEventListener('change', () => {
    settings.loopSeconds = Number(secondsSelect.value)
  })
  const formatSelect = query('[data-format]')
  for (const option of formatSelect.options) option.disabled = !formatSupported(option.value)
  formatSelect.value = formatSupported(settings.exportFormat) ? settings.exportFormat : 'webm'
  formatSelect.addEventListener('change', () => {
    settings.exportFormat = formatSelect.value
  })
  recordButton.addEventListener('click', () => handlers.onRecord())

  // --- recents -----------------------------------------------------------------
  const recentsHost = query('[data-recents]')
  let recentCount = 0
  const recentLabels = []

  // --- dynamic renderers ---------------------------------------------------------
  function renderTitle() {
    query('[data-viewer-title]').textContent = text(view.title)
    renderCrumb()
  }

  function renderStatus() {
    const value = text(view.status)
    statusLabel.textContent = value
    statusLabel.classList.toggle('warning', /⚠/.test(value))
  }

  function renderAuto() {
    const badge = query('[data-auto-badge]')
    badge.textContent = t(view.auto ? 'settings.auto' : 'settings.manual')
    badge.classList.toggle('manual', !view.auto)
  }

  function renderRecord() {
    if (view.recording === 'unsupported') {
      recordButton.disabled = true
      recordButton.title = t('err.recordUnsupported')
      recordButton.textContent = t('export.unsupported')
      return
    }
    const active = view.recording === 'active'
    recordButton.disabled = active
    recordButton.innerHTML = active
      ? escapeHtml(t('export.recording'))
      : `${icon('download', 16)}${escapeHtml(t('export.record'))}`
  }

  function renderBusy() {
    if (!view.busy) return
    busyTitle.textContent = text(view.busy.title)
    busyDetail.textContent = text(view.busy.detail)
  }

  // view.hud = { engine: 'sharp' | 'ldi' | 'fallback', entries: () => [{ label, value, fps? }] }
  function renderHud() {
    if (!view.hud) return
    const { engine, entries } = view.hud
    const rows = text(entries)
    engineBadge.textContent = t(engine === 'sharp' ? 'badge.sharp' : engine === 'fallback' ? 'badge.fallback' : 'badge.ldi')
    engineBadge.title = rows.find((row) => row.engine)?.value ?? ''
    engineBadge.className = `engine-badge ${engine === 'sharp' ? 'is-sharp' : engine === 'fallback' ? 'is-warn' : ''}`
    // Keep the live FPS reading across re-renders.
    const fps = hud.querySelector('[data-fps] dd')?.textContent
    hud.innerHTML = rows
      .filter((row) => !row.engine)
      .map(
        (row) =>
          `<div${row.fps ? ' data-fps' : ''}><dt>${escapeHtml(row.label)}</dt><dd dir="auto">${escapeHtml(row.fps && fps ? fps : row.value)}</dd></div>`
      )
      .join('')
  }

  // { state: 'checking' | 'ready' | 'warming' | 'down', gpu, detail }
  function renderGpu() {
    const { state, gpu, detail } = view.gpu
    const dot = query('[data-gpu-dot]')
    dot.className = `dot ${state === 'ready' ? '' : state === 'down' ? 'red' : 'gray'}`
    query('[data-gpu-title]').textContent = t(
      state === 'ready' ? 'gpu.ready' : state === 'warming' ? 'gpu.warming' : state === 'down' ? 'gpu.down' : 'gpu.checking'
    )
    query('[data-gpu-detail]').textContent = detail === undefined ? t('gpu.localOnly') : text(detail)
    query('[data-stat-engine]').textContent =
      state === 'ready' || state === 'warming' ? 'SHARP' : state === 'down' ? 'LDI' : t('stats.checking')
    query('[data-stat-engine-note]').textContent =
      state === 'ready'
        ? t('stats.engineReady')
        : state === 'warming'
          ? t('stats.engineWarming')
          : state === 'down'
            ? t('stats.engineDown')
            : ' '
    query('[data-stat-gpu]').textContent = gpu ? gpu.replace(/^NVIDIA (GeForce )?/, '') : '—'
    query('[data-stat-gpu-note]').textContent = gpu ? 'CUDA' : state === 'down' ? t('stats.gpuDown') : ' '
  }

  function renderSamples() {
    for (const button of queryAll('[data-sample-id]')) {
      const sample = SAMPLES.find((item) => item.id === button.dataset.sampleId)
      button.setAttribute('aria-label', t('samples.use', { title: sampleTitle(sample) }))
    }
  }

  function renderRecents() {
    for (const { node, label } of recentLabels) node.textContent = text(label)
  }

  function renderAll() {
    applyTranslations(shell)
    motionBar.translate()
    renderTitle()
    renderStatus()
    renderAuto()
    renderRecord()
    renderBusy()
    renderHud()
    renderGpu()
    renderSamples()
    renderRecents()
  }
  renderAll()
  onLanguageChange(renderAll)

  return {
    canvas,
    stageFrame,
    showPage,
    get page() {
      return page
    },
    // Called when a photo starts processing: the viewer becomes the page.
    hideDropzone() {
      viewerNav.disabled = false
      showPage('viewer')
    },
    // Dynamic text setters take a string or a thunk; see renderAll().
    setTitle(value) {
      view.title = value
      renderTitle()
    },
    setLegendVisible(visible) {
      query('[data-legend]').hidden = !visible
    },
    setMotionMode(mode) {
      motionBar.setActive(mode)
    },
    syncControls(current) {
      for (const [key, sync] of controlNodes) sync(current[key])
    },
    setAutoState(auto) {
      view.auto = auto
      renderAuto()
    },
    setMotionBarVisible(visible) {
      motionBar.setVisible(visible)
    },
    setRecording(active) {
      if (view.recording === 'unsupported') return
      view.recording = active ? 'active' : 'idle'
      renderRecord()
    },
    disableRecording() {
      view.recording = 'unsupported'
      renderRecord()
    },
    setStatus(value) {
      view.status = value
      renderStatus()
    },
    setBusy(title, detail) {
      if (!title) {
        view.busy = null
        busy.hidden = true
        progress.hidden = true
        return
      }
      view.busy = { title, detail: detail || '' }
      busy.hidden = false
      progress.hidden = true
      renderBusy()
    },
    setBusyDetail(update) {
      if (typeof update === 'string' || typeof update === 'function' || update == null) {
        if (view.busy) view.busy.detail = update || ''
        busyDetail.textContent = text(update)
        return
      }
      if (view.busy) view.busy.detail = update.text || ''
      busyDetail.textContent = text(update.text)
      if (typeof update.progress === 'number') {
        progress.hidden = false
        progressBar.style.width = `${Math.round(Math.min(1, update.progress) * 100)}%`
      }
    },
    // engine: 'sharp' | 'ldi' | 'fallback'. entries: a thunk returning
    // [{ label, value, fps?, engine? }]; the `engine` row becomes the badge
    // tooltip instead of a list row.
    setHud(engine, entries) {
      view.hud = { engine, entries }
      renderHud()
    },
    setFps(fps) {
      const node = hud.querySelector('[data-fps] dd')
      if (node) node.textContent = String(fps)
    },
    setGpuStatus(status) {
      view.gpu = status
      renderGpu()
    },
    setSessionStats({ count, averageSeconds }) {
      query('[data-stat-count]').textContent = String(count)
      query('[data-stat-time]').textContent = averageSeconds ? `${averageSeconds.toFixed(1)}s` : '—'
      const badge = query('[data-recent-count]')
      badge.hidden = count === 0
      badge.textContent = String(count)
    },
    // { thumbnail (data URL), label (string or thunk), engine, seconds, onOpen }
    addRecent(item) {
      query('[data-recent-empty]')?.remove()
      recentCount += 1
      const card = document.createElement('button')
      card.type = 'button'
      card.className = 'recent-card'
      card.innerHTML = `
        <img src="${item.thumbnail}" alt="" />
        <span class="recent-meta">
          <strong></strong>
          <small><span class="engine-chip ${item.engine === 'SHARP' ? 'is-sharp' : ''}">${escapeHtml(item.engine)}</span>${item.seconds.toFixed(1)}s</small>
        </span>`
      const labelNode = card.querySelector('strong')
      labelNode.textContent = text(item.label)
      recentLabels.push({ node: labelNode, label: item.label })
      card.addEventListener('click', () => item.onOpen())
      recentsHost.prepend(card)
      return recentCount
    }
  }
}

export function sampleTitle(sample) {
  return t(`sample.${sample.id}.title`)
}

function buildControl(control, settings, onChange) {
  const row = document.createElement('label')
  row.className = `control control-${control.type}`

  const name = document.createElement('span')
  name.className = 'control-label'
  const nameText = document.createElement('span')
  nameText.dataset.i18n = `ctl.${control.key}`
  name.append(nameText)
  row.append(name)

  if (control.type === 'range') {
    const value = document.createElement('span')
    value.className = 'control-value'
    value.textContent = format(settings[control.key], control)

    const input = document.createElement('input')
    input.type = 'range'
    input.min = control.min
    input.max = control.max
    input.step = control.step
    input.value = settings[control.key]

    const event = control.cost === 'live' ? 'input' : 'change'
    input.addEventListener('input', () => {
      value.textContent = format(Number(input.value), control)
    })
    input.addEventListener(event, () => {
      onChange(control.key, Number(input.value), control.cost)
    })

    name.append(value)
    row.append(input)
    return {
      row,
      sync(next) {
        if (next === undefined) return
        input.value = next
        value.textContent = format(Number(next), control)
      }
    }
  }

  if (control.type === 'select') {
    const select = document.createElement('select')
    for (const option of control.options) {
      const element = document.createElement('option')
      element.value = option.value
      element.dataset.i18n = `ctl.${control.key}.${option.value}`
      select.append(element)
    }
    select.value = String(settings[control.key])
    select.addEventListener('change', () => {
      onChange(control.key, control.parse ? control.parse(select.value) : select.value, control.cost)
    })
    row.append(select)
    return {
      row,
      sync(next) {
        if (next === undefined) return
        select.value = String(next)
      }
    }
  }

  const input = document.createElement('input')
  input.type = 'checkbox'
  input.checked = Boolean(settings[control.key])
  input.addEventListener('change', () => {
    onChange(control.key, input.checked, control.cost)
  })
  row.append(input)
  return {
    row,
    sync(next) {
      if (next === undefined) return
      input.checked = Boolean(next)
    }
  }
}

function format(value, control) {
  if (control.suffix) return `${Math.round(value)}${control.suffix}`
  return control.step >= 1 ? String(Math.round(value)) : value.toFixed(control.step < 0.01 ? 3 : 2)
}
