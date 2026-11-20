# Automatic E-mail Notifications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mosaid sends scheduled e-mails by itself: payment reminders, quote follow-ups and monthly statements to customers, a daily summary to owners, and new-tender and recommendation digests to opted-in members.

**Architecture:** One CLI job (`send-notifications`) run by one daily systemd timer. It reads what is due through narrow `SECURITY DEFINER` functions (login `erp_mailer`, no table grants), writes an outbox row first, then sends through one general `Mailer` that reuses Ali's Brevo settings (`RECOVERY_EMAIL_*`). The outbox key makes each e-mail go out at most once per period. Nothing leaves unless a company's master switch is on and the keys exist.

**Tech Stack:** TypeScript (api, contract, web), PostgreSQL migrations + vitest (`createTestDb`), Fastify public route, systemd, Docker compose. **No new dependency.**

**Spec:** `docs/superpowers/specs/2026-11-20-email-notifications-design.md` (approved by Ali 2026-11-20). Read it first; where this plan refines it (outbox statuses, master switch off = skipped), the spec is updated to match.

## Global Constraints

- Work only in worktree `C:\dev\moussaid\.claude\worktrees\email-notifications`, branch `claude/email-notifications` (from main 72f3052). Never push, never merge to main, never touch the main checkout.
- Migrations **0201, 0202, 0203, 0204 only**. After merging latest main, set the last-migration pin in `api/test/health.test.ts` to the highest migration file present (expected `0204_…` from this branch).
- Install only with `npm ci --offline`. Ask Ali before any new dependency. One e-mail provider (Brevo) and one sender; no second e-mail library.
- Writes go through the op registry with permission guards. French first. The web never converts times: all times and dates are computed on the server in Africa/Casablanca (`app._casablanca_day`).
- No real e-mail, no account, no spending. Tests use invented data and the fake mailer; no test touches the network. Keys never in chat or git; production stays quiet until Ali puts keys in the server env file.
- Do not touch `DECISIONS.md`, `.agents/`, `docs/reviews/`, voice files. Never delete files (move to `_to_delete/`). Stage explicit paths only.
- Commits: only on this branch, only once Ali has OK'd committing (the lead session needs a sha for its READY note). Commit steps below are written for that moment.
- The outbox stores **no e-mail address**; addresses are read at send time. The e-mail text for customer X contains only X's documents: no costs, margins or other customers.
- Outbox `status` values: `queued | sending | sent | failed | unknown | skipped_optout | skipped_max | preview`. Re-claimable: `queued`, `preview`, `failed` with attempts < 3. Never re-claimed: `sending`, `unknown`, `sent`, `skipped_*`.
- A company with `master_on = false` is skipped entirely (nothing written). `master_on` with no keys, or `--dry-run`: rows are written as `preview`, nothing leaves.

## Review Focus

Failure modes the spec implies but no happy path exercises, most likely first. Each has its test in the task named in brackets.

1. One customer with many overdue invoices gets **one** e-mail, capped at 25 listed lines then "et N autres" (never one e-mail per invoice, never an unbounded body). [Task 7, Task 2]
2. A name containing CR/LF, quotes or `{{x}}` (customer name, company legal name) cannot inject a header or break the JSON body; subject and fromName are single-line. [Task 4, Task 2]
3. A provider timeout or network error (outcome unknown) is **never** auto-retried (`unknown`); an HTTP 4xx/5xx is retried at most 3 times then stays `failed`. [Task 9]
4. A customer who pays, or opts out, between the "due" query and the send is skipped: the claim re-checks. [Task 7]
5. A run at 23:30 UTC or around the Ramadan clock shift picks the Casablanca day, not the UTC day: Monday/1st/working-day decisions follow `app._casablanca_day`. [Task 1, Task 9]

## File Structure

