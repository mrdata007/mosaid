# Decisions for the L2–L6 specs (Ali, through Claude), 2026-11-25

1. **Imports by a person who can approve contact cards (the owner) create the customer/supplier cards already approved.** No Vérification card is created for them. Imports by anyone else still create cards to check. The ~500 cards already waiting in the real company are cleared with L2's bulk approve, not by a migration.
2. **stock.correct** (inventory count validation, stock adjustments): granted to the owner role by default; the owner may give it to any role (e.g. Magasinier). It's fine that it implies seeing stock value.
3. **ledger.view for an outside accountant: allowed, only through an explicit role ("Expert-comptable") that the owner assigns.** No default role other than the owner gets it.
4. **Bilan and CPC screens carry a visible label "Document de travail, non officiel"** (AR equivalent) until the accountant signs the layout. They are not the official liasse fiscale.
5. **Single checks.decide stays without PIN; bulk approve asks for ONE PIN per batch** (as specified in L2).
6. **The old stock.count op moves to stock.correct** in L3 (with a note in the PR), so there's one rule for counts.
7. **Shared files (lead-owned, changed only in the pre-wiring PR or by the lead):** db/src/migrate.ts, db/src/permissions.ts, api/test/health.test.ts, .github/workflows/*, BOARD.md, contract/src/index.ts, api/src/registry/index.ts, api/test/read-ops.ts, contract/src/ops/plan.ts, web/e2e/mock-api.ts, contract/src/errors.ts, api/src/errors.ts, api/src/server.ts, web/src/apps/registry.ts, web/src/apps/record-links.ts, web/src/shell/*, common i18n files.
