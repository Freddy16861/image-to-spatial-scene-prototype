"""合成 BGM + 音效并混音（零素材、零版权）。
读 ../src/edl.json 的段落、旁白与真实录屏事件，输出 audio/music.wav、audio/sfx.wav、audio/mix.wav、preview/audio.mp3。
用法：python sound.py
"""
import json, re, subprocess
from pathlib import Path
import numpy as np
from scipy import signal
from scipy.io import wavfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
SR = 48000
FF = 'D:/ClaudeVideo/_tools/ffmpeg/ffmpeg.exe'
import os
VARIANT = os.environ.get('VARIANT', '')
LANG = os.environ.get('LANG_SUF', '')   # '_en' = English version
SUF = (VARIANT and '_' + VARIANT) + LANG
EDL = json.loads((ROOT / f'src/edl{SUF}.json').read_text(encoding='utf-8'))
OFF = {s['id']: s['start'] for s in EDL['scenes']}
DUR = EDL['duration']
N = int(DUR * SR)
LINES = {l['id']: l for l in EDL['lines']}
EV = EDL['events']
# 音乐段落：痛点累（78 BPM）→ Logo 起亮（122 BPM）；比 Fradar 整体升两个半音，和弦顺序也换过
MUSIC = [('s00', 'intro'), ('s01', 'pain'), ('s03', 'count'), ('s04', 'logo'), ('s05', 'groove'), ('s07', 'drive'),
         ('s09', 'steady'), ('s10', 'groove'), ('s11', 'calm'), ('s12', 'outro')]
TRANS = 2
if VARIANT == 'v':   # short: no pain section, starts bright after a short soft intro
    MUSIC = [('s00', 'intro'), ('s05', 'groove'), ('s07', 'drive'), ('s09', 'steady'), ('s10', 'calm'), ('s12', 'outro')]


# anchors are written against the Chinese script; the English script names the same words
PH = {'抠图': 'cut out', '分层': 'layers', '补背景': 'patch', '关键帧': 'keyframes', '照片': 'photo', '服务器': 'server',
      '排队': 'queue', '按次': 'pay', '水印': 'watermark', '幅度': 'motion'} if LANG else {}


def at(lid, phrase='', dt=0.0):
    l = LINES[lid]
    phrase = PH.get(phrase, phrase)
    i = max(0, l['text'].find(phrase)) if phrase else 0
    return l['start'] + l['ct'][i] + dt


rng = np.random.default_rng(7)


def t_(d):
    return np.arange(int(d * SR)) / SR


def env(n, a=0.005, d=0.3):
    t = np.arange(n) / SR
    e = np.exp(-t / d)
    na = max(1, int(a * SR))
    e[:na] *= np.linspace(0, 1, na)
    return e


def bp(x, lo, hi, order=2):
    return signal.sosfilt(signal.butter(order, [lo, hi], 'bandpass', fs=SR, output='sos'), x)


def hp(x, f, order=2):
    return signal.sosfilt(signal.butter(order, f, 'highpass', fs=SR, output='sos'), x)


def lp(x, f, order=2):
    return signal.sosfilt(signal.butter(order, f, 'lowpass', fs=SR, output='sos'), x)


def add(buf, x, t0, gain=1.0, pan=0.0):
    i = int(t0 * SR)
    if i >= buf.shape[0] or i + len(x) <= 0:
        return
    if i < 0:
        x, i = x[-i:], 0
    j = min(buf.shape[0], i + len(x))
    seg = x[: j - i] * gain
    buf[i:j, 0] += seg * np.sqrt(0.5 * (1 - pan))
    buf[i:j, 1] += seg * np.sqrt(0.5 * (1 + pan))


def midi(m):
    return 440.0 * 2 ** ((m + TRANS - 69) / 12)


def reverb(x, dur=1.2, wet=0.18, seed=3):
    r = np.random.default_rng(seed)
    n = int(dur * SR)
    ir = r.standard_normal(n) * np.exp(-np.arange(n) / SR / (dur / 5))
    ir = lp(ir, 6000)
    ir /= np.sqrt((ir ** 2).sum())
    out = np.zeros_like(x)
    for c in range(x.shape[1]):
        out[:, c] = x[:, c] + wet * signal.fftconvolve(x[:, c], ir)[: len(x)]
    return out


# ---------------- 乐器 ----------------
def keys(f, d, vel=1.0):
    """电钢琴：基频 + 少量谐波 + 颤音，柔和衰减。"""
    t = t_(d)
    trem = 1 + 0.08 * np.sin(2 * np.pi * 4.5 * t)
    x = np.sin(2 * np.pi * f * t) + 0.32 * np.sin(2 * np.pi * 2 * f * t) * np.exp(-t / 0.25) + 0.08 * np.sin(2 * np.pi * 3 * f * t) * np.exp(-t / 0.1)
    return x * env(len(t), 0.004, 0.9) * trem * vel


