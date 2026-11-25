# L2 — Vérification: bulk decide, search, pages, real history (migrations 0580–0589)

Read against `origin/main` on 2026-11-25. Fixes BUG-025, 027, 028, 029.

## Goal
The owner of a company with ~500 imported customer/supplier cards clears them in a few minutes with ONE PIN, finds any card by search, and sees every past decision after a reload.

## What exists today (do not rebuild)
- Table `text_checks` (0024), one waiting check per subject. `app.decide_text_check_at(id, approve, note, expected_rev)` (0408) does all per-card checks: `text.check`, four-eyes (0231), stale revision, bill hash.
- Ops `checks.waiting` (returns ALL rows, no paging), `checks.decide` (no PIN), `checks.get`, in `contract/src/ops/partners.ts` + `api/src/registry/partners.ts`. Leave these three untouched.
- Historique reads ids kept in the browser (`readHistory()` in `logic.ts`): that is BUG-027. The data is already in `text_checks` (`decided_by`, `decided_at`, `note`).
- The sidebar counter (`CheckerCounter.tsx`) loads the full waiting list on every page just to count it.

## Exact behaviour
1. **List (À vérifier)**: server pages of 50, oldest first. Search box (name of customer/supplier, supplier ref of a bill). Filters: type, age, asked by. Sort on date asked. All state in the URL.
2. **Select**: checkbox per row, "select this page", and "select all N matching" (only bulk-allowed types, max 2,000).
3. **Bulk decide**: buttons "Approuver la sélection" / "Refuser la sélection" (refuse needs a reason). A confirm dialog shows the count per type. PIN asked once if the 60-minute window is not fresh.
4. **Bulk is allowed only for `customer` and `supplier` cards.** Bills, invoices, company legal, worker identity, tender bid, guarantee, qualification, contract terms, décompte: one by one, as today. Their checkbox is disabled with a short reason.
5. The web sends chunks of **100 cards**, one after the other, with a progress bar and a Stop button. Each chunk is one transaction and has its own `clientEventId`.
6. **Result screen**: approved / refused / skipped, with the reason per skipped card (changed since shown, already decided, asked by you, not found). Skipped cards stay in the list.
7. **Historique**: every decided check from the server, newest first, paged, filters decision / type / decided by / dates, shows reason and "decided in a batch of N".
8. **Asked by** shows a name everywhere. Never a UUID. Unknown user: "Utilisateur supprimé".
9. **Sidebar**: one compact line (icon, number, short label), max 44 px high; the app list scrolls with a visible scrollbar.

## Data model (0580–0582)
- **0580** indexes: `text_checks (company_id, status, requested_at, id)`; `(company_id, decided_at DESC, id) WHERE status <> 'waiting'`. Table `text_check_batches` (id, company_id, client_event_id, decided_by, decided_at, approve, note, asked, approved, rejected, skipped, results jsonb; RLS company + `text.check`, SELECT only, append-only). Column `text_checks.batch_id` (nullable, FK).
- **0581** read functions, SECURITY DEFINER, `text.check` required inside:
  - `app.text_checks_page(status, types[], requested_by, age, decision, decided_by, from, to, search, sort_dir, offset, limit)` returns rows + total + facets (count per type, per requester with display name). It resolves names inside the function (root cause of BUG-028 to confirm first: the join on `public.users` is hidden by row security for the caller). Keeps the construction-pack and Marchés-plan filters of `checks.waiting`.
  - `app.text_checks_count()` returns the waiting number.
  - `app.text_checks_bulk_ids(same filters)` returns up to 2,000 `(id, subject_rev)` of bulk-allowed types.
- **0582** `app.decide_text_checks_once(p_event, p_approve, p_note, p_items jsonb)`:
  - `text.check`; `app._event_begin(p_event, 'checks_bulk', hash)`; a replay returns the stored batch result and writes nothing.
  - 1..100 items, no duplicate id, every item carries `expected_rev` (required here).
  - Cards handled in id order (no deadlock). Each card in its own sub-block calling `app.decide_text_check_at` unchanged, so single and bulk can never differ. Known errors (`stale`, `already_decided`, `forbidden_role`, `not_found`) become that card's outcome; any other error fails the whole chunk.
  - A card whose type is not customer/supplier gets outcome `not_bulk` without calling decide. This matters: the pack and plan gates in `api/src/executor.ts` only look at `input.checkId`, so a bulk op would walk past them.
  - Writes one `text_check_batches` row and sets `batch_id` on decided cards. Returns batch id + outcomes.

