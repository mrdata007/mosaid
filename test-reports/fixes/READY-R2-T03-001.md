READY R2-T03-001 [S2] Allow nullable vatRateBp in vat.summary output schema
Branch: gemini/fix-R2-T03-001   Commit: 7157d3562d1b64b9b4060ac10c5c5667d47ebc8d   Based on main: 5a429eb
Migration: none
Root cause: `supplier_invoice_lines.vat_rate_bp` is nullable (`0026`) and `app.vat_summary` (`0036`) intentionally returns `vat_rate_bp = NULL` rows, but `contract/src/ops/accounting.ts` declared `vatRateBp: z.number().int()` without `.nullable()`, crashing `vat.summary` with HTTP 500 `output_mismatch`.
Fix: Changed `vatRateBp` to `z.number().int().nullable()` in `contract/src/ops/accounting.ts`; added `NULLS LAST` ordering in `api/src/registry/accounting.ts`; formatted `null` as `"taux non précisé"` in `api/src/mcp/tools-read.ts` (`tva_resume`) and `web/src/apps/comptabilite/rapports.tsx` + `web/src/i18n/fr/compta.json`.
Tests: new tests in `api/test/accounting-flow.test.ts` (7/7) and `web/src/apps/comptabilite/__tests__/rapports.test.tsx` (null-rate unit + render tests); contract 228/228, api `mcp-read-tools` 31/31, web lint & build clean, tsc clean across contract/api/web.
Risk: Low — backward-compatible widening of `vatRateBp` to `number | null`, handled in all API/MCP/web consumers.
