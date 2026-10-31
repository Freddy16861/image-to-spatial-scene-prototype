"""Cut list: real screen captures laid against the narration timeline.

Reads audio/timing.json (scene times from the voiceover) and capture/frames/<shot>/shot.json,
writes src/edl.json (what the stage shows when) and, for the web preview, one H.264 clip per
footage cut in preview/clips/. The 4K render reads the captured JPEG frames directly.

    python src/edit.py            (from video_intro/)
"""
import json, math, subprocess, os, shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FPS = 30
FF = os.environ.get('FFMPEG', 'D:/ClaudeVideo/_tools/ffmpeg/ffmpeg.exe')
VARIANT = os.environ.get('VARIANT', '')       # '' main 16:9, 'v' 9:16 short
LANG = os.environ.get('LANG_SUF', '')        # '' Chinese, '_en' English (same captures, own narration timing)
SUF = (VARIANT and '_' + VARIANT) + LANG
timing = json.loads((ROOT / f'audio/timing{SUF}.json').read_text(encoding='utf-8'))
SC = {s['id']: s for s in timing['scenes']}


def unify(name):
    """Virtual frames with the real-time phases spliced in at 30 fps, real timestamps kept."""
    d = ROOT / 'capture/frames' / name
    S = json.loads((d / 'shot.json').read_text(encoding='utf-8'))
    cur = {c['f']: (c['x'], c['y']) for c in S['cursor'] if 'ev' not in c}
    evs = [c for c in S['cursor'] if 'ev' in c]
    segs = {r['afterFrame']: r for r in S['realSegments']}
    frames, cursor, vmap, vpre, real = [], [], {}, {}, []
    last = (960, 1180)

    def splice(r):
        st = r['stamps']
        t0 = st[0]
        n = round(r['seconds'] * FPS)
        a = len(frames)
        k = 0
        for j in range(n):
            while k + 1 < len(st) and st[k + 1] - t0 <= j / FPS:
                k += 1
            frames.append(f"capture/frames/{name}/{r['dir']}/{k + 1:06d}.jpg")
            cursor.append(tuple(round(v) for v in (r['cursor']['x'], r['cursor']['y'])))
        real.append({'label': r['label'], 'from': a, 'to': len(frames), 'seconds': r['seconds']})

    for f in range(1, S['frames'] + 1):
        vpre[f] = len(frames)   # what happened just before a real phase began (the drop, the click)
        if f - 1 in segs:
            splice(segs[f - 1])
        vmap[f] = len(frames)
        last = cur.get(f, last)
        frames.append(f"capture/frames/{name}/{f:06d}.jpg")
        cursor.append(last)
    vpre[S['frames'] + 1] = len(frames)
    if S['frames'] in segs:
        splice(segs[S['frames']])
    if S['frames'] in segs:
        pass
    vmap[S['frames'] + 1] = len(frames)
    PRE = {'drop', 'record', 'switch'}
    marks = {k: (vpre if k in PRE else vmap).get(v, len(frames)) for k, v in S['marks'].items() if isinstance(v, int)}
    events = [{'i': vpre.get(e['f'], len(frames)), 'ev': e['ev'], 'x': e['x'], 'y': e['y']} for e in evs]
    return {'frames': frames, 'cursor': cursor, 'marks': marks, 'events': events, 'real': real, 'meta': S}


SHOTS = {n: unify(n) for n in ('main', 'compare', 'offline', 'ldi')}
clips, events, chips = [], [], []


