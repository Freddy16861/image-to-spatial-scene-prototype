import * as THREE from 'three'
import { createPointCloudGeometry } from './createPointCloudGeometry.js'
import { pointCloudVertexShader } from '../shaders/pointCloudVertex.glsl.js'
import { pointCloudFragmentShader } from '../shaders/pointCloudFragment.glsl.js'

export class SpatialPointCloud {
  constructor(params) {
    this.params = params
    this.points = null
    this.geometry = null
    this.material = null
    this.pointCount = 0
    this.pointer = new THREE.Vector2(0.5, 0.5)
  }

  create(depthResult, options = {}) {
    this.dispose()

    const result = createPointCloudGeometry(depthResult, options)
    this.geometry = result.geometry
    this.pointCount = result.pointCount

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uScatter: { value: this.params.scatter },
        uDepthScale: { value: this.params.depthScale },
        uPointSize: { value: this.params.pointSize },
        uNoiseStrength: { value: this.params.noiseStrength },
        uNoiseFrequency: { value: this.params.noiseFrequency },
        uLocalForce: { value: this.params.localForce },
        uLocalForceEnabled: { value: this.params.localForceEnabled ? 1 : 0 },
        uPointer: { value: this.pointer },
        uOpacity: { value: 1 },
        uPixelRatio: { value: Math.min(window.devicePixelRatio, 1.75) }
      },
      vertexShader: pointCloudVertexShader,
      fragmentShader: pointCloudFragmentShader,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
      vertexColors: true
    })

    this.points = new THREE.Points(this.geometry, this.material)
    this.points.rotation.x = THREE.MathUtils.degToRad(-2)

    return this.points
  }

  setPointer(uv) {
    this.pointer.copy(uv)
  }

  update(elapsed) {
    if (!this.material) return

    const uniforms = this.material.uniforms
    uniforms.uTime.value = elapsed
    uniforms.uScatter.value = this.params.scatter
    uniforms.uDepthScale.value = this.params.depthScale
    uniforms.uPointSize.value = this.params.pointSize
    uniforms.uNoiseStrength.value = this.params.noiseStrength
    uniforms.uNoiseFrequency.value = this.params.noiseFrequency
    uniforms.uLocalForce.value = this.params.localForce
    uniforms.uLocalForceEnabled.value = this.params.localForceEnabled ? 1 : 0
    uniforms.uPixelRatio.value = Math.min(window.devicePixelRatio, 1.75)
  }

  setOpacity(opacity) {
    if (!this.material) return
    this.material.uniforms.uOpacity.value = Math.min(1, Math.max(0, opacity))
  }

  dispose() {
    if (this.points?.parent) {
      this.points.parent.remove(this.points)
    }
    this.geometry?.dispose()
    this.material?.dispose()
    this.points = null
    this.geometry = null
    this.material = null
    this.pointCount = 0
  }
}
