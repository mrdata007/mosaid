# Plan 4b — verdict on V4 (Commandes, Clients, Équipes commerciales): missing ops and doubts

Date: 2026-11-18. Branch `feature/plan-4b-web`, commits 1e8ba3b, 23c0cb6.
Basis: STATUS, the three gaps files (V-05, V-06, V-07), `contract/src/ops/{partners,sales,analysis}.ts`,
`api/src/registry/{partners,sales}.ts`, `api/src/pdf/routes.ts`, migrations 0024, 0028, 0029, 0057, DECISIONS.
**Not done here:** no test suite and no gate was re-run; nothing was built. Code was read only.

## Verdict in one line

**V4 web is accepted as built. Build items 1–6 now in one API run (Brief A), then wire them (Brief B).
Sales teams stay a stub.** No migration needed, no new library, no service, no cost.

## Summary table

| # | Item | Ruling | Kind | Permission | PIN (stepUp) | `*_once` |
|---|---|---|---|---|---|---|
| 1 | `customers.get` | now | read | `partners.view` | no | no |
| 2 | customers.list `activityState`, `salesCount`, `invoiceCount` | now | read | `partners.view` (+ `sales.view` for the counts) | no | no |
| 2 | customers.list `email` | later | — | — | — | — |
| 3 | `orders.calendar` | now | read | `sales.view` | no | no |
| 4 | `orders.cancel`, `orders.close` | now | write | `sales.manage` | no | no |
| 5 | PDF kind `order` | now | read (writes one file) | `sales.view` | no | no |
| 6 | `customers.create` without a picture | now | write | `partners.edit` | no | no |
| 7 | Sales teams | later (stub stays) | — | — | — | — |
| — | "Mettre en devis" on an order | never | — | — | — | — |

Shared rule for every op here: `shop: false`, company wall as today, every value an enum or a parameter of one
fixed statement, reads call `app.require_permission` in the first column (a role without the code gets
`forbidden_role`, not an empty answer).

## 1. `customers.get` — now

- Input `{ customerId: Id }`. Output `(Customer + { checkStatus: CheckStatus, salesCount, invoiceCount,
  activityState }) | null`. `null` for an unknown id **and** for another company's id (same answer, no hint).
