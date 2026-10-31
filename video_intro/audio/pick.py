"""Score every TTS take (speaker similarity, ASR coverage, rate, pitch) and pick one per line.
Run with D:/ClaudeVideo/_tools/venv python from video_intro/."""
import json, re, difflib, collections, numpy as np, librosa, sherpa_onnx
T = 'D:/ClaudeVideo/_tools/models/'
M = T + 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/'
ex = sherpa_onnx.SpeakerEmbeddingExtractor(sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=T + 'spk.onnx'))
import os
L = os.environ.get('LANG_SUF', '')   # '_en' = English version
rec = sherpa_onnx.OfflineRecognizer.from_sense_voice(model=M + 'model.int8.onnx', tokens=M + 'tokens.txt', use_itn=True, language='en' if L else 'zh')
lines = json.load(open(f'tts/lines{L}.json', encoding='utf-8'))

def emb(y):
    s = ex.create_stream(); s.accept_waveform(16000, y); s.input_finished()
    e = np.array(ex.compute(s)); return e / np.linalg.norm(e)

def asr(y):
    s = rec.create_stream(); s.accept_waveform(16000, y); rec.decode_stream(s); return s.result.text

def norm(t): return re.sub(r'\W', '', t.lower())

import os
A = json.load(open(f'audio/analysis{L}.json', encoding='utf-8')) if os.path.exists(f'audio/analysis{L}.json') else {}
for l in lines:
    if l['id'] in A: continue
    y = librosa.load(f"tts/wav{L}/{l['id']}.wav", sr=16000)[0]
    hyp = asr(y)
    iv = librosa.effects.split(y, top_db=35); sp = sum(b - a for a, b in iv) / 16000
    t = l['text']
    n = len(re.findall(r'[一-鿿]', t)) + len(re.findall(r'[A-Za-z]+', t)) * (1 if L else 1.5) + len(re.findall(r'\d', t))
    f0, vf, _ = librosa.pyin(y, fmin=120, fmax=500, sr=16000, frame_length=1024)
    f0 = f0[~np.isnan(f0)]
    A[l['id']] = dict(emb=emb(y).tolist(), hyp=hyp, pcov=difflib.SequenceMatcher(None, norm(t), norm(hyp)).ratio(),
                      rate=n / max(sp, .1), dur=len(y) / 16000,
                      f0=float(np.median(f0)) if len(f0) else 0.0, f0sd=float(np.std(np.log(f0))) if len(f0) else 0.0)
json.dump(A, open(f'audio/analysis{L}.json', 'w', encoding='utf-8'), ensure_ascii=False)

E = np.array([v['emb'] for v in A.values()]); r = E.mean(0); r /= np.linalg.norm(r)
s = E @ r; r = E[s >= np.quantile(s, .4)].mean(0); r /= np.linalg.norm(r)
for v in A.values(): v['sim'] = float(np.array(v['emb']) @ r)
med = float(np.median([v['rate'] for v in A.values()]))
f0med = float(np.median([v['f0'] for v in A.values() if v['f0']]))
g = collections.defaultdict(list)
for k, v in A.items(): g[re.sub(r'_s\d+$', '', k)].append((k, v))
# Hard gates (lesson from v1: a take picked by hand for pronunciation had speaker similarity 0.18 and
# a 170 Hz pitch, i.e. another voice). Every pick must pass these, no manual overrides.
def must(b, v):
    h = norm(v['hyp'])
    if 'Fred Depth' in next(l['text'] for l in lines if l['id'].startswith(b)):
        if 'freddep' not in h.replace(' ', ''): return False
    if b.startswith('s07_0b') and '10种' not in h: return False
    if L and b == 's07_0' and not re.search(r'ten|10', h): return False
    # English: Serena often swallows the "pth" (heard as Fred Des / photo dip / photo death)
    if L and 'Fred Depth' in next(l['text'] for l in lines if l['id'].startswith(b)) and 'freddepth' not in h: return False
    if L and b in ('s04_0', 's12_2') and not h.endswith('photodepth'): return False
    if L and b == 's07_1' and not ('pan' in h and 'pushin' in h): return False
    return True
P = {}
print('median rate %.2f  median f0 %.0f' % (med, f0med))
for b, c in sorted(g.items()):
    gate = lambda v: v['sim'] >= 0.76 and abs(v['f0'] - f0med) / f0med < 0.12 and must(b, v)
    ok = [x for x in c if gate(x[1]) and x[1]['pcov'] >= 0.9] or [x for x in c if gate(x[1])] or         sorted(c, key=lambda x: -x[1]['sim'])[:1]
    # pitch drop (sudden "sad" tone) and flat delivery are penalised
    score = lambda v: abs(v['rate'] - med) / med - 0.8 * v['sim'] + 1.5 * max(0, (f0med - v['f0']) / f0med - 0.06)
    k, v = min(ok, key=lambda x: score(x[1]))
    P[b] = f'tts/wav{L}/{k}.wav'
    flag = '' if gate(v) else ' FLAG(no take passes the gates)'
    print(b, '->', k[-3:], 'rate %.2f sim %.3f f0 %.0f cov %.2f%s | %s' % (v['rate'], v['sim'], v['f0'], v['pcov'], flag, v['hyp']))
json.dump(P, open(f'audio/picks{L}.json', 'w'), indent=0)
