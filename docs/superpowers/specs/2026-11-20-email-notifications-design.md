# Automatic e-mail notifications: design

Date 2026-11-20. Branch `claude/email-notifications` (from main 72f3052). Migrations **0201 to 0204 only**.
Status: **waiting for Ali's approval**. Nothing is built.

## 1. Intent and the why

Ali wants Mosaid to send e-mails on its own, on a daily, weekly and monthly rhythm, so nobody has to remember.
He said: customers get e-mails (daily / weekly / monthly), and the **Marchés** side sends "marchés posted" and
"marchés recommendations". He chose **automatic sending** (no approval of each batch).

Why: unpaid invoices and forgotten quotes cost money; a missed public tender costs a contract. An e-mail that
arrives on its own on Monday morning does that follow-up for free.

## 2. The e-mails (the schedule is Ali's ask; the exact rules are my proposal)

All times are Africa/Casablanca, computed on the server (the web never converts times).

| Rhythm | E-mail | To | Sent when |
|---|---|---|---|
| Weekly, Monday 08:00 | **C1 Payment reminder** | Customer | The customer has an invoice with open amount > 0 and overdue days > 0 (`app.document_open('in', ...)`). Level 1, 2, 3 (firmer each time), at least 7 days apart. After level 3 it stops and tells the owner. |
| Weekly, Monday 08:00 | **C2 Quote follow-up** | Customer | A quote is `sent`, 7 or more days old, not accepted or refused: one follow-up. One more, 3 days before `valid_until`. Two per quote at most. |
| Monthly, 1st, 08:00 | **C3 Account statement (relevé)** | Customer | Open balance > 0, or an invoice or payment in the month before. Lists invoices (number, date, due date, open amount), payments received, the balance. |
| Daily, 08:00 | **I1 Owner summary** | Owners (role `owner`, verified e-mail, switched on) | Who is overdue and by how much (top 10), what was sent yesterday, what failed. Sent only if there is something to say. |
| Daily Mon to Fri, 08:00 | **M1 New notices and recommendations** | Members who opted in | Notices first read since this person's last digest, scored for the company (`app.tender_recommendations`, scope `pour_vous`, new only), best 10 with score, buyer, deadline, link; plus the new count of each of the person's saved searches. Sent only if there is something new. |
| Weekly, Monday 08:00 | **M2 Deadlines this week** | Same members | Followed tenders and recommended notices whose deadline falls this week (`p_due_week`). |

Marchés data already exists on main (nightly portal importer 0135, recommendations 0180 to 0184, saved searches 0182).
This design only **delivers** it by e-mail. No new tender source.

Language: customers get French. The customer language is stored now (`fr` default, `ar`); the Arabic wording is written
after Ali has checked the French. Until then `ar` customers get French.

## 3. Goals, non-goals, anti-goals

**Goals**
- Scheduled, automatic, each e-mail sent **at most once** per customer per period (a re-run never doubles it).
- One master switch and one switch per e-mail kind, off by default; the owner can stop everything in one click.
- Every send (and refusal) is logged where the owner can see it.
- A customer can stop the e-mails with one click from the e-mail itself.

**Non-goals (version 1)**
- PDF attachments. The sender's body is a text template (`RECOVERY_EMAIL_BODY`); attachments mean extending it. I told Ali
  "invoice PDF attached" earlier: **version 1 is text lists, attachments come after.**
- SMS or WhatsApp, a customer portal, marketing newsletters, per-customer custom schedules, bounce handling.

**Anti-goals (a failure even if it "works")**
- A customer sees another customer's data.
- An e-mail storm: a bug that mails everybody, or the same person many times.
- An opted-out customer gets an e-mail.
- Any real e-mail sent from dev, tests or CI.

## 4. Approaches considered