| File | Responsibility |
|---|---|
| `api/src/mail/types.ts` | `MailKind`, `OutMail`, `Mailer`, outbox status type |
| `api/src/mail/schedule.ts` | which kinds are due on a Casablanca day |
| `api/src/mail/templates.ts` | French text of the six e-mails, money/date formatting |
| `api/src/mail/unsub.ts` | signed unsubscribe tokens |
| `api/src/mail/mailer.ts` | `httpMailer`, `recordingMailer` |
| `api/src/mail/run.ts` | `runNotifications`: the whole job, no I/O of its own beyond `Db` and `Mailer` |
| `api/src/cli/send-notifications.ts` | CLI entry, env, exit codes |
| `api/src/public/mail-unsubscribe.ts` | public GET (confirm page) + POST (do it) |
| `contract/src/ops/mail.ts`, `api/src/registry/mail.ts` | ops: `customers.set_mail`, `mail.settings_get/set`, `mail.prefs_get/set`, `mail.outbox_list` |
| `db/migrations/0201…0204` | see tasks 5 to 8 |
| `deploy/*` | env example, compose, bootstrap login, `mosaid.sh`, systemd timer, install |
| `web/src/apps/parametres/notifications.tsx`, customer form, `web/src/i18n/fr/*` | the screens |

---

### Task 1: Types and schedule (pure)

**Files:** Create `api/src/mail/types.ts`, `api/src/mail/schedule.ts`; Test `api/test/mail-schedule.test.ts`

**Interfaces:**
- Produces:
  - `type MailKind = 'c1_reminder' | 'c2_quote' | 'c3_statement' | 'i1_owner' | 'm1_new' | 'm2_deadlines'`
  - `type OutboxStatus` = the eight values above
  - `interface OutMail { to: string; subject: string; text: string; fromName?: string; replyTo?: string }`
  - `interface Mailer { readonly live: boolean; send(m: OutMail): Promise<void> }`
  - `interface CasaDay { iso: string /* YYYY-MM-DD */; weekday: 1|2|3|4|5|6|7 /* ISO, Monday=1 */; dom: number }`
  - `dueKinds(d: CasaDay): MailKind[]`; `isoWeekKey(iso: string): string` (`'2026-W47'`); `monthKey(iso: string): string` (`'2026-10'` = the month **before** `iso`)

- [ ] **Step 1: Write failing tests.** `dueKinds` for Monday 2026-11-16 → `['c1_reminder','c2_quote','i1_owner','m1_new','m2_deadlines']`; Tuesday → `['i1_owner','m1_new']`; Saturday → `['i1_owner']`; the 1st of a month (a Tuesday) adds `'c3_statement'`; Monday that is also the 1st adds all. `isoWeekKey('2026-11-16') === '2026-W47'`; `isoWeekKey('2027-01-01') === '2026-W53'`. `monthKey('2026-11-01') === '2026-10'`; `monthKey('2027-01-01') === '2026-12'`.
- [ ] **Step 2:** Run `npm --prefix api test -- mail-schedule` → FAIL (module missing).
- [ ] **Step 3:** Implement `types.ts` and `schedule.ts` as specified. The Casablanca day itself comes from the database (`SELECT app._casablanca_day(now())`, Task 9), never from JS time zones.
- [ ] **Step 4:** Run the same command → PASS.
- [ ] **Step 5:** Commit `feat(mail): types and schedule`.

### Task 2: French templates (pure)

**Files:** Create `api/src/mail/templates.ts`; Test `api/test/mail-templates.test.ts`

**Interfaces:**
- Consumes: `OutMail` (Task 1).
- Produces: `formatMad(centimes: number|string): string` (`'1 234,50 MAD'`, thin-space-free, comma decimal); `formatDay(iso: string): string` (`'16/11/2026'`); one function per kind returning `{ subject: string; text: string }`:
  - `renderC1(i: { company: string; customer: string; level: 1|2|3; invoices: { number: string; due: string; openCentimes: string; overdueDays: number }[]; unsubUrl: string }): Rendered`
  - `renderC2(i: { company; customer; step: 'd7'|'exp'; quoteNumber: string; quoteDate: string; validUntil: string|null; totalCentimes: string; unsubUrl }): Rendered`
  - `renderC3(i: { company; customer; month: string; invoices: {number,date,due,totalCentimes,openCentimes}[]; payments: {date,amountCentimes}[]; balanceCentimes: string; unsubUrl }): Rendered`
  - `renderI1(i: { company; day: string; overdue: {customer: string; openCentimes: string; maxDays: number}[]; noEmailOwing: number; optedOutOwing: {count: number; openCentimes: string}; sentYesterday: Record<string, number>; failed: number; unknown: number; queued: number; capped: boolean; unsubUrl }): Rendered`
  - `renderM1(i: { company; person: string; notices: {reference,object,buyer,deadline: string|null,score: number,reasons: string[],url: string}[]; alerts: {label: string; newCount: number}[]; unsubUrl }): Rendered`
  - `renderM2(i: { company; person; items: {reference,object,buyer,deadline,url}[]; unsubUrl }): Rendered`
  - Every list is capped at 25 lines, then `et N autres`. A level-3 C1 subject differs from level 1 and 2 (firmer wording; level 1 courteous).

