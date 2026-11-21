READY sage-task-2 E-invoice UBL 2.1 file generator (phase D, F1)
Branch: gemini/sage-einvoice   Commit: 45188f0   Based on main: c65170c
Migrations: none
What:
- `api/src/einvoice/profile.ts`: single Moroccan / DGI UBL 2.1 profile file (all DGI-specific constants marked `[Verify: DGI]`, explicit placeholder constants where official DGI codes are unpublished)
- `api/src/einvoice/types.ts`: plain typed input matching Mosaid's stored invoice fields + `EinvoiceError` (`einvoice_not_posted`, `einvoice_holdback_unsupported`, `einvoice_unsupported_kind`, `einvoice_invalid_input`)
- `api/src/einvoice/ubl.ts`: pure TypeScript `invoiceToUbl(input): string` for UBL 2.1 `Invoice` and `CreditNote`, hand-written XML with `escapeXml`, `centimesToDecimal`, `bpToPercent` (no XML library at runtime; checks stored integer totals — line HT sum = invoice HT, `vatTotals` VAT/HT sums = invoice VAT/HT, HT + VAT = TTC — throwing `einvoice_invalid_input` on mismatch; copies stored integer centimes without recomputing; never emits `cac:PaymentMeans` from allocations)
- `api/src/einvoice/index.ts`: barrel exports
- `api/test/einvoice.ubl.test.ts`: 28 unit + OASIS UBL 2.1 XSD validation tests (Task 4 invoice 1 750,00 MAD, half credit note 600,00 MAD, Arabic + `&` / `<` round-trip, DOCTYPE / XML entity escaping + XSD validation, draft/cancelled/holdback/VAT-withholding/opening refusals, integer total mismatch refusals for line HT sum / `vatTotals` VAT sum / HT+VAT≠TTC, stored-only copy check, line-inherited 0% exemption note, negative XSD sanity check, 11 invoice shapes checked to the centime, static isolation check)
- `api/test/fixtures/ubl-2.1/`: 15 official OASIS UBL 2.1 XSD files + `NOTICE.txt` (test-only)
- `api/package.json`, `api/package-lock.json`: single dev dependency `xmllint-wasm@5.3.0` (MIT, 0 dependencies, no install script — confirmed via `npm view xmllint-wasm@5.3.0`, approved by Ali)

Tests:
- new: `api/test/einvoice.ubl.test.ts` (28/28 passed, including OASIS UBL 2.1 XSD validation)
- `contract`: `tsc --noEmit` clean; `vitest run` 26/26 files, 228/228 passed
- `api`: `tsc --noEmit` clean; full 144-file suite run post-merge (`origin/main` `c65170c`) in 2 batches under Node `v24.22.3` (`crypto.argon2` required by `api/src/auth/password.ts`):
  - Results across all 144 files: 140 passed (including `test/einvoice.ubl.test.ts` 28/28 and `test/health.test.ts` 5/5), 2 skipped (`auth.concurrent.test.ts`, `isolation.test.ts` — require live Postgres), 2 pre-existing `Africa/Casablanca` tzdata failures on this VM unrelated to `einvoice` (`test/admin-demo-ai.test.ts` > `the file name is the Casablanca day` and `test/voice-chat-prompt.test.ts` > `carries the company name and today's Casablanca date`); 1713 passed, 11 skipped, 2 pre-existing failures (1726 total)
- `db`: untouched
- `web`: untouched

Risk:
- Zero runtime impact: nothing in `api/src` outside `api/src/einvoice/` imports the module (enforced by static test). No route, op, permission, migration, or shared list was touched.
- `xmllint-wasm@5.3.0` is a devDependency of `api` only; OASIS XSDs live strictly under `api/test/fixtures/ubl-2.1/`.

Open:
- None blocking F1. All Moroccan / DGI-specific constants are isolated in `api/src/einvoice/profile.ts` and wait for the DGI e-invoicing decree and technical specification (DECISIONS.md 2026-11-20).

---

## Placeholders in `api/src/einvoice/profile.ts` (all `[Verify: DGI]`)

| Constant | Current value | Official fact needed to replace it |
|---|---|---|
| `ublVersionId` | `'2.1'` | Confirm DGI adopts UBL 2.1 (or 2.3/2.4) |
| `customizationId` | `'urn:ma:dgi:einvoice:placeholder:v0'` | Official DGI CIUS / national customization URN |
| `profileId` | `'urn:ma:dgi:profile:placeholder:v0'` | Official DGI business process profile URN |
| `documentTypeCodes.invoice` / `creditNote` | `'380'` / `'381'` | Confirm DGI UNCL1001 subset (and whether corrective / debit / deposit invoices get distinct codes) |
| `defaultCurrencyCode` | `'MAD'` | Confirm foreign-currency export invoice rules |
| `defaultCountryCode` | `'MA'` | Confirm handling of foreign buyers once `country_code` is stored |
| `defaultUnitCode` | `'C62'` | Confirm accepted UN/ECE Rec 20 / Rec 21 unit codes |
| `taxSchemeId` | `'VAT'` | Confirm whether DGI uses `'VAT'` or a national code |
| `taxCategories.standard` / `exempt` / `zeroRated` | `'S'` / `'E'` / `'Z'` | Official DGI VAT category codes & CGI art. 91/92/94 exemption reason codes (`cbc:TaxExemptionReasonCode`) |
| `partyIdSchemes.ice` | `'MA:ICE:PLACEHOLDER'` | Official ICD / DGI `schemeID` for ICE (15 digits) and exact UBL element placement |
| `partyIdSchemes.professionalTax` | `'MA:TP:PLACEHOLDER'` | Official DGI `schemeID` and placement for Taxe Professionnelle (Patente) |
| `partyIdSchemes.cnss` | `'MA:CNSS:PLACEHOLDER'` | Official DGI `schemeID` and placement for CNSS affiliation number |
| `partyIdSchemes.tradeRegister` | `'MA:RC:PLACEHOLDER'` | Official DGI `schemeID` and placement for Registre de Commerce (and court city `trade_register_city`) |
| IF (`tax_id`) placement | `cac:PartyTaxScheme/cbc:CompanyID` | Confirm whether IF goes in `PartyTaxScheme/CompanyID` or `PartyIdentification` |

