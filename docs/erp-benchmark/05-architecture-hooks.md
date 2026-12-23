# 05 - Extensibility and metadata patterns

Analysis only. No Mosaid code was changed and nothing was run against a database. Counts come from reading
`db/migrations/*.sql` (641 files) with throw-away scripts. Tryton and iDempiere were read for ideas only; no code
was copied.

## Short answer

- Mosaid does not need a plugin system or an Application Dictionary. It is one product, built by one small team.
- The real weakness is narrower: **SQL functions are replaced as whole texts**, and nothing general checks that the
  text being replaced is the one the author started from.
- No lost fix was found in current `main`. One was caught in review on 22-23 December (migration 1604).
- Smallest fix: one SQL assertion at the top of each restating migration, plus one committed list of function hashes.

## 1. What Mosaid does today

### Operations (the public extension point)
- `contract/src/op.ts:36-64`: `defineOp` = name, strict input, output, PIN flag, shop flag.
- `api/src/op-registry.ts:40-75`: each op maps to one fixed SQL statement and a declared guard.
- `api/test/registry-meta.test.ts:25-69`: literal SQL only, one `app.*` call per write, contract and registry match.
  Adding a feature = new ops + registry entries + migration. This part is clean.
- `api/src/executor.ts` (`enterAsCaller`): one entry sequence for every op: session, PIN, role, plan gate, pack gate,
  plan-module gate. Cross-cutting rules live in one place.
- `web/src/apps/registry.ts`: apps, menus and screens are data. No change needed here.

### Database layer (where the rules live)
- About 2,700 distinct function names; about 700 are defined in two or more files; 1,238 `CREATE OR REPLACE`
  statements in total; 615 `CREATE TRIGGER` statements.
- Full definitions of the busiest money and rule functions across migrations:

| Function | Times defined | Latest full text (size) |
|---|---|---|
| `app.post_invoice` | 11 | `1570_deposit_invoices.sql:881` (228 lines) |
| `app.chatter_require` | 9 | `1449_calc_ask_price.sql:117` (55 lines, after a wrap) |
| `app.post_credit_note` | 8 | `1570_deposit_invoices.sql:1469` (247 lines) |
| `app.save_item` | 8 | 0575 |
| `app.confirm_supplier_invoice` | 7 | `1496_receipt_allocations.sql` (416 lines) |
| `app._ledger_pending_events` | 6, plus 1 patch | 1189, patched by 1601 |

- **Two ways of changing a function exist.**
  - Full restatement (the common one). The house habit is "restated from NNNN", written in the header by hand.
  - In-place patch: read the installed body, replace an exact text a counted number of times, stop if the count is
    wrong (`1601_customer_refunds.sql:972-978`; also 1485, 1515, 1570, 1571; 15 files use `pg_get_functiondef`).
    This protects the patch itself. It does **not** protect against a later full restatement from an older file.
- **Wrap and delegate** is already used as an extension mechanism: rename the old function, create a new one with the
  old name that handles the new case and calls the old one (`0145_crm.sql:934` and `:972`, `0565:33`, `0564:150`,
  `1485:436`). Each module adds only its own delta.

### Existing protections (partial, but real)
- `db/src/migrate.ts`: an applied migration can never be edited (`migration_changed`).
- `api/test/ai-ledger-payroll-scan.test.ts:19`: about a dozen ledger readers are pinned to a sha256 of the reviewed
  body. Any rewrite fails until re-reviewed. This is the right idea, applied to one privacy rule.
- `api/test/construction-pack.test.ts:120-124`: SQL and TypeScript lists of pack codes must be equal.
- `db/test/permission-meta.test.ts`, `rls-meta.test.ts`: whole-catalogue rules (no role checks, every table walled).
- Behaviour tests for specific rules (`ai-connectors-rights`, `pin-gated-money-bodies`, `pin-portal-hardening`).
- `public.chatter_tracked_fields` (`0045_chatter.sql:108`): change tracking declared as rows, not code.

### AI workflows
- `api/src/agent/types.ts`: a tool declares its ops, permission and PIN need statically; optional `verify` returns
  finding codes; writes are proposals approved by a person.
- `api/src/agent/decide.ts`: approval re-runs the same ops in the person's session, only `*_once` functions, never
  payroll or HR (`decide.ts:20`), never an approval op.
- `api/src/executor.ts` sets `app.ai_channel` so the database itself refuses some things to a model.

### Searched for, not found
A catalogue-wide manifest or snapshot of function bodies or grants (searched `db/test`, `api/test`, `tools`,
`.github/workflows` for `pg_proc`, `prosrc`, `sha256`, `toMatchSnapshot`, `restat`, `has_function_privilege`). Only the
partial checks above exist.

## 2. Where Tryton is stronger

