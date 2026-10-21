// Client for the local GPU service (depth-service), reached through the Vite
// proxy at /gpu. Photographs go to 127.0.0.1 only.
//
// Every failure resolves to a reason string instead of throwing past the
// caller: the app must always know WHY it is on the LDI fallback and say so.
// Silent downgrades are the bug class this project has shipped most often.

const BASE = '/gpu'

// { available, gpu, reason, warmup }
export async function probeGpuService({ timeoutMs = 1500 } = {}) {
  try {
    const response = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(timeoutMs) })
    // Through the Vite proxy a service that is not running shows up as a 5xx
    // from the proxy, not as a network error, so read it as "not running".
    if (response.status >= 500) return { available: false, reason: 'GPU 服务未启动或连不上（用 start-server.bat 启动）' }
    if (!response.ok) return { available: false, reason: `GPU 服务返回 ${response.status}` }
    const health = await response.json()
    if (!health.splat) {
      return { available: false, gpu: health.gpu, reason: `GPU 服务在 ${health.device} 上运行，没有 CUDA，跑不了 SHARP` }
    }
    return { available: true, gpu: health.gpu, warmup: health.warmup, reason: null }
  } catch (error) {
    const reason = error?.name === 'TimeoutError' ? 'GPU 服务无响应' : 'GPU 服务未启动（用 start-server.bat 启动）'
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
    throw new Error(`SHARP 失败（${response.status}）${detail.slice(0, 160)}`)
  }
  const info = JSON.parse(response.headers.get('X-Splat') ?? '{}')
  const bytes = await response.arrayBuffer()
  info.roundTripMs = Math.round(performance.now() - started)
  return { bytes, info }
}
