# Mosaid Break-and-Fix Loop — Round 2 Summary

- **Date:** 2026-11-21
- **Base `main` commit:** `5a429eb` (highest migration on `main`: `0262_bank_accounts.sql`)
- **Migration range used:** `0400`–`0409` (allocated `0400`–`0449`)
- **Reports branch:** `gemini/reports-round-2` (markdown only, no screenshots, no secrets, fake data only)

---

## 1. Round 1 Retests on `main` (`5a429eb`)

- **Merged from Round 1 (14/14 FIXED):** `T01-002`, `T04-001`, `T05-002`, `T07-002`, `T08-002`, `T09-001`, `T11-001`, `T15-002`, `T15-003`, `T19-004`, `T21-001`, `X1-001`, `X2-003`, `X3-003`.
- **Dropped as already fixed on `main` (5/5 FIXED):** `T07-001`, `T08-001`, `T19-003`, `T23-001`, `T24-001`.
- **Still broken from Round 1:** **0**.
  *(Note: Round 2 uncovered deeper adjacent edge cases in 3 areas — `R2-T05-001` for document postings to inactive locations, `R2-T12-001` / `R2-T11-001` for `SECURITY DEFINER` project/chatter RPCs, and `R2-T15-001` for `checks.decide` without `expectedRev` — all fixed in Round 2.)*

---

## 2. Lead's Decisions on Round 1 BLOCKED Items

- **`T14-001`:** **CLOSED** (e-mail-only recovery done on `main` in `0221`).
- **`T03-001`:** **READY** on `gemini/fix-T03-001` (`c16beb1`, `0400_cash_register_create_once.sql`) — admin-only (`cash.manage`), PIN-gated (`stepUp: true`), replay-safe (`clientEventId`) `cash.create_register` op.
- **`X5-001`:** **READY** on `gemini/fix-X5-001` (`337d0bc`, `0401_face_files_encrypted.sql`) — face photos (`kind='face'`) encrypted at rest with `aesgcm-v1` / `FILES_MASTER_KEY` and decrypted in `/v1/files/:id`, `/v1/check-photos/:checkId/face`, and `/v1/shared-faces/:id` (preserving silhouette & legacy `enc='none'`; employees audit masking left to Codex 0263).
- **`X1-005`:** **READY** on `gemini/fix-X1-005` (`76d5250`, `0402_worker_read_rights_and_stock_post_once.sql`) — step-up PIN enforced on 15 money/pricing/wage/stock/guarantee/contract ops (+ `stock.post` replay safety), and `'worker'` restricted to own assigned tasks, catalog metadata (no company-wide `qtyBase`), and shopfloor ops (no chantier stores, full stock/batches/reorder, full production run histories, `chatter.members`, `ai.budget`, `ai_connectors.settings`, or `employees.faces` on personal logins).
- **`T02-001`** (Arabic font in PDFs) & **`X2-002`** (invoice legal mentions): **STILL BLOCKED** (waiting on Ali).

---

## 3. New Areas Audited Since Round 1

1. **Tarifs page (`landing/tarifs.html`, `landing/ar-tarifs.html`):** **PASSED** — pricing grid matches Ali's decision (Atelier 249 / Pro 499 / Marchés 899 DH HT, yearly = 10 months, 5/12/25 logins, 100/300/600 AI docs, +100 = 99 DH, 30-day trial, setup free or 1 500 DH), RTL/Arabic clean, 0 outside hosts, 0 broken links. 3 minor S3 tool/menu polish items logged (`R2-T22-001..003`).
2. **Voice chat (`0225`–`0226`, `api/src/voice-chat/*`):** **PASSED** — OFF by default (`VOICE_CHAT=off`), HTTP/WS routes 404 when off, non-owner & shop/connector blocked at every layer, recent PIN required. Hardened `company.enable_voice_chat` in `R2-VOICE-001` (`c575038`) so even the DB toggle refuses (`403 voice_chat_off`) while `VOICE_CHAT=off`.
3. **Bank accounts (`0260`–`0262`, `api/src/registry/bank-accounts.ts`):** **PASSED** — RIB encrypted with AAD, only `rib_last4` stored/returned/audited, `stepUp: true` on all 4 writes, `cash.manage` + `FORCE ROW LEVEL SECURITY` + HMAC replay safety. Added `bank_accounts` & `bank_deposits` to `audit_read_rules` and masked `bank_account` in `company_legal_details`/`bank_deposits` audit triggers via `R2-X5-001` (`0409`).
4. **E-invoice generator (`api/src/einvoice/*`):** **PASSED (unwired & XML-injection safe)** — 28/28 existing XSD tests pass. Found and fixed 2 S2 UBL 2.1 validation gaps in `R2-EINV-001` (`3aaeb1f`, 33/33 XSD tests pass): negative centimes, empty `vatTotals` on 0-total docs, `<cbc:TaxExemptionReason>` on standard-rated `S`, mixed 0% `E`/`Z` subtotal alignment, and lone UTF-16 surrogates.

---

## 4. Round 2 Findings & Fix Status (0 Open S1, 0 Open S2)

