// App UI. Controls are declared as data so each one knows whether
// it is free (uniform update) or expensive (CPU rebuild / re-inference).

import { FOV_MAX, FOV_MIN } from '../config/parallaxBudget.js'
import { createMotionBar } from './createMotionBar.js'
import { SAMPLES } from '../config/samples.js'

const CONTROLS = [
  {
    key: 'renderEngine',
    label: '渲染方式',
    type: 'select',
    cost: 'reload',
    options: [
      { value: 'auto', label: '自动（有 GPU 服务用 SHARP）' },
      { value: 'sharp', label: 'SHARP 3D 高斯（本机 GPU）' },
      { value: 'ldi', label: 'LDI（浏览器，无需 GPU）' }
    ]
  },
  { key: 'depthStrength', label: '立体强度', type: 'range', min: 0, max: 1, step: 0.01, cost: 'live' },
  {
    key: 'perspective',
    label: '透视视野',
    type: 'range',
    min: FOV_MIN,
    max: FOV_MAX,
    step: 1,
    cost: 'live',
    suffix: '°'
  },
  // 运动方式 moved to the on-canvas control bar (createMotionBar.js) — it is
  // adjusted while watching the image, so it does not belong in a side list.
  { key: 'motionAmount', label: '运动幅度', type: 'range', min: 0, max: 1, step: 0.01, cost: 'live' },
  { key: 'motionSpeed', label: '运动速度', type: 'range', min: 0, max: 1, step: 0.01, cost: 'live' },
  { key: 'autoMotion', label: '自动运镜', type: 'toggle', cost: 'live' },
  { key: 'safeMotion', label: '智能安全幅度', type: 'toggle', cost: 'live' },
  { key: 'subjectLock', label: '主体锁定', type: 'toggle', cost: 'live' },
  // Max 1.5, not 3: past ~1.0 each extra percent of silhouette cutting costs
  // several times as much false cutting inside cluttered objects. 3.0 only
  // produced confetti. See the trade-off table in settings.js.
  { key: 'cutSensitivity', label: '裁切灵敏度', type: 'range', min: 0.2, max: 1.5, step: 0.05, cost: 'rebuild' },
  // Was a hidden constant. A switch that silently decides whether the whole
  // LDI works has no business being invisible.
  { key: 'cutNearestLayer', label: '照片层参与裁切', type: 'toggle', cost: 'rebuild' },
  { key: 'fillStrength', label: '遮挡补全', type: 'range', min: 0.5, max: 1.3, step: 0.05, cost: 'rebuild' },
  { key: 'depthSmooth', label: '深度平滑', type: 'range', min: 0, max: 1, step: 0.05, cost: 'rebuild' },
  {
    key: 'depthFilter',
    label: '深度滤波',
    type: 'select',
    cost: 'rebuild',
    options: [
      { value: 'guided', label: 'Guided（RGB 引导）' },
      { value: 'bilateral', label: 'Bilateral（仅深度）' }
    ]
  },
  {
    key: 'layerCount',
    label: '分层数',
    type: 'select',
    cost: 'rebuild',
    options: [
      { value: '2', label: '2 层' },
      { value: '3', label: '3 层（默认）' },
      { value: '4', label: '4 层' }
    ],
    parse: Number
  },
  {
    key: 'inpainter',
    label: '空洞填充',
    type: 'select',
    cost: 'inpaint',
    options: [
      { value: 'auto', label: 'Auto（自动）' },
      { value: 'patchmatch', label: 'PatchMatch（默认）' },
      { value: 'migan', label: 'MI-GAN（真实 ONNX / WASM）' },
      { value: 'bfs', label: '推填（最快）' },
      { value: 'lama', label: 'LaMa（真实 ONNX，约 200MB）' }
    ]
  },
  {
    key: 'depthModel',
    label: '深度模型',
    type: 'select',
    cost: 'reload',
    options: [
      { value: 'base', label: 'V2 Base（约 100MB）' },
      { value: 'small', label: 'V2 Small（约 50MB）' }
    ]
  },
  {
    key: 'quality',
    label: '解析质量',
    type: 'select',
    cost: 'reload',
    options: [
      { value: 'low', label: '低 512px' },
      { value: 'medium', label: '中 768px' },
      { value: 'high', label: '高 1024px' }
    ]
  },
  { key: 'backgroundOnly', label: '只看背景层', type: 'toggle', cost: 'live' },
  { key: 'showDepth', label: '显示深度图', type: 'toggle', cost: 'live' },
  { key: 'showCutMask', label: '显示裁切 mask', type: 'toggle', cost: 'live' },
  { key: 'showLayers', label: '显示分层', type: 'toggle', cost: 'live' }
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
export function createInterface(root, settings, handlers) {
  const shell = document.createElement('div')
  shell.className = 'app-shell'
  shell.innerHTML = `
    <aside class="sidebar">
      <button class="brand" data-nav="home" type="button">
        <span class="brand-icon">${icon('cube', 22)}</span>
        <span>Fredepth<small>单张照片 → 3D 空间</small></span>
      </button>

      <div class="nav-label">工作区</div>
      <button class="nav active" data-nav="home" type="button">${icon('home')}<span>首页</span></button>
      <button class="nav" data-nav="viewer" type="button" disabled>${icon('play')}<span>预览与导出</span><span class="count" data-recent-count hidden>0</span></button>

      <div class="nav-label">工具</div>
      <a class="nav" href="/compare.html" target="_blank" rel="noopener">${icon('split')}<span>LDI vs SHARP 对比</span></a>

      <div class="sidebar-bottom">
        <span class="dot gray" data-gpu-dot></span>
        <span data-gpu-title>检测 GPU 服务…</span>
        <small data-gpu-detail>图片只在这台电脑上处理</small>
      </div>
    </aside>

    <main class="main">
      <header class="topbar">
        <div class="breadcrumb" data-crumb>首页</div>
        <p class="slogan"><strong>Give every photo depth.</strong><span>让照片，不止于平面。</span></p>
        <div class="local-badge">${icon('shield', 14)}LOCAL ONLY</div>
      </header>

      <div class="content">
        <section class="page" data-page="home">
          <div class="page-title">
            <div>
              <h1>把一张照片变成可以走进去的空间</h1>
              <p class="muted">本机 GPU 用 SHARP 重建 3D 高斯；没有 GPU 服务时在浏览器里用分层深度（LDI）回退。生成后选运镜，导出无缝循环视频。</p>
            </div>
          </div>

          <div class="home-layout">
            <div class="home-main">
              <div class="dropzone" data-dropzone tabindex="0" role="button" aria-label="上传图片">
                <span class="dropzone-icon">${icon('image', 28)}</span>
                <h2>把照片拖到这里</h2>
                <p class="muted">或点击选择 · JPG / PNG / WEBP</p>
                <button class="primary" type="button" data-pick>${icon('upload', 16)}选择图片</button>
                <ul class="tips">
                  <li><span class="dot"></span>有前后景层次的照片效果最好：人和背景、街景、桌上的物件</li>
                  <li><span class="dot gray"></span>正面平拍的墙面、文档、店招几乎没有深度，出不来视差</li>
                </ul>
              </div>

              <div class="samples-block">
                <div class="section-head">
                  <h2>示例照片</h2>
                  <span class="muted">点一下直接生成 · 来自 Wikimedia Commons</span>
                </div>
                <div class="sample-grid" data-samples></div>
              </div>
            </div>

            <aside class="home-side">
              <div class="stats">
                <div><span>渲染引擎</span><strong data-stat-engine>检测中</strong><small data-stat-engine-note>&nbsp;</small></div>
                <div><span>本机 GPU</span><strong class="stat-text" data-stat-gpu>—</strong><small data-stat-gpu-note>&nbsp;</small></div>
                <div><span>本次已生成</span><strong data-stat-count>0</strong><small>张</small></div>
                <div><span>平均就绪</span><strong data-stat-time>—</strong><small>从上传到可交互</small></div>
              </div>

              <div class="panel steps">
                <h2>怎么生成</h2>
                <ol>
                  <li><b>1</b><div><strong>估计相机视野</strong><small>MoGe-2 从照片推算 FOV，静止时与原图对齐</small></div></li>
                  <li><b>2</b><div><strong>重建 3D 高斯</strong><small>SHARP 一次前馈得到约 117 万个高斯，含被遮挡部分</small></div></li>
                  <li><b>3</b><div><strong>运镜与导出</strong><small>9 种预设运镜，按周期录制，首尾无缝</small></div></li>
                </ol>
                <p class="footnote">无 NVIDIA 显卡或服务未启动时，自动改用浏览器内 Depth Anything + LDI。</p>
              </div>

              <div class="panel recents">
                <div class="panel-heading">
                  <h3>本次生成</h3>
                  <span class="muted">关闭页面后清空</span>
                </div>
                <div class="recent-grid" data-recents>
                  <div class="empty compact" data-recent-empty>
                    ${icon('film', 26)}
                    <p>还没有生成过。上传一张照片或点一个示例试试。</p>
                  </div>
                </div>
              </div>
            </aside>
          </div>
        </section>

        <section class="page" data-page="viewer" hidden>
          <div class="page-title compact">
            <div>
              <h1 data-viewer-title>预览</h1>
              <p class="muted status-line" data-status>等待上传图片</p>
            </div>
            <div class="title-actions">
              <button type="button" data-recenter>${icon('target', 16)}回到正视</button>
              <button type="button" data-shot title="把当前画面存成 PNG">${icon('camera', 16)}存图</button>
              <button class="primary" type="button" data-pick>${icon('upload', 16)}换一张</button>
            </div>
          </div>

          <div class="viewer-grid">
            <div class="panel stage-panel">
              <section class="stage-frame" data-stage aria-label="效果预览"></section>
              <div class="legend" data-legend hidden>
                <span><i style="background:#ff2d4a"></i>已裁切（洞由背景层填补）</span>
                <span><i style="background:#ffd23d"></i>未裁切但跨深度大（会被拉成涂抹块）</span>
              </div>
              <div class="motion-host" data-motion-host></div>
            </div>

            <aside class="side-column">
              <div class="panel">
                <div class="panel-heading">
                  <h3>渲染信息</h3>
                  <span class="engine-badge" data-engine-badge>—</span>
                </div>
                <dl class="info-list" data-hud></dl>
              </div>

              <div class="panel">
                <div class="panel-heading"><h3>导出循环视频</h3></div>
                <p class="muted">录制当前运镜的一个完整周期，首尾无缝，WebM 格式。</p>
                <div class="export-row">
                  <select data-seconds aria-label="循环时长">
                    <option value="4">4 秒</option>
                    <option value="6">6 秒</option>
                    <option value="8" selected>8 秒</option>
                    <option value="12">12 秒</option>
                  </select>
                  <button class="primary grow" type="button" data-record>${icon('download', 16)}录制循环</button>
                </div>
                <button class="link-button" type="button" data-fixture title="导出照片 + 原始深度，供 verification/visual-regression.mjs 复现">导出诊断包</button>
              </div>

              <details class="panel settings" data-panel>
                <summary>
                  <h3>${icon('sliders', 16)}高级设置</h3>
                  <span class="auto-badge" data-auto-badge>自动</span>
                </summary>
                <div class="panel-body" data-controls>
                  <button class="link-button restore" type="button" data-restore-auto>恢复自动参数</button>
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
        <strong data-busy-title>处理中</strong>
        <small data-busy-detail></small>
        <div class="progress" data-progress hidden><i data-progress-bar></i></div>
      </div>
    </div>

    <div class="drop-overlay" aria-hidden="true"><div>${icon('upload', 30)}<strong>松开即可上传</strong></div></div>
    <input type="file" accept="image/jpeg,image/png,image/webp" hidden data-file />
  `
  root.append(shell)

  const query = (selector) => shell.querySelector(selector)
  const queryAll = (selector) => [...shell.querySelectorAll(selector)]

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

  // --- navigation ------------------------------------------------------------
  let page = 'home'
  function showPage(next) {
    page = next
    for (const section of queryAll('[data-page]')) section.hidden = section.dataset.page !== next
    for (const nav of queryAll('.nav[data-nav]')) nav.classList.toggle('active', nav.dataset.nav === next)
    query('[data-crumb]').innerHTML =
      next === 'home'
        ? '首页'
        : `首页<span>/</span>${escapeHtml(query('[data-viewer-title]').textContent)}`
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
      <button type="button" class="sample-open" aria-label="用示例生成：${escapeHtml(sample.title)}">
        <img src="/samples/${sample.file}" alt="" loading="lazy" />
        <span class="sample-tag">${escapeHtml(sample.tag)}</span>
      </button>
      <div class="sample-meta">
        <strong>${escapeHtml(sample.title)}</strong>
        <a href="${sample.page}" target="_blank" rel="noopener" title="© ${escapeHtml(sample.artist)} · ${escapeHtml(sample.license)} · Wikimedia Commons">© ${escapeHtml(sample.artist)} · ${escapeHtml(sample.license)}</a>
      </div>`
    card.querySelector('.sample-open').addEventListener('click', () => handlers.onSample(sample))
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
  recordButton.addEventListener('click', () => handlers.onRecord())

  // --- recents -----------------------------------------------------------------
  const recentsHost = query('[data-recents]')
  let recentCount = 0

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
    setTitle(text) {
      query('[data-viewer-title]').textContent = text
      if (page === 'viewer') showPage('viewer')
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
      const badge = query('[data-auto-badge]')
      badge.textContent = auto ? '自动' : '手动'
      badge.classList.toggle('manual', !auto)
    },
    setMotionBarVisible(visible) {
      motionBar.setVisible(visible)
    },
    setRecording(active) {
      recordButton.disabled = active
      recordButton.innerHTML = active ? '录制中…' : `${icon('download', 16)}录制循环`
    },
    disableRecording(reason) {
      recordButton.disabled = true
      recordButton.title = reason
      recordButton.textContent = '不支持录制'
    },
    setStatus(text) {
      statusLabel.textContent = text
      statusLabel.classList.toggle('warning', /⚠/.test(text))
    },
    setBusy(title, detail) {
      if (!title) {
        busy.hidden = true
        progress.hidden = true
        return
      }
      busy.hidden = false
      busyTitle.textContent = title
      busyDetail.textContent = detail || ''
      progress.hidden = true
    },
    setBusyDetail(update) {
      if (typeof update === 'string' || update == null) {
        busyDetail.textContent = update || ''
        return
      }
      busyDetail.textContent = update.text || ''
      if (typeof update.progress === 'number') {
        progress.hidden = false
        progressBar.style.width = `${Math.round(Math.min(1, update.progress) * 100)}%`
      }
    },
    // entries[0] is the render engine; it also drives the badge.
    setHud(entries) {
      const [engine, ...rest] = entries
      // Short label in the badge; the full wording is its tooltip.
      const value = engine?.value ?? '—'
      const sharp = /SHARP 3D/.test(value)
      const warn = /⚠/.test(value)
      engineBadge.textContent = sharp ? 'SHARP · GPU' : warn ? 'LDI · 回退' : /LDI/.test(value) ? 'LDI · 浏览器' : value
      engineBadge.title = value
      engineBadge.className = `engine-badge ${sharp ? 'is-sharp' : warn ? 'is-warn' : ''}`
      hud.innerHTML = rest
        .map((entry) => `<div${entry.label === 'FPS' ? ' data-fps' : ''}><dt>${escapeHtml(entry.label)}</dt><dd>${escapeHtml(entry.value)}</dd></div>`)
        .join('')
    },
    setFps(fps) {
      const node = hud.querySelector('[data-fps] dd')
      if (node) node.textContent = String(fps)
    },
    // { state: 'checking' | 'ready' | 'warming' | 'down', gpu, detail }
    setGpuStatus({ state, gpu, detail }) {
      const dot = query('[data-gpu-dot]')
      dot.className = `dot ${state === 'ready' ? '' : state === 'down' ? 'red' : 'gray'}`
      query('[data-gpu-title]').textContent =
        state === 'ready' ? 'SHARP 就绪' : state === 'warming' ? 'SHARP 预热中' : state === 'down' ? '使用浏览器 LDI' : '检测 GPU 服务…'
      query('[data-gpu-detail]').textContent = detail ?? ''
      query('[data-stat-engine]').textContent =
        state === 'ready' ? 'SHARP' : state === 'warming' ? 'SHARP' : state === 'down' ? 'LDI' : '检测中'
      query('[data-stat-engine-note]').textContent =
        state === 'ready' ? '本机 GPU · 3D 高斯' : state === 'warming' ? '模型预热中，首张会慢一些' : state === 'down' ? '浏览器回退' : ' '
      query('[data-stat-gpu]').textContent = gpu ? gpu.replace(/^NVIDIA (GeForce )?/, '') : '—'
      query('[data-stat-gpu-note]').textContent = gpu ? 'CUDA' : state === 'down' ? '未检测到 GPU 服务' : ' '
    },
    setSessionStats({ count, averageSeconds }) {
      query('[data-stat-count]').textContent = String(count)
      query('[data-stat-time]').textContent = averageSeconds ? `${averageSeconds.toFixed(1)}s` : '—'
      const badge = query('[data-recent-count]')
      badge.hidden = count === 0
      badge.textContent = String(count)
    },
    // { thumbnail (data URL), label, engine, seconds, onOpen }
    addRecent(item) {
      query('[data-recent-empty]')?.remove()
      recentCount += 1
      const card = document.createElement('button')
      card.type = 'button'
      card.className = 'recent-card'
      card.innerHTML = `
        <img src="${item.thumbnail}" alt="" />
        <span class="recent-meta">
          <strong>${escapeHtml(item.label)}</strong>
          <small><span class="engine-chip ${item.engine === 'SHARP' ? 'is-sharp' : ''}">${escapeHtml(item.engine)}</span>${item.seconds.toFixed(1)}s</small>
        </span>`
      card.addEventListener('click', () => item.onOpen())
      recentsHost.prepend(card)
      return recentCount
    }
  }
}

function buildControl(control, settings, onChange) {
  const row = document.createElement('label')
  row.className = `control control-${control.type}`

  const name = document.createElement('span')
  name.className = 'control-label'
  name.textContent = control.label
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
      element.textContent = option.label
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
