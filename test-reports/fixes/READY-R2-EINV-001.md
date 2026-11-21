READY R2-EINV-001 [S2] Validate non-negative centimes, non-empty tax subtotals, and E/Z category alignment in UBL 2.1
Branch: gemini/fix-R2-EINV-001   Commit: 3aaeb1f713ed94a4a9540e2f2d784ba2dd839341   Based on main: 5a429eb
Migration: none
Root cause: `api/src/einvoice/ubl.ts` allowed negative centimes (BR-27 violation / double-negative CreditNote), allowed `vatTotals: []` on 0-total documents (emitting `<cac:TaxTotal>` with zero `<cac:TaxSubtotal>`), emitted `<cbc:TaxExemptionReason>` on standard-rated (`catId='S'`) subtotals, collapsed mixed 0% exempt (`E`) + zero-rated (`Z`) lines under a single `E` subtotal, and did not strip lone UTF-16 surrogates in `escapeXml`.
Fix: Updated `api/src/einvoice/ubl.ts` to validate non-negative safe integers on all monetary centimes, require non-empty `vatTotals`, suppress `<cbc:TaxExemptionReason>` when `vatRateBp > 0`, split mixed 0% `E` and `Z` lines into matching `E` and `Z` `TaxSubtotal` blocks (verifying sum equals stored `vt.htCentimes` and `vt.vatCentimes === 0`), and strip lone UTF-16 surrogates while preserving valid surrogate pairs.
Tests: added 5 tests (with OASIS UBL 2.1 XSD validation) in `api/test/einvoice.ubl.test.ts` (33/33 passed), api tsc clean.
Risk: Low — generator is not wired to any live endpoint yet; strictly tightens UBL 2.1 / EN 16931 compliance.
