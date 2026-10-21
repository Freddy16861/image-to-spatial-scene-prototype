import * as THREE from 'three'

// Builds a grid whose vertices carry (u - 0.5, 0.5 - v, disparity).
// The unprojection happens in the vertex shader, so changing 3D strength never
// rebuilds geometry.
//
// `edgeCut` drops triangles that span a large disparity jump. On the foreground
// layer that is what keeps a person's silhouette from being welded to the wall
// behind them. The resulting holes are not artefacts here: the background layer
// is drawn behind and shows through them.

// A triangle that survives the cut but still spans this much disparity is the
// one that gets visibly stretched into a smear. Collected separately so the
// diagnostic overlay can tell "never cut" apart from "cut, but the fill band
// behind it was too narrow" — two failures that look identical on screen.
const STRETCH_FLOOR = 0.04

export function buildLdiGeometry(disparity, width, height, options = {}) {
  const step = Math.max(1, Math.round(options.step ?? 2))
  const diagnostic = options.diagnostic ?? false

  // Preferred path: a per-pixel cut score from buildEdgeCutMap (>1 means the
  // local depth gradient exceeds its adaptive threshold). `edgeCut` is the
  // legacy global-span rule, retained only for A/B comparison.
  const cutScore = options.cutScore ?? null
  const edgeCut = options.edgeCut ?? 0

  // Extend the sheet past the photograph so camera excursion cannot reveal its
  // edge. Texture coordinates are clamped, so the border pixels replicate
  // outward. See overscanFor() in parallaxBudget.js.
  const overscan = options.overscan ?? { u: 0, v: 0 }
  const uSpan = 1 + overscan.u * 2
  const vSpan = 1 + overscan.v * 2

  const columns = Math.max(2, Math.round((width * uSpan) / step))
  const rows = Math.max(2, Math.round((height * vSpan) / step))
  const vertexCount = (columns + 1) * (rows + 1)

  const positions = new Float32Array(vertexCount * 3)
  const uvs = new Float32Array(vertexCount * 2)
  const vertexDisparity = new Float32Array(vertexCount)
  // Always allocated: the shader binds it unconditionally. All zeros for
  // layers without a cut map (backstop, background sheets) — nothing discards.
  const vertexScore = new Float32Array(vertexCount)

  const lastX = width - 1
  const lastY = height - 1

  for (let row = 0; row <= rows; row += 1) {
    // Sheet coordinates run from -overscan to 1 + overscan; image coordinates
    // are the same value clamped back into [0, 1].
    const vSheet = (row / rows) * vSpan - overscan.v
    const v = vSheet < 0 ? 0 : vSheet > 1 ? 1 : vSheet
    const sampleY = Math.min(lastY, Math.round(v * lastY))

    for (let column = 0; column <= columns; column += 1) {
      const uSheet = (column / columns) * uSpan - overscan.u
      const u = uSheet < 0 ? 0 : uSheet > 1 ? 1 : uSheet
      const sampleX = Math.min(lastX, Math.round(u * lastX))

      const index = row * (columns + 1) + column
      const source = sampleY * width + sampleX
      const d = clamp01(disparity[source])

      vertexDisparity[index] = d
      if (cutScore) vertexScore[index] = cutScore[source]

      // Position uses the unclamped sheet coordinate so the mesh extends;
      // uv uses the clamped one so the border texel repeats.
      positions[index * 3] = uSheet - 0.5
      positions[index * 3 + 1] = 0.5 - vSheet
      positions[index * 3 + 2] = d

      // CanvasTexture keeps flipY on, so the top image row is v = 1.
      uvs[index * 2] = u
      uvs[index * 2 + 1] = 1 - v
    }
  }

  const maxIndices = rows * columns * 6
  const indices = vertexCount > 65535 ? new Uint32Array(maxIndices) : new Uint16Array(maxIndices)
  const droppedIndices = diagnostic ? new Uint32Array(maxIndices) : null
  const stretchedIndices = diagnostic ? new Uint32Array(maxIndices) : null
  let cursor = 0
  let droppedCursor = 0
  let stretchedCursor = 0
  let dropped = 0
  let stretched = 0

  // Cut policy with a score map (feathered):
  //
  //   all three vertices > 1  -> drop. Fully inside the discontinuity.
  //   some vertices > 1       -> KEEP. The fragment shader discards pixels
  //                              where the interpolated score crosses 1, so
  //                              the visible edge is per-pixel, not per-cell.
  //   no vertex > 1           -> keep normally.
  //
  // The old policy dropped any triangle touching the discontinuity, which
  // quantised every silhouette to the grid and produced the black staircase
  // artefact. Boundary triangles do still stretch geometrically, but their
  // stretched fragments all sit on the >1 side of the score field and are
  // discarded — what survives is only the well-placed side.
  const emit = (i0, i1, i2) => {
    const span = triangleSpan(vertexDisparity, i0, i1, i2)
    const minScore = Math.min(vertexScore[i0], vertexScore[i1], vertexScore[i2])
    const maxScore = Math.max(vertexScore[i0], vertexScore[i1], vertexScore[i2])
    const fullCut = cutScore ? minScore > 1 : edgeCut > 0 && span > edgeCut

    if (fullCut) {
      dropped += 1
      if (droppedIndices) {
        droppedIndices[droppedCursor++] = i0
        droppedIndices[droppedCursor++] = i1
        droppedIndices[droppedCursor++] = i2
      }
      return
    }

    indices[cursor++] = i0
    indices[cursor++] = i1
    indices[cursor++] = i2

    // Genuinely smeared: spans depth AND entirely below the cut threshold, so
    // no fragment of it will be discarded. Boundary triangles are excluded —
    // feathering handles them.
    if (span > STRETCH_FLOOR && (!cutScore || maxScore <= 1)) {
      stretched += 1
      if (stretchedIndices) {
        stretchedIndices[stretchedCursor++] = i0
        stretchedIndices[stretchedCursor++] = i1
        stretchedIndices[stretchedCursor++] = i2
      }
    }
  }

  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const a = row * (columns + 1) + column
      const b = a + 1
      const c = a + columns + 1
      const d = c + 1

      emit(a, c, b)
      emit(b, c, d)
    }
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geometry.setAttribute('cutScore', new THREE.BufferAttribute(vertexScore, 1))
  geometry.setIndex(new THREE.BufferAttribute(indices.subarray(0, cursor), 1))

  // Positions are pre-unprojection placeholders, so a computed bounding sphere
  // would be meaningless. Frustum culling is disabled on the meshes instead.
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1000)

  return {
    geometry,
    positions,
    uvs,
    cutScores: vertexScore,
    triangleCount: cursor / 3,
    droppedTriangles: dropped,
    stretchedTriangles: stretched,
    droppedIndices: droppedIndices ? droppedIndices.subarray(0, droppedCursor) : null,
    stretchedIndices: stretchedIndices ? stretchedIndices.subarray(0, stretchedCursor) : null,
    columns,
    rows
  }
}

function triangleSpan(disparity, i0, i1, i2) {
  const a = disparity[i0]
  const b = disparity[i1]
  const c = disparity[i2]
  const max = a > b ? (a > c ? a : c) : b > c ? b : c
  const min = a < b ? (a < c ? a : c) : b < c ? b : c
  return max - min
}

function clamp01(value) {
  return !Number.isFinite(value) ? 0.5 : value < 0 ? 0 : value > 1 ? 1 : value
}