def pluck(f, d=0.28, vel=1.0):
    t = t_(d)
    x = signal.sawtooth(2 * np.pi * f * t) * 0.5 + np.sin(2 * np.pi * f * t)
    x = lp(x, 3200)
    return x * env(len(t), 0.002, 0.09) * vel


def bassnote(f, d):
    # 低音放在 200Hz 以上（笔记本喇叭听得见），带一点谐波
    t = t_(d)
    x = np.sin(2 * np.pi * f * t) + 0.45 * np.sin(2 * np.pi * 2 * f * t) + 0.15 * np.sin(2 * np.pi * 3 * f * t)
    return x * env(len(t), 0.006, 0.35)


def kick():
    t = t_(0.16)
    f = 150 + 140 * np.exp(-t / 0.025)
    ph = 2 * np.pi * np.cumsum(f) / SR
    x = np.sin(ph) * np.exp(-t / 0.07)
    x[: int(0.003 * SR)] += rng.standard_normal(int(0.003 * SR)) * 0.4
    return hp(x, 110)


def snare():
    t = t_(0.2)
    n = bp(rng.standard_normal(len(t)), 1200, 6000) * np.exp(-t / 0.06)
    tone = np.sin(2 * np.pi * 330 * t) * np.exp(-t / 0.04)
    return n * 0.8 + tone * 0.4


def hat(open_=False):
    t = t_(0.25 if open_ else 0.05)
    return hp(rng.standard_normal(len(t)), 7500) * np.exp(-t / (0.08 if open_ else 0.015))


def clap():
    t = t_(0.22)
    n = bp(rng.standard_normal(len(t)), 900, 4000)
    e = np.zeros(len(t))
    for k, o in enumerate([0, 0.011, 0.022]):
        i = int(o * SR)
        e[i:] += np.exp(-(t[: len(t) - i]) / (0.012 if k < 2 else 0.07))
    return n * e


# ---------------- BGM ----------------
# 前半（痛点）：慢、困、发沉——78 BPM，低通电钢琴带一点走音摇晃，钟表滴答，叹气似的下行音，只有心跳般的底鼓。
# 后半（工具）：快、亮、有精神——122 BPM，大调四和弦循环，四拍底鼓 + 反拍开镲 + 拍手，八分/十六分琶音，八分低音。
CHORDS = {
    'Am7': [57, 60, 64, 67], 'Fmaj7': [53, 57, 60, 64], 'Dm7': [50, 53, 57, 60], 'E7sus': [52, 57, 59, 62], 'E7': [52, 56, 59, 62],
    'C': [60, 64, 67], 'G': [55, 59, 62], 'Am': [57, 60, 64], 'F': [53, 57, 60], 'Em': [52, 55, 59], 'Dm': [50, 53, 57],
    'Fadd9': [53, 57, 60, 67], 'Cmaj9': [60, 64, 67, 71, 74],
}
SEC = {   # 名称: (BPM, 和弦循环)；主调与 freddeliver 相同（A 小调 → C 大调）
    'intro': (78, ['Am7', 'Fmaj7']),
    'pain': (78, ['Am7', 'Fmaj7', 'Dm7', 'E7sus']),
    'count': (78, ['Fmaj7', 'E7sus', 'E7']),
    'logo': (122, ['C', 'G']),
    'groove': (122, ['C', 'Am', 'F', 'G']),
    'drive': (122, ['F', 'G', 'Am', 'Em']),
    'steady': (122, ['Am', 'F', 'C', 'G']),
    'calm': (122, ['Fadd9', 'C']),
    'outro': (122, ['F', 'G', 'C', 'C']),
}
def snap_sections():
    """Section starts on whole bars of their tempo region. The old code restarted the bar
    count at every scene start, so a section began mid-bar and the beat jumped (heard at 0:32)."""
    out, anchor, prev_bpm = [], 0.0, None
    for sid, name in MUSIC:
        bpm = SEC[name][0]; t = OFF[sid]
        if bpm != prev_bpm:
            anchor = t                     # tempo change: a new grid starts here (riser covers it)
        else:
            bar = 240 / bpm
            t = anchor + max(1, round((t - anchor) / bar)) * bar
        out.append((t, name)); prev_bpm = bpm
    return out


MSEC = [(OFF[s], n) for s, n in MUSIC] if os.environ.get("NOSNAP") else snap_sections()
KICKS = []   # (time, kind) of every low drum hit, checked by beat_report()
TIRED = ('intro', 'pain', 'count')


def voicing(notes, v):
    """同一个和弦每一轮换一种配置：原位 / 加七音（或九音）/ 转位 / 去根音的 3-5-7。"""
    n = list(notes[:3])
    major = (n[1] - n[0]) % 12 == 4
    sev = n[0] + (11 if major else 10)
    if len(notes) > 3:
        sev = notes[3]
    if v == 0:
        return n
    if v == 1:
        return n + [sev]
    if v == 2:
        return [n[1], n[2], n[0] + 12, sev + 12 if sev < n[2] else sev]     # 第一转位 + 七音
    return [n[1], n[2], sev, n[0] + 14]                                     # 3-5-7-9，不弹根音（根音交给低音）


