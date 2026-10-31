"""script_en.json -> tts/lines_en.json: several seeded takes per line, brand name spelled for the voice."""
import json
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
script = json.loads((ROOT / 'script_en.json').read_text(encoding='utf-8'))
SPOKEN = {'Fredepth': 'Fred Depth'}
out = []
for sc in script:
    for i, text in enumerate(sc['lines']):
        for k, v in SPOKEN.items(): text = text.replace(k, v)
        # short lines and the brand name drift more: give them more candidates
        seeds = [42, 7, 99] + ([11, 23, 57, 88, 123] if 'Fred Depth' in text or len(text.split()) <= 6 else [])
        out += [{'id': f"{sc['id']}_{i}_s{s}", 'text': text, 'seed': s} for s in seeds]
(ROOT / 'tts/lines_en.json').write_text(json.dumps(out, ensure_ascii=False, indent=0), encoding='utf-8')
print(len(out), 'takes')
