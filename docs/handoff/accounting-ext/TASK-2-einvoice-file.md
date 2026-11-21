# TASK 2 — E-invoice file generator (phase D, "F1")

Read `README.md` in this folder first. Design: `docs/superpowers/specs/2026-11-21-ledger-extensions.md`, **section 2.4** (read all of it, including "Not built until the DGI publishes"). Decision behind it: `DECISIONS.md` 2026-11-20 — wait for the DGI before building anything that submits or signs.

**Branch:** `feature/ext-einvoice` (cut from `feature/accounting-extensions`)
**Migrations:** **none.** Do not add a migration, permission, op, screen, switch or table.
**Size:** about 5 working days. **Depends on:** nothing (no database, no ledger).

## Goal

A **pure TypeScript function** that turns a posted invoice or credit note into a UBL 2.1 XML text, proven valid against the official OASIS schemas, using **stored fields only**. It **copies** stored amounts; it computes nothing. **No user can produce or download the file**: tests only.

Why so small: the DGI has not published its decree, calendar or technical spec. A state machine, signer or "preview" file built on a guess would be thrown away, and a preview in a customer's hands would look official. This task also tells us early which stored fields are missing.

## What to build (all under `api/src/einvoice/`)

1. **`profile.ts`** — one small file holding everything Moroccan or DGI-specific: which identifier (ICE, IF, RC) goes in which UBL party element, scheme ids, code lists, customization / profile ids. When the DGI publishes its profile, only this file changes. Mark every value in it `[Verify: DGI]`. Do not invent official scheme ids: where the real one is unknown, use a clearly named placeholder constant and list it in the report.
2. **`ubl.ts`** — `invoiceToUbl(input): string` for **Invoice** and **CreditNote** (UBL 2.1), written by hand as strings with one tested `escapeXml` function. **No XML library at run time.** Input is a plain typed object that matches what the existing invoice reads return (look at the `invoices.get` op in `api/src/registry/` and migrations `0028_sales_documents`, `0029_invoices`, `0133_decompte_invoice`, `0197_partner_legal_ids`, `0217_vat_rates_seed`): number and year, issue and due date, frozen `seller_legal` / `buyer_legal`, lines (description, quantity, `units.ubl_code`, unit price HT, VAT rate, line amounts), `invoice_vat_totals` per rate, totals, `corrects_invoice_id` (credit note references the original number).
3. **Refuse** anything that is not posted: a draft input → throw a typed error `einvoice_not_posted` (a plain thrown error with that code in this module; **do not** add it to the shared error lists, nothing calls this yet).
4. **Payment means from allocations: never.** Allocations come after posting. Write only the due date and the stated payment terms.
5. **Holdbacks of a décompte invoice and VAT withheld at source: not mapped.** If an input carries them, throw `einvoice_holdback_unsupported`. They wait for the DGI field list.
6. **Tests** (`api/test/einvoice.*.test.ts`, Vitest), see below.

## Library and files

- **Dev dependency of `api` only:** `xmllint-wasm` 5.3.0 (MIT, no dependencies, no install script) for schema validation at test time. Free package: allowed (DECISIONS 2026-11-17). Confirm the version and licence on the npm page before installing, say so in the report. Do **not** use `libxmljs2` or `xsd-schema-validator`.
- **OASIS UBL 2.1 schemas** (OASIS Standard, 4 November 2013) must come from `docs.oasis-open.org`, and their licence notice must be kept beside them. **This is a download: ask Ali first**, stating the source URL, file names and total size. Until he says yes, write the generator and the totals / escaping tests, and mark the schema tests `it.skip` with the reason. Store the schemas under `api/test/fixtures/ubl-2.1/` (test-only; never loaded at run time).

## You may touch

`api/src/einvoice/` (new), `api/test/einvoice.*.test.ts` (new), `api/test/fixtures/ubl-2.1/` (new), `api/package.json` and the lockfile (the single dev dependency). **Nothing else.** No shared list, no migration, no contract change.

## Done when (all with real test output)

- [ ] **The ledger plan's Task 4 invoice**: lines 1 000,00 at 20 % and 500,00 at 10 % → tax-exclusive 1 500,00; two tax subtotals 200,00 and 50,00; tax total 250,00; payable 1 750,00; XML valid against the **Invoice** schema.
- [ ] **Its half credit note**: 500,00 / 100,00 / 600,00, references the invoice number, valid against the **CreditNote** schema.
- [ ] A customer name containing `&`, `<` and Arabic letters survives round trip (escaped correctly, still valid).
- [ ] A draft input → `einvoice_not_posted`. An input with a holdback → `einvoice_holdback_unsupported`.
- [ ] **The XML totals equal the stored `ht / vat / ttc` centimes to the centime** (a test parses the XML and compares, for at least 10 invoice shapes: single rate, multi rate, exempt line, credit note, zero-rated line, long description, many lines, discount if the stored data has one, foreign-letter names, a due date missing).
- [ ] Nothing in `api/src` outside `api/src/einvoice/` imports the module (it is not wired to any route).
- [ ] `test:api` and `typecheck` green; state counts before and after. (`test:db` unchanged, you do not touch it; run it once anyway.)

## Report must also list

Every placeholder in `profile.ts` and what official fact would replace it; every stored invoice field the UBL needs that is **missing or free text** today (this is the point of the task); the exact schema files downloaded (or "not downloaded, tests skipped").

**Then stop and write the report.** No REVIEW STOP needed beyond the lead's normal read, since nothing is wired to users.
