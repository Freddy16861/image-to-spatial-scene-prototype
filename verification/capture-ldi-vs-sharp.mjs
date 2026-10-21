// Headless capture of compare.html: LDI (left) vs SHARP (right) at matched poses.
//
//   start-server.bat                         (or npm run dev -- --port 5180)
//   node verification/capture-ldi-vs-sharp.mjs [slug ...]
//
// Writes verification/outputs/ldi-vs-sharp/<slug>@<view>@<amp>x.png through
// the dev server, plus summary.json and index.html next to them.
//
// Uses the locally installed Chrome (or Edge) through puppeteer-core: no
// browser download. GPU flags matter — Spark draws ~1.2M splats per photo,
// which a software WebGL fallback would take minutes per frame to rasterise.
// The GPU string actually used is recorded in summary.json so a capture made
// on SwiftShader cannot pass for a real one.

import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import puppeteer from 'puppeteer-core'

const BASE = process.env.COMPARE_URL ?? 'http://127.0.0.1:5180/compare.html'
const OUT = join('verification', 'outputs', 'ldi-vs-sharp')
const BROWSERS = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
]

// Same poses as visual-regression, then 2x amplitude: the regime the LDI fill
// band was never sized for, which is where a generative representation should
// separate from it if it is going to.
const POSES = [
  { view: 'reference' },
  { view: 'left' },
  { view: 'right' },
  { view: 'up' },
  { view: 'dolly' },
  { view: 'left', amp: 2 },
  { view: 'right', amp: 2 },
  { view: 'dolly', amp: 2 }
]

const slugs = process.argv.slice(2).length
  ? process.argv.slice(2)
  : readdirSync(join('verification', 'splats'))
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.replace(/\.json$/, ''))
      .sort()

const executablePath = BROWSERS.find((p) => existsSync(p))
if (!executablePath) throw new Error('没找到 Chrome 或 Edge')

const browser = await puppeteer.launch({
  executablePath,
  headless: 'new',
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11']
})
const page = await browser.newPage()
await page.setViewport({ width: 1600, height: 900 })
page.on('pageerror', (error) => console.error('  [page]', error.message))

await page.goto(`${BASE}?photo=${slugs[0]}`, { waitUntil: 'load' })
await page.waitForFunction(() => window.compare, { timeout: 60_000 })

const gpu = await page.evaluate(() => {
  const gl = document.createElement('canvas').getContext('webgl2')
  const ext = gl?.getExtension('WEBGL_debug_renderer_info')
  return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown'
})
console.log(`GPU: ${gpu}`)
if (/swiftshader|llvmpipe|software/i.test(gpu)) {
  console.warn('警告：WebGL 走的是软件渲染，SHARP 画面会极慢且不代表真实效果')
}

const summary = { gpu, capturedAt: new Date().toISOString(), poses: POSES, photos: {} }

for (const slug of slugs) {
  const started = Date.now()
  const files = await page.evaluate((s, p) => window.compare.capture(s, p), slug, POSES)

  // Fidelity at rest: mean |render - photo| at the reference pose, per method.
  // LDI is exact by construction except where cuts expose layers behind;
  // SHARP re-synthesises every pixel, so this is its reconstruction loss.
  const fidelity = await page.evaluate(async (s) => {
    await window.compare.pose({ view: 'reference' })
    // Every image is drawn into the PHOTO's 384-wide frame, so the arrays line
    // up even when a canvas is one pixel off the photo's aspect.
    const { width, height } = window.compare.state.metrics
    const H = Math.round((384 * height) / width)
    const grab = async (src) => {
      const image = new Image()
      image.src = src
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = 384
      canvas.height = H
      const ctx = canvas.getContext('2d')
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
      return ctx.getImageData(0, 0, canvas.width, canvas.height).data
    }
    const photo = await grab(`/verification/fixtures/${s}/photo.png`)
    const [ldi, splat] = window.compare.snapshot()
    const mad = (a) => {
      let sum = 0
      for (let i = 0; i < a.length; i += 4) {
        sum += Math.abs(a[i] - photo[i]) + Math.abs(a[i + 1] - photo[i + 1]) + Math.abs(a[i + 2] - photo[i + 2])
      }
      return Math.round((sum / ((a.length / 4) * 3)) * 100) / 100
    }
    return { ldi: mad(await grab(ldi)), sharp: mad(await grab(splat)) }
  }, slug)

  const state = await page.evaluate(() => ({
    layers: window.compare.state.settings.layerCount,
    fov: window.compare.state.settings.perspective,
    zNear: window.compare.state.projection.zNear
  }))
  summary.photos[slug] = { files, referenceMeanAbsDiff: fidelity, ...state }
  console.log(
    `  ok  ${slug.padEnd(14)} ${((Date.now() - started) / 1000).toFixed(1).padStart(5)}s  ` +
      `参考视角偏差 LDI ${fidelity.ldi}  SHARP ${fidelity.sharp}`
  )
}

await browser.close()
writeFileSync(join(OUT, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`)

// Contact page: one row per photo, pose buttons switch every row at once.
const views = POSES.map((p) => `${p.view}@${p.amp ?? 1}x`)
const rows = Object.entries(summary.photos)
  .map(
    ([slug, info]) => `<section><h2>${slug}</h2><p>参考视角与原图平均偏差：LDI ${info.referenceMeanAbsDiff.ldi} · SHARP ${info.referenceMeanAbsDiff.sharp} · FOV ${info.fov}° · ${info.layers} 层</p>
${views.map((v) => `<img loading="lazy" data-v="${v}" src="${slug}@${v}.png" alt="${slug} ${v}">`).join('')}</section>`
  )
  .join('\n')
writeFileSync(
  join(OUT, 'index.html'),
  `<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>LDI vs SHARP Captures</title>
<style>:root{--bg:#0d0f14;--fg:#e6e8ec;--muted:#8b93a3;--line:#2a303c;--accent:#7aa2ff}
body{margin:0;padding:16px;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,"Microsoft YaHei",sans-serif}
.bar{position:sticky;top:0;background:var(--bg);padding:8px 0;display:flex;gap:6px;flex-wrap:wrap;border-bottom:1px solid var(--line);z-index:1}
button{background:#161a22;color:var(--fg);border:1px solid var(--line);border-radius:6px;padding:4px 10px;cursor:pointer}button.on{border-color:var(--accent);color:var(--accent)}
h2{font-size:16px;margin:24px 0 2px}p{margin:0 0 6px;color:var(--muted);font-size:12px}img{display:none;max-width:100%;height:auto}img.on{display:block}</style></head><body>
<h1 style="font-size:20px;margin:0">LDI（左）vs SHARP（右）</h1>
<p>同一相机、同一 FOV、近景锚定到同一 zNear。GPU：${gpu}。键盘 1–${views.length} 切换视角。</p>
<div class="bar">${views.map((v, i) => `<button data-set="${v}">${i + 1} ${v}</button>`).join('')}</div>
${rows}
<script>const vs=${JSON.stringify(views)};function show(v){document.querySelectorAll('img[data-v]').forEach(i=>i.classList.toggle('on',i.dataset.v===v));document.querySelectorAll('button').forEach(b=>b.classList.toggle('on',b.dataset.set===v))}
document.querySelectorAll('button').forEach(b=>b.onclick=()=>show(b.dataset.set));addEventListener('keydown',e=>{const n=+e.key;if(n>=1&&n<=vs.length)show(vs[n-1])});show('left@1x')</script></body></html>
`
)
console.log(`\n对比页：${join(OUT, 'index.html')}`)