def lofi_keys(f, d, vel=1.0, t0=0.0):
    """疲惫感的电钢琴：低通、慢起音，带随时间的轻微走音（磁带摇晃）。"""
    t = t_(d)
    wob = 1 + 0.0045 * np.sin(2 * np.pi * 0.55 * (t + t0)) + 0.002 * np.sin(2 * np.pi * 3.1 * (t + t0))
    ph = 2 * np.pi * np.cumsum(f * wob) / SR
    x = np.sin(ph) + 0.25 * np.sin(2 * ph) * np.exp(-t / 0.4)
    e = env(len(t), 0.05, 1.6)
    return lp(x * e * vel, 1400)


def sigh(f, t0, buf, gain):
    """叹气：一个下滑的长音。"""
    t = t_(1.3)
    fr = f * (1 - 0.06 * (t / 1.3) ** 1.5)
    x = np.sin(2 * np.pi * np.cumsum(fr) / SR) * env(len(t), 0.08, 0.6)
    add(buf, lp(x, 1800), t0, gain, pan=-0.2)


def clock_tick(hi):
    t = t_(0.03)
    return bp(rng.standard_normal(len(t)), 2500 if hi else 1800, 6000) * np.exp(-t / 0.004)


def heart():
    t = t_(0.22)
    f = 70 + 50 * np.exp(-t / 0.03)
    x = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.08)
    return hp(x, 45) + 0.4 * np.sin(2 * np.pi * 230 * t) * np.exp(-t / 0.03)   # 留一点 200Hz 以上的分量，笔记本喇叭能听到


def tight_kick():
    t = t_(0.14)
    f = 160 + 160 * np.exp(-t / 0.02)
    x = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.06)
    x[: int(0.002 * SR)] += rng.standard_normal(int(0.002 * SR)) * 0.5
    return hp(x, 120)


def bright_pluck(f, d=0.2, vel=1.0):
    t = t_(d)
    x = signal.sawtooth(2 * np.pi * f * t, 0.5) * 0.6 + np.sin(2 * np.pi * 2 * f * t) * 0.3 + np.sin(2 * np.pi * f * t)
    return lp(x, 5200) * env(len(t), 0.002, 0.07) * vel


def riser(d):
    n = int(d * SR)
    t = np.arange(n) / SR
    x = rng.standard_normal(n)
    out = np.zeros(n)
    hop = 1024
    for i in range(0, n, hop):
        fc = 600 * (8 ** (i / n))
        s = bp(x[max(0, i - 2048): i + hop], fc * 0.7, min(fc * 1.4, SR / 2 - 100))[-hop:]
        out[i:i + len(s)] = s[: n - i]
    return out * (t / d) ** 2


