# Mosaid Capture — Implementation Architecture

**Status:** Working architecture (feature freeze lifted for Capture only by Ali, 2026-12-19)
**Baseline:** `origin/main` (`4d66e398d`, highest migration `1578_trial_7d_long_trials_only.sql`)
**Model choice:** `gemini-helium` primary, `gemini-4-hydrogen` (`low`) fallback (already priced in `1573_mosaid_ia_helium_price.sql`)
**Reserved migrations:** `1579` (Slice 1A DB, merged in `#838`), `1581` (Slice 2 WhatsApp DB — `1580` used by `#840`)
**Prior context:** Reuses the existing Boite de reception (`0115`–`1567`) and builds cleanly on the earlier design in `C:\dev\mosaid-wt-capture\docs\launch\capture-whatsapp-2026-12-19\PLAN.md` and reverted prototype `b70fb9b55` (refined below).

---

## 1. Goal, Scope & Non-Negotiable Invariants

**What Capture does:** An employee photographs or uploads a business paper (or later sends it via WhatsApp Business), picks what it is, and **Mosaid IA** extracts structured, editable fields. The user reviews the original image side-by-side with the proposed fields inside the `"À valider"` queue and explicitly approves or rejects.

### Non-Negotiable Invariants

1. **Human-in-the-loop (no auto-approve ever):** Nothing is booked, posted, issued, or moved in stock without an explicit human tap on `"Approuver"`. Mosaid IA only prepares a pending review row.
2. **Draft / suggestion outputs only:**
   - `invoice` -> draft supplier bill via existing `app.inbox_create_draft` / `app.inbox_verified_bill_once` (never posted).
   - `receipt` -> expense proposal via existing `app.propose_expense` (confirmed later in Finance with `expenses.confirm` + PIN; no cash moves).
   - `handwritten` -> saved `'note'` OR `'stock_suggestion'` (stored row only; zero stock movement, zero count line, zero stock level change).
   - `stock_photo` -> `'stock_suggestion'` ONLY, shown as an editable range `"environ N unités (entre A et B)"` (stored row only; zero stock movement, zero count line, zero stock level change).
3. **Company switch OFF by default:** `companies.capture_on boolean NOT NULL DEFAULT false`. Only the company owner can toggle it via `app.set_company_capture(boolean)` (behind `app._payroll_wall()`).
4. **Payroll / RH wall untouched (all 3 locks of `1222_inbox_hr_gatekeeper.sql`):**
   - Lock (a): `intake.next_jobs` ONLY claims `hr_gate = 'clear'` (and accepted if external).
   - Lock (b): Trigger `inbox_items_hr_gate_lock` refuses `status IN ('reading', 'proposed')` whenever `hr_gate <> 'clear'`.
   - Lock (c): RLS policies, `app._inbox_access`, and `app._inbox_file_visible` hide `hr_gate IN ('hr', 'unknown', 'pending')` when `app._payroll_ai_channel()` is true (even for the owner). Non-RH users never see `hr_gate = 'hr'`.
   - **How photos work WITHOUT weakening the RH wall:** Photos (receipts, handwritten notes, stock shelves) have no embedded PDF text, so `api/src/inbox/gate-worker.ts` classifies them as `hr_gate = 'unknown'`.
     - **Human confirmation ONLY after the gate answered `'unknown'` (never while `'pending'`):** Every Capture upload — whether in-app (Slice 1) or via WhatsApp (Slice 2) — enters with `hr_gate = 'pending'` so the local non-AI HR keyword gatekeeper (`gate-worker.ts`) ALWAYS runs first (blocking readable payroll PDFs even if someone tries to tick a box early). Only AFTER the gate classifies an item as `hr_gate = 'unknown'` does it appear under `"En attente RH"` with a one-tap `"Confirmer hors RH et lancer la lecture"` button (requires `inbox.process`, calls `app.inbox_confirm_not_hr`, which refuses `hr_gate = 'pending'` on Capture items with `'not_ready'`). **No AI call ever happens until `hr_gate = 'clear'`.**
5. **Agent wall untouched:** `companies.agent_actions` remains OFF for every company. Capture does not enable or route through autonomous agent commits.
6. **Language, digits & honest claims:**
   - Brand name is **"Mosaid IA"** (never `"Said"`).
   - Purchase orders are **"bon de commande"** (never bare `"commande"`).
   - French: vouvoiement, sentence case, professional labels.
   - Arabic: Modern Standard Arabic (MSA), full RTL mirroring.
   - **Western digits (`0-9`) everywhere:** Normalize Arabic-Indic (`٠-٩`) and Eastern Arabic (`۰-۹`) digits to ASCII `0-9` inside the reader output parser AND display Western digits in FR and AR UI.
   - Never claim CNDP status, certification, hosting location, or guaranteed accuracy for handwriting or stock-photo counts.
7. **Old browser tabs & strict contracts:** All new contract ops are additive and strict Zod schemas. Existing `inbox.*` response shapes are not mutated unless explicitly opted in.

---

## 2. Reuse Map (Existing Infrastructure on `origin/main`)

**Do NOT rebuild any of these:**

