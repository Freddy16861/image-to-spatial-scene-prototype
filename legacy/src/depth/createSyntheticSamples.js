import { sampleCatalog } from '../config/params.js'

export function createSyntheticSampleImage(sampleId, size = 960) {
  const sample = sampleCatalog.find((item) => item.id === sampleId) || sampleCatalog[0]
  const canvas = document.createElement('canvas')
  const aspect = sample.id === 'portrait' ? 0.72 : sample.id === 'street-block' ? 1.45 : 1.25
  canvas.width = Math.round(size * aspect)
  canvas.height = size

  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  drawBackground(ctx, canvas.width, canvas.height, sample.id)

  if (sample.id === 'indoor-room') drawIndoor(ctx, canvas.width, canvas.height)
  if (sample.id === 'street-block') drawStreet(ctx, canvas.width, canvas.height)
  if (sample.id === 'portrait') drawPortrait(ctx, canvas.width, canvas.height)
  if (sample.id === 'product') drawProduct(ctx, canvas.width, canvas.height)
  if (sample.id === 'botanical') drawBotanical(ctx, canvas.width, canvas.height)

  return {
    canvas,
    image: canvas,
    label: sample.label,
    id: sample.id,
    width: canvas.width,
    height: canvas.height,
    depthPreset: sample.depthPreset
  }
}

function drawBackground(ctx, width, height, sampleId) {
  const gradient = ctx.createLinearGradient(0, 0, 0, height)
  gradient.addColorStop(0, sampleId === 'botanical' ? '#8fb5b0' : '#526579')
  gradient.addColorStop(0.55, sampleId === 'product' ? '#59616b' : '#2d3843')
  gradient.addColorStop(1, '#121820')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, width, height)
}

function drawIndoor(ctx, width, height) {
  ctx.fillStyle = '#536474'
  ctx.fillRect(0, height * 0.18, width, height * 0.52)
  ctx.fillStyle = '#2f3a44'
  ctx.beginPath()
  ctx.moveTo(width * 0.08, height * 0.7)
  ctx.lineTo(width * 0.92, height * 0.7)
  ctx.lineTo(width, height)
  ctx.lineTo(0, height)
  ctx.closePath()
  ctx.fill()

  drawWindow(ctx, width * 0.12, height * 0.24, width * 0.24, height * 0.3)
  drawWindow(ctx, width * 0.65, height * 0.2, width * 0.2, height * 0.24)

  ctx.fillStyle = '#a56f82'
  roundRect(ctx, width * 0.35, height * 0.48, width * 0.3, height * 0.15, 18)
  ctx.fill()
  ctx.fillStyle = '#c7a07a'
  roundRect(ctx, width * 0.32, height * 0.62, width * 0.38, height * 0.08, 12)
  ctx.fill()
  ctx.fillStyle = '#5f7b76'
  roundRect(ctx, width * 0.72, height * 0.52, width * 0.1, height * 0.23, 12)
  ctx.fill()
  ctx.fillStyle = '#bca071'
  roundRect(ctx, width * 0.18, height * 0.78, width * 0.64, height * 0.08, 18)
  ctx.fill()
  ctx.strokeStyle = '#1d2830'
  ctx.lineWidth = 5
  ctx.beginPath()
  ctx.moveTo(width * 0.5, height * 0.18)
  ctx.lineTo(width * 0.5, height * 0.7)
  ctx.moveTo(width * 0.08, height * 0.7)
  ctx.lineTo(width * 0.5, height * 0.18)
  ctx.moveTo(width * 0.92, height * 0.7)
  ctx.lineTo(width * 0.5, height * 0.18)
  ctx.stroke()
}

function drawStreet(ctx, width, height) {
  ctx.fillStyle = '#34434f'
  ctx.fillRect(0, height * 0.22, width, height * 0.4)
  ctx.fillStyle = '#171d25'
  ctx.beginPath()
  ctx.moveTo(width * 0.4, height * 0.58)
  ctx.lineTo(width * 0.6, height * 0.58)
  ctx.lineTo(width * 0.86, height)
  ctx.lineTo(width * 0.14, height)
  ctx.closePath()
  ctx.fill()

  drawBuilding(ctx, width * 0.04, height * 0.16, width * 0.22, height * 0.52, '#58606b')
  drawBuilding(ctx, width * 0.27, height * 0.24, width * 0.18, height * 0.38, '#49545e')
  drawBuilding(ctx, width * 0.64, height * 0.18, width * 0.25, height * 0.5, '#66707c')
  drawBuilding(ctx, width * 0.88, height * 0.28, width * 0.1, height * 0.37, '#3e4a56')

  ctx.strokeStyle = '#d0c29a'
  ctx.lineWidth = 4
  ctx.beginPath()
  ctx.moveTo(width * 0.5, height * 0.63)
  ctx.lineTo(width * 0.5, height * 0.95)
  ctx.stroke()
}

