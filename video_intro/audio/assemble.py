"""Stitch picked takes into narration.wav + timing.json (char-level timestamps).
Scene length = max(voice + padding, footage minimum). Run with the _tools venv from video_intro/."""
import json, re, difflib, numpy as np, soundfile as sf, librosa, pyloudnorm as pyln, sherpa_onnx
SR = 24000
T = 'D:/ClaudeVideo/_tools/models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/'
import os
L = os.environ.get('LANG_SUF', '')   # '_en' = English version
rec = sherpa_onnx.OfflineRecognizer.from_sense_voice(model=T + 'model.int8.onnx', tokens=T + 'tokens.txt', use_itn=True, language='en' if L else 'zh')
meter = pyln.Meter(SR)
import os
VARIANT = os.environ.get('VARIANT', '')          # '' = 16:9 main cut, 'v' = 9:16 short
script = json.load(open(f'script{L}.json', encoding='utf-8'))
ttstext = {re.sub(r'_s\d+$', '', l['id']): l['text'] for l in json.load(open(f'tts/lines{L}.json', encoding='utf-8'))}
P = json.load(open(f'audio/picks{L}.json'))
# manual overrides after listening to ASR checks: brand name read as "Fred Depth", 十种 clearly read
# no manual overrides: pick.py gates speaker similarity, pitch and brand pronunciation
SKIP = set()
# seconds of picture before the first line, minimum scene length (footage needs), padding after last line
LAYOUT = {'s00': (0.7, 4.6, 0.5), 's01': (0.3, 0, 0.4), 's02': (0.2, 0, 0.4), 's03': (0.4, 6.5, 0.8),
          's04': (0.9, 4.8, 0.8), 's05': (0.5, 14.0, 0.6), 's06': (0.6, 14.0, 0.8), 's07': (0.5, 15.0, 0.8),
          's08': (0.4, 6.5, 0.8), 's09': (0.4, 17.0, 0.8), 's10': (0.4, 17.0, 0.8), 's11': (0.4, 10.0, 0.8),
          's12': (0.8, 14.2, 3.0)}
# lines pinned to a time inside their scene (s): the ending gallery runs mostly on music
LINE_AT = {'s12_2': 7.9}   # wall fully shown at ~2.4 s, held 5 s, then the logo and the tagline
LG, SG = 0.36, 0.25
if VARIANT == 'v':
    # 60-second vertical: hook, drag-in (real wait kept), presets, export, local, end card
    KEEP = {'s00': [0], 's05': [0, 1], 's07': [0, 1], 's09': [0, 1], 's10': [2], 's12': [0, 1, 2]}
    script = [dict(sc, lines=[sc['lines'][i] for i in KEEP[sc['id']]], keep=KEEP[sc['id']]) for sc in script if sc['id'] in KEEP]
    LAYOUT.update({'s05': (0.4, 13.6, 0.4), 's07': (0.3, 9.0, 0.4), 's09': (0.3, 15.5, 0.5), 's10': (0.3, 4.5, 0.6), 's12': (0.6, 15.0, 2.2)})

def proc(path, cap=0.42):
    y, _ = librosa.load(path, sr=SR, mono=True)
    segs, prev = [], None
    for a, b in librosa.effects.split(y, top_db=40):
        if prev is not None: segs.append(np.zeros(min(a - prev, int(cap * SR))))
        segs.append(y[a:b]); prev = b
    y = np.concatenate(segs)
    y = pyln.normalize.loudness(y, meter.integrated_loudness(y), -20)
    f = int(0.02 * SR); y[:f] *= np.linspace(0, 1, f); y[-f:] *= np.linspace(1, 0, f)
    return y

def ct_for(y, text):
    s = rec.create_stream(); s.accept_waveform(SR, y.astype(np.float32)); rec.decode_stream(s)
    hc, ht = [], []
    for tk, t in zip(s.result.tokens, s.result.timestamps):
        for ch in tk.replace('▁', ''): hc.append(ch.lower()); ht.append(t)
    sm = difflib.SequenceMatcher(None, [c.lower() for c in text], hc, autojunk=False)
    ct = [None] * len(text)
    for a, b, n in sm.get_matching_blocks():
        for k in range(n): ct[a + k] = ht[b + k]
    content = [i for i, c in enumerate(text) if re.match(r'[\w一-鿿]', c)]
    cov = sum(1 for i in content if ct[i] is not None) / max(1, len(content))
    dur = len(y) / SR
    known = [(i, t) for i, t in enumerate(ct) if t is not None] or [(0, 0.0)]
    if known[0][0] != 0: known.insert(0, (0, 0.0))
    if known[-1][0] != len(text) - 1: known.append((len(text) - 1, max(known[-1][1], dur - 0.15)))
    out = []
    for i in range(len(text)):
        for (i0, t0), (i1, t1) in zip(known, known[1:]):
            if i0 <= i <= i1: out.append(round(t0 + (t1 - t0) * (i - i0) / max(1, i1 - i0), 3)); break
    return out, cov, s.result.text

def remap(ct, src, dst):
    """Char times computed on the spoken text, carried over to the displayed text."""
    sm = difflib.SequenceMatcher(None, dst, src, autojunk=False); m = {}
    for a, b, n in sm.get_matching_blocks():
        for k in range(n): m[a + k] = ct[b + k]
    out, last = [], 0.0
    for i in range(len(dst)):
        last = m.get(i, last); out.append(last)
    return out

audio, t, timing = [], 0.0, []
for sc in script:
    pre, mn, pad = LAYOUT[sc['id']]
    start = t
    audio.append(np.zeros(int(pre * SR))); t += pre
    scene = {'id': sc['id'], 'title': sc['title'], 'start': round(start, 3), 'lines': []}
    idx = sc.get('keep', range(len(sc['lines'])))
    kept = [(f"{sc['id']}_{i}", tx) for i, tx in zip(idx, sc['lines']) if f"{sc['id']}_{i}" not in SKIP]
    for k, (lid, text) in enumerate(kept):
        if lid in LINE_AT and VARIANT != 'v' and t < start + LINE_AT[lid]:
            audio.append(np.zeros(int((start + LINE_AT[lid] - t) * SR))); t = start + LINE_AT[lid]
        key = lid + 'b' if lid + 'b' in P else lid
        y = proc(P[key]); spoken = ttstext[key]
        ct, cov, hyp = ct_for(y, spoken)
        if spoken != text: ct = remap(ct, spoken, text)
        d = len(y) / SR
        scene['lines'].append({'id': lid, 'take': P[key], 'text': text, 'start': round(t, 3), 'end': round(t + d, 3), 'ct': ct, 'cov': round(cov, 2)})
        audio.append(y); t += d
        if k < len(kept) - 1:
            g = LG + (0.12 if text[-1] in '？：?:' else 0)
            audio.append(np.zeros(int(g * SR))); t += g
    end = max(t + pad, start + mn)
    audio.append(np.zeros(int((end - t) * SR))); t = end
    scene['end'] = round(t, 3); timing.append(scene)
    if sc is not script[-1]: audio.append(np.zeros(int(SG * SR))); t += SG
y = np.concatenate(audio)
SUF = (VARIANT and '_' + VARIANT) + L
sf.write(f'audio/narration{SUF}.wav', y, SR)
json.dump({'duration': round(t, 3), 'scenes': timing}, open(f'audio/timing{SUF}.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print('total %.1fs' % t)
for s in timing: print(s['id'], s['start'], s['end'], round(s['end'] - s['start'], 1), min([l['cov'] for l in s['lines']] or [1]))
