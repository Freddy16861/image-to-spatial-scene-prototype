import { CAMERA_PATHS, MANUAL_MODES, PATH_IDS } from '../config/cameraPaths.js'
import { renderIcon } from './motionIcons.js'

// On-canvas motion control bar.
//
// Replaces the「运动方式」dropdown in the side panel. Motion is the thing the
// user is actually looking at while they change it, so the control belongs over
// the image, not in a settings list they have to look away to reach.
//
// Manual modes (pointer, drag) sit at the far right behind a divider: they are
// debug tools. Preset paths are calibrated so they cannot exceed the fill band;
// free dragging cannot be, and will always find the angle where the synthesis
// breaks.

const IDLE_FADE_SECONDS = 2.5

export function createMotionBar(host, settings, onChange) {
  const bar = document.createElement('div')
  bar.className = 'motionbar'

  const buttons = new Map()
  const entries = [
    ...PATH_IDS.map((id) => ({ id, label: CAMERA_PATHS[id].label, hint: CAMERA_PATHS[id].describe })),
    { divider: true },
    ...Object.entries(MANUAL_MODES).map(([id, mode]) => ({
      id,
      label: mode.label,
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
    button.innerHTML = renderIcon(entry.id)
    button.setAttribute('aria-label', entry.label)
    button.dataset.mode = entry.id

    const tip = document.createElement('span')
    tip.className = 'motionbar-tip'
    tip.innerHTML = `<strong>${entry.label}</strong>${entry.hint ? `<em>${entry.hint}</em>` : ''}`
    button.append(tip)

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
      button.classList.toggle('active', key === id)
    }
  }
  setActive(settings.motionMode)

  // Fade out when the pointer leaves the canvas, so a recording or a long look
  // is not permanently overlaid with chrome.
  let idleTimer = null
  const wake = () => {
    bar.classList.remove('idle')
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => bar.classList.add('idle'), IDLE_FADE_SECONDS * 1000)
  }
  host.addEventListener('pointermove', wake)
  host.addEventListener('pointerleave', () => {
    clearTimeout(idleTimer)
    bar.classList.add('idle')
  })
  wake()

  return {
    element: bar,
    setActive,
    setVisible(visible) {
      bar.hidden = !visible
    }
  }
}
