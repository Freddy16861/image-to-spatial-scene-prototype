import * as THREE from 'three'
import { CAMERA_PATHS, DEFAULT_CAMERA_PATH, isPresetPath } from '../config/cameraPaths.js'
import { DOLLY_LIMIT, FOV_SWING_DEGREES, MAX_EXCURSION, motionHeadroom } from '../config/parallaxBudget.js'

const PIVOT_BLEND = 0.42
const USER_IDLE_SECONDS = 2
const POINTER_OVERRIDE_SCALE = 0.45

export class ParallaxRig {
  constructor(camera, domElement) {
    this.camera = camera
    this.domElement = domElement

    this.zNear = 2.2
    this.zFar = 5
    this.tanX = 0.5
    this.tanY = 0.5
    this.baseFov = camera.fov

    this.phase = 0
    this.offset = new THREE.Vector3()
    this.target = new THREE.Vector3()
    this.autoOffset = new THREE.Vector3()
    this.manualOffset = new THREE.Vector3()
    this.lookDrift = new THREE.Vector2()
    this.targetLookDrift = new THREE.Vector2()
    this.pointer = new THREE.Vector2()
    this.drag = new THREE.Vector2()
    this.dragging = false
    this.lastPointer = new THREE.Vector2()
    this.lastInteractionAt = -Infinity
    this.autoWeight = 1
    this.fovOffset = 0
    this.targetFovOffset = 0
    this.needsSnap = true

    this.onPointerMove = this.onPointerMove.bind(this)
    this.onPointerDown = this.onPointerDown.bind(this)
    this.onPointerUp = this.onPointerUp.bind(this)
    this.onPointerLeave = this.onPointerLeave.bind(this)

    domElement.addEventListener('pointermove', this.onPointerMove)
    domElement.addEventListener('pointerdown', this.onPointerDown)
    window.addEventListener('pointerup', this.onPointerUp)
    domElement.addEventListener('pointerleave', this.onPointerLeave)
  }

  setProjection({ zNear, zFar, tanX, tanY }) {
    this.zNear = zNear
    this.zFar = zFar
    this.tanX = tanX
    this.tanY = tanY
  }

  fit(canvasAspect, frameZoom = 1.08) {
    const neededTanY = Math.max(this.tanY, this.tanX / Math.max(0.0001, canvasAspect))
    this.baseFov = (2 * Math.atan(neededTanY / frameZoom) * 180) / Math.PI
    this.camera.aspect = canvasAspect
    this.camera.near = 0.05
    this.camera.far = this.zFar * 4
    this.applyFov()
  }

  toWorld(sample, motionAmount, scales = {}) {
    const lateral = this.zNear * MAX_EXCURSION * motionAmount * (scales.lateral ?? 1)
    const forward = this.zNear * DOLLY_LIMIT * motionAmount * (scales.dolly ?? 1)
    return new THREE.Vector3(sample.x * lateral, sample.y * lateral, -sample.z * forward)
  }

  update(delta, settings, sceneMetrics = null) {
    const mode = settings.motionMode

    if (isPresetPath(mode)) {
      this.updatePreset(delta, settings, sceneMetrics)
    } else if (mode === 'pointer') {
      const reach = this.zNear * MAX_EXCURSION * settings.motionAmount
      this.target.set(this.pointer.x * reach, this.pointer.y * reach * 0.62, 0)
      this.targetLookDrift.set(0, 0)
      this.targetFovOffset = 0
    } else {
      const reach = this.zNear * MAX_EXCURSION * settings.motionAmount
      this.target.set(this.drag.x * reach, this.drag.y * reach * 0.62, 0)
      this.targetLookDrift.set(0, 0)
      this.targetFovOffset = 0
      if (!this.dragging) {
        this.drag.multiplyScalar(1 - Math.min(1, delta * 2.4))
      }
    }

    // Snap on the first frame instead of easing in. The rig starts at the
    // origin while the path's phase-0 sample is somewhere else, so easing
    // produced a launch transient measured at 10x the steady-state speed —
    // a visible lurch every time a scene loaded. Starting ON the path costs
    // nothing because the reference view and the path origin are both valid
    // camera positions.
    if (this.needsSnap) {
      this.offset.copy(this.target)
      this.lookDrift.copy(this.targetLookDrift)
      this.fovOffset = this.targetFovOffset
      this.needsSnap = false
      this.place()
      return
    }

    const smoothing = 1 - Math.exp(-delta * 6)
    this.offset.lerp(this.target, smoothing)
    this.lookDrift.lerp(this.targetLookDrift, smoothing)
    this.fovOffset = THREE.MathUtils.lerp(this.fovOffset, this.targetFovOffset, smoothing)
    this.place()
  }

