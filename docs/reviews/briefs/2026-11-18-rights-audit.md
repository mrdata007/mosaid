# Brief: rights and walls audit (Gemini 4 Carbon)

Follow `.agents/rules/reviewer.md` (read-only, one report file). This brief only sets the **scope**.

## Goal
Find every place where someone can **see or change data they should not**: another company's data, costs or wages without the grant, another site's data, or an action reserved for the owner. Bugs only, no style.

## Scope (branch `feature/plan-4b-web`, committed code only)
Review the code **as it stands on this branch**: all of `db/migrations/` (0001 to 0102, with gaps) and `api/src/`. Ignore uncommitted files (`git status`).

**Later migrations redefine functions from earlier ones. Always judge the last definition.** Begin by building that map (function name → migration holding its last version).

## How rights work here (verify, don't assume)
- **Company wall:** `app.current_company_id()`, used in ~650 places, plus row policies (`ENABLE ROW LEVEL SECURITY` / `CREATE POLICY`) from `0002_tenancy` on.
- **Permissions:** codes in `0012_permissions` and later lists (61 codes, 14 template roles). Checked with `app.require_permission` / `app.has_permission`; also `app.require_role`, `app.require_owner`, `app.require_member`.
- **~500 `SECURITY DEFINER` functions.** These skip row policies, so each must do its own company and permission checks. **This is the main target.**
- **API:** `api/src/registry/*.ts` (op → permission), `executor.ts`, `auth/` (`session.ts`, `pin.ts`, `web-guard.ts`, `web-routes.ts`).

## Rules the code must keep (from `DECISIONS.md` and `STATUS.md`)
- Company A never reads or writes company B. That includes through ids passed in by the caller, joins, counters, search, PDFs and files.
- The CEO (owner) sets roles. **Only owners manage roles and people**, and a company can never be left without an owner (`0004`, `0014`, `assert_company_has_owner`).
- **Costs, margins, profit and stock value are hidden** unless the role has the grant (`costs.view`, `stock_value.view`, ...; `0037_admin_without_costs`). Wage rates only with `wages.edit` / their read code (`0015`).
- **A site chief sees only his own sites** (`sites.view` vs `sites.view_all`, `0079_chantiers`). Site stock is tied to its project.
- **Attendance is personal data** (`0080_site_attendance`): only the people who should, and no self-approval (`worker_identity`, `decide_text_check`).
- **Tenders:** owner-only costs, Checker gate, and amounts of guarantees (`0068_tenders`, `0100`).
- **Files and Drive:** folder role rules, file owner, quota (`0040`, `0048`, `0064_drive`). No file reachable by guessing an id.
- **Read-only plan / trial:** only `devices.revoke` and `people.set_active` (with `active: false`) may write (`0060`, `PLAN_READ_ONLY_WRITE_ALLOW`).
- **Shop phone and devices:** the shared shop account and revoked devices can only do what they are allowed (`0038`, `0041`, `0043`, `0044`).
- **Checks / approvals:** whoever asks cannot approve their own request (`0024`, `decide_text_check`).

## Hunt list (check each, say "OK" or give a finding)
1. **Definer functions with a missing check:** list every `SECURITY DEFINER` function (last version) that never calls a permission helper, or that reads or writes a table without filtering on `current_company_id()`. Mark each one either "intended (why)" or "finding".
2. **Ids from the caller:** a function that takes a row id (invoice, item, site, file, person...) and uses it **before** checking it belongs to the caller's company or site.
3. **Leaks in reads:** list, get, search, aggregate, pivot, export and PDF functions that return cost, margin, stock value, wage or personal fields to a role without the grant, including inside totals or counters.
4. **Wrong code:** an op guarded by a weaker or unrelated permission than its action needs (API registry vs database function).
5. **Owner / role escalation:** a non-owner who can create, edit or assign a role, give themselves a grant, or remove the last owner.
6. **Site wall:** any read or write of site data, site stock or attendance that skips the own-sites rule.
7. **`search_path` / injection:** definer functions without a fixed `search_path`, dynamic SQL (`EXECUTE format(...)`) built from user input.
8. **API layer:** a route that skips `web-guard`, the PIN step-up, the read-only plan rule, or the device / session check.

## Output
`docs/reviews/feature-plan-4b-web-2026-11-18-gemini-rights.md`, in the rulebook's finding format, High findings first. For each finding: who (role), what they can reach, and the exact call. Add an appendix table of hunt item 1: function, migration, checks found, verdict. End with the hunt list 1-8 marked OK / finding / not checked.
