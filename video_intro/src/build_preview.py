"""把舞台（stage.html/css/js + iso.js + timeline.js）内联成一个预览播放器页面。
输出 ../preview/preview.html（Artifact 发布用，audio.mp3 作为附带文件）。
"""
import re
from pathlib import Path

SRC = Path(__file__).resolve().parent
OUT = SRC.parent / 'preview' / 'preview.html'
rd = lambda n: (SRC / n).read_text(encoding='utf-8')

html = rd('stage.html')
import json
import os
VARIANT = os.environ.get('VARIANT', '')
LANG = os.environ.get('LANG_SUF', '')   # '_en' = English version
EN = LANG == '_en'
SUF = (VARIANT and '_' + VARIANT) + LANG
EDL = json.loads(rd(f'edl{SUF}.json'))
OUT = SRC.parent / 'preview' / f'preview{SUF}.html'
CHS = [[f"{i:02d} {s['title']}", s['start']] for i, s in enumerate(EDL['scenes'])]
TOTAL = EDL['duration']
FMT = f"{int(TOTAL // 60)}:{int(TOTAL % 60):02d}"
stage = re.search(r'<!--STAGE-->(.*)<!--/STAGE-->', html, re.S).group(1)
js = (f'window.LAYOUT="{VARIANT or "h"}";window.LANG="{"en" if EN else "zh"}";' + 'window.MODE="preview";window.ASSET_PHOTO="assets/girl-dog.jpg";window.EDL=' + json.dumps(EDL, ensure_ascii=False) + ';\n' + rd('stage.js')).replace('</', '<\\/')

if EN:
    HEAD = f'<h1>Fredepth intro · English · preview v1</h1><p>{len(CHS)} scenes · {FMT} · real screen captures + Serena voiceover</p>'
    NOTE = ('Space plays/pauses, ← → jump 2 s. 空格播放/暂停，← → 前后 2 秒。有修改意见请带上时间点（如「1:05 字幕太长」）。'
            '窗口里是 Fredepth 的真实录屏（软件界面本身是中文），旁白、大字、标注、字幕为英文。')
else:
    HEAD = f"<h1>Fredepth 介绍片{' · 竖版 60 秒' if VARIANT == 'v' else ''} · 预览 v1</h1><p>全片 {len(CHS)} 段 · {FMT} · 真实录屏 + Serena 配音</p>"
    NOTE = '空格播放/暂停，← → 前后 2 秒。有修改意见请带上时间点（如「1:05 运镜切太快」），我攒齐一起改。窗口里的画面全部是 Fredepth 的真实录屏（无界面 Chrome + 本机 RTX 5070 Ti，4K 逐帧录制），等待时间按实测保留。'
