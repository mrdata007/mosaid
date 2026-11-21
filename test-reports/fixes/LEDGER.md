# Mosaid Break-and-Fix Loop — Round 2 Ledger

Base `main` SHA: `5a429eb` (highest migration on `main`: `0262_bank_accounts.sql`)
Round 2 migration range: `0400`–`0449` (used: `0400`–`0409`)

## Round 1 Retests (14 Merged + 5 Dropped)

| ID | Round 1 Disposition | Round 2 Verdict on `5a429eb` | Notes |
|---|---|---|---|
| T01-002 | Merged | FIXED | `api/test/construction-pack.test.ts` 12/12 passed |
| T04-001 | Merged | FIXED | `api/test/purchasing-flow.test.ts` 3/3 passed |
| T05-002 | Merged | FIXED | `db/test/stock-prod-ops.test.ts` 13/13 & `api/test/stock-writes.test.ts` 10/10 passed (follow-up `R2-T05-001` fixed in `0407`) |
| T07-002 | Merged | FIXED | `db/test/tender-notice-refresh.test.ts` 11/11 passed |
| T08-002 | Merged | FIXED | `db/test/decomptes.test.ts` 25/25 & `api/test/contracts-flow.test.ts` 18/18 passed |
| T09-001 | Merged | FIXED | `db/test/site-stock-privacy.test.ts` 15/15 & `api/test/site-stock-privacy.test.ts` 10/10 passed |
| T11-001 | Merged | FIXED | `db/test/drive-cancelled-keep.test.ts` 6/6 & `api/test/drive-cancelled.test.ts` 5/5 passed |
| T15-002 | Merged | FIXED | `db/test/money-a3b.test.ts` 18/18 & `api/test/money-a3b.test.ts` 16/16 passed |
| T15-003 | Merged | FIXED | `db/test/money-a3b.test.ts` 18/18 & `api/test/money-a3b.test.ts` 16/16 passed (follow-up `R2-T15-001` fixed in `0408`) |
| T19-004 | Merged | FIXED | `db/test/contract-dossier.test.ts` 20/20 & `api/test/contract-dossier.test.ts` 4/4 passed |
| T21-001 | Merged | FIXED | `db/test/sales-reps.test.ts` 19/19 & `api/test/reps-flow.test.ts` 7/7 passed |
| X1-001 | Merged | FIXED | `db/test/projects-site-visibility.test.ts` 11/11, `api/test/projects-site-visibility.test.ts` 7/7, `db/test/project-tasks-rights.test.ts` 12/12 passed (follow-ups `R2-T12-001` & `R2-T11-001` fixed in `0404`/`0405`) |
| X2-003 | Merged | FIXED | `db/test/achats-a3d.test.ts` X2-003/0249 tests passed |
| X3-003 | Merged | FIXED | `web/src/auth/__tests__/auth.test.tsx` 35/35 passed |
| T07-001 | Dropped (already fixed) | FIXED | `api/test/notices-ops.test.ts` 9/9 & `db/test/tender-notice-refresh.test.ts` 11/11 passed |
| T08-001 | Dropped (already fixed) | FIXED | `api/test/construction-pack.test.ts` 12/12 & `web/src/apps/verification/__tests__/verification.test.tsx` 45/45 passed |
| T19-003 | Dropped (already fixed) | FIXED | `db/test/contracts.test.ts` 16/16, `api/test/contracts-flow.test.ts` 18/18, `web/src/apps/marches/__tests__/contracts.test.tsx` 19/19 passed |
| T23-001 | Dropped (already fixed) | FIXED | `db/test/imports.test.ts` 13/13 & `api/test/imports-fixes-a.test.ts` 11/11 passed |
| T24-001 | Dropped (already fixed) | FIXED | `db/test/company-seats.test.ts`, `db/test/staff-onboarding.test.ts`, `api/test/company-seats.test.ts` 11/11 passed |

## Round 1 BLOCKED Dispositions