## API ops (new files `contract/src/ops/checks.ts`, `api/src/registry/checks.ts`)
| Op | Input | Output | Right | PIN |
|---|---|---|---|---|
| `checks.page` | status, filters, search (≤100 chars), sort, offset, limit ≤ 80 | rows (with `subjectRev`, `requestedByName`, `decidedByName`, `note`, `batchSize`), total, facets | text.check | no |
| `checks.count` | none | `{ waiting }` | text.check | no |
| `checks.bulk_ids` | same filters | `[{ checkId, expectedRev }]` ≤ 2,000 | text.check | no |
| `checks.decide_many` | clientEventId, approve, note (required when refusing), items 1..100 `{checkId, expectedRev}` | batchId, results `[{checkId, outcome}]`, counts | text.check | **yes (`stepUp: true`)** |

Single `checks.decide` keeps no PIN (PIN stays rare). Read ops go in the read list; `decide_many` is a write for the plan gates.

## Screens (FR + AR)
- **Desktop 1440**: table with checkbox column, search + filters row, pager "1–50 / 503", sticky bulk bar when ≥ 1 selected.
- **Phone 375**: cards with a large checkbox, search on top, filters in a sheet, bulk bar fixed at the bottom, two big buttons.
- AR: mirrored, names in `<bdi>`, numbers Western. Every new text in `verification.json` FR and AR.

## Files this lane owns
`web/src/apps/verification/**`, `web/src/i18n/{fr,ar}/verification.json`, `web/e2e/verification.spec.ts` (+ its screenshots), `contract/src/ops/checks.ts`, `api/src/registry/checks.ts`, `api/test/checks-bulk.test.ts`, `db/migrations/0580–0582`, `db/test/checks-bulk.test.ts`. Nothing else.

## Lead changes needed first
1. Empty `checks.ts` in contract and registry, wired into `contract/src/index.ts` (ALL_OPS) and `api/src/registry/index.ts`.
2. Lists: `api/test/read-ops.ts`, plan lists in `contract/src/ops/plan.ts`, `web/e2e/mock-api.ts` entries for the 4 ops.
3. `web/src/shell/shell.css` + `CustomerNav.tsx`: compact `.design-review`, scrollable `.design-destinations` (BUG-029). The lane only changes the content of `CheckerCounter.tsx` (use `checks.count`).
4. Health test no longer names the last migration (L0).

## Tests
- **db**: bulk approve 100 customers; mixed chunk (1 stale, 1 already decided, 1 asked by a non-owner caller, 1 bill → `not_bulk`) gives the right outcome each and decides the rest; replay of the same event writes nothing; same event with other content → `invalid_event`; 101 items refused; duplicate ids refused; other company's ids → `not_found`; caller without `text.check` refused; two bulk calls in parallel on overlapping cards → each card decided once, no deadlock; pack-off company: pack subjects never listed, never decided; page/total/facets right with 600 rows; search finds by name.
- **api**: `decide_many` without fresh PIN → 401 `pin_required`; with PIN → 200; read-only plan → refused; output schema.
- **web unit**: selection across pages, "select all matching", chunking 503 → 6 calls, Stop, result summary, history from server after remount.
- **Playwright** (375 + 1440, FR + AR): search, bulk approve with one PIN prompt, reload → Historique still lists them, sidebar shows all apps with 503 pending.

## Done when
503 seeded cards cleared with one PIN in under 2 minutes; first page loads under 1 s on phone; Historique survives reload; no UUID on screen; all tests green.

## Risks
- Four-eyes: cards asked by the person approving are skipped unless they are the owner with self-approval allowed. The result screen must say so clearly.
- 500 rubber-stamped approvals have little control value. Open question for Ali: should an owner's own import create cards already approved?
- `client_events.kind` may have a CHECK list: add `checks_bulk` in 0580 if so.
