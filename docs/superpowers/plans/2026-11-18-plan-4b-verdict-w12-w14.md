# Plan 4b — verdict on W12 (chatter), W13 (kanban), W14 (calendar / pivot / graph / activity)

Date: 2026-11-18. Branch `feature/plan-4b-web`, commits 59da66f, 530dce8, 353f5bd.
Basis: `web/replica-spec/README.md` (W12–W14 table), the three gaps files, the contract files
(`contract/src/ops/sales.ts`, `analysis.ts`, `chatter.ts`), the chatter design, and five `web/.diff/<id>/side.png`
(calendar, activity, dialog, kanban, chatter-note) plus the phone list baseline, opened and looked at.
**Not done here:** the gates were not re-run; the percentages are the builder's, from the README.

## Verdict in one line

**Not ready to merge as is: four small web fixes (F1–F4) and three API additions (a, b, c) first.** Everything
else is accepted with its written gap line. No new library, no new service, no monthly cost.

## 1. Gate 2 results over 8 %

| Screen | Ruling | Reason |
|---|---|---|
| Calendar 12.2 / 27.3 % | **Fix (F1)** | The gaps file blames the notice and chevrons; the picture shows a real layout fault it does not list. |
| Chatter-note 11.4 / 29.6 % | **Fix (F2)** | The composer is drawn as a different widget; it is on every record, so it is seen all day. |
| Dialog Planifier 23.5 / 28.0 % | **Fix (F3)** | Field focus and rest styles are ours, not Odoo's; cheap. The avatar field stays a gap (d). |
| Activity 24.7 / 22.7 % | Accept | Six company types against nine (three belong to products we drop, reason (b)): every column moves. Nothing to fix. |
| Pivot 11.0 / 14.7 % | Accept | Systray, our corner icon, one month of invented data. Gate 1 passes. |
| Chatter form / followers 12.5–14.1 % | Accept | Systray, smart button, bookmark, pager, follower rows: all already in V-03-form.gaps.md. |

**F1 calendar** (`web/src/views/calendar/*`)
- Week rows must be equal height. Today the week holding events grows (about 98 px) and the others shrink to
  70 px; the reference has six equal rows of about 75 px. Use `grid-template-rows: repeat(n, minmax(0, 1fr))`,
  and show as many events as fit, then "+n de plus" (the cell never grows).
- Day number sits 4 px too low (16 px under the row top, reference 12 px). Same for the today circle.
- Remove the notice "Pas appliqué à cette vue" once op (b) is wired. Chevrons stay (d).

**F2 chatter composer** (`web/src/views/chatter/*`)
- One bordered box holding a borderless text area and, inside the same box, the icon row (emoji and paperclip
  at the start, expand at the end). Today the icons hang under the box and the text area has its own 2 px
  focus frame.
- Text area opens one line high and grows with the text; no resize handle.

**F3 activity dialog**
- Fields: bottom line only, and only on hover / focus (the focused field gets a coloured bottom line, never a
  four-sided box). Résumé and Assigné à show no line at rest.
- First field row at y 170, row pitch 37 (ours 176 and 40). Header bottom line at y 142 (ours 147): check
  against the G-13 dialog header numbers. Note area: no resize handle.
- Values read from the JPEG are provisional; mark them so in `odoo-metrics.css`.

**F4 phone control panel** — see point 4.

After F1–F4: re-run gates 1–3, paste the new numbers in the README table, update the gaps files. Any screen
still over 8 % needs every remaining difference as a gap line (rule unchanged).

## 2. Kanban status pill, radius 2 instead of 800 — OK

The screenshot clearly shows square corners; a picture beats one number that contradicts it. Keep it as one
token so it is a one-line change. Cataloguer re-measures (the 800 was probably read from another element).

## 3. Pivot cell padding 7.75 instead of 8 — OK for merge, not the final answer