- [ ] **Step 1: Write failing tests.** (a) `formatMad('123450') === '1 234,50 MAD'` (b) `renderC1` with 40 invoices → text contains exactly 25 invoice lines and `et 15 autres` (c) levels 1, 2, 3 give three different subjects, level 3 contains `dernier rappel` (d) every customer e-mail text ends with a line containing `unsubUrl` and `ne plus recevoir` (e) names `'A\r\nBcc: x@y.z'` and `'{{text}}'` come out with no `\r`/`\n` in `subject` and the template placeholder text is left as plain characters (f) `renderC1` text never contains another invoice number than the ones passed in.
- [ ] **Step 2:** Run `npm --prefix api test -- mail-templates` → FAIL.
- [ ] **Step 3:** Implement `templates.ts`. Wording is a **draft in French for Ali to read before the master switch is ever turned on**: polite `vous`, no threats, company legal name as signature, amounts with MAD. Arabic is not rendered in v1 (`preferred_language = 'ar'` falls back to French; comment says so).
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(mail): French templates`.

### Task 3: Unsubscribe tokens, public route, config

**Files:** Create `api/src/mail/unsub.ts`, `api/src/public/mail-unsubscribe.ts`; Modify `api/src/config.ts`, `api/src/server.ts` (register the route like `public/demo-request.ts`), `deploy/mosaid.env.example`; Test `api/test/mail-unsub.test.ts`

**Interfaces:**
- Produces: `signToken(p: { kind: 'customer'|'member'; company: string; id: string }, secret: string): string`; `verifyToken(token: string, secret: string): { kind: 'customer'|'member'; company: string; id: string } | null`. Config adds `MAIL_UNSUBSCRIBE_SECRET` (min 32 chars) and `MAIL_PUBLIC_URL` (https in production, like `PUBLIC_SITE_ORIGINS`); both optional for the API (the route answers 503 when the secret is absent).
- Consumes: DB function `app.mail_unsubscribe(p_kind text, p_company uuid, p_id uuid) RETURNS void` (Task 7), granted to the same role `public/demo-request.ts` uses.

- [ ] **Step 1: Write failing tests.** Round trip works; a token with one changed character → `null`; a token signed with another secret → `null`; `GET /mail/unsubscribe?t=<valid>` → 200 French page with a `<form method="post">` and **does not change the database** (link prefetchers); `POST /mail/unsubscribe` with valid `t` → 200 "vous ne recevrez plus" and calls `app.mail_unsubscribe` once; invalid `t` → 400 with no detail; no secret configured → 503. Tokens never appear in logs (assert the logger mock).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Token = `base64url(JSON payload) + '.' + base64url(HMAC-SHA256(payload, secret))`, compared with `timingSafeEqual`, **no expiry** (an unsubscribe link must keep working). Follow `public/demo-request.ts` for rate limiting and error shape.
- [ ] **Step 4:** Run → PASS. **Step 5:** Commit `feat(mail): unsubscribe links`.

### Task 4: Mailer (reuse the Brevo sender)

**Files:** Create `api/src/mail/mailer.ts`; Modify `api/src/auth/recovery-http.ts` (export `fill`, `authHeaderValue`; add defaults `fromName: 'Mosaid'`, `replyTo: <from>` to the values the recovery sender fills, **no other behaviour change**); Modify `deploy/mosaid.env.example` (the `RECOVERY_EMAIL_BODY` example becomes `{"sender":{"name":"{{fromName}}","email":"{{from}}"},"replyTo":{"email":"{{replyTo}}"},"to":[{"email":"{{to}}"}],"subject":"{{subject}}","textContent":"{{text}}"}`); Test `api/test/mail-mailer.test.ts`

**Interfaces:**
- Consumes: `providerFromEnv`, `RecoveryProviders`, `Fetcher` from `recovery-http.ts`.
- Produces: `httpMailer(p: RecoveryProviders['email'], fetcher?: Fetcher): Mailer` (`live` true when `p` is non-null; `send` throws `Error('mail_send_status:<code>')` on non-2xx and `Error('mail_send_unknown')` on network error or the 10 s timeout); `recordingMailer(live?: boolean): Mailer & { sent: OutMail[] }`; `stripLine(s: string): string` (removes `\r \n` and control chars).

- [ ] **Step 1: Write failing tests.** With a stub `Fetcher`: body contains the filled subject/text/to/fromName/replyTo; `fromName` defaults to `Mosaid` and `replyTo` to `from` when absent; a subject `'x\r\nBcc: a@b.c'` is sent as one line; a text containing `"` and `\` produces valid JSON; non-2xx 502 → rejects `mail_send_status:502`; a fetcher that throws → rejects `mail_send_unknown`. **Existing recovery tests still pass** (`npm --prefix api test -- recovery`), plus one new recovery test: the example template above renders for a recovery message with no leftover `{{`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement; the mailer calls the same `fill` and auth header code as the recovery sender, no new HTTP library. **Step 4:** Run mailer + recovery suites → PASS. **Step 5:** Commit `feat(mail): general mailer on the existing Brevo settings`.

