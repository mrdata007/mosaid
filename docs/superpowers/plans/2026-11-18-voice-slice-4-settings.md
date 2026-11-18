# Voice slice 4: voice settings, AI cost log, voice tables

**Spec:** `docs/superpowers/specs/2026-11-18-voice-elevenlabs-design.md` §5 (database, ops), §8 (owner setting), §8b (per-user language), §9 (cap), §10 (consents). **Branch:** `feature/voice-elevenlabs` (worktree `C:\dev\moussaid-voice`, based on main 78cc990).

**Goal:** the database and API know each company's voice and each user's language, and there is one shared AI cost log the budget check can add up. No ElevenLabs call, no web screen (slice 5), no name route (slice 6).

## Decisions (lead)
- **Migration `db/migrations/0110_voice.sql`.** Numbers 0098–0104 are taken on other branches; 0110 leaves room. Renumber at merge if needed.
- **`public.ai_calls` = the single AI spend ledger** for every AI cost (kinds `tts`, `stt`, `vision`, `chat`). `ai_proposals` stays the store of proposals; later vision/chat code also writes one `ai_calls` row per call. One table, one cap.
- **Voice share of the cap:** 2 000 000 micro-USD a month (2 USD), Casablanca calendar month; constant `VOICE_MONTHLY_CAP_MICRO_USD` in the contract.
- **Listening switch and consent ops wait for slice 9.** Their columns and table are created now so the schema is done once.

## Schema (follow existing patterns: company-scoped RLS, `app.*` functions for writes, composite FKs to memberships)
- `companies.voice text NOT NULL DEFAULT 'badr' CHECK (voice IN ('badr','ghalia'))`, `companies.voice_listening boolean NOT NULL DEFAULT false`, `companies.voice_names boolean NOT NULL DEFAULT true`.
- `memberships.voice_language text NOT NULL DEFAULT 'ary' CHECK (voice_language IN ('ary','fr'))`.
- `public.ai_calls(id, company_id, user_id null, at timestamptz default now(), provider text, kind text CHECK in (tts,stt,vision,chat), model text, units integer >= 0, unit text CHECK in (characters,seconds,tokens), cost_micro_usd bigint >= 0, ref text null, outcome text CHECK ~ '^[a-z_]{1,40}$')`. Members cannot insert directly; rows are written by server functions only. Owner can read the company's rows; others cannot.
- `public.voice_name_clips(company_id, voice, lang, pack_version, name_hash text 64 hex, characters, file_path, created_at, last_used_at; PK (company_id, voice, lang, pack_version, name_hash))`, company RLS, no member writes.
- `public.voice_consents(company_id, user_id, text_version, agreed_at, withdrawn_at null)`, FK to memberships, RLS: a user sees only their own row; written by function only.

## Ops (contract `contract/src/ops/voice.ts`, registry `api/src/registry/voice.ts`)
| Op | Who | In → Out |
|---|---|---|
| `voice.status` | any member, shop phone too | `{}` → `{ voice, language, packVersion: 'v1', names, listening, consented }` plus, **owner only**, `{ spentMicroUsd, capMicroUsd }` for the current Casablanca month (sum of `ai_calls` kinds tts+stt) |
| `company.set_voice` | owner only (`guard: 'owner'`), no PIN | `{ voice: 'badr' \| 'ghalia' }` → Ok |
| `voice.set_language` | the signed-in user for themself (not the shop phone) | `{ language: 'ary' \| 'fr' }` → Ok |

## Tests
- db: defaults (`badr`, `ary`, names on, listening off); CHECKs refuse other values; RLS: member cannot insert/update `ai_calls`, `voice_name_clips`, `voice_consents`; another company's rows are invisible; non-owner cannot read `ai_calls`; a user sees only their own consent.
- api (setup-ops pattern, every template role): only the owner can `company.set_voice`; every member can `voice.status` and `voice.set_language` for themself; spend fields present for the owner only; month sum counts only this Casablanca month and only tts+stt; shop phone cannot `voice.set_language`.
- All existing db / contract / api tests still pass; typecheck clean.

**Done when:** migration applies on a fresh DB, all tests above pass, nothing outside db/, contract/, api/ and this plan changed.
