# Darija voice with ElevenLabs (speaking + listening) — Design

*2026-11-18. Status: Ali answered the questions (§13) the same day; French added to scope. No product code written.*
Legend: **[Ali]** = decided by Ali. **[Call]** = Fable's proposal, open to change. **[Verify]** = must be checked (test, official source or lawyer) before it is relied on.

---

## 1. Intent

Ali's words: *"integrate eleven labs API for this part. we would need also STT. Also the owner will have the right to choose between Badr or Ghalia."* Added the same day: *lowest running cost is a top goal.*

- **"This part"** = the speaker button of design §0: one tap reads a screen, a figure or an alert aloud in Darija. On tap only, never automatic (§0).
- **STT** (speech-to-text) = the owner may ask a question by voice (§6.9). Voice is never the only way in (§3): the picture menu always works.
- **Voices [Ali]:** ElevenLabs library voices **Badr** (man, `pNCAEmZFNur1TpjR9TC0`) and **Ghalia** (woman, `ugVysa6SU3kBjf7zmeSV`), chosen by ear on model `eleven_v4`.
- Local open voices (Habibi F5-TTS and others) mumble on a normal CPU, so ElevenLabs is the practical choice now. The design keeps a **seam** so another engine (local model, human recordings) can replace it without touching screens.

**The main idea of this design:** Mosaid only ever speaks a fixed list of phrases plus numbers (design §5.1). So almost all audio can be **made once, for both voices, and reused by every company for ever**. ElevenLabs is then paid a few dollars once, not per tap. Only names (a customer, a product) and voice questions cost money while the app runs.

## 2. Goals, non-goals, anti-goals

**Goals**
1. Speaker button speaks fixed phrases, amounts, quantities, dates and names in Darija, in the company's chosen voice.
2. Fixed phrases and numbers play with no network and at no running cost.
2b. **French too [Ali: "needed"]:** every phrase and number also exists in French; each user picks Darija or French for what they hear (§8b).
3. Owner picks Badr or Ghalia; it applies to the whole company.
4. Owner can ask a question by voice; what was understood is shown as pictures and confirmed by a tap.
5. Running cost per company far under the 10 USD cap; hard stop built in.
6. The ElevenLabs key never leaves the server.

**Non-goals (v1)**
- Reading free text aloud (chatter notes, document lines, PDFs). Only catalogue phrases, numbers and short names.
- Voice search, dictation, voice notes, voice commands that change data.
- Live streaming conversation, voice cloning, per-user voices.

**Anti-goals**
- A spoken amount that differs from the amount on screen.
- A voice question that runs anything without a tap on a picture.
- A screen that stops working because voice is off, offline or over budget.
- A general "text in, audio out" endpoint that anyone signed in could use to burn credits.

## 3. What was checked (2026-11-18)

**In the repo**
- API = Fastify 5, ops defined in `contract/src/ops/*`, each mapped to one fixed SQL statement in `api/src/registry/*` (a meta-test allows nothing else there). Binary routes live beside it (`api/src/files/routes.ts`, `api/src/pdf/routes.ts`). Config and secrets come from the environment (`api/src/config.ts`).
- Company settings = columns on `public.companies` + small owner ops (`company.set_invoicing_live`, guard `'owner'`) in `contract/src/ops/core.ts`.
- Web = Vite + React; the speaker belongs to the "Mosaid layer", which is **off on copied screens until Block 4** (`web/src/mosaid/layer.ts`, plan 4b L1). No service worker today. Phones later through Capacitor.
- **No AI cost log exists in the database yet.** The sector-AI spec assumes one ("tracked from the AI call log"). Voice needs it too; it must be one shared table, not two.
- `tools/gate-tests/voice-kit/tts-input-spelled.csv`: the 15 test phrases with numbers written out in Darija words, all still marked "à vérifier".
- DECISIONS: amounts spoken in dirhams, owners say "مليون"; AI cap 10 USD / month / company; ~150 human-recorded clips planned for the 5-owner test; lawyer / CNDP check approved; hosting in Morocco (Nindohost).

**ElevenLabs (official docs and price page, read today)**

