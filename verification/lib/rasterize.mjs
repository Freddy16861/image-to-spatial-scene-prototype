// CPU rasteriser for the LDI, so parallax views can be compared without a GPU.
//
// ---------------------------------------------------------------------------
// Why this exists
// ---------------------------------------------------------------------------
// Every real bug in this project was found by a human looking at a screenshot,
// never by verify-pipeline.mjs. That is not a coverage gap, it is structural:
// the synthetic scenes there are built from depth values written by hand, so
// they are correct by construction, and the failures that matter are all cases
// where the DEPTH MODEL is wrong about a real photograph. Eight attempts to
// reproduce the octopus eye misalignment synthetically failed for exactly this
// reason — the bug could not exist in the test.
//
// So the regression suite needs real photographs, and real photographs need
// their parallax rendered to be judged. This renders them.
//
// ---------------------------------------------------------------------------
// Faithfulness
// ---------------------------------------------------------------------------
// A reimplementation that drifts from the shader tests a fiction. Two things
// keep this honest:
//
//   1. The GEOMETRY is not reimplemented. buildLdiGeometry() is called exactly
//      as LdiScene calls it, and its vertex positions, uvs, cut scores and
//      indices are consumed verbatim. Only the transform and the scan
//      conversion live here, and the transform is the six lines of
//      ldi.glsl.js reproduced below.
//   2. The reprojection identity is asserted on THIS renderer, not just on the
//      shader: with the camera at the reference position the output must equal
//      the source photograph pixel for pixel. If that holds, the transform is
//      right; the rasteriser then only has to be a rasteriser.
//
// Anything that changes in ldi.glsl.js must change here too. The identity check
// is what will catch it if it does not.

import * as THREE from 'three'

// The vertex shader, verbatim in intent:
//
//   d      = clamp(position.z, 0, 1)
//   viewZ  = 1 / max(1e-4, d * (invNear - invFar) + invFar)
//   world  = (position.x * 2 * tanX * viewZ, position.y * 2 * tanY * viewZ, -viewZ)
function unproject(px, py, pz, invNear, invFar, tanX, tanY, out) {
  const d = pz < 0 ? 0 : pz > 1 ? 1 : pz
  const viewZ = 1 / Math.max(1e-4, d * (invNear - invFar) + invFar)
  out[0] = px * 2 * tanX * viewZ
  out[1] = py * 2 * tanY * viewZ
  out[2] = -viewZ
  return out
}

