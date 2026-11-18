# Plan 4b — verdict: order lock "as Odoo" (Brief L) and the 30-day free trial (Brief T)

Date: 2026-11-18. Branch `feature/plan-4b-web` (HEAD fd4b82c) and `feature/plan-4b-0058` (4ae6f66).
Basis: verdict V4 + addendum, `db/gaps/orders-cancel-close.md` (both branches), migration 0058 as on its
branch, 0002 / 0012 / 0028 / 0049, `api/src/executor.ts`, `contract/src/op.ts`, `contract/src/ops/{core,sales,auth}.ts`,
`api/src/cli/create-company.ts`, `web/src/apps/ventes/commandes.form.ts`, catalogue `ventes.md`, `achats.md`,
`buttons-ventes.md`, `journeys.md`.
Odoo facts checked on the public 17.0 source (`addons/sale/views/sale_order_views.xml`, `models/sale_order.py`).
**Not done here:** nothing was built, no test and no gate was run. Code was read only.

---

# Part 1 — Order lock

## What Odoo 17 really does (source, not memory)

- `locked` is a **yes/no field beside the status**, not a status. The order stays "Bon de commande".
- Buttons are in the **form header** (after Annuler), not in the gear. **No confirm dialog** on either.
- "Verrouiller" is shown **only when the setting "Verrouiller les ventes confirmées" is on**, on a confirmed,
  unlocked order, to a sales manager. "Déverrouiller" is shown on any locked order to a sales manager.
- With the setting on, every order is **locked at confirmation**.
- While locked: lines, addresses and delivery date are read-only; **Annuler is hidden and refused**
  ("unlock it first"). **Deliveries and invoicing go on.**
- A grey pill badge "Verrouillé" with a padlock sits top-right of the sheet.
- The catalogue agrees: the setting is unticked in the reference account (`ventes.md` V-20) and the order
  form there shows Envoyer par email · Aperçu · Annuler, no lock button (V-03). The lock states themselves
  were never captured (trial sign-in blocked, `buttons-ventes.md`).

## Ruling

**The lock becomes a new yes/no on the order, exactly as above. `orders.close` is no longer "the lock":
its button leaves the web; the op and the database function stay as reviewed.**

Plain consequence to tell the owner: in Mosaid an order's lines are already written once and cannot be
edited. So today the lock changes exactly one thing — **a locked order cannot be cancelled** — plus the
badge, and it will bind any edit op added later. That is what Odoo's lock does on our data model; nothing
is missing.

### Behaviour

| | open, unlocked | open, locked | cancelled | closed (old rows only) |
|---|---|---|---|---|
| New delivery note / post a draft | yes | **yes** | no | no |
| Invoice | yes | **yes** | no | yes (as today) |
| `orders.cancel` | yes (rules of 0058) | **`invalid_transition`** | — | — |
| `orders.close` | yes | **`invalid_transition`** | — | — |
| `orders.lock` | yes | `invalid_transition` | `invalid_transition` | `invalid_transition` |
| `orders.unlock` | `invalid_transition` | yes | — | — |
| Any future order edit op | yes | must refuse | no | no |

- Lock and unlock **cancel no delivery note**, draft or posted. They touch one column.
- Draft delivery notes are cancelled **on cancel only** (0058, kept). On close too, as 0058 does, but close
  has no button any more.

### Contract

- `orders.lock { orderId }` -> `Ok`; `orders.unlock { orderId }` -> `Ok`. Errors: `not_found`,
  `invalid_transition`. `shop: false`, **no PIN, no `clientEventId`** (no money, no stock, reversible, a
  second call answers `invalid_transition`).
- Permission: **`sales.manage`** for both. No new permission code: Odoo asks its manager group for both,
  and `sales.manage` is already our line between "sees sales" and "decides on sales" (it guards cancel).
