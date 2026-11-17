# Plan 1 — Gate Tests (photo reading + Darija voice) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build two small tools that answer the two biggest unknowns before phase 1a is planned: (1) how accurately AI reads materials from real workshop photos, (2) whether owners who don't read understand spoken Darija amounts and alerts.

**Architecture:** One Node/TypeScript CLI package `tools/gate-tests`. The photo test reads a folder of photos + a ground-truth CSV, asks Claude (vision + structured output) what materials and quantities it sees, scores the answers against the truth, and writes a Markdown report with cost. The voice test is a kit: a phrase list, an audio-file manifest, and an Excel scoring sheet with live formulas that computes pass/fail.

**Tech Stack:** Node 22+, TypeScript (strict), `@anthropic-ai/sdk` (`client.messages.parse` + `zodOutputFormat` from `@anthropic-ai/sdk/helpers/zod`), `zod`, `csv-parse`, `exceljs`, `tsx`, Vitest.

**Spec:** `docs/2026-11-16-ai-erp-morocco-design.md` (§5.1 voice test, pass mark, fallback; §6.1 photo-reading test and tap-and-count fallback; §9 gates).

## Global Constraints

- Model: `claude-opus-5-5` by default; `--model` allows `claude-sonnet-5-5` / `claude-haiku-5-5` for comparison **only after Ali approves the extra spend**.
- No server-side model `fallbacks`: a fallback would mix two models' answers into one accuracy score. A `refusal` stop reason is recorded as a failed photo.
- Credentials via the SDK's normal resolution (`ANTHROPIC_API_KEY` or `ant auth login`). **Never write a key into any file.**
- Every real API run prints an estimated cost first and requires `--confirm-spend`; without it the tool exits after the estimate (Ali's rule: ask before spending).
- Photos and ground truth are Ali's data: stored only under `tools/gate-tests/data/`, which is git-ignored.
- Voice pass mark (spec §5.1, verbatim): "all 5 owners correctly repeat back 10 spoken amounts and 5 alerts."
- Photo pass mark **[Call — not in spec, Ali to confirm]**: ≥ 90% of materials identified AND ≥ 80% of quantities exact. Below that → phase 1a uses tap-and-count as the primary flow.
- Excel files: live formulas only, never typed-in results (Ali's global rule).

## Review Focus

1. **No materials / blurry photo** → model returns an empty list; every truth line counts as missed; no crash.
2. **Same item, different name** ("planche hêtre" vs. "beech plank") → the model answers with catalog `item_code`s only; free-text names are never compared.
3. **Different units** (truth in pieces, model in boxes) → counted as wrong quantity and reported separately as `unitMismatch`.
4. **API error / rate limit mid-run** → that photo is marked `error`, the run continues, the report shows the error count.
5. **Missing or extra file** (photo without truth, truth without photo) → listed under "Data problems" and excluded from scores.

---

### Task 1: Package scaffold + ground-truth loader + scorer

**Files:**
- Create: `tools/gate-tests/package.json`, `tools/gate-tests/tsconfig.json` (`strict: true`), `tools/gate-tests/.gitignore` (`data/`, `out/`, `node_modules/`)
- Create: `tools/gate-tests/src/photo/types.ts`, `src/photo/truth.ts`, `src/photo/score.ts`
- Create: `tools/gate-tests/data-templates/items.csv`, `data-templates/truth.csv`
- Test: `tools/gate-tests/test/photo/truth.test.ts`, `test/photo/score.test.ts`

**Interfaces — produces:**
- `interface CatalogItem { code: string; name_fr: string; unit: string }`
- `interface MaterialLine { item_code: string; quantity: number; unit: string }`
- `interface PhotoTruth { photo: string; lines: MaterialLine[] }`
- `loadCatalog(csvPath: string): CatalogItem[]` — columns `code,name_fr,unit`
- `loadTruth(csvPath: string): PhotoTruth[]` — columns `photo,item_code,quantity,unit`, grouped by `photo`
- `scorePhoto(truth: MaterialLine[], read: MaterialLine[]): PhotoScore`, `PhotoScore = { truthLines; itemsFound; qtyExact; qtyWithin10pct; unitMismatch; extraLines }` (all `number`)
- `summarize(scores: PhotoScore[]): Summary`, `Summary = { photos; itemRate; qtyExactRate; qtyWithin10Rate; unitMismatch; extraLines }` (rates 0–1 over all truth lines)

- [ ] **Step 1:** `git init` at the repo root if needed; create package files; `npm i -D typescript vitest tsx @types/node`; `npm i @anthropic-ai/sdk zod csv-parse exceljs`. Verify `npx tsc --version` prints a version.
- [ ] **Step 2: Write failing tests** (`score.test.ts`):
  - exact: truth `[{A,3,piece}]`, read same → `itemsFound 1, qtyExact 1, qtyWithin10pct 1, extraLines 0`
  - truth `{A,10,piece}`, read `{A,9,piece}` → `qtyExact 0, qtyWithin10pct 1`
  - truth `{A,1,box}`, read `{A,100,piece}` → `itemsFound 1, qtyExact 0, unitMismatch 1`
  - truth 2 lines, read `[]` → `itemsFound 0, extraLines 0`
  - truth `[{A,1}]`, read `[{A,1},{B,2}]` → `extraLines 1`
  - read lists `A` twice (`2` and `1`), truth `{A,3}` → `qtyExact 1` (summed)
  - `summarize`: 2 photos, 3 truth lines, 2 found, 1 exact → `itemRate 2/3, qtyExactRate 1/3`
  - (`truth.test.ts`) 2 rows `p1.jpg` + 1 row `p2.jpg` → 2 entries, `p1` has 2 lines; non-numeric quantity → throws `Error` naming the row number.
- [ ] **Step 3:** `npx vitest run test/photo` → FAIL (modules missing).
- [ ] **Step 4:** Implement types, loaders (`csv-parse/sync`, `columns: true`), scorer (match by `item_code`; sum duplicates before comparing).
- [ ] **Step 5:** `npx vitest run test/photo` → PASS.
- [ ] **Step 6:** Write templates with 2 clearly fake rows each (`EX-PLANK`, `EX-SCREW`).
- [ ] **Step 7:** Commit `feat(gate-tests): truth loader and photo scorer`.

### Task 2: Claude photo reader

**Files:** Create `tools/gate-tests/src/photo/reader.ts`; Test `test/photo/reader.test.ts`

**Interfaces:**
- Consumes: `CatalogItem`, `MaterialLine` (Task 1)
- Produces:
  - `type ReadResult = { ok: true; lines: MaterialLine[]; inputTokens: number; outputTokens: number } | { ok: false; reason: 'refusal' | 'parse_failed' | 'api_error'; detail: string }`
  - `readPhoto(client: Anthropic, model: string, imagePath: string, catalog: CatalogItem[]): Promise<ReadResult>`
  - `buildPrompt(catalog: CatalogItem[]): string`

- [ ] **Step 1: Write failing tests** with an injected fake client exposing `messages.parse` (no network):
  - fake returns `stop_reason 'end_turn'`, `parsed_output { lines: [{item_code:'A',quantity:3,unit:'piece'}] }`, `usage {input_tokens:1000, output_tokens:50}` → `{ok:true, …, inputTokens:1000, outputTokens:50}`
  - `stop_reason 'refusal'` → `{ok:false, reason:'refusal'}`
  - `parsed_output: null` → `reason 'parse_failed'`
  - fake throws an `Anthropic.APIError` → `reason 'api_error'`
  - `.gif` file → `reason 'api_error'`, detail contains `unsupported file type`
  - `buildPrompt` contains every catalog `code` and `unit` and the sentence `If you cannot see an item clearly, leave it out.`
- [ ] **Step 2:** `npx vitest run test/photo/reader.test.ts` → FAIL.
- [ ] **Step 3:** Implement. Request (shape from the claude-api skill's TypeScript docs): `client.messages.parse({ model, max_tokens: 16000, output_config: { format: zodOutputFormat(ReadSchema), effort: 'high' }, messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type, data } }, { type: 'text', text: buildPrompt(catalog) }] }] })`; `ReadSchema = z.object({ lines: z.array(z.object({ item_code: z.string(), quantity: z.number(), unit: z.string() })) })`. Media type: `.jpg/.jpeg` → `image/jpeg`, `.png` → `image/png`, `.webp` → `image/webp`. Check `stop_reason` before `parsed_output`.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(gate-tests): Claude photo reader with structured output`.

### Task 3: Photo test runner, cost guard, report

**Files:** Create `src/photo/run.ts` (CLI), `src/photo/report.ts`, `src/photo/cost.ts`; Modify `package.json` (script `"photo-test": "tsx src/photo/run.ts"`); Test `test/photo/report.test.ts`, `test/photo/cost.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2
- Produces:
  - CLI: `npm run photo-test -- --photos data/photos --catalog data/items.csv --truth data/truth.csv [--model claude-opus-5-5] [--limit N] [--confirm-spend]`
  - `PRICES`: `claude-opus-5-5 {in 4, out 20}`, `claude-sonnet-5-5 {in 2, out 10}`, `claude-haiku-5-5 {in 0.10, out 0.50}` (USD per million tokens; claude-api skill table cached 2026-11-03)
  - `estimateCostUSD(model: string, photoCount: number): number` — assumes 2,500 input + 400 output tokens per photo
  - `actualCostUSD(model: string, inTok: number, outTok: number): number`
  - `renderReport(args: { model: string; summary: Summary; perPhoto: { photo: string; score?: PhotoScore; error?: string }[]; dataProblems: string[]; costUSD: number }): string` — pass mark item ≥ 0.9 and qtyExact ≥ 0.8

- [ ] **Step 1: Write failing tests:**
  - `estimateCostUSD('claude-opus-5-5', 50)` → `0.9`
  - `actualCostUSD('claude-haiku-5-5', 1_000_000, 1_000_000)` → `0.6`
  - unknown model → throws
  - report with itemRate 0.95, qtyExact 0.85 → contains `PASS`; qtyExact 0.70 → contains `FAIL — use tap-and-count fallback`; 2 errored photos → contains `Errors: 2`; data problems under `## Data problems`
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Runner: load, list photos, compute data problems, print estimate; without `--confirm-spend` print `Re-run with --confirm-spend to spend about $X` and exit 0. With it: read photos one at a time, score, write `out/photo-report-<model>-<timestamp>.md` and `out/photo-raw-<model>-<timestamp>.json` (every answer, for review).
- [ ] **Step 4:** Tests → PASS. Run the CLI on the templates **without** `--confirm-spend` → prints an estimate, exits 0, makes no API call.
- [ ] **Step 5:** Commit `feat(gate-tests): photo test runner with cost guard and report`.
- [ ] **Step 6 (needs Ali):** ~50 real workshop photos + filled `items.csv` / `truth.csv` (a literate helper can fill these). **Ask Ali before the paid run**, then run with `--confirm-spend`. Record the report path in spec §10.

### Task 4: Darija voice test kit

**Files:** Create `src/voice/phrases.ts`, `src/voice/sheet.ts`, `src/voice/run.ts`, `voice-kit/README.md` (plain French instructions for running the session); Modify `package.json` (script `"voice-kit": "tsx src/voice/run.ts"`); Test `test/voice/sheet.test.ts`

**Interfaces — produces:**
- `interface Phrase { id: string; kind: 'amount' | 'alert'; french: string; darija_draft: string; expected_answer: string }`
- `PHRASES: Phrase[]` — exactly 10 amounts `A01–A10` (e.g. 450, 1 250, 12 400, 182 000, 3 500 000 MAD; one with centimes) and 5 alerts `L01–L05` (customer late paying, stock running out, invoice waiting for check, cheque due tomorrow, project losing money)
- `buildSheet(owners: number, phrases: Phrase[], outPath: string): Promise<void>`
- `out/audio/manifest.csv` columns `phrase_id,engine,file` (`engine` = `tts-<name>` or `human`)

- [ ] **Step 1: Write failing tests** (read the workbook back with `exceljs`):
  - sheet `Scores`: 15 phrase rows × 5 owner input columns
  - each phrase row's total cell has a **formula** starting `SUM(` (assert `cell.formula`, not a value)
  - per-owner total row uses `SUM` formulas
  - cell named/labelled `Result` has formula `IF(COUNTIF(<all owner cells>,1)=75,"PASS","FAIL")`
  - sheet `Phrases` lists all 15 with the text `DRAFT — check with a native Darija speaker`
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement with `exceljs`. Darija text goes only in `darija_draft`, always marked as a draft.
- [ ] **Step 4:** Tests → PASS. `npm run voice-kit` → writes `out/voice-test-sheet.xlsx` and `out/audio/manifest.csv`.
- [ ] **Step 5:** Commit `feat(gate-tests): Darija voice test kit with formula scoring sheet`.
- [ ] **Step 6 (needs Ali):** native speaker checks the Darija; audio for at least one TTS engine (licence checked first) **and** a human-recorded set (the fallback); session with 5 owners; scores entered; result recorded in spec §10.

---

## Self-review
- Coverage: §6.1 photo test → Tasks 1–3; §5.1 voice test, pass mark, fallback → Task 4; ask-before-spend → Task 3 guard; private data → git-ignored `data/`.
- The photo pass mark is a [Call] not in the spec — flagged for Ali.