It is inside the 1 px tolerance and gate 1 passes. But a fractional padding usually hides a border difference
(Odoo's line is 1 device px = 0.667 CSS px). Follow-up: cataloguer measures row pitch and border; if the list
view already hits the pitch with padding 8, the pivot uses the same border rule and 7.75 goes away. Keep it as
one commented token until then.

## 4. Phone: pager and view switcher on their own row — OK in principle, one fix (F4)

There is **no Odoo phone screenshot** in the catalogue (00-global.md G-25; plan W-D4b (b): captured in the phone
block). So it cannot be judged against Odoo, only against "usable under 768 px". It is usable.
**F4:** the baseline shows the pager and the switcher on two separate rows, so five rows of chrome (about
200 px of 844) sit above the list. Put both on **one** row: pager at the start, the six view buttons at the end
(about 130 + 215 px, fits 358). When the phone reference is captured, expect the switcher to change again
(Odoo likely folds it into one button; **unverified**).

## 5. Missing API ops

**Build now, before merge: (a), (b), (c).** One API builder run, a different agent checks. **(d) later.**
Shared rule for all: read-only, `shop: false`, no step-up, company wall as today, every value an enum or a
parameter of one fixed statement (no SQL text from the client).

**(a) `activityState` on list rows — now.** It is already in the chatter design (§8) and removes three stubs
(list Activités column, kanban clock, activity popover trigger).
- Contract: `QuoteRow` gains `activityState: 'none' | 'overdue' | 'today' | 'planned'` (worst planned activity
  of anyone on that record, today = Africa/Casablanca). Same field on the orders list row (V4 is next).
- Input unchanged. Permission: the list's own See code (`sales.view`), nothing more.
- Database: migration `0057` (check the last number first; today 0056): a set-based function
  `app.record_activity_states(type, ids uuid[])` returning (id, state), `SECURITY DEFINER`, pinned
  `search_path`, checks the type's See code once, filters on the caller's company, called once per page (never
  once per row). `record_activity_state` stays revoked from `app_user` (0046 S2).
- Not in this op: per-column counts for the kanban progress bar. It stays a stub (a count is an official
  figure, so it would need server sums per group: later with (d)).
- Tests: a person without `sales.view` gets nothing; another company's record id returns no state; states
  none / planned / today / overdue each proven.

**(b) filters and search on `quotes.calendar` — now.** Showing a "Mes devis" chip above everybody's quotes is a
wrong screen, not a cosmetic gap.
- Input adds `filters` (the same seven values as `quotes.list`, default `[]`) and
  `search: { field: 'customer' | 'number', text 1–100 } | null`. Meaning identical to `quotes.list`.
- Output, the 92-day limit, the 500-row cap and `truncated` unchanged. Permission `sales.view`.
- Test: same filters and search on `quotes.list` and `quotes.calendar` over one period give the same ids.

**(c) text search on `quotes.aggregate` — now.** Same reason, same code path as (b).
- Input adds the same `search` object. Cells **and** totals follow it. Same for `orders.aggregate` with the
  search fields of the orders list (needed by V7). Permission `sales.view`.
- Test: for a search, `totals` equals the `quotes.list` totals with the same filters, search and period.
- Rule for (b) and (c): the filter / search condition is written once and reused by the three ops, so they
  cannot drift apart.

**(d) everyone's planned activities for a list's records — later** (before the Block 2 review stop, not before
this merge). The activity view says honestly what it shows, shows no wrong number, and the reference action is
empty anyway. Contract to build then:
- `quotes.activities`. Input: `filters` and `search` as `quotes.list`, `offset`, `limit` (max 80 records).
- Output: `{ rows: [{ recordId, displayNumber | null, customerName, activities: [{ id, activityTypeId,
  summary, dueDate, dueState, assignedUserId, assignedName }] }], total }`. Only records with at least one
  planned activity, worst due date first, at most 20 activities per record. No note text.
- Permission: `sales.view` (the same See rule as reading one record's activities today). One such op per list
  that gets an activity view; no generic "any record type" op, because filters differ per list.

Web wiring after (a)–(c) (part of the first brief): draw the clock from `activityState` (overdue = danger,
today = warning, planned = success, none = muted), pass filters / search to calendar, pivot and graph, delete
the "Pas appliqué" notices for those views, update the gaps files.

## 6. Unmeasured numbers — do not block merge

They go to the cataloguer follow-up list. Gate 1 gains the keys when each is measured; until then the values
are marked provisional. List: chatter thread rows, composer box, followers dropdown, dialog fields (row pitch,
label column, header height, close button), calendar today circle, day-number offset and week-row height,
kanban pill radius and padding, pivot row pitch and border, graph bar colour, the many2one-with-avatar field,
phone width (phone block).

## 7. Build order for Ventes

Changed from the plan's V3 → V9 to: **V3 close-out → V4 → V6 → V5 → V9 → V7 → V8.**
- V4 (orders, customers) and V6 (products) first: a quote cannot be made without a customer and a product.
- V5 (to invoice) after them: it touches money and the invoicing lock, so it gets its own builder + checker
  and a security look. It should not be rushed in front of master data.
- V9 (preview / PDF) closes the quote journey. V7 (analysis) is cheap reuse of the pivot and graph. V8
  (configuration) is mostly stubs and goes last.

**Brief 0 (API builder, runs first):** ops (a), (b), (c) exactly as in point 5. Files: `contract/src/ops/sales.ts`,
`contract/src/ops/analysis.ts`, `api/src/registry/sales.ts`, `api/src/registry/analysis.ts`,
`db/migrations/0057_*.sql`, their tests. Done when: the tests named in point 5 pass with output pasted;
permission lists equal between TS and SQL.

**Brief 1 (web builder, one Opus run) = V3 close-out. No V4 work in it.**
- F1 calendar rows and day number; F2 composer box; F3 dialog fields; F4 phone row.
- Wire (a), (b), (c); remove the notices and the three clock stubs; fixtures and mocks updated.
- One e2e: with a filter and a text search set, switch list → kanban → calendar → pivot → graph → activity
  and back; the search stays and each view's request carries it (activity excepted until (d)).
- Gates 1–3 re-run, numbers in the README, gaps files updated, own baselines regenerated once and looked at.
- Does not touch contract / api / db files. Add `web/tsconfig.tsbuildinfo` to `.gitignore` (untracked today).
- Checker: a different agent opens every `side.png` / `overlay.png` of the nine W12–W14 screens.

**Brief 2 — [x] done 2026-11-18 (see STATUS):** V4a = Commandes list + order form states (reuses list and form). V4b = Clients kanban /
list / form; Équipes commerciales = stub.

## Risks

- F1–F3 use numbers read from JPEGs. They may move by a pixel or two when the cataloguer measures.
- (a) adds a lookup to every list page: must be one set-based call, checked with a 80-row page.
- (b) and (c) written three times would drift: one shared condition, proven by the equal-ids / equal-totals tests.
- Phone layout will change again when the Odoo phone reference exists.

## Costs

None. No new package, no service, no API credits.

## Questions only the owner can answer

1. OK to build API ops (a), (b), (c) now (one new migration, 0057)?
2. Merge to main after Brief 0 + Brief 1 pass, or keep the branch open until the Block 2 review stop?
3. New order V4 → V6 → V5 → V9 → V7 → V8: agreed?
