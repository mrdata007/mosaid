# Accountant's référentiel V1.0 (2026-11-22): lead notes

Source: `docs/research/2026-11-22-expert-comptable-referentiel-v1.pdf` (9 pages). It answers the 15 follow-up points and adds a posting matrix, the Simpl-TVA payment modes and controls.

**Status:** not signed (the section 5 box is empty). Ali 2026-11-22: build it now ("accountants nowadays use AI for things like these"). Lead calls: market penalties 6581; Simpl-TVA XML built but off by default until checked on the portal; expense without an account refused (option A).

## Checks before we rely on it

1. **The XML model (section 2) is not the DGI's official file specification.** The document calls it "conforme au cahier des charges", but no official XSD is attached. Keep the CSV export. Build the XML only from the official XSD downloaded from the DGI portal, or a real exported sample.
2. **Penalty account.** The matrix (VTE-05) uses **6583**; the 20 Nov answer used **6581** ("Pénalités sur marchés et dédits"). Ask which one.
3. **6149 / 6589 / 7589 / 3455x / 4458x / 34582** must exist in our CGNC seed with the stated names. Check the seed and tag each in the [Verify] register.
4. The document says it was written "for development (Claude Code)", so it is probably AI-assisted. Every fact still needs his signature and stamp.

## Already built (matches)

- Point 1: 8900 technical opening account; first-year close blocked while it isn't 0.
- Point 2: à-nouveaux entry numbered in AN, no 8901 / 8902 pivot, detail per partner.
- Point 4: cash ceiling, only the excess VAT is lost (our default `excess`). **Add his test case:** 7 200 TTC paid cash → 833,33 deductible, 366,67 lost.
- Point 8: the 12 relevé fields + supplier name, as CSV.
- Point 9: advances via 34582, month-end 3421 → 4421 reversed the next day. **Check** the reclass keeps one line per customer.
- Points 10 and 11: monthly stock variation at CMUP; cheques and LCN deducted at the bank debit date; the "same month" tolerance off by default.
- Point 12: penalty VAT on the first settlement; holdback in 3423 with its VAT at release.
- Section 4.1: append-only, reversal entries, sequential numbering.

## To build ("ledger L2", after the ledger is merged)

1. **Cash differences (point 3):** the gap goes to 3497 (shortage) / 4497 (surplus); at close, an unexplained gap is reclassed to 6589 (flagged not deductible for IS) / 7589. Entry CAI-01.
2. **Non-deductible VAT categories (point 5):**
   - default expense categories flagged "TVA non déductible", booked TTC as a charge: gifts (from the first dirham, no threshold), mission / reception / representation, tourism vehicles, petrol and non-eligible diesel, non-business costs or invoices without ICE / IF;
   - the 100 DH gift threshold is IS-only.
3. **Holdback vs withholding (point 6):** the screen warns and keeps "Retenue de garantie (3423)" and "RAS de TVA sur attestation (art. 117)" apart. RAS goes to a 3455x sub-account, with the amount, date and certificate reference.
4. **Supplier tax certificate (point 7):** a supplier field "Date d'attestation de régularité fiscale", with an alert when it is older than 6 months. Payer-side RAS (4458x) is later (V1.1).
5. **Payment mode codes 1–7 (section 2)** on every relevé line, mapped from our payment methods: 1 cash, 2 cheque, 3 direct debit, 4 transfer, 5 LCN, 6 compensation, 7 other / card.
6. **Destroyed stock (point 12):** on a destruction scrap, require the bailiff's PV number, its date and a scan.
7. **Supplier discounts outside the invoice (point 13):**
   - discounts on 611x go to 6119, on 612x to 6129, on 613x / 614x to 6149;
   - discounts on a fixed asset (23xx) go to the original asset account (never class 6).
   Entries ACH-03 / ACH-04.
8. **Expense with no account (point 14):** Option A: refuse to confirm an expense whose category has no CGNC account. **Lead decision: Option A.**
9. **Lock after a VAT return (section 4.3):** once the return for month M is declared, M is locked for cash and VAT entries, and late documents go to M+1. Check how much of this the period lock already does.
10. **Monthly CA / VAT reconciliation report (section 4.4):** customer receipts TTC = taxable receipts HT + VAT collected + exempt receipts + net change in advances.
11. **Exemption codes on sales invoices (VTE-01):** art. 91 / 92 / 94 must be chosen, with a reference, on a 0% sale.