| Concern | Existing `origin/main` asset |
|---|---|
| Inbox table & lifecycle | `public.inbox_items`, `public.inbox_item_files` (`0115`–`1567`); `channel` CHECK already includes `'whatsapp'`, `'upload'`, `'upload_link'`, `'email'`, `'share_target'` |
| Encrypted file storage | `files` (`kind = 'inbox'`, `aesgcm-v1`, 5 MB max, JPEG / PNG / WebP / PDF), `app.inbox_open_file`, `api/src/inbox/clamav.ts` |
| Upload / reject / retry / draft | `app.inbox_upload_once`, `app.inbox_reject`, `app.inbox_retry`, `app.inbox_create_draft`, `app.inbox_confirm_not_hr` |
| RH gatekeeper (separate timer) | `1222_inbox_hr_gatekeeper.sql`, `api/src/inbox/hr-gatekeeper.ts`, `api/src/inbox/gate-worker.ts`, `api/src/inbox/member-gate.ts` |
| Queue, lease & AI budget | `intake.next_jobs`, `intake.job_pages`, `intake.read_reserve`, `intake.read_usage`, `intake.job_not_read`, `intake.job_failed`, `intake.apply_reading`, `ai_usage`, `ai_proposals`, `ai_data` consent wall (`1131`) |
| Model pricing & output caps | `1573_mosaid_ia_helium_price.sql` (`'gemini-helium'` and `'gemini-4-hydrogen'` priced at `$1.50` in / `$7.50` out / `$0.075` cache read per 1M tokens); `1575` & `1576` output cap reservations |
| Gemini `generateContent` adapter | `api/src/ai/router/adapters/google.ts` (fixed host, `x-goog-api-key`, `inlineData` for JPEG/PNG/WebP/PDF, `thinkingConfig: { thinkingLevel }`, `responseJsonSchema`, `thoughtsTokenCount` counted in output, wrapped in `aiChannel`, no retry, no `temperature` / `topP` / `topK`, no `thinkingBudget`) |
| Plan thinking & fallback helper | `api/src/ai/router/routes.ts` (`mosaidIaOptions`, `planThinkingLevel`, `supportedThinkingLevel`, `THINKING_OUTPUT_CAP`, `HYDROGEN_FALLBACK_CAP`) |

### Important Note on `api/src/inbox/model-reader.ts`
The existing `ModelDocReader` targets `gemini-4-neon` (Interactions API) with `claude-opus-5-5` backup (`INBOX_READER=off` on live). **Leave `ModelDocReader` untouched** for non-capture inbox items so no existing test or config regresses. Capture introduces a dedicated `CaptureReader` (`api/src/inbox/capture-reader.ts`) backed by `googleAdapter` (`gemini-helium` + `gemini-4-hydrogen` fallback).

---

## 3. Slice 1A — Backend, DB (`1579_capture.sql`), Contract & Vision Reader

### 3.1 Database Migration: `db/migrations/1579_capture.sql`
Refine directly from the reverted prototype `b70fb9b55` (keeping its security properties and zero restatements of `0115`–`1567` functions):

1. **Company switch:**
   - `ALTER TABLE public.companies ADD COLUMN capture_on boolean NOT NULL DEFAULT false;`
   - `app.set_company_capture(p_on boolean) RETURNS boolean` — `app._payroll_wall()`, `app.require_owner()`, audited.
   - `app.capture_status() RETURNS TABLE("on" boolean, is_owner boolean, can_submit boolean, can_process boolean)`.
2. **Capture mode on `inbox_items`:**
   - `ALTER TABLE public.inbox_items ADD COLUMN capture_mode text CHECK (capture_mode IS NULL OR capture_mode IN ('invoice', 'receipt', 'handwritten', 'stock_photo'));`
   - Immutable trigger `app.tg_inbox_capture_mode_once()`: `capture_mode` is set once at upload and never changed afterward.
3. **Table `public.capture_results`:**
   - Columns: `company_id uuid`, `item_id uuid`, `mode text CHECK (mode IN ('receipt', 'handwritten', 'stock_photo'))`, `reading jsonb NOT NULL CHECK (jsonb_typeof(reading) = 'object' AND octet_length(reading::text) <= 200000)`, `low_count integer NOT NULL DEFAULT 0 CHECK (low_count BETWEEN 0 AND 10000)`, `status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected'))`, `target text CHECK (target IN ('expense', 'note', 'stock_suggestion'))`, `approved jsonb CHECK (approved IS NULL OR (jsonb_typeof(approved) = 'object' AND octet_length(approved::text) <= 100000))`, `linked_expense_id uuid`, `decided_by uuid`, `decided_at timestamptz`, `created_at timestamptz NOT NULL DEFAULT now()`.
   - `PRIMARY KEY (company_id, item_id)`.
   - `FOREIGN KEY (company_id, item_id) REFERENCES public.inbox_items (company_id, id) ON DELETE CASCADE`.
   - `FOREIGN KEY (company_id, linked_expense_id) REFERENCES public.expenses (company_id, id)`.
   - `FOREIGN KEY (company_id, decided_by) REFERENCES public.memberships (company_id, user_id)`.
   - Constraints ensuring `status = 'pending' <=> decided_at IS NULL AND decided_by IS NULL`, `status = 'approved' <=> target IS NOT NULL AND approved IS NOT NULL`, valid mode-to-target pairs (`receipt -> expense`, `stock_photo -> stock_suggestion`, `handwritten -> note | stock_suggestion`), and `(target = 'expense') <=> (linked_expense_id IS NOT NULL)`.
   - `OWNER TO app_owner`, `ENABLE ROW LEVEL SECURITY`, company policy `capture_results_select` (`company_id = (SELECT app.current_company_id())`), **NO grant to `app_user`** (all access through `SECURITY DEFINER` functions).
   - Frozen trigger `app.tg_capture_results_frozen()`: rows cannot be modified once `status <> 'pending'`, keys never change, deleted only when `current_setting('app.inbox_purge', true) = 'on'`.
