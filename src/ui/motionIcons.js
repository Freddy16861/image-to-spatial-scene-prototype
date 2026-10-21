// Line icons for the motion control bar. 24x24 viewBox, currentColor stroke.
// Each one draws what the camera does, not a generic play/pause symbol — the
// bar has a dozen entries and users pick by shape before they read the tooltip.

const frame = '<rect x="4" y="6" width="16" height="12" rx="1.5"/>'

export const MOTION_ICONS = {
  // ---------------------------------------------------------------------------
  // 经典移动 —— 双向箭头，一眼看出走哪条轴
  // ---------------------------------------------------------------------------
  // No frame around these. The bar sits over the image, and a rectangle drawn
  // around every glyph made all twelve read as "a picture" first and as a
  // direction second — the shapes only start differing inside the box, which is
  // the smallest part of the icon.
  vertical: `<path d="M12 5v14"/><path d="m8.5 8.5 3.5-3.5 3.5 3.5"/><path d="m8.5 15.5 3.5 3.5 3.5-3.5"/>`,
  horizontal: `<path d="M5 12h14"/><path d="m8.5 8.5-3.5 3.5 3.5 3.5"/><path d="m15.5 8.5 3.5 3.5-3.5 3.5"/>`,
  // Closed loop with an arrowhead: motion that returns to where it began.
  circle: `<path d="M19 12a7 7 0 1 1-3.6-6.1"/><path d="m15.4 2.2v3.7h-3.7"/>`,
  // A circle seen edge on, i.e. the same loop lying in the horizontal plane,
  // with the subject at its centre — swinging around rather than past.
  perspective: `<ellipse cx="12" cy="12" rx="8.5" ry="4"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><path d="M20.5 12a8.5 4 0 0 1-2.5 2.8"/>`,

  // ---------------------------------------------------------------------------
  // 缩放与位置移动
  // ---------------------------------------------------------------------------
  // Corners pointing INWARD = the frame closes in = 放大. Outward = 缩小. The
  // Directional variants are plain travel arrows: they change camera position,
  // not image scale.
  zoomIn: `<path d="M4 9V4h5"/><path d="M20 9V4h-5"/><path d="M4 15v5h5"/><path d="M20 15v5h-5"/><path d="m9 9 2.2 2.2M15 9l-2.2 2.2M9 15l2.2-2.2M15 15l-2.2-2.2"/>`,
  zoomOut: `<path d="M9 4H4v5"/><path d="M15 4h5v5"/><path d="M9 20H4v-5"/><path d="M15 20h5v-5"/><path d="m11.2 11.2-6 -6M12.8 11.2l6-6M11.2 12.8l-6 6M12.8 12.8l6 6"/>`,
  zoomLeft: `<path d="M18.5 18.5 6 6"/><path d="M6 11V6h5"/><path d="M16.5 15.5c1.7-2.2 1.5-4.5-.5-6.5"/>`,
  zoomRight: `<path d="M5.5 18.5 18 6"/><path d="M13 6h5v5"/><path d="M7.5 15.5C5.8 13.3 6 11 8 9"/>`,
  zoomUp: `<path d="M12 19V5"/><path d="m7.5 9.5 4.5-4.5 4.5 4.5"/><path d="M8.5 17c-2-2-2-4.3-.5-6"/>`,

  // Layered planes, no motion.
  staticDepth: `<path d="M4 17h16"/><path d="M6 12.5h12"/><path d="M8 8h8"/>`,

  // ---------------------------------------------------------------------------
  // 旧 id 的图标，只在旧存档 / 旧录制链接命中时用到
  // ---------------------------------------------------------------------------
  cinematicDolly: `${frame}<path d="M9 10.5 15 12l-6 1.5"/><path d="M12 3.5v1.5M12 19v1.5"/>`,
  horizontalTruck: `${frame}<path d="M7.5 12h9"/><path d="m9.5 10-2 2 2 2"/><path d="m14.5 10 2 2-2 2"/>`,
  verticalSway: `${frame}<path d="M12 8.5v7"/><path d="m10 10.5 2-2 2 2"/><path d="m10 13.5 2 2 2-2"/>`,
  gentleOrbit: `${frame}<circle cx="12" cy="12" r="3.2"/><circle cx="15.2" cy="12" r="1.1" fill="currentColor" stroke="none"/>`,
  ellipticalOrbit: `${frame}<ellipse cx="12" cy="12" rx="4.6" ry="2.2"/><circle cx="16.6" cy="12" r="1.1" fill="currentColor" stroke="none"/>`,
  dollyIn: `${frame}<path d="M8 12h3.2M12.8 12H16"/><path d="m9.8 10.3 1.7 1.7-1.7 1.7"/><path d="m14.2 10.3-1.7 1.7 1.7 1.7"/>`,
  dollyOut: `${frame}<path d="M7.5 12h3M13.5 12h3"/><path d="m9.2 13.7-1.7-1.7 1.7-1.7"/><path d="m14.8 13.7 1.7-1.7-1.7-1.7"/>`,
  zoomFocus: `${frame}<circle cx="11.3" cy="11.3" r="2.8"/><path d="m13.4 13.4 2.3 2.3"/>`,
  subjectFocus: `${frame}<circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/><path d="m10.3 10.3-1.9-1.4M13.7 10.3l1.9-1.4M10.3 13.7l-1.9 1.4M13.7 13.7l1.9 1.4"/>`,
  floatingDrift: `${frame}<path d="M7.5 13.6c1.6 0 1.6-3.2 3.2-3.2s1.6 3.2 3.2 3.2 1.6-3.2 2.6-3.2"/>`,
  pushPull: `${frame}<path d="M12 9v6"/><path d="m10.3 10.7 1.7-1.7 1.7 1.7"/><path d="M9 15.5h6"/>`,
  sway: `${frame}<path d="M7.5 12h9"/><path d="m9.5 10-2 2 2 2"/><path d="m14.5 10 2 2-2 2"/>`,
  orbit: `${frame}<circle cx="12" cy="12" r="3.2"/>`,
  dolly: `${frame}<path d="M9 10.5 15 12l-6 1.5"/>`,

  // Cursor.
  pointer: `${frame}<path d="m10.4 9.4 4.8 3-2 .6-.9 2z"/>`,
  // Hand / drag.
  drag: `${frame}<path d="M10 14.4V10a.9.9 0 0 1 1.8 0v3.4"/><path d="M11.8 12.4a.9.9 0 0 1 1.8 0v1.6"/><path d="M13.6 13.2a.9.9 0 0 1 1.8 0v1.4a2.4 2.4 0 0 1-2.4 2.4h-1.3a2.6 2.6 0 0 1-2.5-1.9"/>`
}

export function renderIcon(id) {
  const body = MOTION_ICONS[id] ?? MOTION_ICONS.staticDepth
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
}
