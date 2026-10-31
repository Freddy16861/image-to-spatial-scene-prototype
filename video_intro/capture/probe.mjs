import puppeteer from 'puppeteer-core'
const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: 'new',
  userDataDir: 'video_intro/capture/profile',
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--window-size=1920,1080', '--hide-scrollbars']
})
const page = await browser.newPage()
await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 2 })
page.on('pageerror', (e) => console.log('[pageerror]', e.message))
await page.goto('http://127.0.0.1:5181/', { waitUntil: 'load' })
await page.waitForFunction(() => /SHARP/.test(document.querySelector('[data-gpu-title]')?.textContent ?? ''), { timeout: 120000 }).catch(() => {})
console.log(await page.evaluate(() => {
  const gl = document.createElement('canvas').getContext('webgl2')
  const ext = gl.getExtension('WEBGL_debug_renderer_info')
  return [gl.getParameter(ext.UNMASKED_RENDERER_WEBGL), document.querySelector('[data-gpu-title]').textContent, document.querySelector('[data-gpu-detail]').textContent]
}))
const t = Date.now()
await page.screenshot({ path: 'video_intro/check/probe_home.png' })
console.log('shot ms', Date.now() - t)
await browser.close()