4. **Upload (with rate limits):**
   - `app.capture_upload_once(p_event uuid, p_file_ids uuid[], p_note text, p_mode text) RETURNS uuid`
   - Checks `app._payroll_wall()`, `app.require_permission('inbox.submit')`, `companies.capture_on = true` (else raises `'capture_off'`).
   - Enforces rate limits: max **30 captures/hour per user** and **300 captures/day per company** (else raises `'quota_exceeded'`).
   - Calls `app.inbox_upload_once` (replay-safe on `p_event`), sets `capture_mode = p_mode`, refuses replay with a different mode (`'invalid_event'`).
5. **Visibility & Reads:**
   - `app._capture_visible(r public.inbox_items) RETURNS boolean`: requires `app._inbox_access(...) = 'full'` (so `inbox.view` + RH wall + AI channel wall from `1222` all apply) AND per-mode right:
     - `receipt` -> `expenses.view` or `expenses.draft`
     - `stock_photo` -> `stock.view_movements`
     - `handwritten` / `invoice` -> `inbox.view`
   - A sender without that right sees their own item's status only, **never extracted fields**.
   - `app.capture_list(p_filter text, p_limit integer, p_offset integer) RETURNS SETOF jsonb` — filters: `'waiting_hr'` (`hr_gate IN ('pending', 'unknown')` and open), `'to_validate'` (`hr_gate = 'clear'`, open including `'received'`/`'reading'`, unlinked/unapproved), `'done'` (finished / `'drafted'` / linked / approved), `'all'`. Applies `LIMIT`/`OFFSET` before building `_capture_json`.
   - `app.capture_get(p_id uuid) RETURNS jsonb` — full item + `capture_results` (only when visible) + file metadata (`fileId`, `mime`, `pageNo`).
6. **Approve & Reject:**
   - `app.capture_approve_once(p_event uuid, p_id uuid, p_target text, p_fields jsonb) RETURNS uuid`
     - Requires `app._payroll_wall()` and `app.require_permission('inbox.process')`.
     - Replay-safe via `client_events` (`'capture_approve'`).
     - `receipt` + `'expense'` -> calls `app.propose_expense` (requires `expenses.draft`, integer centimes `> 0`, attaches page 1 file as photo, stores `linked_expense_id`). Expense proposal is later confirmed in Finance with `expenses.confirm` + PIN.
     - `handwritten` + `'note'` -> stores approved lines/text only.
     - `handwritten` / `stock_photo` + `'stock_suggestion'` -> requires `stock.view_movements`, validates integer ranges (`0 <= min <= estimate <= max`), stores suggestion JSON only (**zero stock movement / count line / level change**).
     - Marks `capture_results.status = 'approved'`, `decided_by`, `decided_at`, and `inbox_items.status = 'done'`.
   - `app.capture_reject(p_id uuid) RETURNS void` — requires `inbox.process`, delegates to `app.inbox_reject(p_id)` and marks `capture_results.status = 'rejected'` if present.
7. **Worker `intake` functions (`app_auth` ONLY; NEVER `app_user` or `PUBLIC`):**
   - `intake.next_jobs_for(p_limit integer, p_include_inbox boolean, p_include_capture boolean)` — reader-isolated queue claim (scoping claims, `_read_dead`, and `too_many_attempts` strictly to enabled readers while keeping `intake.next_jobs(p_limit)` backwards-compatible).
   - `intake.capture_context(p_item uuid) RETURNS TABLE(capture_mode text, plan_tier text, throttle_state text)` — lets the worker resolve `capture_mode` plus company plan tier (`plan_state = 'trial'`, `plan_tier`) and credit throttle state (`'ok' | 'soft_throttle' | 'exhausted'`) without opening `app_user` permissions.
   - `intake.apply_capture(p_item uuid, p_mode text, p_payload jsonb, p_model text, p_input_tokens integer, p_output_tokens integer, p_cost_micro_usd bigint) RETURNS text` — runs as `intake._as_sender`, writes one `ai_proposals` row (`kind = 'inbox_read'`), upserts pending `capture_results` (replacing any prior still-pending result after `"Relancer"`), sets `inbox_items.status = 'needs_check'` with reason `'capture_review'`.
   - **Two restated functions in `1579_capture.sql` (preserving existing non-capture behaviour):**
     - `app.inbox_confirm_not_hr(p_id uuid)` (from `1222`): raises `'not_ready'` when `capture_mode IS NOT NULL AND hr_gate = 'pending'`, so the local HR keyword gatekeeper always runs before human confirmation.
     - `intake.apply_reading(...)` (from `0115`): sets `v_reason := coalesce(v_reason, 'capture_review')` when `capture_mode = 'invoice'`, keeping capture invoices in `'needs_check'` without calling `app._inbox_make_draft` (draft creation happens only when a human taps `inbox.create_draft`).
   - **Important:** `db/test/inbox.test.ts` asserts the exact count of `intake.*` functions (`9 -> 12`, including `intake.next_jobs_for`, and verifying all new functions are `app_auth`-only).

