"""Make each Darija voice model read the 15 voice-test sentences (spec §5.1).

Run with the voice environment (C:\\dev\\erp-data\\tts-env):
  tts-env\\Scripts\\python.exe tts_generate.py <models_dir> <out_audio_dir> [--only habibi,hadra,darijatts,speecht5]
      [--ref <clip.wav>] [--nfe 32] [--ids A03,L03] [--tag -r01-nfe32]
Reads tts-input-spelled.csv (numbers written out in Darija words) next to this file.
Writes <out_audio_dir>/tts-<engine>/<phrase_id>.wav and <out_audio_dir>/tts-run.log.
Local only: no paid call. Reference voice for the cloning models = one clip from
darija_speech_to_text (Apache-2.0), saved as <out_audio_dir>/reference/.
"""
import csv, io, sys, time, traceback
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
HERE = Path(__file__).parent
TRAINING = Path(r"C:\dev\erp-data\training")


def sentences(column: str = "tts_input_spelled_out") -> list[tuple[str, str]]:
    with (HERE / "tts-input-spelled.csv").open(encoding="utf-8-sig") as f:
        return [(r["phrase_id"], r[column]) for r in csv.DictReader(f)]


def patch_torchaudio_load() -> None:
    """torchaudio >= 2.9 loads audio through torchcodec, which needs FFmpeg DLLs that this PC
    does not have. F5-TTS only loads WAV files here, so read them with soundfile instead."""
    import soundfile as sf, torch, torchaudio
    def load(path, *args, **kwargs):
        y, sr = sf.read(str(path), dtype="float32", always_2d=True)
        return torch.from_numpy(y.T.copy()), sr
    torchaudio.load = load


def reference(out: Path) -> tuple[Path, str]:
    """One 5-9 s Moroccan clip with its transcript, cut from darija_speech_to_text."""
    ref_dir = out / "reference"
    wav, txt = ref_dir / "ref.wav", ref_dir / "ref.txt"
    if wav.exists() and txt.exists():
        return wav, txt.read_text(encoding="utf-8").strip()
    import pyarrow.parquet as pq
    import soundfile as sf
    ref_dir.mkdir(parents=True, exist_ok=True)
    pf = pq.ParquetFile(next((TRAINING / "audio/darija_speech_to_text/data").glob("*.parquet")))
    for batch in pf.iter_batches(batch_size=64):
        for row in batch.to_pylist():
            audio = row.get("audio") or {}
            text = (row.get("transcription") or row.get("text") or row.get("sentence") or "").strip()
            data = audio.get("bytes") if isinstance(audio, dict) else None
            if not data or len(text.split()) < 6:
                continue
            y, sr = sf.read(io.BytesIO(data))
            if 5 <= len(y) / sr <= 9:
                sf.write(wav, y, sr)
                txt.write_text(text, encoding="utf-8")
                return wav, text
    raise RuntimeError("no reference clip found")


NFE = 16  # quality steps for the F5 models; --nfe 32 is clearer but twice as slow


def run_f5(name: str, ckpt: Path, vocab: Path, out: Path, ref_wav: Path, ref_text: str, items):
    import soundfile as sf, torch
    patch_torchaudio_load()
    from f5_tts.infer.utils_infer import load_model, load_vocoder, preprocess_ref_audio_text, infer_process
    from f5_tts.model import DiT
    cfg = dict(dim=1024, depth=22, heads=16, ff_mult=2, text_dim=512, conv_layers=4)
    model = load_model(DiT, cfg, str(ckpt), vocab_file=str(vocab), device="cpu")
    vocoder = load_vocoder("vocos", device="cpu")
    ra, rt = preprocess_ref_audio_text(str(ref_wav), ref_text)
    for pid, text in items:
        wav, sr, _ = infer_process(ra, rt, text, model, vocoder, speed=0.95, nfe_step=NFE,
                                   cfg_strength=2.0, sway_sampling_coef=-1.0, device="cpu")
        sf.write(out / f"{pid}.wav", wav, sr)
        yield pid


def run_darijatts(model_dir: Path, out: Path, items):
    import outetts
    if hasattr(outetts, "HFModelConfig_v2"):  # outetts 0.3.x API
        cfg = outetts.HFModelConfig_v2(model_path=str(model_dir), tokenizer_path=str(model_dir))
        iface = outetts.InterfaceHF(model_version="0.3", cfg=cfg)
        from outetts.models.config import GenerationConfig
        for pid, text in items:
            o = iface.generate(config=GenerationConfig(text=text, temperature=0.3, repetition_penalty=1.1, max_length=4096))
            o.save(str(out / f"{pid}.wav"))
            yield pid
    else:  # newer outetts API
        iface = outetts.Interface(config=outetts.ModelConfig(
            model_path=str(model_dir), tokenizer_path=str(model_dir),
            interface_version=outetts.InterfaceVersion.V2, backend=outetts.Backend.HF))
        for pid, text in items:
            o = iface.generate(config=outetts.GenerationConfig(text=text, sampler_config=outetts.SamplerConfig(temperature=0.3)))
            o.save(str(out / f"{pid}.wav"))
            yield pid


