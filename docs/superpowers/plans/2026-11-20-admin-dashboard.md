# Plan — Mosaid admin dashboard (back office for Mosaid staff)

Date: 2026-11-20 · Branch: `claude/admin-dashboard-483f5b` (= main `72f3052`) · Migrations: **0205–0209 only**
Author: dev-architect. Builders: dev-builder (Opus). Security QA: dev-qa (Sonnet) at every REVIEW STOP.
Depends on (last slice only): `docs/superpowers/plans/2026-11-20-credential-onboarding.md` (0193/0194, not on main).

## 1. For Ali — 10 lines

1. Today you manage companies by typing commands on the server. This plan gives you a private web page instead: `admin.mosaid.ma`.
2. It is a separate door from the customer app: its own address, its own small server program, its own database key. A customer account can never open it, and it can never open a customer's data.
3. You log in with your **e-mail and password** (12 characters minimum). Nothing else: no authenticator app, no code (Ali, 2026-11-20).
4. Every change (lock a company, extend a trial, switch AI on) asks for a short written reason. Wrong passwords are slowed down and locked out; a lost password is reset with a command on the server.
5. Everything staff do is written in a log that nobody can edit, and you can read it in the dashboard.
6. Staff see numbers and settings only (plan, trial end, users count, storage, AI cost). Never invoices, people, documents.
7. Screens: Companies, Demo requests, AI, System health, Journal (the log).
8. "Create company" and "print login sheet" come last, because they use the password work another session is building now.
9. Cost: 0 MAD. No new library, no outside account. One more small program on the same server (about 250 MB of memory).
10. You will need to do three things by hand at deploy time (I will give exact commands): add the DNS name `admin`, run one database script, put 2 new secrets in the env file.

## 2. What exists (read in the code)

| Thing | Where | What it means for us |
|---|---|---|
| Staff actions are CLIs on the migration login (`erp_migrator`, BYPASSRLS, owns the DB) | `api/src/cli/pg-db.ts` `openAdminDb(DATABASE_ADMIN_URL)`; `set-plan.ts`, `set-ai-switch.ts`, `create-company.ts`, `reset-owner.ts`, `demo-requests.ts`, `purge-*.ts` | That login must **never** sit in a network-facing process. The dashboard needs its own narrow door. |
| API login `erp_api` is NOINHERIT, member of `app_user` + `app_auth` only | `deploy/bootstrap.sql` | Model to copy: a new NOLOGIN role + a new login, member of that role only. |
| Narrow-role precedent: `app_notice_importer` + `erp_notice_importer` (EXECUTE on five functions, no table) | `db/migrations/0135`, `deploy/notice-importer-login.sql` | Same shape for `app_staff` / `erp_admin`. `erp_migrator` has no CREATEROLE: the role is made by a superuser script before migrating. |
| Plan: `companies.plan_state` trial/active/locked + `trial_ends_on`; access full/read_only/blocked is computed; `app.admin_set_plan` (invoker, granted to nobody) writes `company_plan_events` | `db/migrations/0060_plan_and_trial.sql`, `api/src/executor.ts` `applyPlanGate` | "Suspended" = `locked`. "Read-only" = trial ended < 30 days ago. No new column. |
| AI: `ai_usage`, `ai_budgets` (default 10 USD), `ai_doc_switches`, `app.set_ai_doc_switch`, `app.admin_set_ai_budget`, `app.admin_add_company_sector`; `PRICED_MODELS` | `db/migrations/0097`, `0140`, `0141`; `api/src/cli/set-ai-switch.ts`; `api/src/ai/client.ts` | Wrap, do not rewrite. Reuse `parseSetAiSwitchArgs` rules. |
| Demo requests: table RLS forced, owner policy; `app.admin_list_demo_requests` (granted to nobody); 12-month purge; CSV with injection guard | `db/migrations/0190–0192`; `api/src/cli/demo-requests.ts` `toCsv`, `csvCell` | No status column yet: 0208 adds it. Reuse `toCsv`. |
| Construction pack flag `companies.construction_pack`; owner-only `app.set_construction_pack` | `db/migrations/0175` | Staff switch = a new staff function on the same flag. Hides, never deletes. |
| Replay-safe writes: `client_events` + `app._event_begin` (lock, same hash -> same result, other content -> `invalid_event`) | `db/migrations/0047_money_events.sql` | Same pattern in `staff.admin_events` (no company key). |
| Trust boundary: one transaction, `SET LOCAL ROLE`, step-up 5 min (`STEP_UP_MS`) | `api/src/executor.ts` `inTransaction`, `runOp`, `stepUpFresh` | Reuse `inTransaction`; the role is `app_staff`. |
| CSRF guard: Origin list + custom header + `Sec-Fetch-Site`; `__Host-` cookies; sibling sub-domains are "same site" | `api/src/auth/web-guard.ts`, `api/src/http.ts` | Admin guard is stricter (same-origin only). |
| scrypt hasher with pepper, self-describing format, `dummy()` | `api/src/auth/pin.ts` `makePinHasher` | Works on main today: staff password uses it with its own pepper. |
| One Fastify server, error shape `{ code }`, rate limits per route | `api/src/server.ts`, `api/src/main.ts`, `api/src/config.ts` | Admin gets its own `buildAdminServer` + `main` + config loader. |
| Caddy: 4 sites, shared `security_headers`; compose: `db`, `migrate`, `api`, `web`; only Caddy reaches the API | `deploy/caddy/Caddyfile`, `deploy/docker-compose.prod.yml` | Add a 5th site and an `admin-api` service. |
| Backup status is a host file `/backup/last-status`; jobs are systemd timers through `deploy/mosaid.sh` | `deploy/scripts/ops/backup.sh`, `check-backup.sh`, `deploy/systemd/*` | Jobs report into the DB (heartbeats); the admin program mounts nothing. |
| Web: Vite, one entry `web/src/main.tsx`, `SessionGate`, views in `web/src/views/*`, `StepUpDialog`, security headers in `web/vite.config.ts` | `web/` | Second small entry, same components and styles. |
| Credential plan interface (not on main): `makePasswordHasher(pepper)`, `newTemporaryPassword()`, `app.issue_credentials(user, pw_hash, days)`, `createCompanyWithSeats(pool, hasher, …)`, `issueStaffSheet(pool, hasher, …)` in `api/src/cli/onboarding.ts` | coordinator message, plan §9/§11 | Used only in slice A8, behind `OnboardingPort` (§7). |