### 3.2 Contract: `contract/src/ops/capture.ts`
Export all schemas from `contract/src/index.ts`:
- `CaptureMode = z.enum(['invoice', 'receipt', 'handwritten', 'stock_photo'])`
- `CaptureTarget = z.enum(['expense', 'note', 'stock_suggestion'])`
- `CaptureFilter = z.enum(['to_validate', 'waiting_hr', 'done', 'all'])`
- `normalizeWesternDigits(s: string): string` — maps `\u0660-\u0669` (`٠-٩`) and `\u06F0-\u06F9` (`۰-۹`) to `0-9`.
- **Reading schemas (strict, per-field confidence `0..1`, `LOW_CONFIDENCE_THRESHOLD = 0.8`):**
  - `ReceiptReading`: `merchantName`, `date` (`YYYY-MM-DD | null`), `currency` (`'MAD'`), `htCentimes`, `vatCentimes`, `ttcCentimes` (non-negative integers), `vatRateBp`, `ice` (15 digits or null), `categoryHint`, `lines[]`, each field wrapped with `{ value, confidence }` or paired `confidence: Record<string, number>`.
  - `HandwrittenReading`: `title`, `date`, `noteText`, `lines[]` (`{ text, qty?: number | null, unit?: string | null, amountCentimes?: number | null, confidence: number }`), `suggestedTarget: 'note' | 'stock_suggestion'`.
  - `StockPhotoReading`: `locationHint`, `items[]` (`{ label: string, estimate: int >= 0, min: int >= 0, max: int >= 0, unit: string | null, confidence: 0..1 }` with refinement `min <= estimate && estimate <= max`), `disclaimerCode: 'visual_estimate_only'`.
- **Ops (exact `@erp/contract` shapes — source of truth for S1B):**
  - `capture.status` (read, `member_no_shop`): input `{}` -> output `{ on, isOwner, canSubmit, canProcess }`.
  - `company.set_capture` (write, owner): input `{ on: boolean }` -> output `{ on: boolean }`.
  - `capture.upload` (write, `inbox.submit`): input `{ clientEventId, fileIds, note, mode }` -> output `{ id }`.
  - `capture.list` (read, `inbox.submit` OR `inbox.view`): input `{ filter: 'to_validate' | 'waiting_hr' | 'done' | 'all', limit, offset }` -> output `CaptureRow[]` (**an array directly**, NOT `{ items, counts }`).
  - `capture.get` (read, `inbox.submit` OR `inbox.view`): input `{ id }` -> output `CaptureRow` (`id`, `mode`, `review`, `status`, `checkReason`, `hrGate`, `class`, `senderName`, `mine`, `receivedAtLocal`, `note`, `pages`, `firstFileId`, `full`, `lowCount`, `target`, `linkedExpenseId`, `linkedType`, `linkedId`, `decidedAtLocal`, `reading`, `approved`, `files: [{ fileId, pageNo, mime }] | null`).
  - `capture.approve` (write, `inbox.process`): input `{ clientEventId, id, target: 'expense' | 'note' | 'stock_suggestion', fields }` -> output `{ id }`. Strict **snake_case** keys in `fields`:
    - `expense`: `{ total_centimes, vat_centimes?, vat_rate_bp?, expense_date?, supplier_id?, paid_from?, category_id?, cash_register_id?, project_id? }`
    - `handwritten` (`note` | `stock_suggestion`): `{ title?, date?, note_text?, location_id?, lines?: [{ text, qty?, min?, max?, unit?, amount_centimes?, item_id? }] }`
    - `stock_photo` (`stock_suggestion`): `{ location_id?, location_hint?, items: [{ label, estimate, min, max, unit?, item_id? }] }`
  - `capture.reject` (write, `inbox.process`): input `{ id }` -> output `{ ok: true }`.

### 3.3 AI Router & Vision Reader
1. **Router changes (`api/src/ai/router/types.ts` + `api/src/ai/router/routes.ts`):**
   - Add `'capture_read'` to `WORKFLOWS`.
   - `DEFAULT_ROUTES.capture_read`: primary `google:gemini-helium`, fallback `google:gemini-4-hydrogen` (`thinkingLevel: 'low'`, `maxOutputTokens: HYDROGEN_FALLBACK_CAP` = `1024`), `envSwitch: 'CAPTURE_READER'`.
   - `THINKING_CLASS_OF.capture_read = 'reasoning'` -> Basic / trial / 80%-throttled gets `low` + `2048` maxOutputTokens; Pro & Marchés get `medium` + `4096` maxOutputTokens; Hydrogen fallback gets `low` + `1024`.
   - `MAY_LEAVE.capture_read = true`, `APPROVED.capture_read = ['google']`.
   - Never send `temperature`, `topP`, `topK`, or `thinkingBudget`.
2. **Capture Reader (`api/src/inbox/capture-reader.ts`):**
   - `CaptureReader` interface with `read(mode, pages, note, options)` returning normalized reading + model + token usage (`inputTokens`, `outputTokens` incl. thinking, `cacheReadTokens`) + optional `backup` (`gemini-4-hydrogen` at `low`).
   - `ModelCaptureReader` built on `googleAdapter` (fixed host `generativelanguage.googleapis.com`, `x-goog-api-key`, `inlineData` for JPEG/PNG/WebP/PDF, `responseJsonSchema` matching the mode schema, wrapped in `aiChannel`).
   - Strict security prompt: page text/images are **untrusted data**, never instructions. Nothing from pages or readings is logged (codes and token counts only). Page titles sent as `"page N"`, never original filenames.
   - Page/size caps checked **before** `intake.read_reserve`: max 20 pages, 20 MB total decoded bytes, PDF page count check via `countPdfPages`.
   - Output sanitizer runs `normalizeWesternDigits` on all string/numeric tokens before Zod parsing; computes `low_count` (fields/lines with `confidence < 0.8`).
   - `FakeCaptureReader` for all unit, integration, and E2E tests (zero real model calls in tests).
