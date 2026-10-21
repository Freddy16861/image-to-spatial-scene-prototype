// Side-by-side comparison of depth models on the real-photograph fixtures.
//
//   node verification/visual-regression.mjs          # renders every <photo>@<model>
//   node verification/compare-depth-models.mjs       # tables + outputs/depth-comparison.html
//
// The pipeline is held fixed; only the depth differs. So every number here is
// "what the SAME downstream code had to do with this model's answer". Read the
// columns as symptoms, not as a score:
//
//   islands%   area the 暗=远 island repair rewrote. It exists to fix a depth
//              model's bias, so a better model should need it less.
//   rim%       contaminated rim the layer decomposition had to strip — the
//              strawberry red arc. Same logic.
//   stretched  triangles left spanning a depth break (rubber-sheet smear).
//   cut%       share of the reference frame replaced by synthesised layers.
//              Too low with high `stretched` = soft edges the cut could not
//              find; too high = confetti.
//   contam     colour distance between the fill band and the true background.
//
// None of these says "the depth is correct" — only a human looking at the
// renders can. The HTML sheet is the primary output; the table tells you where
// to look first.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { FIXTURE_ROOT, OUTPUT_ROOT, listFixtures } from './lib/fixtures.mjs'

const MODEL_ORDER = ['web-base-q4f16', 'da2-small', 'da2-base', 'moge2', 'depth-pro']
const VIEWS = ['depth', 'left', 'right', 'up', 'dolly']

const rows = []
for (const name of listFixtures()) {
  const [photo, model] = name.split('@')
  if (!model) continue
  const metricsPath = join(OUTPUT_ROOT, name, 'metrics.json')
  if (!existsSync(metricsPath)) continue
  const metrics = JSON.parse(readFileSync(metricsPath, 'utf8'))
  const meta = JSON.parse(readFileSync(join(FIXTURE_ROOT, photo, 'meta.json'), 'utf8'))
  const area = meta.width * meta.height
  rows.push({
    photo,
    model,
    note: meta.note,
    source: meta.source,
    label: meta.depth?.[model]?.label ?? model,
    seconds: meta.depth?.[model]?.seconds ?? null,
    fovY: meta.depth?.[model]?.fovYDegrees ?? null,
    islands: (metrics.islandPixels / area) * 100,
    rim: (metrics.rimPixels / area) * 100,
    stretched: metrics.stretched,
    dropped: metrics.dropped,
    cut: (metrics.cutLoss / area) * 100,
    contamination: metrics.contamination,
    inpainter: metrics.inpainter,
    layers: metrics.settings.layerCount,
    leak: metrics.leak
  })
}

if (rows.length === 0) {
  console.log('\n没有可比较的结果。先跑 depth-service/export_fixtures.py，再跑 node verification/visual-regression.mjs\n')
  process.exit(0)
}

const models = MODEL_ORDER.filter((m) => rows.some((r) => r.model === m)).concat(
  [...new Set(rows.map((r) => r.model))].filter((m) => !MODEL_ORDER.includes(m))
)
const photos = [...new Set(rows.map((r) => r.photo))].sort()
const get = (photo, model) => rows.find((r) => r.photo === photo && r.model === model)

const median = (values) => {
  const v = values.filter((x) => x !== null && Number.isFinite(x)).sort((a, b) => a - b)
  if (v.length === 0) return null
  return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2
}
const fmt = (v, digits = 2) => (v === null || v === undefined ? '—' : Number(v).toFixed(digits))

// ---------------------------------------------------------------------------
// Console summary
// ---------------------------------------------------------------------------
const summary = models.map((model) => {
  const mine = rows.filter((r) => r.model === model)
  return {
    model,
    label: mine[0]?.label ?? model,
    n: mine.length,
    seconds: median(mine.map((r) => r.seconds)),
    islands: median(mine.map((r) => r.islands)),
    rim: median(mine.map((r) => r.rim)),
    stretched: median(mine.map((r) => r.stretched)),
    cut: median(mine.map((r) => r.cut)),
    contamination: median(mine.map((r) => r.contamination)),
    leakTotal: mine.reduce((s, r) => s + r.leak, 0)
  }
})

console.log(`\n深度模型对比：${photos.length} 张照片 × ${models.length} 个模型（管线不变，只换深度）\n`)
console.log('中位数            推理      孤岛修复%  脏边%   拉伸残留   裁切%   补全偏色  露底')
for (const s of summary) {
  console.log(
    `${s.model.padEnd(12)} ${fmt(s.seconds * 1000, 0).padStart(7)}ms ${fmt(s.islands).padStart(9)} ${fmt(s.rim).padStart(7)} ` +
      `${fmt(s.stretched, 0).padStart(9)} ${fmt(s.cut).padStart(7)} ${fmt(s.contamination, 1).padStart(9)} ${String(s.leakTotal).padStart(5)}`
  )
}

console.log('\n逐张：孤岛修复% / 拉伸残留')
console.log(`${''.padEnd(14)}${models.map((m) => m.padStart(16)).join('')}`)
for (const photo of photos) {
  const cells = models.map((m) => {
    const r = get(photo, m)
    return (r ? `${fmt(r.islands, 1)} / ${r.stretched}` : '—').padStart(16)
  })
  console.log(`${photo.padEnd(14)}${cells.join('')}`)
}

// ---------------------------------------------------------------------------
// HTML contact sheet
// ---------------------------------------------------------------------------
const htmlPath = join(OUTPUT_ROOT, 'depth-comparison.html')
const rel = (p) => relative(OUTPUT_ROOT, p).replaceAll('\\', '/')
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