## 3. Decisions (with what was rejected)

### D1-bis. CHANGE 2026-11-20 (Ali: "admin dashboard just a login with email and password that's it") — supersedes the TOTP / step-up parts of D1, D3, §4, §5, §8
- Login = **e-mail + password** only. Password 12–128 characters (NFKC), scrypt `makePinHasher(STAFF_PEPPER)` (argon2id `password.ts` is not on main; the self-describing format allows a re-hash later). No TOTP, no `STAFF_TOTP_KEY`, no printed secret, no step-up on writes (no `step-up` route, no `step_up` argument in `staff._require`).
- Kept: counted-before-compared lock-out with slow-down (5 wrong -> 15 min, doubling, **capped at 1 h** so a stranger who knows the e-mail cannot shut Ali out for a day; an open session is never ended by an anonymous lock), per-IP and per-e-mail rate limits, `__Host-mo_adm` cookie + CSRF guard, session **12 h idle**, 7 days maximum, one live session, forced password change after a server-made temporary password, immutable journal, **written reason on every write**, customer wall, optional IP allow-list (off by default).
- Recovery: server command only (`npm run staff -- reset --email …` prints a temporary password). Staff: Ali alone (role `admin`).
- Risk accepted by Ali: a stolen or guessed password alone opens the dashboard (no second factor). Limits: rate limits, lock-out, journal, no business data, no staff creation online, IP allow-list ready to switch on.

