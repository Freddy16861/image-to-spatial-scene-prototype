import * as THREE from 'three'
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark'
import { depthRange } from '../config/parallaxBudget.js'

// SHARP 3D Gaussian splat, rendered by Spark, placed in the SAME world the LDI
// and ParallaxRig use — so every camera path, the loop recorder and the HUD
// work unchanged.
//
// That world is unitless: camera at the origin looking down -Z, nearest
// surface at zNear (from depthRange(depthStrength)). SHARP is metric and in
// OpenCV axes. Two transforms reconcile them:
//
//   rotation  180° about X: OpenCV (y down, z forward) -> three (y up, z back)
//   scale     zNear / (1st-percentile depth of the opaque gaussians)
//
// Uniform scaling about the projection centre does not change the reference
// view, and the camera paths are defined relative to zNear, so the
// foreground moves exactly as much as it would on the LDI. This is the same
// anchoring compare.html validated on 13 photographs.
export class SplatScene {
  constructor(renderer) {
    this.group = new THREE.Group()
    this.group.name = 'splat'
    this.mesh = null
    this.info = null
    this.sortWaiters = []
    this.spark = new SparkRenderer({
      renderer,
      // Fires when an async sort lands. Recording waits on it so each exported
      // frame is drawn with the sort order for ITS pose, not the previous one.
      onDirty: () => {
        for (const resolve of this.sortWaiters.splice(0)) resolve()
      }
    })
    this.group.add(this.spark)
  }

  get ready() {
    return Boolean(this.mesh?.isInitialized)
  }

  // bytes: binary 3DGS PLY from the GPU service. info: its X-Splat metadata.
  async load(bytes, info) {
    this.clear()
    const mesh = new SplatMesh({ fileBytes: bytes, fileName: 'sharp.ply' })
    mesh.quaternion.set(1, 0, 0, 0)
    this.mesh = mesh
    this.info = info
    this.group.add(mesh)
    await mesh.initialized
    return mesh
  }

  // Same contract as LdiScene.apply(): returns the projection the rig needs,
  // and re-anchors the splat whenever depthStrength moves zNear.
  apply(settings) {
    if (!this.mesh || !this.info) return null
    const { zNear, zFar } = depthRange(settings.depthStrength)
    const aspect = this.info.width / this.info.height
    const tanY = Math.tan((settings.perspective * Math.PI) / 360)
    const anchor = zNear / this.info.depthPercentiles['1']
    this.mesh.scale.setScalar(anchor)
    // Metric background (sky, distant trees) can sit 100+ m out; the LDI's
    // zFar * 4 far plane clipped it to black in the first comparison run.
    this.farPlane = Math.max(zFar * 4, this.info.depthPercentiles['99'] * anchor * 2)
    return { zNear, zFar, tanX: tanY * aspect, tanY }
  }

  // Call after the rig has positioned the camera, before rendering.
  fitCamera(camera) {
    if (this.farPlane && camera.far !== this.farPlane) {
      camera.far = this.farPlane
      camera.updateProjectionMatrix()
    }
  }

  // Resolves on the next completed sort, or after `timeoutMs` — a pose that
  // barely moved may not trigger a sort at all.
  waitForSort(timeoutMs = 150) {
    return new Promise((resolve) => {
      this.sortWaiters.push(resolve)
      setTimeout(resolve, timeoutMs)
    })
  }

  clear() {
    if (!this.mesh) return
    this.group.remove(this.mesh)
    this.mesh.dispose()
    this.mesh = null
    this.info = null
    this.farPlane = null
  }

  dispose() {
    this.clear()
    this.group.remove(this.spark)
  }
}