1. **A module adds a delta, never a copy.** Modules register classes that are stacked at start-up
   (`trytond/pool.py:204-231`); each override calls the parent. A module cannot undo another module's rule unless it
   deliberately does not call the parent. A module part can also depend on other modules being active.
2. **State changes are declared data.** Each model lists its allowed (from, to) pairs and a small wrapper enforces them
   (`trytond/model/workflow.py`, 62 lines). The full lifecycle can be read in one place.
   Do **not** copy one detail: records in a wrong state are silently skipped. Mosaid's `invalid_transition` error is
   better.
3. **Screen reactions declare their inputs** (`model/modelview.py`): buttons and field-change handlers say which fields
   they depend on, so the client knows when to recompute.
4. `ir/trigger.py` offers user-configured "when this happens, run that". Not useful for Mosaid's users.

## 3. Where iDempiere is stronger

1. **Fixed, named hook points.** Before and after create / change / delete, and before and after each document step up
   to posting (`ModelValidator.java:33-117`). A new module knows exactly where to attach.
2. **One dispatcher, fail closed.** Listeners register per table; the first error stops the operation and an exception
   inside a listener counts as an error (`ModelValidationEngine.java:381-515`, `:575-715`).
3. **Narrow, declared subscriptions.** Newer handlers name their table and event by annotation
   (`org/adempiere/base/annotation`, `.../event/annotations`), so who reacts to what is searchable.
4. Column callouts and the Application Dictionary (`MTable.java`, `MColumn.java`, about 2,800 lines for those two
   alone) define tables, screens and rules as configuration. **This is the part to leave out.** It moves rules into
   data that tests and review see poorly, and it serves integrators, not small companies.

## 4. Edge cases Mosaid currently misses

### E1. A restatement from a stale base removes another change (CONFIRMED as a mechanism; caught once, not shipped)
- 1601 patched `app._credit_rows` in place (customer refunds). 1604, on branch `fix/services-not-stock`, restated the
  same function from the 1570 text. A customer with 720,00 DH of credit left would have shown 1 200,00 DH, and money
  refunded on a returned cheque would not have been owed again. Fixed by commit `9e80641f1` before merge.
- Why it is easy to repeat: after an in-place patch, **the newest text of the function in the repository is stale**.
  For `_credit_rows` the newest full text in `main` is still `1570_deposit_invoices.sql:1901`, and it is not what is
  installed. Searching the migrations for "the latest definition" gives the wrong answer.
- Earlier near misses: 0112 (`0101` would have dropped the connector guard, header lines 1-3); 1451 (broken restatement
  of a mail function removed, commit `9fed68fed`); 1222 versus 1188 on the audit-log policy (commit `bf78ace1a`).
- A scan of current `main` for "lines added by one version and missing in the next" raised 24 flags. The higher-risk
  ones I checked were intentional moves or wraps. **Not every flag was checked.**

### E2. CI and production can apply migrations in a different order (CONFIRMED in code; no current collision)
- `db/src/migrate.ts:154` applies every not-yet-applied file, even if its number is lower than one already applied.
- A live server that already has 1605 will run 1604 **after** 1605 when 1604 arrives; a fresh test database runs 1604
  first. If two such files define the same function, tests verify one body and production keeps the other.
- Checked: 1604 and 1605 define no function in common.

### E3. A PIN gate placed in a wrapper can be skipped through the unwrapped function (CONFIRMED statically)
- 1594 put the stock write-off PIN in `app.post_stock_movement_once`. `app.post_stock_movement` (no PIN) is still
  executable by `app_user` (`0236_stock_reject_inactive_locations.sql:54`; no later revoke found).
- Scenario: any SQL run as `app_user`, or a future op wired to the wrong name, writes off stock of any value with no
  PIN and no daily total. The API today calls only the wrapper (`api/src/registry/stock.ts:9`), so a normal user
  cannot do this.
- Same class as the two cases already fixed one by one in 1580 and 1593. No general test looks for it.
- Note: `db/test/pin-stock-writeoff.test.ts:91` and count wrappers call the body, so a revoke needs test changes.

### E4. A new construction op is not gated unless someone remembers (CONFIRMED by design)
- `CLAUDE.md:9` and `contract/src/ops/pack.ts:29`: an op whose prefix is not listed still runs while the pack is off.
- Example: a new `penalties.add` for public contracts, guarded by `contracts.manage`, works for a company with Marchés
  switched off. The current test checks known prefixes and code lists, not each op's permission.

### E5. New modules extend central dispatchers by editing them (CONFIRMED, design cost)
- 1601 had to patch `_ledger_event_lines`, `_ledger_event_post`, `tg_ledger_pause_past_guard`, `_ledger_pending_events`
  and about 15 report functions to add one money source. Each is a shared function that the next module edits again.
- Any total that sums "money received" must be found by hand. A missed one gives a wrong balance (SUSPECTED risk; I
  found no missed one for refunds and did not audit this).

## 5. Recommended native implementation

### P0 - data integrity

