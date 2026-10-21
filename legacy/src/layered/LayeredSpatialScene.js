import * as THREE from 'three'
import { createLayerTextures } from './createLayerTextures.js'
import { layeredSceneConfig } from './layerConfig.js'

const FRONT_CAMERA_DISTANCE = 6.6

export class LayeredSpatialScene {
  constructor(params, config = layeredSceneConfig) {
    this.params = params
    this.config = config
    this.group = null
    this.layers = []
    this.textures = []
    this.materials = []
    this.geometries = []
    this.layerCount = 0
    this.triangleCount = 0
  }

  create(depthResult) {
    this.dispose()

    const group = new THREE.Group()
    group.name = 'Layered Spatial Scene'
    const planeHeight = this.config.basePlaneHeight
    const planeWidth = planeHeight * (depthResult.width / depthResult.height)

    for (const [index, layerConfig] of this.config.layers.entries()) {
      const layer = this.createLayer(depthResult, layerConfig, {
        index,
        planeWidth,
        planeHeight
      })
      group.add(layer.group)
      this.layers.push(layer)
    }

    this.group = group
    this.layerCount = this.layers.length
    this.update()
    return group
  }

  createLayer(depthResult, layerConfig, sceneMetrics) {
    const { planeWidth, planeHeight, index } = sceneMetrics
    const scaledPolygons = scalePolygons(
      layerConfig.polygons,
      this.config.sourceWidth,
      this.config.sourceHeight,
      depthResult.width,
      depthResult.height
    )
    const textureCanvas = createLayerTextures(depthResult.canvas, layerConfig, {
      width: this.config.sourceWidth,
      height: this.config.sourceHeight
    })
    const texture = new THREE.CanvasTexture(textureCanvas)
    texture.colorSpace = THREE.SRGBColorSpace
    texture.minFilter = THREE.LinearFilter
    texture.magFilter = THREE.LinearFilter
    texture.generateMipmaps = false
    this.textures.push(texture)

    const material = new THREE.MeshBasicMaterial({
      map: texture,
      side: THREE.DoubleSide,
      transparent: true,
      alphaTest: 0.03,
      opacity: layerConfig.opacity ?? 1,
      depthTest: true,
      depthWrite: true,
      toneMapped: false
    })
    this.materials.push(material)

    const layerGroup = new THREE.Group()
    layerGroup.name = layerConfig.label

    for (const polygon of scaledPolygons) {
      const geometry = createPolygonGeometry(polygon, {
        width: depthResult.width,
        height: depthResult.height,
        planeWidth,
        planeHeight
      })
      geometry.computeBoundingSphere()
      this.geometries.push(geometry)
      this.triangleCount += geometry.index
        ? geometry.index.count / 3
        : geometry.getAttribute('position').count / 3

      const mesh = new THREE.Mesh(geometry, material)
      mesh.name = layerConfig.label
      mesh.renderOrder = index
      layerGroup.add(mesh)
    }

    if (layerConfig.thickness) {
      this.addThicknessStrips(layerGroup, scaledPolygons, {
        width: depthResult.width,
        height: depthResult.height,
        planeWidth,
        planeHeight,
        thickness: layerConfig.thickness
      })
    }

    return {
      config: layerConfig,
      group: layerGroup,
      medianDepth: medianDepthForPolygons(depthResult, scaledPolygons)
    }
  }

  addThicknessStrips(layerGroup, polygons, metrics) {
    const bounds = polygonBounds(polygons.flat())
    const topLeft = pixelToScene(bounds.minX, bounds.minY, metrics)
    const bottomRight = pixelToScene(bounds.maxX, bounds.maxY, metrics)
    const stripHeight = Math.abs(topLeft.y - bottomRight.y)
    const stripMaterial = new THREE.MeshBasicMaterial({
      color: 0x111820,
      transparent: true,
      opacity: 0.18,
      depthTest: true,
      depthWrite: true,
      side: THREE.DoubleSide
    })
    this.materials.push(stripMaterial)

    for (const side of [-1, 1]) {
      const strip = new THREE.Mesh(
        new THREE.PlaneGeometry(metrics.thickness, stripHeight),
        stripMaterial
      )
      this.geometries.push(strip.geometry)
      strip.position.set(side < 0 ? topLeft.x : bottomRight.x, (topLeft.y + bottomRight.y) * 0.5, -metrics.thickness * 0.5)
      strip.rotation.y = Math.PI / 2
      layerGroup.add(strip)
    }
  }

