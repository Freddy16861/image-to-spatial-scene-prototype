// Fredepth intro stage. window.STAGE.render(t) draws any moment deterministically.
// Footage = real captures (edl.json clips). MODE 'preview' plays H.264 clips in <video>,
// MODE 'render' shows the captured 4K JPEG frames (window.FRAMES) and STAGE.settled() waits for decode.
(() => {
  const E = window.EDL
  const MODE = window.MODE || 'preview'
  const V = window.LAYOUT === 'v'                 // 9:16 short: square software frame, text on top
  const EN = window.LANG === 'en'                 // English version: same captures, English narration and copy
  const SW = V ? 1000 : 1180, SH = V ? 1000 : 664
  const P = (x, y, vx, vy) => (V ? [vx, vy] : [x, y])
  if (V) document.getElementById('stage').classList.add('v')
  const FPS = E.fps
  const $ = (id) => document.getElementById(id)
  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x))
  const lerp = (a, b, u) => a + (b - a) * u
  const ease = (x) => { x = clamp(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2 }
  const out = (x) => 1 - Math.pow(1 - clamp(x), 3)
  const back = (x) => { x = clamp(x); const c = 1.6; return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2) }
  const SC = Object.fromEntries(E.scenes.map((s) => [s.id, s]))
  const LINES = Object.fromEntries(E.lines.map((l) => [l.id, l]))
  const pending = []

  // time of a phrase inside a narration line (real word timestamps)
  // anchors are written against the Chinese script; the English script names the same words
  const PH = EN ? { 抠图: 'cut out', 分层: 'layers', 补背景: 'patch', 关键帧: 'keyframes', 照片: 'photo', 服务器: 'server',
    排队: 'queue', 按次: 'pay', 水印: 'watermark', 幅度: 'motion' } : {}
  function at(lid, phrase, dt = 0) {
    const l = LINES[lid]
    if (!l) return 0
    phrase = PH[phrase] ?? phrase
    const i = phrase ? l.text.indexOf(phrase) : 0
    return l.start + (l.ct[Math.max(0, i)] ?? 0) + dt
  }

  // ---------------------------------------------------------------- photo for the illustrations
  document.querySelector('#stage').style.setProperty('--photo', `url(${window.ASSET_PHOTO || 'assets/girl-dog.jpg'})`)
  $('dragimg').src = window.ASSET_PHOTO || 'assets/girl-dog.jpg'

  // ---------------------------------------------------------------- static copy (stage.html is written in Chinese)
  if (EN) {
    document.querySelector('#stage').classList.add('en')
    const set = (sel, html) => { const el = document.querySelector(sel); if (el) el.innerHTML = html }
    set('.wbar .real', 'REAL CAPTURE')
    set('.psd-bar span', 'Untitled-1.psd')
    ;['Cut out the subject', 'Split into 3 layers', 'Patch the background', 'Keyframe by hand'].forEach((x, i) => { $('p1steps').children[i].textContent = x })
    set('#p2cloud b', "Someone else's server"); set('#p2cloud small', 'Uploading...')
    set('#p2queue small', 'In queue'); set('#p2price', '$0.30 / image')
    set('#logo .credit', 'Sample photos from Wikimedia Commons: Basile Morin, Augustus Binu, Petar Milošević, Dietmar Rabich, Terragio67, Wilfredor, H. Zell, Marc-Lautenbacher, Mithun Kunwar / Radomianin, KaiBorgeest, Krzysztof Golik (CC BY-SA / CC0)')
  }

  // ---------------------------------------------------------------- left column copy
  const TXT = {
    s01: { eb: '老办法', bad: true, big: ['一张图', '半小时起步'], hl: [1, 'o'], cap: '抠图、分层、补背景、<br>再一帧一帧打关键帧。' },
    s02: { eb: '在线工具', bad: true, big: ['先上传', '再排队'], hl: [0, 'o'], cap: '照片进了<b>别人的服务器</b>，<br>按次收费，导出带水印。' },
    s03: { eb: '效果', bad: true, big: ['一动', '就穿帮'], hl: [1, 'o'], cap: '分层做法在大幅运镜下：<br>边缘<b>撕开</b>，背景<b>拉成一团</b>。' },
    s05: { eb: '01 · 生成', big: ['拖进来', '就是 3D'], hl: [1], cap: '不抠图、不调参数。<br>本机显卡，<b>实测 {sharp} 秒</b>。' },
    s06: { eb: '02 · 真 3D', big: ['不是纸片', '是空间'], hl: [1], cap: 'SHARP 单图生成<br><b>117 万个 3D 高斯</b>，<br>被挡住的部分也一起补出。' },
    s07: { eb: '03 · 运镜', big: ['十种运镜', '一键切换'], hl: [0], cap: '幅度自动收在<br><b>不穿帮</b>的范围里。' },
    s08: { eb: '03 · 运镜', big: ['视角', '跟着鼠标'], hl: [1], cap: '想看哪儿，看哪儿。' },
    s09: { eb: '04 · 导出', big: ['录一圈', '无缝循环'], hl: [1], cap: '选时长，点录制，<br>导出 <b>WebM 循环视频</b>。' },
    s10: { eb: '05 · 本机', big: ['断了网', '照样跑'], hl: [1], cap: '照片不出这台电脑，<br><b>不用注册，不花钱</b>。' },
    s11: { eb: '06 · 兼容', big: ['没有 N 卡', '也能用'], hl: [1], cap: '自动换成<b>浏览器里的<br>分层深度（LDI）</b>。' }
  }
  if (EN) Object.assign(TXT, {
    s01: { eb: 'THE OLD WAY', bad: true, big: ['30 minutes', 'per photo'], hl: [1, 'o'], cap: 'Cut out, split into layers,<br>patch the background,<br>keyframe it by hand.' },
    s02: { eb: 'ONLINE TOOLS', bad: true, big: ['Upload,', 'then wait'], hl: [0, 'o'], cap: "Your photo sits on<br><b>someone else's server</b>.<br>Pay per image, watermarked." },
    s03: { eb: 'THE RESULT', bad: true, big: ['Move it,', 'it breaks'], hl: [1, 'o'], cap: 'Layered depth, big camera move:<br>edges <b>tear</b>, the background <b>smears</b>.' },
    s05: { eb: '01 · GENERATE', big: ['Drop it in,', 'get 3D'], hl: [1], cap: 'No masking, no settings.<br>Local GPU, <b>measured {sharp} s</b>.' },
    s06: { eb: '02 · REAL 3D', big: ['Not layers.', 'A space.'], hl: [1], cap: 'SHARP turns one photo into<br><b>1.17 million 3D Gaussians</b>,<br>filling in what was hidden.' },
    s07: { eb: '03 · CAMERA', big: ['10 presets,', 'one click'], hl: [0], cap: 'Motion stays within<br>a <b>safe range</b>.' },
    s08: { eb: '03 · CAMERA', big: ['The view', 'follows you'], hl: [1], cap: 'Look wherever you like.' },
    s09: { eb: '04 · EXPORT', big: ['One cycle,', 'endless loop'], hl: [1], cap: 'Pick a length, hit record,<br>export a <b>looping WebM video</b>.' },
    s10: { eb: '05 · LOCAL', big: ['Offline,', 'still works'], hl: [1], cap: 'Photos never leave this computer.<br><b>No sign-up, no cost</b>.' },
    s11: { eb: '06 · ANY PC', big: ['No GPU?', 'Still works'], hl: [1], cap: 'Switches to <b>layered depth<br>(LDI) in the browser</b>.' }
  })
  if (V) Object.assign(TXT, {
    s05: { eb: '拖进来就是 3D', big: ['松手', '{sharp} 秒'], hl: [1], cap: '本机显卡实测，<b>未剪辑</b>。' },
    s07: { eb: '十种运镜', big: ['点一下', '就换'], hl: [1], cap: '幅度自动收在不穿帮的范围里。' },
    s09: { eb: '导出', big: ['录一圈', '无缝循环'], hl: [1], cap: '导出 <b>WebM 循环视频</b>。' },
    s10: { eb: '本机运行', big: ['不出电脑', '不花钱'], hl: [1], cap: '照片只在这台电脑上处理。' }
  })
  const real = (label) => E.events.find((e) => e.type === 'real_' + label)
  const fill = (s) => s.replace('{sharp}', (real('sharp')?.seconds ?? 0).toFixed(1))
  const bigEl = $('big')
  let txtFor = null
  function setText(id) {
    if (txtFor === id) return
    txtFor = id
    const T = TXT[id]
    if (!T) return
    $('eyebrow').textContent = T.eb
    $('eyebrow').className = 'eyebrow' + (T.bad ? ' bad' : '')
    bigEl.innerHTML = T.big.map((s, i) => `<div>${fill(s)}${T.hl && T.hl[0] === i ? `<span class="hl ${T.hl[1] || ''}"></span>` : ''}</div>`).join('')
    $('cap').innerHTML = fill(T.cap)
  }
  function drawText(t, s) {
    const T = TXT[s.id]
    const ty = $('type')
    if (!T) { ty.style.opacity = 0; return }
    setText(s.id)
    const u = t - s.start, v = s.end - t
    ty.style.opacity = clamp(v / 0.35)
    ;[...bigEl.children].forEach((d, i) => {
      const k = out((u - 0.15 - i * 0.14) / 0.5)
      d.style.opacity = k
      d.style.transform = `translateY(${(1 - k) * 46}px)`
      const hl = d.querySelector('.hl')
      if (hl) hl.style.transform = `scaleX(${out((u - 0.7) / 0.5)})`
    })
    const c = out((u - 0.55) / 0.5)
    $('cap').style.opacity = c
    $('cap').style.transform = `translateY(${(1 - c) * 20}px)`
    $('eyebrow').style.opacity = out(u / 0.4)
  }

  // ---------------------------------------------------------------- footage
  // crop boxes in capture CSS px (1920x1080 page); height follows the 1180x664 screen
  // measured on the real viewer page (capture/boxes.json); y clamped so the crop stays inside 1080
  const B = V ? {
    stageIn: [380, 100, 880], stage: [430, 140, 940], stageBar: [420, 120, 960],
    exportPanel: [1250, 380, 560], exportBusy: [440, 160, 920], exportStatus: [400, 60, 760]
  } : {
    stageIn: [0, 0, 1920], stage: [330, 140, 1420], stageBar: [230, 110, 1600],
    exportPanel: [1176, 426, 760], exportBusy: [500, 250, 1000], exportStatus: [380, 70, 1100],
    compareTop: [250, 100, 1640], compare: [270, 174, 1610]
  }
  const FULL = V ? [380, 100, 880] : [0, 0, 1920]
  const clipEv = (cid, type) => E.events.filter((e) => e.clip === cid && (!type || e.type === type))
  function cropFor(c, t) {
    const u = t - c.start
    const k = (from, to, t0, d = 0.9) => { const e = ease((t - t0) / d); return from.map((v, i) => lerp(v, to[i], e)) }
    switch (c.zoom) {
      case 'stage': return k(B.stageIn, B.stage, c.start, 1.2)
      case 'stagebar': return B.stageBar
      case 'compare': return k(B.compareTop, B.compare, c.start + 2.2, 1.1)
      case 'stagewide': {
        const done = clipEv(c.id).find((e) => e.type.startsWith('done_'))
        return done ? k(FULL, B.stage, done.t - 0.2, 1.1) : FULL
      }
      case 'export': {
        const rec = clipEv(c.id).find((e) => e.type === 'real_record')
        const done = clipEv(c.id).find((e) => e.type === 'done_record')
        let b = k(B.stageBar, B.exportPanel, c.start + 0.2, 0.9)
        if (rec) b = k(b, B.exportBusy, rec.t - 0.1, 0.8)
        if (done) b = k(b, B.exportStatus, done.t + 0.1, 0.8)
        return b
      }
      default: return FULL
    }
  }
  const media = $('media')
  const holders = {}
  function holder(key, parent, src) {
    if (holders[key]) return holders[key]
    let el
    if (MODE === 'render') { el = document.createElement('img'); el.decoding = 'sync' } else {
      el = document.createElement('video'); el.muted = true; el.playsInline = true; el.preload = 'auto'; el.src = src
    }
    el.style.display = 'none'
    parent.append(el)
    holders[key] = el
    return el
  }
  function showFrame(el, key, i, n, loop = false) {
    el.style.display = 'block'
    i = loop ? ((i % n) + n) % n : clamp(i, 0, n - 1)
    if (MODE === 'render') {
      const src = window.FRAMES[key][i]
      if (el.dataset.src !== src) {
        el.dataset.src = src
        el.src = src
        pending.push(el.decode().catch(() => {}))
      }
      return
    }
    const target = i / FPS
    el._target = target
    if (!el._armed) {
      // a seek issued before metadata arrives is dropped by some browsers: re-apply it once loaded
      el._armed = true
      el.addEventListener('loadedmetadata', () => { el.currentTime = el._target })
    }
    if (el.readyState < 1) return
    if (window.PLAYING) {
      if (el.paused) el.play().catch(() => {})
      if (Math.abs(el.currentTime - target) > 0.25 && !(loop && Math.abs(el.currentTime - target) > (n / FPS) - 0.3)) el.currentTime = target
    } else {
      if (!el.paused) el.pause()
      if (Math.abs(el.currentTime - target) > 0.03) el.currentTime = target
    }
  }
  function hideOthers(keep) {
    for (const [k, el] of Object.entries(holders)) if (!keep.includes(k)) { el.style.display = 'none'; if (el.pause && !el.paused) el.pause() }
  }

  const ccur = $('ccur'), crip = $('crip'), drag = $('dragcard')
  function drawClip(c, t) {
    const i = Math.floor((t - c.start) * FPS + 1e-6)
    const el = holder(c.id, media, `clips/${c.id}.mp4`)
    showFrame(el, c.id, i, c.n)
    const [cx, cy, cw] = cropFor(c, t)
    const s = SW / cw
    media.style.transform = `translate(${-cx * s}px,${-cy * s}px) scale(${s})`
    const [x, y] = c.cursor[clamp(i, 0, c.n - 1)]
    const sx = (x - cx) * s, sy = (y - cy) * s
    ccur.style.opacity = sx > -20 && sy > -20 && sx < SW + 20 && sy < SH + 16 ? 1 : 0
    ccur.style.transform = `translate(${sx}px,${sy}px)`
    // click ripple
    const ev = clipEv(c.id).filter((e) => (e.type === 'click' || e.type === 'drop' || e.type === 'down') && t >= e.t && t < e.t + 0.55).pop()
    if (ev) {
      const p = (t - ev.t) / 0.55
      crip.style.opacity = 1 - p
      crip.style.transform = `translate(${(ev.x - cx) * s}px,${(ev.y - cy) * s}px) scale(${0.4 + p * 0.9})`
      ccur.style.transform += ` scale(${p < 0.15 ? 0.86 : 1})`
    } else crip.style.opacity = 0
    // dragged photo card (the OS drag ghost is not part of the page, so it is drawn here)
    const dr = clipEv(c.id, 'drop')[0]
    if (dr && t > dr.t - 1.0 && t < dr.t + 0.12) {
      drag.style.opacity = t < dr.t ? 1 : 1 - (t - dr.t) / 0.12
      drag.style.transform = `translate(${sx + 14}px,${sy + 18}px) rotate(-4deg) scale(${t < dr.t ? 1 : 0.9})`
      $('dragname').textContent = EN ? (c.id.endsWith('c10') ? 'street-corner.jpg' : 'girl-and-dog.jpg') : c.id.endsWith('c10') ? '街角.jpg' : '女孩和狗.jpg'
    } else drag.style.opacity = 0
    return i
  }

  // ---------------------------------------------------------------- full-bleed loops (hook, wall)
  const full = $('full'), wall = $('wall')
  const LOOPS = E.loopClips || []
  for (let k = 0; k < 14; k++) { const d = document.createElement('div'); d.className = 'cell'; wall.append(d) }
  // showcase photos that ship with the project (public/samples + verification/photos/SOURCES.json)
  const GALLERY = [
    ['逆光人像 + 狗', 'Basile Morin · CC BY-SA 4.0'], ['猫脸特写', 'Augustus Binu · CC BY-SA 3.0'],
    ['西番莲微距', 'Petar Milošević · CC BY-SA 4.0'], ['开普敦街景', 'Dietmar Rabich · CC BY-SA 4.0'],
    ['哥本哈根夜景', 'Terragio67 · CC BY-SA 4.0'], ['超市货架', 'Wilfredor · CC BY-SA 4.0'],
    ['冬日人像', 'Basile Morin · CC BY-SA 4.0'], ['巴西乡村客厅', 'Wilfredor · CC0'],
    ['章鱼', 'H. Zell · CC BY-SA 3.0'], ['有机草莓', 'Marc-Lautenbacher · CC BY-SA 4.0'],
    ['传统厨房', 'Mithun Kunwar / Radomianin · CC BY-SA 4.0'], ['林间小路', 'KaiBorgeest · CC BY-SA 4.0'],
    ['涂鸦墙前的自行车', 'Basile Morin · CC BY-SA 4.0'], ['建材店内景', 'Fredepth 项目自带']
  ]
  const GALLERY_ORDER = [0, 6, 1, 13, 3, 9, 8, 11, 4, 2, 7, 12, 10, 5]
  function drawLoop(parent, key, t0, t, n) {
    const el = holder(key, parent, `clips/${key}.mp4`)
    showFrame(el, key, Math.floor((t - t0) * FPS), n, true)
    return key
  }

  // ---------------------------------------------------------------- chips
  const chipsHost = $('chips')
  const chips = {}
  function chip(id, icon, title, sub, x, y, green) {
    if (!chips[id]) {
      const d = document.createElement('div')
      d.className = 'chip'
      d.innerHTML = `<i class="${green ? 'g' : ''}">${icon}</i><div><b></b><small></small></div>`
      chipsHost.append(d)
      chips[id] = d
    }
    const d = chips[id]
    d.querySelector('b').innerHTML = title
    d.querySelector('small').innerHTML = sub
    d.style.left = x + 'px'; d.style.top = y + 'px'
    return d
  }
  function pop(d, t, t0, t1) {
    const a = back((t - t0) / 0.4), z = clamp((t1 - t) / 0.3)
    const v = t < t0 ? 0 : Math.min(a, z)
    d.style.opacity = clamp(v)
    d.style.transform = `scale(${0.6 + 0.4 * v})`
  }
  const CH = Object.fromEntries((E.chips || []).map((c) => [c.id, c]))
  function drawChips(t) {
    for (const d of Object.values(chips)) d.style.opacity = 0
    const tm = (key, cid, x, y, label) => {
      const c = CH[cid]; if (!c) return
      const sec = clamp(t - c.from, 0, c.to - c.from)
      const done = t >= c.to
      const d = chip(key, done ? '✓' : '⏱', EN ? `<span class="num">${sec.toFixed(1)}</span> s${done ? ' · interactive' : ''}` : `<span class="num">${sec.toFixed(1)}</span> 秒${done ? ' · 可交互' : ''}`, label, x, y, done)
      pop(d, t, c.from + 0.1, c.to + c.hold)
    }
    const L = (zh, en) => (EN ? en : zh)
    tm('timer', 'timer', ...P(1380, 96, 60, 1500), L('实测：松手 → 可交互 · RTX 5070 Ti · 未剪辑', 'Measured: drop → interactive · RTX 5070 Ti · uncut'))
    tm('timer2', 'timer2', ...P(1380, 96, 60, 1500), L('断网状态 · 实测 · 未剪辑', 'Offline · measured · uncut'))
    if (CH.offline) pop(chip('offline', '⛔', L('外网：已断开', 'Internet: disconnected'), L('浏览器外部请求实测失败 · GPU 服务离线模式', 'Outside requests fail · GPU service in offline mode'), 690, 96), t, CH.offline.from + 0.2, CH.offline.from + 6.5)
    if (CH.skip) pop(chip('skip', '✂', L(`已剪去等待 ${CH.skip.seconds} 秒`, `${CH.skip.seconds} s of waiting cut`), L('浏览器首次下载并运行深度模型', 'First run: the browser downloads the depth model'), 1300, 96), t, CH.skip.from, CH.skip.to + 1.2)
    const s06 = SC.s06
    if (s06) pop(chip('ldi', 'L', L('LDI · 分层纸片', 'LDI · paper layers'), L('老做法（同一机位）', 'The old way (same camera)'), 760, 880, false), t, s06.start + 2.6, s06.end - 0.3)
    if (s06) pop(chip('sharp', 'S', L('SHARP · 1,177,359 个 3D 高斯', 'SHARP · 1,177,359 3D Gaussians'), L('本机 GPU · 同一机位、同样 2× 幅度', 'Local GPU · same camera, same 2× motion'), 1290, 880, true), t, s06.start + 2.9, s06.end - 0.3)
    if (LINES.s07_2) pop(chip('safe', '✓', L('智能安全幅度', 'Smart safe range'), L('自动收在不穿帮的范围内', 'Motion kept where nothing breaks'), ...P(1300, 96, 60, 1500), true), t, at('s07_2', '幅度'), SC.s07.end - 0.2)
    const ex = E.events.find((e) => e.type === 'done_record')
    if (ex) pop(chip('file', '▶', L('已导出 8 秒循环视频 · WebM', 'Exported an 8 s loop · WebM'), L('下面播放的，就是导出的这个文件', 'What plays below is that exported file'), ...P(1180, 96, 60, 1500), true), t, ex.t + 0.2, SC.s09.end - 0.2)
    if (SC.s03) pop(chip('art', '!', L('红 = 撕开 · 黄 = 拉成涂抹', 'Red = torn · Yellow = smeared'), L('真实画面 · 分层深度（LDI）· 大幅运镜', 'Real footage · layered depth (LDI) · big move'), 1290, 96), t, SC.s03.start + 1.0, SC.s03.end - 0.2)
  }

  // ---------------------------------------------------------------- subtitles
  const SUBS = []
  // English: split at punctuation, merge short pieces, break long ones at the space nearest the middle
  function enChunks(text) {
    const parts = text.match(/[^,.:;!?]+[,.:;!?]*\s*/g) || [text]
    const merged = []
    for (const p of parts) {
      const last = merged[merged.length - 1]
      if (last && (last.trim().split(/\s+/).length < 3 || p.trim().split(/\s+/).length < 3) && (last + p).trim().length <= 46) merged[merged.length - 1] += p
      else merged.push(p)
    }
    const out = []
    for (const p of merged) {
      if (p.trim().length <= 52) { out.push(p); continue }
      const mid = p.length / 2
      let best = -1
      for (let i = 0; i < p.length; i++) if (p[i] === ' ' && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i
      out.push(p.slice(0, best + 1), p.slice(best + 1))
    }
    return out
  }
  for (const l of E.lines) {
    if (EN) {
      let off = 0
      const chunks = enChunks(l.text).map((p) => { const c = { p, i: off + (p.length - p.trimStart().length) }; off += p.length; return c })
      chunks.forEach((c, k) => {
        const t0 = l.start + (l.ct[c.i] ?? 0) - 0.12
        const t1 = k + 1 < chunks.length ? l.start + (l.ct[chunks[k + 1].i] ?? 0) - 0.12 : l.end + 0.25
        SUBS.push({ t0, t1, text: c.p.trim().replace(/[,;:]$/, '') })
      })
      continue
    }
    const parts = l.text.match(/[^，。、：；！？,]+[，。、：；！？,]?/g) || [l.text]
    const merged = []
    for (const p of parts) {
      if (merged.length && (merged[merged.length - 1].replace(/[，。、：；！？,]/g, '').length < 5 || p.length < 4) && (merged[merged.length - 1] + p).length <= 20) merged[merged.length - 1] += p
      else merged.push(p)
    }
    let off = 0
    const chunks = merged.map((p) => { const c = { p, i: off }; off += p.length; return c })
    chunks.forEach((c, k) => {
      const t0 = l.start + (l.ct[c.i] ?? 0) - 0.12
      const t1 = k + 1 < chunks.length ? l.start + (l.ct[chunks[k + 1].i] ?? 0) - 0.12 : l.end + 0.25
      SUBS.push({ t0, t1, text: c.p.replace(/[，。、：；,]$/, '') })
    })
  }
  const sub = $('sub')
  let subText = null
  function drawSub(t) {
    const s = SUBS.find((x) => t >= x.t0 && t < x.t1)
    const txt = s ? s.text : ''
    if (txt !== subText) { subText = txt; sub.innerHTML = txt ? `<span>${txt}</span>` : '' }
  }

  // ---------------------------------------------------------------- pain illustrations
  function drawP1(t, s) {
    const u = t - s.start, d = s.end - s.start
    const el = $('p1'); el.style.opacity = Math.min(out(u / 0.4), clamp((s.end - t) / 0.3))
    const k = clamp((u - 0.6) / (d - 1.2))
    const mins = Math.floor(k * 30), secs = Math.floor((k * 1800) % 60)
    $('p1clock').textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
    const steps = [...$('p1steps').children]
    const marks = [at('s01_0', '抠图'), at('s01_0', '分层'), at('s01_0', '补背景'), at('s01_0', '关键帧')]
    steps.forEach((x, i) => x.classList.toggle('on', t >= marks[i]))
    const sp = out((t - marks[1]) / 0.8)
    document.querySelector('.l1').style.transform = `translateZ(${sp * 120}px) translateX(${sp * 40}px) rotateY(${-sp * 14}deg)`
    document.querySelector('.l2').style.transform = `translateZ(${sp * 220}px) translateX(${sp * 80}px) rotateY(${-sp * 14}deg)`
    document.querySelector('.l0').style.transform = `rotateY(${-sp * 14}deg)`
    const bg = out((t - marks[2]) / 0.8)
    document.querySelector('.l0').style.filter = `saturate(${0.7 - bg * 0.5}) brightness(${0.85 - bg * 0.3}) blur(${bg * 3}px)`
  }
  function drawP2(t, s) {
    const u = t - s.start
    $('p2').style.opacity = Math.min(out(u / 0.4), clamp((s.end - t) / 0.3))
    const ph = $('p2photo')
    const fly = ease((t - at('s02_0', '照片')) / 1.0)
    ph.style.left = lerp(760, 1340, fly) + 'px'
    ph.style.top = lerp(320, 230, fly) + 'px'
    ph.style.transform = `scale(${lerp(1, 0.28, fly)}) rotate(${lerp(-3, 8, fly)}deg)`
    ph.style.opacity = 1 - clamp((fly - 0.9) / 0.1)
    $('p2cloud').style.opacity = out((t - s.start - 0.3) / 0.4)
    $('p2up').style.width = clamp((t - at('s02_0', '服务器')) / 1.6) * 100 + '%'
    const qT = at('s02_1', '排队')
    $('p2queue').style.opacity = out((t - qT) / 0.3)
    const ahead = Math.max(12, 37 - Math.floor(clamp(t - qT, 0, 9) * 2.5))
    $('p2q').textContent = EN ? `${ahead} ahead` : `前面 ${ahead} 人`
    const pr = $('p2price'); const pT = at('s02_1', '按次')
    pr.style.opacity = out((t - pT) / 0.25); pr.style.transform = `rotate(-6deg) scale(${0.7 + 0.3 * back((t - pT) / 0.4)})`
    const wT = at('s02_1', '水印')
    $('p2wm').style.opacity = out((t - wT) / 0.3)
  }

  // ---------------------------------------------------------------- render
  const win = $('win'), logo = $('logo')
  const WIN_SCENES = ['s03', 's05', 's06', 's07', 's08', 's09', 's10', 's11']
  function render(t) {
    pending.length = 0
    const s = E.scenes.find((x) => t < x.end + 0.125) || E.scenes[E.scenes.length - 1]
    const keep = []
    drawText(t, s)
    $('p1').style.opacity = 0; $('p2').style.opacity = 0
    full.style.opacity = 0; wall.style.opacity = 0; logo.style.opacity = 0
    if (s.id === 's01') drawP1(t, s)
    if (s.id === 's02') drawP2(t, s)

    // window with the real capture
    const c = E.clips.find((x) => t >= x.start && t < x.start + x.dur + 0.13 && x.scene === s.id)
    $('wloop').classList.remove('on')
    if (WIN_SCENES.includes(s.id)) {
      const pv = E.scenes[E.scenes.indexOf(s) - 1]
      const first = !pv || !WIN_SCENES.includes(pv.id)
      const k = first ? out((t - s.start) / 0.6) : 1
      const nx = E.scenes[E.scenes.indexOf(s) + 1]
      const kOut = !nx || !WIN_SCENES.includes(nx.id) ? clamp((s.end - t) / 0.35) : 1
      win.style.opacity = Math.min(k, kOut)
      win.style.transform = `translateY(${(1 - k) * 40}px) scale(${0.96 + 0.04 * k})`
      if (c) { drawClip(c, t); keep.push(c.id) }
      // the exported file plays inside the frame after the recording finished
      if (s.id === 's09' && !c && E.loopClips?.[0]) {
        const lc = E.loopClips[0]
        const t0 = E.clips.find((x) => x.id.endsWith('c09'))
        const st = t0.start + t0.dur
        $('wloop').classList.add('on')
        const el = holder(lc.id + '_win', $('wloop'), `clips/${lc.id}.mp4`)
        showFrame(el, lc.id, Math.floor((t - st) * FPS), lc.n, true)
        keep.push(lc.id + '_win')
        ccur.style.opacity = 0; crip.style.opacity = 0; drag.style.opacity = 0
      }
    } else win.style.opacity = 0

    if (s.id === 's00' && (E.wallClips?.[0] || E.loopClips?.[0])) {
      const v = Math.min(1, clamp((s.end - t) / 0.25))
      full.style.opacity = v
      const lc = E.wallClips?.[0] || E.loopClips[0]
      const bg = holder(lc.id + '_bg', full, `clips/${lc.id}.mp4`); bg.className = 'bg'
      showFrame(bg, lc.id, Math.floor((t - s.start) * FPS), lc.n, true); keep.push(lc.id + '_bg')
      const fg = holder(lc.id + '_fg', full, `clips/${lc.id}.mp4`); fg.className = 'fg'
      showFrame(fg, lc.id, Math.floor((t - s.start) * FPS), lc.n, true); keep.push(lc.id + '_fg')
      full.style.transform = `scale(${1.04 - 0.04 * out((t - s.start) / 4)})`
    }
    if (s.id === 's04') {
      const u = t - s.start
      logo.style.opacity = Math.min(out(u / 0.5), clamp((s.end - t) / 0.3))
      logo.querySelector('.mark').style.transform = `scale(${0.7 + 0.3 * back(u / 0.6)})`
      logo.querySelector('.en').style.opacity = out((u - 0.5) / 0.5)
      logo.querySelector('.zh').style.opacity = out((u - 0.9) / 0.5)
      logo.querySelector('.credit').style.opacity = 0
    }
    if (s.id === 's12') {
      const u = t - s.start
      const endLogo = LINES.s12_2 ? LINES.s12_2.start - 0.5 : s.end - 4.2
      const W = E.wallClips || []
      const order = GALLERY_ORDER.filter((i) => W[i])
      const g1 = s.start + 0.2
      wall.style.opacity = Math.min(out(u / 0.5), clamp((endLogo + 0.4 - t) / 0.4))
      order.forEach((i, k) => {
        const cell = wall.children[k]; if (!cell) return
        const a = out((t - g1 - k * 0.12) / 0.45)
        cell.style.opacity = a; cell.style.transform = `scale(${0.9 + 0.1 * a})`
        const el = holder(W[i].id + '_wall', cell, `clips/${W[i].id}.mp4`)
        showFrame(el, W[i].id, Math.floor((t - s.start) * FPS) + k * 9, W[i].n, true)
        keep.push(W[i].id + '_wall')
      })
      if (t > endLogo) {
        const v = out((t - endLogo) / 0.5)
        logo.style.opacity = v
        logo.querySelector('.mark').style.transform = `scale(${0.7 + 0.3 * back((t - endLogo) / 0.6)})`
        logo.querySelector('.en').style.opacity = out((t - endLogo - 0.4) / 0.5)
        logo.querySelector('.zh').style.opacity = out((t - endLogo - 0.7) / 0.5)
        logo.querySelector('.credit').style.opacity = out((t - endLogo - 1.0) / 0.6)
      }
    }
    hideOthers(keep)
    drawChips(t)
    // the closing tagline is already on the logo card: no subtitle on top of the credits
    if (s.id === 's12' && LINES.s12_2 && t > LINES.s12_2.start - 0.5) { subText = null; sub.innerHTML = '' } else drawSub(t)
    $('sub').className = 'sub' + (s.id === 's00' || s.id === 's12' ? ' dark' : '')
  }
  window.DURATION = E.duration
  window.STAGE = { render, settled: () => Promise.all(pending) }
  window.__ready = true
})()
