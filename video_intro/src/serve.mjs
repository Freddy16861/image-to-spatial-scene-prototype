// Static server with HTTP Range support (video seeking needs it): node serve.mjs <dir> <port>
import { createServer } from 'node:http'
import { createReadStream, statSync } from 'node:fs'
import { join, extname, resolve } from 'node:path'
const dir = resolve(process.argv[2] || '.'), port = +(process.argv[3] || 8790)
const T = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.jpg': 'image/jpeg', '.png': 'image/png', '.css': 'text/css' }
createServer((req, res) => {
  const f = join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname))
  if (!f.startsWith(dir)) { res.writeHead(403); return res.end() }
  let st; try { st = statSync(f) } catch { res.writeHead(404); return res.end() }
  const type = T[extname(f)] || 'application/octet-stream'
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '')
  if (m) {
    const a = m[1] ? +m[1] : 0, b = m[2] ? +m[2] : st.size - 1
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${a}-${b}/${st.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': b - a + 1 })
    return createReadStream(f, { start: a, end: b }).pipe(res)
  }
  res.writeHead(200, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': st.size })
  createReadStream(f).pipe(res)
}).listen(port, '127.0.0.1', () => console.log('serving', dir, port))