def music():
    buf = np.zeros((N, 2))
    drums = np.zeros((N, 2))
    ends = [m[0] for m in MSEC[1:]] + [DUR]
    # 每一轮和弦都要有变化：配置、节奏切分、琶音型、低音走法、鼓加花按“轮次”轮换
    COMP = [   # (拍位, 力度, 时值拍数)
        [(0, 1.0, 1.5), (1.5, 0.75, 1.0), (2.5, 0.9, 1.5)],
        [(0, 1.0, 1.0), (1.0, 0.7, 0.5), (1.5, 0.8, 0.5), (2.5, 0.9, 1.0), (3.5, 0.7, 0.5)],      # 四分拆成两个八分
        [(0, 1.0, 2.0), (2.0, 0.85, 1.0), (3.0, 0.7, 0.5), (3.5, 0.75, 0.5)],
        [(0, 1.0, 0.5), (0.5, 0.7, 1.0), (1.5, 0.85, 1.0), (2.5, 0.8, 0.5), (3.0, 0.9, 1.0)],
    ]
    ARP = [(0, 1, 2, 3, 2, 3, 1, 2), (0, 2, 1, 3, 2, 1, 3, 2), (3, 2, 1, 0, 1, 2, 3, 2), (0, 1, 3, 2, 0, 2, 3, 1)]
    for (s0, name), s1 in zip(MSEC, ends):
        bpm, prog = SEC[name]
        beat = 60 / bpm
        bar = beat * 4
        nb = int(np.ceil((s1 - s0) / bar - 0.15))
        tired = name in TIRED
        for b in range(nb):
            t0 = s0 + b * bar
            if t0 >= s1 - 0.2:
                break
            ch = prog[b % len(prog)]
            base = CHORDS[ch]
            cyc = b // len(prog)                  # 第几轮
            v = (cyc + b) % 4                     # 同一轮里相邻和弦也错开配置
            notes = voicing(base, v)
            nxt = CHORDS[prog[(b + 1) % len(prog)]]
            last_bar = t0 + bar >= s1 - 0.05
            tail = max(0.3, s1 - t0 + 0.25)       # 不让上一段的长尾音拖进下一段（避免和弦打架）
            final = name == 'outro' and (t0 + bar > DUR - 2.4)
            if final:
                for k, m in enumerate(CHORDS['Cmaj9']):
                    add(buf, keys(midi(m), 3.0, 0.16), t0 + k * 0.02, pan=(k - 2) * 0.2)
                break
            if tired:
                if v % 2 == 0 or name == 'intro':
                    # 整小节落下，拖长
                    for k, m in enumerate(notes):
                        add(buf, lofi_keys(midi(m), min(bar + 0.8, tail), 0.15 if name != 'intro' else 0.12, t0), t0 + k * 0.045, pan=(k - 1.5) * 0.25)
                else:
                    # 变化：第 1 拍根音 + 3-5-7 拆成八分音符慢慢走上去，第 3 拍再轻按一次
                    add(buf, lofi_keys(midi(notes[0]), min(bar, tail), 0.15, t0), t0, pan=-0.2)
                    for k, m in enumerate(notes[1:]):
                        add(buf, lofi_keys(midi(m), min(bar - (k + 1) * beat / 2, tail), 0.12, t0), t0 + (k + 1) * beat / 2, pan=(k - 1) * 0.3)
                    for k, m in enumerate(notes[1:]):
                        add(buf, lofi_keys(midi(m + 12 if m < 64 else m), min(beat * 2 + 0.5, tail), 0.06, t0), t0 + beat * 2 + k * 0.03, pan=0.3)
                for q in range(4):
                    add(drums, clock_tick(q % 2 == 0), t0 + q * beat, 0.05 if name == 'intro' else 0.07, pan=0.4)
                if name == 'intro':
                    if b % 2 == 1:
                        sigh(midi(notes[-1] + 12), t0 + beat * 1.5, buf, 0.05)
                    continue
                add(drums, heart(), t0, 0.5); KICKS.append((t0, name))
                add(drums, heart(), t0 + beat * 0.55, 0.3)
                if b % 2 == 1:
                    sigh(midi(notes[-1] + (12 if cyc % 2 == 0 else 7)), t0 + beat * (2 if cyc % 2 == 0 else 2.5), buf, 0.06)
                root = base[0]
                while midi(root) < 200:
                    root += 12
                if cyc % 2 == 0:
                    add(buf, lp(bassnote(midi(root), min(bar * 0.9, tail)), 900), t0, 0.14)
                else:   # 低音也换走法：根音 + 第 3 拍五音
                    add(buf, lp(bassnote(midi(root), beat * 1.9), 900), t0, 0.14)
                    add(buf, lp(bassnote(midi(root + 7 if root + 7 < 72 else root - 5), min(beat * 1.9, tail)), 900), t0 + beat * 2, 0.11)
                if name == 'count':   # 算账：琶音一点点加快、往上推（和 freddeliver 相同的推法）
                    step = beat / (2 if b < nb - 1 else 4)
                    for s in range(int(round(bar / step))):
                        add(buf, pluck(midi(base[s % len(base)] + 12), 0.25, 0.04 + 0.004 * s), t0 + s * step, pan=0.3 * np.sin(s))
                    if last_bar:
                        add(buf, riser(bar), t0, 0.08)
                continue
            # ---------- 工具段：明亮、有推进，但每一轮都不一样 ----------
            hits = COMP[(cyc + b) % len(COMP)]
            if name == 'calm':
                hits = [(0, 0.8, 4 * 0.95)] if b % 2 == 0 else [(0, 0.8, 2.0), (2.0, 0.6, 1.0), (3.0, 0.55, 1.0)]
            if name == 'logo':
                hits = [(0, 1.0, 2.5), (2.5, 0.8, 1.5)] if b % 2 == 0 else COMP[0]
            for hit, vel, dur in hits:
                for k, m in enumerate(notes):
                    mm = m + 12 if m < 60 else m
                    add(buf, keys(midi(mm), dur * beat + 0.3, vel * 0.13), t0 + hit * beat + k * 0.008, pan=(k - 1.5) * 0.25)
            root = base[0]
            while midi(root) < 200:
                root += 12
            nroot = nxt[0]
            while midi(nroot) < 200:
                nroot += 12
            if name != 'calm':
                bv = (cyc + b) % 3
                for s in range(8):   # 八分低音：三种走法轮换，最后一个八分接近下一个和弦
                    if bv == 0:
                        m = root + (12 if s % 2 else 0)
                    elif bv == 1:
                        m = [root, root + 12, root + 7, root + 12, root, root + 12, root + 7, root + 12][s]
                    else:
                        m = [root, root, root + 12, root, root + 7, root, root + 12, root + 7][s]
                    if s == 7 and (b % 2 == 1):
                        m = nroot - 1 if nroot - 1 > root else nroot + 2   # 经过音
                    add(buf, bassnote(midi(m), beat * 0.45), t0 + s * beat / 2, 0.16 if s % 2 == 0 else 0.1)
            brk = last_bar and name in ('logo', 'groove') and name != MSEC[-1][1]
            fill = (b % len(prog) == len(prog) - 1) and name not in ('calm', 'logo')   # 每轮最后一小节加花
            for q in range(4):
                tb = t0 + q * beat
                if tb >= s1 - 0.01:          # never let a section's last bar drum into the next one
                    break
                if name == 'calm':
                    if q == 0:
                        add(drums, tight_kick(), tb, 0.35)
                    add(drums, hat(), tb + beat / 2, 0.03, pan=0.3)
                    continue
                if brk and q == 3:
                    continue
                add(drums, tight_kick(), tb, 0.55); KICKS.append((tb, name))
                if q == 3 and fill and cyc % 2 == 1:
                    add(drums, tight_kick(), tb + beat / 2, 0.35)
                if q in (1, 3) and name != 'logo':
                    add(drums, clap(), tb, 0.32, pan=0.1)
                    add(drums, snare(), tb, 0.12)
                add(drums, hat(open_=True), tb + beat / 2, 0.05, pan=0.3)
                add(drums, hat(), tb, 0.035, pan=-0.2)
                if name == 'drive' or (fill and q == 3):
                    add(drums, hat(), tb + beat / 4, 0.025, pan=0.35)
                    add(drums, hat(), tb + beat * 3 / 4, 0.025, pan=0.35)
                if fill and q == 3:
                    for k in range(3):
                        add(drums, snare(), tb + beat * (0.25 + k * 0.25), 0.05 + 0.025 * k)
            if name == 'calm':
                continue
            n16 = name in ('drive', 'outro', 'logo')
            step = beat / 4 if n16 else beat / 2
            pat = ARP[(cyc * 2 + b) % len(ARP)]
            src = [m + 24 if m < 60 else m + 12 for m in notes] + [notes[0] + 24 if notes[0] < 60 else notes[0] + 12]
            for s in range(16 if n16 else 8):
                idx = pat[s % 8] % len(src)
                # 有时把一个八分拆成两个十六分（只在八分琶音的段落、每两小节一次）
                add(buf, bright_pluck(midi(src[idx]), 0.18, (0.08 if s % 4 == 0 else 0.055)), t0 + s * step, pan=0.35 * np.sin(s * 1.3))
                if not n16 and b % 2 == 1 and s in (3, 7):
                    add(buf, bright_pluck(midi(src[(idx + 1) % len(src)]), 0.12, 0.045), t0 + s * step + step / 2, pan=-0.3)
    # 工具登场的那一下：上行刷音 + 落点
    tl = OFF.get('s04', OFF['s05'])
    add(buf, riser(1.2), tl - 1.2, 0.06)
    mix = reverb(buf, 1.6, 0.22) + reverb(drums, 0.5, 0.06, seed=5)
    fi = int(0.6 * SR)
    mix[:fi] *= np.linspace(0, 1, fi)[:, None]
    fo0 = int((DUR - 1.8) * SR)
    mix[fo0:] *= np.linspace(1, 0, N - fo0)[:, None] ** 1.5
    return mix


