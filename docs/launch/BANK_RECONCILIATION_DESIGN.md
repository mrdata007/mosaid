# Mosaid Bank Statement Reconciliation — Design Only

**Status:** Design only (Ali, 2026-12-19) — **NO build until Capture has been used on real supplier invoices and real accuracy numbers are measured.**
**Baseline:** `origin/main` (`32f28a478`, highest migration `1581_capture_whatsapp.sql`)
**Automation level:** Strictly **"Mosaid IA prepares, a human approves"** (no auto-posting, no automatic settlement, no automatic expense creation; payments, VAT declarations, payroll, stock corrections, and deletions always stay with a human).

---

## 1. Purpose & Build Gate

This document designs the next automation step after Capture supplier invoices: **assisted bank statement reconciliation** built strictly on top of Mosaid's existing bank stack.

### Hard Build Gate (No Code Yet)
1. Deploy Capture (`32f28a478`) and collect real supplier-invoice usage.
2. Measure per-company `approved_unchanged / approved_edited / rejected` rates via `capture.accuracy` (migration `1582`).
3. Only after Ali reviews real Capture accuracy numbers do we start Slice 1 of this design.

---

## 2. Exact Inventory of What Already Exists on `origin/main` (`32f28a478`)

**Do NOT rebuild any of these — every piece below is already built, tested, and wired:**

| Layer | Existing `origin/main` asset | What it already does |
|---|---|---|
| Bank accounts | `db/migrations/0262_bank_accounts.sql`, `api/src/registry/bank-accounts.ts`, `contract/src/ops/bank-accounts.ts` | Per-company bank accounts (`bank_accounts`) with `cash.manage` guards |
| Statement tables & immutability | `db/migrations/0268_bank_statements.sql` | `public.bank_statements` (`proposed`, `needs_check`, `balanced`, `reconciled`, `void`, `file_sha256` dedup) & `public.bank_statement_lines` (signed `amount_centimes`, `printed_centimes`, `personal`, `keyword_flag`, `accountant_review`, `line_hash` dup index). `FORCE ROW LEVEL SECURITY`, `prevent_delete` / `prevent_truncate`, `audit_row_masked('label','line_hash')`. Permissions: `bank.view`, `bank.import`, `bank.reconcile`. |
| Matching & ranking | `db/migrations/0269_bank_matching.sql`, latest restated in `1189_cheque_extras_with_bank_link.sql` & patched in `1485_received_instrument_states.sql` | `public.bank_matches` + `app.bank_proposals(p_line)` matching exact remaining centimes within `bank_match_window_days` across `payment` (excl. cash, bounced, cancelled, endorsed), `deposit` (`bank_deposits`), `cash_movement` (`to_bank`/`from_bank`), `expense` (confirmed `paid_from='bank'`), and `issued_instrument`. Ranks by reference hit, partner-name token hit, and `daysApart`. |
| Atomic confirmation & reversal | `db/migrations/0270_bank_line_ops.sql` (+ `1180`, `1181`) | `app.bank_confirm_once` (replay-safe, delegates state changes to `app.set_payment_status` for `clear`/`bounce`, writes `signals[]` & `manual_override`), `app.bank_undo_once`, `app.bank_void_once` (`stepUp`), `app.bank_mark_personal_once`, `app.bank_accountant_once`, `app.bank_window_once` (`stepUp`). |
| Per-bank ledger & Loi 69-21 | `1165_ledger_per_bank_account.sql`, `1166_ledger_per_bank_reports.sql`, `1180_issued_instrument_bank_links.sql`, `1181_loi_69_21_bank_debit_date.sql` | Per-bank GL account `5141x`; clearing handed-over cheques/LCNs (`51419`/`4415` -> `5141x`) on effective `booked_on`; safe unlink via `app._ledger_reverse_entry`. |
| Finance gaps view | `db/migrations/1546_finance_bank_gaps.sql`, `api/src/registry/bank-gaps.ts`, `web/src/apps/finance/BankGaps.tsx` | Read-only reconciliation gaps view across operational bank matches and ledger (`no labels, RIBs, counterparties or payroll`). |
| CSV/XLSX parser & RIB masking | `api/src/bank/statement.ts`, `api/src/bank/preview.ts`, `api/test/fixtures/bank/*.{csv,xlsx}` | Parses **5 Moroccan banks** (Attijariwafa, Banque Populaire, BOA/BMCE, CIH, Société Générale Maroc). `previewLabel` already masks RIB/IBAN digits while preserving Moroccan accounting cues (`frais`, `commissions`, `agios`, `cnss`, `impots`, `taxes`, `escompte`, `tva`, `timbre`, `dgi`, `remboursement pret`, `echeance`). |
| Contract ops | `contract/src/ops/bank-statements.ts` | 12 strict Zod ops (`list`, `lines`, `grid`, `proposals`, `confirm`, `undo`, `void`, `personal`, `accounts`, `matches`, `accountant`, `window`). |
| Existing Web UI | `web/src/apps/comptabilite/bank-statements.tsx`, `releve.tsx`, `bank-accounts.tsx`, `lettres-banque.tsx` | Statement upload grid, line-by-line review, proposals picker, confirm/undo/void/personal/accountant buttons. |