| Fact | Value |
|---|---|
| TTS price, `eleven_v4` / `eleven_v3` / `eleven_multilingual_v2` | **0.08 USD per 1,000 characters**, same on every plan |
| TTS price, `eleven_v4_turbo` / `eleven_flash_v2_5` | **0.04 USD per 1,000 characters** |
| STT price, batch (`scribe_v3`, `scribe_v2`) | **0.20 USD per hour** of audio (about 0.0033 USD / minute); key-terms option +0.05 USD / hour |
| STT price, live (`scribe_v3_live`) | 0.22 USD per hour |
| Plans | Free / pay-as-you-go 0 USD (10,000 v4 characters included); **Starter 6 USD / month** (75,000 v4 characters, 30 h STT); Creator 22 USD; Pro 99 USD |
| Arabic | supported by v4, v4 turbo, flash v2.5 and Scribe. **Darija is not named anywhere** in the docs |
| TTS call | `POST /v1/text-to-speech/{voice_id}` (whole file) or `.../stream`; `output_format` e.g. `mp3_44100_64`; `apply_text_normalization` auto / on / off; `seed` exists but "determinism is not guaranteed" |
| STT call | `POST /v1/speech-to-text`, file upload, `language_code` optional, returns text + per-word `logprob` |
| Zero retention (`enable_logging=false`) | **Enterprise only** |
| Data residency (EU, India, Singapore) | **Enterprise only**; standard storage is the US |
| Default retention | history kept until deleted; deleted items stay in backups up to 30 days |
| Library voices | the voice's owner can withdraw it. A notice period of up to 2 years may apply; **with no notice period access ends at once**. The API shows `disable_at_unix` on the voice |

Not found or unclear, so **[Verify]**: whether a paid plan is required for commercial use of speech (the price page only says so for music; older terms required a paid plan); whether `eleven_v4_turbo` works on the plain TTS endpoint (the models page lists it under "Text to Dialogue"); v4 latency; whether API content on a non-Enterprise plan is used for training (an opt-out switch exists in the account); delete endpoints for history and transcripts; the notice period of Badr and of Ghalia.

**Darija STT quality:** no official figure. ElevenLabs quotes 11 % word errors for standard Arabic (FLEURS). One research paper shows an ElevenLabs Scribe row at roughly 64 % word errors on a dialect set that includes Moroccan speech (version not stated; treat as a warning, not a fact). Design §5.1 already says speech understanding is not reliable. **We must measure it ourselves** (§10 gate).

**Law 09-08 / CNDP:** a transfer of personal data abroad needs a country with sufficient protection (CNDP list) or a CNDP authorisation (article 43; request form and a 2-month answer time reported by practitioners), or one of the article 44 exceptions such as the person's express consent **[Verify with the lawyer]**. Unauthorised transfers carry penalties. Nothing found from the CNDP specifically on voice sent to an AI provider.

## 4. Approaches

| | Approach | Running cost (normal company) | Trade-off |
|---|---|---|---|
| A | **Whole sentence per tap**, cached by text + voice | about 7 USD / month, heavy use over 20 | Most natural. Every new amount is a new sentence, so the cache rarely hits. Needs network for almost every tap. Sends full sentences (name + amount together) abroad |
| B | **Pieces, made on demand**: fixed phrases from a pack, each amount generated once as a whole and shared by all companies, names per company | about 2.50 USD / month | Good sound. Amounts still need the network the first time and cost money |
| **C** | **Pieces, pre-made**: fixed phrases **and number words** made once for both voices; the app stitches any amount from them; only names go to ElevenLabs at run time | **about 0.50 USD / month** | Cheapest, works offline, instant. A stitched amount sounds a little choppier than a whole one — must pass the listening test |

**Pick: C, with B as the fallback for numbers. [Call]**
- C is the only option where cost does not grow with taps, and it is exactly the fallback design §5.1 already describes ("fixed list of phrases plus numbers", "build numbers from recorded parts").
- If stitched amounts fail the listening test (§10, gate G2), one switch (`numbers: 'stitched' | 'whole'`) turns on B: amounts generated whole on first use and shared across companies (an amount alone is not personal data).
- A is rejected: cost, offline, and it sends who-owes-what abroad for no benefit.

**Engine seam.** The server talks to an interface, not to ElevenLabs:

```
SpeechProvider
  synthesize(text, voiceKey, language) -> audio bytes + characters billed
  transcribe(audio, language)          -> text + confidence
```

Implementations: `elevenlabs` (now), `fake` (tests, local dev, no key), later `local` or `recorded` (human clips). The database and the app only know our own voice keys `badr` / `ghalia`; the mapping to ElevenLabs ids lives in one server table. A replaced voice or engine = new pack + new mapping, no screen change.

**No SDK.** Two HTTP calls with Node's built-in `fetch`; no new dependency to install or keep up to date. **[Call]**

