import GUI from 'lil-gui'

export function createGui(params, callbacks) {
  const gui = new GUI({ title: 'Spatial Controls' })
  gui.domElement.style.marginTop = '18px'

  gui.add(params, 'depthMode', {
    'heuristic fallback': 'heuristic',
    'real model depth': 'real'
  }).name('Depth Mode').onChange(callbacks.reloadCurrent)
  gui.add(params, 'renderMode', {
    'Layered Spatial Scene': 'layered',
    'Textured Depth Mesh': 'mesh',
    'Point Cloud': 'points',
    'Mesh + Point Cloud Hybrid': 'hybrid'
  }).name('Render Mode').onChange(callbacks.applyRenderMode)
  gui.add(callbacks, 'restore').name('Restore')
  gui.add(params, 'depthScale', 0.25, 2.8, 0.01).name('Depth Scale')
  gui.add(params, 'cameraParallax', 0, 1, 0.01).name('Camera Parallax')
  gui.add(params, 'quality', ['Low', 'Medium', 'High']).name('Quality').onChange(callbacks.reloadCurrent)
  gui.add(callbacks, 'resetCamera').name('Reset Camera')

  return {
    updateDisplay() {
      for (const controller of gui.controllersRecursive()) {
        controller.updateDisplay()
      }
    },
    destroy() {
      gui.destroy()
    }
  }
}
