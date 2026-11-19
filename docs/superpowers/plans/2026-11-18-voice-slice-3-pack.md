# Voice slice 3 — pack tool + review page

**Spec:** `docs/superpowers/specs/2026-11-18-voice-elevenlabs-design.md` §4 (seam), §6.3 (pack), §9 (cost), §11 (G2, G3, pack-tool test). **Goal:** a command that makes the pre-made clips for Badr and Ghalia in Darija and French, spends nothing without `--confirm-spend`, never pays twice for a clip, and an offline HTML page where Ali listens, ticks ✓/✗ and plays the 15 test sentences stitched from pieces.

**Where:** `tools/gate-tests/src/voice-pack/` (same pattern as `src/photo/run.ts`), tests in `tools/gate-tests/test/voice-pack/`. Script `npm run voice-pack`.

**Decisions**
- Items = every number clip (`ALL_CLIP_IDS`, text from `CLIP_TEXT`) + text parts of catalogue phrases (`phraseClipId`) + the test names (`ary.name.benali` …). Unchecked phrases only with `--include-unchecked` (design: only checked rows go in a pack; needed now for the G2 trial).
- Provider seam: `SpeechProvider.synthesize(text, voice, lang) -> { audio: Uint8Array; characters: number }`; `fake` (tests) and `elevenlabs` (POST `https://api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=mp3_44100_64`, header `xi-api-key` from env `ELEVENLABS_API_KEY` only, body `{ text, model_id: 'eleven_v4', language_code: 'ar' | 'fr' }`).
- Voices: `badr` → `pNCAEmZFNur1TpjR9TC0`, `ghalia` → `ugVysa6SU3kBjf7zmeSV`.
- Output `out/voice-pack/v1/<voice>/<lang>/<id>.mp3` (+ `raw/` untouched copy) and `manifest.json` `{ version, model, voice, lang, clips: { id: { text, file, chars } } }`. A clip whose manifest text is unchanged and whose file exists is skipped.
- Cost = characters × 0.08 USD / 1000; dry run prints clips, characters, USD; `--max-usd` (default 5) refuses above it.
- Post-processing with ffmpeg when present: trim silence both ends + loudness −18 LUFS; without ffmpeg the raw file is used (logged).
- Review page `out/voice-pack/v1/review.html`: one self-contained file, tabs per voice × language, each clip with play / ✓ / ✗ (saved in the browser), "Download my review" → `review.json`; section "Test sentences" plays the 15 test sentences built from pieces back to back (G2).

**Tests (fake provider):** dry run makes no provider call and prints an estimate; run writes files + manifest; second run makes 0 calls; changed text → 1 call; over `--max-usd` → exit 1, 0 calls; `--confirm-spend` without key (elevenlabs) → clear error before any call; item ids unique; review.html lists every clip id and the 15 sentences.
