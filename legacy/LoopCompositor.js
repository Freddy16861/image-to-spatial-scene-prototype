// Makes a ONE-WAY camera move loop seamlessly.
//
// ---------------------------------------------------------------------------
// The problem this solves
// ---------------------------------------------------------------------------
// Every preset up to now was a ping-pong: out and back along the same route.
// That was not a stylistic choice, it was forced by an invariant — the loop had
// to be continuous in position AND velocity at the seam, and the only closed
// curve a single camera can trace under that constraint returns to where it
// started. Which is why three rounds of retuning never fixed the complaint:
// "推" presets read as 摆动 because they literally swing.
//
// A push from the left of the frame to the right is monotonic. It cannot be
// position-continuous at the seam. So the seam gets hidden instead of avoided.
//
// ---------------------------------------------------------------------------
// The scheme
// ---------------------------------------------------------------------------
// The trajectory C(u) runs monotonically over u in [0, 1 + BLEND] — past its own
// endpoint by BLEND, at the same velocity. For loop phase p:
//
//   p >= BLEND :  render C(p) alone
//   p <  BLEND :  crossfade C(p + 1) into C(p), weight p / BLEND
//
// Check the joins. At p just under 1 the screen shows C(1). At p = 0 the fade
// weight is 0, so the screen shows C(0 + 1) = C(1) — the same frame. At p =
// BLEND the weight is 1, so it shows C(BLEND) alone, matching the frame before
// it. Continuous at both ends, and every frame in between is a mix of two
// cameras BOTH STILL MOVING THE SAME WAY. That is what makes the dissolve read
// as the push continuing rather than as a cut or a bounce.
//
// Cost: two scene renders during BLEND of the loop, one otherwise.
//
// The alternative — always crossfading two copies half a period apart — is
// simpler but shows a permanent double image, because at 50% weight two very
// different camera positions are equally visible. Keeping the window short is
// what keeps the ghost brief enough to read as motion blur.

import * as THREE from 'three'

// Share of the loop spent dissolving.
//
// 0.16 was too long. The dissolve runs from the END of the move back to its
// START, so however softly it is done, that stretch is content moving BACKWARD —
// at 0.16 of a 5s loop that is 0.8 seconds of visible retreat, which is enough
// to read as the swing this whole mechanism exists to remove.
//
// 0.07 is ~0.35s: long enough not to be a hard jump, short enough that the
// backward stretch reads as a loop restarting rather than as a return leg. The
// motion is genuinely one-directional for 93% of the loop.
export const LOOP_BLEND = 0.07

const COMPOSITE_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

// The colour space chunk at the end is load-bearing, and leaving it out is what
// made the picture go dark and desaturated for the duration of every dissolve.
//
// The targets are created with colorSpace = SRGBColorSpace, so three allocates
// them with an sRGB internal format — which means the GPU DECODES to linear
// automatically when the shader samples them. Writing that linear value straight
// to the canvas skips the encode the canvas expects, and linear values displayed
// as if they were sRGB look exactly like the reported symptom.
//
// Mixing in linear light is also the correct place to do it: a dissolve between
// two exposures is a physical average of light, not of encoded bytes.
const COMPOSITE_FRAGMENT = /* glsl */ `
uniform sampler2D uIncoming;
uniform sampler2D uOutgoing;
uniform float uMix;
varying vec2 vUv;
void main() {
  vec4 a = texture2D(uOutgoing, vUv);
  vec4 b = texture2D(uIncoming, vUv);
  gl_FragColor = mix(a, b, uMix);
  #include <colorspace_fragment>
}
`

export class LoopCompositor {
  constructor() {
    this.targets = null
    this.width = 1
    this.height = 1

    this.quadScene = new THREE.Scene()
    this.quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uIncoming: { value: null },
        uOutgoing: { value: null },
        uMix: { value: 0 }
      },
      vertexShader: COMPOSITE_VERTEX,
      fragmentShader: COMPOSITE_FRAGMENT,
      depthTest: false,
      depthWrite: false
    })
    this.quadScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material))
  }

  setSize(width, height, pixelRatio = 1) {
    const w = Math.max(1, Math.round(width * pixelRatio))
    const h = Math.max(1, Math.round(height * pixelRatio))
    if (this.targets && this.width === w && this.height === h) return
    this.dispose()
    this.width = w
    this.height = h
    const options = {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      // The scene is rendered in sRGB and composited without tone mapping, so
      // the targets must hold the same space or the dissolve shifts colour.
      colorSpace: THREE.SRGBColorSpace,
      depthBuffer: true,
      stencilBuffer: false
    }
    this.targets = [new THREE.WebGLRenderTarget(w, h, options), new THREE.WebGLRenderTarget(w, h, options)]
  }

  // `place(u)` positions the camera at trajectory coordinate u, which may exceed
  // 1 — the path is responsible for extrapolating past its own endpoint.
  render(renderer, scene, camera, phase, place, blend = LOOP_BLEND) {
    const p = ((phase % 1) + 1) % 1

    if (blend <= 0 || p >= blend || !this.targets) {
      place(p)
      renderer.setRenderTarget(null)
      renderer.render(scene, camera)
      return { blended: false, mix: 1 }
    }

    const mix = p / blend
    const [incoming, outgoing] = this.targets

    place(p + 1)
    renderer.setRenderTarget(outgoing)
    renderer.clear()
    renderer.render(scene, camera)

    place(p)
    renderer.setRenderTarget(incoming)
    renderer.clear()
    renderer.render(scene, camera)

    renderer.setRenderTarget(null)
    this.material.uniforms.uIncoming.value = incoming.texture
    this.material.uniforms.uOutgoing.value = outgoing.texture
    this.material.uniforms.uMix.value = mix
    renderer.render(this.quadScene, this.quadCamera)
    return { blended: true, mix }
  }

  dispose() {
    if (!this.targets) return
    for (const target of this.targets) target.dispose()
    this.targets = null
  }
}
