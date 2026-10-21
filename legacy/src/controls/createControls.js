import { OrbitControls } from 'three/addons/controls/OrbitControls.js'

export function createControls(camera, canvas) {
  const controls = new OrbitControls(camera, canvas)

  controls.enableDamping = true
  controls.dampingFactor = 0.07
  controls.enablePan = false
  controls.target.set(0, 0, 0)

  controls.minDistance = 4.8
  controls.maxDistance = 8.4

  const azimuth = Math.PI / 10
  controls.minAzimuthAngle = -azimuth
  controls.maxAzimuthAngle = azimuth

  const polarCenter = Math.PI / 2
  const polarRange = Math.PI / 14
  controls.minPolarAngle = polarCenter - polarRange
  controls.maxPolarAngle = polarCenter + polarRange

  return controls
}
