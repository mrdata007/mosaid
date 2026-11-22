# Mosaid: Codex work queue after the ledger review (Astra 6.2 lead and reviewer, Sol 6.2 builder)

**Repo:** GitHub `mrdata007/mosaid` (private). Base: the latest `main` (777e3f54 or later; fetch before every branch).
**Lead:** a Claude session on Ali's computer. It reviews every money, privacy and access change on its own, merges, and deploys. **You never merge or push `main`, and you never deploy.**

This file adds to `docs/handoff/2026-11-22-codex-sage-rest.md`, which still holds. Read it first: its rules section wins over everything here.

---

## Order

| # | Task | Branch | Migrations | Can start |
|---|---|---|---|---|
| 0 | Ledger re-review + the two lead decisions | `codex/ledger-final` (from `claude/ledger-catchup` bf7f3b57) | 0316 | now (in progress) |
| 1 | Phase A: accountant export | `codex/sage-a-export` | 0264–0267 | after the lead merges the ledger into main |
| 2 | Phase B2: bank accounts in the ledger | `codex/sage-b2-bank-ledger` | 0271–0275 | after Phase A is merged |
| F1 | Business emails in Arabic | `codex/f1-arabic-emails` | 0450–0454 | now, in parallel with 0 |
| F2 | Plan gate gaps | `codex/f2-plan-gate` | 0455–0459 | now, in parallel with 0 |
| F3 | E-invoice discount lines | `codex/f3-einvoice-discounts` | none (TypeScript only) | now |
| F4 | Arabic ledger labels check | on `codex/ledger-final` | none | with step 0 |
| R3 | Break-and-fix round 3 | `codex/r3-findings`, then one `codex/r3-fix-<id>` per fix | 0460–0499 | after the lead deploys the redesign and merges 0, F1 and F2 |

- One branch per task. Two branches never edit the same file. If F1 or F2 needs a file that step 0 touches, wait for step 0.
- Sol builds and Astra reviews each branch before its READY.
- The lead's independent review comes before every merge.

---

## Steps 0, 1, 2

Exactly as in `2026-11-22-codex-sage-rest.md`, with one change: step 0 now reviews **`claude/ledger-catchup` at bf7f3b57**, not `claude/ledger-fixes`.

Look first at the hand-merge of the VAT functions. These four now live only in 0311, set-based, with the 0314/0315 fixes inside:
- `_ledger_vat_sales`
- `_ledger_vat_ded_rows`
- `_ledger_vat_cash_over` (7 args)
- `_ledger_vat_split_mono`

The older copies were removed from 0314/0315. The report is `READY-ledger-catchup.md`.

---

## F1: business emails in Arabic

**Problem:** auth emails (code, reset) already follow the user's language. Business emails don't: invoice reminders, the tender digest, alerts and other mailer emails always go out in French. The mailer's data functions don't return the recipient's `preferred_language`, so the Arabic templates are never used.

**Do:**
- In a new migration, make every mailer data function also return each recipient's `preferred_language`. Restate each function from its **latest** definition on main; check later migrations, for example 0406 restates 0204.
- The mailer picks the template by that language. If it is missing or unknown, use French.
- Arabic templates that don't exist yet: write them in plain Arabic using the wording already in `web/src/i18n/ar/`. List every new sentence in the READY so a native speaker can read it.

**Rules:**
- An email body never contains money a recipient's role can't see. Keep the existing per-role filtering exactly as it is.
- No email address or personal data in logs.

**Done when:**
- For each mailer email, a test shows a user with `preferred_language = 'ar'` gets the Arabic version and a user with fr or null gets the French one.
- PGlite and PG16 suites pass.

---

## F2: plan gate gaps

**Background:** the pricing plans (0420–0424) block writes when a company's plan is locked; reads stay open. The lead's review left these gaps:
1. Writes addressed only by a record id are not plan-gated: `activities.done`, `notes.delete`, the `drive_documents.*` ops, and product notes. Gate them like every other write.
2. Batch steps on a locked company are not forced READ ONLY. A batch that mixes a read and a write must refuse the write.
3. The gate decides reads by a verb pattern in the op name. Replace it with an **explicit list** of read ops, so a new write op is blocked unless it is listed. Add a test that fails if a new op is in neither list.
4. Add a cross-company test: company A's plan state never affects company B, including in a `plan.legacy.*` path.

**Rules:**
- Reads must stay open when locked.
- Mon Atelier is `active` in production; don't change any company's plan in data.
- No PIN on these checks.

**Done when:** all 4 points have tests that pass on PGlite and PG16, and the full suites pass.

---

## F3: e-invoice discount lines

**Background:** the UBL e-invoice file generator (`api/src/einvoice/`) is built but not wired, because the DGI's official spec is not out. It doesn't yet handle a line discount or a document-level discount.

**Do:**
- Line discounts as UBL `AllowanceCharge` on the line, and document-level discounts as `AllowanceCharge` on the invoice.
- Totals must still reconcile to the centime: line net, tax base per rate, total VAT, payable.
- Validate with the existing `xmllint-wasm` dev dependency against the schema already used by the tests.

**Rules:**
- No wiring to any outside service, and no new package.
- Integer centimes only.

**Done when:** there are tests for one discounted line, a document-level discount, and both together across two VAT rates (debits and credits / totals exact), and the existing UBL tests still pass.

---

## F4: Arabic ledger labels

`claude/ledger-catchup` added 16 Arabic strings for the ledger keys. The builder wrote the wording.

**Do:** Astra checks each string:
- against the accounting words already used in `web/src/i18n/ar/compta.json`, for consistency;
- for grammar;
- for meaning against the French key.

**Output:**
- a table in the step-0 review: key, French, current Arabic, proposed Arabic, confidence;
- fix only clear errors on `codex/ledger-final`;
- flag the rest for Ali's native reader.

Never block the ledger verdict on wording.

---

## R3: break-and-fix round 3

**Method:** as in `docs/testing/2026-11-20-break-fix-loop-gemini.md`. Find, report, then fix one finding per branch.

**Target:**
- the new `main`, which has the redesign (Mosaid IA chat box, back button), the 60-minute PIN, male-voice-only for owner + admin, the pricing plans and the real-data recommendations;
- once merged, the ledger, with the ledger switched on for a test company only.

**Focus:**
1. Access: every role, including the `comptable_externe` role from Phase A if it is merged by then.
2. Cross-company leaks.
3. The plan gate, including a locked company.
4. Mosaid IA voice: never says money, cost, margin or stock value to anyone; minute limits hold.
5. The PIN: asked only for rare high-stakes actions, never on routine ones.
6. Money totals to the centime.
7. Arabic layout (right-to-left) on the new design.

**Report:** `docs/testing/r3-findings.md` on `codex/r3-findings`. Each finding has: id, severity, steps, expected, actual, and the file and line if known. Fixes come one per branch with a test that fails before the fix.

**Rules:**
- Local test databases and fake data only.
- **Never the live server** (mosaid.ma) or any outside account.

---

## Hand-off format (for each task)

```
READY <task> <title>
Branch: <name>   Commit: <sha>   Based on main: <sha>
Migrations: <list>
What: <short list, files>
Tests: new <files>; PGlite and PG16: contract x/x, db x/x, api x/x, web x/x, lint clean
Astra's review: <verdict + notes>
Risk / open: <BLOCKED items with options>
```

Push only your task branch. Tell Ali when a READY is pushed; he passes it to the lead.
