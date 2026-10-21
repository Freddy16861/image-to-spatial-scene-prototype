export const pointCloudVertexShader = /* glsl */ `
attribute vec3 originalPosition;
attribute vec3 pointColor;
attribute vec4 randomSeed;
attribute vec3 uvDepth;

uniform float uTime;
uniform float uScatter;
uniform float uDepthScale;
uniform float uPointSize;
uniform float uNoiseStrength;
uniform float uNoiseFrequency;
uniform float uLocalForce;
uniform float uLocalForceEnabled;
uniform vec2 uPointer;
uniform float uPixelRatio;

varying vec3 vColor;
varying float vDepth;
varying float vFade;

float hash(vec3 p) {
  return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453123);
}

float noise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);

  float n000 = hash(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash(i + vec3(1.0, 1.0, 1.0));

  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);
  float nxy0 = mix(nx00, nx10, f.y);
  float nxy1 = mix(nx01, nx11, f.y);
  return mix(nxy0, nxy1, f.z);
}

void main() {
  vec3 base = originalPosition;
  float depth = clamp(uvDepth.z, 0.0, 1.0);
  vec3 p = base;
  p.z *= uDepthScale;

  vec3 randomDir = normalize(vec3(
    randomSeed.x * 2.0 - 1.0,
    randomSeed.y * 2.0 - 1.0,
    randomSeed.z * 2.0 - 1.0
  ));

  vec3 flowField = vec3(
    noise(base * uNoiseFrequency + vec3(uTime * 0.12, 0.0, randomSeed.w * 4.0)) - 0.5,
    noise(base.yzx * uNoiseFrequency + vec3(0.0, uTime * 0.16, randomSeed.x * 5.0)) - 0.5,
    noise(base.zxy * uNoiseFrequency + vec3(randomSeed.y * 3.0, 0.0, uTime * 0.18)) - 0.5
  );

  float depthLayer = mix(0.45, 1.55, depth);
  float scatterEase = uScatter * uScatter;
  vec3 scatterOffset =
    randomDir * scatterEase * (0.18 + randomSeed.w * 0.78) * depthLayer +
    flowField * scatterEase * uNoiseStrength * (0.28 + depth * 0.8);
  scatterOffset.z += scatterEase * (depth - 0.5) * 1.05;
  p += scatterOffset;

  vec2 localVector = uvDepth.xy - uPointer;
  localVector.y *= -1.0;
  float pointerDist = length(localVector);
  float localMask = (1.0 - smoothstep(0.02, 0.18, pointerDist)) * uLocalForceEnabled;
  vec3 localPush = vec3(normalize(localVector + 0.0001) * 0.26, 0.36 + depth * 0.45);
  float ripple = sin(pointerDist * 58.0 - uTime * 5.5) * 0.08;
  p += localPush * localMask * uLocalForce + vec3(0.0, 0.0, ripple * localMask * uLocalForce);

  vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mvPosition;

  float perspectiveScale = clamp(3.8 / -mvPosition.z, 0.35, 1.9);
  gl_PointSize = uPointSize * uPixelRatio * perspectiveScale * mix(0.82, 1.18, depth);

  vColor = pointColor;
  vDepth = depth;
  vFade = 1.0 - scatterEase * 0.12;
}
`
