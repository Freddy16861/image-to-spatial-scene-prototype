// End-to-end check of the real app in headless Chrome.
//
//   start-server.bat
//   node verification/e2e-app.mjs [photo.jpg] [--engine auto|sharp|ldi] [--record]
//
// Uploads a photograph through the app's own file input, waits until the
// pipeline settles, and reports what actually ended up on screen: the render
// engine (from the HUD, which is what the user sees), any fallback reason, the
// HUD rows, console errors, and a screenshot. With --record it also exports a
// loop and checks the WebM came out.
//
// GPU: same flags as capture-ldi-vs-sharp.mjs; the WebGL renderer string is
// printed so a software-rendered run cannot pass for a real one.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import puppeteer from 'puppeteer-core'

const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : fallback
}
const photo = resolve(args.find((a) => !a.startsWith('--') && !['auto', 'sharp', 'ldi'].includes(a)) ?? 'verification/photos/cat.jpg')
const engine = flag('engine', 'auto')
const record = args.includes('--record')
const URL = process.env.APP_URL ?? 'http://127.0.0.1:5180/'
const OUT = join('verification', 'outputs', 'e2e')
mkdirSync(OUT, { recursive: true })

const executablePath = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
].find((p) => existsSync(p))

const browser = await puppeteer.launch({
  executablePath,
  headless: 'new',
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11']
})
const page = await browser.newPage()
await page.setViewport({ width: 1440, height: 900 })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => {
  // A failed fetch is reported again, with its URL, by the response hook.
  if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text())
})
page.on('response', (r) => {
  if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`)
})

const downloads = resolve(OUT, 'downloads')
mkdirSync(downloads, { recursive: true })
const cdp = await page.createCDPSession()
await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads })

await page.goto(URL, { waitUntil: 'load' })
const gpu = await page.evaluate(() => {
  const gl = document.createElement('canvas').getContext('webgl2')
  const ext = gl?.getExtension('WEBGL_debug_renderer_info')
  return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown'
})

if (engine !== 'auto') {
  await page.evaluate(() => document.querySelector('[data-collapse]')?.click())
  await page.select('select[data-key="renderEngine"]', engine).catch(async () => {
    // Fallback if the control is keyed differently.
    await page.evaluate((value) => {
      const select = [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'sharp'))
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }, engine)
  })
}

const started = Date.now()
const input = await page.$('input[data-file]')
await input.uploadFile(photo)

// Settled = busy overlay gone AND the HUD names an engine other than the preview.
// The engine row lives in the badge above the info list; keep it in the text.
const hudText = () =>
  page.evaluate(() => [document.querySelector('[data-engine-badge]')?.title, document.querySelector('[data-hud]')?.innerText].filter(Boolean).join('\n'))
let hud = ''
for (let i = 0; i < 240; i += 1) {
  await new Promise((r) => setTimeout(r, 500))
  hud = await hudText()
  const busy = await page.evaluate(() => {
    const el = document.querySelector('[data-busy]')
    // Not offsetParent: the overlay is position:fixed, whose offsetParent is
    // always null — the first version of this check never saw it.
    return el ? !el.hidden : false
  })
  const preview = /启发式预览/.test(hud)
  if (hud && !busy && !preview) break
}
const seconds = ((Date.now() - started) / 1000).toFixed(1)
await new Promise((r) => setTimeout(r, 1500)) // let FPS settle
hud = await hudText()
const status = await page.evaluate(() => document.querySelector('[data-status]')?.innerText ?? '')
const name = `${photo.split(/[\\/]/).pop().replace(/\.\w+$/, '')}-${engine}`
await page.screenshot({ path: join(OUT, `${name}.png`) })

let recording = null
if (record) {
  const before = new Set((await import('node:fs')).readdirSync(downloads))
  await page.evaluate(() => {
    document.querySelector('[data-record]')?.click()
  })
  const t0 = Date.now()
  let file = null
  for (let i = 0; i < 240 && !file; i += 1) {
    await new Promise((r) => setTimeout(r, 500))
    file = (await import('node:fs')).readdirSync(downloads).find((f) => !before.has(f) && f.endsWith('.webm'))
  }
  const size = file ? (await import('node:fs')).statSync(join(downloads, file)).size : 0
  recording = { file, bytes: size, seconds: ((Date.now() - t0) / 1000).toFixed(1) }
}

await browser.close()

const result = { photo, engine, gpu, settleSeconds: Number(seconds), status, hud: hud.split('\n').filter(Boolean), errors, recording }
writeFileSync(join(OUT, `${name}.json`), `${JSON.stringify(result, null, 2)}\n`)
console.log(JSON.stringify(result, null, 2))
process.exit(errors.length ? 1 : 0)
