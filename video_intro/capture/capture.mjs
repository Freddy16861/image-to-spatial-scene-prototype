// Real screen capture of Fredepth for the intro video.
//
//   node video_intro/capture/capture.mjs [shot ...]      (run from the repo root)
//
// Drives the real app in headless Chrome on the real GPU (ANGLE/D3D11) at
// 1920x1080 CSS px, DPR 2 -> 3840x2160 frames. Nothing on the user's screen.
//
// Time: the page's performance.now / requestAnimationFrame are swapped for a
// virtual clock (see VT below). In "virtual" phases every video frame is one
// clock tick + one screenshot, so 3D motion is perfectly smooth at 30 fps no
// matter how slow a 4K screenshot is. Phases where the app does real work
// (SHARP inference, Depth Anything, the loop exporter) run on the REAL clock
// and are recorded with CDP screencast, keeping each frame's real timestamp:
// waiting times in the video are the true ones.
//
// Output per shot: frames/<shot>/000001.jpg ... + frames/<shot>/shot.json
// (frame count, real-time segments, cursor/click log in CSS px, notes).

import { mkdirSync, rmSync, writeFileSync, existsSync, readdirSync, renameSync } from 'node:fs'
import { join, resolve } from 'node:path'
import puppeteer from 'puppeteer-core'

const APP = 'http://127.0.0.1:5181'
const ROOT = resolve('video_intro/capture')
const FPS = 30
const DT = 1000 / FPS
const DOWNLOADS = join(ROOT, 'downloads')

const VT = `(() => {
  const realNow = performance.now.bind(performance)
  const realRaf = window.requestAnimationFrame.bind(window)
  const realCaf = window.cancelAnimationFrame.bind(window)
  const vt = { virtual: false, t: 0, offset: 0, q: new Map(), id: 1e7 }
  performance.now = () => (vt.virtual ? vt.t : realNow() + vt.offset)
  window.requestAnimationFrame = (cb) => {
    if (!vt.virtual) return realRaf(cb)
    const id = ++vt.id; vt.q.set(id, cb); return id
  }
  window.cancelAnimationFrame = (id) => { vt.q.delete(id); realCaf(id) }
  vt.enter = () => { vt.t = realNow() + vt.offset; vt.virtual = true }
  vt.exit = () => {
    vt.offset = vt.t - realNow(); vt.virtual = false
    const q = [...vt.q.values()]; vt.q.clear(); q.forEach((cb) => realRaf(cb))
  }
  vt.tick = (dt) => {
    vt.t += dt
    const q = [...vt.q.values()]; vt.q.clear()
    for (const cb of q) { try { cb(vt.t) } catch (e) { console.error(e) } }
  }
  window.__vt = vt
})()`

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2)

class Shot {
  constructor(page, cdp, name) {
    this.page = page
    this.cdp = cdp
    this.name = name
    this.dir = join(ROOT, 'frames', name)
    rmSync(this.dir, { recursive: true, force: true })
    mkdirSync(this.dir, { recursive: true })
    this.n = 0
    this.cursor = { x: 960, y: 1180 } // starts below the frame
    this.log = [] // { f, x, y, ev? }
    this.marks = {}
    this.realSegments = []
    this.notes = []
  }

  async frame() {
    this.n += 1
    await this.page.screenshot({
      path: join(this.dir, `${String(this.n).padStart(6, '0')}.jpg`),
      type: 'jpeg',
      quality: 94,
      optimizeForSpeed: true
    })
    this.log.push({ f: this.n, x: Math.round(this.cursor.x), y: Math.round(this.cursor.y) })
  }

  mark(key) { this.marks[key] = this.n + 1 }
  note(text) { this.notes.push({ f: this.n + 1, text }) }

  async virtual() { await this.page.evaluate(() => window.__vt.enter()) }
  async real() { await this.page.evaluate(() => window.__vt.exit()) }

  // One video frame of virtual time. Spark sorts splats asynchronously, so
  // the pose is rendered, the sort gets a moment of real time, then the same
  // pose is rendered again with the finished sort before the screenshot.
  async tick(settle = 45) {
    await this.page.evaluate((dt) => window.__vt.tick(dt), DT)
    await sleep(settle)
    await this.page.evaluate(() => window.__vt.tick(0))
    await this.frame()
  }

