export function resizeImageToCanvas(source, maxSize) {
  const width = source.naturalWidth || source.videoWidth || source.width
  const height = source.naturalHeight || source.videoHeight || source.height
  const scale = Math.min(1, maxSize / Math.max(width, height))

  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))

  const ctx = canvas.getContext('2d', {
    willReadFrequently: true
  })

  ctx.drawImage(source, 0, 0, canvas.width, canvas.height)

  return {
    canvas,
    width: canvas.width,
    height: canvas.height,
    scale
  }
}
