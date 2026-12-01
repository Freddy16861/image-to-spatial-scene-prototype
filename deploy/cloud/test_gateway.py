"""Gateway integration checks with a fake GPU; no paid inference."""
import io
import json
import os
import sys
import tempfile
import time
from pathlib import Path
from unittest.mock import patch

os.environ['FREDEPTH_DATA'] = tempfile.mkdtemp(prefix='fredepth-test-')
sys.path.insert(0, str(Path(__file__).parent))
import web
from fastapi.testclient import TestClient
from PIL import Image

buf = io.BytesIO()
Image.new('RGB', (32, 24), (50, 120, 60)).save(buf, format='PNG')
photo = buf.getvalue()
def upload(c, **kwargs):
    return c.post('/jobs', files={'image': ('test.png', photo, 'image/png')}, **kwargs)
class FakePool:
    def submit(self, *args):
        pass
    def shutdown(self, **kwargs):
        pass

with patch.object(web, 'pool', FakePool()), TestClient(web.app, base_url='https://testserver') as a, TestClient(web.app, base_url='https://testserver') as b:
    assert upload(a).status_code == 403
    assert a.get('/health').json()['transport'] == 'jobs'
    b.get('/health')
    # Production paths have /gpu stripped by Nginx. Match its cookie path here.
    a.cookies.set('fredepth_session', 'a'*64, path='/')
    b.cookies.set('fredepth_session', 'b'*64, path='/')
    assert upload(a, headers={'Origin':'https://evil.example'}).status_code == 403
    assert a.post('/jobs', files={'image':('bad.png', b'bad')}).status_code == 400
    first = upload(a)
    assert first.status_code == 202, first.text
    jid = first.json()['id']
    assert a.get('/jobs/' + jid).json()['state'] == 'queued'
    assert b.get('/jobs/' + jid).status_code == 404
    assert b.get('/jobs/' + jid + '/result').status_code == 404
    assert upload(a).status_code == 429
    assert a.get('/jobs/' + jid + '/result').status_code == 409
    ply = b'ply\nformat binary_little_endian 1.0\nelement vertex 0\nend_header\n'
    (web.RESULTS / (jid+'.ply')).write_bytes(ply)
    with web.connect() as db:
        db.execute("UPDATE jobs SET state='ready',info=? WHERE id=?", (json.dumps({'count':0}), jid))
    result = a.get('/jobs/' + jid + '/result')
    assert result.status_code == 200 and result.content == ply
    assert json.loads(result.headers['x-splat'])['count'] == 0
    for _ in range(2):
        r = upload(a)
        assert r.status_code == 202
        with web.connect() as db:
            db.execute("UPDATE jobs SET state='ready' WHERE id=?", (r.json()['id'],))
    assert upload(a).status_code == 429
    assert upload(b).status_code == 429, 'IP limit must survive a new cookie'
    with web.connect() as db:
        db.execute('UPDATE jobs SET created=? WHERE id=?', (time.time()-3700, jid))
    assert a.get('/jobs/' + jid + '/result').status_code == 410
    web.cleanup()
    assert not (web.RESULTS / (jid+'.ply')).exists()
print('PASS: session isolation, CSRF, invalid uploads, concurrency, IP/session quota, result headers and expiry')