**P0-1. Say which body you are replacing.** Effort S.
- New migration: `app._expect_body(p_function regprocedure, p_sha256 text)`. It hashes the installed body (CRLF read
  as LF) and raises with the function name if different. No grant to app roles.
- Rule: a migration that replaces an existing function calls it first, once per function. It fails in CI and at deploy,
  in any apply order, so it also closes E2.
- With it, 1604 would have stopped as soon as it ran after 1601.
- Test (`db/test/function-manifest.test.ts`): every migration numbered above the introducing one that redefines an
  existing function contains the assertion for it. Plus one negative test with a wrong hash.
- Files: new migration, new test, two lines in `CLAUDE.md` / `db/README.md`, a small `tools/fn-hash.mjs` that prints
  the hashes from a fresh database.

**P0-2. A committed list of installed functions.** Effort S.
- `db/functions.lock`: one sorted line per function in `app`, `finance`, `auth`, `staff`: signature, body hash,
  definer or invoker, search_path, owner, who may execute. Built from a freshly migrated test database.
- The same test fails when the file is out of date, with a command to refresh it.
- Why: two pull requests changing one function now conflict in Git on the same line. A reviewer also sees every change
  of rights (the E3 class) and every accidental new overload.
- This alone would not catch a careless regeneration. P0-1 is the hard stop; this is the visible warning.
- Neither needs a database change in production beyond the helper.

Also: make CI for a pull request re-run against the newest `main` before merge when both touch migrations (branch
protection "require up to date", or a manual rule). Without it two green branches can merge into a red one.

### P1 - high value

**P1-1. Catalogue test for gated bodies.** Effort S to write, M to fix.
- In `db/test/permission-meta.test.ts`: every function that calls a PIN gate is listed; every function it calls that
  writes money or stock is either not executable by `app_user` or listed with a reason.
- Fix E3 by a new migration revoking `app.post_stock_movement` from `app_user` (wrappers are definer functions and keep
  working), and adjust the tests that call it directly.

**P1-2. Fail closed for the pack.** Effort S.
- In `api/test/construction-pack.test.ts`: for every registry entry whose guard names only pack codes, require
  `isConstructionPackOp(name)`, with a short written exception list. Derived from `guard`, so nobody has to remember.
- This covers ops guarded by pack codes; an op guarded by a general code still needs the manual list.

**P1-3. Attach new checks beside the money functions, not inside them.** Effort S per rule.
- Convention in `db/README.md`: a new module's validation or side effect on a document is its **own trigger function**
  on the table's state change (for example draft to posted), named `tg_<module>_<rule>`, raising a clear error code.
  This is PostgreSQL's own version of the iDempiere hook, it fails closed, and `post_invoice` is not touched.
- Use a deferred constraint trigger when the rule needs all lines written.
- When a core function must change behaviour, use the existing rename-and-wrap pattern instead of copying 200 lines.
- When a core function is edited anyway, first move the block being changed into a named helper, so the next edit
  restates 30 lines and not 400. Do this only when touching it. No refactoring project.
- Test: each rule has its own behaviour test; P0-2 shows the new trigger function.

**P1-4. One write-down of document transitions.** Effort M.
- For invoices, credit notes, supplier bills, orders, delivery notes and payments: a table-driven test that tries every
  (from, to) pair and expects `invalid_transition` for those not listed. Takes Tryton's "readable lifecycle" without a
  framework. Put it in `db/test/transitions.test.ts`.

### P2 - later
- **AI checks as a list.** Keep `ToolDef.verify`; if a second module needs to add checks to an existing tool, let
  `defineTool` accept several verifiers and run all of them. Blocking rules still belong in SQL. Files:
  `api/src/agent/types.ts`, `api/src/agent/loop.ts`. Effort S.
- **One "money movements" view** that reports read, so a new money source is added once and not in 15 functions (E5).
  Effort L, money review needed. Only when a second new source appears.
- **Periodic squash of function definitions** into readable current files, generated from the lock file. Effort M.

### Do not build
- Application Dictionary, columns-as-configuration, user-defined triggers or scripts, a runtime plugin system, an
  in-database hook registry with dynamic SQL dispatch. Each adds a second place where rules hide.

## Mosaid is already stronger here
- Rules are enforced in the database, with row security and a definer-function wall, not only in application code.
- A closed, typed list of operations with a meta-test: no arbitrary model writes from a client.
- Wrong state gives an error, not a silent skip.
- Applied migrations are checksum-locked.
- Idempotent `*_once` writes and person approval for every AI write, with the same PIN gates as a human.
- Body-hash pinning already exists for the payroll privacy rule; P0 only generalises it.
- Cross-cutting gates sit in one entry sequence (`executor.ts`).

Moroccan rules (CGNC ledger, TVA regimes, CNSS / IR payroll, cheques and LCN, marchés publics) are untouched by every
proposal above.
