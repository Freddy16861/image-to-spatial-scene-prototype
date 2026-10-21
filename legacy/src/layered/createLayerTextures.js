export function createLayerTextures(sourceCanvas, layerConfig, sourceDimensions = {}) {
  const width = sourceCanvas.width
  const height = sourceCanvas.height
  const sourceWidth = sourceDimensions.width || width
  const sourceHeight = sourceDimensions.height || height
  const scaledPolygons = layerConfig.polygons.map((polygon) =>
    polygon.map(([x, y]) => [
      (x / sourceWidth) * width,
      (y / sourceHeight) * height
    ])
  )
  const imageCtx = sourceCanvas.getContext('2d', { willReadFrequently: true })
  const imageData = imageCtx.getImageData(0, 0, width, height)

  const layerCanvas = document.createElement('canvas')
  layerCanvas.width = width
  layerCanvas.height = height
  const layerCtx = layerCanvas.getContext('2d')

  if (layerConfig.blur) {
    layerCtx.filter = `blur(${layerConfig.blur}px)`
    layerCtx.drawImage(sourceCanvas, -layerConfig.blur * 1.5, -layerConfig.blur * 1.5, width + layerConfig.blur * 3, height + layerConfig.blur * 3)
    layerCtx.filter = 'none'
    return layerCanvas
  }

  const maskCanvas = document.createElement('canvas')
  maskCanvas.width = width
  maskCanvas.height = height
  const maskCtx = maskCanvas.getContext('2d')
  maskCtx.fillStyle = '#fff'

  for (const polygon of scaledPolygons) {
    drawPolygon(maskCtx, polygon)
  }

  const mask = maskCtx.getImageData(0, 0, width, height)
  const expanded = expandImageIntoMask(imageData, mask, width, height)
  layerCtx.putImageData(expanded, 0, 0)

  return layerCanvas
}

function drawPolygon(ctx, polygon) {
  ctx.beginPath()
  ctx.moveTo(polygon[0][0], polygon[0][1])
  for (let i = 1; i < polygon.length; i += 1) {
    ctx.lineTo(polygon[i][0], polygon[i][1])
  }
  ctx.closePath()
  ctx.fill()
}

function expandImageIntoMask(imageData, mask, width, height) {
  const output = new ImageData(width, height)
  const source = imageData.data
  const maskData = mask.data
  const out = output.data
  const radius = 18

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4
      if (maskData[i] > 0) {
        out[i] = source[i]
        out[i + 1] = source[i + 1]
        out[i + 2] = source[i + 2]
        out[i + 3] = 255
        continue
      }

      const nearest = findNearestMaskedPixel(source, maskData, width, height, x, y, radius)
      if (nearest) {
        out[i] = nearest[0]
        out[i + 1] = nearest[1]
        out[i + 2] = nearest[2]
        out[i + 3] = 0
      }
    }
  }

  softenAlpha(out, width, height)
  return output
}

function findNearestMaskedPixel(source, maskData, width, height, x, y, radius) {
  for (let r = 1; r <= radius; r += 3) {
    for (let oy = -r; oy <= r; oy += r) {
      for (let ox = -r; ox <= r; ox += 3) {
        const sx = Math.min(width - 1, Math.max(0, x + ox))
        const sy = Math.min(height - 1, Math.max(0, y + oy))
        const i = (sy * width + sx) * 4
        if (maskData[i] > 0) {
          return [source[i], source[i + 1], source[i + 2]]
        }
      }
    }
    for (let ox = -r; ox <= r; ox += r) {
      for (let oy = -r; oy <= r; oy += 3) {
        const sx = Math.min(width - 1, Math.max(0, x + ox))
        const sy = Math.min(height - 1, Math.max(0, y + oy))
        const i = (sy * width + sx) * 4
        if (maskData[i] > 0) {
          return [source[i], source[i + 1], source[i + 2]]
        }
      }
    }
  }
  return null
}

function softenAlpha(data, width, height) {
  const copy = new Uint8ClampedArray(data)
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = (y * width + x) * 4 + 3
      if (copy[i] === 255) continue
      const neighbors =
        copy[i - 4] +
        copy[i + 4] +
        copy[i - width * 4] +
        copy[i + width * 4]
      if (neighbors > 0) {
        data[i] = Math.min(180, Math.round(neighbors / 7))
      }
    }
  }
}