def run_speecht5(model_dir: Path, vocoder_dir: Path, out: Path, items):
    import numpy as np, soundfile as sf, torch
    from transformers import SpeechT5ForTextToSpeech, SpeechT5HifiGan, SpeechT5Processor
    proc = SpeechT5Processor.from_pretrained(model_dir)
    model = SpeechT5ForTextToSpeech.from_pretrained(model_dir)
    voc = SpeechT5HifiGan.from_pretrained(vocoder_dir)
    emb_files = list(model_dir.glob("*.npy")) + list(model_dir.glob("*speaker*.pt"))
    if emb_files and emb_files[0].suffix == ".npy":
        spk = torch.tensor(np.load(emb_files[0])).reshape(1, -1).float()
    else:  # neutral speaker: fixed seed, unit length (no x-vector model needed)
        g = torch.Generator().manual_seed(7)
        spk = torch.nn.functional.normalize(torch.randn(1, 512, generator=g), dim=-1)
    for pid, text in items:
        ids = proc(text=text, return_tensors="pt")["input_ids"]
        # This fine-tune added tokens (space, digits, Arabic letters) but never grew the embedding
        # table (81 rows): map the added space to the original word mark '▁', drop the rest.
        n = model.config.vocab_size
        word = proc.tokenizer.convert_tokens_to_ids("▁")
        sp = proc.tokenizer.convert_tokens_to_ids(" ")
        ids = torch.where(ids == sp, torch.tensor(word), ids)
        ids = ids[:, ids[0] < n]
        speech = model.generate_speech(ids, spk, vocoder=voc)
        sf.write(out / f"{pid}.wav", speech.numpy(), 16000)
        yield pid


def main() -> int:
    models, out = Path(sys.argv[1]), Path(sys.argv[2])
    only = sys.argv[sys.argv.index("--only") + 1].split(",") if "--only" in sys.argv else None
    out.mkdir(parents=True, exist_ok=True)
    global NFE
    arg = lambda k: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else None
    NFE = int(arg("--nfe") or NFE)
    tag = arg("--tag") or ""                       # suffix for the output folders, e.g. "-r01-nfe32"
    ids = arg("--ids").split(",") if arg("--ids") else None
    items = [s for s in sentences() if not ids or s[0] in ids]
    log = (out / "tts-run.log").open("a", encoding="utf-8")
    say = lambda s: (print(s, flush=True), log.write(s + "\n"), log.flush())
    engines = {
        "habibi": lambda d, r: run_f5("habibi", models / "habibi_tts_MAR_apache2/Specialized/MAR/model_100000.safetensors",
                                      models / "habibi_tts_MAR_apache2/Specialized/MAR/vocab.txt", d, *r, items),
        "hadra": lambda d, r: run_f5("hadra", models / "TEST_ONLY_unclear_license/hadra_habibi_doda/model_ema.safetensors",
                                     models / "TEST_ONLY_unclear_license/hadra_habibi_doda/vocab.txt", d, *r, items),
        "darijatts": lambda d, r: run_darijatts(models / "TEST_ONLY_noncommercial/darijatts_v0.1_500m", d, items),
        "speecht5": lambda d, r: run_speecht5(models / "speecht5_darija_mit", models / "speecht5_hifigan_mit", d,
                                              sentences("tts_input_latin_no_digits")),
    }
    if arg("--ref"):                               # a clip from pick_reference.py: <name>.wav + <name>.txt
        r = Path(arg("--ref"))
        ref = (r, r.with_suffix(".txt").read_text(encoding="utf-8").strip())
    else:
        ref = reference(out)
    say(f"reference voice: {ref[0]} | {ref[1]}")
    for name, fn in engines.items():
        if only and name not in only:
            continue
        d = out / f"tts-{name}{tag}"
        d.mkdir(exist_ok=True)
        t0 = time.time()
        try:
            for pid in fn(d, ref):
                say(f"{name} {pid} ok ({time.time() - t0:.0f}s)")
            say(f"{name}: DONE in {time.time() - t0:.0f}s")
        except Exception as e:
            say(f"{name}: FAILED {e}\n{traceback.format_exc()}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