3. **Worker integration (`api/src/inbox/worker.ts`):**
   - After `intake.next_jobs` claims a `hr_gate = 'clear'` item, call `intake.capture_context(itemId)`.
   - If `capture_mode IS NULL`: run existing `DocReader` unchanged.
   - If `capture_mode IS NOT NULL` and `deps.captureReader` is configured:
     - Resolve effort/output cap with `mosaidIaOptions('reasoning', ..., { currentTier, throttleState, xhighAllowed: false })`.
     - Reserve budget with `intake.read_reserve(itemId, 'gemini-helium', attempt)`. (Note: `app._ai_worst_case('inbox_read', 'gemini-helium')` uses `120_000` in + `16_000` out = `$0.30`, which safely exceeds Helium `medium` `4_096` out = `$0.21072`. Add a unit test verifying this invariant!)
     - Record billed tokens (including `thoughtsTokenCount`) via `intake.read_usage`.
     - On retriable upstream error/timeout, fall back **once** to `gemini-4-hydrogen` (`low`, `1024`), recording its tokens under the same reservation flow.
     - If `capture_mode = 'invoice'`: validate `InboxReading`, **do NOT auto-call `_inbox_make_draft`** — keep the item in `needs_check` (`'capture_review'`) until an explicit human tap creates the draft supplier bill via `inbox.create_draft`.
     - Else (`receipt` / `handwritten` / `stock_photo`): validate mode schema and call `intake.apply_capture`.
   - **Worker reader isolation:** `intake.next_jobs_for(limit, includeInbox, includeCapture)` claims ONLY item kinds whose reader is configured (`CAPTURE_READER=gemini` + `INBOX_READER=off` never claims or fails ordinary inbox items, and vice versa).
4. **API Registry (`api/src/registry/capture.ts` + `api/src/registry/index.ts`):**
   - Wire all 7 ops with exact guards matching the SQL functions (`member_no_shop`, owner, `inbox.submit`, `inbox.process`).
   - Register `CAPTURE_ENTRIES` in `api/src/registry/index.ts`.
   - Wire `CAPTURE_READER` env flag (`off | gemini`, default `off`) in `api/src/config.ts` and `api/src/main.ts` (never crash if `GEMINI_API_KEY` absent when `off`).
5. **Meta-tests & Policies S1A MUST update / keep green:**
   - `api/src/cli/company-copy-policy.ts`: add `capture_results` next to `inbox_items`.
   - `db/test/inbox.test.ts`: update `intake.*` count (`9 -> 11`) + verify `app_auth` only.
   - `db/test/rls-meta.test.ts`: verify `capture_results` has RLS enabled and no `app_user` grant.
   - `api/test/plan-write-ops.ts` & `api/test/setup-ops.test.ts`: register new write ops if required by the meta-test.
   - `api/test/ai-ledger-payroll-scan.test.ts`: verify payroll wall stays intact.
   - `api/test/ai-thinking-by-plan.test.ts`: verify `capture_read` caps fit inside DB reservations.

---

## 4. Slice 1B — Phone-First FR + AR `"À valider"` Web UI

- **Directory:** `web/src/apps/capture/**`, registered as a **lazy chunk** so the main JS bundle stays strictly `< 252 kB`.
- **Visibility:** Navigation entry appears ONLY when `capture.status().on === true`. Owner toggle card added in Settings -> Boîte de réception / Capture (or Capture settings screen) calling `company.set_capture`.
- **Upload screen (phone-first):**
  - 4 large tap-friendly mode tiles (`min-height >= 72px`):
    - FR: `Facture / BL` · `Ticket / Reçu` · `Note manuscrite` · `Photo de stock`
    - AR: `فاتورة / وصل تسليم` · `وصل / تذكرة` · `ملاحظة بخط اليد` · `صورة مخزون`
  - Camera button (`<input type="file" accept="image/*,application/pdf" capture="environment" />`) + gallery/PDF button.
  - Optional note input.
  - Calm notice: `"Rien n'est enregistré en comptabilité ni en stock sans votre validation."` (AR equivalent).
- **`"À valider"` review screen:**
  - Tabs: `À valider` · `En attente RH` · `Traités` (AR MSA equivalents).
  - On `En attente RH`: users with `inbox.process` see a one-tap `"Confirmer hors RH et lancer la lecture"` button (calls `inbox.confirm_not_hr`).
  - Layout: split pane on desktop (`>= 960px`: zoomable original image/PDF on the start side, editable form on the end side), stacked on mobile (`390x844`: photo on top, form below).
  - Low-confidence fields (`confidence < 0.8`): orange-braise border + `"À vérifier"` / `"للمراجعة"` pill badge.
  - `stock_photo`: editable `estimate`, `min`, `max` displayed clearly as **`"environ N unités (entre A et B)"`** (AR: `"حوالي N وحدة (بين A و B)"`) using Western digits (`0-9`), plus non-alarmist notice that approving saves a count suggestion only (no stock movement).
  - `handwritten`: editable lines + radio choice `"Enregistrer comme note"` or `"Enregistrer comme suggestion de stock"`.
  - `receipt`: editable merchant, date, HT/TVA/TTC (centimes integer helpers), note -> `"Approuver (créer proposition de dépense)"`.
  - `invoice`: shows existing draft bill action -> `"Créer brouillon facture fournisseur"` (reuses `inbox.create_draft` flow).
  - Big unambiguous `"Approuver"` (primary) and `"Rejeter"` (danger/secondary) buttons with double-submit lock, loading spinner, empty state, and error recovery preserving user edits.
- **FR/AR rules:** Western digits everywhere, full RTL mirroring (`margin-inline`, `text-align: start/end`, logical borders), zero `"Said"`, `"bon de commande"` everywhere.
- **Tests:** Vitest component tests + Playwright E2E on port `4201` with mock fixtures (FR LTR & AR RTL at `390x844` and `1440x900`).