### D1. Auth model — staff table, passphrase + authenticator code, no customer identity (superseded in part by D1-bis)
- New table `staff.staff_users`. A staff member is **not** a row in `users`, has no membership, no company.
- Login = one request with three things: login name, passphrase (14+ characters), 6-digit TOTP code (RFC 6238, 30 s, SHA-1, window ±1). Any failure answers the same `bad_credentials`.
- Passphrase hash: `makePinHasher(STAFF_PEPPER)` (scrypt, node:crypto, on main today). The stored format names its algorithm, so a later move to the credential plan's argon2id `PasswordHasher` is a re-hash at next login. **Staff login does not depend on the credential branch.**
- TOTP: about 60 lines of node:crypto (`createHmac('sha1')` + base32). The secret is stored encrypted (AES-256-GCM, key `STAFF_TOTP_KEY` in the admin program's environment only); the database never holds a usable secret. A used time-step is recorded (`totp_last_step`), so a code works once.
- Lock: counted before compared; 5 wrong tries -> 15 minutes, doubling to 24 h; per-IP rate limit; `dummy()` for unknown logins.
- Session: random 32 bytes, SHA-256 stored, cookie `__Host-mo_adm` (HttpOnly, Secure, SameSite=Strict, host-only). 8 h maximum, 30 minutes idle, one live session per staff member (a new login ends the old one).
- **Step-up for every write** — checked by the database, not only by Node: normal writes need a TOTP check within 5 minutes; **high** writes (lock/unlock a company, CSV export, reveal a phone, disable staff, create company, issue sheet) need a code typed for that action: the function *consumes* the step-up (valid 60 s, single use).
- Staff are created and reset only by a server CLI (`npm run staff -- create|reset|disable`). The dashboard can list and disable staff, never create one: a stolen session cannot mint a new admin.
- Roles: `lecture` (read), `exploitation` (+ plan, AI, demo requests), `admin` (+ lock, export, staff disable, onboarding).
- Rejected: a customer role "Mosaid staff" (one bug in a customer permission = whole platform); PIN + device like customers (6 digits is too weak here, device cookie adds little next to TOTP); WebAuthn hardware key now (needs a library or hand-written CBOR/COSE checks — **later**, the table has room: `staff.staff_keys`); SMS/e-mail codes (outside account, spend); reusing `password.ts` now (not on main).

### D2. Host and routing — its own host AND its own process
- `admin.mosaid.ma` (`ADMIN_DOMAIN`) in Caddy: static admin files + `/admin/v1/*` -> `admin-api:8081`. No other site proxies to 8081. The customer API (`api:8080`) registers **no** admin route.
- `admin-api` = same Docker image, entry `api/src/admin/main.ts`, own env, own DB login. Not published; only Caddy reaches it.
- Guard (stricter than `web-guard.ts`): `Host` must equal `ADMIN_DOMAIN`; `Origin` must equal `https://ADMIN_DOMAIN` on every non-GET; header `X-Mosaid-Admin: 1` on every `/admin/v1/*` call; `Sec-Fetch-Site`, when sent, must be `same-origin` (not `same-site`: `app.mosaid.ma` is a sibling). No Bearer accepted. No CORS.
- Optional IP allow-list `ADMIN_ALLOW_IPS` (CIDR list), enforced in Caddy (`remote_ip`) and again in the admin program. Default: empty = off (see Q2).
- Headers: `security_headers` + `Cache-Control: no-store` on everything + `X-Robots-Tag: noindex`; CSP same as the app.
- Rejected: `/admin` path on the customer API (same process and DB login hold both powers; an XSS on the app is same-origin with admin); VPN/SSH tunnel only (safest, but you could not use it from a phone or a new laptop; kept as the hardening option in Q2).

### D3. Database role model — `app_staff`, functions only, session checked inside the database
- New NOLOGIN role `app_staff`; new login `erp_admin` (NOINHERIT, NOBYPASSRLS, member of `app_staff` only). `erp_api` is **not** a member, so the customer API cannot `SET ROLE app_staff` even if fully taken over. `erp_admin` is not a member of `app_user`/`app_auth`.
- `app_staff` has **no privilege on any table**. It gets EXECUTE on functions in the new schema `staff` only. Those are SECURITY DEFINER (owner `app_owner`, pinned `search_path`), each returning a fixed list of metadata columns.
- Every `staff.*` function (except login) takes the session token hash first and starts with `staff._require(token_hash, min_role, step_up)`: it checks session, idle time, role, step-up, and returns the staff id. So the DB login alone, without a live staff session, reads nothing.
- Cross-company reads work because the definer owner `app_owner` owns the tables and RLS is not forced on `companies`, `memberships`, `ai_usage`, … (0170 note: "definer functions own the tables, RLS not forced"). Builder checks each table used; a forced table needs nothing from us (we do not read those).
- Writes wrap the existing admin functions (`app.admin_set_plan`, `app.set_ai_doc_switch`, `app.admin_set_ai_budget`, `app.admin_add_company_sector`); rules stay in one place.
- Rejected: giving `erp_api` the role (see D2); `DATABASE_ADMIN_URL` in the admin program (BYPASSRLS on the network); a BYPASSRLS read-only role (reads business data); RLS policies `TO app_staff` on business tables (one wrong policy = leak).

### D4. Web entry — second small entry in `web/`, built to its own folder
- `web/admin.html` + `web/src/admin/main.tsx`, built by `web/vite.admin.config.ts` to `web/dist-admin` -> `/srv/admin`. Reuses `web/src/views/*` (list, form, dialog, states), `styles/*`, French i18n (new namespace `admin`), the `StepUpDialog` look.
- The customer bundle contains no admin code (a build test greps `dist/` for `/admin/v1`).
- Rejected: hidden route inside the app (ships admin code to every customer, shares origin); a new package (second toolchain to keep up).

### D5. Support access (looking inside a customer's data) — **LATER, nothing built**
- v1 has no function that returns business rows; tests prove it. When needed: `staff.support_grants` (company, staff, reason, expires <= 60 min, owner notified, read-only, every read logged). Not in 0205–0209.
- One narrow exception in v1: the owner's and set-up employee's name are shown on the company page; the phone is masked (`+2126••••••12`) and "Afficher" is a high write-class action (code + reason, logged) — needed for the call-back before issuing a sheet.

### D6. Audit storage — `staff.audit_log`, written in the same transaction, append-only
- One row per admin action: who, when, action, company, target, reason (required, 10–500 characters, for every write), before/after as JSON (never a secret, password or code), client event id, IP, result.
- Written by `staff._audit(...)` inside each write function: no audit row = no change. Trigger refuses UPDATE/DELETE for every role. A meta-test reads every volatile `staff.*` function body and fails if it lacks `staff._audit`.
- `staff.auth_events`: logins, failures, lock-outs, step-ups, refused calls (wrong role).
- CLIs keep working and also write a row (`staff.audit_cli`, actor `cli`), so the journal is complete.
- Rejected: `public.audit_log` (company-scoped, readable by customers with `audit.view`); log files only (not visible in the dashboard, editable on the server).

### D7. What stays a CLI
`migrate`, `drive-backup`/`drive-restore`, all `purge-*`, `reset-owner`, `seed-demo`, staff creation. The dashboard shows their last result (heartbeats) and never runs them.

## 4. Data model

**Before migrating (superuser, once): `deploy/admin-login.sql`** — `CREATE ROLE app_staff NOLOGIN NOBYPASSRLS` if missing; `GRANT app_staff TO erp_migrator WITH ADMIN OPTION`; `CREATE ROLE erp_admin LOGIN NOINHERIT NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'admin_password'`; `GRANT app_staff TO erp_admin`. Same lines added to `deploy/bootstrap.sql` for new installs. 0205 creates `app_staff` when it can (test harness is superuser, under the 0038 advisory lock) and otherwise raises `app_staff_missing: run deploy/admin-login.sql`.

**0205_staff_core.sql** (REVIEW STOP: auth)
- Schema `staff` (USAGE to `app_staff` only). All tables: owner `app_owner`, RLS enabled + forced, one policy `TO app_owner`, no privilege for PUBLIC / `app_user` / `app_auth` / `app_staff` (add to the `rls-meta` allow-list like 0190).
- `staff.staff_users` (id, login unique lower-case, display_name, role `lecture|exploitation|admin`, pw_hash, pw_salt, pw_temporary, pw_set_at, totp_enc, totp_confirmed_at, totp_last_step, failed_count, locked_until, lock_count, active, created_at).
- `staff.sessions` (token_hash PK, staff_id, created_at, last_seen_at, expires_at, step_up_at, step_up_single boolean, revoked_at, ip).
- `staff.auth_events` (id, at, staff_id null, login_tried, kind, ip) — kinds: `login_ok`, `login_failed`, `locked`, `step_up_ok`, `step_up_failed`, `logout`, `refused`, `password_changed`.
- `staff.audit_log` (D6) + immutability trigger. `staff.admin_events` (client_event_id PK, kind, request_hash, result jsonb, staff_id, at).
- Functions (EXECUTE `app_staff`): `staff.begin_login(login, ip)` -> hash, salt, totp_enc, state (counts the try first); `staff.finish_login(login, ok, totp_step, token_hash, ip)`; `staff.session(token_hash)` -> id, name, role, must_change_password, step_up_fresh; `staff.logout`; `staff.begin_step_up(token_hash)` -> totp_enc; `staff.finish_step_up(token_hash, ok, totp_step, single)`; `staff.change_password(token_hash, pw_hash, pw_salt)`; `staff.audit_list(token_hash, filters, page)`; `staff.staff_list`; `staff.staff_disable_once`.
- Internal (no grant): `staff._require`, `staff._audit`, `staff._event_begin` / `_event_done`. Migration-login only: `staff.create_staff`, `staff.reset_staff`, `staff.audit_cli`.

**0206_staff_reads.sql**
- `staff.companies_list(token_hash, search, status, page)` -> id, name, plan_state, access (via `app._plan_access`), trial_ends_on, sectors[], construction_pack, created_at, active users count, last activity **day**, bytes_used, quota_bytes. `staff.company_get(token_hash, id)` -> same + plan event history + owner / set-up employee name + masked phone + AI switches + budget and month spend.
- `staff.reveal_phone_once(token_hash, event, company, user, reason)` (high, admin).
- `staff.ops_heartbeats` (job, at, ok, detail text <= 300) + `staff.record_heartbeat(job, ok, detail)` (migration login; called by `deploy/mosaid.sh` after backup, backup-check, each purge, import-notices, and a new 15-minute `health-beat`: disk free % of `/` and of the backup folder).
- `staff.server_flags` (key, value, at) + `auth.report_server_flags(sms bool, email bool, ai_client bool, inbox_reader text)` (EXECUTE `app_auth`; the customer API calls it once at start — yes/no only, never a key).
- `staff.health(token_hash)` -> `auth.last_migration()`, heartbeats, flags, `pg_database_size`, inbox items `failed` and stuck `reading` > 1 h (counts), last 7 `notice_import_runs` (dates, counts, stopped reason), demo requests `new` count.

**0207_staff_writes.sql** (REVIEW STOP: writes)
- `staff.set_plan_once(token_hash, event, company, state, trial_days, reason)` — to `locked` or from `locked` = high + admin; others exploitation. Calls `app.admin_set_plan` (note = reason).
- `staff.set_construction_pack_once(...)`, `staff.add_sector_once(...)`, `staff.set_ai_switch_once(token_hash, event, company, doc_type, enabled, model, pack_version, doc_sector, reason)`, `staff.set_ai_budget_once(...)`, `staff.set_storage_quota_once(...)` (wraps `app.admin_set_storage_quota`).
- Each: `_require` -> `_event_begin` (replay: same content -> first result; other content -> `invalid_event`) -> change -> `_audit` (before/after) -> `_event_done`.

**0208_staff_demo_and_ai.sql** (REVIEW STOP: personal data)
- `demo_requests` + `status` (`new|contacted|converted|rejected`, default `new`), `status_at`, `status_by` (staff id), `status_note` (<= 300), `company_id` (set when converted). `app.admin_list_demo_requests` and the purge keep working (CLI unchanged).
- `staff.demo_list(token_hash, status, since, page)`, `staff.demo_set_status_once(...)`, `staff.demo_export_once(token_hash, event, since, reason)` (high, admin; returns rows for `toCsv`; audit row holds the count, not the people).
- `staff.ai_usage_by_company(token_hash, month)` -> company, calls, ok/failed, tokens, cost micro-USD, limit, % used; `staff.ai_usage_company(token_hash, company, month)` -> per task and model, per day. Never `proposal_id`, never `user_id`.

**0209_staff_onboarding.sql** (REVIEW STOP: credentials; **needs 0193/0194 on main**)
- `staff.create_company_once(token_hash, event, company_name, owner jsonb, admin jsonb, pw_hash, days, demo_request_id null, reason)` and `staff.issue_sheet_once(token_hash, event, company, user, pw_hash, days, reason)` — both high + admin; thin definer wrappers over the credential plan's database functions. No password or hash in the audit row or in `admin_events.result`.
- If the credential work finishes without session-free SQL functions (see §7), this migration is where the smallest wrapper goes; **no rule is copied**.

## 5. API routes (admin program only; all under `/admin/v1`, cookie + guard, `{ code }` errors)

| Route | Role | Step-up |
|---|---|---|
| `POST /login` `{ login, password, code }`; `POST /logout`; `GET /session` | — | — |
| `POST /password` `{ current, next, code }` (forced at first login) | any | code in body |
| `POST /step-up` `{ code, single? }` | any | — |
| `GET /companies`, `GET /companies/:id` | lecture | no |
| `POST /companies/:id/plan`, `/pack`, `/sector`, `/storage-quota` | exploitation (lock/unlock: admin) | 5 min (lock/unlock: single) |
| `POST /companies/:id/reveal-phone` | admin | single |
| `GET /ai/usage?month=`, `GET /ai/usage/:companyId` | lecture | no |
| `POST /companies/:id/ai-switch`, `/ai-budget` | exploitation | 5 min |
| `GET /demo-requests`; `POST /demo-requests/:id/status` | lecture; exploitation | 5 min |
| `POST /demo-requests/export` -> `text/csv` | admin | single |
| `GET /health` | lecture | no |
| `GET /audit`, `GET /staff`; `POST /staff/:id/disable` | lecture; admin | single |
| `POST /companies` (create), `POST /companies/:id/sheet`, `POST /demo-requests/:id/convert` — slice A8 | admin | single |
| `GET /healthz` (no session; container health check only) | — | — |

Every write body carries `clientEventId` (uuid) and `reason`. Bodies are Zod schemas in `contract/src/admin.ts`. Unknown path -> 404 `not_found`. Body limit 16 KB.

## 6. Slices

Order is fixed. One builder per slice; no two slices touch the same file at once. Each ends with `npm --prefix api test`, `npm --prefix db test`, typecheck clean, output pasted.

**A1 — Database core (0205) + staff CLI.** Files: `db/migrations/0205_staff_core.sql`, `db/test/staff-core.test.ts`, `db/test/rls-meta.test.ts` (allow-list), `db/README.md`, `api/src/admin/totp.ts`, `api/src/admin/secrets.ts` (AES-GCM wrap, scrypt via `makePinHasher`), `api/src/cli/staff.ts`, `deploy/admin-login.sql`, `deploy/bootstrap.sql`.
Notes: `totp.ts` passes the RFC 6238 appendix B SHA-1 vectors. `staff create` prints the temporary passphrase and the base32 secret once (typed by hand into the authenticator app; no QR library). Done when: tests T1–T6, T16 pass.

**A2 — Admin server: config, guard, login, session, step-up.** Files: `api/src/admin/config.ts`, `server.ts` (`buildAdminServer`), `main.ts`, `guard.ts`, `auth-routes.ts`, `tx.ts` (`staffTx`: `inTransaction` + `SET LOCAL ROLE app_staff`), `contract/src/admin.ts`, `api/test/admin-auth.test.ts`, `api/test/admin-wall.test.ts`, `api/package.json` (scripts `start:admin`, `staff`).
Notes: config refuses to start without `DATABASE_ADMIN_API_URL`, `STAFF_PEPPER` (32+), `STAFF_TOTP_KEY` (32 bytes), `ADMIN_ORIGIN`; refuses a URL whose user is `erp_migrator` or `erp_api`. Reuse `ApiError`, `mapDbError`, the error handler shape, the logger redaction. Done when: T7–T15 pass.
**REVIEW STOP 1 (Sonnet security QA): A1 + A2 — auth, guard, role wall. Nothing else starts before it is closed.**

**A3 — Web entry + login + shell.** Files: `web/admin.html`, `web/vite.admin.config.ts`, `web/src/admin/{main.tsx,AdminApp.tsx,api.ts,session.tsx,LoginPage.tsx,StepUp.tsx,ReasonDialog.tsx,Shell.tsx}`, `web/src/i18n/fr/admin.json`, `web/package.json` (`build:admin`, `dev:admin`). Reuse `views/dialog`, `views/states`, `auth/AuthCard`, `styles/*`. Done when: unit tests for the login and step-up flows pass; build test "no `/admin/v1` string in `dist/`" passes.

**A4 — Companies (read) + System health (0206).** Files: `db/migrations/0206_staff_reads.sql`, `db/test/staff-reads.test.ts`, `api/src/admin/read-routes.ts`, `api/src/main.ts` (one call to `auth.report_server_flags` at start), `deploy/mosaid.sh` + `deploy/systemd/mosaid-health-beat.{service,timer}` (heartbeats), `web/src/admin/companies/*`, `web/src/admin/health/*` (reuse `views/list`, `views/form`). Done when: T17–T19, T24 pass.

**A5 — Company writes + Journal (0207).** Files: `db/migrations/0207_staff_writes.sql`, `db/test/staff-writes.test.ts`, `api/src/admin/write-routes.ts`, `api/src/admin/core/{plan.ts,ai-switch.ts}` (validation moved out of `cli/set-plan.ts` and `cli/set-ai-switch.ts`; the CLIs import it and call `staff.audit_cli`), `api/test/admin-writes.test.ts`, `api/test/set-ai-switch.test.ts` (still green), `web/src/admin/{companies/actions.tsx,audit/*,staff/*}`.
Notes (pack): the staff pack switch is not an op and adds no permission code, Checker subject or record type, so `contract/src/ops/pack.ts` and `app.construction_pack_codes()` are untouched; add one case to `api/test/construction-pack.test.ts`: staff turns the pack off -> a pack op answers `pack_off`, rows still there. Done when: T20–T23, T25 pass.
**REVIEW STOP 2 (Sonnet): every write — step-up, role, replay, audit, pack case.**

**A6 — Demo requests + AI screens (0208).** Files: `db/migrations/0208_staff_demo_and_ai.sql`, tests, `api/src/admin/demo-routes.ts`, `ai-routes.ts`, `api/src/admin/core/csv.ts` (`toCsv`/`csvCell` moved from `cli/demo-requests.ts`, CLI imports it), `web/src/admin/{demo,ai}/*`. Done when: T26–T28 pass; `demo-request.test.ts` and the purge test still green.
**REVIEW STOP 3 (Sonnet): personal data of prospects, CSV export, AI numbers leak nothing.**

**A7 — Deploy.** Files: `deploy/caddy/Caddyfile` (site `{$ADMIN_DOMAIN}`, optional `remote_ip` matcher), `deploy/docker-compose.prod.yml` (service `admin-api`: 256 MB, read-only, hardening anchor, no volume, health check on `/admin/v1/healthz`; `web` gets `ADMIN_DOMAIN` and the admin files), `deploy/web.Dockerfile`, `deploy/mosaid.env.example`, `deploy/install.sh`, `deploy/scripts/smoke.sh`, `deploy/scripts/localtest.sh`, `deploy/test/*`, `docs/deploy/README.md`. Done when: local test stack answers on `admin.localhost`; smoke checks T29–T31. **Nothing is deployed: Ali runs the deploy.**
**REVIEW STOP 4 (Sonnet): Caddy routes, env file, no secret in an image or a log.**

**A8 — Create company, login sheets, convert a demo request (0209) — only after credential-onboarding S1 + S3 are on main.** Files: `db/migrations/0209_staff_onboarding.sql`, `api/src/admin/onboarding-port.ts` (interface, §7), `api/src/admin/onboarding-credential.ts` (the one file that imports the credential modules), `api/src/admin/onboarding-routes.ts`, `web/src/admin/companies/{CreateCompany.tsx,SheetDialog.tsx}` (reuse the credential plan's `AccessSheetDialog` print layout), tests. Until then the two buttons are hidden behind `port === null`. Done when: T32–T35 pass.
**REVIEW STOP 5 (Sonnet): temporary passwords never stored, logged or replayed.**

**A9 — E2E + final architect review.** Playwright (§9), then dev-architect checks the result against this plan.

## 7. Interface with credential-onboarding (slice A8)

```ts
// api/src/admin/onboarding-port.ts — the only shape the admin code knows.
export interface OnboardingPort {
  createCompany(tx: StaffTx, a: { clientEventId: string; reason: string; company: { name: string };
    owner: { name: string; phone: string }; admin: { name: string; phone: string }; demoRequestId?: string }):
    Promise<{ companyId: string; ownerUserId: string; adminUserId: string;
              sheet: { login: string; temporaryPassword: string; expiresAt: string } | null }>; // null on a replay
  issueSheet(tx: StaffTx, a: { clientEventId: string; reason: string; companyId: string; userId: string }):
    Promise<{ login: string; temporaryPassword: string; expiresAt: string } | null>;
}
```
- The adapter uses `makePasswordHasher(pepper)` and `newTemporaryPassword()` from `api/src/auth/password.ts`, hashes in Node, and passes only the hash to `staff.create_company_once` / `staff.issue_sheet_once`.
- **Request to the credential session:** `createCompanyWithSeats` and `issueStaffSheet` take a pool on the migration login. The admin program has no such login. Their database work must be callable as one session-free SQL function each (for example `app.admin_create_company_with_seats(...)`, `app.admin_issue_credentials(company, user, pw_hash, days)`, granted to nobody) that both their CLI and our 0209 wrappers call. This is the only change we ask of them.
- A replay (same `clientEventId`) cannot return the password again (it is not stored): it answers `sheet: null` and the screen says "déjà créé — réimprimer une fiche" (a new sheet = a new audited action).
- The admin program must hold the customer password pepper to make hashes the customer API accepts (risk R4).

## 8. Tests (each is an acceptance line)

Auth and wall (A1–A2)
- T1 `app_staff` has no privilege on any table or sequence in any schema (catalog query).
- T2 Every function `app_staff` may EXECUTE is in schema `staff`, SECURITY DEFINER, pinned `search_path`; `app_user` / `app_auth` / PUBLIC may execute none of them (except `auth.report_server_flags` for `app_auth`) and read no `staff` table.
- T3 Every `staff.*` function except `begin_login` / `finish_login` answers `no_session` for an unknown, expired, idle (> 30 min) or revoked token hash.
- T4 Wrong role -> `forbidden_role` + a `refused` event. T5 Write without step-up -> `step_up_required`; after 5 min 1 s -> refused; a high write right after a normal step-up (not single) -> refused; a single step-up is consumed by one high write.
- T6 A TOTP time-step is accepted once; RFC vectors; lock after 5 failures; unknown login costs the same hash work.
- T7 Customer server: every `/admin/*` path -> 404; `REGISTRY` has no `staff.`/`admin.` op; `erp_api` -> `SET ROLE app_staff` fails (real logins, `deploy/test`).
- T8 Admin server: a valid **customer session** (cookie or Bearer) -> 401 `no_session`; a **customer device** cookie -> ignored; `/v1/op/*`, `/v1/web/*`, `/v1/files/*`, `/mcp` -> 404.
- T9 Cross-host: `Host` other than `ADMIN_DOMAIN` -> refused; `Origin: https://app.mosaid.ma` -> 403 `bad_origin`; `Sec-Fetch-Site: same-site` or `cross-site` -> 403; missing `X-Mosaid-Admin` -> 403; all before any DB call.
- T10 Cookie is `__Host-mo_adm`, HttpOnly, Secure, SameSite=Strict, no Domain; never in a body. T11 Login answers are identical for wrong login / wrong password / wrong code. T12 A new login ends the previous session. T13 First login forces a password change; nothing else answers until done. T14 IP allow-list set -> other IPs 403. T15 No log line holds a password, code, token or TOTP secret (captured log stream).
- T16 `staff.audit_log`: UPDATE / DELETE refused for every role, the owner included.

Reads (A4, A6)
- T17 Canary test: seed a company with a customer, an invoice, an employee, a document, an inbox note, each holding the marker `CANARY-7Q`; call **every** GET route; no answer contains the marker. T18 Phone is masked in `company_get`; reveal needs admin + single step-up + reason, and writes an audit row.
- T19 Status mapping: trial / read-only (day end + 1) / blocked (end + 31) / active / locked match `app._plan_access`. T24 Health returns yes/no flags only; no env value.
- T26 Demo list and status changes; purge and the public form still pass. T27 CSV export: admin + single step-up, formula-injection guard kept, audit row has the count only. T28 AI usage answers carry no `proposal_id` / `user_id`.

Writes (A5, A8)
- T20 Each write: one audit row with who / when / action / reason / before / after, in the same transaction (a forced failure after the change rolls back both). T21 Meta: every volatile `staff.*` function body contains `staff._audit`. T22 Replay: same `clientEventId` + same body -> same answer, one change, one audit row; same id + other body -> `invalid_event`. T23 Reason missing or < 10 characters -> `invalid_input`. T25 Pack off by staff -> `pack_off` for the customer, data intact; AI switch on with an unpriced model for `marches_*` -> refused.
- T32 Create company: seats as the credential plan defines; the sheet is returned once. T33 No password or hash in `audit_log`, `admin_events`, logs. T34 Replay returns no password. T35 Convert sets the demo request `converted` + `company_id` in the same transaction.

Deploy (A7): T29 `app.` / `api.` / `mcp.` hosts answer 404 for `/admin/v1/*`; T30 `admin.` host answers 404 for `/v1/*`; T31 headers on `admin.` match `SECURITY_HEADERS` + `no-store`.

## 9. E2E scope (Playwright, `web/e2e/admin/`, own config `playwright.admin.config.ts`, real admin server on a test DB)
1. Login (passphrase + generated TOTP) -> forced password change -> shell.
2. Companies list -> open one -> extend trial: reason + code -> status changes -> Journal shows the line.
3. Lock a company (single code) -> the customer app (second browser context) shows the blocked screen -> unlock.
4. AI: switch a document type on, set a budget; usage table shows seeded numbers.
5. Demo requests: mark contacted; export CSV (download exists, header row right).
6. Wall: a customer logged into the app opens `/admin/v1/companies` on the app host -> 404; staff cookie sent to the app host does nothing.
7. Idle session -> back to login. Role `lecture` sees no write button and gets 403 by direct call.
8. (A8) Create company -> printable sheet -> the new set-up employee logs into the customer app.

## 10. Risks

- R1 **One staff account taken over = every company can be locked.** Limits: TOTP, single-use step-up on lock, journal, no business data, no staff creation online. A hardware key (later) closes phishing.
- R2 A definer function that returns too much. Limits: fixed column lists, T17 canary on every route, T1/T2 catalog tests, QA at each stop.
- R3 `erp_migrator` cannot create roles: forgetting `deploy/admin-login.sql` stops the migration with a clear message (nothing half-applied). Written in the deploy README and `install.sh`.
- R4 Slice A8 puts the customer password pepper in the admin program. Accepted (needed to print sheets); the alternative is keeping creation as a CLI.
- R5 Credential branch changes its function names or keeps SQL in TypeScript: only `onboarding-credential.ts` and 0209 move; A1–A7 are unaffected.
- R6 Migration numbers: 0205–0209 are all used. Any extra need = ask the coordinator, never reuse a number.
- R7 Heartbeats depend on `mosaid.sh` being updated on the server; until then Health shows "inconnu", never a false green (a beat older than its period x 2 is shown as late).
- R8 Lost authenticator phone: reset is a server CLI only. With one staff member, keep the printed TOTP secret in a safe place (Q4).
- R9 Clock drift on the server breaks TOTP: window ±1 step; Health shows server time.

## 11. Costs
0 MAD. No new dependency (TOTP, AES-GCM, scrypt = node:crypto). No outside account. Server: +1 container, about 256 MB. One DNS record `admin` (free with the domain). Let's Encrypt certificate: automatic, free.

## 12. Questions for Ali — answered 2026-11-20 (via the lead session)

Answers: 1 `admin.mosaid.ma` yes · 2 open internet, IP allow-list as a setting (off) · 3 Ali alone · 4 **changed: e-mail + password only, no authenticator; lost password = server command** · 5 owner phone masked, shown with a reason (logged; no code) · 6 no customer-visible journal for now.

Original questions:

1. **Address.** `admin.mosaid.ma`? Default: yes. (A less guessable name adds little; the wall is the login.)
2. **Who can reach the page.** (a) anyone on the internet, protected by passphrase + code [default]; (b) only from IP addresses you list (needs a fixed IP at the office); (c) only through a private tunnel (safest, more setup on each device). Default: (a), with (b) ready as a setting.
3. **Staff today.** Only you (role admin), or others too? Default: you alone; roles `lecture` / `exploitation` exist for later.
4. **Lost phone.** OK that the only way back in is a command on the server, and that you keep the printed authenticator secret in a safe? Default: yes.
5. **Phone numbers.** Owner phone masked, shown in full only with a code + reason (logged)? Default: yes.
6. **Should the customer's owner see when Mosaid changed something on his company** (plan, AI, pack) in his own app? Default: not now; the journal is ours only. Easy to add later.
