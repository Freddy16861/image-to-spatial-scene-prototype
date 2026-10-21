export const pointCloudFragmentShader = /* glsl */ `
precision highp float;

varying vec3 vColor;
varying float vDepth;
varying float vFade;

uniform float uOpacity;

void main() {
  vec2 pointUv = gl_PointCoord - 0.5;
  float dist = length(pointUv);
  float alpha = smoothstep(0.5, 0.1, dist) * vFade * uOpacity;
  if (alpha < 0.02) discard;

  vec3 depthTint = mix(vec3(0.74, 0.82, 0.9), vec3(1.08, 1.02, 0.94), vDepth);
  vec3 color = mix(vec3(0.15, 0.18, 0.2), pow(vColor, vec3(0.84)), 0.86) * depthTint;
  color = mix(color * 0.68, color, alpha);

  gl_FragColor = vec4(color, alpha);
}
`