### S1 Critical (3 new + 2 unblocked = 5 READY)
- **`R2-T02-001` [S1] READY** (`gemini/fix-R2-T02-001`, `99194f5`, `0403`): Credit notes with `return_to` minted phantom stock on undelivered/partially-delivered order invoices (`0168` `v_ret > 0` bypass).
- **`R2-T17-001` [S1] READY** (`gemini/fix-R2-T17-001`, `e562af6`, no migration): MCP & Voice Chat `totaux(type: "marges_devis")` leaked manufactured item costs & production labour/wages (`quotes.margin_analysis`).
- **`R2-T12-001` [S1] READY** (`gemini/fix-R2-T12-001`, `427f4ec`, `0404`): `SECURITY DEFINER` project/task/timesheet RPCs (`0066`) bypassed `app.can_see_project` chantier isolation.
- **`X5-001` [S1] READY** (`gemini/fix-X5-001`, `337d0bc`, `0401`): Face photos encrypted at rest with company file keys.
- **`X1-005` [S1] READY** (`gemini/fix-X1-005`, `76d5250`, `0402`): Step-up PIN on money ops (also covers `stock.post` replay safety) + strict worker read rights.

### S2 Major (7 new + 1 unblocked = 8 READY; 2 BLOCKED)
- **`T03-001` [S2] READY** (`gemini/fix-T03-001`, `c16beb1`, `0400`): Admin-only, PIN-gated, replay-safe `cash.create_register` op.
- **`R2-T11-001` [S2] READY** (`gemini/fix-R2-T11-001`, `f0831cc`, `0405`): `app.chatter_require` bypassed `app.can_see_project` for `'project'`/`'project_task'`, leaking chatter & linked Drive docs on hidden chantiers.
- **`R2-T14-001` [S2] READY** (`gemini/fix-R2-T14-001`, `464b397`, `0406`): Marchés email digests (`0204`) & `mail.prefs_set` ignored `construction_pack = false`.
- **`R2-T03-001` [S2] READY** (`gemini/fix-R2-T03-001`, `7157d35`, no migration): `vat.summary` crashed with HTTP 500 when a confirmed supplier bill line had `vat_rate_bp = NULL`.
- **`R2-T05-001` [S2] READY** (`gemini/fix-R2-T05-001`, `3c62591`, `0407`): Document postings (`app._post_stock_movement`) bypassed inactive-location check.
- **`R2-T15-001` [S2] READY** (`gemini/fix-R2-T15-001`, `e358303`, `0408`): `checks.decide` skipped live revision check for `tender_bid`, `guarantee`, `company_qualification` when `expectedRev` omitted.
- **`R2-X5-001` [S2] READY** (`gemini/fix-R2-X5-001`, `c2f8552`, `0409`): `audit_read_rules` omitted 11 price/bank tables; `company_legal_details` & `bank_deposits` audited plaintext `bank_account` RIB.
- **`R2-EINV-001` [S2] READY** (`gemini/fix-R2-EINV-001`, `3aaeb1f`, no migration): UBL 2.1 negative centimes, empty `TaxTotal`, `TaxExemptionReason` on `S`, mixed 0% `E`/`Z` subtotal alignment, lone surrogates.
- **`T02-001` [S2] BLOCKED** (waiting on Ali) & **`X2-002` [S2] BLOCKED** (waiting on Ali).

### S3 Minor (1 READY, 4 OPEN)
- **`R2-VOICE-001` [S3] READY** (`gemini/fix-R2-VOICE-001`, `c575038`, no migration): `company.enable_voice_chat` refuses with `403 voice_chat_off` when server `VOICE_CHAT=off`.
- **`R2-T22-001` [S3] OPEN:** `landing/tools/version-assets.mjs` hashes CRLF vs LF differently (Linux `--check` reports STALE on Windows-committed stamps).
- **`R2-T22-002` [S3] OPEN:** `landing/tools/check.mjs` & `contrast.mjs` hardcode `C:/dev/moussaid/web/package.json` and assume `index.html` DOM.
- **`R2-T22-003` [S3] OPEN:** `landing/tarifs.html` mobile menu `#mpanel` omits the Arabic switch link (present in `landing/ar-tarifs.html`).
- **`R2-EINV-002` [S3] OPEN:** `api/src/einvoice/ubl.ts` silently drops malformed `correctedInvoiceDate`, accepts `2026-02-30`, and does not validate `currency` format `^[A-Z]{3}$`.

---

## 5. What Could Not Be Tested / Environment Notes

- **Round 1 archive (`test-reports-round1-md.tar.gz`):** Not present in this fresh VM; Round 2 ran as a fresh full audit across all 31 areas (T01–T25, X1–X6) plus full verification of all 19 Round 1 fix branches against `main`.
- **`landing/tools/check.mjs` & `contrast.mjs`:** Hardcoded Windows path (`C:/dev/moussaid/web/package.json`) prevented direct execution on Linux; Tarifs FR/AR HTML, CSS, RTL, links, assets, and pricing grid were audited programmatically and by inspection instead.
- **VM ICU timezone data (`Africa/Casablanca` Nov 2026):** Pre-existing `api/test/voice-chat-prompt.test.ts:10` and `web/src/apps/comptabilite/__tests__/rapports.test.tsx` (`thisMonth('2026-11-30T23:30:00Z')`) observe UTC+0 instead of UTC+1 under this Linux VM's Node 24 ICU bundle (unrelated to any Round 2 changes).
- **Concurrent Postgres-only tests (`TEST_DATABASE_URL`):** PGlite-skipped concurrent tests were not run against a separate Postgres container; all PGlite `db`, `api`, `contract`, and `web` unit/integration suites ran on Node 24.22.3.
