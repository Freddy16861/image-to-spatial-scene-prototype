import * as THREE from 'three'
import { createDepthMeshGeometry } from './createDepthMeshGeometry.js'
import { depthMeshVertexShader } from '../shaders/depthMeshVertex.glsl.js'
import { depthMeshFragmentShader } from '../shaders/depthMeshFragment.glsl.js'

export class TexturedDepthMesh {
  constructor(params) {
    this.params = params
    this.mesh = null
    this.geometry = null
    this.material = null
    this.imageTexture = null
    this.depthTexture = null
    this.vertexCount = 0
    this.triangleCount = 0
  }

  create(depthResult) {
    this.dispose()

    const result = createDepthMeshGeometry(depthResult, {
      discontinuityThreshold: this.params.depthDiscontinuityThreshold
    })

    this.geometry = result.geometry
    this.vertexCount = result.vertexCount
    this.triangleCount = result.triangleCount

    this.imageTexture = new THREE.CanvasTexture(depthResult.canvas)
    this.imageTexture.colorSpace = THREE.SRGBColorSpace
    this.imageTexture.minFilter = THREE.LinearFilter
    this.imageTexture.magFilter = THREE.LinearFilter

    this.depthTexture = new THREE.DataTexture(
      depthResult.depth,
      depthResult.width,
      depthResult.height,
      THREE.RedFormat,
      THREE.FloatType
    )
    this.depthTexture.minFilter = THREE.NearestFilter
    this.depthTexture.magFilter = THREE.NearestFilter
    this.depthTexture.needsUpdate = true

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uImageTexture: { value: this.imageTexture },
        uDepthTexture: { value: this.depthTexture },
        uDepthScale: { value: this.params.depthScale },
        uOpacity: { value: 1 }
      },
      vertexShader: depthMeshVertexShader,
      fragmentShader: depthMeshFragmentShader,
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true,
      depthTest: true
    })

    this.mesh = new THREE.Mesh(this.geometry, this.material)
    this.mesh.rotation.x = THREE.MathUtils.degToRad(-2)

    return this.mesh
  }

  update() {
    if (!this.material) return
    this.material.uniforms.uDepthScale.value = this.params.depthScale
  }

  setOpacity(opacity) {
    if (!this.material) return
    const clamped = Math.min(1, Math.max(0, opacity))
    this.material.uniforms.uOpacity.value = clamped
    this.material.transparent = clamped < 1
    this.material.depthWrite = clamped >= 0.98
  }

  dispose() {
    if (this.mesh?.parent) {
      this.mesh.parent.remove(this.mesh)
    }
    this.geometry?.dispose()
    this.material?.dispose()
    this.imageTexture?.dispose()
    this.depthTexture?.dispose()
    this.mesh = null
    this.geometry = null
    this.material = null
    this.imageTexture = null
    this.depthTexture = null
    this.vertexCount = 0
    this.triangleCount = 0
  }
}