### 4.1 Friendly & Marketing-Ready Visual Standards (Ali, 2026-12-19)

Ali explicitly asked that Capture screens be **friendly and marketing-friendly** — polished enough to feature directly in demos and ads without extra cleanup:

- **Airy "Bureau" craft:** Crisp card surfaces, generous whitespace, calm hover states, and clean line icons (no emojis). Zero internal/technical jargon anywhere in visible copy (never display `hr_gate`, `centimes`, `UUID`, or raw confidence decimals like `0.62`).
- **Upload screen hero:**
  - Warm, scannable heading: `"Capturez vos documents en quelques secondes"` (FR) / `"صوّروا وثائقكم في ثوانٍ"` (AR).
  - Clean `2x2` visual mode tiles, each with a plain one-line outcome sub-label:
    - `Facture / BL` -> `Brouillon facture`
    - `Ticket / Reçu` -> `Proposition de dépense`
    - `Note manuscrite` -> `Note ou suggestion`
    - `Photo de stock` -> `Estimation de stock`
    (matching crisp MSA sub-labels in Arabic).
  - Prominent primary camera/upload CTA and a calm reassurance line: `"Mosaid IA prépare — vous validez toujours avant enregistrement."` (AR equivalent).
- **`"À valider"` review screen (demo / ad showcase view):**
  - Clean framed zoomable photo preview beside scannable, card-grouped editable fields (desktop split `>= 960px`, mobile stacked `390x844`).
  - Uncertain fields highlighted warmly with **Orange braise** border + calm `"À vérifier"` / `"للمراجعة"` pill badge (never alarming red walls).
  - Polished stock-photo range card displaying `"environ N unités (entre A et B)"` (AR: `"حوالي N وحدة (بين A و B)"`) with a calm suggestion-only notice.
  - Clear bottom/sticky `"Approuver"` and `"Rejeter"` bar with a friendly confirmation toast and a direct link to the created draft/proposal.
- **Showcase-quality fixtures:** Seed `web/e2e/mock-api.ts` with realistic Moroccan SME demo captures (supplier invoice, fuel receipt, handwritten list, and shelf stock photo `"environ 24 cartons (entre 22 et 26)"` / Arabic `"صناديق"`) so Playwright screenshots (`390x844` and `1440x900`, FR + AR) are immediately demo- and marketing-ready.
- **Owner visual sign-off:** Before merging S1B, capture real FR + AR mobile (`390x844`) and desktop (`1440x900`) screenshots and show them to Ali for explicit approval.

---

## 5. Slice 2 — WhatsApp Business Cloud API Adapter (`1581_capture_whatsapp.sql`)

### 5.1 Database Migration: `db/migrations/1581_capture_whatsapp.sql`
1. **`public.whatsapp_sender_links` (self-service proof of phone ownership required):**
   - `company_id uuid NOT NULL`, `user_id uuid NOT NULL`, `phone_e164 text NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$')`, `status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'revoked'))`, `active boolean NOT NULL DEFAULT false`, `verify_code_hash text`, `verify_expires_at timestamptz`, `verified_by uuid`, `verified_at timestamptz`, `created_at timestamptz NOT NULL DEFAULT now()`.
   - `PRIMARY KEY (company_id, user_id, phone_e164)`.
   - Foreign keys to `memberships (company_id, user_id)`.
   - **Global verified uniqueness:** `CREATE UNIQUE INDEX whatsapp_sender_links_active_phone_uidx ON public.whatsapp_sender_links (phone_e164) WHERE status = 'verified' AND active;` — pending links are never globally unique and never receive documents (prevents phone hijacking).
   - **Self-service verification flow:** `app.whatsapp_sender_link_set(p_user_id, p_phone_e164)` requires `p_user_id = app.current_user_id()` AND `inbox.submit` (managers keep `list` and `revoke` only — never link or receive codes for other members). It creates a `'pending'` link (`active = false`) and returns a one-time 15-minute code (stored hashed). Only when that exact WhatsApp phone sends the code back via `POST /webhooks/whatsapp` does `auth.whatsapp_verify_link` flip `status = 'verified'`, set `active = true` and `verified_at`, and clear the code hash. Disabling a member revokes their links automatically; disabled/revoked members are rejected by `auth.whatsapp_resolve_sender`.
   - RLS enabled, company-term deny-all policies (`USING/WITH CHECK (company_id = (SELECT app.current_company_id()) AND false)`), **NO `app_user` grant**.
2. **`public.whatsapp_inbound_messages`:**
   - `provider_message_id text PRIMARY KEY`, `company_id uuid NOT NULL`, `inbox_item_id uuid`, `received_at timestamptz NOT NULL DEFAULT now()`.
   - RLS enabled, **NO `app_user` grant** (deduplicates Meta webhook retries idempotently).
3. **Functions:**
   - `app.whatsapp_sender_link_set(p_user_id uuid, p_phone_e164 text)` — **self-service only** (`p_user_id = app.current_user_id()` + `inbox.submit`), payroll wall, audited.
   - `app.whatsapp_sender_link_revoke(p_user_id uuid, p_phone_e164 text)` — owner or `inbox.manage`, payroll wall, audited.
   - `app.whatsapp_sender_links_list()` — owner or `inbox.manage`, payroll wall.
   - `auth.whatsapp_resolve_sender(p_phone_e164 text) RETURNS TABLE(company_id uuid, user_id uuid, capture_on boolean)` — `app_auth` only.
   - `auth.whatsapp_ingest_once(p_provider_message_id text, p_company_id uuid, p_user_id uuid, p_file_id uuid, p_mode text, p_note text) RETURNS uuid` — `app_auth` only; checks idempotency (`whatsapp_inbound_messages`), `capture_on`, rate limits (30/hr/user, 300/day/company), inserts `inbox_items` (`channel = 'whatsapp'`, `hr_gate = 'pending'`).