## 5. Where calls run, and what is added

**Rule: the ElevenLabs key lives only in the API server's environment** (`ELEVENLABS_API_KEY`, optional like `FILES_MASTER_KEY`: without it voice answers "voice off" and everything else runs). Never in the web app, never in git, never in a log. The browser single-use-token option of ElevenLabs is not used.

**New server folder** `api/src/voice/`: provider interface + ElevenLabs client, the name-clip route, the listen route, budget check. Not in `api/src/registry/` (that folder is SQL-only by rule).

**Contract additions** (`contract/src/ops/voice.ts`, plus the pure speech code in `contract/src/speech/`):

| Kind | Name | Who | What |
|---|---|---|---|
| op | `voice.status` | any member, shop phone too | company voice (`badr` / `ghalia`), pack version, names on/off, listening on/off, own consent yes/no; for the owner also this month's voice spend and the cap |
| op | `company.set_voice` | owner only, no PIN | sets the voice |
| op | `company.set_voice_listening` | owner only, **fresh PIN** | turns voice questions on / off (it starts a data transfer abroad) |
| op | `voice.consent` | the signed-in user, not shop | records "I agree my voice is sent" (or withdraws it) |
| route | `POST /v1/voice/name` | any member, shop phone too | body `{ text }` (one name, 1–60 characters, no digits-only, no line breaks). Returns the clip (`audio/mpeg`), made on first use, then served from the store. Limited per minute per company |
| route | `POST /v1/voice/listen` | owner (later: roles with the assistant right), never shop | body = recorded audio, at most 15 seconds / 500 KB. Returns `{ text, confidence }`. Needs listening on + the user's consent + budget left |
| static | `/voice-pack/<version>/<voice>/…` | public files served by Caddy | the pre-made clips + `manifest.json`. Only generic words, no company data |

Why `/v1/voice/name` takes one short name and nothing else: it cannot be used as a free "read anything" service. Sentences are never sent; the app builds them from pack pieces.

Both routes follow the existing pattern: session checked before the body is read, per-IP and per-company limits, company's plan respected (**read-only company: pack and stored clips still play, nothing new is generated, no listening; blocked: nothing**).

**Database (one migration, next free number):**
- `companies.voice text NOT NULL DEFAULT 'badr' CHECK (voice IN ('badr','ghalia'))`, `companies.voice_listening boolean NOT NULL DEFAULT false`, `companies.voice_names boolean NOT NULL DEFAULT true`.
- `voice_name_clips` (company_id, voice, pack version, hash of the normalised name, characters, created, last used; the file sits under `FILES_DIR/voice/<company>/…`). Company-scoped with RLS: a name is company data.
- `voice_consents` (user, company, text version, agreed at, withdrawn at).
- **`ai_calls`** — the shared AI cost log the sector-AI spec already assumes: company, time, provider, kind (`tts` / `stt` / `vision` / `chat`), units (characters / seconds / tokens), cost in millionths of a USD, a reference, outcome. **Must be agreed with the sector-AI plan before either is built**, so there is one table and one cap.
- Prices are data with a start date (a small table or dated config), not constants in code, as design §5.4 does for rates.

## 6. Speaking (TTS)

### 6.1 What can be spoken
A **speech script** = an ordered list of pieces. The web app builds it; nothing free-form:

| Piece | Example | Source of the audio |
|---|---|---|
| `phrase` (catalogue key) | "كاينة فاكتورة ديال" | pack |
| `amount` (centimes) | 12 400 DH | pack, stitched |
| `number` + unit, `days`, `percent` | "بقاو غير" 3 | pack, stitched |
| `date` | tomorrow, 14 March | pack (day numbers + 12 months + today / tomorrow / yesterday) |
| `name` (≤ 60 characters) | Benali, Hôtel Atlas | `/v1/voice/name`, per company |

The **phrase catalogue** is one file in the repo (key, French meaning, Darija display text, Darija text-for-the-voice, status "checked by Ali"). The text-for-the-voice may differ from the display text (vowel marks, spelling that makes the engine say it right). Only rows checked by Ali go into a pack. Phrases are written so the amount comes **last** where Darija allows it; the join is then a natural pause.

