# Mosaid work board

One page, kept current by the lead. **New requests go into "Next" or "Later" here.** They don't interrupt "Now" unless Ali says it's urgent.
Rule: at most **3 lead items** in "Now". Finish them before starting more.

Last update: 2026-11-22.

## Now (being finished)

| # | Item | Who | Done when |
|---|---|---|---|
| 1 | **Release bar R1-R6** (no company gets Mosaid before it passes on a frozen version) | Codex (main + PWA sessions) + Claude builders; lead reviews and merges | R1-R6 green on one frozen commit |
| 2 | **Payroll (Phase C)** (Ali 2026-11-30: now). Moroccan payslips, CNSS/AMO/IR, Damancom and IR files, salary transfer list, ledger postings. Pay data never goes to any AI model. Fable plan first: docs/superpowers/specs/2026-11-30-payroll-architecture.md; migrations 0950-0979 | Fable plans; builders by block; Fable MONEY review | Plan approved by Ali, then blocks merged with golden payslips green |
| 3 | **DGI e-invoice** (Ali 2026-11-30: now). Status 30 Nov: no decree and no DGI spec published (only CGI art. 145-IX and announcements: clearance via a DGI platform, UBL XML, e-signature, B2B large firms first). Mosaid already has a UBL 2.1 generator with XSD checks (api/src/einvoice). Build now: archiving, numbering, data completeness, profile switch. Wait: real profile, clearance API, signature, QR. Ali: ask DGI / xHub for pilot access; migrations 0980-0989 | Lead, then builders | Mosaid produces the official format; DGI link live when DGI allows |
| 4 | **Cheque, effet (LCN) and transfer order printing** (Ali 2026-11-30: a must, it wins clients). Print on blank bank forms with amount in words, own cheque/effet books, ordres de virement, linked to bills and ledger. Competitor: GCE (gce-app.ma, 2,750 DH). Fable plan: docs/superpowers/specs/2026-11-30-cheque-lcn-transfer-printing.md; migrations 0990-0999 | Fable plans; builders by block; MONEY review | Plan approved by Ali, then blocks merged and a real print test on 2-3 banks' blank forms |

Older Now items from 22 Nov (Codex F1/F2/F3, ledger VAT fix): checked and cleared in the next board refresh.

## Assigned migration ranges

- Wave 2 Excel/CSV importer uses **0570–0579**.