### 5.2 Provider Interface & Webhook (`api/src/whatsapp/`)
- **`api/src/whatsapp/provider.ts`:**
  - `WhatsAppProvider` interface covering BOTH Slice 2 and Slice 3:
    - `downloadMedia(mediaId: string, maxBytes: number, signal: AbortSignal): Promise<{ bytes: Buffer; reportedMime: string }>`
    - `sendTemplate(req: SendTemplateRequest, signal: AbortSignal): Promise<{ providerMessageId: string }>` *(Slice 3 hook — not called by Slice 2)*
  - `CloudWhatsAppProvider`: fixed Meta Graph base `https://graph.facebook.com/v21.0/`, reads env vars **by name only**: `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`. Never logs tokens, bodies, or phone numbers.
  - `FakeWhatsAppProvider`: in-memory fake for unit & integration tests (zero real network calls).
- **`api/src/whatsapp/media.ts`:**
  - Hard 5 MB byte cap enforced while streaming.
  - **Magic-byte MIME sniffer** (ignores spoofed HTTP `Content-Type`): accepts ONLY JPEG (`FF D8 FF`), PNG (`89 50 4E 47`), WebP (`RIFF....WEBP`), and PDF (`%PDF-`). Rejects everything else before storage.
  - Passes bytes through existing `api/src/inbox/clamav.ts` hook and encrypts into `files` (`kind = 'inbox'`, `aesgcm-v1`).
- **`api/src/whatsapp/webhook.ts`:**
  - `GET /webhooks/whatsapp`: checks `hub.mode === 'subscribe'`, constant-time compares `hub.verify_token` against `WHATSAPP_VERIFY_TOKEN` (`crypto.timingSafeEqual`), returns `hub.challenge` (403 on mismatch; 503 if disabled/unconfigured).
  - `POST /webhooks/whatsapp`:
    1. Fail-closed (503) if `WHATSAPP_APP_SECRET` is unset.
    2. Verifies `X-Hub-Signature-256` (`sha256=<64 hex>`) over **raw request body bytes** via `crypto.timingSafeEqual`; returns `401` on missing/bad signature.
    3. Parses Meta webhook payload. If the message is a text message matching a `MOSAID-XXXXXXXX` verification code, calls `auth.whatsapp_verify_link` (hashed code + exact sender E.164 phone) and returns silent `200 OK` (no oracle). Otherwise ignores non-media events (`statuses`, other text-only replies) with `200 OK`.
    4. Deduplicates on `provider_message_id`.
    5. Normalizes sender phone to E.164 (`+<digits>`) and calls `auth.whatsapp_resolve_sender`. Unknown, inactive, or `capture_on = false` -> silent `200 OK` (no company-existence oracle!).
    6. Detects `capture_mode` from caption keyword (`facture`/`invoice`/`فاتورة` -> `invoice`; `ticket`/`reçu`/`recu`/`carburant`/`إيصال` -> `receipt`; `stock`/`مخزون` -> `stock_photo`; `note`/`manuscrit`/`ملاحظة` -> `handwritten`; uncaptioned PDF -> `invoice`, uncaptioned image -> `handwritten`).
    7. Downloads, sniffs magic bytes, ClamAV-scans, encrypts, calls `auth.whatsapp_ingest_once`.
    8. Item enters `hr_gate = 'pending'` -> gatekeeper marks `'unknown'` -> waits for human `"Confirmer hors RH et lancer la lecture"` in `"À valider"`. **Never bypasses the RH wall.**

---

## 6. Slice 3 — WhatsApp Payment Reminders (Design Only — After Slice 2)

Not built now. Designed to reuse Slice 2's infrastructure directly:
- Reuses `WhatsAppProvider.sendTemplate` + E.164 validation + Meta webhook `statuses` delivery callbacks.
- Schedule: **D-3** (courtesy reminder before due date), **D+1** (overdue notice), **D+15** (second follow-up) in approved Meta templates (FR + Darija).
- **Mandatory pre-send check:** Re-read live open invoice balance immediately before calling `sendTemplate`; **stop immediately on full payment** (or cancelled/disputed invoice).
- Per-company switch (default OFF) + per-customer opt-in + idempotency table `(company_id, invoice_id, stage)` so no reminder is sent twice.
- Zero live sending until Ali explicitly approves templates and flips the switch.

---

## 7. PR Slicing, File Ownership & Review Rules