# ---------------- 音效 ----------------
def sfx_click():
    t = t_(0.04)
    return hp(rng.standard_normal(len(t)), 2500) * np.exp(-t / 0.004) * 0.6 + np.sin(2 * np.pi * 2300 * t) * np.exp(-t / 0.008) * 0.5


def sfx_tick():
    t = t_(0.05)
    return np.sin(2 * np.pi * 2600 * t) * np.exp(-t / 0.012)


def sfx_paste():
    t = t_(0.12)
    f = 300 + 400 * np.exp(-t / 0.02)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.04) + hp(rng.standard_normal(len(t)), 3000) * np.exp(-t / 0.005) * 0.4


def sfx_blip():
    a, b = t_(0.07), t_(0.12)
    x1 = np.sin(2 * np.pi * 1047 * a) * env(len(a), 0.003, 0.03)
    x2 = np.sin(2 * np.pi * 1568 * b) * env(len(b), 0.003, 0.05)
    out = np.zeros(int(0.2 * SR)); out[: len(x1)] += x1; out[int(0.06 * SR): int(0.06 * SR) + len(x2)] += x2
    return out * 0.6


def sfx_pop():
    t = t_(0.1)
    f = 380 + 700 * (t / 0.1) ** 0.6
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * env(len(t), 0.002, 0.03) * 0.8


def sfx_switch():
    out = np.zeros(int(0.1 * SR))
    for o, g in ((0, 1.0), (0.035, 0.7)):
        c = sfx_click(); i = int(o * SR); out[i:i + len(c)] += c * g
    return out


def sfx_drop():
    t = t_(0.14)
    f = 320 * np.exp(-t / 0.2) + 160
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.05) * 0.8 + lp(rng.standard_normal(len(t)), 1500) * np.exp(-t / 0.02) * 0.3


def sfx_ding():
    t = t_(1.4)
    x = sum(a * np.sin(2 * np.pi * 1318.5 * r * t) * np.exp(-t / d) for r, a, d in ((1, 1, 0.9), (2.76, 0.35, 0.35), (5.4, 0.15, 0.15)))
    return x * env(len(t), 0.002, 10) * 0.5