- `checkStatus` = status of the customer's latest text check (`none` when there is none). No check note, no
  checker name (the Checker's screen keeps those).
- Counts and `activityState`: same meaning as point 2.
- Tests: found; unknown id -> null; other company's id -> null; role without `partners.view` -> forbidden_role;
  the four check states (none, waiting after create, approved, rejected); a legal change puts it back to waiting.

## 2. customers.list row fields

**Now: `activityState`, `salesCount`, `invoiceCount`.**
- `activityState: 'none' | 'overdue' | 'today' | 'planned'`, required (never optional). One call of
  `app.record_activity_states('customer', ids[])` per page (0057 already knows the type `customer`).
- `salesCount: number | null` = the customer's sales orders that are not cancelled.
  `invoiceCount: number | null` = posted invoices (kind `invoice`; drafts, cancelled and credit notes not counted).
  Both are `null` when the caller lacks `sales.view` (a count is information about sales; a person who only
  sees contacts must not get it). The web hides the counter on `null`.
- Counts are computed for the page's ids in one grouped query (never once per row).
- Tests: states none / planned / today / overdue; counts exact with a cancelled order, a draft invoice and a
  credit note present (none of them counted); caller without `sales.view` gets `null`, not `0`; other company's
  orders never counted; one activity call per 80-row page (as the 0057 test).

**Later: `email`.** The database has no e-mail on customers. It comes with the "send by e-mail" work, which
needs the owner's OK anyway (it is contact data: Checker and privacy rules to settle then). Column stays a stub.

## 3. `orders.calendar` — now

- Same shape as `quotes.calendar`. Input `{ from: IsoDate, to: IsoDate, filters, search }` with the filters
  and search fields of `orders.list` (incl. `mine`, `to_invoice`, status). Period at most 92 days, both ends
  kept; at most 500 rows + `truncated`.
- Output rows: `{ id, displayNumber, date (= order date), customerName, ttcCentimes, status, invoiceStatus }`
  (mirror the quotes row; `invoiceStatus` is the one extra field).
- The condition is `app._order_list_match` (0057), not a copy. Lives in `contract/src/ops/analysis.ts` next to
  `quotes.calendar`.
- Tests: for a filter x search matrix, calendar ids = `orders.list` ids over the same period; 93 days refused;
  501 rows -> 500 + `truncated: true`; `%` and `_` in a search match literally; forbidden without `sales.view`.

## 4. `orders.cancel`, `orders.close` — now

- `orders.cancel { orderId }` -> `Ok`. Calls `app.cancel_sales_order`. Errors: `not_found`,
  `invalid_transition` (not open), `document_linked` (a posted delivery note, or a draft / posted invoice).
- `orders.close { orderId }` -> `Ok`. Calls `app.close_sales_order`. Errors: `not_found`, `invalid_transition`.
- **No PIN, no `clientEventId`.** Same reasoning as `quotes.cancel` and `purchase_orders.close`: neither moves
  money or stock (the database refuses a cancel as soon as goods left or an invoice exists), both go one way,
  and a second call answers `invalid_transition`. The "money / stock writes ask the PIN" rule is not touched.
- A cancelled order **keeps its BC number** (as a cancelled quote keeps DV). Nothing is renumbered. The quote
  behind it stays "accepted" and is not reopened: a new deal = a new quote.
- **No migration**: the two functions exist and are granted. Known limit, accepted: the order row does not
  store who / when for a cancel (only the audit trail does). If the form must print "Annulé le … par …",
  that is a later migration; do not invent it on the screen.
- Builder must **report, not guess**: what a closed order still allows (new delivery note? new invoice?). Write
  one test that pins today's behaviour and one line in `db/gaps/`. If a closed order still accepts a delivery,
  flag it in the report; do not change the database in this brief.
- Tests: open -> cancelled; open -> closed; second call -> invalid_transition (both); cancel with a posted
  delivery note -> document_linked; cancel with a draft invoice -> document_linked; cancel with only a draft
  delivery note -> allowed (pin today's rule, and report what happens to that draft); other company's id ->
  not_found; `sales.view` only -> forbidden_role; shop phone refused; after cancel `orders.list` shows
  `nothing_to_invoice` and `displayNumber` unchanged; cancelled orders stay out of `orders.aggregate` totals
  (pin whatever the rule is today and say it).

## 5. PDF kind `order` — now

- `POST /v1/documents/order/:id/pdf` -> file id, same route, same HMAC file id and owner rule (0048) as the
  other kinds. Permission `sales.view` (through `orders.get`). No PIN: it changes no business data.
- Title "Bon de commande", number = `displayNumber` (BC-YYYY-NNNN), amounts in DH, lines in the **line unit**
  (the ordered quantity, not Livré / Facturé), totals HT / TVA / TTC from the server. Cancelled -> the ANNULÉ
  mark (as quotes). It is **not** an invoice: no invoice legal mentions beyond the company block the quote
  PDF already prints, and never the word "Facture" or "Pro forma".
- "PRO FORMA" button: later (its own wording must be checked by the accountant).
- Tests: open order -> PDF with BC number and DH; cancelled -> ANNULÉ; other company's id -> 404; without
  `sales.view` -> 403; same order twice -> same file id (no duplicate file); unknown kind still refused.

## 6. `customers.create` without a picture — now, and no picture field for people

- Contract: `photoPath: PhotoPath.optional()`. When absent the API passes a fixed placeholder to
  `app.create_customer` (same idea as the importer's `placeholder:odoo-import`; use `placeholder:web`).
  No migration: the column stays NOT NULL. Output `photoPath` stays a string; the web never shows it.
- Web: "Nouveau" goes live with **no** picture field. Company and person both get the drawn building /
  silhouette. This keeps the "no photos of people" rule safe by construction (a free upload box cannot tell a
  logo from a face). A **company logo** upload (only when "Société" is ticked) is a later, separate decision.
- The create opens a Checker check as today; the toast says so (as for a legal change).
- Tests: create without `photoPath` -> id, row readable by `customers.get`, `checkStatus: 'waiting'`; create
  with a valid `file:` path still works; a malformed path still refused; duplicate ICE / bad ICE answers as
  today; without `partners.edit` -> forbidden_role.

## 7. Sales teams — later; the stub stays

No table, no op, and a small company has one sales "team". Building it now means inventing data.
- Pilot build: the two menu entries are absent (not a "coming soon" page). Replica build: stub as now.
- When it is wanted (after V5), the data plan is small: `sales_teams (id, company_id, name, leader_user_id,
  invoicing_target_centimes, active)`, `sales_team_members`, one nullable `sales_team_id` on quotes and
  orders, then group-by team in the two aggregates. One migration, own review. Not before the owner asks.

## Doubts

**(a) Livré / Facturé in the item's base unit, Quantité in the line unit — fix in the API, not on the screen.**
Quantities shown side by side must be in one unit and the server computes official figures. `orders.get`
lines gain `deliveredLineQty` and `invoicedLineQty` (and `toInvoiceLineQty`): the base figure x `qty / qty_base`
of that line, 3 decimals; equal to the base figure when the line has no base quantity (service line).
`deliveredLineQty` stays `null` where `deliveredQty` is `null`. The base fields stay (invoicing uses them).
The web shows the `…LineQty` fields; it never converts.
Tests: a line sold in a pack of 12 with 6 packs delivered shows 6, not 72; a service line unchanged; rounding
at 3 decimals; sum check: line figure x factor = base figure.

**(b) Every order button a stub, invoicing left to V5 — OK, with three buttons going live now.**
Live after Brief A: **Aperçu** (PDF), **Annuler**, and **Verrouiller** (gear menu; `orders.close`).
Stay stubs: Créer une facture (V5, own builder + checker + security look), PRO FORMA (later), Envoyer par
e-mail (owner's OK first). **"Mettre en devis": never** — order lines are written once and the BC number is
kept; in the pilot build the button is absent, in the replica build it is an inert drawing with a gap line.

**(c) Archived customers hidden by a filter nobody sees — OK as a default, but it must be reachable.**
Hiding archived records by default is what the reference does. Add the filter entry **"Archivé"** in the
Filtres menu (the op already takes `archived`); picking it shows a normal facet. Without it an archived
customer can never be found or un-archived from the list. A direct link to an archived customer still opens
the form (read-only, "Désarchiver" in the gear), as built.

## Brief A — API builder (one run, branch from `feature/plan-4b-web`; a different agent checks)

Goal: items 1–6 and doubt (a), exactly as written above. No migration expected; if one turns out to be
needed, stop and report first.
- Files: `contract/src/ops/{partners,sales,analysis}.ts`, `api/src/registry/{partners,sales,analysis}.ts`,
  `api/src/pdf/routes.ts`, their tests, `db/gaps/` (closed-order note; fix the stale "activityState is
  optional" line in `list-activity-states.md`).
- Ops: `customers.get`; customers.list + `activityState` / `salesCount` / `invoiceCount`; `orders.calendar`;
  `orders.cancel`; `orders.close`; PDF kind `order`; `customers.create` photoPath optional; `orders.get`
  `…LineQty` fields.
- Rules: no PIN and no `clientEventId` on any of them; `shop: false`; permission lists equal between TS and
  SQL; new row fields required, not optional (web fixtures are updated in Brief B).
- Done when: every test listed in points 1–6 and (a) passes with output pasted (PGlite and Postgres 16);
  root typecheck clean; the report says what a closed order still allows and what a cancel does to a draft
  delivery note.

## Brief B — web builder (after Brief A is merged into the branch; `web/` only)

Wiring:
- Customer form opens with `customers.get` (delete the list paging); show the Checker status; smart button
  "Ventes N" / "Factures N" from the counts (inert until their screens exist; hidden on `null`).
- Clients kanban + list: clock from `activityState`, counters on cards; "Nouveau" live (no picture field);
  Filtres gains "Archivé". E-mail column stays a stub.
- Commandes: calendar view live on `orders.calendar` (list's filters + search through the shared `searchOf`).
- Order form: Aperçu (PDF tab opened in the click), Annuler, gear "Verrouiller". Both writes only for
  `sales.manage`, never on a shop phone, each behind a confirm dialog in plain French naming the order and the
  customer ("Annuler la commande BC-… de … ? Elle garde son numéro." / "Verrouiller BC-… ? Pas de
  déverrouillage."). No PIN box. `invalid_transition` -> reload and show the real state, no error box;
  `document_linked` -> "Un bon de livraison ou une facture existe déjà pour cette commande."; button disabled
  while sending. Livré / Facturé from the `…LineQty` fields.
- Pilot build: Équipes commerciales entries and "Mettre en devis" absent.
- Fixtures / mocks carry the new required fields; gaps files V-05 / V-07 updated (remove the closed lines,
  keep the rest); e2e: cancel an order, lock an order, create a customer, find and un-archive an archived one,
  orders calendar keeps filter + search.

W12–W14 polish list (same run):
- Followers dropdown: row pitch 34 -> 29 px.
- Dialog close X: 12 -> 18 px.
- Calendar mini-month: today dot; week-number in a grey box.
- Activity view: "+" bold; sliders icon filled.
- Followers badge: 3 px.
Mark any value read from a JPEG as provisional in `odoo-metrics.css`. Re-run gates 1–3, paste the numbers in
`web/replica-spec/README.md`, update the gaps files; any screen still over 8 % lists every remaining difference.
Checker: a different agent opens the `side.png` of each touched screen.

## Risks

- Counts on a customer page add two grouped lookups per page: check with an 80-row page on the imported
  data size (hundreds of customers, thousands of orders).
- A closed order's exact effect on deliveries / invoicing is not verified here; Brief A must pin it before the
  "Verrouiller" button ships. If closing blocks nothing, the button's wording is misleading.
- Cancel leaves a draft delivery note behind (the database only blocks on posted notes): to be confirmed by
  the Brief A test; may need a follow-up rule.
- Placeholder picture text is a second magic value beside the importer's: keep both in one shared constant.
- Polish values come from JPEGs; they may move a pixel when the cataloguer measures.

## Costs

None.

## Questions only the owner can answer

1. OK to build Brief A now (seven small API changes, no migration)?
2. Order cancel without a PIN, like quote cancel: agreed? (It cannot be cancelled once goods left or an
   invoice exists.)
3. Customers created on the web get no picture at all for now; a company-logo upload later: agreed?
4. Sales teams: leave out until asked for, and hide the menu in the pilot build: agreed?
5. Customer e-mail: wanted before the "send by e-mail" work, or with it?

## Addendum (after Brief A)

Date: 2026-11-18, HEAD after 761ad53. Basis: `db/gaps/orders-cancel-close.md`, `db/gaps/list-activity-states.md`,
`app.close_sales_order` (0028), `app._order_list_match` (0057). Code read only; no test re-run here.
**None of the three points blocks Brief B. No migration inside Brief B.** One small follow-up migration
(0058, own builder + checker) is ruled below.

### A1. Closed order — ship in Brief B, under the name "Clôturer" (not "Verrouiller")

- Database behaviour is **kept as is**: closed = "nothing more to deliver"; what was delivered can still be
  invoiced. That is the useful rule (close the undelivered rest, then bill). It is not Odoo's "Verrouiller"
  (which freezes edits and still lets goods go out), so that word must not be on the button.
- Gear entry: **"Clôturer"**. Status badge: **"Clôturée"**. This replaces "Verrouiller" everywhere in §4, (b)
  and Brief B. Replica build: same place in the gear menu as Odoo's "Verrouiller", our label, one line in
  the V-05 gaps file as a wanted difference.
- Confirm dialog: title "Clôturer la commande BC-… de {client} ?"; body "Plus aucune livraison sur cette
  commande : pas de nouveau bon de livraison, et un bon en brouillon ne pourra plus être validé. Ce qui est
  déjà livré reste facturable. Pas de réouverture."; buttons "Clôturer" / "Retour".
- Rest as Brief B said: `sales.manage` only, never on a shop phone, no PIN, `invalid_transition` -> reload.

### A2. Cancel with a draft delivery note — OK for Brief B; clean-up comes in 0058

- Today's rule is safe (the draft can never be posted, no stock moves), only untidy. Brief B ships on it.
  Cancel dialog gains one sentence: "Un bon de livraison en brouillon reste à annuler à la main."
- Follow-up 0058: `app.cancel_sales_order` **and** `app.close_sales_order` cancel, in the same transaction,
  every **draft** delivery note whose `sales_order_id` is the order (same effect and same audit line as
  `deliveries.cancel`; posted notes untouched). Then drop the sentence above and the "brouillon" clause of A1.
- Tests for 0058: cancel with one / two drafts -> order and drafts cancelled; close with a draft -> draft
  cancelled, posted note untouched and still invoiceable; cancel with a posted note still `document_linked`
  and **nothing** changed (draft beside it stays a draft); another company's draft never touched; one audit
  line per note; a failing step rolls the whole cancel back; second call -> `invalid_transition`.

### A3. orders.aggregate counts cancelled orders — change, but not in Brief B

- Ruling stands: a cancelled order is not a sale, so it stays out of graph / pivot figures by default, as
  quotes already do since 0049. `orders.list` and its footer keep showing every status (the footer sums the
  rows on screen).
- Brief B (no migration): when the user picked no status filter, `commandes.analysis.ts` sends
  `filters: ['open', 'closed']` (plus the user's other filters) to `orders.aggregate`; one helper, one
  comment, one unit test. Choosing "Annulé" by hand still shows them.
- 0058 makes it the server default: `app._order_list_match` gets `p_hide_cancelled` exactly like the quotes
  function; `orders.aggregate` passes true, `orders.list` / `orders.calendar` false. Then the web helper goes.
- Tests for 0058: no status filter -> a cancelled order is out of count / HT / TTC / left-to-invoice; filter
  `cancelled` -> only it; filter `open` unchanged; `orders.list` and `orders.calendar` ids unchanged (still
  every status); search x filter matrix still equal between list and calendar. Update the pin in
  `api/test/orders-v4.test.ts` and the last line of both gaps files.

### Question for the owner

6. "Clôturer" = no more deliveries, already-delivered goods still invoiceable: is that the meaning wanted, or
   must a closed order also refuse new invoices (stricter rule = extra migration)?
