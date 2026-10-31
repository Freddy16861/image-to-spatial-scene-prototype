"""Defaults: no film grain (page default grain=0), x264 crf 17 slow. Add ?grain=0.024&ghold=3 to the page URL for a light grain look.
Parallel render: WORKERS headless-Chrome instances each render one slice of frames to its own x264 part,
then the parts are joined losslessly (-c copy) and muxed with mix.aac. 4 workers = sweet spot on the Raider A18 (~2.5x)."""
import json, os, sys, time, base64, subprocess, threading, math, http.server, functools, tempfile
from pathlib import Path
import requests
from websockets.sync.client import connect
HERE = Path(__file__).resolve().parent; PROJ = HERE.parent; LANG = os.environ.get("LANG_SUF", "")   # "_en" = English version
PARTS = HERE / ("parts" + ("_v" if os.environ.get("VARIANT") == "v" else "") + LANG); PARTS.mkdir(exist_ok=True)
CHROME = r"D:\OpenMontage\remotion-composer\node_modules\.remotion\chrome-headless-shell\win64\chrome-headless-shell-win64\chrome-headless-shell.exe"
FFMPEG = r"D:\OpenMontage\remotion-composer\node_modules\@remotion\compositor-win32-x64-msvc\ffmpeg.exe"
OUT = PROJ / os.environ.get("OUTNAME", "fredepth_intro.mp4"); FPS = 30; PORT = 8766; WORKERS = int(os.environ.get("WORKERS", "4"))
W, H = (1080, 1920) if os.environ.get("VARIANT") == "v" else (1920, 1080); SUF = ("_v" if os.environ.get("VARIANT") == "v" else "") + LANG
SCALE = int(os.environ.get("SCALE", "2")); CRF = os.environ.get("CRF", "14"); TEST = os.environ.get("TEST")   # SCALE=2 -> 3840x2160；TEST="起,止"(秒) 只渲染一小段做对比
log = open(HERE / "render_log.txt", "a", encoding="utf-8"); lock = threading.Lock()
def w(m):
    with lock: print(m, flush=True); log.write(m + "\n"); log.flush()