---

## 3. Gap Analysis (What Still Costs Operators Time Today)

1. **PDF statements:** Moroccan banks often send monthly PDFs instead of CSV/XLSX. Today `readStatement()` rejects PDFs (`unsupported_type`).
2. **Batch review queue (`"À valider"`):** Operators inspect statement lines one by one rather than seeing pre-ranked suggestions grouped by certainty (*Correspondance exacte*, *À vérifier*, *Sans correspondance*).
3. **Multi-item & fee-adjusted wires:** `app.bank_proposals` currently requires `x.amount = remaining` (exact 1-to-1 match on remaining centimes). Real Moroccan SME wires frequently:
   - settle 2–4 invoices together in one lump transfer,
   - include a small bank transfer fee (`frais`, `commission`), or
   - represent partial settlements.
4. **Unbooked bank debits (recurring fees & statutory debits):** Lines for `agios`, `commission tenue de compte`, `TVA/commissions`, `TIMBRE`, `DGI`, `CNSS`, `IAM`/`Orange`/`Inwi`, `Lydec`/`Redal`/`ONEE` often have no pre-created `expenses` row, leaving operators to type them manually in Finance.
5. **No fuzzy Moroccan label matching:** Truncated/noisy French bank strings (`VIR REC ATLAS MAT 1402`, `PRLV DGI TVA 03/26`, `CHQ 884210`) miss exact token equality against partner names or invoice references.
6. **No accuracy counter:** Unlike Capture (`1582`), bank matching does not yet track `approved_unchanged / approved_edited / rejected` per company.

---

## 4. Target Architecture — Deterministic First, Mosaid IA Second

Every statement line flows through **two strictly ordered layers** before reaching the human reviewer. **Nothing is ever confirmed or booked automatically.**

```
CSV / XLSX ──► existing api/src/bank/statement.ts ────────────────┐
                                                                  ▼
PDF ─────────► HR/Payroll pre-screen (local, no AI) ──► Mosaid IA │
               (refuse if payroll detected)       (gemini-helium  │
                                                  + math gate)    ▼
                                                        public.bank_statements
                                                        (status='balanced' only when
                                                         opening + sum(lines) == closing)
                                                                  │
                                                                  ▼
                                        Layer 1: Deterministic Matcher (SQL, free, instant)
                                        - Exact 1-to-1 (existing app.bank_proposals)
                                        - Exact ref / cheque number match
                                        - Bounded subset-sum (2–4 open items, same partner)
                                        - Deterministic cue classifier (frais/agios/DGI/CNSS)
                                                                  │
                                                (only unmatched, non-payroll,
                                                 non-personal, masked lines)
                                                                  ▼
                                        Layer 2: Mosaid IA Suggester (optional, switch OFF by default)
                                        - Primary: gemini-helium (plan cap via routes.ts)
                                        - Fallback: gemini-4-hydrogen (low)
                                        - Ranks ambiguous candidates OR suggests draft
                                          expense category / label (NEVER writes DB)
                                                                  │
                                                                  ▼
                                        Human "À valider" Queue (FR + AR)
                                        - Match confirm  ──► existing app.bank_confirm_once
                                        - Fee suggestion ──► existing app.propose_expense (PIN later)
                                        - Uncertain      ──► existing app.bank_accountant_once
```

