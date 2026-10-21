// Seamless looping WebM export.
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

const MIME_CANDIDATES = [
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm'
]

export function pickMimeType() {
  if (typeof MediaRecorder === 'undefined') return null
  return MIME_CANDIDATES.find((type) => MediaRecorder.isTypeSupported(type)) ?? null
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
  onProgress
}) {
  const mimeType = pickMimeType()
  if (!mimeType) {
    throw new Error('这个浏览器不支持 MediaRecorder / WebM 录制')
  }

  const totalFrames = Math.max(2, Math.round(seconds * fps))
  const stream = canvas.captureStream(0)
  const track = stream.getVideoTracks()[0]
  if (!track) throw new Error('无法从 canvas 取得视频轨道')

  const chunks = []
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: bitrate })
  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) chunks.push(event.data)
  }

  const finished = new Promise((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }))
    recorder.onerror = (event) => reject(event.error ?? new Error('录制失败'))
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