function drawPortrait(ctx, width, height) {
  ctx.fillStyle = '#25313a'
  ctx.fillRect(0, 0, width, height)
  ctx.fillStyle = '#524154'
  ctx.beginPath()
  ctx.ellipse(width * 0.5, height * 0.66, width * 0.28, height * 0.24, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#bd907a'
  ctx.beginPath()
  ctx.ellipse(width * 0.5, height * 0.38, width * 0.21, height * 0.24, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#2b2224'
  ctx.beginPath()
  ctx.ellipse(width * 0.5, height * 0.27, width * 0.22, height * 0.12, 0, Math.PI, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#f2d6c5'
  ctx.beginPath()
  ctx.arc(width * 0.43, height * 0.36, 8, 0, Math.PI * 2)
  ctx.arc(width * 0.57, height * 0.36, 8, 0, Math.PI * 2)
  ctx.fill()
  ctx.strokeStyle = '#7d514a'
  ctx.lineWidth = 4
  ctx.beginPath()
  ctx.moveTo(width * 0.42, height * 0.48)
  ctx.quadraticCurveTo(width * 0.5, height * 0.53, width * 0.58, height * 0.48)
  ctx.stroke()
}

function drawProduct(ctx, width, height) {
  ctx.fillStyle = '#1b232b'
  ctx.fillRect(0, height * 0.62, width, height * 0.38)

  const body = ctx.createLinearGradient(width * 0.3, height * 0.2, width * 0.7, height * 0.78)
  body.addColorStop(0, '#d6e7f0')
  body.addColorStop(0.45, '#5c8ea8')
  body.addColorStop(1, '#183241')
  ctx.fillStyle = body
  roundRect(ctx, width * 0.34, height * 0.22, width * 0.32, height * 0.52, 34)
  ctx.fill()

  ctx.fillStyle = '#b5d0de'
  roundRect(ctx, width * 0.39, height * 0.12, width * 0.22, height * 0.13, 18)
  ctx.fill()
  ctx.strokeStyle = '#ffffff55'
  ctx.lineWidth = 10
  ctx.beginPath()
  ctx.moveTo(width * 0.42, height * 0.3)
  ctx.lineTo(width * 0.54, height * 0.62)
  ctx.stroke()
}

function drawBotanical(ctx, width, height) {
  ctx.fillStyle = '#23302b'
  ctx.fillRect(0, height * 0.62, width, height * 0.38)
  for (let i = 0; i < 34; i += 1) {
    const x = width * (0.12 + pseudoRandom(i) * 0.76)
    const y = height * (0.28 + pseudoRandom(i + 20) * 0.48)
    const scale = 0.45 + pseudoRandom(i + 40) * 0.9
    drawLeaf(ctx, x, y, width * 0.075 * scale, height * 0.055 * scale, i * 0.8)
  }
  ctx.strokeStyle = '#6f8d69'
  ctx.lineWidth = 6
  ctx.beginPath()
  ctx.moveTo(width * 0.5, height * 0.92)
  ctx.bezierCurveTo(width * 0.45, height * 0.7, width * 0.58, height * 0.5, width * 0.5, height * 0.25)
  ctx.stroke()
}

function drawWindow(ctx, x, y, width, height) {
  const gradient = ctx.createLinearGradient(x, y, x + width, y + height)
  gradient.addColorStop(0, '#8fb7cf')
  gradient.addColorStop(1, '#314c65')
  ctx.fillStyle = gradient
  ctx.fillRect(x, y, width, height)
  ctx.strokeStyle = '#17202a'
  ctx.lineWidth = 8
  ctx.strokeRect(x, y, width, height)
}

function drawBuilding(ctx, x, y, width, height, color) {
  ctx.fillStyle = color
  ctx.fillRect(x, y, width, height)
  ctx.fillStyle = '#d8c27c'
  const cols = 3
  const rows = 5
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      ctx.fillRect(
        x + width * (0.15 + col * 0.27),
        y + height * (0.14 + row * 0.16),
        width * 0.11,
        height * 0.06
      )
    }
  }
}

function drawLeaf(ctx, x, y, width, height, angle) {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(angle)
  const gradient = ctx.createLinearGradient(-width, 0, width, 0)
  gradient.addColorStop(0, '#2e6b4b')
  gradient.addColorStop(0.55, '#8fc980')
  gradient.addColorStop(1, '#244b38')
  ctx.fillStyle = gradient
  ctx.beginPath()
  ctx.ellipse(0, 0, width, height, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

function roundRect(ctx, x, y, width, height, radius) {
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.lineTo(x + width - radius, y)
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius)
  ctx.lineTo(x + width, y + height - radius)
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height)
  ctx.lineTo(x + radius, y + height)
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius)
  ctx.lineTo(x, y + radius)
  ctx.quadraticCurveTo(x, y, x + radius, y)
}

function pseudoRandom(seed) {
  return Math.sin(seed * 53.421) * 0.5 + 0.5
}
