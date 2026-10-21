import { prepareDepth } from './src/depth/prepareDepth.js'
import { resolveFillRadius } from './src/depth/buildLayerData.js'

const W = 768, H = 576, EDGE = 384, DELTA = 0.45, NEAR = 0.72, STEP = 2

// Depth Anything runs at 518x518 and its output is upsampled to the working
// resolution, so an object silhouette never arrives as a clean step: it comes
// in already ramped over several pixels, plus model noise. `ramp` models that.
function makeEdge(ramp, noise) {
  const d = new Float32Array(W * H)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const t = ramp <= 0 ? (x < EDGE ? 0 : 1)
      : Math.min(1, Math.max(0, (x - (EDGE - ramp / 2)) / ramp))
    const s = t * t * (3 - 2 * t)
    d[y * W + x] = NEAR - DELTA * s + (Math.random() - 0.5) * noise
  }
  return d
}

function rampWidth(disp) {
  const row = H >> 1
  const a = disp[row * W + 20], b = disp[row * W + W - 20]
  const hi = a - (a - b) * 0.1, lo = a - (a - b) * 0.9
  let x0 = -1, x1 = -1
  for (let x = 0; x < W; x++) { const v = disp[row * W + x]; if (x0 < 0 && v < hi) x0 = x; if (v < lo) { x1 = x; break } }
  return x1 - x0
}

function cells(disp, edgeCut) {
  const cols = Math.floor(W / STEP), row = H >> 1
  let cut = 0, stretched = 0
  for (let c = 0; c < cols; c++) {
    const x0 = Math.min(W - 1, Math.round((c / cols) * (W - 1)))
    const x1 = Math.min(W - 1, Math.round(((c + 1) / cols) * (W - 1)))
    const span = Math.abs(disp[row * W + x0] - disp[row * W + x1])
    if (span > edgeCut) cut++
    else if (span > 0.04) stretched++
  }
  return { cut, stretched }
}

console.log('=== A/B 诊断：轮廓处的涂抹是「没被裁到」还是「裁了但补全带不够」 ===')
console.log(`边缘跳变 Δ=${DELTA}，网格步长 ${STEP}px，图像 ${W}x${H}`)
console.log('模型软边宽度 = Depth Anything 在 518px 上推理再上采样后，轮廓实际的过渡宽度\n')
console.log('  模型软边  滤波后斜坡 |  阈值0.045        阈值0.100        阈值0.150')
for (const ramp of [0, 2, 4, 8, 16, 24]) {
  const disp = prepareDepth(makeEdge(ramp, 0.02), W, H, { smooth: 0.55 })
  const w = rampWidth(disp)
  const parts = [0.045, 0.100, 0.150].map(t => {
    const { cut, stretched } = cells(disp, t)
    return `裁${String(cut).padStart(2)}格 拖${String(stretched).padStart(2)}格=${String(stretched * STEP).padStart(2)}px`
  })
  console.log(`  ${String(ramp).padStart(6)}px  ${String(w).padStart(8)}px | ` + parts.join('  '))
}

console.log('\n=== 补全带覆盖（当前按图宽算，未考虑 FOV）===')
const Z_FAR = 5
const gap = (fov, s, h) => 0.05 * (1 - (Z_FAR / (1 + s * 2.6)) / Z_FAR) / Math.tan(fov * Math.PI / 360) * h
const band = resolveFillRadius(W, 1)
console.log(`当前补全带 ${band}px = 图宽 ${W} x 5.8%\n  FOV  强度  最坏间隙  覆盖?`)
for (const fov of [25, 46, 52, 70]) for (const s of [0.5, 1.0]) {
  const g = gap(fov, s, H)
  console.log(`  ${String(fov).padStart(3)}  ${s.toFixed(1)}  ${g.toFixed(0).padStart(6)}px   ${g <= band ? 'OK' : '不足 ' + (g / band).toFixed(1) + 'x'}`)
}
console.log('\n间隙 px 正比于图像高度 / tan(FOV/2)，与图宽无关 —— 当前公式的自变量选错了。')
