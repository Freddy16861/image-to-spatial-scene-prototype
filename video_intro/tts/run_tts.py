"""Batch Qwen3-TTS: loads the model once, generates `concurrency` lines per batch. Settings: tts_config.json"""
import sys, json, os, time, subprocess
from pathlib import Path
ROOT = Path(r"D:\OpenMontage")
from dotenv import load_dotenv; load_dotenv(ROOT / ".env")
SUF = os.environ.get("LANG_SUF", "")   # "_en" = English version (tts_config_en.json, lines_en.json, wav_en/)
here = Path(__file__).resolve().parent; out = here / f"wav{SUF}"; out.mkdir(exist_ok=True)
cfg = json.loads((here / f"tts_config{SUF}.json").read_text(encoding="utf-8"))
lines = json.loads((here / f"lines{SUF}.json").read_text(encoding="utf-8"))
todo = [l for l in lines if not ((out / f"{l['id']}.wav").exists() and (out / f"{l['id']}.wav").stat().st_size > 1000)]
log = open(here / "tts_log.txt", "a", encoding="utf-8")
def w(msg): print(msg, flush=True); log.write(msg + "\n"); log.flush()
w(f"--- batch run {time.strftime('%H:%M:%S')} speaker={cfg['speaker']} concurrency={cfg['concurrency']} instruct={cfg.get('instruct','')!r} todo={len(todo)}/{len(lines)}")
if todo:
    req = {"model_path": os.environ.get("QWEN_TTS_MODEL", str(ROOT / ".runtime/qwen3-tts-customvoice")),
           "runtime_bootstrap": os.environ.get("QWEN_TTS_BOOTSTRAP"), **cfg,
           "items": [{"id": l["id"], "text": l["text"], "out": str(out / f"{l['id']}.wav"), **{k: l[k] for k in ("instruct", "speaker", "seed") if k in l}} for l in todo]}
    p = subprocess.Popen([os.environ.get("QWEN_TTS_PYTHON", sys.executable), str(here / "tts_batch_worker.py")],
                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
                         env={**os.environ, "PYTHONIOENCODING": "utf-8"})
    p.stdin.write(json.dumps(req)); p.stdin.close()
    for s in p.stdout:
        s = s.rstrip()
        if s: w(s)
    p.wait(); w(f"worker exit {p.returncode}")
ok = sum(1 for l in lines if (out / f"{l['id']}.wav").exists())
w(f"DONE {ok}/{len(lines)}")