### Task 5: Migration 0201: customer mail fields + op

**Files:** Create `db/migrations/0201_customer_mail.sql`, `contract/src/ops/mail.ts` (first op), `api/src/registry/mail.ts`; Modify `contract/src/index` exports and `api/src/registry/index.ts`; Test `db/test/mail-customers.test.ts`, contract + api suites

**Interfaces:**
- Produces (DB): `customers.email text` (`CHECK (email IS NULL OR (email = btrim(email) AND length(email) <= 254 AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'))`), `customers.preferred_language text NOT NULL DEFAULT 'fr' CHECK (IN ('fr','ar'))`, `customers.email_optout_at timestamptz`; `app.set_customer_mail(p_customer uuid, p_email text, p_language text, p_optout boolean) RETURNS void`: same permission as `app.update_customer` (0024:752), audited, `p_optout true` sets `email_optout_at = now()`, false clears it, **does not bump `legal_rev`** (an e-mail is not a legal field).
- Produces (op): `customers.set_mail` input `{ customerId, email: string|null, language: 'fr'|'ar', optedOut: boolean }`, output `Ok`.

- [ ] **Step 1: Write failing tests** (`createTestDb`, `seedCompany`, `seedPartners`): office role sets e-mail → row updated and an audit row exists; `'not an email'` → check violation surfaced as the project's invalid-input error; a role without the permission → `forbidden_role`; company B cannot set company A's customer (`not_found`); `legal_rev` unchanged; `optedOut:true` then `false` clears the timestamp; **customer rows of company B stay invisible to A** (existing RLS).
- [ ] **Step 2:** Run `npm --prefix db test -- mail-customers` → FAIL. **Step 3:** Write the migration and op (pattern: `customers.set_price_list`, 0089 + `contract/src/ops/wholesale.ts:250`). **Step 4:** Run db, contract and api suites → PASS (the op registry has a test that every op is registered with a permission). **Step 5:** Commit `feat(mail): customer e-mail, language, opt-out (0201)`.

### Task 6: Migration 0202: settings, member prefs, outbox, role, ops

**Files:** Create `db/migrations/0202_mail_tables.sql`; Modify `contract/src/ops/mail.ts`, `api/src/registry/mail.ts`, `deploy/bootstrap.sql` (login `erp_mailer`, member of `app_mailer`, same pattern as `erp_notice_importer`); Test `db/test/mail-tables.test.ts`

**Interfaces:**
- Produces (DB): role `app_mailer NOLOGIN NOBYPASSRLS` (created like `app_notice_importer`, 0135); tables with the company wall, RLS, SELECT-only for `app_user`, audited where business facts:
  - `mail_settings(company_id pk, master_on bool default false, c1_on, c2_on, c3_on, i1_on, m1_on, m2_on bool default false, daily_cap int default 200 check (1..5000), updated_at, updated_by)`; row created lazily by `app.mail_settings_set`.
  - `mail_member_prefs(company_id, user_id, marches_digest bool default false, owner_summary bool default false, last_m1_at timestamptz, primary key (company_id, user_id))`
  - `mail_outbox(id uuid pk, company_id, kind text, recipient_kind text check in ('customer','member'), recipient_id uuid, period_key text, status text (8 values), attempts int default 0, error_code text, created_at, sent_at, unique (company_id, kind, recipient_id, period_key))`