def sfx_err():
    out = np.zeros(int(0.3 * SR))
    for k, (f, o) in enumerate(((523, 0), (392, 0.12))):
        t = t_(0.14)
        x = lp(signal.square(2 * np.pi * f * t) * 0.4, 1800) * env(len(t), 0.004, 0.05)
        i = int(o * SR); out[i:i + len(x)] += x
    return out


def sfx_whoosh(d=0.9):
    n = int(d * SR)
    x = rng.standard_normal(n)
    out = np.zeros(n)
    hop = 512
    for i in range(0, n, hop):
        u = i / n
        fc = 700 * (6 ** u)
        seg = bp(x[max(0, i - 2048): i + hop], fc * 0.6, min(fc * 1.6, SR / 2 - 100))[-hop:]
        out[i:i + len(seg)] = seg[: n - i]
    e = np.sin(np.pi * np.linspace(0, 1, n)) ** 2.2
    return hp(out, 600) * e * 0.9


def sfx_clack():
    out = np.zeros(int(0.2 * SR))
    for o, g in ((0, 1.0), (0.06, 0.55)):
        t = t_(0.06)
        x = bp(rng.standard_normal(len(t)), 900, 3500) * np.exp(-t / 0.008) + np.sin(2 * np.pi * 240 * t) * np.exp(-t / 0.02) * 0.6
        i = int(o * SR); out[i:i + len(x)] += x * g
    return out


def sfx_thunk():
    t = t_(0.25)
    f = 140 + 90 * np.exp(-t / 0.04)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.08) + lp(rng.standard_normal(len(t)), 900) * np.exp(-t / 0.03) * 0.5


def sfx_shuttle():
    t = t_(0.06)
    return bp(rng.standard_normal(len(t)), 1200, 3200) * np.exp(-t / 0.01) * 0.8 + np.sin(2 * np.pi * 880 * t) * np.exp(-t / 0.015) * 0.4


def sfx_stamp():
    t = t_(0.4)
    f = 120 + 140 * np.exp(-t / 0.03)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.09) * 1.1 + lp(rng.standard_normal(len(t)), 2200) * np.exp(-t / 0.05) * 0.6


def sfx_paper():
    n = int(0.35 * SR)
    x = bp(rng.standard_normal(n), 2500, 8000)
    return x * np.sin(np.pi * np.linspace(0, 1, n)) ** 2 * 0.5


def sfx_dull():
    """收藏失效：闷一点的下沉音。"""
    t = t_(0.35)
    f = 420 * np.exp(-t / 0.25) + 200
    x = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.09)
    return lp(x + 0.25 * np.sin(2 * np.pi * np.cumsum(f * 1.5) / SR) * np.exp(-t / 0.05), 2500)


def sfx_glass():
    """玻璃舱亮起：清亮的短「叮」。"""
    t = t_(0.9)
    x = sum(a * np.sin(2 * np.pi * 2093 * r * t) * np.exp(-t / d) for r, a, d in ((1, 1, 0.35), (1.5, 0.4, 0.2), (2.97, 0.2, 0.08)))
    return x * env(len(t), 0.001, 10) * 0.6


def sfx_rise():
    """舱体从地面升起：上行的气流 + 轻微低音。"""
    n = int(0.8 * SR)
    t = np.arange(n) / SR
    whoosh = sfx_whoosh(0.8)[:n]
    f = 200 + 260 * (t / 0.8) ** 1.5
    tone = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.sin(np.pi * t / 0.8) * 0.4
    return whoosh * 0.7 + tone


def sfx_flap():
    """翻牌：一串快速的塑料片拍打声。"""
    out = np.zeros(int(0.55 * SR))
    r = np.random.default_rng(11)
    for k in range(9):
        o = k * 0.045 + r.uniform(0, 0.01)
        t = t_(0.03)
        x = bp(r.standard_normal(len(t)), 1500, 6000) * np.exp(-t / 0.004) * (1 - k / 12)
        i = int(o * SR); out[i:i + len(x)] += x
    return out


SFX = {
    'dull': sfx_dull, 'flap': sfx_flap, 'glass': lambda: sfx_glass(), 'rise': lambda: sfx_rise(),
    'click': sfx_click, 'tick': sfx_tick, 'paste': sfx_paste, 'blip': sfx_blip, 'pop': sfx_pop, 'switch': sfx_switch,
    'drop': sfx_drop, 'ding': sfx_ding, 'err': sfx_err, 'whoosh': lambda: sfx_whoosh(0.6), 'whooshS': lambda: sfx_whoosh(0.4),
    'clack': sfx_clack, 'thunk': sfx_thunk, 'shuttle': sfx_shuttle, 'stamp': sfx_stamp, 'paper': sfx_paper,
}
SFX = {
    'dull': sfx_dull, 'flap': sfx_flap, 'glass': sfx_glass, 'rise': sfx_rise,
    'click': sfx_click, 'tick': sfx_tick, 'paste': sfx_paste, 'blip': sfx_blip, 'pop': sfx_pop, 'switch': sfx_switch,
    'drop': sfx_drop, 'ding': sfx_ding, 'err': sfx_err, 'whoosh': lambda: sfx_whoosh(0.6),
    'clack': sfx_clack, 'thunk': sfx_thunk, 'shuttle': sfx_shuttle, 'stamp': sfx_stamp, 'paper': sfx_paper,
}
LEAD = {'whoosh': 0.3, 'paper': 0.1}
SOFT = {'whoosh': 0.5}   # 呼呼声：全片 4 处，整体压低约 6 dB