  async hold(seconds, onFrame) {
    const frames = Math.round(seconds * FPS)
    for (let i = 0; i < frames; i += 1) {
      if (onFrame) await onFrame(i / frames, i)
      await this.tick()
    }
  }

  // Move the (redrawn) cursor along an eased path, moving the real mouse too
  // so hover states are genuine.
  async moveTo(x, y, seconds = 0.6) {
    const from = { ...this.cursor }
    await this.hold(seconds, async (p) => {
      const e = ease(Math.min(1, p + 1 / (seconds * FPS)))
      this.cursor = { x: from.x + (x - from.x) * e, y: from.y + (y - from.y) * e }
      if (this.cursor.x >= 0 && this.cursor.y >= 0 && this.cursor.x < 1920 && this.cursor.y < 1080) {
        await this.page.mouse.move(this.cursor.x, this.cursor.y)
      }
    })
    this.cursor = { x, y }
  }

  async center(selector) {
    const box = await (await this.page.waitForSelector(selector, { visible: true })).boundingBox()
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }

  async click(selector, travel = 0.55) {
    const p = await this.center(selector)
    await this.moveTo(p.x, p.y, travel)
    this.log.push({ f: this.n + 1, x: Math.round(p.x), y: Math.round(p.y), ev: 'click' })
    await this.page.mouse.click(p.x, p.y)
    await this.tick()
  }

  // Real-time phase: screencast frames with their true timestamps until
  // `done()` resolves. Frames are written now and re-timed to 30 fps later
  // (retime.mjs) from shot.json's segment list.
  // `action` (the click/drop that starts the work) runs after the switch to
  // real time: app code that yields via rAF or measures time with
  // performance.now must never start under the frozen virtual clock.
  async realUntil(label, action, done, { timeout = 240000 } = {}) {
    await this.real()
    const segDir = join(this.dir, `real_${this.realSegments.length}`)
    mkdirSync(segDir, { recursive: true })
    const stamps = []
    const onFrame = async (event) => {
      const i = stamps.length
      stamps.push(event.metadata.timestamp)
      writeFileSync(join(segDir, `${String(i + 1).padStart(6, '0')}.jpg`), Buffer.from(event.data, 'base64'))
      this.cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {})
    }
    this.cdp.on('Page.screencastFrame', onFrame)
    await this.cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: 3840, maxHeight: 2160, everyNthFrame: 1 })
    const started = Date.now()
    try {
      await action()
      await Promise.race([done(), sleep(timeout).then(() => { throw new Error(`${label}: timeout`) })])
    } finally {
      await this.cdp.send('Page.stopScreencast')
      this.cdp.off('Page.screencastFrame', onFrame)
    }
    const seconds = (Date.now() - started) / 1000
    this.realSegments.push({ label, afterFrame: this.n, dir: `real_${this.realSegments.length}`, stamps, seconds, cursor: { ...this.cursor } })
    console.log(`  [${this.name}] real phase "${label}": ${seconds.toFixed(2)}s, ${stamps.length} screencast frames`)
    await this.virtual()
  }

  save(extra = {}) {
    writeFileSync(join(this.dir, 'shot.json'), JSON.stringify({
      name: this.name, fps: FPS, frames: this.n, css: [1920, 1080], dpr: 2,
      marks: this.marks, notes: this.notes, realSegments: this.realSegments, cursor: this.log, ...extra
    }, null, 1))
    console.log(`  [${this.name}] ${this.n} virtual frames saved`)
  }
}

// --- app helpers -------------------------------------------------------------

async function openApp(page, path = '/') {
  await page.goto(APP + path, { waitUntil: 'load' })
  if (path === '/') {
    await page.waitForFunction(() => /SHARP 就绪/.test(document.querySelector('[data-gpu-title]')?.textContent ?? ''), { timeout: 180000 })
  }
  await sleep(600)
}

