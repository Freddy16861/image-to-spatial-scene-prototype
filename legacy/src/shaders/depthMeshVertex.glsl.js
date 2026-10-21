export const depthMeshVertexShader = /* glsl */ `
uniform sampler2D uDepthTexture;
uniform float uDepthScale;

varying vec2 vUv;

void main() {
  vUv = uv;
  float depth = texture2D(uDepthTexture, uv).r;
  vec3 p = position;
  p.z += (depth - 0.5) * 1.65 * uDepthScale;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`
