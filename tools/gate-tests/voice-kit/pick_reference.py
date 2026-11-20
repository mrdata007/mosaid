"""Rank Moroccan clips from darija_speech_to_text as reference voices for F5-style cloning.
Score = clean (signal-to-noise), clear pace, no clipping, 6-10 s. Writes the top N to
<out>/reference-candidates/rNN.wav + .txt and scores.csv.
Run: tts-env/Scripts\python.exe pick_reference.py <out_audio_dir> [N]"""
import csv, io, sys
from pathlib import Path
import numpy as np, pyarrow.parquet as pq, soundfile as sf

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
DATA = Path(r"C:\dev\erp-data\training\audio\darija_speech_to_text\data")
out = Path(sys.argv[1]) / "reference-candidates"
top_n = int(sys.argv[2]) if len(sys.argv) > 2 else 5
out.mkdir(parents=True, exist_ok=True)

def score(y, sr, text):
    if y.ndim > 1: y = y.mean(axis=1)
    dur = len(y) / sr
    if not 6 <= dur <= 10: return None
    f = int(0.025 * sr)
    frames = y[: len(y) // f * f].reshape(-1, f)
    rms = np.sqrt((frames ** 2).mean(axis=1)) + 1e-9
    snr = 20 * np.log10(np.percentile(rms, 95) / np.percentile(rms, 10))
    clip = (np.abs(y) > 0.99).mean()
    voiced = (rms > np.percentile(rms, 95) * 0.1).mean()   # share of the clip with speech
    cps = len(text.replace(" ", "")) / (dur * voiced)       # letters per second of speech
    if clip > 0.001 or not 8 <= cps <= 17: return None
    return snr - 15 * abs(voiced - 0.8), dict(dur=round(dur, 1), snr=round(snr, 1), cps=round(cps, 1), voiced=round(voiced, 2))

best = []
for p in sorted(DATA.glob("*.parquet")):
    for batch in pq.ParquetFile(p).iter_batches(batch_size=128):
        for row in batch.to_pylist():
            a = row.get("audio") or {}
            text = (row.get("transcription") or row.get("text") or row.get("sentence") or "").strip()
            if not isinstance(a, dict) or not a.get("bytes") or len(text.split()) < 6: continue
            y, sr = sf.read(io.BytesIO(a["bytes"]), dtype="float32")
            s = score(y, sr, text)
            if s: best.append((s[0], s[1], y, sr, text))
    best = sorted(best, key=lambda t: -t[0])[:top_n * 4]
print(f"kept {len(best)}")
with (out / "scores.csv").open("w", encoding="utf-8-sig", newline="") as f:
    w = csv.writer(f); w.writerow(["id", "score", "dur", "snr_db", "letters_per_s", "voiced", "text"])
    for i, (sc, m, y, sr, text) in enumerate(best[:top_n], 1):
        sf.write(out / f"r{i:02}.wav", y, sr); (out / f"r{i:02}.txt").write_text(text, encoding="utf-8")
        w.writerow([f"r{i:02}", round(sc, 1), m["dur"], m["snr"], m["cps"], m["voiced"], text])
        print(f"r{i:02} {sc:.1f} {m} {text}")
