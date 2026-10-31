// Screenshot the preview player at given times: node video_intro/src/check_preview.mjs 3 10 25 ...
import puppeteer from 'puppeteer-core'
import { execSync } from 'node:child_process'
const times = process.argv.slice(2).map(Number)
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new',
  args: ['--autoplay-policy=no-user-gesture-required'] })
const page = await browser.newPage()
await page.setViewport({ width: 1280, height: 1000 })
const errs = []
page.on('pageerror', (e) => errs.push(e.message))
await page.goto(process.env.URL || 'http://127.0.0.1:8790/preview.html', { waitUntil: 'load' })
await new Promise((r) => setTimeout(r, 1500))
const files = []
for (const t of times) {
  await page.evaluate((t) => { const s = document.getElementById('seek'); s.value = t; s.dispatchEvent(new Event('input')) }, t)
  await new Promise((r) => setTimeout(r, 900))
  await page.evaluate((t) => { const s = document.getElementById('seek'); s.value = t; s.dispatchEvent(new Event('input')) }, t)
  await new Promise((r) => setTimeout(r, 400))
  const f = `video_intro/check/p_${String(t).replace('.', '_')}.png`
  await (await page.$('#screen')).screenshot({ path: f })
  files.push(f)
}
console.log('errors:', errs)
await browser.close()
execSync(`python video_intro/src/sheet.py video_intro/check/sheet.png ${files.join(" ")}`)
