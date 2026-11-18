# Sector AI knowledge — Phase 1 (construction document reading) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the AI a construction (BTP) knowledge pack, a pass/fail test that proves it reads construction documents correctly, and the database side that keeps every correction and the on/off switch per document type.

**Architecture:** Packs are YAML files under `knowledge/<sector>/`, read and checked by a small new package `knowledge/` (no workspace; imported by relative path like `api` imports `db/src`). A new gate test `sector-test` in `tools/gate-tests` reuses the G-tender test's shape and helpers (estimate first, `--confirm-spend`, PASS / FAIL / INCOMPLETE). Migration `0097_ai_knowledge` adds company sectors, the corrections table and the per-document-type switch. Wiring into the server `DocReader` waits for S1 (`0065`), outlined in Later phases.

**Tech Stack:** TypeScript strict, Node 24, vitest, zod 4, `yaml` (free npm package, new), `@anthropic-ai/sdk` (already in gate-tests), PostgreSQL 16.

**Spec:** `docs/superpowers/specs/2026-11-18-sector-ai-knowledge-design.md`

## Global Constraints

- Every AI output is a proposal until a person confirms it. Nothing here writes business data from an AI reading.
- No API call without `--confirm-spend`; without it the run prints an estimate and creates no client. Each real run needs Ali's OK.
- Model ladder per document type: `claude-haiku-5-5` → Mistral OCR + Haiku → `claude-sonnet-5-5` → `claude-opus-5-5`; keep the cheapest that passes. Mistral is out of this phase (code only after reading Mistral's official API docs).
- Pass marks: amounts and dates ≥ 95 % exact, other fields ≥ 90 %, any arithmetic check the pack defines must pass on the reading or be flagged; zero invented values (a field the truth leaves empty and the reading fills = invented).
- Money is integer centimes, MAD. Arithmetic checks are computed in code, never by the model.
- Packs are text a non-coder can read: YAML, French field labels, one rule per entry, every rule has a `source`.
- Corrections and company examples are company-only (RLS on `company_id`). No company data in a sector pack.
- Real test documents stay outside the repo (`C:\dev\erp-data\a-deposer\...`, as G-tender does); only templates are committed.
- Next free migration is `0097`; take it at branch cut and update the "next free" line in `docs/superpowers/plans/2026-11-18-plan-new-apps.md` and `STATUS.md`.

## Review Focus

- A scanned PDF with several pages (tender file, décompte) — must be sent whole, page order kept; a file over the size limit fails that document as `INCOMPLETE`, not the run. Test in Task 4.
- Amounts written French style (`1 234 567,89`, `DH`, `MAD`, `TTC`/`HT`) — scored after normalising to centimes; a reading in dirhams instead of centimes must score as wrong, not crash. Test in Task 3.
- A pack with a duplicate field key, a rule without `source`, or a glossary term listed twice — the loader refuses it with the file and entry named. Test in Task 1.
- A document type whose truth has a field the pack does not declare (typo in truth CSV) — run stops before spending with a clear message. Test in Task 4.
- A correction saved by a user of company A must never be readable by company B, including through the switch table. Test in Task 5.

---

### Task 1: Pack format, loader and checker

**Files:**
- Create: `knowledge/package.json` (name `@erp/knowledge`, type module, deps `yaml`, `zod`; devDeps `typescript`, `vitest`, `@types/node`; scripts `test`, `typecheck`, `check-packs`)
- Create: `knowledge/tsconfig.json` (copy `tools/gate-tests/tsconfig.json`)
- Create: `knowledge/src/schema.ts`, `knowledge/src/load.ts`, `knowledge/src/check-cli.ts`
- Create: `knowledge/commun/pack.yaml`, `knowledge/btp/pack.yaml` (empty-but-valid skeletons; content in Task 2)
- Test: `knowledge/test/load.test.ts`, fixtures in `knowledge/test/fixtures/`
- Modify: root `package.json` — add `"test:knowledge": "npm --prefix knowledge test"` and `knowledge` to `typecheck`

**Interfaces:**
- Produces:
  - `type SectorCode = 'commun' | 'btp' | 'amenagement' | 'negoce' | 'fabrication'`
  - `type FieldKind = 'text' | 'date' | 'amount_centimes' | 'percent_bp' | 'number' | 'list'`
  - `interface GlossaryTerm { term: string; meaning: string; also: string[] }`
  - `interface DocField { key: string; label_fr: string; kind: FieldKind; required: boolean }`
  - `interface DocCheck { id: string; label_fr: string; expr: string }` — `expr` is a tiny formula over field keys, e.g. `previous_total + period_total == cumulative_total` (operators `+ - * / ==`, numbers, keys only)
  - `interface DocType { code: string; label_fr: string; looks_like: string; fields: DocField[]; checks: DocCheck[]; examples: string[] }` (`examples` = file names under `knowledge/<sector>/examples/`)
  - `interface TradeRule { id: string; text_fr: string; source: string; reads: string[] }`
  - `interface Pack { sector: SectorCode; version: string; glossary: GlossaryTerm[]; doc_types: DocType[]; rules: TradeRule[]; owner_questions: { id: string; text_fr: string; query: string | null }[] }`
  - `loadPack(dir: string): Pack` — throws `PackError` (`{ file: string; entry: string; problem: string }`)
  - `loadPacksFor(root: string, sectors: SectorCode[]): Pack[]` — always includes `commun` first
  - CLI `npm --prefix knowledge run check-packs` → exit 0 and `OK <sector> v<version> (<n> doc types)` per pack, else exit 1 with each `PackError`

- [ ] **Step 1: Write failing tests** in `knowledge/test/load.test.ts`:
  - `loads a valid pack` → `loadPack(fixtures/valid)` has `sector 'btp'`, 1 doc type, 1 rule.
  - `refuses duplicate field key` → throws `PackError` with `entry` = `doc_types.decompte.fields.cumulative_total`.
  - `refuses rule without source` → `problem` contains `source`.
  - `refuses glossary term listed twice` (case- and accent-insensitive: `Décompte` vs `decompte`).
  - `refuses check expr naming an unknown field` and `refuses expr with other characters` (e.g. `process.exit()`).
  - `loadPacksFor puts commun first`.
- [ ] **Step 2: Run** `npm --prefix knowledge test` → FAIL (module not found).
- [ ] **Step 3: Implement** `schema.ts` (zod schemas for the interfaces above), `load.ts` (read `pack.yaml` with `yaml.parse`, validate, then the cross-checks: unique keys, known fields in `expr`, `expr` matches `^[a-z0-9_ +\-*/=.()]+$`), `check-cli.ts`.
- [ ] **Step 4: Run** `npm --prefix knowledge test` and `npm --prefix knowledge run typecheck` → all pass, clean.
- [ ] **Step 5: Commit** `feat(knowledge): sector pack format, loader and checker`

### Task 2: Construction pack content (first version)

**Files:**
- Modify: `knowledge/commun/pack.yaml`, `knowledge/btp/pack.yaml`
- Create: `knowledge/btp/README.md` (one page for Ali: how to read and correct the pack; which rules are "à vérifier")
- Test: `knowledge/test/btp-pack.test.ts`

**Interfaces:**
- Consumes: `loadPack`, `Pack` (Task 1).
- Produces: doc type codes used by Task 4: `avis_ao`, `reglement_consultation`, `cps`, `bordereau_prix`, `ordre_service`, `attachement`, `decompte`, `pv_reception`.

Content rules: fields for each doc type come from `docs/superpowers/plans/2026-11-18-plan-construction.md` and the Marchés part of `2026-11-18-plan-new-apps.md` (décompte lines, retenue de garantie, caution, lots, délais). Trade rules quote their source (Décret 2-22-431 article, CCAG-T 2016 article); a value the plans mark **[Verify]** goes in with `source: "à vérifier"` and is listed in the README for Ali's check. `commun` holds VAT rates, ICE (15 digits), IF, RC, CNSS, invoice mentions, French number and date formats, Darija numbers and units. Glossary in French + Darija (Arabic letters and Latin letters) for site words (e.g. *placo*, *gravette*, *béton armé*, *ferraillage*, *coffrage*).

- [ ] **Step 1: Write failing test** `btp pack has the eight doc types and passes the checker`, plus `decompte has check cumulative`: `checks` contains an expr equal to `previous_total + period_total == cumulative_total`; `every rule marked à vérifier is listed in README.md`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Write the pack and README.**
- [ ] **Step 4: Run** `npm --prefix knowledge test` and `check-packs` → pass, `OK btp v1.0.0 (8 doc types)`.
- [ ] **Step 5: Commit** `feat(knowledge): construction pack v1 (rules to check by Ali marked)`

### Task 3: Prompt builder and document scorer

**Files:**
- Create: `knowledge/src/prompt.ts`, `knowledge/src/score.ts`, `knowledge/src/expr.ts`, `knowledge/src/normalize.ts`
- Test: `knowledge/test/prompt.test.ts`, `knowledge/test/score.test.ts`

**Interfaces:**
- Consumes: `Pack`, `DocType`, `DocField` (Task 1).
- Produces:
  - `buildReadPrompt(packs: Pack[], docType: string, companyExamples: CompanyExample[]): { system: string; cacheable: string; perCall: string }` — `cacheable` = glossary + doc type + rules (sent with `cache_control`), `perCall` = company examples. `interface CompanyExample { field_key: string; read_value: string; fixed_value: string }`.
  - `normalizeValue(kind: FieldKind, raw: string | number | null): string | number | null` — amounts to integer centimes (`"1 234 567,89 DH"` → `123456789`), dates to `YYYY-MM-DD` (`12/03/2026`, `12 mars 2026`), percents to basis points, text trimmed and lower-cased without accents for comparison only.
  - `evalCheck(expr: string, values: Record<string, number | null>): 'pass' | 'fail' | 'missing'` — hand-written tokenizer + evaluator, no `eval`.
  - `scoreDocument(docType: DocType, truth: Record<string, unknown>, read: Record<string, unknown>): DocScore` where `DocScore = { moneyDateTotal: number; moneyDateOk: number; otherTotal: number; otherOk: number; invented: string[]; checks: { id: string; result: 'pass' | 'fail' | 'missing' }[] }`.
  - `summarizeDocs(scores: DocScore[]): { moneyDateRate: number; otherRate: number; invented: number; checkFails: number }` and `passesPhase1(s): boolean` with marks `0.95`, `0.90`, `invented === 0`.

- [ ] **Step 1: Write failing tests:**
  - `normalizeValue('amount_centimes', '1 234 567,89 DH') === 123456789`; `'12 000,00 MAD TTC'` → `1200000`; `1234567.89` (number) → `123456789`; `'abc'` → `null`.
  - `normalizeValue('date', '12 mars 2026') === '2026-03-12'`; `'12/03/2026'` → same.
  - `evalCheck('previous_total + period_total == cumulative_total', {previous_total: 100, period_total: 50, cumulative_total: 150}) === 'pass'`; with `cumulative_total: 151` → `'fail'`; with a `null` → `'missing'`.
  - `scoreDocument` counts a filled field whose truth is empty as `invented`; a reading in dirhams (`1234567.89` where truth is `123456789`) is **not** ok.
  - `passesPhase1` false at `moneyDateRate 0.949`, true at `0.95 / 0.90 / 0`.
  - `buildReadPrompt` puts `commun` glossary before `btp`, contains the doc type's `label_fr` and every field key, and puts company examples only in `perCall`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** the four files.
- [ ] **Step 4: Run** `npm --prefix knowledge test` → pass.
- [ ] **Step 5: Commit** `feat(knowledge): read prompt, value normalising and document scoring`

### Task 4: `sector-test` gate test (construction)

*Amended at pre-flight: branch `feature/g-tender` (with `feature/g-doc`) is merged into this branch. `src/doc/` and `src/tender/` belong to those tests and are not changed. This task gets its own folder and reuses their cost and PDF helpers.*

**Files:**
- Create: `tools/gate-tests/src/sector/reader.ts`, `src/sector/truth.ts`, `src/sector/report.ts`, `src/sector/run.ts`
- Modify: `tools/gate-tests/package.json` — script `"sector-test": "tsx src/sector/run.ts"`; tsconfig include if `../../knowledge/src` needs it
- Create: `tools/gate-tests/data-templates/sector-truth.csv` (columns `file,doc_type,group,field_key,value`; one row per field; `group` = `printed` | `handwritten` — handwritten and Darija documents are scored and given a verdict separately, so a weak handwritten result never blocks printed ones)
- Test: `tools/gate-tests/test/sector/*.test.ts`

**Interfaces:**
- Consumes: `loadPacksFor`, `buildReadPrompt`, `scoreDocument`, `summarizeDocs`, `passesPhase1` via relative import of `knowledge/src/*.js`; from `src/doc/cost.ts`: `LADDER`, `PRICES`, `callCostUSD`, `estimateDoc`, `worstCaseCallUSD`, `targetSize`, `formatUSD`, `MAX_OUTPUT_TOKENS`; from `src/tender/pdf.ts`: `PdfTool`, `pythonPdfTool` (PDF pages rendered to JPEG, first `--max-pages`); the `RunDeps` injection pattern of `src/tender/run.ts`.
- Produces: CLI `npm run sector-test -- --sector btp [--set <dir>] [--models a,b,c] [--max-pages 20] [--limit N] [--confirm-spend] [--max-usd 10]`. Set from `--set`, else env `MOSAID_SECTOR_SET`, else `C:\dev\erp-data\a-deposer\sector-<sector>`; layout `<set>/<files>` + `<set>/truth.csv`; files read in place, nothing copied into the repo. Ladder Haiku → Sonnet → Opus, stop at the first model that passes **per doc type**, never let the worst case of the next call go over `--max-usd`. Report `out/sector-test-<sector>-<time>.md` and `.json`: per doc type and group rates, invented field keys (no values), failed checks, tokens and cost per document, verdict `PASS` / `FAIL` / `INCOMPLETE`; **no document content** in the report.

Reader: same structure as `src/tender/reader.ts` (never throws, strict JSON answer validated by a zod schema built from the doc type's fields, all values as strings or null), pages as JPEG `image` blocks; `cacheable` part sent with `cache_control: { type: 'ephemeral' }`.

- [ ] **Step 1: Write failing tests** (fake client through `RunDeps`, no network):
  - `no --confirm-spend → prints estimate, creates no client, exit 0`.
  - `truth names a field the pack does not declare → exit 1 before any client, message names file and field`.
  - `a file the PDF tool cannot open is INCOMPLETE, others still run`.
  - `budget cap stops before a call whose worst case passes --max-usd`.
  - `report verdict PASS when all docs meet the marks, FAIL otherwise, INCOMPLETE when any doc errored or --limit used`.
  - `reader builds the schema from the doc type fields` (schema keys equal field keys).
  - `printed and handwritten groups get separate verdicts` (printed PASS + handwritten FAIL → report shows both; exit code reflects printed only).
- [ ] **Step 2: Run** `npm --prefix tools/gate-tests test` → new tests FAIL.
- [ ] **Step 3: Implement** the four files and the cost helpers.
- [ ] **Step 4: Run** `npm --prefix tools/gate-tests test` and `typecheck` → all pass (old 62 + new).
- [ ] **Step 5: Commit** `feat(gate-tests): sector-test for sector packs (construction first)`
- [ ] **Step 6 (Ali):** when Ali has put redacted construction documents and their filled `truth.csv` in `C:\dev\erp-data\a-deposer\sector-btp`, run without `--confirm-spend`, show him the estimate, and run the ladder (`haiku` first) only after his OK. Record results in `STATUS.md` and the chosen model per doc type in `knowledge/btp/pack.yaml` (`model:` per doc type, added to the schema in this step with a test).

### Task 5: Migration `0097_ai_knowledge` (sectors, corrections, switches)

**Files:**
- Create: `db/migrations/0097_ai_knowledge.sql`
- Test: `db/test/ai-knowledge.test.ts`
- Modify: `db/src/permissions.ts` only if a new permission is needed (see below); `docs/superpowers/plans/2026-11-18-plan-new-apps.md` and `STATUS.md` next-free line → `0098`

**Interfaces:**
- Produces (SQL):
  - `public.company_sectors (company_id uuid FK, sector text CHECK in ('btp','amenagement','negoce','fabrication'), PRIMARY KEY (company_id, sector))`
  - `public.ai_doc_switches (company_id, sector, doc_type text, enabled boolean NOT NULL DEFAULT false, model text, pack_version text, set_by uuid, set_at timestamptz, PRIMARY KEY (company_id, doc_type))`
  - `public.ai_corrections (id uuid PK, company_id, sector, doc_type, source_ref text NOT NULL, field_key text NOT NULL, read_value text, fixed_value text, pack_version text NOT NULL, fixed_by uuid NOT NULL, fixed_at timestamptz NOT NULL DEFAULT now())` — `source_ref` is free text until `0065` exists (then the inbox item id).
  - `app.save_ai_correction(doc_type, source_ref, field_key, read_value, fixed_value, pack_version) RETURNS uuid` — any user who can confirm the document; company and user from the session.
  - `app.delete_ai_corrections(ids uuid[])` — owner only.
  - `app.set_ai_doc_switch(company_id, doc_type, enabled, model, pack_version)` — **not** granted to `app_user`; called from a CLI (`api/src/cli/set-ai-switch.ts`, same style as `set-plan.ts`) because Ali flips switches, not the company.
  - `app.recent_ai_corrections(doc_type, limit int) RETURNS SETOF` — own company only; order: same `source_ref` supplier/customer first is phase 2, here newest first.
  - RLS on all three tables by `company_id = app.current_company_id()`.

- [ ] **Step 1: Write failing tests** in `db/test/ai-knowledge.test.ts` (two companies, as in `bill-without-file.test.ts`):
  - `user saves a correction and reads it back`.
  - `company B cannot read A's corrections, sectors or switches` (select returns 0 rows; `recent_ai_corrections` from B returns none of A's).
  - `non-owner cannot delete corrections` → error; `owner deletes` → gone.
  - `app_user cannot call set_ai_doc_switch` → permission denied.
  - `switch defaults to off`.
- [ ] **Step 2: Run** `npm --prefix db test -- ai-knowledge` → FAIL.
- [ ] **Step 3: Write the migration** and the CLI.
- [ ] **Step 4: Run** the full `npm --prefix db test` and `npm --prefix api run typecheck` → all green.
- [ ] **Step 5: Commit** `feat(db): 0097 ai_knowledge — company sectors, corrections, per-doc AI switch`
- [ ] **Step 6:** Sonnet security read (company isolation, owner-only delete). REVIEW STOP: AI path + company data.

---

## Later phases (outline, own plans when their turn comes)

- **Phase 1b — wire into S1 `DocReader`** (after `0065` is built): `DocReader` loads `loadPacksFor(company sectors)`, skips a document type whose switch is off (no AI call, manual entry), logs `pack_version` + model + cost per call, and the ✗-and-fix screen calls `app.save_ai_correction`. Budget guard: 80 % warning to the owner, stop at 100 % of 10 USD / month / company.
- **Phase 2 — use corrections:** `recent_ai_corrections` ordered by same doc type → same supplier/customer → same field; up to N in `perCall`; product nicknames copied into the item's other names. Waits for the lawyer/CNDP answer on sending fixes to the provider.
- **Phase 3 — owner advice (BTP):** owner questions → read-only queries (built per question) → plain-words answer with rule and source; owner-only for costs and margins; "I don't know" when no data.
- **Phase 4 — sector library:** passages table with source, Postgres full-text search, quoted in answers; pgvector only if tests show misses.
- **Next sectors:** aménagement (shares `btp` where documents overlap), then négoce and fabrication, each with its own pack, truth set and `sector-test` run.