async function dropPhoto(shot, file, name) {
  const { page } = shot
  // drag enters from the bottom-left "desktop" and is released on the dropzone
  const target = await shot.center('[data-dropzone]')
  shot.cursor = { x: -80, y: 1000 }
  shot.mark('dragStart')
  await shot.moveTo(target.x - 40, target.y + 30, 0.5)
  await page.evaluate(async (file, name) => {
    const blob = await (await fetch(`/samples/${file}`)).blob()
    window.__drag = new DataTransfer()
    window.__drag.items.add(new File([blob], name, { type: blob.type }))
    document.querySelector('.app-shell').dispatchEvent(new DragEvent('dragenter', { dataTransfer: window.__drag, bubbles: true }))
  }, file, name)
  shot.mark('dragOver')
  await shot.moveTo(target.x, target.y, 0.45)
  shot.log.push({ f: shot.n + 1, x: Math.round(target.x), y: Math.round(target.y), ev: 'drop' })
  shot.mark('drop')
  return () => page.evaluate(() => {
    document.querySelector('.app-shell').dispatchEvent(new DragEvent('drop', { dataTransfer: window.__drag, bubbles: true, cancelable: true }))
  })
}

const isReady = (engine) => async (page) => {
  await page.waitForFunction((engine) => {
    const busy = document.querySelector('[data-busy]')
    const badge = document.querySelector('[data-engine-badge]')?.textContent ?? ''
    return busy?.hidden && badge.includes(engine)
  }, { timeout: 240000, polling: 100 }, engine)
}

