// True perspective unprojection.
//
// The reference camera sits at the world origin looking down -Z. Every vertex
// carries its image coordinate and its disparity; the shader reconstructs the
// view ray and pushes the vertex along it to the correct distance:
//
//   Z = 1 / ( d * (1/zNear - 1/zFar) + 1/zFar )      linear in disparity
//   x = (u - 0.5) * 2 * tan(fovX/2) * Z
//   y = (0.5 - v) * 2 * tan(fovY/2) * Z
//
// The important property: when the render camera is also at the origin with the
// same FOV, this reprojects pixel-for-pixel back to the original photograph,
// regardless of the depth map. Depth errors cost nothing at rest and only show
// up as parallax. v1 displaced Z on a flat plane without scaling X and Y, so
// its parallax was geometrically wrong and never read as 3D.
//
// position.xy = (u - 0.5, 0.5 - v)
// position.z  = disparity in [0, 1], 1 = nearest

export const ldiVertexShader = /* glsl */ `
uniform float uInvNear;
uniform float uInvFar;
uniform float uTanX;
uniform float uTanY;

attribute float cutScore;

varying vec2 vUv;
varying float vDisparity;
varying float vCut;

void main() {
  vUv = uv;
  vCut = cutScore;

  float d = clamp(position.z, 0.0, 1.0);
  vDisparity = d;

  float viewZ = 1.0 / max(1e-4, d * (uInvNear - uInvFar) + uInvFar);

  vec3 unprojected = vec3(
    position.x * 2.0 * uTanX * viewZ,
    position.y * 2.0 * uTanY * viewZ,
    -viewZ
  );

  gl_Position = projectionMatrix * modelViewMatrix * vec4(unprojected, 1.0);
}
`

// Diagnostic overlay. Reuses the same vertex shader so the highlight sits in
// exactly the same 3D position as the triangle it describes.
export const ldiFlatFragmentShader = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;

varying vec2 vUv;
varying float vDisparity;

void main() {
  gl_FragColor = vec4(uColor, uOpacity);
}
`

export const ldiFragmentShader = /* glsl */ `
uniform sampler2D uMap;
uniform float uOpacity;
uniform float uShowDepth;
uniform float uFeather;
uniform float uShowLayers;
uniform vec3 uLayerTint;

varying vec2 vUv;
varying float vDisparity;
varying float vCut;

void main() {
  // Feathered cut. Geometry only drops triangles fully inside a depth
  // discontinuity; triangles straddling it are kept and clipped here, where
  // the interpolated score field crosses 1. The visible silhouette therefore
  // has sub-cell precision instead of the grid staircase that hard triangle
  // deletion produced.
  if (uFeather > 0.5 && vCut > 1.0) discard;

  vec4 texel = texture2D(uMap, vUv);

  // Depth view uses a turbo-style ramp, not linear grey. A near subject sits at
  // 0.9-1.0 disparity, where a grey ramp gives almost no separation — the whole
  // creature reads as one flat white and local errors are invisible. Hue
  // separates what luminance cannot.
  float d = clamp(vDisparity, 0.0, 1.0);
  vec3 ramp = clamp(vec3(
    1.5 - abs(4.0 * d - 3.0),
    1.5 - abs(4.0 * d - 2.0),
    1.5 - abs(4.0 * d - 1.0)
  ), 0.0, 1.0);
  vec3 rgb = mix(texel.rgb, ramp, uShowDepth);

  // Layer view: tint each layer a distinct hue over a desaturated image, so
  // "which layer owns this pixel" is readable directly off the screen.
  //
  // Depth view wins when both are on. They are mutually exclusive by nature —
  // a 55% colour wash over a greyscale ramp just produces flat pink, which is
  // exactly what happened when both toggles were left enabled. The UI enforces
  // this too, but the shader must not depend on the UI getting it right.
  float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  float layerWeight = uShowLayers * (1.0 - uShowDepth);
  rgb = mix(rgb, mix(vec3(luma), uLayerTint, 0.55), layerWeight);

  gl_FragColor = vec4(rgb, texel.a * uOpacity);

  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`