- Functions (granted to `app_user`): `app.mail_settings_get() RETURNS jsonb`, `app.mail_settings_set(p_fields jsonb) RETURNS void` (**owner only**), `app.mail_prefs_get() RETURNS jsonb`, `app.mail_prefs_set(p_fields jsonb) RETURNS void` (self; `marches_digest` needs `tenders.view`; `owner_summary` needs role owner), `app.mail_outbox_list(p_limit int) RETURNS TABLE(...)` (owner only; joins the customer name, **returns no address**).
- Ops: `mail.settings_get`, `mail.settings_set`, `mail.prefs_get`, `mail.prefs_set`, `mail.outbox_list`.

- [ ] **Step 1: Write failing tests:** defaults are all off; office role cannot `settings_set` (`forbidden_role`); owner can, change is audited; member A cannot read or set member B's prefs; `marches_digest = true` without `tenders.view` → `forbidden_role`; `app_user` has no INSERT/UPDATE/DELETE on any of the three tables; company B sees none of A's rows; `mail_outbox_list` for a company with 150 rows returns at most the asked limit (≤ 200).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Migration, ops, bootstrap login. **Step 4:** Run db, contract, api suites → PASS. **Step 5:** Commit `feat(mail): settings, prefs, outbox (0202)`.

### Task 7: Migration 0203: customer and owner data functions, claim, unsubscribe

**Files:** Create `db/migrations/0203_mail_customer_functions.sql`; Test `db/test/mail-customer-functions.test.ts`

**Interfaces:** all `SECURITY DEFINER`, `SET search_path = app, public, pg_temp`, owned by `app_owner`, `REVOKE … FROM PUBLIC`, `GRANT EXECUTE … TO app_mailer` only (except `mail_unsubscribe`, granted like Task 3 says). Every one takes the company explicitly and filters on it. Where they need the money or scoring logic they **set the acting user and company for the transaction (`set_config('app.user_id', <company owner>, true)`, `set_config('app.company_id', …, true)`) and call the existing internal `app._document_open_rows` / `app.document_open`, never a copy.**
- `app.mail_companies() RETURNS TABLE(company_id uuid, legal_name text, reply_to text, daily_cap int, c1_on bool, c2_on bool, c3_on bool, i1_on bool, m1_on bool, m2_on bool)`: companies with `master_on`; `reply_to` = the company legal details' e-mail or null.
- `app.mail_day() RETURNS TABLE(iso text, weekday int, dom int)` from `app._casablanca_day(now())` (used by Task 9; a test can pass `p_at timestamptz`).
- `app.mail_c1_due(p_company uuid, p_week text, p_as_of date) RETURNS TABLE(customer_id uuid, customer_name text, address text, level int, invoices jsonb)`: customers with an e-mail, not opted out, open amount > 0 and overdue days > 0 on at least one invoice; `invoices` = `[{number, due, openCentimes, overdueDays}]`; `level` = 1 + C1 rows with status `sent` for that customer since its oldest still-overdue invoice fell due (may be 4 = max reached; the runner then records `skipped_max`); minimum 7 days since the last sent C1.
- `app.mail_c2_due(p_company uuid, p_as_of date) RETURNS TABLE(customer_id uuid, customer_name text, address text, quote_id uuid, step text, quote_number text, quote_date date, valid_until date, total_ttc_centimes bigint)`: quotes `sent`, not accepted/refused/expired; step `d7` when ≥ 7 days after `quote_date`, `exp` when `valid_until - 3 days ≤ p_as_of ≤ valid_until`; **no row when the same (quote, step) is already `sent`**.
- `app.mail_c3_due(p_company uuid, p_month text, p_as_of date) RETURNS TABLE(customer_id uuid, customer_name text, address text, invoices jsonb, payments jsonb, balance_centimes bigint)`: customers with open balance > 0 or an invoice or payment dated in `p_month`.
- `app.mail_i1_data(p_company uuid, p_as_of date) RETURNS jsonb` (fields of `renderI1`: top-10 overdue, `noEmailOwing`, `optedOutOwing`, sent-yesterday counts by kind, failed/unknown/queued counts) and `app.mail_owners(p_company uuid) RETURNS TABLE(user_id uuid, address text)`: role `owner`, `auth.credentials.email` with `email_verified_at IS NOT NULL`, `owner_summary = true`.
- `app.mail_claim(p_company uuid, p_kind text, p_recipient_kind text, p_recipient uuid, p_period_key text, p_status text) RETURNS uuid`: insert; on conflict re-claims only rows in `queued`, `preview`, `failed` (attempts < 3) and bumps `attempts`; returns `null` for any other existing status; for a customer recipient who is opted out or has no e-mail now it writes `skipped_optout` and returns `null`.
- `app.mail_finish(p_id uuid, p_status text, p_error text) RETURNS void`; `app.mail_sent_today(p_company uuid, p_as_of date) RETURNS int`; `app.mail_unsubscribe(p_kind text, p_company uuid, p_id uuid) RETURNS void` (customer: sets `email_optout_at` if null; member: sets `marches_digest = false, owner_summary = false`; unknown id: no error, no change).

