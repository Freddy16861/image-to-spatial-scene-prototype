export const depthMeshFragmentShader = /* glsl */ `
precision highp float;

uniform sampler2D uImageTexture;
uniform float uOpacity;

varying vec2 vUv;

void main() {
  vec4 texel = texture2D(uImageTexture, vUv);
  gl_FragColor = vec4(texel.rgb, texel.a * uOpacity);
}
`
