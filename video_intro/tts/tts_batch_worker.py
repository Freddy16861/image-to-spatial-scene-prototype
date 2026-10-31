"""Offline CustomVoice batch worker (preset speakers only, no reference audio)."""
import json, os, sys, time, runpy
from pathlib import Path
req = json.loads(sys.stdin.read())
if req.get("runtime_bootstrap"): runpy.run_path(req["runtime_bootstrap"], run_name="qwen_runtime_setup")
os.environ["HF_HUB_OFFLINE"] = "1"; os.environ["TRANSFORMERS_OFFLINE"] = "1"
import torch, soundfile as sf
from qwen_tts import Qwen3TTSModel
t0 = time.time()
model = Qwen3TTSModel.from_pretrained(req["model_path"], device_map="cuda:0", torch_dtype=torch.bfloat16, attn_implementation="sdpa", local_files_only=True)
print(f"model loaded {time.time()-t0:.1f}s", flush=True)
spk, lang, B, mx = req["speaker"], req.get("language", "Chinese"), int(req.get("concurrency", 4)), int(req.get("max_new_tokens", 2048))
ins = req.get("instruct", "")  # natural-language style/speed hint, e.g. "语速稍快，自然流畅"; never time-stretch afterwards
items = req["items"]; n = len(items); done = 0
def save(it, wav, sr):
    Path(it["out"]).parent.mkdir(parents=True, exist_ok=True); sf.write(it["out"], wav, sr)
# chunks never mix seeds, so every take is reproducible from its seed
chunks = []
for sd in dict.fromkeys(it.get("seed", 42) for it in items):
    grp = [it for it in items if it.get("seed", 42) == sd]
    chunks += [grp[k:k + B] for k in range(0, len(grp), B)]
for chunk in chunks:
    t1 = time.time()
    try:
        torch.manual_seed(chunk[0].get("seed", 42))
        with torch.inference_mode():
            wavs, sr = model.generate_custom_voice(text=[c["text"] for c in chunk], language=[lang] * len(chunk),
                                                   speaker=[c.get("speaker", spk) for c in chunk], instruct=[c.get("instruct", ins) for c in chunk], max_new_tokens=mx)
        for c, wv in zip(chunk, wavs):
            save(c, wv, sr); done += 1
            print(f"[{done}/{n}] {c['id']} success=True {len(wv)/sr:.1f}s audio (batch of {len(chunk)} in {time.time()-t1:.1f}s)", flush=True)
    except Exception as e:
        print(f"batch failed ({type(e).__name__}: {str(e)[:300]}), falling back to one at a time", flush=True)
        for c in chunk:
            try:
                torch.manual_seed(c.get("seed", 42))
                with torch.inference_mode():
                    wavs, sr = model.generate_custom_voice(text=c["text"], language=lang, speaker=c.get("speaker", spk), instruct=c.get("instruct", ins), max_new_tokens=mx)
                save(c, wavs[0], sr); done += 1
                print(f"[{done}/{n}] {c['id']} success=True {len(wavs[0])/sr:.1f}s audio (single)", flush=True)
            except Exception as e2:
                print(f"[-] {c['id']} success=False ERROR={str(e2)[:300]}", flush=True)
print(f"worker finished {done}/{n} in {time.time()-t0:.1f}s", flush=True)