- [ ] **Step 1: Write failing tests** (invented data; two companies A and B): (1) C1 amounts equal `app.document_open('in', null, as_of)` run as A's owner, for a customer with a credit note and a partial payment (no drift); (2) a customer with 3 overdue invoices at 5, 20 and 40 days → **one** row, `invoices` length 3 [Review Focus 1]; (3) customer without e-mail or opted out → no row, and `mail_i1_data.noEmailOwing` / `optedOutOwing` count them; (4) level: after one `sent` C1 two weeks ago → level 2; after three → level 4; a C1 sent 3 days ago → no row; (5) a customer who pays in full between `mail_c1_due` and `mail_claim` is not mailed: `mail_claim` for a customer recipient with no open invoice is the runner's job, so the test instead opts the customer out after the due query and expects `mail_claim` → `null` and a `skipped_optout` row [Review Focus 4]; (6) claim twice for the same key → second `null`; claim after `failed` attempts=1 → returns id; after `sending` → `null`; after `preview` → returns id; (7) B's data never appears in A's results; (8) `mail_unsubscribe('customer', A, <B's customer id>)` changes nothing; (9) `app_user` and anonymous cannot execute any of these functions.
- [ ] **Step 2:** Run `npm --prefix db test -- mail-customer-functions` → FAIL. **Step 3:** Write the migration (if an internal money function cannot be called after setting the acting user, **stop and report to the lead**: do not copy the money arithmetic). **Step 4:** Run db suite → PASS. **Step 5:** Commit `feat(mail): customer and owner e-mail functions (0203)`.

### Task 8: Migration 0204: Marchés digests and outbox purge

**Files:** Create `db/migrations/0204_mail_marches.sql`; Test `db/test/mail-marches.test.ts`

**Interfaces:** same grants as Task 7 (`app_mailer` only). Before writing, **agree the user e-mail field with the credential-onboarding session** (`local_4c70ae8f-3749-449e-91ab-ff39493c8348`); until it answers, read `auth.credentials.email` / `email_verified_at` as on main (0156).
- `app.mail_members(p_company uuid, p_kind text /* 'm1'|'m2' */) RETURNS TABLE(user_id uuid, name text, address text, last_m1_at timestamptz)`: members holding `tenders.view`, verified e-mail, `marches_digest = true`.
- `app.mail_m1_data(p_company uuid, p_user uuid, p_since timestamptz, p_limit int) RETURNS jsonb`: acting as that member, calls `app.tender_recommendations('pour_vous', …)` and keeps notices **first read after `p_since`** (cursor of that person), best `p_limit`; plus `app.reco_alerts_list()` new counts. Shape = `renderM1` input.
- `app.mail_m2_data(p_company uuid, p_user uuid, p_as_of date) RETURNS jsonb`: recommended notices and the company's followed tenders whose deadline is this ISO week.
- `app.mail_set_m1_cursor(p_company uuid, p_user uuid, p_at timestamptz) RETURNS void`.
- `app.mail_purge(p_dry_run boolean) RETURNS integer`: deletes outbox rows older than 12 months.

- [ ] **Step 1: Write failing tests** (seed notices via the importer functions of 0135 with invented text): member without `tenders.view` or unverified e-mail or `marches_digest=false` → not listed; M1 returns only notices read after the cursor, at most `p_limit`; a second call after `mail_set_m1_cursor(now)` → empty; M1 for member X never contains X's colleague's saved searches; `mail_purge(true)` counts, `false` deletes only rows older than 12 months.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Migration. **Step 4:** Run db suite → PASS. **Step 5:** Commit `feat(mail): Marchés digests and purge (0204)`.