### 4.1 Hard Mathematical Gate for PDF Extraction
A PDF bank statement extracted by Mosaid IA (`gemini-helium` primary, `gemini-4-hydrogen` `low` fallback, strict JSON schema, Western digit normalization) **MUST pass exact integer-centime checks** before entering `balanced`:
1. `opening_centimes + SUM(line.amount_centimes) === closing_centimes`.
2. Running balance (when printed) matches at every row.
3. Dates fall inside `[period_start, period_end]` and lines preserve sequence.
4. Any gap stores `status = 'needs_check'` with existing `checks[]` issues (`opening`, `closing`, `running`, `date`, `sequence`) and refuses automatic matching proposals until fixed by a human.

### 4.2 Layer 1 — Deterministic Improvements (Zero AI Cost)
1. **Keep `app.bank_proposals(p_line)` as the exact 1-to-1 authority.**
2. **Add bounded multi-item subset matching (new read-only SQL helper):** for unmatched lines of one company, check combinations of **2 to 4** open payments/expenses of the **same partner** (within `bank_match_window_days`, same sign) whose remaining centimes sum **exactly** to the bank line amount. Cap candidate pool (e.g., max 20 open items per partner) to keep runtime predictable.
3. **Deterministic cue proposals:** reuse the existing `previewLabel` cue list (`frais`, `commissions`, `agios`, `tva`, `timbre`, `dgi`, `cnss`, `remboursement pret`) to pre-suggest category labels locally — zero AI call needed for obvious bank charges.

### 4.3 Layer 2 — Mosaid IA Suggestions (Behind Company Switch, Default OFF)
- **Only called when:** `companies.bank_ai_on = true` (owner toggle, default `false`), `ai_data` consent accepted (`1131`), line is NOT `personal`, NOT `keyword_flag`, NOT `accountant_review`, and NOT matched with high confidence by Layer 1.
- **Strict minimization & masking before leaving the server:** reuse `previewLabel` to strip all RIBs/IBANs/account numbers; strip all employee names and payroll lines (Section 5); send only `{ lineDate, maskedLabel, signedAmountCentimes }` + anonymized candidate IDs/amounts/partner hints (never raw bank account numbers or unrelated company rows).
- **Outputs (stored as read-only suggestion rows, never posted):**
  - `match_suggestion`: ranked candidate IDs (`confidence` `0..1`, `reasonCode`) — user confirms via existing `app.bank_confirm_once`.
  - `expense_suggestion`: suggested category/note/VAT hint for unbooked bank fees — user approves via existing `app.propose_expense` (`expenses.draft`; confirmed later in Finance with `expenses.confirm` + PIN).
  - Never executes SQL writes, never settles payments, never changes ledger balances.

---

## 5. Non-Negotiable Security & Payroll / RH Wall

1. **Strict payroll / RH exclusion (zero leakage to AI):**
   - Local, non-AI pre-screen rejects/redacts any line matching payroll keywords (`VIREMENT SALAIRE`, `PAIE`, `SALAIRES`, `OV MASSE`, `ACOMPTE SAL`, `CNSS PAIE`, `أجور`, `راتب`, `رواتب`), any line with `keyword_flag = true` or `accountant_review = true`, or any line matching an active employee name from `public.employees` (compared inside DB/server without sending employee names to any model!).
   - Excluded lines stay 100% visible to authorized humans (`bank.view` / `accountant_review`), **never sent to Mosaid IA**.
   - Every AI call runs inside `aiChannel` (`app.ai_channel = '1'`) and passes `api/test/ai-ledger-payroll-scan.test.ts` + `api/test/payroll-ai-wall.test.ts`.