async function setControl(page, label, value) {
  await page.evaluate((label, value) => {
    const row = [...document.querySelectorAll('.control')].find((r) => r.querySelector('.control-label')?.firstChild?.textContent.trim() === label)
    if (!row) throw new Error(`no control ${label}`)
    const input = row.querySelector('select, input')
    if (input.type === 'checkbox') { if (input.checked !== value) input.click(); return }
    input.value = String(value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }, label, value)
}

// --- shots -------------------------------------------------------------------

const SHOTS = {
  // s05 drop a photo -> real SHARP wait -> result moving; then s07/s08 on the same page
  async main(shot) {
    const { page } = shot
    await openApp(page)
    await shot.virtual()
    await shot.hold(0.6)
    const release = await dropPhoto(shot, 'girl-dog.jpg', '女孩和狗.jpg')
    await shot.realUntil('sharp', release, () => isReady('SHARP')(page))
    shot.mark('ready')
    await shot.moveTo(1500, 980, 0.8)
    await shot.hold(4.2)

    // s07 motion presets
    shot.mark('motions')
    for (const id of ['horizontal', 'circle', 'zoomIn', 'zoomUp', 'perspective', 'vertical', 'zoomOut', 'zoomLeft', 'staticDepth', 'circle']) {
      shot.mark(`m_${id}`)
      await shot.click(`.motionbar-btn[data-mode="${id}"]`, 0.4)
      await shot.hold(id === 'circle' && shot.marks.m_circle_done ? 2.4 : 1.25)
      if (id === 'circle') shot.marks.m_circle_done = true
    }

    // s08 pointer follow
    shot.mark('pointer')
    await shot.click('.motionbar-btn[data-mode="pointer"]', 0.5)
    const stage = await (await page.$('[data-stage]')).boundingBox()
    const cx = stage.x + stage.width / 2, cy = stage.y + stage.height / 2
    await shot.moveTo(cx, cy, 0.6)
    await shot.hold(6, async (p) => {
      const a = p * Math.PI * 2
      shot.cursor = { x: cx + Math.sin(a) * stage.width * 0.34, y: cy + Math.sin(a * 2) * stage.height * 0.22 }
      await page.mouse.move(shot.cursor.x, shot.cursor.y)
    })

    // s09 export: back to a calibrated path, pick 8 s, record (real time)
    shot.mark('export')
    await shot.click('.motionbar-btn[data-mode="circle"]', 0.7)
    await shot.hold(0.5)
    const sel = await shot.center('[data-seconds]')
    await shot.moveTo(sel.x, sel.y, 0.6)
    await page.select('[data-seconds]', '8')
    shot.log.push({ f: shot.n + 1, x: Math.round(sel.x), y: Math.round(sel.y), ev: 'click' })
    await shot.hold(0.5)
    rmSync(DOWNLOADS, { recursive: true, force: true }); mkdirSync(DOWNLOADS, { recursive: true })
    const rec = await shot.center('[data-record]')
    await shot.moveTo(rec.x, rec.y, 0.5)
    shot.log.push({ f: shot.n + 1, x: Math.round(rec.x), y: Math.round(rec.y), ev: 'click' })
    shot.mark('record')
    await shot.realUntil('record', () => page.click('[data-record]'), async () => {
      await page.waitForFunction(() => /已导出/.test(document.querySelector('[data-status]')?.textContent ?? ''), { timeout: 120000, polling: 100 })
    })
    shot.mark('exported')
    await shot.hold(2.0)
    const file = await waitDownload()
    shot.save({ exportFile: file, status: await page.$eval('[data-status]', (e) => e.textContent) })
  },

  // s06 compare page: LDI (left) vs SHARP (right), same camera
  async compare(shot) {
    const { page } = shot
    await page.goto(`${APP}/compare.html?photo=girl-dog&path=horizontal`, { waitUntil: 'load' })
    await page.waitForFunction(() => document.body.dataset.ready === 'girl-dog', { timeout: 180000 })
    await sleep(1500)
    await shot.virtual()
    await shot.hold(0.8)
    // same camera, same amplitude for both sides: 2x, LDI's own risk shrink off
    const amp = await (await page.$('[data-amp]')).boundingBox()
    await shot.moveTo(amp.x + 4, amp.y + amp.height / 2, 0.7)
    shot.log.push({ f: shot.n + 1, x: Math.round(amp.x + 4), y: Math.round(amp.y + amp.height / 2), ev: 'down' })
    await shot.hold(0.5, async (p) => {
      const v = 1 + Math.round(p * 4) * 0.25
      shot.cursor = { x: amp.x + 4 + (amp.width - 8) * (v - 1) / 2, y: amp.y + amp.height / 2 }
      await page.$eval('[data-amp]', (el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })) }, v)
    })
    await page.$eval('[data-amp]', (el) => { el.value = '2'; el.dispatchEvent(new Event('input', { bubbles: true })) })
    shot.cursor = { x: amp.x + amp.width / 2, y: amp.y + amp.height / 2 }
    shot.log.push({ f: shot.n + 1, x: Math.round(shot.cursor.x), y: Math.round(shot.cursor.y), ev: 'up' })
    await shot.click('[data-safe]', 0.5)
    shot.mark('compare')
    await shot.moveTo(960, 1150, 0.8)
    await shot.hold(14)
    shot.save()
  },

  // s10 offline: block every non-local request, prove it, drop a new photo
  async offline(shot) {
    const { page } = shot
    await openApp(page)
    await page.setRequestInterception(true)
    page.on('request', (req) => {
      const host = new URL(req.url()).hostname
      if (host === '127.0.0.1' || host === 'localhost' || req.url().startsWith('data:') || req.url().startsWith('blob:')) req.continue()
      else req.abort('internetdisconnected')
    })
    const probe = await page.evaluate(async () => {
      try { await fetch('https://www.google.com/generate_204', { mode: 'no-cors', cache: 'no-store' }); return 'reachable' } catch (e) { return `blocked: ${e.message}` }
    })
    console.log('  [offline] external probe:', probe)
    if (probe === 'reachable') throw new Error('offline shot: internet still reachable')
    await shot.virtual()
    await shot.hold(0.8)
    const release = await dropPhoto(shot, 'street.jpg', '街角.jpg')
    await shot.realUntil('sharp-offline', release, () => isReady('SHARP')(page))
    shot.mark('ready')
    await shot.moveTo(1500, 980, 0.8)
    await shot.hold(4.5)
    shot.save({ probe })
  },

  // s11 no GPU: switch the engine to LDI (Depth Anything in the browser)
  // s03 artefact: LDI cut mask + large motion
  async ldi(shot) {
    const { page } = shot
    await openApp(page)
    await shot.virtual()
    await shot.hold(0.3)
    const release = await dropPhoto(shot, 'girl-dog.jpg', '女孩和狗.jpg')
    await shot.realUntil('sharp-pre', release, () => isReady('SHARP')(page))
    await shot.hold(0.6)
    shot.mark('settings')
    await shot.click('[data-panel] > summary', 0.7)
    await shot.hold(0.6)
    const row = await page.evaluateHandle(() => [...document.querySelectorAll('.control')].find((r) => r.textContent.includes('渲染方式')).querySelector('select'))
    const box = await row.boundingBox()
    await shot.moveTo(box.x + box.width / 2, box.y + box.height / 2, 0.6)
    shot.log.push({ f: shot.n + 1, x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2), ev: 'click' })
    shot.mark('switch')
    await shot.realUntil('ldi', () => setControl(page, '渲染方式', 'ldi'), () => isReady('LDI')(page))
    shot.mark('ldiReady')
    await shot.moveTo(1500, 980, 0.8)
    await shot.hold(4.5)

    // artefact view for the pain section
    shot.mark('artifact')
    await setControl(page, '智能安全幅度', false)
    await setControl(page, '运动幅度', 1)
    await setControl(page, '显示裁切 mask', true)
    await page.click('.motionbar-btn[data-mode="horizontal"]')
    await shot.hold(7)
    shot.save()
  },

  // exported loops for the hook and the end wall: samples, 8 s circle each
  async loops(shot) {
    const { page } = shot
    await openApp(page)
    const files = {}
    for (const [i, title] of (process.env.LOOPS_FROM ? ['逆光人像 + 狗', '猫脸特写', '西番莲微距', '开普敦街景', '哥本哈根夜景', '超市货架'].slice(+process.env.LOOPS_FROM) : ['逆光人像 + 狗', '猫脸特写', '西番莲微距', '开普敦街景', '哥本哈根夜景', '超市货架']).entries()) {
      await page.evaluate((title) => {
        document.querySelector('.nav[data-nav="home"]').click()
        ;[...document.querySelectorAll('.sample-open')].find((b) => b.getAttribute('aria-label').includes(title)).click()
      }, title)
      await page.waitForFunction((title) => (document.querySelector('[data-status]')?.textContent ?? '').includes('SHARP 3D 高斯') &&
        document.querySelector('[data-viewer-title]')?.textContent.includes(title.split(' ')[0]) && document.querySelector('[data-busy]').hidden,
        { timeout: 240000, polling: 200 }, title)
      await page.click('.motionbar-btn[data-mode="' + ['circle', 'zoomIn', 'perspective', 'horizontal', 'zoomUp', 'zoomLeft'][i] + '"]')
      await page.select('[data-seconds]', '8')
      rmSync(DOWNLOADS, { recursive: true, force: true }); mkdirSync(DOWNLOADS, { recursive: true })
      await page.click('[data-record]')
      await page.waitForFunction(() => /已导出/.test(document.querySelector('[data-status]')?.textContent ?? ''), { timeout: 120000 })
      const f = await waitDownload()
      const dest = join(ROOT, 'loops', `loop_${i + (+process.env.LOOPS_FROM || 0)}.webm`)
      mkdirSync(join(ROOT, 'loops'), { recursive: true })
      renameSync(join(DOWNLOADS, f), dest)
      files[title] = dest
      console.log('  [loops]', title, '->', dest)
    }
    writeFileSync(join(ROOT, 'loops', `loops${process.env.LOOPS_FROM || ''}.json`), JSON.stringify(files, null, 1))
  }
}

