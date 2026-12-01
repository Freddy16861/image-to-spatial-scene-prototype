"""CPU-only gateway for research tests. No CUDA dependencies on the VPS."""
import asyncio
import hashlib
import io
import json
import logging
import os
from pathlib import Path
import secrets
import sqlite3
import threading
import time
from contextlib import asynccontextmanager
from concurrent.futures import ThreadPoolExecutor

from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from PIL import Image, ImageOps, UnidentifiedImageError

ROOT = Path(os.environ.get("FREDEPTH_DATA", "/home/ubuntu/fredepth/shared"))
ROOT.mkdir(parents=True, exist_ok=True)
RESULTS = ROOT / "results"
RESULTS.mkdir(exist_ok=True)
DB = ROOT / "jobs.sqlite3"
LIMIT = int(os.environ.get("FREDEPTH_DAILY_LIMIT", "3"))
TTL = 3600
MAX_BYTES = 8 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = 16_000_000
lock = threading.RLock()
pool = ThreadPoolExecutor(max_workers=1)
log = logging.getLogger("fredepth")

def connect():
    db = sqlite3.connect(DB, timeout=15)
    db.row_factory = sqlite3.Row
    return db

def initialise():
    with connect() as db:
        db.execute("CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, owner TEXT, ip TEXT, day TEXT, created REAL, state TEXT, info TEXT, error TEXT)")
        db.execute("UPDATE jobs SET state='failed',error='Service restarted; please retry' WHERE state IN ('queued','processing')")
    cleanup()

def cleanup():
    with lock, connect() as db:
        old = db.execute("SELECT id FROM jobs WHERE created < ? AND state NOT IN ('queued','processing')", (time.time() - TTL,)).fetchall()
        for row in old:
            (RESULTS / (row['id'] + '.ply')).unlink(missing_ok=True)
        db.execute("UPDATE jobs SET state='expired', info=NULL WHERE created < ? AND state NOT IN ('queued','processing')", (time.time() - TTL,))
        db.execute("DELETE FROM jobs WHERE created < ?", (time.time() - 172800,))

async def janitor():
    while True:
        await asyncio.sleep(60)
        await asyncio.to_thread(cleanup)

@asynccontextmanager
async def lifespan(app):
    initialise()
    task = asyncio.create_task(janitor())
    yield
    task.cancel()
    pool.shutdown(wait=False, cancel_futures=True)

