READY R2-T14-001 [S2] Gate Marches email digests (M1/M2) and mail.prefs_set on construction_pack
Branch: gemini/fix-R2-T14-001   Commit: 464b397a9ce5a2b9db51b0fcf8d01c9ebb8aa963   Based on main: 5a429eb
Migration: 0406_mail_marches_pack_gate
Root cause: `app.mail_members`, `app.mail_m1_data`, `app.mail_m2_data` (0204) and `app.mail_prefs_set`/`get` (0202) checked `tenders.view` without checking `companies.construction_pack = true`, allowing Marchés digests to send and `marchesDigest` to be enabled while the construction pack was OFF.
Fix: `db/migrations/0406_mail_marches_pack_gate.sql` gates `mail_prefs_get` (`marchesDigest`/`canMarches`), `mail_prefs_set` (raises `pack_off` when setting `marchesDigest = true` while pack off, preserves stored rows when toggling), `mail_members`, `mail_m1_data`, and `mail_m2_data` on `construction_pack = true`. Mapped PL/pgSQL `pack_off` to HTTP 403 in `api/src/errors.ts`. Bumped `api/test/health.test.ts`.
Tests: new tests in `db/test/mail-tables.test.ts`, `db/test/mail-marches.test.ts`, `api/test/mail-ops.test.ts`; db `mail*.test.ts` 43/43, api `mail*` + `construction-pack` + `health` 73/73, tsc clean.
Risk: Low — non-Marchés mail preferences (`ownerSummary`) remain unaffected; turning pack back on restores stored preferences.