page = f'''<meta charset="utf-8">
<title>{'Fredepth Intro' if EN else 'Fredepth 介绍片'}</title>
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&family=JetBrains+Mono:wght@500;700&family=Noto+Sans+SC:wght@400;500;700;900&display=swap" rel="stylesheet">
<style>
/* 播放器外壳：品牌米白 / 墨绿，深色跟随系统；舞台画面本身固定浅色 */
:root{{--pg:#efeee6;--panel:#fbfbf6;--fg:#22261e;--muted:#6f7568;--line:#d9dccf;--accent:#206747;--chip:#e6ebdc;--on:#ff6a35;
  --f-body:Inter,"Noto Sans SC","Microsoft YaHei",sans-serif;--f-mono:"JetBrains Mono",ui-monospace,monospace}}
@media (prefers-color-scheme: dark){{:root:not([data-theme="light"]){{--pg:#151a16;--panel:#1d241f;--fg:#e8ede6;--muted:#a1ad9f;--line:#33403a;--accent:#9ad7ad;--chip:#26302a;--on:#ff6a35;color-scheme:dark}}}}
:root[data-theme="dark"]{{--pg:#151a16;--panel:#1d241f;--fg:#e8ede6;--muted:#a1ad9f;--line:#33403a;--accent:#9ad7ad;--chip:#26302a;--on:#ff6a35;color-scheme:dark}}
body{{background:var(--pg);color:var(--fg);font-family:var(--f-body);padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px));padding-block:20px 32px}}
.wrap{{max-width:1180px;margin:0 auto;display:grid;gap:14px}}
.head{{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:6px 16px}}
.head h1{{margin:0;font-size:clamp(20px,2.4vw,26px);letter-spacing:-.5px;text-wrap:balance}}
.head p{{margin:0;color:var(--muted);font-size:13px}}
.screen{{position:relative;width:100%;aspect-ratio:16/9;max-width:100%;overflow:hidden;border-radius:14px;border:1px solid var(--line);background:#f5f4ee;box-shadow:0 18px 50px #1f272320}}
.screen #stage{{position:absolute;left:0;top:0}}
.big-play{{position:absolute;inset:0;display:grid;place-items:center;background:transparent;border:0;cursor:pointer;z-index:20}}
.big-play span{{width:84px;height:84px;border-radius:50%;background:#22261ee6;color:#ff6a35;display:grid;place-items:center;font-size:30px;box-shadow:0 10px 30px #0004}}
.bar{{display:grid;grid-template-columns:auto 1fr auto;align-items:center;gap:12px;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:10px 14px}}
.btn{{border:1px solid var(--line);background:var(--chip);color:var(--fg);border-radius:9px;height:36px;min-width:44px;padding:0 12px;font:600 14px var(--f-body);cursor:pointer}}
.btn:focus-visible,input:focus-visible{{outline:3px solid var(--accent);outline-offset:2px}}
.seek{{position:relative;min-width:0}}
.seek input{{width:100%;accent-color:var(--accent);margin:0}}
.ticks{{position:absolute;left:0;right:0;top:-7px;height:6px;pointer-events:none}}
.ticks i{{position:absolute;top:0;width:2px;height:6px;background:var(--muted);border-radius:1px}}
.time{{font:500 13px var(--f-mono);color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap}}
.chapters{{display:flex;flex-wrap:wrap;gap:8px}}
.chapters button{{display:flex;gap:8px;align-items:baseline;border:1px solid var(--line);background:var(--panel);color:var(--fg);border-radius:10px;padding:8px 12px;font:600 13px var(--f-body);cursor:pointer}}
.chapters button em{{font:500 12px var(--f-mono);font-style:normal;color:var(--muted)}}
.chapters button.on{{border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)}}
.note{{margin:0;color:var(--muted);font-size:13px;line-height:1.7;max-width:70ch}}
@media (max-width:560px){{.bar{{grid-template-columns:auto 1fr;}}.time{{grid-column:1/-1;justify-self:end}}}}
@media (prefers-reduced-motion:reduce){{.big-play span{{transition:none}}}}
{rd('stage.css')}
{'.screen{aspect-ratio:9/16;max-width:440px;margin:0 auto}' if VARIANT == 'v' else ''}
.screen #stage .media video{{background:#f4f6f8}}
</style>
<div class="wrap">
  <div class="head">{HEAD}</div>
  <div class="screen" id="screen">
    {stage}
    <button class="big-play" id="bigPlay" aria-label="{'Play' if EN else '播放'}"><span>▶</span></button>
  </div>
  <div class="bar">
    <button class="btn" id="play" aria-label="播放或暂停">▶</button>
    <div class="seek"><div class="ticks" id="ticks"></div><input id="seek" type="range" min="0" max="{TOTAL:.2f}" step="0.01" value="0" aria-label="进度"></div>
    <span class="time" id="time">0:00.0 / {FMT}</span>
  </div>
  <div class="chapters" id="chapters"></div>
  <p class="note">{NOTE}</p>
</div>
<audio id="audio" src="audio{SUF}.mp3" preload="auto"></audio>
<script>
{js}
</script>
<script>
(() => {{
  const audio = document.getElementById('audio'), stage = document.getElementById('stage'), screen = document.getElementById('screen');
  const seek = document.getElementById('seek'), play = document.getElementById('play'), big = document.getElementById('bigPlay'), time = document.getElementById('time');
  const D = window.DURATION;
  const CH = {json.dumps(CHS, ensure_ascii=False)};
  const fmt = (s) => Math.floor(s / 60) + ':' + (s % 60).toFixed(1).padStart(4, '0');
  const fit = () => {{ stage.style.transform = 'scale(' + screen.clientWidth / {1080 if VARIANT == 'v' else 1920} + ')'; }};
  let t = 0, playing = false;
  const draw = () => {{ STAGE.render(t); seek.value = t; time.textContent = fmt(t) + ' / ' + fmt(D).replace('.0', '');
    document.querySelectorAll('#chapters button').forEach((b, i) => b.classList.toggle('on', t >= CH[i][1] && (i === CH.length - 1 || t < CH[i + 1][1]))); }};
  const loop = () => {{ if (playing) {{ t = Math.min(D, audio.currentTime); draw(); if (audio.ended || t >= D) stop(); requestAnimationFrame(loop); }} }};
  const start = () => {{ if (t >= D - 0.05) t = 0; audio.currentTime = t; audio.play().then(() => {{ playing = true; window.PLAYING = true; play.textContent = '❚❚'; big.hidden = true; loop(); }}).catch(() => {{}}); }};
  const stop = () => {{ playing = false; window.PLAYING = false; audio.pause(); play.textContent = '▶'; }};
  const toggle = () => (playing ? stop() : start());
  const go = (s) => {{ t = Math.max(0, Math.min(D, s)); audio.currentTime = t; draw(); }};
  play.onclick = toggle; big.onclick = () => {{ go(0); start(); }};
  seek.oninput = () => go(parseFloat(seek.value));
  const ticks = document.getElementById('ticks'), chs = document.getElementById('chapters');
  CH.forEach(([name, s]) => {{
    const i = document.createElement('i'); i.style.left = (s / D * 100) + '%'; ticks.appendChild(i);
    const b = document.createElement('button'); b.innerHTML = name + ' <em>' + fmt(s).replace('.0', '') + '</em>'; b.onclick = () => go(s); chs.appendChild(b);
  }});
  document.addEventListener('keydown', (e) => {{
    if (e.target.tagName === 'INPUT' && e.key !== ' ') return;
    if (e.key === ' ') {{ e.preventDefault(); toggle(); }} else if (e.key === 'ArrowRight') go(t + 2); else if (e.key === 'ArrowLeft') go(t - 2);
  }});
  window.addEventListener('resize', () => {{ fit(); draw(); }});
  fit();
  document.fonts.ready.then(() => {{ go(0); }});
}})();
</script>
'''
OUT.parent.mkdir(exist_ok=True)
OUT.write_text(page, encoding='utf-8')
print('wrote', OUT, len(page) // 1024, 'KB')
