"""Install a prepared release, or restore the previous release. Keeps shared data."""
import fcntl
import json
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import time
import urllib.request
import sqlite3

BASE = Path('/home/ubuntu/fredepth')
def run(*args):
    subprocess.run(args, check=True)
def link(name, target):
    temp = BASE / (name + '.next')
    temp.unlink(missing_ok=True)
    temp.symlink_to(target)
    temp.replace(BASE / name)
def healthy():
    for _ in range(30):
        try:
            with urllib.request.urlopen('http://127.0.0.1:8768/health', timeout=2) as r:
                if json.load(r).get('service') == 'fredepth': return
        except Exception: pass
        time.sleep(1)
    raise RuntimeError('Gateway health check failed')

with (BASE / 'update.lock').open('w') as guard:
    fcntl.flock(guard, fcntl.LOCK_EX | fcntl.LOCK_NB)
    old = (BASE/'current').resolve(strict=True)
    if old.parent != BASE/'releases': raise RuntimeError('Unexpected current release')
    if (BASE/'shared/jobs.sqlite3').exists():
        with sqlite3.connect(BASE/'shared/jobs.sqlite3') as db:
            if db.execute("SELECT COUNT(*) FROM jobs WHERE state IN ('queued','processing')").fetchone()[0]:
                raise RuntimeError('Tasks are running; retry after they finish')
    action = sys.argv[1]
    if action == 'rollback':
        target = (BASE/'previous').resolve(strict=True)
        if target == old: raise RuntimeError('No different previous release')
    elif action == 'update':
        version = sys.argv[2]
        if not re.fullmatch(r'[0-9]{8}-[0-9]{6}-[a-f0-9]{7}', version): raise ValueError('Invalid release ID')
        target = BASE/'releases'/version
        target.mkdir(exist_ok=False)
        with tarfile.open(BASE/'incoming'/ (version+'.tar.gz')) as archive:
            archive.extractall(target, filter='data')
        run('python3','-m','venv',str(target/'.venv'))
        run(str(target/'.venv/bin/pip'),'install','-r',str(target/'deploy/cloud/requirements.txt'))
        run(str(target/'.venv/bin/python'),'-m','py_compile',str(target/'deploy/cloud/web.py'))
    else: raise ValueError('Unknown action')
    if target.parent != BASE/'releases' or not (target/'dist/index.html').is_file():
        raise RuntimeError('Invalid release')
    try:
        run('systemctl','--user','stop','fredepth.service')
        link('current', target)
        run('systemctl','--user','start','fredepth.service')
        healthy()
        run('sudo','-n','cp','-a',str(target/'dist')+'/.','/var/www/fredepth/')
        link('previous', old)
    except Exception:
        link('current', old)
        run('systemctl','--user','restart','fredepth.service')
        healthy()
        run('sudo','-n','cp','-a',str(old/'dist')+'/.','/var/www/fredepth/')
        raise
    (BASE/'deployed.json').write_text(json.dumps({'release':str(target),'previous':str(old),'action':action,'updatedAt':time.time()},indent=2))
    print('Fredepth release ready:',target)