// the rest of the project's showcase photos (verification benchmark set + store interior), exported the same way
SHOTS.gallery = async (shot) => {
  const { page } = shot
  await openApp(page)
  const list = [['/verification/photos/portrait.jpg', 'circle'], ['/verification/photos/living-room.jpg', 'zoomIn'],
    ['/verification/photos/octopus.jpg', 'perspective'], ['/verification/photos/strawberries.jpg', 'zoomUp'],
    ['/verification/photos/kitchen.jpg', 'horizontal'], ['/verification/photos/forest-path.jpg', 'zoomIn'],
    ['/verification/photos/bicycle.jpg', 'zoomLeft'], ['/samples/supermarket.jpg', 'circle']]
  mkdirSync(join(ROOT, 'loops'), { recursive: true })
  for (const [k, [url, path]] of list.entries()) {
    const i = 6 + k
    const name = url.split('/').pop()
    // The app probes the GPU service with a 1.5 s timeout while it computes the instant preview on the
    // main thread; on large photos the probe times out and the app falls back to LDI. Re-drop until SHARP.
    let ok = false
    for (let attempt = 0; attempt < 4 && !ok; attempt += 1) {
      await page.evaluate(async (url, name) => {
        const blob = await (await fetch(url)).blob()
        const dt = new DataTransfer(); dt.items.add(new File([blob], name, { type: blob.type }))
        document.querySelector('.app-shell').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
      }, url, name)
      await sleep(2500)
      ok = await page.waitForFunction((name) => {
        const st = document.querySelector('[data-status]')?.textContent ?? ''
        if (/回退/.test(document.querySelector('[data-engine-badge]')?.textContent ?? '')) return 'fallback'
        return st.includes('SHARP 3D 高斯 · ' + name) && document.querySelector('[data-busy]').hidden ? 'sharp' : false
      }, { timeout: 240000, polling: 200 }, name).then((h) => h.jsonValue()).then((v) => v === 'sharp')
      if (!ok) console.log('  [gallery]', name, 'fell back to LDI (probe timeout), dropping again')
    }
    if (!ok) throw new Error(name + ': SHARP never ran')
    await page.click(`.motionbar-btn[data-mode="${path}"]`)
    await page.select('[data-seconds]', '8')
    rmSync(DOWNLOADS, { recursive: true, force: true }); mkdirSync(DOWNLOADS, { recursive: true })
    await page.click('[data-record]')
    await page.waitForFunction(() => /已导出/.test(document.querySelector('[data-status]')?.textContent ?? ''), { timeout: 120000 })
    renameSync(join(DOWNLOADS, await waitDownload()), join(ROOT, 'loops', `loop_${i}.webm`))
    console.log('  [gallery]', name, '->', `loop_${i}.webm`)
  }
}

