# Triage: Grossiste Atlas swarm (wholesaler), 2026-11-27

Source: `docs/reviews/mosaid-trade-swarm-grossiste-atlas-2026-11-26.md` (Gemini, live, test company a9d73261).
Wave 3 lanes. Lead checks in code noted per item.

## Checked in code

- **GA-01 VAT inside stock cost.** Not a slip: `companies.cost_basis` defaults to `'ttc'` (0016). With `'ttc'`,
  `_post_stock_movement` (0407) values a receipt at the TTC line total. `'ht'` exists, settable only by
  `app.set_company_cost_basis` while the company has no stock movement, and **no screen sets it**. 0016 says
  "[Verify with the accountant before the pilot]". For a company that recovers VAT (most SARL on the normal
  regime) this inflates stock and cost of sales by the VAT. Needs Fable: default for new companies, a setting in
  set-up, what the ledger books under each basis, and what to do for companies already locked (revaluation).
- **GA-03 over-receipt.** 0053 (`over_receipt_note`) shows over-receipt is allowed on purpose with a note; the swarm
  saw no warning. Decision wanted: confirm step above the ordered quantity, not a hard block (deliveries do come
  over).
- **GA-02 auth lock-out.** Same bug as the Atlas first-login one already listed in the 11-26 triage ("Next fix").

## Wave 3 lanes

| Lane | Items | Kind | Who |
| --- | --- | --- | --- |
| **W3-A money** | GA-01 cost basis (HT for VAT-registered, set-up question, locked companies); GA-03 over-receipt confirm; GA-09 discount rounding = round(qty × PU × (1 − r)), and the discount kept on invoices made from deliveries | money/tax | Fable spec, then builder, Fable review |
| **W3-B auth** | GA-02: signing in with the new password while `has_pin = false` on first activation resumes step 3 (PIN), owner never locked out | logins | builder, independent review |
| **W3-C speed and search** | GA-04 product picker = server search (limit ~20), `vat.rates` / `units.list` long cache, mutations invalidate only what they touch; GA-05 accent-free search (unaccent); GA-06 default search = name or code (products), name or phone or ICE or city (clients); GA-11 group-by one call, global search `stock.items` once | speed | builder |
| **W3-D stock and buying** (after #64) | GA-07 BL source store, multi-line transfers, per-store stock on the product sheet; GA-08 Réassort counts open POs (En commande column) | stock | builder |
| **W3-E screens** | GA-10 Balance âgée (names, totals, search, sort, buckets filter); GA-12 Prix de vente column; GA-13 live line HT and totals before save, product variants not cut; GA-14 importer maps "Nom du produit"; GA-15 polish (Reste à facturer, Chantiers tile with pack off, "owner" in words, PO chatter label, ICE prefix, duplicate calls, stub routes) | screens | builder |

Order tonight: W3-A spec (Fable) and W3-B in parallel, then W3-C. W3-D waits for #64 (same stock files). W3-E last.

## Already known (not re-filed)

Price fields read-only, PO receipt lot/store, supplier bills openings, invoice footers: fixed in #61/#63 or in #64.
Exports: shipped in #54 (L4); the swarm may not have seen the buttons on every list, to recheck on W3-E.