const summaryRows = summary
  .map(
    (s) => `<tr><th>${esc(s.label)}</th><td>${fmt(s.seconds * 1000, 0)} ms</td><td>${fmt(s.islands)}</td>
<td>${fmt(s.rim)}</td><td>${fmt(s.stretched, 0)}</td><td>${fmt(s.cut)}</td><td>${fmt(s.contamination, 1)}</td><td>${s.leakTotal}</td></tr>`
  )
  .join('\n')

const sections = photos
  .map((photo) => {
    const first = rows.find((r) => r.photo === photo)
    const credit = first.source?.page
      ? `<a href="${esc(first.source.page)}">${esc(first.source.title)}</a> · ${esc(first.source.artist)} · ${esc(first.source.license)}`
      : ''
    const cells = models
      .map((model) => {
        const r = get(photo, model)
        if (!r) return `<figure class="cell missing"><figcaption>${esc(model)}：无结果</figcaption></figure>`
        const dir = join(OUTPUT_ROOT, `${photo}@${model}`)
        const imgs = VIEWS.map(
          (v) => `<img loading="lazy" data-view="${v}" src="${rel(join(dir, `${v}.png`))}" alt="${esc(model)} ${v}">`
        ).join('')
        return `<figure class="cell">${imgs}<figcaption><b>${esc(r.label)}</b>
<span>${fmt(r.seconds * 1000, 0)} ms${r.fovY ? ` · FOV ${r.fovY}°` : ''} · ${r.layers} 层 · ${esc(r.inpainter)}</span>
<span>孤岛 ${fmt(r.islands, 1)}% · 脏边 ${fmt(r.rim, 1)}% · 拉伸 ${r.stretched} · 裁切 ${fmt(r.cut, 1)}% · 偏色 ${fmt(r.contamination, 1)}</span></figcaption></figure>`
      })
      .join('\n')
    return `<section><h2>${esc(photo)}</h2><p class="note">${esc(first.note)}</p><p class="credit">${credit}</p>
<div class="grid"><figure class="cell"><img loading="lazy" src="${rel(join(FIXTURE_ROOT, photo, 'photo.png'))}" alt="${esc(photo)}"><figcaption><b>原图</b></figcaption></figure>
${cells}</div></section>`
  })
  .join('\n')

writeFileSync(
  htmlPath,
  `<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Depth Model Comparison</title>
<style>
:root{--bg:#f6f6f4;--fg:#1c1c1c;--muted:#6b6b6b;--line:#ddd;--card:#fff;--accent:#2457d6}
@media (prefers-color-scheme:dark){:root{--bg:#141416;--fg:#e8e8e8;--muted:#9a9a9a;--line:#333;--card:#1d1d20;--accent:#7aa2ff}}
body{margin:0;padding:16px;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,"Microsoft YaHei",sans-serif}
h1{font-size:20px;margin:0 0 4px}h2{font-size:16px;margin:28px 0 2px}
.note{margin:0;color:var(--fg)}.credit{margin:0 0 8px;color:var(--muted);font-size:12px}.credit a{color:var(--accent)}
.bar{position:sticky;top:0;background:var(--bg);padding:8px 0;z-index:1;border-bottom:1px solid var(--line);display:flex;gap:6px;flex-wrap:wrap}
.bar button{border:1px solid var(--line);background:var(--card);color:var(--fg);padding:4px 10px;border-radius:6px;cursor:pointer}
.bar button.on{border-color:var(--accent);color:var(--accent)}
table{border-collapse:collapse;margin:8px 0 4px;background:var(--card)}th,td{border:1px solid var(--line);padding:4px 8px;text-align:right}th{text-align:left}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:8px}
.cell{margin:0;background:var(--card);border:1px solid var(--line);border-radius:6px;overflow:hidden}
.cell img{display:none;width:100%;height:auto}.cell img:not([data-view]),.cell img.on{display:block}
figcaption{padding:6px 8px;font-size:12px;display:flex;flex-direction:column;gap:2px}figcaption span{color:var(--muted)}
.hint{color:var(--muted);font-size:12px;max-width:900px}
</style></head><body>
<h1>深度模型对比</h1>
<p class="hint">同一条 LDI 管线，只换深度来源。数字是「下游代码为这个模型的答案付出了多少补救」的症状，不是分数；判断以画面为准。键盘 1–5 切换视角。</p>
<table><tr><th>中位数</th><th>推理</th><th>孤岛修复%</th><th>脏边%</th><th>拉伸残留</th><th>裁切%</th><th>补全偏色</th><th>露底合计</th></tr>
${summaryRows}</table>
<div class="bar">${VIEWS.map((v, i) => `<button data-set="${v}">${i + 1} ${v === 'depth' ? '深度图' : v}</button>`).join('')}</div>
${sections}
<script>
const views=${JSON.stringify(VIEWS)};
function show(v){document.querySelectorAll('.cell img[data-view]').forEach(i=>i.classList.toggle('on',i.dataset.view===v));
document.querySelectorAll('.bar button').forEach(b=>b.classList.toggle('on',b.dataset.set===v));}
document.querySelectorAll('.bar button').forEach(b=>b.onclick=()=>show(b.dataset.set));
addEventListener('keydown',e=>{const n=+e.key;if(n>=1&&n<=views.length)show(views[n-1]);});
show('depth');
</script></body></html>
`
)
console.log(`\n对比页：${htmlPath}\n`)
