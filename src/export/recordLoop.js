// Seamless looping MP4 (WebM fallback) export.
//
// This is the only form this kind of product reliably ships in. A still is not
// convincing and free camera control always finds the angle where the synthesis
// breaks; a short calibrated loop is the artefact people actually share.
//
// The loop is seamless because the camera is driven by PHASE, not by wall-clock
// time. Recording frames at phase i/N for i in [0, N) covers exactly one period
// of a function that is periodic with period 1, so the frame after the last one
// would be the first one.
//
// captureStream(0) plus explicit requestFrame() is used rather than
// captureStream(fps): the latter samples whatever the compositor happens to
// have at each tick, which drops and duplicates frames under load and breaks
// the loop. Explicit frames make the CONTENT independent of render speed; the
// TIMING still needs pacing, see below.
//
// That pacing is the weak point: MediaRecorder stamps frames with wall-clock
// time, so every frame that renders slower than its 33ms slot becomes a hitch
// in the file. A SHARP take measured p50 30ms / p90 41ms per frame — 26 of
// 240 frames late — and a hidden tab stalls it outright. WebCodecs is
// therefore the primary path: each frame is encoded with its exact timestamp
// (i / fps), so the video plays smoothly however long a frame took to render.
// MediaRecorder stays as the fallback for browsers without VideoEncoder.

import { ArrayBufferTarget as Mp4Target, Muxer as Mp4Muxer } from 'mp4-muxer'
import { ArrayBufferTarget as WebmTarget, Muxer as WebmMuxer } from 'webm-muxer'
import { t } from '../i18n/index.js'

const MIME_BY_FORMAT = {
  mp4: ['video/mp4;codecs=avc1', 'video/mp4'],
  webm: ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
}

// The requested format first; if this browser cannot write it, fall back to
// the other one rather than failing the export.
export function pickMimeType(format = 'mp4') {
  if (typeof MediaRecorder === 'undefined') return null
  const order = format === 'webm' ? ['webm', 'mp4'] : ['mp4', 'webm']
  const candidates = order.flatMap((key) => MIME_BY_FORMAT[key])
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) ?? null
}

export function formatSupported(format) {
  return typeof MediaRecorder !== 'undefined' && MIME_BY_FORMAT[format].some((type) => MediaRecorder.isTypeSupported(type))
}

export function extensionFor(mimeType) {
  return mimeType?.startsWith('video/mp4') ? 'mp4' : 'webm'
}

export function isSupported() {
  return typeof MediaRecorder !== 'undefined' && pickMimeType() !== null
}

export async function recordLoop({
  canvas,
  renderFrame,
  seconds = 4,
  fps = 30,
  bitrate = 12_000_000,
  format = 'mp4',
  onProgress
}) {
  const totalFrames = Math.max(2, Math.round(seconds * fps))
  const encoder = await pickEncoder(format, canvas.width, canvas.height, fps, bitrate)
  if (encoder) return encodeLoop({ canvas, renderFrame, fps, totalFrames, encoder, onProgress })
  return recordRealtime({ canvas, renderFrame, fps, totalFrames, bitrate, format, onProgress })
}

// Codec strings: H.264 High / Main / Baseline at level 5.1 (export is capped
// at a 2560px long edge), VP9 profile 0, VP8.
const ENCODERS = {
  mp4: ['avc1.640033', 'avc1.4d0033', 'avc1.420033'],
  webm: ['vp09.00.41.08', 'vp8']
}

async function pickEncoder(format, width, height, fps, bitrate) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return null
  const order = format === 'webm' ? ['webm', 'mp4'] : ['mp4', 'webm']
  for (const container of order) {
    for (const codec of ENCODERS[container]) {
      const config = { codec, width, height, bitrate, framerate: fps, latencyMode: 'quality' }
      if (container === 'mp4') config.avc = { format: 'avc' }
      try {
        const { supported } = await VideoEncoder.isConfigSupported(config)
        if (supported) return { container, config }
      } catch {
        // An unknown codec string can throw instead of answering false.
      }
    }
  }
  return null
}