2. **RIB / IBAN masking:** Reuse `api/src/bank/preview.ts`'s `previewLabel` before any AI call AND in audit logs (`audit_row_masked`).
3. **Human-approval boundary:**
   - Matches commit **only** via `app.bank_confirm_once` (requires `bank.reconcile`).
   - Bank-fee suggestions create **only** unconfirmed proposals via `app.propose_expense` (requires `expenses.draft`; Finance confirmation still requires `expenses.confirm` + PIN).
   - Unlink/void keeps existing `bank_undo_once` and `stepUp` `bank_void_once`.
4. **Tenant isolation & cost guards:**
   - New suggestion table (when built): `company_id` composite FK, `FORCE ROW LEVEL SECURITY`, company-term deny-all or `bank.view` policy, classified in `api/src/cli/company-copy-policy.ts`.
   - Company switch OFF by default, plan effort/output caps (`1573`/`1575`/`1576`), worst-case budget reservation (`app._ai_worst_case`), and `FakeBankReader` for all tests.
5. **No claims:** Never claim certification, CNDP status, or hosting location in UI copy, docs, or code.

---

## 6. Target UX Flow (FR + AR, Phone + Desktop)

Reuses the existing `web/src/apps/comptabilite/bank-statements.tsx` route and Capture's friendly `"À valider"` visual grammar:
- **Grouped queue tabs:** `À valider` (proposals ready for review) · `Sans correspondance` (unmatched debits/credits) · `À voir comptable` (`keyword_flag` / `accountant_review`) · `Rapprochées` (confirmed).
- **Confidence badges:** Warm **Orange braise** border + `"À vérifier"` / `"للمراجعة"` pill for low-confidence AI suggestions (never alarming red walls; no raw decimal scores like `0.62`).
- **Exact money & dates:** Western digits (`0-9`), integer centimes formatted via `formatBigIntMoney`, `dir="ltr"` on `<bdi>` amounts, full RTL mirroring in Arabic MSA.
- **One-tap actions:** `"Confirmer"`, `"Modifier"`, `"Marquer personnel"`, `"Signaler au comptable"`, and `"Créer proposition de dépense"` (with calm note that nothing is paid or posted without Finance approval + PIN).
- **No jargon:** Never expose `line_hash`, `file_sha256`, `centimes`, or internal rule codes in UI labels.

---

## 7. Accuracy Telemetry & Future Build Slices (Gated)

### 7.1 Per-Company Accuracy Counter (Mirroring Capture `1582`)
Track per company (`windowDays` or all-time, `bank.view` / owner only):
- `confirmedUnchanged` (human confirmed top proposal without changing candidates/amounts)
- `confirmedEdited` (human changed candidate, split, or category before confirming)
- `rejected` (human dismissed proposal / marked personal / routed to accountant)
- `unchangedPct` (rounded integer `0..100`, or `null` when 0 decided)

### 7.2 Future Build Slices (Only After Real Capture Invoice Usage)

| Slice | Scope | AI used? | Risk level |
|---|---|---|---|
| **BR-1** | Deterministic batch `"À valider"` tab + bounded 2–4 item same-partner subset matching + cue labels + accuracy counter | No (0 AI cost) | Low — read-only suggestions over existing `bank_confirm_once` |
| **BR-2** | PDF bank statement import (HR/payroll pre-screen + `gemini-helium` / `gemini-4-hydrogen` + hard centime balance gate -> `bank_statements` `balanced`/`needs_check`) | Yes (switch OFF by default) | Medium — AI paid path, strict math gate |
| **BR-3** | Mosaid IA matching & unbooked bank-fee proposal suggestions (`match_suggestion`, `expense_suggestion`, masked labels, payroll excluded) | Yes (switch OFF by default) | Medium-High — Review B security + payroll wall audit required |

*(Note: Automatic payment reminders — step 3 of Ali's automation order — remain separate and require Ali's explicit approval of wording and rules before sending anything to clients.)*