def sfx_ping():
    """手机通知：两声轻柔的提示音。"""
    out = np.zeros(int(0.35 * SR))
    for f, o in ((1568, 0), (2093, 0.09)):
        t = t_(0.22)
        x = (np.sin(2 * np.pi * f * t) + 0.3 * np.sin(2 * np.pi * 2 * f * t)) * env(len(t), 0.002, 0.07)
        i = int(o * SR); out[i:i + len(x)] += x
    return out * 0.6


SFX['ping'] = sfx_ping


def cues():
    C = []

    def c(t, k, g):
        C.append((t, k, g))

    # 转场呼呼声：全片 4 处
    if 's01' in OFF: c(OFF['s01'], 'whoosh', 0.55)
    if 's04' in OFF: c(OFF['s04'] + 0.05, 'whoosh', 0.6)
    c(OFF['s05'] + 0.05, 'whoosh', 0.5)
    c(OFF['s12'] + 0.05, 'whoosh', 0.55)
    if 's01' not in OFF:
        return short_cues(C, c)
    # 痛点 1：四个步骤逐个打勾，时钟滴答
    for ph in ('抠图', '分层', '补背景', '关键帧'):
        c(at('s01_0', ph), 'tick', 0.5)
    for k in range(10):
        c(OFF['s01'] + 0.8 + k * 0.6, 'tick', 0.12)
    # 痛点 2：上传、排队、收费、水印
    c(at('s02_0', '照片'), 'paper', 0.5)
    c(at('s02_1', '排队'), 'pop', 0.45)
    c(at('s02_1', '按次'), 'stamp', 0.55)
    c(at('s02_1', '水印'), 'dull', 0.6)
    c(OFF['s03'] + 1.0, 'err', 0.4)
    # Logo
    c(OFF['s04'] + 0.35, 'stamp', 0.5); c(OFF['s04'] + 0.4, 'ding', 0.6)
    # 真实录屏里的操作：点击、拖放、完成
    for e in EV:
        if e['type'] in ('click', 'down'):
            c(e['t'], 'click', 0.9)
        elif e['type'] == 'drop':
            c(e['t'], 'drop', 0.7)
        elif e['type'].startswith('done_') and e['type'] != 'done_sharp-pre':
            c(e['t'], 'ding', 0.55)
    # 标注弹出
    for ch in EDL['chips']:
        c(ch['from'] + 0.1, 'pop', 0.35)
    c(OFF['s06'] + 2.6, 'pop', 0.35); c(OFF['s06'] + 2.9, 'pop', 0.35); c(at('s07_2', '幅度'), 'pop', 0.35)
    # 结尾成片墙 + Logo
    for k in range(14):
        c(OFF['s12'] + 0.2 + k * 0.12, 'tick', 0.16)
    end_logo = LINES['s12_2']['start'] - 0.5 if 's12_2' in LINES else EDL['scenes'][-1]['end'] - 4.2
    c(end_logo + 0.35, 'stamp', 0.5); c(end_logo + 0.4, 'ding', 0.7)
    return [x for x in C if x[2] > 0]


def short_cues(C, c):
    for e in EV:
        if e['type'] in ('click', 'down'):
            c(e['t'], 'click', 0.9)
        elif e['type'] == 'drop':
            c(e['t'], 'drop', 0.7)
        elif e['type'].startswith('done_') and e['type'] != 'done_sharp-pre':
            c(e['t'], 'ding', 0.55)
    for ch in EDL['chips']:
        c(ch['from'] + 0.1, 'pop', 0.35)
    for k in range(14):
        c(OFF['s12'] + 0.2 + k * 0.12, 'tick', 0.16)
    end_logo = LINES['s12_2']['start'] - 0.5 if 's12_2' in LINES else EDL['scenes'][-1]['end'] - 4.2
    c(end_logo + 0.35, 'stamp', 0.5); c(end_logo + 0.4, 'ding', 0.7)
    return [x for x in C if x[2] > 0]


def sfx_track():
    buf = np.zeros((N, 2))
    cache = {}
    for t, kind, gain in cues():
        if kind not in cache:
            x = SFX[kind]()
            cache[kind] = x / (np.abs(x).max() + 1e-9)
        add(buf, cache[kind], t - LEAD.get(kind, 0.0), gain * 0.5 * SOFT.get(kind, 1.0), float(rng.uniform(-0.25, 0.25)))
    return reverb(buf, 0.6, 0.12, seed=9)