async function encodeLoop({ canvas, renderFrame, fps, totalFrames, encoder: { container, config }, onProgress }) {
  const { width, height } = config
  const muxer =
    container === 'mp4'
      ? new Mp4Muxer({ target: new Mp4Target(), video: { codec: 'avc', width, height, frameRate: fps }, fastStart: 'in-memory' })
      : new WebmMuxer({ target: new WebmTarget(), video: { codec: config.codec === 'vp8' ? 'V_VP8' : 'V_VP9', width, height, frameRate: fps } })

  let failure = null
  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (error) => {
      failure = error
    }
  })
  videoEncoder.configure(config)

  const frameUs = 1e6 / fps
  try {
    for (let frame = 0; frame < totalFrames; frame += 1) {
      // Exactly one period, as in the realtime path below.
      await renderFrame(frame / totalFrames)
      // preserveDrawingBuffer keeps the canvas readable here.
      const videoFrame = new VideoFrame(canvas, { timestamp: Math.round(frame * frameUs), duration: Math.round(frameUs) })
      videoEncoder.encode(videoFrame, { keyFrame: frame % (fps * 2) === 0 })
      videoFrame.close()
      if (failure) throw failure
      // Backpressure: a 2560px frame is ~25MB raw; never queue more than a few.
      while (videoEncoder.encodeQueueSize > 2) {
        await new Promise((resolve) => videoEncoder.addEventListener('dequeue', resolve, { once: true }))
      }
      onProgress?.({ progress: (frame + 1) / totalFrames, frame, totalFrames })
      // Let the progress bar paint. A MessageChannel hop is not throttled in a
      // background tab the way requestAnimationFrame and setTimeout are.
      await yieldToPage()
    }
    await videoEncoder.flush()
    if (failure) throw failure
  } finally {
    if (videoEncoder.state !== 'closed') videoEncoder.close()
  }

  muxer.finalize()
  const mimeType = container === 'mp4' ? 'video/mp4' : 'video/webm'
  return { blob: new Blob([muxer.target.buffer], { type: mimeType }), mimeType, totalFrames, fps }
}

function yieldToPage() {
  return new Promise((resolve) => {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => resolve()
    channel.port2.postMessage(null)
  })
}

async function recordRealtime({ canvas, renderFrame, fps, totalFrames, bitrate, format, onProgress }) {
  const mimeType = pickMimeType(format)
  if (!mimeType) {
    throw new Error(t('err.recordUnsupported'))
  }

  const stream = canvas.captureStream(0)
  const track = stream.getVideoTracks()[0]
  if (!track) throw new Error(t('err.recordNoTrack'))

  const chunks = []
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: bitrate })
  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) chunks.push(event.data)
  }

  const finished = new Promise((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }))
    recorder.onerror = (event) => reject(event.error ?? new Error(t('err.recordFailed')))
  })

  recorder.start()

  // MediaRecorder stamps each requested frame with WALL-CLOCK time. Frames
  // pushed faster than real time therefore play back too fast: an "8s" loop
  // measured 5.35s with 222 of 240 frames (the encoder also drops frames that
  // arrive in bursts). Each frame is released at its own slot instead, so the
  // file runs at the loop's real length. A frame that renders slower than its
  // slot is late, never early — the video can only stretch, not speed up.
  const frameMs = 1000 / fps
  const startedAt = performance.now()

  try {
    for (let frame = 0; frame < totalFrames; frame += 1) {
      // Exactly one period. Never reaches 1, so the loop does not repeat a
      // frame at the join.
      // May be async: a splat renderer has to wait for its depth sort.
      await renderFrame(frame / totalFrames)
      const wait = startedAt + frame * frameMs - performance.now()
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
      track.requestFrame()
      onProgress?.({ progress: (frame + 1) / totalFrames, frame, totalFrames })
      await nextTick()
    }
  } finally {
    recorder.stop()
    track.stop()
  }

  return { blob: await finished, mimeType, totalFrames, fps }
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  // Revoking immediately can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

function nextTick() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}