### Task 9: The runner, the CLI and the deploy wiring

**Files:** Create `api/src/mail/run.ts`, `api/src/cli/send-notifications.ts`, `deploy/systemd/mosaid-mail.service`, `deploy/systemd/mosaid-mail.timer`; Modify `api/package.json` (script `send-notifications`), `deploy/mosaid.sh` (+ usage line), `deploy/docker-compose.prod.yml` (ops env `DATABASE_MAILER_URL`, `MAIL_UNSUBSCRIBE_SECRET`, `MAIL_PUBLIC_URL`), `deploy/mosaid.env.example`, `deploy/install.sh` (unit lists), `api/test/health.test.ts` (pin); mirror every place `DATABASE_NOTICE_URL` / `erp_notice_importer` appears; Test `api/test/mail-run.test.ts`, `api/test/health.test.ts`

**Interfaces:**
- Consumes: Tasks 1 to 4 and the functions of Tasks 7 and 8.
- Produces:
  - `interface RunDeps { db: Db; mailer: Mailer; publicUrl: string; secret: string; at?: Date }`
  - `interface RunSummary { companies: number; sent: number; preview: number; failed: number; unknown: number; capped: number; skipped: Record<string, number> }`
  - `runNotifications(deps: RunDeps, opts: { dryRun: boolean }): Promise<RunSummary>`
  - CLI `send-notifications [--dry-run]`; reads `DATABASE_MAILER_URL`, optional `RECOVERY_EMAIL_*` (built with `providerFromEnv`, **not** subject to the API's both-or-neither rule), `MAIL_UNSUBSCRIBE_SECRET`, `MAIL_PUBLIC_URL`; exit 0 on a normal run, 1 on a configuration error, 2 when something ended `failed`/`unknown`; prints **counts only**, never an address or a name.

Per run, per company from `mail_companies()`: today = `mail_day()`; kinds = `dueKinds(today)` filtered by the company's switches; for each due row: `mail_claim` → (null: count as skipped) → if `sent_today ≥ daily_cap` → record `queued`, `capped++`, continue → else render, set `sending`, `mailer.send`, then `mail_finish` with `sent`, `failed` (error `mail_send_status:<n>`) or `unknown` (error `mail_send_unknown`). Period keys: C1 `isoWeekKey(today)`; C2 `<quote_id>:<step>`; C3 `monthKey(today)`; I1 and M1 the ISO date; M2 `isoWeekKey(today)`; recipient kind `customer` for C1 to C3, `member` for I1, M1, M2. After a sent M1, `mail_set_m1_cursor` moves that person's cursor to the run's start time. Not live (mailer not live, or `--dry-run`): claim with `preview`, never call `send`. Order inside a day: C1, C2, C3, M1, M2, **I1 last** (so it reports this run's failures). One company's error never stops the next. At the end `mail_purge(false)`.

- [ ] **Step 1: Write failing tests** with `recordingMailer`, a real test DB and two companies A (switch on) and B (off): (1) Monday run sends C1, C2, I1 for A and nothing for B; (2) running the same day twice → second run sends **nothing** (outbox key); (3) `dryRun` or `recordingMailer(false)` → `sent` empty, rows `preview`, and a later live run the same day **does send** (preview is re-claimable); (4) cap 2 with 5 due → 2 sent, 3 `queued`, `capped=3`, next day's run sends the rest (same week key); (5) mailer stub that throws `mail_send_status:502` → row `failed` attempts 1, retried next run, after 3 attempts never again [Review Focus 3]; stub that throws `mail_send_unknown` → row `unknown`, **never** retried; (6) a crash simulated between `sending` and `mail_finish` (throw from `mail_finish`) leaves `sending`, never re-sent; (7) `at = 2026-11-15T23:30:00Z` (Sunday UTC = Monday 00:30 Casablanca) behaves as **Monday**; `at = 2026-11-16T23:30:00Z` as Tuesday [Review Focus 5]; (8) customer named `'A\r\nBcc: x@y.z'` → recorded subject/fromName single-line; (9) opted-out customer → no send and `skipped_optout`; customer with no e-mail → no row; (10) summary and console output contain no `@` and no customer name; (11) `health.test.ts` pin = the highest migration present.
- [ ] **Step 2:** Run `npm --prefix api test -- mail-run` → FAIL. **Step 3:** Implement `run.ts` (all I/O through `Db` and `Mailer`, so it is testable) and the CLI; wiring files follow `purge-drive` (service `Type=oneshot`, `OnFailure=mosaid-alert@%n.service`, timer `OnCalendar=*-*-* 08:00:00`, `RandomizedDelaySec=5min`, `Persistent=true`) and `import-notices` for the extra database login. The timer is installed with the other units; with no keys it only previews. **Step 4:** Run the api suite → PASS; `deploy/mosaid.sh` passes `bash -n`. **Step 5:** Commit `feat(mail): send-notifications job and deploy wiring`.