  updatePreset(delta, settings, sceneMetrics) {
    const path = CAMERA_PATHS[settings.motionMode] ?? CAMERA_PATHS[DEFAULT_CAMERA_PATH]
    const speed = 0.35 + settings.motionSpeed * 1.3
    const safe = estimateSafeMotion(settings, sceneMetrics)

    if (settings.autoMotion !== false) {
      this.phase = (this.phase + (delta * speed) / path.periodSeconds) % 1
    }

    const sample = path.evaluate(this.phase)
    this.autoOffset.copy(
      settings.autoMotion === false
        ? new THREE.Vector3()
        : this.toWorld(sample, settings.motionAmount, safe)
    )

    // A preset path is autonomous. Merely moving the mouse across the canvas
    // used to yank the camera toward the pointer, hold it there for 2s, then
    // swing it back to wherever the path had advanced to — measured at 7.6x the
    // path's own speed, which is exactly the "it suddenly jumps" complaint.
    //
    // Only an explicit drag may take over, and only while the button is held;
    // pointer-follow is its own mode. Releasing hands control back gradually.
    const reach = this.zNear * MAX_EXCURSION * settings.motionAmount
    this.manualOffset.set(
      this.drag.x * reach * POINTER_OVERRIDE_SCALE,
      this.drag.y * reach * POINTER_OVERRIDE_SCALE * 0.62,
      0
    )

    const desiredAutoWeight = this.dragging ? 0 : 1
    this.autoWeight = THREE.MathUtils.damp(this.autoWeight, desiredAutoWeight, 2.2, delta)

    // Decay the drag while auto is resuming, so the two contributions do not
    // fight and produce a second swing on the way back.
    if (!this.dragging) {
      this.drag.multiplyScalar(1 - Math.min(1, delta * 1.6))
    }

    this.target.copy(this.autoOffset).multiplyScalar(this.autoWeight)
    this.target.addScaledVector(this.manualOffset, 1 - this.autoWeight)

    const focusScale = settings.subjectLock === false ? 1.45 : 0.75
    const lookScale = this.zNear * MAX_EXCURSION * settings.motionAmount * safe.target * focusScale
    if (path.lookMode === 'parallel') {
      this.targetLookDrift.set(this.target.x, this.target.y)
    } else {
      this.targetLookDrift.set(sample.targetX * lookScale, sample.targetY * lookScale)
    }

    this.targetFovOffset = sample.fovOffset * FOV_SWING_DEGREES * settings.motionAmount * safe.fov
  }

  setPhase(phase, settings, sceneMetrics = null) {
    const path = CAMERA_PATHS[settings.motionMode] ?? CAMERA_PATHS[DEFAULT_CAMERA_PATH]
    const safe = estimateSafeMotion(settings, sceneMetrics)

    const sample = path.evaluate(((phase % 1) + 1) % 1)
    this.phase = ((phase % 1) + 1) % 1
    this.offset.copy(this.toWorld(sample, settings.motionAmount, safe))
    this.target.copy(this.offset)

    const focusScale = settings.subjectLock === false ? 1.45 : 0.75
    const lookScale = this.zNear * MAX_EXCURSION * settings.motionAmount * safe.target * focusScale
    if (path.lookMode === 'parallel') {
      this.lookDrift.set(this.offset.x, this.offset.y)
    } else {
      this.lookDrift.set(sample.targetX * lookScale, sample.targetY * lookScale)
    }
    this.targetLookDrift.copy(this.lookDrift)
    this.fovOffset = sample.fovOffset * FOV_SWING_DEGREES * settings.motionAmount * safe.fov
    this.targetFovOffset = this.fovOffset
    this.place()
  }

  place() {
    const pivotZ = this.zNear + (this.zFar - this.zNear) * PIVOT_BLEND
    this.camera.position.copy(this.offset)
    this.camera.lookAt(this.lookDrift.x, this.lookDrift.y, -pivotZ)
    this.applyFov()
  }

  applyFov() {
    const nextFov = this.baseFov + this.fovOffset
    if (Math.abs(this.camera.fov - nextFov) > 0.001) {
      this.camera.fov = nextFov
      this.camera.updateProjectionMatrix()
    } else {
      this.camera.updateProjectionMatrix()
    }
  }

