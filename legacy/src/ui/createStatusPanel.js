import { sampleCatalog } from '../config/params.js'

export function createStatusPanel(root, callbacks) {
  const panel = document.createElement('section')
  panel.className = 'top-panel'
  panel.innerHTML = `
    <div class="title-row">
      <h1>Image to Spatial Scene</h1>
      <span class="status-pill">pending-validation</span>
    </div>
    <div class="control-row">
      <select data-role="depth-mode">
        <option value="heuristic">heuristic fallback</option>
        <option value="real">real model depth</option>
      </select>
      <button class="action-button" data-role="gather">Gather</button>
    </div>
    <div class="control-row">
      <select data-role="render-mode">
        <option value="layered">Layered Spatial Scene</option>
        <option value="mesh">Textured Depth Mesh</option>
        <option value="points">Point Cloud</option>
        <option value="hybrid">Mesh + Point Cloud Hybrid</option>
      </select>
      <button class="action-button" data-role="view-front">Front</button>
    </div>
    <div class="button-grid view-grid">
      <button class="action-button" data-role="view-left">5° Left</button>
      <button class="action-button" data-role="view-right">5° Right</button>
    </div>
    <div class="control-row">
      <select data-role="sample"></select>
      <label class="file-button">
        Upload Image
        <input data-role="upload" type="file" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" />
      </label>
    </div>
    <div class="button-grid">
      <button class="action-button" data-role="view-dolly">Dolly In</button>
      <button class="action-button" data-role="restore">Restore</button>
    </div>
    <div class="status-grid">
      ${metric('modelStatus', 'Model status')}
      ${metric('resolution', 'Image resolution')}
      ${metric('pointCount', 'Point count')}
      ${metric('generationTime', 'Generation time')}
      ${metric('fps', 'FPS')}
      ${metric('capability', 'WebGPU / WebGL')}
    </div>
  `

  const sampleSelect = panel.querySelector('[data-role="sample"]')
  const depthModeSelect = panel.querySelector('[data-role="depth-mode"]')
  const renderModeSelect = panel.querySelector('[data-role="render-mode"]')
  for (const sample of sampleCatalog) {
    const option = document.createElement('option')
    option.value = sample.id
    option.textContent = sample.label
    sampleSelect.append(option)
  }

  sampleSelect.addEventListener('change', () => callbacks.onSampleChange(sampleSelect.value))
  depthModeSelect.addEventListener('change', () => callbacks.onDepthModeChange(depthModeSelect.value))
  renderModeSelect.addEventListener('change', () => callbacks.onRenderModeChange(renderModeSelect.value))
  panel.querySelector('[data-role="upload"]').addEventListener('change', (event) => {
    const [file] = event.target.files
    if (file) callbacks.onUpload(file)
    event.target.value = ''
  })
  panel.querySelector('[data-role="gather"]').addEventListener('click', () => callbacks.onGather())
  panel.querySelector('[data-role="view-front"]').addEventListener('click', () => callbacks.onView('front'))
  panel.querySelector('[data-role="view-left"]').addEventListener('click', () => callbacks.onView('left'))
  panel.querySelector('[data-role="view-right"]').addEventListener('click', () => callbacks.onView('right'))
  panel.querySelector('[data-role="view-dolly"]').addEventListener('click', () => callbacks.onView('dolly'))
  panel.querySelector('[data-role="restore"]').addEventListener('click', () => callbacks.onRestore())

  root.append(panel)

  const elements = {
    panel,
    sampleSelect,
    depthModeSelect,
    renderModeSelect,
    modelStatus: panel.querySelector('[data-metric="modelStatus"]'),
    resolution: panel.querySelector('[data-metric="resolution"]'),
    pointCount: panel.querySelector('[data-metric="pointCount"]'),
    generationTime: panel.querySelector('[data-metric="generationTime"]'),
    fps: panel.querySelector('[data-metric="fps"]'),
    capability: panel.querySelector('[data-metric="capability"]')
  }

  return {
    setSample(id) {
      sampleSelect.value = id
    },
    setDepthMode(mode) {
      depthModeSelect.value = mode
    },
    setRenderMode(mode) {
      renderModeSelect.value = mode
    },
    update(values) {
      for (const [key, value] of Object.entries(values)) {
        if (elements[key]) {
          elements[key].textContent = value
        }
      }
    },
    dispose() {
      panel.remove()
    }
  }
}

function metric(key, label) {
  return `
    <div class="metric">
      <span class="metric-label">${label}</span>
      <span class="metric-value" data-metric="${key}">-</span>
    </div>
  `
}