### Task 10: Web: customer fields and Paramètres › Notifications

**Files:** Modify the customer form (find where `customers.update` is used under `web/src/apps/contacts/` and `web/src/apps/ventes/`), `web/src/apps/parametres/app.ts` (new menu entry `notifications`), `web/src/i18n/fr/parametres.json` and the customer catalogue, the Arabic catalogue only as `web/src/i18n/i18n.test.tsx` requires; Create `web/src/apps/parametres/notifications.tsx`; Test `web/src/apps/parametres/__tests__/notifications.test.tsx`

**Interfaces:**
- Consumes: ops `customers.set_mail`, `mail.settings_get/set`, `mail.prefs_get/set`, `mail.outbox_list`.
- Produces: customer form shows **E-mail**, **Langue** (Français / العربية), **Ne pas envoyer d'e-mails automatiques**, saved by `customers.set_mail`; Paramètres › Notifications shows, for the owner: master switch, one switch per e-mail (C1, C2, C3, daily summary, Marchés), the daily cap, and the last 100 outbox lines (date, e-mail kind, customer name, status, no address); for any member: "Recevoir le résumé des marchés" (needs `tenders.view`) and, for owners, "Recevoir le résumé quotidien". Turning the master switch on shows a French confirmation: "Les e-mails partiront automatiquement. Avez-vous lu les textes ?". Times shown as the server gives them.

- [ ] **Step 1: Write failing tests:** the page renders the switches from `mail.settings_get`; toggling one calls `mail.settings_set` with exactly that field; a non-owner does not see the company section; the master-switch confirmation must be accepted before `settings_set` is called; the outbox table shows no `@`; the customer form submits `customers.set_mail` with `optedOut` true; every new key exists in French (typecheck of keys: `npm --prefix web run typecheck`).
- [ ] **Step 2:** Run `npm --prefix web test -- notifications` → FAIL. **Step 3:** Implement following `recovery.tsx` (a Paramètres page with owner-only content) and the existing form definitions. **Step 4:** Run web tests and typecheck → PASS. **Step 5:** Commit `feat(web): customer e-mail fields and Notifications page`.

### Task 11: Independent QA, merge main, READY note

**Files:** none new; findings go to the branch or back to Ali.

- [ ] **Step 1:** Run everything: `npm run typecheck`, `npm run test:db`, `npm run test:contract`, `npm run test:api`, `npm run test:web`. Record the numbers (files, tests, failures).
- [ ] **Step 2:** Dispatch an independent **Sonnet QA** (`dev-qa`; never the builder) with the spec, this plan, the branch diff and this checklist: personal data (no address in outbox, logs or console), e-mail content (no cross-customer data, no cost or margin), unsubscribe and consent (one click, no GET side effect, token forgery), money (C1 equals `document_open`), RLS between two companies, and "can any test or dev path reach the network". It reports by file and line. Fix what it finds and re-run Step 1.
- [ ] **Step 3:** `git fetch`-free: merge the latest local `main` into the branch (`git merge main`), re-run Step 1, re-set the pin in `api/test/health.test.ts` if main moved.
- [ ] **Step 4:** Send the lead session (`local_d3f31eca-9fc7-4b9c-a972-3d45747c0990`) one READY note: branch, sha, typecheck result, suite numbers, QA verdict, migrations 0201 to 0204. **Do not merge, do not push.**
- [ ] **Step 5:** Tell Ali, in plain words: what was built, what was tested and not, that the French texts need his reading, that the SMS-provider rule blocks go-live, and what he must put in the server env file (`RECOVERY_EMAIL_*`, `MAIL_UNSUBSCRIBE_SECRET`, `MAIL_PUBLIC_URL`, `DATABASE_MAILER_URL` password).
