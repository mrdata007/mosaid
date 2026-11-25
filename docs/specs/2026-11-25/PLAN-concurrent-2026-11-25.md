# Mosaid: concurrent plan (lead: Claude), 2026-11-25

Roles until Codex/Astra usage resets: **Fable 5.2** plans and architects. **Claude (Opus)** leads, builds the hard parts, reviews, merges and deploys. **Sonnet agents** build the normal parts. **Haiku** does routine jobs (translations, renames, baselines). **Gemini** tests. **Astra 6.2** is backup.

## Rules that stop clashes
1. **One lane = one owner = one folder set.** Nobody edits another lane's folders. Each lane has its own git worktree `C:\dev\moussaid-wt\<lane>` and branch `lane/<name>`. Nobody touches `C:\dev\moussaid` itself.
2. **Migration ranges per lane** (written in BOARD.md): L2 0580–0589 · L3 0590–0599 · L4 0600–0609 · L6 0610–0619 · spare 0620+.
3. **Shared files have one keeper (Claude):** the full list is in specs/DECISIONS-2026-11-25.md item 7 (migrate.ts, permissions.ts, health test, workflows, BOARD.md, the op/registry index files, read-ops, plan.ts, mock-api, error codes, server.ts, web app registry, record-links, shell, common i18n). A **pre-wiring PR** adds every lane's entries empty before the lanes start; after that, a lane that needs one asks Claude.
4. **Translations:** each lane only edits its own i18n namespace files (verification.json, inventaire.json, compta.json, views.json…). Shared files (common.json): through Claude.
5. **Builder ≠ reviewer.** Sonnet builds → Claude (or a Fable agent for money/tax) reviews. Claude builds → a Fable or Sonnet agent reviews.
6. **Local tests green before any push** (to save GitHub minutes). Windows screen tests only when a PR is ready.
7. **Merges and deploys only by Claude**, in batches (at most 2 deploys a day), each after a backup. Gemini retests after each deploy, on "Mon Atelier (copie test)" only.
8. **At most 3 builders at once** on this laptop (CPU), plus Gemini on its own machine.

## Lanes

| Lane | Owner | What | Folders it owns |
|---|---|---|---|
| **L0 Finish line** | Claude | Deploy #45 (merged, not live). Review and merge #46 importer, #48 VAT 0331, #35 ARF. Fix #3's conflict. Close codex/ledger-l2. One-time fix: the health test computes the last migration itself, so the "health.test.ts:32" conflict never happens again. | review only + shared files |
| **L1 Real data** | Claude + Gemini | After #46 is live: Gemini imports the real files into the test copy and reports. Then Claude loads Mon Atelier's products and unpaid invoices into the **real** company (Ali's yes first). | server ops only |
| **L2 Vérification** (Wave 3) | Sonnet agent (Fable spec) | Bulk approve with one PIN, search, pagination, history that survives reload, sidebar banner not hiding apps. | `web/src/apps/verification/`, check SQL functions (new migrations only) |
| **L3 Stock** (Wave 3) | Claude builds (stock maths) | Inventory count/adjustment, supplier returns, stock minimum and lot tracking for the stock keeper, Nouveau on stock pages. | `web/src/apps/inventaire/`, stock SQL, `api/src/registry/stock*` |
| **L4 Exports** (Wave 3) | Sonnet agent | CSV/Excel export on every list, PDF on reports, accountant export. | `web/src/views/list/` export parts, new `api/src/export/` |
| **L5 Display + speed** (Wave 4) | Sonnet + Haiku | Phone columns, Accueil card overlap, Balance âgée clipping, Arabic number flips; Vérification 4 s and Accueil 3.8 s. **Starts only after L2–L4 merge** (same screens). | styles + the screens above, after merge |
| **L6 Accounting screens** | Fable designs → Claude builds | Grand livre, Balance, Bilan/CPC, journal browser, on the live ledger tables (ledger stays off). | `web/src/apps/comptabilite/ledger/` (new), ledger read SQL |
| **L7 Trade test companies** | Haiku + Gemini | 5 synthetic companies (wholesaler, construction, shop, workshop, services) via create-company + seeded data; Gemini runs a trade swarm on each after every deploy. | server ops (Claude), test scripts |
| **L8 CI runner** | Ali + Claude | Ali buys the €15 Hetzner server; Claude installs the runner; then ci.yml moves Linux jobs there, Windows only on `ready`. | `.github/workflows/ci.yml` (Claude) |
| **Later** | Fable plans first | Payroll + CNSS, DGI e-invoicing live, bank import, subscription billing. | n/a |

## Extra sessions (Ali, 2026-11-25: "more sessions on Gemini and Codex")
Codex sessions **build**, each in one lane only, in its own branch and worktree (or its cloud box). Gemini sessions **only test**, on test companies only. Claude reviews every Codex PR (Fable for money/tax). Astra is backup reviewer.

| Session | Lane | Starts |
|---|---|---|
| Codex-1 | L2 Vérification bulk approve (instead of a Sonnet agent) | when Fable's L2 spec lands |
| Codex-2 | L4 Exports | when Fable's L4 spec lands |
| Codex-3 | #45 follow-up (API price-source cases), then L5 display + speed after L2–L4 merge | now |
| Codex-4 | L7 seed data for the 5 trade test companies (scripts only; Claude runs them on the server) | now |
| Claude | L0 finish line, L3 stock, L6 accounting | now |
| Gemini-1 | Real-file import test on the copy (L1) | after #46 is live |
| Gemini-2 | Retest swarm on the copy after every deploy | after #45 is live (today) |
| Gemini-3/4 | Trade swarms on the synthetic companies, at most 2 at once (server load) | after L7 companies exist |

Laptop limit: at most 3 builders at once on this laptop (Claude + agents). Codex in the cloud doesn't count.

## Order
- **Now (in parallel):** L0 (Claude), Fable writes the specs for L2, L3, L4 and L6, L8 (once Ali has the server).
- **As soon as specs land:** L2 (Sonnet), L3 (Claude), L4 (Sonnet), max 3 at once. L1 runs when #46 is live.
- **After L2–L4 merge:** L5. After the first deploy: L7 swarms. L6 builds when L3 frees Claude.
- **Every deploy:** a Gemini retest; its bugs feed the next fix wave.

## Targets
Mon Atelier runs its daily business: ~1–1.5 weeks. Several trades work: ~4–6 weeks. Accounting screens ready for the accountant: ~3 weeks.