- Test-company copies use **0550** for isolated historical authors and test-company delivery controls.
- Procurement intelligence Phase 1 (PR #7, Astra allocation) uses **0540** for the procurement projection, **0542** for the UBL source reader and **0543** for sales-line exemption articles and references, issued evidence, credit-note inheritance and the Article 145 posting check for every company. **0541** is retired. Ledger L2 keeps **0324** for accounting postings against the sales evidence.
- Swarm fixes Wave 1 (Groups A–E) reserves **0560–0569** (0560 Group A opening invoices statement ref; 0561 Group B default stock locations; 0563 Group C legal check & invoicing status; 0564 Group D supplier bills; 0565 Group E small dead ends).
- Concurrent lanes 2026-11-25 (specs in `docs/specs/2026-11-25/`): **L2 Vérification 0580–0589 · L3 Stock 0590–0599 · L4 Exports 0600–0609 · L6 Accounting screens 0610–0619 · #45 follow-up 0620–0624 · spare 0625+**. A lane never uses a number outside its range.

### Lane ownership (one lane = one owner = one folder set; nobody edits another lane's folders)

| Lane | Owner | Folders it owns |
|---|---|---|
| L0 Finish line | Claude | review only + shared files (listed in `docs/specs/2026-11-25/DECISIONS-2026-11-25.md` item 7) |
| L1 Real data | Claude + Gemini | server ops only |
| L2 Vérification | Sonnet agent / Codex-1 | `web/src/apps/verification/`, `contract/src/ops/checks.ts`, `api/src/registry/checks.ts`, check SQL (0580–0589) |
| L3 Stock | Claude | `web/src/apps/inventaire/`, `contract/src/ops/{stock-count,supplier-returns}.ts`, `api/src/registry/{stock-count,stock-returns}.ts`, stock SQL (0590–0599) |
| L4 Exports | Sonnet agent / Codex-2 | `api/src/export/`, `web/src/views/list/` (Exporter parts), `web/src/views/export/`, export buttons in `comptabilite/{rapports,releve}.tsx` (0600) |
| L5 Display + speed | Sonnet + Haiku / Codex-3 | styles and screens of L2–L4, only after L2–L4 merge |
| L6 Accounting screens | Fable designs, Claude builds | `web/src/apps/comptabilite/ledger/` (new), `contract/src/ops/ledger.ts`, `api/src/registry/ledger.ts`, ledger read SQL (0610–0619) |
| L7 Trade test companies | Haiku + Gemini / Codex-4 | seed scripts; server ops by Claude |
| L8 CI runner | Ali + Claude | `.github/workflows/ci.yml` (Claude) |

Shared files are lead-only (changed in the pre-wiring PR or by the lead): `db/src/migrate.ts`, `db/src/permissions.ts`, `api/test/health.test.ts`, `.github/workflows/*`, `BOARD.md`, `contract/src/index.ts`, `api/src/registry/index.ts`, `api/test/read-ops.ts`, `contract/src/ops/plan.ts`, `web/e2e/mock-api.ts`, `contract/src/errors.ts`, `api/src/errors.ts`, `api/src/server.ts`, `web/src/apps/registry.ts`, `web/src/apps/record-links.ts`, `web/src/shell/*`, common i18n files.

## Next (in this order)

- **After release, first new feature — module « Calculateur de devis » / « حاسبة التكلفة التقديرية » (its own module, every sector; Ali 2026-12-05)** (asked by a real prospect, charpente métallique, 2026-12-05; Ali: "for all sectors"). One engine on quotes: cost lines (materials qty × cost, labour hours × rate, subcontracting, transport, overheads %) + margin → selling price → quote in one click → later actual vs estimate via Projets/Chantiers. Sector templates: charpente métallique (profiles by kg/m → weight × DH/kg, plates, fabrication h/t, galvanisation DH/kg, paint DH/m², bolts %, montage/crane), BTP (lots, m²/m³/ml, bordereau like Marchés), atelier/fabrication (BOM + machine/labour hours, reuse fabrication costing), peinture (m² × coats × rate), menuiserie, négoce (purchase cost + landed costs + margin), services (hours × rate + expenses). Reuse the Marchés bid-price logic (cost + margin %, owner-only costs). Fable designs first.

0b. **Onboarding (Codex):** a once-per-person welcome animation at first sign-in, plus a 5-step "Premiers pas" guide for new companies (docs/handoff/2026-11-22-codex-onboarding.md, migrations 0530–0539). Astra's plan first; the build starts after the redesign fixes are merged. Wanted before test companies start.
1. Merge the ledger into main after Codex's SHIP. It stays **off** for customers.
1b. **Ledger L2:** the accountant's référentiel V1.0 (11 items in docs/research/2026-11-22-expert-comptable-referentiel-v1-notes.md: cash differences, non-deductible categories, RAS vs holdback, supplier certificate date, payment codes 1–7, PV on destruction, discount accounts, block expenses without an account, lock after VAT return, CA/VAT check, exemption codes). Ali 2026-11-22: "just do it" (accountants use AI). Ali: Codex builds it (Sol builds, Astra reviews) on codex/ledger-l2 (0319–0329, 0318 = second VAT fix), cut from the VAT-fix tip after Codex SHIP; the lead reviews independently. Lead calls: expense without an account refused (option A), market penalties 6581, Simpl-TVA XML built but OFF by default until a real portal upload works.
2. **Move keys to GitHub's encrypted Secrets** (Ali's yes on the list of names first). Company data stays off GitHub.
3. Review and merge Codex **F1** Arabic emails, **F2** plan gate gaps and **F3** e-invoice discounts, when their READYs come.
4. Codex **Phase A**: accountant export (after the ledger is merged).
5. Codex **dashboards**: plan APPROVED 2026-11-22 (5fa565dc). Server part B1 now (plan.ts only after F2 is merged); screen part B2 only after the redesign fixes are merged.
6. Codex **Phase B2**: bank accounts in the ledger.
7. **Break-and-fix round 3** (Codex) on the new main.
8. Bulk verification: Vérification should let the owner select many documents and approve them in one go (with one PIN), not one at a time. Ali 2026-11-23.
9. **Accueil nudge for official invoicing:** while a company can't invoice officially (`app.company_invoicing_status()`: missing seller fields or legal check not approved), the owner sees a card on Accueil, "Complétez les infos de votre société pour émettre des factures officielles", linking to Paramètres › Société, then to the check and the "Facturation en service" switch. Today they only find out in Comptabilité › Paramètres. Already there: solo owner may approve their own legal check, ICE must be 15 digits. Ali 2026-11-26.

## Waiting on Ali (outside the code)

- The accountant: his référentiel V1.0 is being built (ledger L2). Still nice to have: his signature on section 5, and a real Simpl-TVA XML sample to check our file against.
- Company formation. It unlocks the legal page.
- The CNDP filing (data-protection authority).
- Deleting the old test Gemini key in Google AI Studio.
- A native Arabic read of the 16 ledger labels and the new email texts.
- Later: an install to update Node on this computer (time-zone data 2025c → 2026e).

## Later (parked, not started)

- Automatic deploys through GitHub: not now, deploys stay with the lead.
- Mosaid Test company: stays a trial (locks after 21 Dec).

## Who does what

- **Lead (this Claude session):** plans, reviews every change on its own, merges into main, deploys with Ali's yes. Keeps this board current.
- **Codex:** Astra 6.2 plans and reviews; Sol 6.2 builds; Astra builds the dashboards. Works from `docs/handoff/2026-11-22-codex-*.md`.
- **Gemini:** break-and-fix, when given a round.
- **Claude builders:** short fixes the lead hands out.

## Live now

- Server: main `85baef39` (deployed 2026-11-22 13:38 UTC: redesign, Mosaid IA, landing real screenshots), database up to 0507.
- Mon Atelier: Marchés plan, active.
- Live: the redesign and the Mosaid IA name.
