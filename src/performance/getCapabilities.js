export function getCapabilities(renderer) {
  const gl = renderer.getContext()
  const webglVersion = gl instanceof WebGL2RenderingContext ? 'WebGL2' : 'WebGL1'
  const rendererInfo = gl.getParameter(gl.RENDERER)

  return {
    graphics: `${webglVersion}`,
    renderer: rendererInfo || 'Unknown GPU renderer',
    webgpu: 'gpu' in navigator ? 'available' : 'not available'
  }
}
