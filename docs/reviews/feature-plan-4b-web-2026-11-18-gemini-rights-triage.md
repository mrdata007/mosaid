# Triage — Gemini rights review of `feature/plan-4b-web` (615511f), 2026-11-18

Review: `docs/reviews/feature-plan-4b-web-2026-11-18-gemini-rights.md` (static, nothing run).
Branch: `claude/fix-rights-review-70300f`. Fixes: `db/migrations/0150_gemini_rights_highs.sql`,
`db/migrations/0151_gemini_rights_site_tasks.sql`, `api/src/auth/web-guard.ts`.
Tests: `db/test/gemini-rights-highs.test.ts`, `db/test/gemini-rights-mediums.test.ts`,
`api/test/web-login.test.ts` (case "Gemini rights M4").

Method: every claim checked against the LIVE definition (highest-numbered migration defining the
function / policy), the role templates in `db/src/permissions.ts` and `DECISIONS.md`. Highs checked by
the builder; Mediums / Lows by a separate read-only checker (notes:
`side-session-notes/.../rights-verify-M-L.md`), spot-checked by the builder.

Verdicts: **CONFIRMED** (real, reachable), **DESIGN** (the code does what a written decision says),
**FALSE** (the claim is wrong), **UNSURE**. Ids H1..H6, M1..M8, L1..L2 in review order.

## Highs