// Renders every layer into one shared depth buffer, which is what the GPU does:
// the layers are opaque geometry in true view space, so nothing needs manual
// ordering. `layers` is [{ geometry, pixels, feather }] far-to-near.
export function rasterize(layers, options) {
  const {
    width,
    height,
    invNear,
    invFar,
    tanX,
    tanY,
    camera,
    background = [16, 16, 20]
  } = options

  const pixels = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i += 1) {
    pixels[i * 4] = background[0]
    pixels[i * 4 + 1] = background[1]
    pixels[i * 4 + 2] = background[2]
    pixels[i * 4 + 3] = 255
  }
  const depthBuffer = new Float32Array(width * height).fill(Infinity)

  camera.updateMatrixWorld(true)
  const viewProjection = new THREE.Matrix4().multiplyMatrices(
    camera.projectionMatrix,
    camera.matrixWorldInverse
  )
  const m = viewProjection.elements

  const world = [0, 0, 0]

  for (const layer of layers) {
    const { positions, uvs, cutScores, geometry, feather } = layer
    const index = geometry.getIndex().array
    const source = layer.pixels
    const sourceWidth = layer.sourceWidth
    const sourceHeight = layer.sourceHeight

    const vertexCount = positions.length / 3
    // Clip space for every vertex, once.
    const clip = new Float32Array(vertexCount * 4)
    for (let v = 0; v < vertexCount; v += 1) {
      unproject(
        positions[v * 3],
        positions[v * 3 + 1],
        positions[v * 3 + 2],
        invNear,
        invFar,
        tanX,
        tanY,
        world
      )
      const [x, y, z] = world
      clip[v * 4] = m[0] * x + m[4] * y + m[8] * z + m[12]
      clip[v * 4 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13]
      clip[v * 4 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14]
      clip[v * 4 + 3] = m[3] * x + m[7] * y + m[11] * z + m[15]
    }

    for (let t = 0; t < index.length; t += 3) {
      const a = index[t]
      const b = index[t + 1]
      const c = index[t + 2]

      const wa = clip[a * 4 + 3]
      const wb = clip[b * 4 + 3]
      const wc = clip[c * 4 + 3]
      // No near-plane clipping: the rig never travels far enough for a vertex
      // to cross behind the camera (verification [10] asserts the dolly limit
      // stays clear of the near plane). Drop the triangle rather than emit
      // garbage if it ever does.
      if (wa <= 1e-6 || wb <= 1e-6 || wc <= 1e-6) continue

      const ax = ((clip[a * 4] / wa) * 0.5 + 0.5) * width
      const ay = (0.5 - (clip[a * 4 + 1] / wa) * 0.5) * height
      const bx = ((clip[b * 4] / wb) * 0.5 + 0.5) * width
      const by = (0.5 - (clip[b * 4 + 1] / wb) * 0.5) * height
      const cx = ((clip[c * 4] / wc) * 0.5 + 0.5) * width
      const cy = (0.5 - (clip[c * 4 + 1] / wc) * 0.5) * height

      const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
      if (area === 0) continue

      let minX = Math.max(0, Math.floor(Math.min(ax, bx, cx)))
      let maxX = Math.min(width - 1, Math.ceil(Math.max(ax, bx, cx)))
      let minY = Math.max(0, Math.floor(Math.min(ay, by, cy)))
      let maxY = Math.min(height - 1, Math.ceil(Math.max(ay, by, cy)))
      if (minX > maxX || minY > maxY) continue

      const invArea = 1 / area
      const invWa = 1 / wa
      const invWb = 1 / wb
      const invWc = 1 / wc

      for (let y = minY; y <= maxY; y += 1) {
        const py = y + 0.5
        for (let x = minX; x <= maxX; x += 1) {
          const px = x + 0.5
          // Barycentric, sign-agnostic so back-facing winding still fills.
          let w0 = ((bx - px) * (cy - py) - (cx - px) * (by - py)) * invArea
          let w1 = ((cx - px) * (ay - py) - (ax - px) * (cy - py)) * invArea
          let w2 = 1 - w0 - w1
          if (w0 < 0 || w1 < 0 || w2 < 0) continue

          // Perspective-correct interpolation.
          const invW = w0 * invWa + w1 * invWb + w2 * invWc
          if (invW <= 0) continue
          const depth = 1 / invW
          const target = y * width + x
          if (depth >= depthBuffer[target]) continue

          const p0 = (w0 * invWa) / invW
          const p1 = (w1 * invWb) / invW
          const p2 = (w2 * invWc) / invW

          // Fragment shader: feathered cut discards where the interpolated
          // score crosses 1.
          if (feather && cutScores) {
            const score = p0 * cutScores[a] + p1 * cutScores[b] + p2 * cutScores[c]
            if (score > 1) continue
          }

          const u = p0 * uvs[a * 2] + p1 * uvs[b * 2] + p2 * uvs[c * 2]
          const v = p0 * uvs[a * 2 + 1] + p1 * uvs[b * 2 + 1] + p2 * uvs[c * 2 + 1]

          // Nearest sampling with clamp-to-edge, matching the texture setup.
          let sx = Math.round(u * sourceWidth - 0.5)
          let sy = Math.round((1 - v) * sourceHeight - 0.5)
          sx = sx < 0 ? 0 : sx > sourceWidth - 1 ? sourceWidth - 1 : sx
          sy = sy < 0 ? 0 : sy > sourceHeight - 1 ? sourceHeight - 1 : sy
          const s = (sy * sourceWidth + sx) * 4

          depthBuffer[target] = depth
          pixels[target * 4] = source[s]
          pixels[target * 4 + 1] = source[s + 1]
          pixels[target * 4 + 2] = source[s + 2]
          pixels[target * 4 + 3] = 255
        }
      }
    }
  }

  return { pixels, depthBuffer }
}

// Builds the camera exactly as ParallaxRig.fit() does, then places it at a
// world offset. Returns a THREE.PerspectiveCamera ready for rasterize().
export function makeCamera({ zNear, zFar, tanX, tanY, aspect, frameZoom, offset, pivotZ }) {
  const neededTanY = Math.max(tanY, tanX / Math.max(0.0001, aspect))
  const fov = (2 * Math.atan(neededTanY / frameZoom) * 180) / Math.PI
  const camera = new THREE.PerspectiveCamera(fov, aspect, 0.05, zFar * 4)
  camera.position.set(offset?.x ?? 0, offset?.y ?? 0, offset?.z ?? 0)
  camera.lookAt(0, 0, -(pivotZ ?? zNear))
  camera.updateMatrixWorld(true)
  return camera
}