| ID | Severity | Branch | Commit | Migration | State |
|---|---|---|---|---|---|
| T14-001 | S2 | — | — | — (0221 on main) | CLOSED |
| T02-001 | S2 | — | — | — | BLOCKED (waiting on Ali) |
| X2-002 | S2 | — | — | — | BLOCKED (waiting on Ali) |
| T03-001 | S2 | `gemini/fix-T03-001` | `c16beb1` | `0400_cash_register_create_once.sql` | READY |
| X5-001 | S1 | `gemini/fix-X5-001` | `337d0bc` | `0401_face_files_encrypted.sql` | READY |
| X1-005 | S1 | `gemini/fix-X1-005` | `76d5250` | `0402_worker_read_rights_and_stock_post_once.sql` | READY |

## Round 2 New Findings & Fixes

| ID | Severity | Area | Branch | Commit | Migration | State |
|---|---|---|---|---|---|---|
| R2-T02-001 | S1 | Ventes / Stock — credit note `return_to` mints phantom stock on undelivered orders | `gemini/fix-R2-T02-001` | `99194f5` | `0403_credit_note_delivered_ceiling.sql` | READY |
| R2-T17-001 | S1 | MCP & Voice Chat — `totaux(marges_devis)` leaks mfg costs & labour | `gemini/fix-R2-T17-001` | `e562af6` | none | READY |
| R2-T12-001 | S1 | Projets / Chantiers — `0066` `SECURITY DEFINER` RPCs bypass `can_see_project` | `gemini/fix-R2-T12-001` | `427f4ec` | `0404_project_rpc_site_visibility.sql` | READY |
| R2-T11-001 | S2 | Drive / Chatter — `app.chatter_require` bypasses `can_see_project` for project/task | `gemini/fix-R2-T11-001` | `f0831cc` | `0405_chatter_project_visibility.sql` | READY |
| R2-T14-001 | S2 | Pack / Marchés Mail — digests (`0204`) & `mail.prefs_set` ignore `construction_pack = false` | `gemini/fix-R2-T14-001` | `464b397` | `0406_mail_marches_pack_gate.sql` | READY |
| R2-T03-001 | S2 | Comptabilité — `vat.summary` HTTP 500 when supplier bill line has `vat_rate_bp = NULL` | `gemini/fix-R2-T03-001` | `7157d35` | none | READY |
| R2-T05-001 | S2 | Inventaire — document posting (`_post_stock_movement`) bypasses inactive location check | `gemini/fix-R2-T05-001` | `3c62591` | `0407_stock_post_active_location.sql` | READY |
| R2-T15-001 | S2 | Vérification — `checks.decide` skips live rev check when `expectedRev` omitted | `gemini/fix-R2-T15-001` | `e358303` | `0408_checks_decide_live_rev.sql` | READY |
| R2-X5-001 | S2 | Privacy / Audit — `audit_read_rules` omits price/bank tables; plaintext RIB in audit | `gemini/fix-R2-X5-001` | `c2f8552` | `0409_audit_read_rules_and_rib_mask.sql` | READY |
| R2-EINV-001 | S2 | E-invoice UBL 2.1 — negative centimes, empty TaxTotal, TaxExemptionReason on S, E/Z mismatch | `gemini/fix-R2-EINV-001` | `3aaeb1f` | none | READY |
| R2-VOICE-001 | S3 | Voice Chat — `company.enable_voice_chat` flips DB flag while `VOICE_CHAT=off` | `gemini/fix-R2-VOICE-001` | `c575038` | none | READY |
| R2-T22-001 | S3 | Landing — `version-assets.mjs` hashes CRLF vs LF differently (Linux `--check` STALE) | — | — | — | OPEN (S3) |
| R2-T22-002 | S3 | Landing — `check.mjs`/`contrast.mjs` hardcode `C:/dev/moussaid/web/package.json` & `index.html` DOM | — | — | — | OPEN (S3) |
| R2-T22-003 | S3 | Landing — `tarifs.html` mobile menu `#mpanel` omits Arabic language switch link (present in `ar-tarifs.html`) | — | — | — | OPEN (S3) |
| R2-EINV-002 | S3 | E-invoice — `correctedInvoiceDate` silently dropped when malformed; `ISO_DATE_RE` allows `2026-02-30`; `currency` not validated `^[A-Z]{3}$` | — | — | — | OPEN (S3) |