  update() {
    for (const layer of this.layers) {
      const transform = layer.config.transform || {}
      const depthZ = (sanitizeDepth(layer.medianDepth) - 0.5) * 1.45 * this.params.depthScale
      const z = depthZ + (layer.config.zBias || 0)
      const frontScaleCompensation = Math.max(0.62, (FRONT_CAMERA_DISTANCE - z) / FRONT_CAMERA_DISTANCE)

      layer.group.position.set(transform.x || 0, transform.y || 0, z)
      layer.group.rotation.set(
        THREE.MathUtils.degToRad(transform.rotationX || 0),
        THREE.MathUtils.degToRad(transform.rotationY || 0),
        THREE.MathUtils.degToRad(transform.rotationZ || 0)
      )
      layer.group.scale.set(
        (transform.scaleX || 1) * frontScaleCompensation,
        (transform.scaleY || 1) * frontScaleCompensation,
        1
      )
    }
  }

  setVisible(visible) {
    if (this.group) this.group.visible = visible
  }

  dispose() {
    if (this.group?.parent) {
      this.group.parent.remove(this.group)
    }
    for (const geometry of this.geometries) geometry.dispose()
    for (const material of this.materials) material.dispose()
    for (const texture of this.textures) texture.dispose()
    this.group = null
    this.layers = []
    this.textures = []
    this.materials = []
    this.geometries = []
    this.layerCount = 0
    this.triangleCount = 0
  }
}

function createPolygonGeometry(polygon, metrics) {
  const shape = new THREE.Shape()
  const first = pixelToScene(polygon[0][0], polygon[0][1], metrics)
  shape.moveTo(first.x, first.y)
  for (let i = 1; i < polygon.length; i += 1) {
    const point = pixelToScene(polygon[i][0], polygon[i][1], metrics)
    shape.lineTo(point.x, point.y)
  }
  shape.closePath()

  const geometry = new THREE.ShapeGeometry(shape)
  const positions = geometry.getAttribute('position')
  const uvs = new Float32Array(positions.count * 2)

  for (let i = 0; i < positions.count; i += 1) {
    const x = positions.getX(i)
    const y = positions.getY(i)
    uvs[i * 2] = x / metrics.planeWidth + 0.5
    uvs[i * 2 + 1] = y / metrics.planeHeight + 0.5
  }

  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  return geometry
}

function medianDepthForPolygons(depthResult, polygons) {
  const values = []
  const bounds = polygonBounds(polygons.flat())
  const minX = Math.max(0, Math.floor(bounds.minX))
  const maxX = Math.min(depthResult.width - 1, Math.ceil(bounds.maxX))
  const minY = Math.max(0, Math.floor(bounds.minY))
  const maxY = Math.min(depthResult.height - 1, Math.ceil(bounds.maxY))

  for (let y = minY; y <= maxY; y += 2) {
    for (let x = minX; x <= maxX; x += 2) {
      if (!polygons.some((polygon) => containsPoint(polygon, x, y))) continue
      values.push(sanitizeDepth(depthResult.depth[y * depthResult.width + x]))
    }
  }

  if (!values.length) return 0.5
  values.sort((a, b) => a - b)
  return values[Math.floor(values.length * 0.5)]
}

function scalePolygons(polygons, sourceWidth, sourceHeight, targetWidth, targetHeight) {
  return polygons.map((polygon) =>
    polygon.map(([x, y]) => [
      (x / sourceWidth) * targetWidth,
      (y / sourceHeight) * targetHeight
    ])
  )
}

function pixelToScene(x, y, metrics) {
  return {
    x: (x / Math.max(1, metrics.width - 1) - 0.5) * metrics.planeWidth,
    y: -(y / Math.max(1, metrics.height - 1) - 0.5) * metrics.planeHeight
  }
}

function polygonBounds(points) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  for (const [x, y] of points) {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }

  return { minX, minY, maxX, maxY }
}

function containsPoint(polygon, x, y) {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const xi = polygon[i][0]
    const yi = polygon[i][1]
    const xj = polygon[j][0]
    const yj = polygon[j][1]
    const intersects = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi
    if (intersects) inside = !inside
  }
  return inside
}

function sanitizeDepth(value) {
  if (!Number.isFinite(value)) return 0.5
  return Math.min(1, Math.max(0, value))
}
