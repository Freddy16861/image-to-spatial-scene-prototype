import * as THREE from 'three'

export function createDepthMeshGeometry(depthResult, options = {}) {
  const { width, height, depth } = depthResult
  const aspect = width / height
  const columns = options.columns || Math.min(420, Math.max(160, Math.round(width / 2.6)))
  const rows = Math.max(96, Math.round(columns / aspect))
  const threshold = options.discontinuityThreshold ?? 0.18
  const planeHeight = 3.15
  const planeWidth = planeHeight * aspect

  const vertexCount = (columns + 1) * (rows + 1)
  const positions = new Float32Array(vertexCount * 3)
  const uvs = new Float32Array(vertexCount * 2)
  const sampledDepth = new Float32Array(vertexCount)
  const indices = []

  let pointer = 0
  for (let row = 0; row <= rows; row += 1) {
    const v = row / rows
    const y = Math.min(height - 1, Math.round(v * (height - 1)))
    for (let column = 0; column <= columns; column += 1) {
      const u = column / columns
      const x = Math.min(width - 1, Math.round(u * (width - 1)))
      const depthValue = sanitizeDepth(depth[y * width + x])
      const i3 = pointer * 3
      const i2 = pointer * 2

      positions[i3] = (u - 0.5) * planeWidth
      positions[i3 + 1] = -(v - 0.5) * planeHeight
      positions[i3 + 2] = 0
      uvs[i2] = u
      uvs[i2 + 1] = 1 - v
      sampledDepth[pointer] = depthValue
      pointer += 1
    }
  }

  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const a = row * (columns + 1) + column
      const b = a + 1
      const c = a + columns + 1
      const d = c + 1

      addTriangle(indices, sampledDepth, a, c, b, threshold)
      addTriangle(indices, sampledDepth, b, c, d, threshold)
    }
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()

  return {
    geometry,
    vertexCount,
    triangleCount: indices.length / 3,
    columns,
    rows
  }
}

function addTriangle(indices, depth, a, b, c, threshold) {
  const min = Math.min(depth[a], depth[b], depth[c])
  const max = Math.max(depth[a], depth[b], depth[c])
  if (max - min > threshold) return
  indices.push(a, b, c)
}

function sanitizeDepth(value) {
  if (!Number.isFinite(value)) return 0.5
  return Math.min(1, Math.max(0, value))
}