def cut(cid, scene, shot, a, dur, t0=None, box='window', zoom=None, holdlast=True):
    """Place frames [a, a+dur*FPS) of `shot` at scene time t0 (default: scene start)."""
    U = SHOTS[shot]
    start = SC[scene]['start'] if t0 is None else t0
    n = round(dur * FPS)
    idx = [min(a + i, len(U['frames']) - 1) if holdlast else a + i for i in range(n)]
    cid = (VARIANT + '_' if VARIANT else '') + (LANG[1:] + '_' if LANG else '') + cid
    clips.append({'id': cid, 'scene': scene, 'start': round(start, 3), 'dur': round(n / FPS, 3), 'box': box, 'zoom': zoom,
                  'frames': [U['frames'][i] for i in idx], 'cursor': [U['cursor'][i] for i in idx]})
    for e in U['events']:
        if a <= e['i'] < a + n:
            events.append({'t': round(start + (e['i'] - a) / FPS, 3), 'type': e['ev'], 'x': e['x'], 'y': e['y'], 'clip': cid})
    for r in U['real']:
        if a <= r['from'] < a + n:
            events.append({'t': round(start + (r['from'] - a) / FPS, 3), 'type': 'real_' + r['label'], 'clip': cid, 'seconds': r['seconds']})
            events.append({'t': round(start + (r['to'] - a) / FPS, 3), 'type': 'done_' + r['label'], 'clip': cid})
    return start


def at(shot, mark, a, start):
    return start + (SHOTS[shot]['marks'][mark] - a) / FPS


M = SHOTS['main']['marks']
dur = lambda s: SC[s]['end'] - SC[s]['start']

# s03 pain: the real tearing of a layered (LDI) result, cut mask on
L = SHOTS['ldi']['marks']
if 's03' in SC: cut('c03', 's03', 'ldi', L['artifact'] + 6, dur('s03'), zoom='stage')

# s05 drag a photo in -> real SHARP wait (untrimmed) -> result
a = max(0, M['drop'] - round(1.6 * FPS))
st = cut('c05', 's05', 'main', a, dur('s05'), zoom='stagewide')
rp = lambda shot, label: next(r for r in SHOTS[shot]['real'] if r['label'] == label)
chips.append({'id': 'timer', 'from': st + (rp('main', 'sharp')['from'] - a) / FPS, 'to': st + (rp('main', 'sharp')['to'] - a) / FPS, 'hold': 2.6})

# s06 compare page, same camera and amplitude
C = SHOTS['compare']['marks']
a = max(0, C['compare'] - round(1.2 * FPS))
if 's06' in SC: cut('c06', 's06', 'compare', a, dur('s06'), zoom='compare')

# s07 ten presets
a = M['m_horizontal'] - 8
cut('c07', 's07', 'main', a, dur('s07'), zoom='stagebar')

# s08 pointer follow
a = M['pointer'] - 6
if 's08' in SC: cut('c08', 's08', 'main', a, dur('s08'), zoom='stage')

# s09 export: choose 8 s, record (real time), then the exported file itself
a = M['export']
d1 = (M['exported'] - a) / FPS + 1.6
cut('c09', 's09', 'main', a, d1, zoom='export')
loop_main = SHOTS['main']['meta'].get('exportFile')

# s10 offline
O = SHOTS['offline']['marks']
if VARIANT == 'v':
    # short cut: just the finished offline result
    a = O['ready'] + 6
    cut('c10', 's10', 'offline', a, dur('s10'), zoom='stage')
else:
    a = max(0, O['drop'] - round(2.2 * FPS))
    st = cut('c10', 's10', 'offline', a, dur('s10'), zoom='stagewide')
    chips.append({'id': 'offline', 'from': st + 0.3, 'to': SC['s10']['end'], 'probe': SHOTS['offline']['meta'].get('probe')})
    chips.append({'id': 'timer2', 'from': st + (rp('offline', 'sharp-offline')['from'] - a) / FPS, 'to': st + (rp('offline', 'sharp-offline')['to'] - a) / FPS, 'hold': 2.4})

# s11 switch to LDI (browser): if the in-browser wait is long, show its start and end and say how much was cut
a = L['settings'] - 10
need = dur('s11') if 's11' in SC else 0
span = (L['ldiReady'] - a) / FPS + 3.0
if not need: pass
elif span <= need:
    cut('c11', 's11', 'ldi', a, need, zoom='full')
else:
    head = (L['switch'] - a) / FPS + 2.0
    tail = need - head
    cut('c11a', 's11', 'ldi', a, head, zoom='full')
    b = L['ldiReady'] - round((tail - 3.0) * FPS)
    st = cut('c11b', 's11', 'ldi', b, tail, t0=SC['s11']['start'] + head, zoom='full')
    chips.append({'id': 'skip', 'from': st, 'to': st + 2.2, 'seconds': round((b - (a + round(head * FPS))) / FPS, 1)})