| Id | Sub-claim | Verdict | Evidence | Action |
|---|---|---|---|---|
| H1 | Non-owner `admin` covers the `admin` role (`_covers_role` subset test, no `users.manage` block) -> PIN reset, phone code, unlock, deactivate, move, revoke phones of a peer admin; create more admins | CONFIRMED | `0039_people_and_setup.sql:82-93` (`_covers_role`), callers `0039:97`, `0041:203,218,238,402`; admin template = every code but costs (`db/src/permissions.ts:166`) | FIXED 0150 H1a: a non-owner never covers a role holding `users.manage` (owner manages admins). Tests: `gemini-rights-highs` H1 (3 cases); `people-and-setup.test.ts` 2 expectations updated |
| H1 | `set_discount_limit`: peer gives 100 % to another person | CONFIRMED | `0089_price_lists.sql:553-604` (only self / own role blocked) | FIXED 0150 H1b: non-owner must cover the target and stay <= `my_max_discount_bp()`. Test H1 "discount limits"; `price-lists.test.ts` updated (admin needs a limit from the owner first) |
| H1 | Four-eyes bypass with a second account | CONFIRMED in part | Any `users.manage` holder can create a staff account he controls; with the fix he can no longer create one holding `users.manage`, but he can still create e.g. a Checker if he holds `text.check` | LEFT: inherent to delegated user admin. Your call (see end) |
| H2 | Requester approves own `company_legal` / `customer` / `supplier` / `invoice` check | DESIGN | `0100_tender_check_subjects.sql:35-84`; DECISIONS 2026-11-17 row 34 "Checker may approve what they entered themselves (pilot)"; `0024:12` "[Call: small pilot]" | NOT FIXED (Ali's decision). Your call |
| H2 | A edits a tender, B requests, A approves | CONFIRMED (no editor tracking on tenders) | `0068_tenders.sql:111-150` (no `updated_by`); only `requested_by` checked | NOT FIXED: needs editor tracking per revision; a design change, listed |
| H3 | Bill hash omits `receipt_line_id`, `project_id` | DESIGN | `0075_bill_without_file.sql:31-32` ("Not hashed: receipt_line_id (confirmation may match lines to the receipt it makes), project_id (assignable after confirmation)"); `0026:149` lets `project_id` change even after posting; `achats` holds `stock.post` (`permissions.ts:174`) so unmatching gives no new right. Adding `receipt_line_id` to the hash would break every confirm (`0099:767-784` sets it before the trigger runs) | NOT FIXED |
| H3 | Tender: waive a paper (`not_applicable`) after approval | CONFIRMED | `0068:1655` touch ignores `not_applicable` | FIXED 0150 H3b |
| H3 | Tender: `tender_requirement_attach` after approval | DESIGN | `0068:1682-1683` "Allowed until the result (papers asked from the winner come after the filing)"; file not in the Checker snapshot | NOT FIXED |
| H3 | Tender: header change after approval | CONFIRMED (nature only) | `_tender_apply_fields` returns true for the snapshot fields except `nature` (`0068:1052-1054`; snapshot `0068:1185`) | FIXED 0150 H3c |
| H3 | Guarantee: `amount_reason` / scan / status change keeps approval | CONFIRMED (amount_reason in snapshot; scan replaced/removed); status: FALSE (a_constituer cannot be checked, request needs active) | `0068:2154-2156`, snapshot `0068:2273-2275` | FIXED 0150 H3d (amount_reason; scan replaced or removed; the first scan attached does not re-open) |
| H3 | Worker identity cleared (CIN + CNSS null) keeps "approved" | CONFIRMED | `0080_site_attendance.sql:319-322`; status = latest check (`0080:1362`) | FIXED 0150 H3a |
| H4 | `can_see_site` missing on `locations` / `stock_levels` / `stock_movements` reads | CONFIRMED | `0005:98`, `0006:128`, `0030:54` | OWNED BY MONEY-STOCK SESSION (`claude/nervous-ptolemy-49288d`, its `0141_gemini_c_site_rls`) |
| H4 | `transfers.*`, `batches.suggest`, `list_receipts` | CONFIRMED, covered by the same fix | `suggest_batches` is SECURITY INVOKER (`0027:96-120`); transfer / receipt reads are registry SQL as `app_user`; all read the three tables under RLS | OWNED BY MONEY-STOCK SESSION (falls under 0141). No `list_transfers` / `get_transfer` SQL functions exist (review names wrong) |
| H4 | `locations.save` with `kind` omitted renames / deactivates a site store | CONFIRMED | `0041_auth_hardening.sql:528-555` | FIXED 0150 H4 (site store: only `sites.manage` on a site he sees) |
| H5 | Drive `Chantiers` folders readable by every `drive.view` role | DESIGN | `0079_chantiers.sql:45-48` "No folder rule is set: the Drive rules apply as they are." | NOT FIXED. Your call (site wall on site folders?) |
| H5 | Site A chief reads Site B Drive folders | FALSE | `chef_chantier` has no `drive.view` (`permissions.ts:252`) | — |
| H5 | `drive.manage` self-grant on RH / Marchés / closed folders | CONFIRMED | `0064_drive.sql:1392-1433`; a rule skips the root gate (`0101:109-126`) | FIXED 0150 H5: non-owner may not set rules where his level is `none`, nor raise his own level. Owner rules on RH still decide (Ali decision 16) |
| H5 | `_drive_doc_for_write` ignores `owner_id` | DESIGN | Drive is shared: folder level `write` = may change its documents (`0064:24-26` rights model) | NOT FIXED |
| H6 | `timesheet_validate` lets a user approve his own hours | CONFIRMED | `0066_project_tasks_and_timesheets.sql:1193-1222`; production holds log + approve (`permissions.ts:243-245`) | FIXED 0150 H6 (own employee lines; owner excepted). Lines he logged for someone else: still allowed (Your call) |

## Mediums

| Id | Sub-claim | Verdict | Evidence | Action |
|---|---|---|---|---|
| M1 | Tasks / assignees / timesheet lines of other sites readable | CONFIRMED | `0066:316-328` | FIXED 0151 (RLS, `app._hidden_site_projects()`); test `gemini-rights-mediums` |
| M1 | Writes (tasks.create, timesheets.log) on another site; `_require_open_project` ignores site + `chantiers.archived` | CONFIRMED | `0023:44-62`, `0066:858,1059` | LEFT: `_require_open_project` is shared by sales / invoices / expenses (Ventes must invoice a site); needs a separate task/timesheet guard |
| M1 | `projects.journal`, chatter on project / task | CONFIRMED in code, not reachable by template roles without `projects.manage` | `0066:1460`, `0068:2552-2562` | LEFT (custom roles only) |
| M1 | Draft bill / expense tagged to another site | CONFIRMED, low (a tag, no read) | `0026:289`, `0034:260` | LEFT |
| M2 | `kind='document'` files readable with any of sales / purchases / expenses view | CONFIRMED | `0064:515-526` | LEFT: needs a domain column on `files` + backfill (M-L); needs a file id |
| M2 | Catalog / material photos (incl. site attendance / request photos) readable by every member | DESIGN (`0040:5-6`) | — | LEFT |
| M2 | `text.check` path | FALSE | not in the policy | — |
| M3 | `checks.get` shows live bill prices to the Checker | DESIGN | `0076:18-21` (the Checker reads the bill it approves) | NOT FIXED |
| M3 | `text.check` requires only `partners.view`; ID checks need only `text.check` | CONFIRMED, low | `permissions.ts:47`; Checker template already holds `employees.view`; only the owner edits roles | LEFT |
| M4 | `Sec-Fetch-Site: same-site` GETs pass the web guard | CONFIRMED | `api/src/auth/web-guard.ts:37` | FIXED: only `same-origin` / `none` / absent pass for cookie requests (the web is served from the API origin; Vite proxies in dev) |
| M4 | GET writes `drive_events` | CONFIRMED (DECISIONS "no GET may change data") | `api/src/files/routes.ts:297,344` | LEFT: the download log is the audit; moving it off GET is a design change |
| M5 | No `stepUp` on stock.post, runs.close, usages.confirm / reverse, employees.set_wage, workers.accept / save | CONFIRMED | `contract/src/ops/*` | OWNED BY MONEY-STOCK SESSION (its "M10a" adds them; same files) |
| M5 | No `stepUp` on `checks.decide`, `attendance.sheet_validate` | CONFIRMED | `contract/src/ops/partners.ts`, `attendance.ts` | LEFT: a PIN on every Checker click is a UX call; `attendance.ts` is also being edited by the money-stock session. Your call |
| M5 | `attendance.correct_day` | FALSE | the op is `attendance.day_correct` and has stepUp | — |
| M5 | `POST /v1/auth/enrolments` without per-IP / per-device limit | CONFIRMED, low | `api/src/auth/routes.ts:233`; op has stepUp; a code is useless until scanned | LEFT |
| M6 | Unsigned draft sheet blocks other sites (`worker_busy`) | CONFIRMED | trigger `0080:596-604` (no `_check_worker_free`) | LEFT: cross-site cap is a written rule (`0080:58`); changing draft vs signed precedence is a design call |
| M6 | `employees.faces` lists every employee id; roster leaks `noCnss` / `trade` | CONFIRMED, small data | `0105:297-308` | LEFT |
| M7 | `drive.events.list` shows file names of folders the reader cannot open | CONFIRMED | `api/src/registry/drive.ts:388-409`; needs `audit.view` (not in the admin template) | LEFT (owner-level readers only today) |
| M7 | `audit_log`, `ai_proposals`, `log_ai_proposal`, `add_*_open_item` guards | CONFIRMED in SQL, no API path | `0013`, `0042:135-231` | LEFT (defence in depth; review name `audit_log_company` does not exist) |
| M8 | PDF row per render, `drive_events` writes, enrolment in `read_only` | DESIGN (pinned by `api/test/plan-trial.test.ts`) | — | NOT FIXED |
| M8 | Any `chatter.post` user completes / cancels / reschedules others' activities | CONFIRMED | `0045_chatter.sql:396-472` | LEFT: no written rule either way (Odoo lets the team close activities). Your call |

## Lows

| Id | Verdict | Evidence | Action |
|---|---|---|---|
| L1 `chantier_progress` weighted by planned amounts | CONFIRMED (names in review wrong: `project_lots`, no `sites.progress`) | `0079:794-824` | LEFT |
| L2 early tables writable by `app_user` | PARTLY FALSE (users, production_runs, material_usages, ai_proposals, step_events, item_barcodes are SELECT-only; no `users_update_self`); items / products / locations / employees keep permission-gated RLS writes, no API path | `0005`, `0013` | LEFT |
| L2 `phone_taken` cross-company oracle | CONFIRMED (stepUp present) | `0041:422` | LEFT |

## Appendix (Hunt 1 table)

The 141 rows were read against the findings above. Rows marked **finding** map to H1 (`_covers_role`,
`_guard_person` and its callers, `list_assignable_roles`, `create_member`, `create_enrolment`:
fixed through `_covers_role`), H5 (Drive functions: `set_access` fixed; the `Chantiers` and
`owner_id` parts are DESIGN), M1 (`task_archive`, chatter / activities: left), M8
(`redeem_enrolment`: DESIGN; activities: left). Rows marked "intended" were not re-litigated.
`app.text_check_get` (M3), `log_ai_proposal` / open-item functions (M7): see above.

## Other things found

- `db/test/pointage-ops.test.ts:154` fails on the base commit too (Checker's level on the RH folder is
  `none` since 0101 moved the RH root to `employees.edit`, the 0105 test still expects read). Not
  touched here.

## Calls decided (2026-11-19)

Ali: "for all my calls, choose what's logical". Each "Your call" above is settled in DECISIONS.md
(2026-11-19 row); none needs new code:

- H1 peer admins: keep the 0150 rule (only the owner manages `users.manage` holders). An admin
  creating a Checker-style account stays possible: it is what delegated user admin means.
- H2 self-approval: kept for the pilot (2026-11-17 rule); revisit with a second Checker.
- H5 Drive site folders: stay open (0079). M1: production sees site tasks / hours only as a site member.
- M5 PIN on `checks.decide` / `attendance.sheet_validate`: no.
- M8 activities: anyone who may edit the record may close them (kept as is).
- H6 timesheets: own hours blocked (0150); hours logged for the crew may be approved by the logger.
