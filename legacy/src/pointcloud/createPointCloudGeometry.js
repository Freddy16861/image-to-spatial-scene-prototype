import * as THREE from 'three'

export function createPointCloudGeometry(depthResult, options = {}) {
  const { imageData, depth, width, height } = depthResult
  const targetPoints = options.targetPoints || 300000
  const aspect = width / height
  const columns = Math.max(64, Math.round(Math.sqrt(targetPoints * aspect)))
  const rows = Math.max(64, Math.round(targetPoints / columns))
  const count = columns * rows

  const positions = new Float32Array(count * 3)
  const originalPositions = new Float32Array(count * 3)
  const colors = new Float32Array(count * 3)
  const randomSeeds = new Float32Array(count * 4)
  const uvDepth = new Float32Array(count * 3)

  const planeHeight = 3.15
  const planeWidth = planeHeight * aspect

  let pointer = 0
  for (let row = 0; row < rows; row += 1) {
    const y = Math.min(height - 1, Math.floor(((row + 0.5) / rows) * height))
    for (let column = 0; column < columns; column += 1) {
      const x = Math.min(width - 1, Math.floor(((column + 0.5) / columns) * width))
      const u = x / Math.max(1, width - 1)
      const v = y / Math.max(1, height - 1)
      const sourceIndex = y * width + x
      const rgba = sourceIndex * 4
      const depthValue = sanitizeDepth(depth[sourceIndex])

      const z = THREE.MathUtils.lerp(-0.72, 0.78, depthValue)
      const perspectiveBreath = 1 + z * 0.045
      const px = (u - 0.5) * planeWidth * perspectiveBreath
      const py = -(v - 0.5) * planeHeight * perspectiveBreath

      const i3 = pointer * 3
      positions[i3] = px
      positions[i3 + 1] = py
      positions[i3 + 2] = z
      originalPositions[i3] = px
      originalPositions[i3 + 1] = py
      originalPositions[i3 + 2] = z

      colors[i3] = imageData.data[rgba] / 255
      colors[i3 + 1] = imageData.data[rgba + 1] / 255
      colors[i3 + 2] = imageData.data[rgba + 2] / 255

      const i4 = pointer * 4
      const seed = hash3(u * 71.7, v * 113.1, depthValue * 29.3)
      randomSeeds[i4] = seed
      randomSeeds[i4 + 1] = hash3(seed, u, v)
      randomSeeds[i4 + 2] = hash3(v, seed, u)
      randomSeeds[i4 + 3] = hash3(depthValue, seed, u + v)

      uvDepth[i3] = u
      uvDepth[i3 + 1] = v
      uvDepth[i3 + 2] = depthValue

      pointer += 1
    }
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions.subarray(0, pointer * 3), 3))
  geometry.setAttribute('originalPosition', new THREE.BufferAttribute(originalPositions.subarray(0, pointer * 3), 3))
  geometry.setAttribute('pointColor', new THREE.BufferAttribute(colors.subarray(0, pointer * 3), 3))
  geometry.setAttribute('randomSeed', new THREE.BufferAttribute(randomSeeds.subarray(0, pointer * 4), 4))
  geometry.setAttribute('uvDepth', new THREE.BufferAttribute(uvDepth.subarray(0, pointer * 3), 3))
  geometry.computeBoundingSphere()

  return {
    geometry,
    pointCount: pointer,
    step: Math.max(width / columns, height / rows)
  }
}

function sanitizeDepth(value) {
  if (!Number.isFinite(value)) return 0.5
  return Math.min(1, Math.max(0, value))
}

function hash3(x, y, z) {
  return fract(Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453123)
}

function fract(value) {
  return value - Math.floor(value)
}
