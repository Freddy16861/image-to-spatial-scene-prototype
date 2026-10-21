export function resizeRenderer(renderer, camera) {
  const width = window.innerWidth
  const height = window.innerHeight

  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75))
  renderer.setSize(width, height)

  camera.aspect = width / height
  camera.updateProjectionMatrix()
}