SHOTS.wall = async (shot) => {
  const { page } = shot
  await openApp(page)
  const list = [
    '/samples/girl-dog.jpg', '/samples/cat.jpg', '/samples/flower-macro.jpg', '/samples/street.jpg',
    '/samples/night-street.jpg', '/samples/supermarket.jpg', '/verification/photos/portrait.jpg',
    '/verification/photos/living-room.jpg', '/verification/photos/octopus.jpg', '/verification/photos/strawberries.jpg',
    '/verification/photos/kitchen.jpg', '/verification/photos/forest-path.jpg', '/verification/photos/bicycle.jpg',
    '/video_intro/assets/extra/lake.jpg']
  const paths = ['circle', 'horizontal', 'perspective', 'zoomIn', 'circle', 'vertical', 'perspective']
  const only = process.env.WALL_ONLY ? process.env.WALL_ONLY.split(',').map(Number) : null
  const seconds = +(process.env.WALL_SECONDS || 15)
  for (const [i, url] of list.entries()) {
    if (only && !only.includes(i)) continue
    const name = url.split('/').pop()
    let ok = false
    for (let attempt = 0; attempt < 5 && !ok; attempt += 1) {
      await page.evaluate(async (url, name) => {
        const blob = await (await fetch(url)).blob()
        const dt = new DataTransfer(); dt.items.add(new File([blob], name, { type: blob.type }))
        document.querySelector('.app-shell').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
      }, url, name)
      await sleep(2500)
      ok = await page.waitForFunction((name) => {
        const st = document.querySelector('[data-status]')?.textContent ?? ''
        if (/回退/.test(document.querySelector('[data-engine-badge]')?.textContent ?? '')) return 'fallback'
        return st.includes('SHARP 3D 高斯 · ' + name) && document.querySelector('[data-busy]').hidden ? 'sharp' : false
      }, { timeout: 240000, polling: 200 }, name).then((h) => h.jsonValue()).then((v) => v === 'sharp')
      if (!ok) console.log('  [wall]', name, 'fell back to LDI (probe timeout), dropping again')
    }
    if (!ok) throw new Error(name + ': SHARP never ran')
    await page.click(`.motionbar-btn[data-mode="${paths[i % paths.length]}"]`)
    await page.mouse.move(4, 4)
    await sleep(800)
    // the photo's own rectangle inside the stage (contain fit), so no letterbox reaches the wall
    const clip = await page.evaluate(async (url) => {
      const img = new Image(); img.src = url; await img.decode()
      const r = document.querySelector('[data-stage]').getBoundingClientRect()
      const k = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight)
      const w = img.naturalWidth * k, h = img.naturalHeight * k
      return { x: Math.round(r.x + (r.width - w) / 2) + 2, y: Math.round(r.y + (r.height - h) / 2) + 2, width: Math.floor(w) - 4, height: Math.floor(h) - 4 }
    }, url)
    const dir = join(ROOT, 'frames', `wall_${i}`)
    rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true })
    await shot.virtual()
    for (let f = 1; f <= seconds * FPS; f += 1) {
      await page.evaluate((dt) => window.__vt.tick(dt), DT)
      await sleep(45)
      await page.evaluate(() => window.__vt.tick(0))
      await page.screenshot({ path: join(dir, `${String(f).padStart(6, '0')}.jpg`), type: 'jpeg', quality: 93, clip, optimizeForSpeed: true })
    }
    await shot.real()
    writeFileSync(join(dir, 'meta.json'), JSON.stringify({ url, path: paths[i % paths.length], frames: seconds * FPS, clip }))
    console.log('  [wall]', i, name, paths[i % paths.length], `${seconds * FPS} frames`, clip.width + 'x' + clip.height)
  }
}