app = FastAPI(title="Fredepth research gateway", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

def owner(request):
    value = request.cookies.get("fredepth_session", "")
    return value if len(value) == 64 and all(c in '0123456789abcdef' for c in value) else None

def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()

def same_origin(request):
    origin = request.headers.get("origin")
    if origin and origin.rstrip('/') != str(request.base_url).rstrip('/'):
        raise HTTPException(403, "Origin not allowed")
    if request.headers.get("sec-fetch-site") == "cross-site":
        raise HTTPException(403, "Cross-site request not allowed")

@app.middleware("http")
async def guard(request, call_next):
    if request.method == "POST":
        try:
            size = int(request.headers.get('content-length', '0'))
        except ValueError:
            return JSONResponse({"detail": "Invalid content length"}, status_code=400)
        if size > MAX_BYTES + 65536:
            return JSONResponse({"detail": "Image upload limit is 8 MB"}, status_code=413)
    response = await call_next(request)
    response.headers['Cache-Control'] = 'no-store'
    response.headers['X-Content-Type-Options'] = 'nosniff'
    return response

@app.get('/health')
def health(request: Request):
    # This endpoint MUST NOT wake a GPU container during regular UI polling.
    response = JSONResponse({"ok": True, "service": "fredepth", "device": "modal",
        "gpu": "Modal L4", "splat": True, "transport": "jobs",
        "warmup": {"state": "ready"}, "dailyLimit": LIMIT, "retentionSeconds": TTL})
    if owner(request) is None:
        response.set_cookie('fredepth_session', secrets.token_hex(32), secure=True,
                            httponly=True, samesite='strict', max_age=604800, path='/gpu')
    return response

def run_job(job_id, photo):
    try:
        with connect() as db:
            db.execute("UPDATE jobs SET state='processing' WHERE id=?", (job_id,))
        import modal
        worker = modal.Cls.from_name('fredepth-gpu', 'FredepthGpu')()
        output = worker.predict.remote(photo)
        ply = output['ply']
        if not ply.startswith(b'ply\n') or len(ply) > 150 * 1024 * 1024:
            raise ValueError('Invalid worker output')
        temporary = RESULTS / (job_id + '.tmp')
        temporary.write_bytes(ply)
        temporary.replace(RESULTS / (job_id + '.ply'))
        with connect() as db:
            db.execute("UPDATE jobs SET state='ready',info=? WHERE id=?", (json.dumps(output['info']), job_id))
        log.info('Job %s completed (%d bytes)', job_id, len(ply))
    except Exception:
        log.exception('Job %s failed', job_id)
        with connect() as db:
            db.execute("UPDATE jobs SET state='failed',error='Cloud GPU processing failed; please retry later' WHERE id=?", (job_id,))
    finally:
        # Uploaded multipart temporary files are closed; original inputs are not retained.
        photo = None

@app.post('/jobs', status_code=202)
async def submit(request: Request, image: UploadFile = File(...)):
    same_origin(request)
    session = owner(request)
    if session is None:
        raise HTTPException(403, 'Open the page and enable cookies before uploading')
    content = await image.read(MAX_BYTES + 1)
    await image.close()
    if len(content) > MAX_BYTES:
        raise HTTPException(413, 'Image upload limit is 8 MB')
    try:
        with Image.open(io.BytesIO(content)) as raw:
            if raw.format not in ('JPEG', 'PNG', 'WEBP') or raw.width * raw.height > 16_000_000:
                raise ValueError('Unsupported image or too many pixels')
            picture = ImageOps.exif_transpose(raw).convert('RGB')
        picture.thumbnail((1024, 1024))
        buf = io.BytesIO()
        picture.save(buf, format='PNG')
        photo = buf.getvalue()
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        raise HTTPException(400, 'Use a valid JPG, PNG or WEBP image up to 16 megapixels')
    # Nginx replaces the untrusted client value with the real TCP peer address.
    ip = digest(request.headers.get('x-real-ip', request.client.host))
    session_hash = digest(session)
    day = time.strftime('%Y-%m-%d', time.gmtime())
    cleanup()
    with lock, connect() as db:
        db.execute('BEGIN IMMEDIATE')
        active = db.execute("SELECT COUNT(*) FROM jobs WHERE state IN ('queued','processing')").fetchone()[0]
        if active >= 3:
            raise HTTPException(429, 'Cloud GPU queue is full; please try later')
        used = db.execute("SELECT COUNT(*) FROM jobs WHERE day=? AND (owner=? OR ip=?) AND state != 'failed'", (day, session_hash, ip)).fetchone()[0]
        if used >= LIMIT:
            raise HTTPException(429, f'Daily research test limit: {LIMIT} images (resets at 00:00 UTC)')
        if db.execute("SELECT 1 FROM jobs WHERE owner=? AND state IN ('queued','processing')", (session_hash,)).fetchone():
            raise HTTPException(429, 'Wait for your current image to finish')
        job_id = secrets.token_hex(16)
        db.execute("INSERT INTO jobs VALUES (?,?,?,?,?,'queued',NULL,NULL)", (job_id, session_hash, ip, day, time.time()))
    pool.submit(run_job, job_id, photo)
    return {'id': job_id, 'state': 'queued'}

def owned_job(request, job_id):
    session = owner(request)
    with connect() as db:
        row = db.execute('SELECT * FROM jobs WHERE id=? AND owner=?', (job_id, digest(session or ''))).fetchone()
    if row is None:
        raise HTTPException(404, 'Job not found')
    if row['created'] < time.time() - TTL and row['state'] not in ('queued','processing'):
        raise HTTPException(410, 'Result expired; please generate again')
    return row

@app.get('/jobs/{job_id}')
def status(request: Request, job_id: str):
    row = owned_job(request, job_id)
    return {'id': job_id, 'state': row['state'], 'error': row['error'],
            'info': json.loads(row['info']) if row['info'] else None}

@app.get('/jobs/{job_id}/result')
def result(request: Request, job_id: str):
    row = owned_job(request, job_id)
    if row['state'] != 'ready':
        raise HTTPException(409, 'Result is not ready')
    path = RESULTS / (job_id + '.ply')
    if not path.is_file():
        raise HTTPException(410, 'Result expired')
    return FileResponse(path, media_type='application/octet-stream', headers={'X-Splat': row['info']})