- `orders.get` gains `locked: boolean` (required). List / calendar rows: not now (Odoo shows no mark there).
- `me.company` gains `lockConfirmedOrders: boolean`.
- `company.set_lock_confirmed_orders { on: boolean }` -> `Ok`, permission `company.edit` (same as the
  HT / TTC switch), stepUp as that switch has it today (copy it, do not invent).
- `orders.close` stays in the contract, comment corrected ("not the lock; closes the undelivered rest;
  no web button").

### Migration — **0059, not folded into 0058**

0058 was reviewed SHIP: merge it as it is. Reopening a reviewed file to add a new feature costs a second
review of everything in it. 0059 is small and gets its own check.

`0059_order_lock.sql`:
1. `sales_orders.locked boolean NOT NULL DEFAULT false`.
   `companies.lock_confirmed_orders boolean NOT NULL DEFAULT false`.
2. Trigger `sales_orders_immutable` recreated with the allowed columns `status`, `locked` (nothing else).
3. `BEFORE INSERT` trigger on `sales_orders`: `NEW.locked := companies.lock_confirmed_orders` of the row's
   company. One place covers every way an order is born (`quotes.confirm`, `quotes.accept`), without
   rewriting those functions. A client value for `locked` can never arrive (no op inserts orders directly).
4. `app.lock_sales_order(uuid)`, `app.unlock_sales_order(uuid)`: definer, `require_permission('sales.manage')`
   first, company wall, row `FOR UPDATE`, rules of the table above. Granted to `app_user`. Who / when =
   audit trail (the `audit_row` trigger already logs the update), no extra columns.
5. `app.cancel_sales_order` and `app.close_sales_order`: body of 0058 + one line `locked -> invalid_transition`
   (checked after `not_found`, before `document_linked`).
6. `app.set_company_lock_confirmed_orders(boolean)`: `company.edit`, modelled on
   `app.set_company_prices_include_vat`. Turning it on does **not** lock existing orders (as Odoo).

### Tests (0059, PGlite + Postgres 16, output pasted)

- lock: open -> locked; twice -> `invalid_transition`; cancelled / closed order -> `invalid_transition`;
  other company's id -> `not_found`; `sales.view` only -> `forbidden_role`; shop phone refused.
- unlock: locked -> unlocked; on an unlocked order -> `invalid_transition`; same permission tests.
- locked order: new delivery note created **and posted**; `invoices.create_from_deliveries` and post work;
  `orders.cancel` -> `invalid_transition` and nothing changed (a draft note beside it stays a draft);
  `orders.close` -> `invalid_transition`; after unlock, cancel works and cancels the draft (0058 rule).
- lock / unlock change no delivery note and write exactly one audit line each.
- trigger: an UPDATE of any other order column still fails for every role, `app_owner` included.
- setting off -> confirmed order unlocked; setting on -> order born locked (both `quotes.confirm` and
  `quotes.accept`); turning it on leaves older orders unlocked; setter refused without `company.edit`;
  company wall on the setter.
- `orders.get.locked` true / false; `orders.list`, `orders.calendar`, `orders.aggregate` ids and totals
  unchanged by a lock (run the existing matrix with one locked order in the seed).
- All 0058 tests still green, untouched.

### Web

- **Header buttons, as Odoo, no dialog.** Open + unlocked + `lockConfirmedOrders` on -> "Verrouiller"
  after Annuler. Locked -> "Déverrouiller" in that place and **Annuler absent**. Both need `sales.manage`,
  never on a shop phone, disabled while sending; `invalid_transition` -> reload, no error box.
- Setting off (default) -> no "Verrouiller" button: the form stays equal to the catalogued V-03, so the
  replica gates do not move. "Déverrouiller" still shows on a locked order.
- Badge: grey pill "Verrouillé" with a padlock, top-right of the sheet, only when locked. Not captured in
  the catalogue: values **provisional** in `odoo-metrics.css`, one line in the V-05 gaps file, cataloguer
  to measure once the trial is signed in.
- Statusbar: a locked order stays on "Bon de commande". The "Clôturée" step is kept only so an old closed
  row still draws correctly.
- Ventes › Configuration › Paramètres (V-20): the tick "Verrouiller les ventes confirmées" goes live
  (`company.set_lock_confirmed_orders`, visible to `company.edit`); the rest of the page stays as it is.
- Gear: "Clôturer" removed; the gear is back to the catalogued entries.
- Cancel dialog: drop "Un bon de livraison en brouillon reste à annuler à la main." (0058 merged).
- Tests: vitest — buttons per state (unlocked + setting off / on, locked, cancelled, no `sales.manage`),
  no dialog opens, badge only when locked, reload on `invalid_transition`, the V-20 tick. e2e — turn the
  setting on, lock, see badge and no Annuler, unlock, cancel. Screenshots of the open order re-baselined.

### Must the "Clôturer" web work be redone? No — a small swap

Kept: the action plumbing (`needs`, `reloadOn`, disabled while sending), Aperçu, Annuler and its dialog,
fixtures, calendar, the aggregate helper, the e2e skeleton. Replaced: `closeAction` and its dialog texts
(deleted), two vitest cases and one e2e case (rewritten for lock / unlock), the fixture's closed order
(becomes a locked one), header comment of `commandes.form.ts`. Rough size: half a day, `web/` only.
**First:** the working tree has uncommitted web changes (4 files + screenshots); commit or settle them
before anyone starts.

### What is lost, and the later answer

With "Clôturer" gone from the screen there is **no button to say "the rest will never be delivered"**. A
part-delivered order then stays open (it cannot be cancelled once goods left). Odoo solves this by
cancelling the leftover delivery; we have no such document. When the delivery screens are built
(Inventaire), bring it back under its real name, e.g. "Solder le reliquat", on the existing `orders.close`.

---

# Part 2 — 30-day free trial

## Ruling in one line

**One date and one state on the company; access is computed, never scheduled. 30 days full use, then 30
days read-only, then a lock screen with data kept. Activation is done by us by hand (no payment provider).**
No new service, no library, no monthly cost.

## Data model — migration 0060 (REVIEW STOP: it is an access rule)

- `companies.plan_state app.plan_state NOT NULL` — `'trial' | 'active' | 'locked'`.
- `companies.trial_ends_on date` — **a Casablanca calendar day, last day included** (a date, not a
  timestamp: no time-zone or clock-change arithmetic anywhere). `CHECK (plan_state <> 'trial' OR
  trial_ends_on IS NOT NULL)`.
- New rows: `'trial'`, `trial_ends_on = (now() AT TIME ZONE 'Africa/Casablanca')::date + 30`.
  **Existing rows are set to `'active'`** in the migration (nobody working today is cut off).
- "Expired" is **not stored**. `app.plan_status()` (definer, STABLE, caller's company) returns:
  - `state`, `trial_ends_on`, `is_owner`,
  - `days_left` = `trial_ends_on - today(Casablanca)` while in trial (30 on day one, 0 on the last day),
  - `access`: `active` -> `full`; `locked` -> `blocked`; `trial`: today <= end -> `full`; up to end + 30
    days -> `read_only`; after -> `blocked`.
- `company_plan_events (id, company_id, at, from_state, to_state, trial_ends_on, note)`: one row per
  change, written by the admin CLI. No app role writes it; no app role updates the two columns.
- Nothing is ever deleted automatically.

## Enforcement (API)

In `runOp`, after the session check:
- `blocked` -> only an allow-list runs (`plan.status`, `me.permissions`, `me.company`); everything else
  403 `account_blocked`. The list is one constant, pinned by a test.
- `read_only` -> the transaction is switched to `SET TRANSACTION READ ONLY` before the op's statement.
  PostgreSQL itself then refuses any write (SQLSTATE 25006) -> 403 `account_read_only`. Reason: default-deny
  with no per-op "read / write" flag to keep right across ~200 ops; a forgotten flag cannot open a hole.
- `full` -> as today.
- Routes outside `runOp`: login / PIN / logout / session always work. File **upload** refused unless
  `full`. File **download** and **PDF** work in `read_only` (an owner must always be able to print his
  invoices) and are refused in `blocked`.
- Cost: one primary-key lookup per request; fold it into the context statement if measurable.

## Contract

- `plan.status {}` -> `{ state, access, daysLeft: number | null, trialEndsOn: IsoDate | null, isOwner }`.
  `shop: true` (any signed-in session). `daysLeft` and `trialEndsOn` are `null` for non-owners.
- Two error codes: `account_read_only`, `account_blocked`.
- Admin CLI (migration login, like `create-company`): `npm run set-plan -- --company <id> --state
  trial|active|locked [--trial-days N] [--note "..."]`; `create-company` prints the trial's last day.

## Who sees what

| Access | Owner | Other office users | Shop phone / workers |
|---|---|---|---|
| trial, > 7 days | gold banner, can be hidden for the day | nothing | nothing |
| trial, <= 7 days | gold banner, cannot be hidden | nothing | nothing |
| read-only | red banner + links | red banner, no links | writes refused (picture + sound later) |
| blocked | lock page + plans | lock page, "voyez le patron" | lock picture |

Banner = Odoo's place and look (thin full-width strip above the navbar; gold as J01-06, red as J01b-last;
colours **provisional** until the cataloguer measures them). Mosaid wording, plain French:
- "Essai gratuit : il vous reste {N} jours." / "… 1 jour." / "Votre essai gratuit se termine aujourd'hui."
  + links **Voir les offres** · **Nous contacter**.
- Read-only, owner: "Essai terminé. Vous pouvez voir et imprimer vos documents, mais plus rien ajouter."
  + **Voir les offres**. Others: "Compte en lecture seule. Parlez-en au patron."
- Lock page: "Votre essai est terminé. Vos données sont gardées." + Voir les offres · Nous contacter ·
  Se déconnecter.
- A refused write (`account_read_only`) shows the same sentence in a toast, never a raw error.
- Arabic text keys and Darija audio: a slot per sentence now, content later with the voice work.

## Payment gate placeholder — `/abonnement` (no provider)

Three plan cards in the shape of J01-01 (name, price line, what is included, one button). Every button is
**"Nous contacter"** (opens a phone / WhatsApp link read from build config; nothing is sent by the app).
Prices show "Prix sur demande" until the owner of Mosaid gives them. No card field, no payment code, no
provider library. J02 (Odoo's subscription pages) is not captured: this page has no reference yet, so it
is drawn with the Mosaid layer and excluded from the replica gates.

## Sign-up flow touchpoints

- **Now (T1):** companies are still created by us (`create-company`). The trial starts that day. Owner
  opens his one-time link, picks his PIN, lands on the home grid with the gold banner (J01-06).
- **Next (T2, migration 0062, renumbered by the V6 API ruling in plan-new-apps: 0061 = item placeholder + sale price; own brief):** owner's first-run set-up in Odoo's shape — app choice
  (J01-02 / J01-03, blue box "30 jours d'essai gratuit. Aucune carte demandée.") -> company (J01-04 /
  J01-05, only fields we really have) -> building animation (J01b, slot for the spoken Darija welcome)
  -> first home (J01-06). Data: `companies.setup_done_at`, `companies.chosen_apps text[]` (tile display
  only, never a security rule).
- **Later (T3, needs decisions):** public self sign-up page. Needs phone verification (SMS / WhatsApp =
  a paid service), abuse limits, consent text checked by the lawyer. Not designed here.

## Tests

DB / API (0060):
- new company -> trial, last day = today + 30 (Casablanca); existing companies -> active after migrate.
- `days_left` 30 / 1 / 0 by moving `trial_ends_on` as admin; a company created at 23:30 UTC gets the
  Casablanca day, not the UTC day.
- access: last day `full`; next day `read_only`; end + 30 `read_only`; end + 31 `blocked`; `active`
  always `full`; `locked` always `blocked`.
- read-only: one write op per module (sales, purchasing, stock, money, people, chatter, settings) ->
  `account_read_only` and no row changed; every `*.list` / `*.get` / `*.aggregate` / `*.calendar` op of the
  registry runs without a read-only error (meta-test: catches a "read" that secretly writes); PDF and file
  download work; upload refused.
- blocked: allow-list ops work, one op per module refused, PDF and download refused, login still works.
- company wall: company A expired, company B untouched. `plan.status` hides dates from a non-owner.
- no app role can update `plan_state` / `trial_ends_on` or insert plan events (direct SQL as `app_user`).
- CLI: trial -> active -> locked -> trial with `--trial-days`; one event row each; bad state refused.

Web:
- banner texts for N = 30, 7, 1, 0; hidden for the day only above 7; non-owner sees none in trial.
- read-only: red banner for both roles, links only for the owner, a write shows the plain sentence.
- blocked: lock page replaces the shell, plans page reachable, sign-out works.
- `/abonnement`: three cards, every button is "Nous contacter", no price digits unless configured.
- e2e: trial home with banner; expired -> open an invoice PDF works, "Nouveau" refused with the sentence.

## Order of work

1. Merge 0058 into `feature/plan-4b-web` as reviewed. Commit the pending web changes.
2. **Brief L (api/db):** 0059 + ops + tests. Check by a different agent.
3. **Brief L (web):** buttons, badge, V-20 tick, remove Clôturer. QA by a different agent.
4. **Brief T (api/db):** 0060 + executor gate + `plan.status` + CLI + tests. **REVIEW STOP:** security
   read (Sonnet) + verdict before the web part.
5. **Brief T (web):** banner, lock page, `/abonnement`, error sentences.
6. T2 (first-run set-up, 0062) as its own brief after the owner's answers.

## Risks

- Lock: with the setting off by default nobody sees "Verrouiller" until the tick is found. That is Odoo's
  behaviour; say it in the hand-over.
- Lock: losing "Clôturer" leaves part-delivered orders open for good until "Solder le reliquat" exists.
- Trial: a read op that writes on the side (a "seen" mark, a counter) will fail in read-only; the meta-test
  finds them, each needs a decision (move the write or allow-list it).
- Trial: `SET TRANSACTION READ ONLY` must be confirmed on PGlite as well as Postgres 16 before building on it;
  if PGlite differs, fall back to a `write: true` flag on ops with default-deny.
- Trial: read-only for 30 days then lock is a product choice with legal weight (invoices are legal papers
  the company must keep). Lawyer to confirm what a locked company may still download.
- Banner and badge colours are provisional (not captured).

## Costs

None now. Later, only if the owner of Mosaid decides: a payment provider (fees per payment) and SMS /
WhatsApp verification for self sign-up.

## Questions only the owner can answer

1. Lock: follow Odoo fully (button appears only when the setting is ticked), or always show "Verrouiller"?
   Recommended: follow Odoo. Should the setting be on for the pilot company?
2. Lock: OK that "Clôturer" leaves the screen now and returns later as "Solder le reliquat"?
3. Trial: 30 days full, then 30 days read-only, then lock screen with data kept — agreed? Other lengths?
4. Trial: do companies that exist today become "active" (recommended) or start a trial?
5. Plans: names, prices, what each includes. Until then the page says "Prix sur demande".
6. Contact shown on "Nous contacter": which phone / WhatsApp number (kept in build config, not in the repo).
7. Payment provider: none now. When wanted, a separate comparison (cost, fees, Moroccan cards) comes first.
8. How long data of a locked, never-paying company is kept before deletion (lawyer / CNDP).
9. Public self sign-up (T3): wanted, and is paying for SMS verification acceptable?

---

# Verdict after build (2026-11-18)

Read: `git diff b0e4d79..feature/plan-4b-lock-trial` (3d48487 = 0059, 179504c = 0060), all source and
migration lines, the API trial tests in full, the other tests by title. **I ran no test.** The numbers
(PGlite db 719 / api 264, Postgres 16.16 db 737 / api 269, typecheck clean) are the builder's claim in
`STATUS.md`. The Sonnet security read asked for in "Order of work" step 4 is not evidenced anywhere.

## Verdict: FIX FIRST (three small items, about an hour), then merge and start Brief W

Brief L (0059) matches the plan: SHIP as built. Brief T (0060) matches the plan and the gate is sound
(default-deny, the database refuses the write, blocked = pinned allow-list, the PDF option never opens a
blocked account). Fixes before merge:

1. **`devices.revoke` must work in read-only.** It only removes access. As built, an owner in the 30
   read-only days cannot cut off a lost or stolen phone, which keeps reading every document. Add one
   constant in `contract/src/ops/plan.ts`, `PLAN_READ_ONLY_WRITE_ALLOW = ['devices.revoke']`, used by
   `applyPlanGate` (skip `SET TRANSACTION READ ONLY` for these names, never when blocked), pinned by a
   test like `PLAN_BLOCKED_ALLOW`. Tests: revoke works in read-only and the revoked session is dead;
   still `account_blocked` when blocked.
2. **Time-zone test:** drop the `2026-11-18 23:30 UTC -> 2026-11-18` assertion in
   `db/test/plan-trial.test.ts`; keep the July one. The November result depends on how recent the
   machine's time-zone data is, so it would fail on an older Postgres for no fault of ours.
3. **Sonnet security read of 0060 + executor gate** (the plan's review stop). Findings fixed or listed.

## Rulings on the builder's six points

1. **Setting without PIN: accepted.** No HT / TTC op exists to copy; the setting is reversible, moves no
   money, and needs `company.edit`. If a PIN rule for company settings comes later it covers all of them.
2. **Morocco UTC+0: logic OK, one test line to drop (fix 2).** The code names the zone
   (`Africa/Casablanca`), never an offset, so it follows whatever the time-zone data says. The switch to
   plain UTC on 2026-09-20 is on the IANA tz list as a proposed patch; I could not confirm the released
   version myself. Worst case on a server with old data: the trial day turns one hour off around
   midnight. Hand-over note: keep the database server's time-zone data current.
3. **PDF writes its file in read-only: accepted.** The option sits on one server-built call (kind
   `document`, mime PDF, bytes rendered by us), after reads that already passed the gate, and blocked
   still refuses (tested). No client input chooses it.
4. **Enrolment code refused in read-only: right** (it adds access; an owner who lost his phone is helped
   by us with `reset-owner`). **Device revoke refused: wrong** (fix 1).
5. **Read ops found by name suffix in the meta-test: acceptable.** The test is not the guard, the
   database is: a read the pattern misses can only be refused wrongly, never let a write through.
   Follow-up, not blocking: use the explicit read list already in `api/test/registry-meta.test.ts`
   (export it) so there is one list. No flags on ops.
6. **Trial dates only by column default / CLI: accepted.** One note for hosting day: the default calls
   `app._casablanca_day`, whose EXECUTE is revoked from PUBLIC, and `app.admin_set_plan` is not a
   definer function. Both work only if the admin login is a superuser or a member of `app_owner`. Check
   on the chosen host before the first `create-company`.

Also noted, no action: `plan.status.daysLeft` goes negative after the last day (web must not print it);
a PIN-protected op answers `pin_required` before `account_read_only`; `me.company` (shop: true) shows
`lockConfirmedOrders` to the shop phone, harmless.

## Brief W (web, one Opus run, `web/` only)

**Start after** V6 products is committed on `feature/plan-4b-web` and `feature/plan-4b-lock-trial` (with
the fixes) is merged into it. Branch from that. Never two builders on `web/` at once.

**Goal:** the order lock as Odoo, and the trial screens.

Lock
- Order form header, after Annuler, **no dialog**: open + unlocked + `me.company.lockConfirmedOrders`
  -> "Verrouiller" (`orders.lock`). Locked -> "Déverrouiller" (`orders.unlock`) in that place and Annuler
  absent. Both need `sales.manage`, never on a shop phone, disabled while sending,
  `invalid_transition` -> reload without an error box.
- Badge: grey pill "Verrouillé" + padlock, top-right of the sheet, only when `orders.get.locked`. Values
  provisional in `odoo-metrics.css`; one line in `replica-spec/V-05-commandes.gaps.md`.
- Remove: gear "Clôturer", `closeAction`, its dialog and texts (`ventes.json`), and `aggregateFilters`
  (`commandes.analysis.ts`, its `sendFilters` use and its tests; 0058 hides cancelled orders on the
  server). Keep the "Clôturée" step / badge so an old closed row still draws. Drop the cancel-dialog
  sentence about a draft delivery note left to cancel by hand.
- V-20, Ventes > Configuration > Paramètres: today an empty stub (`salesConfig`, `views: []` in
  `apps/registry.ts`). Build the page from the catalogue (`ventes.md` V-20) with one live tick
  "Verrouiller les ventes confirmées" (`company.set_lock_confirmed_orders`, shown to `company.edit`,
  refresh `me.company` after). Other catalogued ticks: as the catalogue rule for unbuilt settings says.
- Fixtures: the closed demo order becomes a locked one; mock API and replica API gain the three ops.

Trial
- `plan.status` read once with the session and again after any `account_*` error.
- Strip above the navbar, full width. Gold, owner only, state trial + access full: "Essai gratuit : il
  vous reste {N} jours." / "… 1 jour." / "Votre essai gratuit se termine aujourd'hui." + Voir les offres
  · Nous contacter. Can be closed for the day only when N > 7 (localStorage, keyed by date).
- Red strip, access read_only, everyone: owner "Essai terminé. Vous pouvez voir et imprimer vos
  documents, mais plus rien ajouter." + Voir les offres; others "Compte en lecture seule. Parlez-en au
  patron." (no links). Never print a negative `daysLeft`.
- Lock page replaces the shell when access is blocked: "Votre essai est terminé. Vos données sont
  gardées." + Voir les offres · Nous contacter · Se déconnecter (owner); others "voyez le patron" +
  Se déconnecter. `/abonnement` stays reachable.
- `/abonnement`: three cards (name, "Prix sur demande", what is included, button "Nous contacter" =
  phone / WhatsApp link from build config; button hidden if not configured). No price digits, no
  payment code. Mosaid layer, excluded from replica gates.
- Errors, in one place (`src/api/query.ts` / `client.ts`): `account_read_only` -> toast with the
  read-only sentence, never a raw code, then refresh `plan.status`; `account_blocked` -> refresh
  `plan.status`, which shows the lock page. No retry on either.
- Colours provisional in `odoo-metrics.css`. Text keys in `i18n/fr`; an empty Arabic slot per sentence.

**Rules:** `web/` only; no new library; no change to `api/`, `db/`, `contract/`; replica gates for V-03 /
V-05 must stay equal with the setting off; ask before any install.

**Done when (paste outputs):** vitest — buttons per state (setting off / on, locked, cancelled, no
`sales.manage`, shop), no dialog opens, badge only when locked, reload on `invalid_transition`, V-20
tick, no "Clôturer" anywhere, strip texts for N = 30 / 7 / 1 / 0, hide only above 7, non-owner sees no
gold strip, red strip per role, lock page + sign-out, three cards with no digits, both error codes
handled globally. e2e — setting on, lock, badge and no Annuler, unlock, cancel; trial home with strip;
expired -> invoice PDF opens, "Nouveau" refused with the sentence. `tsc` clean, replica gates green,
order screenshots re-baselined. QA by a different agent (Sonnet).

**Report:** Done · Tested · Failed · Left · Your call.

## Open for the owner (questions 1 to 9 above still stand, plus one)

10. In read-only, may the owner also remove a person (not only revoke a phone)? Built answer: no.
