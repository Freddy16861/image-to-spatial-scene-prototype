import { CAMERA_PATHS, MANUAL_MODES, PATH_IDS } from '../config/cameraPaths.js'
import { renderIcon } from './motionIcons.js'
import { t, tOr } from '../i18n/index.js'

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

  const buttons = new Map()
  const entries = [
    ...PATH_IDS.map((id) => ({
      id,
      label: () => tOr(`path.${id}`, CAMERA_PATHS[id].label),
      hint: () => tOr(`path.${id}.describe`, CAMERA_PATHS[id].describe)
    })),
    { divider: true },
    ...Object.entries(MANUAL_MODES).map(([id, mode]) => ({
      id,
      label: () => tOr(`path.${id}`, mode.label),
      hint: () => t('motion.debugHint'),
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
    button.innerHTML = `${renderIcon(entry.id)}<span></span>`
    button.dataset.mode = entry.id
    button.setAttribute('aria-pressed', 'false')

    button.addEventListener('click', () => {
      setActive(entry.id)
      onChange(entry.id)
    })

    buttons.set(entry.id, { button, entry })
    bar.append(button)
  }

  function translate() {
    bar.setAttribute('aria-label', t('motion.label'))
    for (const { button, entry } of buttons.values()) {
      const label = entry.label()
      button.querySelector('span').textContent = label
      button.title = `${label}: ${entry.hint()}`
    }
  }
  translate()

  host.append(bar)

  function setActive(id) {
    for (const [key, { button }] of buttons) {
      const active = key === id
      button.classList.toggle('active', active)
      button.setAttribute('aria-pressed', String(active))
    }
  }
  setActive(settings.motionMode)

  return {
    element: bar,
    setActive,
    translate,
    setVisible(visible) {
      bar.hidden = !visible
    }
  }
}
