import puppeteer from 'puppeteer-core'
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new',
  userDataDir: 'video_intro/capture/profile', protocolTimeout: 60000,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--hide-scrollbars'] })
const page = await browser.newPage()
await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 2 })
page.on('console', (m) => console.log('[console]', m.text().slice(0, 200)))
page.on('pageerror', (e) => console.log('[pageerror]', e.message))
await page.goto('http://127.0.0.1:5181/', { waitUntil: 'load' })
await page.waitForFunction(() => /SHARP 就绪/.test(document.querySelector('[data-gpu-title]')?.textContent ?? ''), { timeout: 120000 })
const t0 = Date.now()
console.log(await page.evaluate(async () => {
  const blob = await (await fetch('/verification/photos/portrait.jpg')).blob()
  const dt = new DataTransfer(); dt.items.add(new File([blob], 'portrait.jpg', { type: blob.type }))
  const shell = document.querySelector('.app-shell')
  shell.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true }))
  const types = [...dt.types]
  shell.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
  return types
}))
for (let i = 0; i < 40; i++) {
  await new Promise((r) => setTimeout(r, 1000))
  const s = await page.evaluate(() => [document.querySelector('[data-busy]').hidden, document.querySelector('[data-busy-title]').textContent, document.querySelector('[data-engine-badge]')?.textContent, document.querySelector('[data-status]').textContent])
  console.log(((Date.now() - t0) / 1000).toFixed(1), JSON.stringify(s))
  if (s[0] && /SHARP/.test(s[2])) break
}
await page.screenshot({ path: 'video_intro/check/debug.jpg', type: 'jpeg' })
await browser.close()