# ---------------- 响度 ----------------
def write(path, x):
    wavfile.write(str(path), SR, np.clip(x, -1, 1).astype(np.float32))


def lufs(path):
    r = subprocess.run([FF, '-hide_banner', '-nostats', '-i', str(path), '-af', 'ebur128=peak=true', '-f', 'null', '-'],
                       capture_output=True, text=True, encoding='utf-8', errors='replace')
    i = re.findall(r'I:\s+(-?[0-9.]+) LUFS', r.stderr)
    p = re.findall(r'Peak:\s+(-?[0-9.inf]+) dBFS', r.stderr)
    return float(i[-1]), p[-1] if p else '?'


def voice():
    from scipy.signal import resample_poly
    sr, y = wavfile.read(str(ROOT / f'audio/narration{SUF}.wav'))
    y = y.astype(np.float64) / (32768.0 if y.dtype == np.int16 else 1.0)
    y = resample_poly(y, SR, sr)
    v = np.zeros((N, 2)); n = min(N, len(y)); v[:n, 0] = y[:n]; v[:n, 1] = y[:n]
    return v


def duck_env():
    """按旁白时间轴的平滑音量包络：人声下 -10 dB，空档 -2 dB，0.35 s 过渡。不用 sidechain。"""
    t = np.arange(N) / SR
    on = np.zeros(N)
    for l in EDL['lines']:
        on[int(max(0, l['start'] - 0.15) * SR): int(min(DUR, l['end'] + 0.25) * SR)] = 1
    k = int(0.35 * SR)
    cs = np.concatenate([[0], np.cumsum(on)])   # moving average via cumulative sum (a direct convolve here takes forever)
    lo = np.clip(np.arange(N) - k // 2, 0, N); hi = np.clip(np.arange(N) + k // 2, 0, N)
    on = (cs[hi] - cs[lo]) / k
    db = -2 + (-10 + 2) * on
    return (10 ** (db / 20))[:, None]


def beat_report():
    """Every gap between consecutive kicks inside one tempo must be a whole number of beats."""
    bad = []
    ks = sorted(KICKS)
    for (a, na), (b, nb) in zip(ks, ks[1:]):
        bpm = SEC[nb][0]
        if SEC[na][0] != bpm:
            continue
        beat = 60 / bpm
        q = (b - a) / beat
        if abs(q - round(q)) > 0.02 and abs(q * 2 - round(q * 2)) > 0.04:   # hearts sit on half beats too
            bad.append((round(a, 3), round(b, 3), na, nb, round(q, 3)))
    print('beat check:', len(ks), 'low hits,', 'OK' if not bad else f'{len(bad)} off-grid gaps')
    for x in bad[:20]:
        print('   off-grid', x)
    print('sections:', [(round(t, 2), n) for t, n in MSEC])


def main():
    m = music()
    beat_report()
    m /= np.abs(m).max() + 1e-9
    write(HERE / 'music_raw.wav', m * 0.5)
    li, _ = lufs(HERE / 'music_raw.wav')
    m = m * 0.5 * 10 ** ((-18 - li) / 20)          # 配乐先归一到 -18 LUFS
    write(HERE / 'music.wav', m)
    s = sfx_track()
    s /= np.abs(s).max() + 1e-9
    write(HERE / 'sfx.wav', s * 0.5)
    ls, _ = lufs(HERE / 'sfx.wav')
    s = s * 0.5 * 10 ** ((-26 - ls) / 20)
    v = voice()
    mix = m * duck_env() + s * 10 ** (4 / 20) * duck_env() ** 0.3 + v * 10 ** (6 / 20)
    write(HERE / 'mix_pre.wav', mix)
    lm, _ = lufs(HERE / 'mix_pre.wav')
    mix = mix * 10 ** ((-14.5 - lm) / 20)
    write(HERE / 'mix_gain.wav', mix)
    subprocess.run([FF, '-y', '-hide_banner', '-loglevel', 'error', '-i', str(HERE / 'mix_gain.wav'), '-af', 'alimiter=limit=0.8:level=disabled',
                    '-c:a', 'pcm_s16le', str(HERE / f'mix{SUF}.wav')], check=True)
    (ROOT / 'preview').mkdir(exist_ok=True)
    subprocess.run([FF, '-y', '-hide_banner', '-loglevel', 'error', '-i', str(HERE / f'mix{SUF}.wav'), '-b:a', '160k', str(ROOT / f'preview/audio{SUF}.mp3')], check=True)
    for f in ('music.wav', 'sfx.wav', f'mix{SUF}.wav'):
        print(f, 'LUFS/peak', lufs(HERE / f))
    for f in ('music_raw.wav', 'mix_pre.wav', 'mix_gain.wav'):
        (HERE / f).unlink()


if __name__ == '__main__':
    main()