| | How | Verdict |
|---|---|---|
| **A. CLI job + systemd timer + outbox table** | A command `send-notifications` run by one daily timer, like `purge-drive`, `import-notices` and the backup. It decides what is due, writes an outbox row first, then sends. | **Chosen.** Same pattern as every other Mosaid job; survives restarts; the outbox gives "once only" and a log. |
| B. Scheduler inside the API process | A timer in the web server decides and sends. | Rejected: two API copies would double-send, a restart loses the tick, no precedent here. |
| C. Brevo's own lists and campaigns | Push customers to Brevo and let it schedule. | Rejected: customer data leaves Mosaid for storage in a third party, a new integration, and the lead said one provider, one sender. |

## 5. Decisions

**Sender.** Reuse Ali's **Brevo** setup: the `RECOVERY_EMAIL_*` settings and the HTTP sender in `api/src/auth/recovery-http.ts`.
No new library, no second provider. `RecoveryMessage` is built for one-time codes (`to`, `code`), so I add a small
general `Mailer` (`to`, `subject`, `text`) that **calls the same template and the same fetch**. Production stays quiet until Ali
puts the keys in the server's env file; with no key set the job only previews.

**Job.** One command `send-notifications [--dry-run]` and `deploy/mosaid.sh send-notifications`, one timer `mosaid-mail.timer`
at 08:00 daily (every row of section 2 is sent by that one run). The command works out what is due that day (Monday adds the weekly kinds, the 1st adds the monthly one).
Failure goes to `mosaid-alert@` like the other jobs.

**Database access.** A narrow login `erp_mailer` (pattern of `app_notice_importer`, 0135): EXECUTE on a few definer functions
that take a company and return only what an e-mail needs; no table grants. Every function filters on the company
explicitly.

**Acting as a real member.** `app.document_open` and the reco functions need a logged-in member (`app.current_company_id()` joins
`memberships`). So the job runs each query in a transaction that sets the acting user and company the way a session does:
**as the company's owner** for C1, C2, C3 and I1 (reads only), and **as the recipient themselves** for M1 and M2 (so their own
rights and saved searches apply). The money (`_document_open_rows`) and scoring (`_reco_score`) logic is **reused, never copied**,
so it cannot drift. If an internal function cannot be called this way, the builder stops and reports to the lead before copying anything.

**Tables (migrations).**
- **0201** `customers` gets `email` (checked format), `preferred_language` (`fr` | `ar`, default `fr`), `email_optout_at`.
  Edits go through the op registry with a permission guard and are audited. *One address field per person:* user addresses
  already exist as `auth.credentials.email` + `email_verified_at` (0156); I add **no second user field** (see section 7).
- **0202** `mail_member_prefs` (per member: Marchés digest on/off, owner summary on/off, time of the last digest; all off by
  default), `mail_settings` (per company: master switch, one switch per kind, daily cap) and `mail_outbox`
  (company, kind, recipient, **period_key**, status `queued | sending | sent | failed | unknown | skipped_optout | skipped_max | preview`, attempts, error
  code, sent_at). `UNIQUE (company, kind, recipient, period_key)` is what makes "once only" true.
- **0203** the definer functions for C1, C2, C3, I1 and the unsubscribe step.
- **0204** the Marchés digest functions (M1, M2) + a purge of outbox rows older than 12 months.

**Safety rules.**
1. Off by default; master switch in Paramètres. A company whose switch is off is skipped entirely (nothing written). Switch on
   but no keys, or `--dry-run`: rows are written as `preview`, nothing leaves (a `preview` row never blocks the later real send).
2. **Daily cap** per company (default 200 sends). Over the cap: stop, mark the rest `queued`, alert the owner. Stops storms.
3. Row first, send second. The row is `sending` while the request is in flight; `sending` and `unknown` rows are never retried
   automatically, so a crash can at worst skip one e-mail, never double it.
4. A provider answer of 4xx/5xx is `failed` and retried on the next run, 3 attempts, then it stays `failed` and is shown to the
   owner. A timeout or network error (outcome unknown) is `unknown`: never retried, shown to the owner.
