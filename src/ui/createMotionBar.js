import { CAMERA_PATHS, MANUAL_MODES, PATH_IDS } from '../config/cameraPaths.js'
import { renderIcon } from './motionIcons.js'

// Camera-path toolbar, directly under the stage.
//
// It used to float over the image as icon-only buttons that faded out after
// 2.5s; users picked by shape and hovered for the name. Under the stage it can
// stay visible and carry a text label, so a path is chosen by reading, not by
// guessing — the recorder captures the canvas only, so nothing here ever ends
// up in an export.
//
// Manual modes (pointer, drag) sit at the end behind a divider: they are debug
// tools. Preset paths are calibrated; free dragging cannot be, and will always
// find the angle where the synthesis breaks.

export function createMotionBar(host, settings, onChange) {
  const bar = document.createElement('div')
  bar.className = 'motionbar'
  bar.setAttribute('role', 'toolbar')
  bar.setAttribute('aria-label', '运镜方式')

  const buttons = new Map()
  const entries = [
    ...PATH_IDS.map((id) => ({ id, label: CAMERA_PATHS[id].label, hint: CAMERA_PATHS[id].describe })),
    { divider: true },
    ...Object.entries(MANUAL_MODES).map(([id, mode]) => ({
      id,
      label: mode.label.replace('（调试）', ''),
      hint: '调试用：自由控制无法标定，总能找到合成崩掉的角度',
      manual: true
    }))
  ]

  for (const entry of entries) {
    if (entry.divider) {
      const divider = document.createElement('span')
      divider.className = 'motionbar-divider'
      bar.append(divider)
      continue
    }

    const button = document.createElement('button')
    button.type = 'button'
    button.className = `motionbar-btn${entry.manual ? ' manual' : ''}`
    button.innerHTML = `${renderIcon(entry.id)}<span>${entry.label}</span>`
    button.title = entry.hint ? `${entry.label}：${entry.hint}` : entry.label
    button.dataset.mode = entry.id
    button.setAttribute('aria-pressed', 'false')

    button.addEventListener('click', () => {
      setActive(entry.id)
      onChange(entry.id)
    })

    buttons.set(entry.id, button)
    bar.append(button)
  }

  host.append(bar)

  function setActive(id) {
    for (const [key, button] of buttons) {
      const active = key === id
      button.classList.toggle('active', active)
      button.setAttribute('aria-pressed', String(active))
    }
  }
  setActive(settings.motionMode)

  return {
    element: bar,
    setActive,
    setVisible(visible) {
      bar.hidden = !visible
    }
  }
}
