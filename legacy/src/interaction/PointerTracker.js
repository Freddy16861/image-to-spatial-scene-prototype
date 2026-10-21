import * as THREE from 'three'

export class PointerTracker {
  constructor(canvas) {
    this.canvas = canvas
    this.uv = new THREE.Vector2(0.5, 0.5)
    this.target = new THREE.Vector2(0.5, 0.5)
    this.active = false

    this.onPointerMove = this.onPointerMove.bind(this)
    this.onPointerLeave = this.onPointerLeave.bind(this)

    canvas.addEventListener('pointermove', this.onPointerMove)
    canvas.addEventListener('pointerleave', this.onPointerLeave)
  }

  update(delta) {
    const alpha = 1 - Math.pow(0.0002, delta)
    this.uv.lerp(this.target, alpha)
    return this.uv
  }

  onPointerMove(event) {
    const rect = this.canvas.getBoundingClientRect()
    this.target.set(
      (event.clientX - rect.left) / Math.max(1, rect.width),
      (event.clientY - rect.top) / Math.max(1, rect.height)
    )
    this.active = true
  }

  onPointerLeave() {
    this.target.set(0.5, 0.5)
    this.active = false
  }

  dispose() {
    this.canvas.removeEventListener('pointermove', this.onPointerMove)
    this.canvas.removeEventListener('pointerleave', this.onPointerLeave)
  }
}