class Q(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".jpg": "image/jpeg"}
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), functools.partial(Q, directory=str(PROJ)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
w(f"--- parallel render start {time.strftime('%H:%M:%S')} · {WORKERS} workers")
class Page:
    def __init__(self, idx):
        import socket; _s = socket.socket(); _s.bind(("127.0.0.1", 0)); self.port = _s.getsockname()[1]; _s.close()   # fresh free port, never a stale Chrome
        prof = tempfile.mkdtemp(prefix=f"fde_r{idx}_")
        self.ch = subprocess.Popen([CHROME, f"--remote-debugging-port={self.port}", f"--user-data-dir={prof}", f"--window-size={W},{H}", "--hide-scrollbars",
            "--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-gpu-rasterization", "--disable-background-timer-throttling",
            "--disable-renderer-backgrounding", "--force-device-scale-factor=1", "--mute-audio", "about:blank"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(80):
            try:
                pages = [t for t in requests.get(f"http://127.0.0.1:{self.port}/json/list", timeout=1).json() if t["type"] == "page"]
                if pages: break
            except Exception: pass
            time.sleep(0.25)
        self.ws = connect(pages[0]["webSocketDebuggerUrl"], max_size=None); self.mid = 0
        self.send("Emulation.setDeviceMetricsOverride", {"width": W, "height": H, "deviceScaleFactor": SCALE, "mobile": False})
        self.send("Page.navigate", {"url": f"http://127.0.0.1:{PORT}/render/" + os.environ.get("PAGE", f"index{SUF}.html")})
        t0 = time.time()
        while not self.ev("!!window.__ready"):
            if time.time() - t0 > 120: self.ch.terminate(); raise RuntimeError("page never became ready")
            time.sleep(0.25)
    def send(self, m, p=None):
        self.mid += 1; i = self.mid; self.ws.send(json.dumps({"id": i, "method": m, "params": p or {}}))
        while True:
            r = json.loads(self.ws.recv())
            if r.get("id") == i:
                if "error" in r: raise RuntimeError(f"{m}: {r['error']}")
                return r.get("result", {})
    def ev(self, x):
        r = self.send("Runtime.evaluate", {"expression": x, "returnByValue": True, "awaitPromise": True})
        if "exceptionDetails" in r: raise RuntimeError(str(r["exceptionDetails"])[:300])
        return r.get("result", {}).get("value")
    def shot(self): return base64.b64decode(self.send("Page.captureScreenshot", {"format": "png", "fromSurface": True})["data"])
    def close(self):
        try: self.ws.close()
        except Exception: pass
        self.ch.terminate()
# sanity + spot frames on one page first, so a broken page never burns a full render
p = Page(0)
gpu = p.ev("(()=>{const g=document.createElement('canvas').getContext('webgl2');const x=g&&g.getExtension('WEBGL_debug_renderer_info');return x?g.getParameter(x.UNMASKED_RENDERER_WEBGL):'unknown'})()")
dur = p.ev("window.DURATION"); N = math.ceil(dur * FPS); F0 = 0
if TEST: t0, t1 = map(float, TEST.split(",")); F0 = int(t0 * FPS); N = int((t1 - t0) * FPS); OUT = PROJ / "test_out.mp4"; PARTS = HERE / "parts_test"; PARTS.mkdir(exist_ok=True)
chk = p.ev("(async()=>{STAGE.render(" + os.environ.get("SANITY_T", "66") + ");await STAGE.settled();return document.getElementById('big').textContent.slice(0,40)+' | '+document.getElementById('media').style.transform+' | '+[...document.querySelectorAll('#media img')].filter(i=>i.style.display!=='none').map(i=>i.naturalWidth).join(',')})()")
w(f"GPU: {gpu} · duration {dur}s · {N} frames · sanity t=60: {chk}")
if "NaN" in str(chk) or not any((c.isalpha() if LANG else '\u4e00' <= c <= '\u9fff') for c in str(chk).split(' | ')[0]): p.close(); raise SystemExit("sanity check failed, aborting render")
(HERE / "check").mkdir(exist_ok=True)
for ts in () if TEST else ((2.0, 10.0, 20.0, 30.0, 45.0, 58.0, dur - 6, dur - 1) if SUF else (2.0, 8.0, 22.0, 29.0, 40.0, 55.0, 68.0, 90.0, 108.0, 125.0, 135.0, 150.0, 160.0, dur - 1)):
    p.ev(f"(async()=>{{STAGE.render({ts});await STAGE.settled()}})()"); (HERE / "check" / f"t{SUF}{int(ts):03d}.png").write_bytes(p.shot())
p.close()
per = math.ceil(N / WORKERS); done = [0] * WORKERS; errs = []; threads = str(max(4, 32 // WORKERS))
def worker(i):
    a, b = i * per, min(N, (i + 1) * per); out = PARTS / f"part{i}.mp4"; ok = PARTS / f"part{i}.ok"
    if ok.exists() and out.exists(): done[i] = b - a; return   # resume: slice already finished
    time.sleep(i * 3)   # stagger Chrome start-ups
    try:
        pg = None
        for attempt in range(3):
            try: pg = Page(i); break
            except Exception as e:
                w(f"part{i}: page start failed (try {attempt + 1}/3): {str(e)[:120]}")
                if attempt == 2: raise
        ff = subprocess.Popen([FFMPEG, "-y", "-loglevel", "error", "-f", "image2pipe", "-vcodec", "png", "-framerate", str(FPS), "-i", "-",
            "-vf", f"scale={W*SCALE}:{H*SCALE}:flags=lanczos+accurate_rnd+full_chroma_int:out_range=tv:out_color_matrix=bt709,format=yuv420p", "-c:v", "libx264", "-preset", "slow", "-crf", CRF, "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-threads", threads,
            "-pix_fmt", "yuv420p", "-color_range", "tv", str(out)], stdin=subprocess.PIPE, stderr=open(PARTS / f"part{i}.err.txt", "w"))
        for f in range(a, b):
            pg.ev(f"(async()=>{{STAGE.render({(F0 + f) / FPS:.6f});await STAGE.settled()}})()"); ff.stdin.write(pg.shot()); done[i] = f - a + 1
        ff.stdin.close()
        if ff.wait() != 0: errs.append(f"part{i} ffmpeg error")
        else: ok.write_text("ok")
        pg.close()
    except Exception as e:
        errs.append(f"part{i}: {str(e)[:300]}")
t1 = time.time(); th = [threading.Thread(target=worker, args=(i,)) for i in range(WORKERS)]
for x in th: x.start()
while any(x.is_alive() for x in th):
    time.sleep(10); n = sum(done); el = time.time() - t1; fps = n / el if el else 0
    w(f"frames {n}/{N} · {fps:.1f} fps · eta {((N - n) / fps / 60 if fps else 0):.1f} min")
if errs: w("ERRORS: " + "; ".join(errs)); raise SystemExit("render failed")
lst = PARTS / "list.txt"; lst.write_text("".join(f"file 'part{i}.mp4'\n" for i in range(WORKERS)), encoding="utf-8")
rc = (subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(lst), "-c", "copy", "-movflags", "+faststart", str(OUT)]).returncode if TEST else
      subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(lst), "-i", str(HERE / f"mix{SUF}.aac"),
    "-map", "0:v", "-map", "1:a", "-c", "copy", "-bsf:a", "aac_adtstoasc", "-movflags", "+faststart", "-t", f"{N / FPS:.6f}", str(OUT)]).returncode)
srv.shutdown()
if rc == 0:
    for f in PARTS.glob("part*.ok"): f.unlink()
w(f"ffmpeg concat exit {rc} · render {(time.time()-t1)/60:.1f} min")
w(f"RENDER DONE {OUT if rc == 0 else 'FAILED'}")