5. A customer's e-mail contains **only that customer's** documents. Never costs, margins or other customers.
6. Every customer e-mail has a **one-click unsubscribe link**: a signed token (new secret `MAIL_UNSUBSCRIBE_SECRET`) on a small public
   route that sets `email_optout_at`. **One click stops all automatic customer e-mails** (one flag, not one per kind); the owner is
   told in I1 how many customers opted out and what they owe, so that follow-up becomes manual. Opted-out customers get
   `skipped_optout`. Members' e-mails (I1, M1, M2) carry the same kind of link, which switches that member's digest off.
7. Tests and dev use a fake sender that records messages. No test reaches the network.

**Recipients of the internal e-mails.** I1 goes to the owner. M1 and M2 go to members who hold `tenders.view`, have a **verified**
e-mail and turned the digest on themselves (off by default; personal switch in Paramètres, stored in `mail_member_prefs`).
"New" for M1 means notices first read since **that person's** last digest (the cursor in `mail_member_prefs`), applied on top of
the recommendations, not the fixed window of the Recommandés screen.

**Once-only keys and reminder levels (`period_key`).** C1 `2026-W47` (ISO week); C2 `<quote id>:d7` and `<quote id>:exp`;
C3 `2026-10`; I1 the date; M1 the date; M2 the week. The C1 level is per **customer**: 1 + the C1 e-mails already sent to that
customer since its oldest still-overdue invoice fell due (counted from the outbox), at most 3. At 3 the customer is marked
`skipped_max` and shows up in I1.

**Who the e-mail looks like it is from.** Display name = the company's legal name; address = `RECOVERY_EMAIL_FROM`; reply-to = the
company's own e-mail from its legal details when set (the body template gets optional `{{fromName}}` and `{{replyTo}}`).
**Owners** = every member with role `owner` (there can be several). The job goes through every company whose master switch is on,
each with its own daily cap.

**Web (French first).** A "Notifications" page in Paramètres (switches, cap, last runs, failures) and the three new customer
fields (e-mail, language, opt-out) on the contact form. Written through ops with permission guards.

## 6. House rules this follows

Writes only through the op registry with permission guards; French first; install only from the local cache
(`npm ci --offline`), no new dependency without asking; no real e-mails, no accounts, no spending; invented test data;
stage explicit paths; `DECISIONS.md`, `.agents/`, `docs/reviews/` and the voice files untouched; nothing deleted.
Independent Sonnet QA on personal data, e-mail content and unsubscribe / consent. Merge into main is the lead session's.

## 7. Dependencies and open points

- **E-mail needs SMS today (Ali's call).** `api/src/config.ts` refuses to start with only one of the SMS and e-mail providers set
  (`bothOrNeither`: an owner whose recovery channel is the other one would get no code). So the Brevo e-mail cannot go live alone.
  Either Ali also sets up an SMS provider, or the lead session relaxes that rule (e-mail alone; owners must pick the e-mail recovery
  channel). I change nothing in the sign-in code myself. This blocks going live, not building.
- **Credential-onboarding session** (`local_4c70ae8f-3749-449e-91ab-ff39493c8348`) is adding user e-mails and verification.
  I read `auth.credentials.email` / `email_verified_at` as they are on main and will agree the field name with it before 0204.
- **Wording.** The French text of C1, C2, C3, I1, M1, M2 is a draft for Ali to read **before the master switch is ever turned on.**
- **Legal.** Reminders and statements about an existing debt are service messages, but the opt-out stays. Whether Moroccan
  personal-data rules (law 09-08) need more is for Ali to check; nothing here is a legal opinion.
- **Before production:** Ali puts the Brevo keys and `MAIL_UNSUBSCRIBE_SECRET` in the server env file himself.

## 8. Left to the builder (my calls, changeable)

Reminder levels and wording of tone; top-N counts (10); the 08:00 run time; the daily cap (200); the exact signed-token
format and its lifetime; the outbox column names; whether M1 and M2 may be merged on Mondays; the layout of the Paramètres page.