# real exported loops (the app's own WebM output): frames for the render, H.264 for the preview
loop_clips, loop_frames = [], {}
for i in range(14):
    src = ROOT / f'capture/loops/loop_{i}.webm'
    d = ROOT / f'capture/loops/loop_{i}'
    if not (d / '000001.jpg').exists():
        d.mkdir(exist_ok=True)
        subprocess.run([FF, '-y', '-loglevel', 'error', '-i', str(src), '-q:v', '2', str(d / '%06d.jpg')], check=True)
    fr = sorted(p.name for p in d.glob('*.jpg'))
    loop_frames[f'loop_{i}'] = [f'capture/loops/loop_{i}/{f}' for f in fr]
    loop_clips.append({'id': f'loop_{i}', 'n': len(fr)})
    out = ROOT / 'preview/clips'; out.mkdir(parents=True, exist_ok=True)
    if not (out / f'loop_{i}.mp4').exists() and os.environ.get('NOCLIPS') != '1':
        subprocess.run([FF, '-y', '-loglevel', 'error', '-framerate', str(FPS), '-i', str(d / '%06d.jpg'), '-vf', 'scale=-2:720:flags=lanczos,format=yuv420p',
                        '-c:v', 'libx264', '-preset', 'slow', '-crf', '31', '-g', '30', '-movflags', '+faststart', str(out / f'loop_{i}.mp4')], check=True)

# ending wall + hook: every showcase photo rendered by the app, captured frame by frame (no dropped frames)
wall_clips = []
for i in range(14):
    d = ROOT / f'capture/frames/wall_{i}'
    fr = sorted(p.name for p in d.glob('*.jpg'))
    loop_frames[f'wall_{i}'] = [f'capture/frames/wall_{i}/{f}' for f in fr]
    wall_clips.append({'id': f'wall_{i}', 'n': len(fr)})

edl = {'duration': timing['duration'], 'fps': FPS, 'scenes': [{k: s[k] for k in ('id', 'title', 'start', 'end')} for s in timing['scenes']],
       'lines': [{k: l[k] for k in ('id', 'text', 'start', 'end', 'ct')} for s in timing['scenes'] for l in s['lines']],
       'clips': [{k: v for k, v in c.items() if k not in ('frames', 'cursor')} | {'cursor': c['cursor'], 'n': len(c['frames'])} for c in clips],
       'events': sorted(events, key=lambda e: e['t']), 'chips': chips,
       'loopClips': loop_clips, 'wallClips': wall_clips, 'exportLoop': loop_main,
       'exportStatus': SHOTS['main']['meta'].get('status', '').split(' · ')[0]}
(ROOT / f'src/edl{SUF}.json').write_text(json.dumps(edl, ensure_ascii=False), encoding='utf-8')
(ROOT / f'src/frames{SUF}.json').write_text(json.dumps({c['id']: c['frames'] for c in clips} | loop_frames), encoding='utf-8')
print('clips:', ', '.join(f"{c['id']}@{c['start']}+{c['dur']}" for c in clips))
for c in chips: print('chip', c)
for r in SHOTS['ldi']['real'] + SHOTS['main']['real'] + SHOTS['offline']['real']: print('real', r['label'], round(r['seconds'], 2))

# preview clips (1080p H.264) from the same frames
if os.environ.get('NOCLIPS') != '1':
    out = ROOT / 'preview/clips'; out.mkdir(parents=True, exist_ok=True)
    for c in clips:
        lst = ROOT / 'check' / f"{c['id']}.txt"
        lst.write_text(''.join(f"file '{(ROOT / f).as_posix()}'\nduration {1 / FPS:.6f}\n" for f in c['frames']), encoding='utf-8')
        subprocess.run([FF, '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', str(lst), '-vf', 'scale=1600:900:flags=lanczos,format=yuv420p',
                        '-r', str(FPS), '-c:v', 'libx264', '-preset', 'slow', '-crf', '27', '-g', '30', '-movflags', '+faststart', '-an', str(out / f"{c['id']}.mp4")], check=True)
    print('preview clips written')
