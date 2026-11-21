READY R2-T17-001 [S1] Remove marges_devis from external AI tools (MCP & Voice Chat) to prevent manufactured cost and labour leak
Branch: gemini/fix-R2-T17-001   Commit: e562af6824ab6ba1596dd65920101f903f0a69d7   Based on main: 5a429eb
Migration: none
Root cause: `totaux(type: "marges_devis")` in `api/src/mcp/tools-read.ts` (shared with `api/src/voice-chat/tools.ts`) called `quotes.margin_analysis`, exposing `estimate_cost_centimes` (= materials + production run labour/wages) as `costCentimes`/`marginCentimes` to external AI models, violating the 0223/0224 CNDP/privacy rule.
Fix: Removed `quotes.margin_analysis` / `marges_devis` from `READ_TOOL_OPS.totaux`, `AGG`, description, and cell formatters in `api/src/mcp/tools-read.ts`; added `costCentimes`, `marginCentimes`, and `estimateCostCentimes` to `DROP`/`DROP_RE` (preserving `unitCostCentimes` on bought items).
Tests: updated `api/test/mcp-read-tools.test.ts` (32/32) and `api/test/voice-chat-tools.test.ts` (22/22); all `mcp*.test.ts` and `voice-chat-{bridge,config,ops,routes,tools}.test.ts` pass; api tsc clean.
Risk: Low — `quotes.margin_analysis` remains available inside the Mosaid web app for `costs.view`; only removed from external AI connector & voice tools.