  reset() {
    this.phase = 0
    this.drag.set(0, 0)
    this.pointer.set(0, 0)
    this.target.set(0, 0, 0)
    this.autoOffset.set(0, 0, 0)
    this.manualOffset.set(0, 0, 0)
    this.offset.set(0, 0, 0)
    this.lookDrift.set(0, 0)
    this.targetLookDrift.set(0, 0)
    this.fovOffset = 0
    this.targetFovOffset = 0
    this.autoWeight = 1
    this.needsSnap = true
    this.place()
  }

  normalized(event) {
    const rect = this.domElement.getBoundingClientRect()
    return {
      x: ((event.clientX - rect.left) / rect.width) * 2 - 1,
      y: -(((event.clientY - rect.top) / rect.height) * 2 - 1)
    }
  }

  onPointerMove(event) {
    const n = this.normalized(event)
    if (Number.isFinite(n.x) && Number.isFinite(n.y)) {
      this.lastInteractionAt = performance.now() / 1000
    }
    this.pointer.set(n.x, n.y)

    if (this.dragging) {
      this.drag.x = THREE.MathUtils.clamp(this.drag.x - (n.x - this.lastPointer.x) * 2.2, -1, 1)
      this.drag.y = THREE.MathUtils.clamp(this.drag.y - (n.y - this.lastPointer.y) * 2.2, -1, 1)
      this.lastPointer.set(n.x, n.y)
    }
  }

  onPointerDown(event) {
    const n = this.normalized(event)
    this.dragging = true
    this.lastInteractionAt = performance.now() / 1000
    this.lastPointer.set(n.x, n.y)
    this.domElement.setPointerCapture?.(event.pointerId)
  }

  onPointerUp() {
    this.dragging = false
    this.lastInteractionAt = performance.now() / 1000
  }

  onPointerLeave() {
    this.pointer.set(0, 0)
  }

  dispose() {
    this.domElement.removeEventListener('pointermove', this.onPointerMove)
    this.domElement.removeEventListener('pointerdown', this.onPointerDown)
    window.removeEventListener('pointerup', this.onPointerUp)
    this.domElement.removeEventListener('pointerleave', this.onPointerLeave)
  }
}

function estimateSafeMotion(settings, sceneMetrics) {
  // How much of the baked band these settings actually consume. See
  // motionHeadroom() — the band is sized for the worst case the sliders can
  // reach, so at ordinary settings a third to a half of it is paid for and
  // never used, and that unused capacity is exactly why every preset read as a
  // slow ooze.
  const headroom = motionHeadroom({
    height: sceneMetrics?.height ?? 576,
    perspective: settings.perspective,
    depthStrength: settings.depthStrength,
    motionAmount: settings.motionAmount,
    fillStrength: settings.fillStrength,
    fovSwing: FOV_SWING_DEGREES
  })

  if (settings.safeMotion === false || !sceneMetrics?.stats) {
    return { lateral: headroom, dolly: 1, target: headroom, fov: 1 }
  }

  const stats = sceneMetrics.stats
  const pixels = Math.max(1, (sceneMetrics.width ?? 0) * (sceneMetrics.height ?? 0))
  const triangles = Math.max(1, stats.triangles ?? 0)
  const holeRatio = (stats.holePixels ?? 0) / pixels
  const cutRatio = (stats.dropped ?? 0) / triangles
  const stretchRatio = (stats.stretched ?? 0) / triangles
  const fillRatio = Math.max(0, ...(stats.fillRadii ?? [0])) / Math.max(1, sceneMetrics.height ?? 1)
  const inpainterRisk = settings.inpainter === 'lama' ? 0.08 : settings.inpainter === 'bfs' ? 0.18 : 0.12

  const risk = THREE.MathUtils.clamp(
    holeRatio * 0.45 + cutRatio * 6 + stretchRatio * 2.2 + fillRatio * 2 + inpainterRisk,
    0,
    1
  )

  // Risk scales the headroom rather than a fixed 1.0: a clean scene gets the
  // full unused band, a scene already full of holes and cuts gives it back.
  return {
    lateral: THREE.MathUtils.clamp((1 - risk * 0.78) * headroom, 0.22, headroom),
    dolly: THREE.MathUtils.clamp(1 - risk * 0.2, 0.78, 1),
    target: THREE.MathUtils.clamp((1 - risk * 0.72) * headroom, 0.25, headroom),
    fov: THREE.MathUtils.clamp(1 - risk * 0.5, 0.35, 1)
  }
}
