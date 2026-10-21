// Minimal overlay UI. Controls are declared as data so each one knows whether
// it is free (uniform update) or expensive (CPU rebuild / re-inference).

import { FOV_MAX, FOV_MIN } from '../config/parallaxBudget.js'
import { createMotionBar } from './createMotionBar.js'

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

export function createInterface(root, settings, handlers) {
  const shell = document.createElement('main')
  shell.className = 'shell'

  const stageFrame = document.createElement('section')
  stageFrame.className = 'stage-frame'
  stageFrame.setAttribute('aria-label', '效果预览')

  const canvas = document.createElement('canvas')
  canvas.className = 'stage'
  stageFrame.append(canvas)
  shell.append(stageFrame)

  shell.insertAdjacentHTML(
    'beforeend',
    `
    <header class="brand">
      <h1>Image to Spatial Scene</h1>
      <p class="tagline">单张照片 → 3D 空间 → 真视差</p>
    </header>

    <div class="dropzone" data-dropzone>
      <div class="dropzone-inner">
        <strong>把照片拖到这里</strong>
        <span>或者</span>
        <div class="dropzone-actions">
          <button class="primary" data-pick>选择图片</button>
          <button class="ghost" data-sample>用示例照片</button>
        </div>
        <p class="dropzone-hint">
          有明确前后景层次的场景效果最好——室内走廊、街景、桌上的物件。<br />
          正面平拍的墙面、店招、文档几乎没有深度可用，出不来视差。
        </p>
        <small>JPG / PNG / WEBP · 全程本机推理：有 NVIDIA 显卡时走本地 GPU 服务（SHARP），否则在浏览器里跑；图片不会离开这台电脑</small>
      </div>
    </div>

    <section class="panel collapsed" data-panel>
      <div class="panel-head">
        <span data-status>高级设置</span>
        <span class="auto-badge" data-auto-badge>自动</span>
        <button class="chevron" data-collapse aria-label="展开">▾</button>
      </div>
      <div class="panel-body" data-controls>
        <button class="ghost restore" data-restore-auto>恢复自动</button>
      </div>
      <div class="panel-foot">
        <button class="primary" data-pick2>更换图片</button>
        <button class="ghost" data-recenter>回到正视</button>
        <button class="ghost" data-shot title="把当前画面存成 PNG">存图</button>
        <button class="ghost" data-fixture title="导出照片 + 原始深度，供 verification/visual-regression.mjs 复现">导出诊断包</button>
      </div>
      <div class="panel-foot export">
        <select data-seconds title="循环时长">
          <option value="4">4 秒</option>
          <option value="6">6 秒</option>
          <option value="8" selected>8 秒</option>
          <option value="12">12 秒</option>
        </select>
        <button class="primary" data-record>录制循环</button>
      </div>
    </section>

    <div class="legend" data-legend hidden>
      <span><i style="background:#ff2d4a"></i>已裁切（洞由背景层填补）</span>
      <span><i style="background:#ffd23d"></i>未裁切但跨深度大（会被拉成涂抹块）</span>
    </div>

    <footer class="hud" data-hud></footer>

    <div class="busy" data-busy hidden>
      <div class="busy-card">
        <div class="spinner"></div>
        <strong data-busy-title>处理中</strong>
        <small data-busy-detail></small>
        <div class="progress" data-progress hidden><i data-progress-bar></i></div>
      </div>
    </div>

    <input type="file" accept="image/jpeg,image/png,image/webp" hidden data-file />
  `
  )

  root.append(shell)

  const motionBar = createMotionBar(shell, settings, (mode) => {
    settings.motionMode = mode
    handlers.onSettingChange('motionMode', mode, 'live')
  })

  const query = (selector) => shell.querySelector(selector)
  const fileInput = query('[data-file]')
  const dropzone = query('[data-dropzone]')
  const panel = query('[data-panel]')
  const controlsHost = query('[data-controls]')
  const statusLabel = query('[data-status]')
  const hud = query('[data-hud]')
  const busy = query('[data-busy]')
  const busyTitle = query('[data-busy-title]')
  const busyDetail = query('[data-busy-detail]')
  const progress = query('[data-progress]')
  const progressBar = query('[data-progress-bar]')

  // Keep a handle per control so auto-derived values can be written back into
  // the widgets — otherwise the panel would show stale numbers that disagree
  // with what the pipeline is actually using.
  const controlNodes = new Map()
  for (const control of CONTROLS) {
    const { row, sync } = buildControl(control, settings, handlers.onSettingChange)
    controlNodes.set(control.key, sync)
    controlsHost.append(row)
  }

  query('[data-restore-auto]').addEventListener('click', () => handlers.onRestoreAuto())

  const pick = () => fileInput.click()
  query('[data-pick]').addEventListener('click', pick)
  query('[data-pick2]').addEventListener('click', pick)
  query('[data-sample]').addEventListener('click', () => handlers.onSample())
  query('[data-recenter]').addEventListener('click', () => handlers.onRecenter())
  query('[data-shot]').addEventListener('click', () => handlers.onScreenshot())
  query('[data-fixture]').addEventListener('click', () => handlers.onExportFixture())

  const secondsSelect = query('[data-seconds]')
  const recordButton = query('[data-record]')
  secondsSelect.value = String(settings.loopSeconds)
  secondsSelect.addEventListener('change', () => {
    settings.loopSeconds = Number(secondsSelect.value)
  })
  recordButton.addEventListener('click', () => handlers.onRecord())
  query('[data-collapse]').addEventListener('click', () => panel.classList.toggle('collapsed'))

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0]
    if (file) handlers.onFile(file)
    fileInput.value = ''
  })

  shell.addEventListener('dragover', (event) => {
    event.preventDefault()
    shell.classList.add('dragging')
  })
  shell.addEventListener('dragleave', (event) => {
    if (event.relatedTarget === null) shell.classList.remove('dragging')
  })
  shell.addEventListener('drop', (event) => {
    event.preventDefault()
    shell.classList.remove('dragging')
    const file = event.dataTransfer?.files?.[0]
    if (file) handlers.onFile(file)
  })

  return {
    canvas,
    stageFrame,
    hideDropzone() {
      dropzone.hidden = true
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
      recordButton.textContent = active ? '录制中…' : '录制循环'
    },
    disableRecording(reason) {
      recordButton.disabled = true
      recordButton.title = reason
      recordButton.textContent = '不支持录制'
    },
    setStatus(text) {
      statusLabel.textContent = text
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
    setHud(entries) {
      hud.innerHTML = entries
        .map((entry) => `<span><em>${entry.label}</em>${entry.value}</span>`)
        .join('')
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