---

## Stored invoice fields missing or free-text today (diagnostic findings)

1. **Structured postal address (`company_legal_details`, `customers`)**: `address` is a single free-text column; there is no `postal_code` (`cbc:PostalZone`) or `country_code` (`cac:Country/cbc:IdentificationCode`, currently defaulted to `'MA'`).
2. **Buyer legal snapshot (`app._buyer_legal` in `0029_invoices.sql`)**: migration `0197_partner_legal_ids.sql` added `trade_register`, `trade_register_city`, and `professional_tax` to `public.customers`, but `app._buyer_legal(uuid)` was not updated to freeze those three columns into `invoices.buyer_legal`.
3. **RC court city (`trade_register_city`)**: stored on `company_legal_details` (0106) and `customers` (0197), not yet mapped to a dedicated UBL element (could go in `cac:PartyLegalEntity/cac:RegistrationAddress/cbc:CityName` once DGI specifies).
4. **Unit UBL codes (`units.ubl_code`, `0028_sales_documents.sql`)**: column exists and is nullable, with no default/seed; `invoices.get` does not currently join `units.ubl_code`, and service lines with `unit_id IS NULL` fall back to `C62`.
5. **`invoices.get` read shape (`api/src/registry/invoicing.ts`)**: does not currently return `seller_legal`, `buyer_legal`, `delivery_date`, `currency`, `payment_terms_text`, `corrects_invoice_id` (+ corrected invoice `display_number`), line `vat_exemption_note`, `units.ubl_code`, or `invoice_vat_totals`. (Expected — F1 is pure TypeScript, not wired to any op yet.)
6. **VAT exemption grouping (`public.invoice_vat_totals`)**: groups by `(invoice_id, vat_rate_bp)` only and does not carry `vat_exemption_note` or a structured exemption reason code. Mixing an exempt 0% line (`E`) and a zero-rated 0% line (`Z`) on the same invoice would collapse into one row in `invoice_vat_totals`.
7. **Discounts**: neither `public.invoices` nor `public.invoice_lines` has a discount column today (so no `cac:AllowanceCharge` is mapped).
8. **Décompte holdbacks & VAT withheld at source**: `public.invoice_holdbacks` (0133) and `ledger_vat_withholdings` are intentionally refused with `einvoice_holdback_unsupported` until the DGI publishes its field list.

---

## OASIS UBL 2.1 schemas downloaded (Ali approved 2026-11-21)

- Source: `https://docs.oasis-open.org/ubl/os-UBL-2.1/xsd/` (OASIS Standard, 04 November 2013)
- Location: `api/test/fixtures/ubl-2.1/` (test-only; `NOTICE.txt` kept beside the schemas)
- Files (15 XSDs, ~2.8 MB total):
  - `xsd/maindoc/UBL-Invoice-2.1.xsd` (59K)
  - `xsd/maindoc/UBL-CreditNote-2.1.xsd` (57K)
  - `xsd/common/CCTS_CCT_SchemaModule-2.1.xsd` (45K)
  - `xsd/common/UBL-CommonAggregateComponents-2.1.xsd` (2.4M)
  - `xsd/common/UBL-CommonBasicComponents-2.1.xsd` (215K)
  - `xsd/common/UBL-CommonExtensionComponents-2.1.xsd` (9.3K)
  - `xsd/common/UBL-CommonSignatureComponents-2.1.xsd` (5.5K)
  - `xsd/common/UBL-ExtensionContentDataType-2.1.xsd` (4.3K)
  - `xsd/common/UBL-QualifiedDataTypes-2.1.xsd` (3.6K)
  - `xsd/common/UBL-SignatureAggregateComponents-2.1.xsd` (7.7K)
  - `xsd/common/UBL-SignatureBasicComponents-2.1.xsd` (4.2K)
  - `xsd/common/UBL-UnqualifiedDataTypes-2.1.xsd` (27K)
  - `xsd/common/UBL-XAdESv132-2.1.xsd` (22K)
  - `xsd/common/UBL-XAdESv141-2.1.xsd` (1.3K)
  - `xsd/common/UBL-xmldsig-core-schema-2.1.xsd` (11K)
