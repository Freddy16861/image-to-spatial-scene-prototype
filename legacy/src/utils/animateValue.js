export function animateValue({
  from,
  to,
  duration,
  onUpdate,
  onComplete
}) {
  const started = performance.now()
  let frame = 0

  function tick(now) {
    const t = Math.min(1, (now - started) / Math.max(1, duration * 1000))
    const eased = easeInOutCubic(t)
    onUpdate(from + (to - from) * eased)

    if (t < 1) {
      frame = requestAnimationFrame(tick)
    } else {
      onComplete?.()
    }
  }

  frame = requestAnimationFrame(tick)

  return () => cancelAnimationFrame(frame)
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
}