SHOTS.measure = async (shot) => {
  const { page } = shot
  await openApp(page)
  await page.evaluate(() => [...document.querySelectorAll('.sample-open')][0].click())
  await isReady('SHARP')(page)
  await sleep(1000)
  const box = async (sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round) })
  const out = {
    stage: await box('[data-stage]'), bar: await box('.motionbar'), record: await box('[data-record]'), seconds: await box('[data-seconds]'),
    exportPanel: await page.evaluate(() => { const r = document.querySelector('[data-record]').closest('.panel').getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round) }),
    status: await box('[data-status]'), title: await box('[data-viewer-title]'), settings: await box('[data-panel]')
  }
  await page.goto(`${APP}/compare.html?photo=girl-dog`, { waitUntil: 'load' })
  await page.waitForFunction(() => document.body.dataset.ready === 'girl-dog', { timeout: 180000 })
  out.panes = await box('.panes'); out.controls = await box('.compare-controls')
  writeFileSync(join(ROOT, 'boxes.json'), JSON.stringify(out, null, 1))
  console.log(out)
}

async function waitDownload() {
  for (let i = 0; i < 200; i += 1) {
    const f = existsSync(DOWNLOADS) ? readdirSync(DOWNLOADS).filter((x) => x.endsWith('.webm')) : []
    if (f.length) return f[0]
    await sleep(150)
  }
  throw new Error('download never arrived')
}

// --- run ---------------------------------------------------------------------

const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SHOTS)
const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: 'new',
  protocolTimeout: 600000,
  userDataDir: join(ROOT, 'profile'),
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--window-size=1920,1080', '--hide-scrollbars',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows']
})
for (const name of names) {
  console.log(`shot ${name}`)
  const page = await browser.newPage()
  await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 2 })
  await page.evaluateOnNewDocument(VT)
  // hide the real cursor; the video draws its own from the log
  await page.evaluateOnNewDocument(() => {
    addEventListener('DOMContentLoaded', () => {
      const s = document.createElement('style'); s.textContent = '*{cursor:none!important}'; document.head.append(s)
    })
  })
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message))
  const cdp = await page.createCDPSession()
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS, eventsEnabled: true }).catch(() =>
    cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS }))
  const shot = new Shot(page, cdp, name)
  const t0 = Date.now()
  await SHOTS[name](shot)
  console.log(`shot ${name} done in ${((Date.now() - t0) / 1000).toFixed(0)}s`)
  await page.close()
}
await browser.close()