### 6.2 Numbers to Darija words
A pure, tested function in `contract/src/speech/` (shared by server, web and the pack tool). Rules **[Ali, DECISIONS]**: dirhams not ryal; "مليون"; on screen numbers stay digits — only the voice gets words.
- Input: integer centimes (amounts), integers (quantities, days). Range 0 to 999 999 999 DH; outside the range the piece is skipped and the figure flashes on screen instead.
- Output: the word text **and** the list of pack clip ids, so the two can never disagree.
- Forms: 1–19 own words; 21–99 "unit و ten"; hundreds (مية، متين، تلتمية…); thousands with the three forms (ألف / ألفين / X آلاف for 3–10 / X ألف from 11); millions the same way; "درهم", "و X سنتيم".
- **Test table checked by Ali:** the 15 rows of `tts-input-spelled.csv` (still "à vérifier") plus about 200 chosen values (every form change, zeros in the middle, centimes). The function ships only when Ali has ticked the table. ElevenLabs' own number reading is switched off (`apply_text_normalization: 'off'`) so digits never reach it. **[Verify v4 accepts 'off']**

### 6.3 The pack (made once)
- About 150 phrases + about 250 number clips (0–99, the same with a leading "و", hundreds with and without "و", ألف / ألفين / آلاف / مليون forms, درهم / سنتيم, months, a few units) = **about 400 clips per voice**.
- Made by a command-line tool with the same guard as the photo test: it prints the estimate and **spends nothing without `--confirm-spend`** (Ali's OK each time). Only missing or changed clips are generated.
- Size: about 3–4 MB per voice (`mp3_44100_64`, plays everywhere including iPhone web views). Stored in the repo's deploy assets so a rebuild never pays again. **[Call]**
- Each clip is trimmed of silence at both ends and level-matched, so stitched pieces flow.
- Every clip is listened to once by Ali (a simple review page: play, ✓ / ✗). ✗ = regenerate that clip. This is the answer to "v4 does not give the same audio twice": we keep the take that was approved.
- The web app downloads the company voice's pack once into the device's Cache Storage (no service worker needed) and keeps it. New pack version = only changed clips are fetched.

### 6.4 Playing
- Tap → the app builds the script → clips from the device → played back to back (Web Audio). No server call unless there is a name it has not heard yet.
- A name: fetched once from `/v1/voice/name`, then kept on the device and on the server. While it loads the phrase and amount already play; the name is spoken as its own piece (first or last).
- **File, not streaming.** Every clip is 1–4 seconds; streaming would add moving parts and save nothing.
- The figure being spoken is highlighted on screen while it plays, so ear and eye match (§0).
- "This sounded wrong" (long-press on the speaker → thumb down): logged with the script; name clips are regenerated once, pack clips go on Ali's review list.

### 6.5 When it cannot speak
| Case | What happens |
|---|---|
| Offline | phrases, amounts, dates: **play as normal** (pack). A new name: skipped, the name blinks on screen with its picture |
| Voice budget used up | same as offline: pack plays, new names are not generated until next month |
| ElevenLabs down / voice withdrawn | same; pack keeps working for as long as we like |
| Pack not downloaded yet and offline | speaker shows a crossed-out orange icon; the big number and colours are still there |
| Key not configured | `voice.status` says off; speaker hidden |

Human-recorded clips (DECISIONS 2026-11-17) fit the same pack format: a `recorded` pack can replace or back up the ElevenLabs one with no code change.

## 7. Listening (STT)

**Used for one thing in v1: the owner's voice question (§6.9).** **[Call]** Not for search (names are stored in Latin letters, Darija transcripts come in Arabic letters — matching would be poor, and fixing it means sending the customer list abroad as key-terms), not for dictation, never for anything that writes data.

Flow:
1. Owner **holds** the microphone button (nothing records unless the button is held; 15 seconds maximum; a ring shows the time left).
2. Audio goes to `POST /v1/voice/listen` → ElevenLabs `scribe_v3`, batch (the cheapest tier; live transcription is not needed for a 5-second question).
3. The transcript is matched to the **fixed list of owner questions** by **Claude Haiku 5.5 (`claude-haiku-5-5`) [Ali]**: input = the transcript + the question list (keys, French meaning, Darija examples); output = structured JSON `{ question_key, slots: { name?, date? }, confidence }` chosen from the list only (structured outputs, effort `low`, system prompt cached). About 1,500 tokens in / 50 out ≈ **0.0002 USD per question** (0.10 / 0.50 USD per million tokens) → about 0.15 USD / company / month at normal use; logged in `ai_calls` as kind `chat`, inside the voice slice. Haiku never writes text that is spoken: answers are still built from pack pieces (cost, and spoken = shown). The transcript goes to Anthropic as a second recipient abroad (same consent screen; lawyer brief). Wired in slice 10 with the owner-assistant phase.
4. **Confirm by picture (§0):** the app shows the 1–3 closest questions as their usual picture tiles and says the first one aloud from the pack ("بغيتي تعرف شكون كيسالك؟"). The owner taps the right tile. Only that tap runs the (read-only) query.
5. Nothing close enough, low confidence, offline, over budget, listening off, no consent → **the picture question menu opens**, as if the microphone had not been used.

Rules:
- The transcript is data, never an instruction (§6.9). It can only select one of the fixed questions.
- **Audio is not kept by us.** It is held in memory, sent, and dropped. We keep for 90 days: the transcript, the tiles offered, the tile tapped, seconds, cost (to measure quality; cleaned by the existing purge job). **[Call]**
- On ElevenLabs' side zero retention is Enterprise-only, so after each answer the server **deletes the transcript there** if the API allows it **[Verify]**; backups there may hold it up to 30 days. The account's "use my data for training" switch is turned off **[Verify it covers the API]**.
- Language setting (`ar`, `ary` or automatic) and the no-key-terms choice are decided by the gate test, not guessed.
- Building real test audio: Ali records Darija business questions himself (DECISIONS 2026-11-17). Pilot owners' voices are kept for tests only with separate written consent.

## 8. The owner's voice setting

- **Stored** on the company: `companies.voice` = `badr` or `ghalia`. Our own keys, never the ElevenLabs id.
- **Who:** the owner only (`guard: 'owner'`, the same hard rule as role management — not a permission the owner can hand out). No PIN: it moves no money and is undone in one tap. **[Ali: "the owner will have the right to choose"]**
- **One voice per company, no per-user choice. [Call]** Why: Ali asked for the owner's choice; one voice is what staff recognise as "the system"; one pack per device; name clips are made once, not twice. If wanted later it is one nullable column on the membership — nothing here blocks it.
- **Where:** Paramètres → a "Voix" card: two big tiles (a man's and a woman's picture), each with a play button that plays the same sample from the pack; the chosen one carries the green tick. No reading needed. The same two tiles are shown once to the owner at first sign-in. Until then the default applies: **Badr [Ali]**.
- Changing the voice: the other pack downloads in the background; names are re-made in the new voice as they come up (a few cents).
- The same card holds the owner's switches "voice questions" (PIN) and "say names aloud", and shows this month's voice cost as a coloured bar.

## 8b. French [Ali: needed for the first pilot]

- **Same voices.** Badr and Ghalia are multilingual on `eleven_v4`, so the same two voices speak French (with a Moroccan accent, which fits). Ear test **G6** below; if one sounds wrong in French, that voice uses a second ElevenLabs French voice for French only, chosen by Ali. **[Call]**
- **Language is per user, voice is per company. [Call]** Staff differ (an office helper may prefer French, a worker Darija). Stored as `memberships.voice_language` (`ary` / `fr`, default `ary`); a two-flag tile pair (Moroccan flag / French flag) in the user's own settings, no reading needed. The owner's voice choice applies to both languages.
- **Numbers in French:** a second pure function beside the Darija one (`contract/src/speech/`), same rules (text + clip ids always agree), its own test table for Ali (G1-FR). French numbers are regular, so ~80 extra clips per voice.
- **Phrase catalogue** gets a French column ("text-for-the-voice FR"); a phrase ships in French only once Ali has checked it.
- **Pack:** one pack per voice per language → 4 packs. Adds about 1 USD once. Names are spoken in the user's language and stored per language (a name clip in French is a second clip; still cents).
- Listening stays Darija-first; Scribe's automatic language detection also takes French questions — measured in G4 with mixed recordings.

## 9. Cost

**What costs money, with the pick (C):**

| Item | When | Cost |
|---|---|---|
| Pack: about 400 clips × 2 voices, about 12,000 characters, on `eleven_v4` | once, plus small top-ups when phrases are added | **about 1 USD**; allow 5 USD with retakes |
| Names, about 15 characters each | first time a name is spoken in a company, then free for ever | 0.0012 USD per name on v4 (0.0006 on turbo / flash) |
| Voice question, about 6 seconds | each question | 0.00033 USD |
| ElevenLabs plan | monthly, **for all companies together** | Starter, 6 USD / month **[Verify it is needed for commercial use; else pay-as-you-go at 0]** |

**Per company per month:**

| Use | New names spoken | Voice questions | **Pick C** | Fallback B (amounts made whole on demand) | Rejected A (whole sentences) |
|---|---|---|---|---|---|
| Light | 50 | 10 a day | **about 0.15 USD** | about 0.80 USD | about 2.50 USD |
| Normal | 200 | 30 a day | **about 0.50 USD** | about 2.60 USD | about 7.50 USD |
| Heavy | 600 | 100 a day | **about 1.60 USD** | about 8 USD | about 22 USD (over the cap) |

Assumptions (to be replaced by measured numbers in the pilot): 26 working days; light / normal / heavy = 20 / 60 / 180 spoken amounts a day; B misses the shared store 60 % of the time; A misses 85 % at 70 characters a sentence. Names fall after the first months because customers repeat.

**Plan tier:** Starter (6 USD / month) is enough for a long time: its 75,000 characters cover about 5,000 new names a month across all companies, and its 30 hours of listening cover about 18,000 questions. Prices per character are the same on every plan, so a bigger plan buys nothing until volume passes that. No batch or off-peak discount exists at ElevenLabs.

**What saves the most, in order:**
1. **Pre-made pieces instead of sentences** (C vs A): about 15 times cheaper, and free offline.
2. **Stitched numbers** (C vs B): about 5 times cheaper again. This is the one saving that depends on a listening test.
3. **Sharing across companies**: the pack is paid once for everybody, not once per company.
4. **Names stored for ever** per company; never regenerated.
5. **Cheaper model for names** (`eleven_v4_turbo` or `eleven_flash_v2_5`, half price) if a name in that model sounds the same next to v4 phrases — worth a 5-minute ear test, but it only halves an already small line. The pack stays on v4: quality matters there and it is paid once.
6. **Listening only on a held button, 15 s cap, batch tier, no key-terms.** Listening is the smallest line either way.

**Guard against the cap**
- The 10 USD cap covers **all** AI of a company (sector-AI spec). Voice gets a **reserved slice of 2 USD** inside it **[Call — Ali to confirm]**: voice can never eat the document-reading budget, and document reading can never silence the voice.
- Before each paid call the server adds up the month in `ai_calls` (Casablanca month) and refuses when the slice is used: code `voice_budget_reached`.
- Cost is counted by us (characters or seconds × the dated price), because ElevenLabs does not document a cost field in its answers; once a month the total is compared with ElevenLabs' own usage page.
- 80 % → an orange tile for the owner (spoken from the pack). 100 % → new names and voice questions stop until the 1st; **everything in the pack keeps speaking; every screen works**. No silent switch to another engine.
- Abuse limits whatever the budget: 30 new names a minute and 300 a day per company; 6 questions a minute per user; a spending limit set on the ElevenLabs account itself as the last wall.

## 10. Privacy and legal

**What leaves Morocco with this design**
- Pack making: generic words and numbers. **No personal data.**
- Names: one bare name at a time ("Benali"), with no amount, no sentence, no company. Still personal data when it is a person's name.
- Voice questions: the owner's recorded voice and what he says. Personal data; the sensitive one.
- Never sent: full sentences, amounts tied to a name, wages, documents.

**Built in**
- Voice questions are **off by default**. The owner turns them on (PIN), and each user who uses the microphone first hears a short spoken explanation (pack clip: "your voice is sent to a company abroad to be understood; Mosaid does not keep the recording") and taps ✓ or ✗. Stored in `voice_consents`; can be withdrawn in the same place.
- "Say names aloud" can be switched off per company; and one server switch turns names or listening off for everybody the day the lawyer says so.
- Our side keeps no audio. Transcripts 90 days. Name clips until the company's data is deleted.
- Every paid call is in `ai_calls` (design §7: every AI call logged).

**For the lawyer (add to the CNDP brief already approved)**
1. ElevenLabs as a new recipient abroad (US storage by default; EU residency and zero retention only on Enterprise): authorisation or notification needed for (a) names, (b) voice recordings? Is in-app express consent enough for (b) under article 44, or is a CNDP authorisation needed first?
2. Is a voice recording used only to understand a question (no speaker recognition) treated as ordinary personal data or as biometric data by the CNDP?
3. Who is responsible: the customer company for its staff and customers, Mosaid as its processor — and the wording needed in Mosaid's customer contract.
4. ElevenLabs' data-processing terms on a non-Enterprise plan: do they apply, do they cover transfers, is API content used for training?
5. Is an Enterprise contract (zero retention, EU storage) required before real customers, or only advisable?

**For Ali to check with ElevenLabs / in the account [Verify]**
- Commercial use of generated speech inside a paid product, and of **library** voices in particular; keeping and re-serving generated clips for years.
- The notice period of Badr and of Ghalia (`disable_at_unix`); add both to "My Voices". A daily server check raises an alert if either gets an end date. The pack keeps playing regardless, which is the real protection.

**Until the lawyer answers:** speaking from the pack can go live (no personal data). Names: fine for the pilot in Ali's own company; for outside pilots wait for the answer or keep "names" off. Voice questions: test with Ali's own voice only.

## 11. Tests, acceptance checks, build order

**Gates (pass / fail, before the slice that depends on them)**

| Gate | Check | If it fails |
|---|---|---|
| G1 Numbers table | Ali ticks the ~215-row number table | fix rules; nothing ships |
| G2 Stitched amounts (**Ali's ear: passed 2026-11-18**; 5 owners still to do) | Ali, then the 5 owners of design §5.1: all repeat back 10 **stitched** amounts and 5 alerts built from pieces, in both voices | numbers switch to "whole on demand" (option B) |
| G3 Names | 30 real names (Arabic and French, people and products) spoken by v4 and by the half-price model; Ali marks each | wrong ones get a spelling-for-the-voice; cheaper model only if equal |
| G4 Listening | 100 real recorded owner questions (workshop noise, Darija + French mix): right question among the 3 tiles ≥ 90 %, wrong tile offered alone ≤ 2 % | voice questions stay off; picture menu only |
| G6 French | Ali listens to 15 French test phrases + 20 stitched amounts in both voices | a French-only replacement voice (§8b) |
| G5 Non-reader | a person who doesn't read uses speaker, voice choice and voice question without help (§0 test rule) | screen fails |

**Automatic tests**
- Number function: the whole table; text and clip ids always agree; every clip id exists in both packs.
- Catalogue: every key used in the web app exists, is "checked", and has a clip in both voices.
- Provider `fake`: no test and no local run ever calls ElevenLabs; the meta-test checks no ElevenLabs URL or key name appears outside `api/src/voice/`, and none in `web/`.
- `/v1/voice/name`: no session → 401 before the body is read; too long / line break → 400; second call for the same name makes **no** provider call; another company cannot fetch the clip; read-only company → stored clip yes, new clip no; over budget → `voice_budget_reached` and no provider call; rate limits.
- `/v1/voice/listen`: shop phone → 403; listening off or no consent → 403 with no provider call; over 15 s / 500 KB → 413; audio not written to disk; `ai_calls` row written with seconds and cost.
- Settings ops for every template role (existing `setup-ops` test pattern): only the owner changes the voice; listening switch needs a fresh PIN.
- Budget: month boundary in Casablanca time; 80 % and 100 % behaviour; two calls at once cannot both pass the last cent.
- Web: tap plays pieces in order; offline plays pack pieces and skips an unknown name; nothing plays without a tap; the build fails if the key name appears in the bundle.
- Pack tool: without `--confirm-spend` prints an estimate and makes no call (same rule as the photo test).

**Build order (small slices, each shippable)**

| # | Slice | Needs | Money |
|---|---|---|---|
| 1 | Number-to-Darija and number-to-French functions + tables for Ali (G1, G1-FR) | — | 0 |
| 2 | Phrase catalogue file (start from the 15 test phrases + the first screens' alerts), checked by Ali | — | 0 |
| 3 | Pack tool with `fake` and ElevenLabs providers; make the pack for both voices; Ali's review page; **G2, G3** | 1, 2, key in Ali's environment | about 1–5 USD once + plan |
| 4 | Migration: voice columns, `ai_calls` (agreed with sector-AI), consents, name clips; ops `voice.status`, `company.set_voice` | — | 0 |
| 5 | Web: speaker button and player from the pack (inside the Mosaid layer, Block 4), offline store; Paramètres "Voix" card + first-run picker | 3, 4 | 0 |
| 6 | `/v1/voice/name` + budget guard + limits; names in the player | 4, 5 | cents |
| 7 | Security review (Sonnet) + Fable verdict on 4–6 | | |
| 8 | G4 test set recorded and scored (offline tool, like the photo test) | Ali's recordings | under 1 USD |
| 9 | `/v1/voice/listen`, consent screen, microphone button → returns text | 8 passed (lawyer not required — Ali, §13.5) | cents |
| 10 | Wire to the owner assistant's picture confirmation | owner-assistant phase | 0 |

Slices 1–3 can start now and decide the two open technical risks (stitching, names) for a few dollars. Slices 8–10 wait for the gate and the lawyer.

## 12. Risks

- **Stitched Darija amounts may sound unnatural.** Known fallback (B), costed above.
- **A library voice can be withdrawn**, possibly at once. The pack survives; new names would need a replacement voice. Check the notice period now.
- **Darija listening may be too weak.** Then it stays off; nothing else depends on it.
- **Names in Latin letters read by an Arabic voice** may come out wrong. G3 measures it; per-name spelling fix; or names off.
- **Law:** voice abroad without a clear CNDP basis. Listening is off until the lawyer answers.
- **ElevenLabs changes price or model** (v3 → v4 happened within a year). Dated prices, model id per pack version, the seam.
- **Two specs, one cap.** `ai_calls` must be one table shared with sector-AI.

## 13. Questions only Ali can answer

**Ali's answers (2026-11-18):**
1. Badr / Ghalia were chosen by Ali alone → **G2 with the 5 owners still runs** (on stitched clips) before outside pilots.
2. 2 USD slice: "depends if 2 USD is enough". Answer: yes for the pick (heavy use ≈ 1.60 USD incl. French names). **Not** enough if numbers fall back to B (heavy ≈ 8 USD) → if G2 fails, the slice is reviewed with Ali before B is switched on. **Kept at 2 USD.**
3. Spend OK. **Ali already has an ElevenLabs Pro plan** (2026-11-18), so no Starter plan is bought; the pack (~0.63 USD of characters) and run-time use come out of Pro's included characters. **Ali creates the ElevenLabs account and puts the key in the server environment himself**; set a spending limit in the account.
4. Default voice: **Badr**.
5. "We do not store any voice data" → voice questions do **not** wait for the lawyer **[Ali]**. Note kept for the lawyer brief: the audio still passes through ElevenLabs (US), which may hold it in backups up to 30 days on a non-Enterprise plan; the in-app consent screen (§10) stays.
6. Human clips: Ali asked why. Answer given: they were the plan before ElevenLabs; the pack files are kept for ever, so a withdrawn library voice no longer threatens the pack. **Dropped for now; recorded only if G2 fails** (a human pack plugs into the same format).
7. French: **needed for the first pilot** → §8b.

*Original questions:*

1. **Was the Badr / Ghalia choice made by you alone or with the 5 owners?** The §5.1 pass mark (5 owners repeat 10 amounts and 5 alerts) still has to be run — on the stitched clips (G2).
2. **Voice inside the 10 USD cap with a 2 USD slice — OK?** (Expected real use: about 0.50 USD.)
3. **OK to spend: Starter plan 6 USD / month + about 5 USD once for the packs?** And who creates the ElevenLabs account and sets the key (it must be a company account, with a spending limit).
4. **Default voice before the owner chooses: Ghalia or Badr?**
5. **Voice questions wait for the lawyer — agreed?** And may names be spoken in outside pilots before the answer?
6. **Do you still record the ~150 human clips** as a backup pack, or drop that now?
7. **French voice output: later, or needed for the first pilot?**

## Sources (read 2026-11-18)

- ElevenLabs models: https://elevenlabs.io/docs/overview/models
- ElevenLabs API pricing: https://elevenlabs.io/pricing/api
- Create speech: https://elevenlabs.io/docs/api-reference/text-to-speech/convert · stream: https://elevenlabs.io/docs/api-reference/text-to-speech/stream
- Speech to text: https://elevenlabs.io/docs/api-reference/speech-to-text/convert
- Zero retention mode: https://elevenlabs.io/docs/resources/zero-retention-mode
- Data residency: https://elevenlabs.io/docs/overview/administration/data-residency
- Voice library and notice periods: https://elevenlabs.io/docs/product-guides/voices/voice-library
- Data use for training: https://elevenlabs.io/docs/help-center/legal/is-my-data-used-to-improve-eleven-labs-ai-models
- Arabic ASR paper with a Scribe row (tentative reading): https://arxiv.org/pdf/2504.12254
- ElevenLabs Arabic STT page (their own figures): https://elevenlabs.io/speech-to-text/arabic
- Law 09-08 transfers (practitioner summaries, not legal advice): https://upsilon-consulting.com/transfert-international-donnees-personnelles-maroc/ · https://nhimg.org/morocco-law-09-08-guide
