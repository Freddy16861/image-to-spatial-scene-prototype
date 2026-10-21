import * as THREE from 'three'

export function createCamera() {
  const camera = new THREE.PerspectiveCamera(38, 1, 0.02, 80)
  camera.position.set(0, 0.14, 6.6)
  return camera
}
