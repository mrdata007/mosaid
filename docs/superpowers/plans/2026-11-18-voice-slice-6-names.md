# Voice slice 6: names spoken at run time (ElevenLabs), budget guard

**Spec:** `docs/superpowers/specs/2026-11-18-voice-elevenlabs-design.md` §5 (route table, rule: key server-side only), §6.4 (playing a name), §6.5 (when it cannot speak), §9 (cost, guard against the cap), §10 (privacy), §11 (route tests). **Branch:** `feature/voice-names` in worktree `C:\dev\moussaid-voice-names` (from `feature/plan-4b-web`, which already holds voice slices 1–5: migration `0110_voice.sql`, ops `voice.*`, `web/src/voice/*`, pack in `web/public/voice-pack/v1`).

**Goal:** when a sentence holds a customer, supplier or product name, the app gets that one name as a clip from the server: made by ElevenLabs the first time (a few cents), then served from storage for ever. Nothing else ever goes to ElevenLabs. The voice slice of the budget (2 USD / company / Casablanca month) can never be passed.

## Part S: server (`api/`, `db/`, `contract/`)
**Route `POST /v1/voice/name`** (beside `api/src/files/routes.ts`, same order of checks: per-IP limit → session BEFORE the body is read → body). Body JSON `{ text: string, lang: 'ary' | 'fr' }`. Any member, shop phone included. Answer `200 audio/mpeg` (the clip bytes) or JSON error `{ code }`:
| Case | Status / code |
|---|---|
| no session | 401 before the body |
| text after trim + NFC: empty, > 60 chars, line break, digits only | 400 `invalid_input` |
| company `voice_names` off | 403 `voice_names_off` |
| clip already stored for (company, company voice, lang, pack `v1`, sha256 of normalised text) | 200 from storage, **no provider call**, `last_used_at` updated |
| read-only company plan (existing account rules) | stored clip yes; new clip 403 the existing read-only code |
| `ELEVENLABS_API_KEY` not set | 503 `voice_off` (stored clips still served) |
| month's tts+stt spend + this clip's cost > 2 000 000 micro-USD | 402 `voice_budget_reached`, no provider call |
| more than 30 new names / minute or 300 / day for the company | 429 |
| provider fails | 502 `voice_provider_error`; the cost row is reversed (cost 0, outcome `provider_error`) |
- Normalised text = `text.normalize('NFC').trim().replace(/\s+/g, ' ')`; hash = sha256 hex of `voice|lang|v1|normalised`.
- Cost = characters × 80 micro-USD (0.08 USD / 1000 chars, eleven_v4), as a dated price constant in one place.
- **No double spend under concurrency:** one db function per new clip, under a per-company advisory lock: sum this month's `ai_calls` (tts+stt), refuse over the cap, else insert the `ai_calls` row (`provider 'elevenlabs'`, `kind 'tts'`, `model 'eleven_v4'`, `unit 'characters'`, `outcome 'pending'`) and return its id; after the provider answers, a second function stores the `voice_name_clips` row and marks the call `ok` (or reverses it). Two simultaneous requests for the same new name make one provider call (the second waits on the lock and then finds the clip, or the route dedupes in memory).
- File: `<FILES_DIR>/voice/<company_id>/<hash>.mp3`; path never built from user text.
- **Provider seam** `api/src/voice/provider.ts`: `SpeechProvider.synthesize(text, voiceId, lang)`; ElevenLabs implementation = the pack tool's (`tools/gate-tests/src/voice-pack/provider.ts`: same URL, `xi-api-key`, body `{ text, model_id: 'eleven_v4', language_code }`, 3 tries on network/429/5xx, never on 4xx); `fake` used by tests and whenever `NODE_ENV=test`. Voice key → ElevenLabs id map lives only here (`badr` `pNCAEmZFNur1TpjR9TC0`, `ghalia` `ugVysa6SU3kBjf7zmeSV`).
- `config.ts`: `ELEVENLABS_API_KEY` optional (like `FILES_MASTER_KEY`); never logged.
- **`voice.status` gains `available: boolean`** (key configured) so the web hides the speaker when voice is off (§6.5); contract output updated, tests updated.
- Meta-test: the strings `elevenlabs.io` and `ELEVENLABS_API_KEY` appear nowhere in `api/src` outside `api/src/voice/` and `config.ts`, and nowhere in `web/`.

## Part W: web (`web/src/voice/`)
- `name.ts`: `fetchNameClip(text: string, lang: SpeechLang): Promise<string | null>`: POST `/v1/voice/name` with the same credentials and headers the API client sends (find them in `web/src/api/transport.ts`), returns a blob URL; keeps answers in Cache Storage `mosaid-voice-names-v1` keyed by lang + normalised text (same normalisation as the server) so a name already heard plays offline; `null` on any refusal, error or after 3 s (never throws).
- `useSpeak().speak()`: for a phrase with a `name` slot, fetch the name clip (in parallel with loading the pack) and play it in its place in the sentence; if it is `null`, play the sentence without the name (§6.5; the screen still shows the name). Today a name makes the phrase list it in `skipped`; keep `buildScript` pure and do the name in `useSpeak`.
- `voice.status.available === false` → `SpeakerButton` renders nothing, the Voix card's ▶ still works from the pack.
- Tests: a phrase with a name plays phrase-part, name blob, phrase-part… in order; a refused / slow name is left out and the rest plays; the second time the same name is not fetched again; `available: false` hides the speaker.

## Both parts
- Tests first; `npx tsc --noEmit` and the touched packages' tests pass; do not commit (the lead commits); never touch `C:\dev\moussaid`.
