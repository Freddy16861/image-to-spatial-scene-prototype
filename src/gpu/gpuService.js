// Client for the local GPU service (depth-service), reached through the Vite
// proxy at /gpu. Photographs go to 127.0.0.1 only.
//
// Every failure resolves to a reason instead of throwing past the caller: the
// app must always know WHY it is on the LDI fallback and say so. The reason is
// a thunk so it follows the UI language when that changes.
// Silent downgrades are the bug class this project has shipped most often.

import { t } from '../i18n/index.js'

const BASE = '/gpu'

// { available, gpu, reason, warmup }
export async function probeGpuService({ timeoutMs = 1500 } = {}) {
  try {
    const response = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(timeoutMs) })
    // Through the Vite proxy a service that is not running shows up as a 5xx
    // from the proxy, not as a network error, so read it as "not running".
    if (response.status >= 500) return { available: false, reason: () => t('err.gpuDown') }
    if (!response.ok) return { available: false, reason: () => t('err.gpuStatus', { status: response.status }) }
    const health = await response.json()
    if (!health.splat) {
      return { available: false, gpu: health.gpu, reason: () => t('err.gpuNoCuda', { device: health.device }) }
    }
    return { available: true, gpu: health.gpu, warmup: health.warmup, reason: null }
  } catch (error) {
    const reason = error?.name === 'TimeoutError' ? () => t('err.gpuTimeout') : () => t('err.gpuNotStarted')
    return { available: false, reason }
  }
}

// Sends the working-resolution photograph, returns the SHARP splat.
//   { bytes: ArrayBuffer (binary 3DGS PLY, OpenCV axes), info: {...} }
export async function requestSplat(canvas, { signal } = {}) {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
  const form = new FormData()
  form.append('image', blob, 'photo.png')

  const started = performance.now()
  const response = await fetch(`${BASE}/splat`, { method: 'POST', body: form, signal })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(t('err.sharpFailed', { status: response.status, detail: detail.slice(0, 160) }))
  }
  const info = JSON.parse(response.headers.get('X-Splat') ?? '{}')
  const bytes = await response.arrayBuffer()
  info.roundTripMs = Math.round(performance.now() - started)
  return { bytes, info }
}
