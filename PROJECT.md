# PROJECT — AI-native ERP for Moroccan SMEs (working name TBD)

**Goal:** ERP usable by people who can't read (pictures, taps, photos, spoken Darija), for manufacturers, distributors and public-tender companies in Morocco.
**Design (approved 2026-11-16):** `docs/2026-11-16-ai-erp-morocco-design.md`
**Plans:** `docs/superpowers/plans/`

## Stack (decided in design §7)
- TypeScript strict everywhere; Node 24 on Ali's PC.
- DB: PostgreSQL, hosting-neutral until hosting is decided (managed Supabase vs Moroccan host).
- Apps later: Expo/React Native (phone/tablet), Next.js (office web).
- AI: Claude API (`@anthropic-ai/sdk`), default model `claude-opus-5-5`.

## Fixed rules
- Ask Ali before any spend (API credits), install outside the project, deploy, publish, delete, merge to main.
- Work on feature branches only. Never commit secrets; API keys come from the environment.
- Money = integer centimes, MAD. Official figures (rates, scores, totals) computed server-side.
- Never claim a test passed without its output.

## Current job (2026-11-17)
1. Plan 1 — gate tests (`tools/gate-tests`) → branch `feature/gate-tests`
2. Plan 2 — data core plan, written by Fable → `docs/superpowers/plans/2026-11-16-plan-2-data-core.md`

## Acceptance for this job
- `tools/gate-tests`: `npx vitest run` all green; `npx tsc --noEmit` clean.
- `npm run photo-test` without `--confirm-spend` prints an estimate and makes **no** API call.
- `npm run voice-kit` writes an `.xlsx` whose totals and Result are live formulas.
- Plan 2 written in the same format as Plan 1, covering design §6–§9 data core for phase 1a.
- Independent QA pass (Sonnet) done; findings fixed or listed.
