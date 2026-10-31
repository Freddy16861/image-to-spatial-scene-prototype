"""准备 ../render/：舞台页面（index.html，读 capture/ 下的 4K 真实录屏帧）和 mix.aac（ADTS，补静音到视频时长）。
render.py 以 video_intro/ 为站点根目录，打开 /render/index.html 逐帧渲染。"""
import json, subprocess
from pathlib import Path

SRC = Path(__file__).resolve().parent
ROOT = SRC.parent
R = ROOT / 'render'
R.mkdir(exist_ok=True)
FF = 'D:/ClaudeVideo/_tools/ffmpeg/ffmpeg.exe'
import os
VARIANT = os.environ.get('VARIANT', ''); LANG = os.environ.get('LANG_SUF', ''); SUF = (VARIANT and '_' + VARIANT) + LANG
EDL = json.loads((SRC / f'edl{SUF}.json').read_text(encoding='utf-8'))
FR = {k: ['/' + p for p in v] for k, v in json.loads((SRC / f'frames{SUF}.json').read_text(encoding='utf-8')).items()}
stage = (SRC / 'stage.html').read_text(encoding='utf-8')
js = (f'window.LAYOUT="{VARIANT or "h"}";window.LANG="{"en" if LANG == "_en" else "zh"}";' + 'window.MODE="render";window.ASSET_PHOTO="/preview/assets/girl-dog.jpg";window.EDL=' + json.dumps(EDL, ensure_ascii=False)
      + ';window.FRAMES=' + json.dumps(FR) + ';\n' + (SRC / 'stage.js').read_text(encoding='utf-8')).replace('</', '<\/')
html = f'''<!doctype html><meta charset="utf-8"><title>Fredepth render</title>
<style>html,body{{margin:0;padding:0;background:#f5f4ee;overflow:hidden}}
{(SRC / 'stage.css').read_text(encoding='utf-8')}</style>
{stage}
<script>{js}</script>'''
(R / f'index{SUF}.html').write_text(html, encoding='utf-8')
dur = EDL['duration']
subprocess.run([FF, '-y', '-hide_banner', '-loglevel', 'error', '-i', str(ROOT / 'audio' / f'mix{SUF}.wav'),
                '-af', f'apad=whole_dur={dur + 0.5:.3f}', '-c:a', 'aac', '-b:a', '256k', '-f', 'adts', str(R / f'mix{SUF}.aac')], check=True)
print('render folder ready:', R, f'duration {dur:.3f}s')
