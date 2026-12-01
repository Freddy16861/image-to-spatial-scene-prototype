// Same-origin GPU client: local depth-service or the cloud task gateway.
// Cloud builds disclose transfer to the VPS and Modal in the interface.
//
// Every failure resolves to a reason instead of throwing past the caller: the
// app must always know WHY it is on the LDI fallback and say so. The reason is
// a thunk so it follows the UI language when that changes.
// Silent downgrades are the bug class this project has shipped most often.

import { t } from '../i18n/index.js'

const BASE = '/gpu'
let transport = 'direct'

// { available, gpu, reason, warmup }
export async function probeGpuService({ timeoutMs = 10000 } = {}) {
  try {
    const response = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(timeoutMs) })
    // Through the Vite proxy a service that is not running shows up as a 5xx
    // from the proxy, not as a network error, so read it as "not running".
    if (response.status >= 500) return { available: false, reason: () => t('err.gpuDown') }
    if (!response.ok) return { available: false, reason: () => t('err.gpuStatus', { status: response.status }) }
    const health = await response.json()
    transport = health.transport ?? 'direct'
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
export async function requestSplat(canvas, { signal, onStatus } = {}) {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
  const form = new FormData()
  form.append('image', blob, 'photo.png')

  const started = performance.now()
  let response
  if (transport === 'jobs') {
    const submitted = await fetch(`${BASE}/jobs`, { method: 'POST', body: form, signal })
    if (!submitted.ok) throw new Error((await submitted.json()).detail ?? `HTTP ${submitted.status}`)
    const job = await submitted.json()
    const deadline = performance.now() + 600000
    while (true) {
      if (performance.now() > deadline) throw new Error(t('cloud.timeout'))
      const polled = await fetch(`${BASE}/jobs/${job.id}`, { signal })
      if (!polled.ok) throw new Error((await polled.json()).detail ?? `HTTP ${polled.status}`)
      const status = await polled.json()
      onStatus?.(() => t(`cloud.${status.state}`))
      if (status.state === 'ready') break
      if (status.state === 'failed' || status.state === 'expired') throw new Error(status.error ?? t('cloud.timeout'))
      await new Promise((resolve) => setTimeout(resolve, 1500))
      signal?.throwIfAborted()
    }
    onStatus?.(() => t('cloud.downloading'))
    response = await fetch(`${BASE}/jobs/${job.id}/result`, { signal })
  } else {
    response = await fetch(`${BASE}/splat`, { method: 'POST', body: form, signal })
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(t('err.sharpFailed', { status: response.status, detail: detail.slice(0, 160) }))
  }
  const info = JSON.parse(response.headers.get('X-Splat') ?? '{}')
  const bytes = await response.arrayBuffer()
  info.roundTripMs = Math.round(performance.now() - started)
  return { bytes, info }
}