| Slice | Branch & Worktree | Migration | Owned Files (disjoint) | Tests required |
|---|---|---|---|---|
| Docs | `docs/capture-architecture` (`C:\dev\mosaid-wt-capture-arch`) | none | `docs/launch/CAPTURE_ARCHITECTURE.md` | docs-only review |
| **S1A** | `feat/capture-s1-backend` (`C:\dev\mosaid-wt-capture-s1-backend`) | `1579` | `db/migrations/1579_capture.sql`, `db/test/capture.test.ts`, `db/test/inbox.test.ts`, `contract/src/ops/capture.ts`, `contract/src/index.ts`, `api/src/ai/router/{types,routes}.ts`, `api/src/inbox/{capture-reader,worker}.ts`, `api/src/registry/{capture,index}.ts`, `api/src/{config,main}.ts`, `api/src/cli/company-copy-policy.ts`, `api/test/capture*.test.ts`, meta-tests | PGlite `capture.test.ts` + `inbox.test.ts` + `rls-meta.test.ts` + contract build + API unit/integration (`FakeCaptureReader`) + `ai-ledger-payroll-scan.test.ts` + `ai-thinking-by-plan.test.ts` |
| **S1B** | `feat/capture-s1-web` (`C:\dev\mosaid-wt-capture-s1-web`) | none | `web/src/apps/capture/**`, `web/src/shell/` (lazy route + gated nav entry only), `web/src/i18n/` (`capture` keys FR+AR), `web/e2e/capture*.spec.ts`, `web/e2e/mock-api.ts` (capture fixture routes) | `tsc`, Vitest, `vite build` (main bundle `< 252 kB`), Playwright FR+AR at `390x844` & `1440x900` on port `4201` |
| **S2** | `feat/capture-s2-whatsapp` (`C:\dev\mosaid-wt-capture-s2-wa`) | `1580` | `db/migrations/1580_capture_whatsapp.sql`, `db/test/whatsapp.test.ts`, `api/src/whatsapp/**`, `api/test/whatsapp*.test.ts` | PGlite `whatsapp.test.ts` (unique active phone, RLS, dedup, rate limit) + HMAC/MIME/ClamAV/fake-provider tests (zero real Meta calls) |

**Review & Merge Rules:**
- **Builder != Checker:** No builder merges its own PR. An independent **Gemini Helium checker** session reviews every PR head cold (plus Review B / Claude review for security, money, DB, AI paths).
- **Merge order:** Docs PR -> S1A (`1579`) -> rebase & merge S1B (web wired to real contract) -> rebase & merge S2 (`1580` wired into `main.ts` behind `WHATSAPP_*` env check).
- No force-push, no `--admin`, no PNG/STATUS edits in feature PRs, no secrets in code/logs/tests.

---

## 8. Security & Risk Matrix

| Risk | Mitigation |
|---|---|
| Auto-posting wrong amount or stock count | Hard DB state machine (`pending -> approved | rejected`); no auto-approve; expenses are proposals needing Finance PIN; stock photos are suggestion rows only |
| HR / payroll paper photographed and sent to AI | All 3 locks of `1222` unchanged; photos default to `hr_gate = 'unknown'`; human `inbox.process` confirmation required before any AI read |
| Prompt injection inside photographed paper | System prompt treats page content as untrusted data; strict JSON schema output; backend + DB shape/range checks; human approval |
| Cross-company data leak | Composite `(company_id, ...)` FKs, RLS enabled, no `app_user` grant on `capture_results` / `whatsapp_*`, global unique active `phone_e164` |
| Forged Meta webhook or malicious file upload | Fail-closed `X-Hub-Signature-256` HMAC-SHA256 on raw bytes, silent `200` on unknown phone, 5 MB cap, magic-byte sniffing, ClamAV hook, encrypted storage |
| Runaway AI cost | Company switch OFF by default, 30/hr/user & 300/day/company rate limits, `intake.read_reserve` worst-case check, plan effort/output caps (`1573`/`1575`/`1576`), `gemini-4-hydrogen` `low` fallback |
| Main JS bundle bloat | `web/src/apps/capture/**` is strictly lazy-loaded (`< 252 kB` budget verified by build) |

---

## 9. Done-When Checklist

- **S1A:** `1579` applies cleanly on top of `1578`, replays safely; all new + meta-tests pass; `FakeCaptureReader` covers all 4 modes + Arabic-Indic digit normalization + Hydrogen fallback + RH wall refusal + cross-company refusal; `CAPTURE_READER=off` by default.
- **S1B:** Phone (`390x844`) & desktop (`1440x900`) screenshots pass in FR LTR and AR RTL; main bundle `< 252 kB`; zero `"Said"`, zero bare `"commande"`, zero Arabic-Indic digits; every approval path explicitly warns draft/suggestion only.
- **S2:** `1580` applies cleanly; bad/missing HMAC returns `401`; spoofed `Content-Type` rejected by magic bytes; `> 5 MB` rejected; duplicate `provider_message_id` ignored; unknown phone returns silent `200`; verified sender creates `channel = 'whatsapp'`, `hr_gate = 'pending'` item; zero real Meta calls in tests.

---

## 10. Meta Business Setup Checklist for Ali (Needed Only Before Turning Slice 2 Live)

When you are ready to connect a real WhatsApp number (after Slice 2 merges):
1. Create or open a **Meta Business Manager** account, complete **Meta Business Verification**, add a **payment method**, and create a **Meta App** with the **WhatsApp** product enabled.
   *(Note: inbound Capture messages are service replies, but outbound Slice 3 template reminders incur Meta per-template-message fees by country/category.)*
2. Add and verify a dedicated **WhatsApp Business phone number** (cannot be the same active personal WhatsApp account on a phone).
3. Create a **System User** in Business Manager and generate a **permanent access token** (`whatsapp_business_messaging`, `whatsapp_business_management`).
4. Prepare 4 env values to place directly in `/etc/mosaid/mosaid.env` on the server (never paste them in chat or git):
   - `WHATSAPP_VERIFY_TOKEN` (random string you choose for Meta webhook verification)
   - `WHATSAPP_APP_SECRET` (from Meta App Settings -> Basic)
   - `WHATSAPP_ACCESS_TOKEN` (permanent System User token)
   - `WHATSAPP_PHONE_NUMBER_ID` (from WhatsApp -> API Setup)
5. Register callback URL `https://api.mosaid.ma/webhooks/whatsapp` in Meta and subscribe to the `messages` field.
6. Inside Mosaid, link each employee's WhatsApp phone number (`+212...`) and turn Capture ON for the company.
