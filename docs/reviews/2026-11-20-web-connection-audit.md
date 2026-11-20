# Web connection audit — where the pieces are not joined (2026-11-20)

Read-only. Four reviewers read code on `feature/plan-4b-web` (d7db3c9). Nothing was run. Every row was found by reading and grepping; "unverified" is marked.
Server: 310 of 355 operations already have a web screen. No dead `/a/<app>/<action>` link was found. The gaps are missing links, missing next-step buttons and missing prefill.

Key: **web** = fix in `web/` only · **srv** = needs a server change first · **$** money · **S/** stock (both = review stop).

## Bugs to fix first (they do harm today)
| # | What | Where | Kind |
|---|---|---|---|
| B1 | Editing a bill made from a purchase order drops each line's item and receipt match | `comptabilite/fournisseurs.ts:150-178,227` | web, **$** |
| B2 | Site request → transfer sends the quantity as base units and drops the line unit (possible wrong quantity) | `chantiers/requests.tsx` `transferLinesOf` | web, **S/** |
| B3 | Drive retention shows a fixed "30" with a save that does nothing; real value can differ | `documents/screens.ts:84,97` | web |
| B4 | Activity view loads 80 rows of all types then filters in the browser: a user with more activities silently loses some | `views/activity/ActivityView.tsx:25,37,48` | web |
| B5 | Home cash tile can be dead for a user who has supplier payments but not the dashboard code | `accueil/logic.ts:121`, `registry.ts:296` | web |
| B6 | Opening another app without its right silently sends the user home (e.g. Livraisons needs `stock.view_movements`) | `shell/ActionPage.tsx:167` | web |
| B7 | Supplier payments open the customer-payments screen from Drive links | `documents/logic.ts:221` | web |

## Wave 1 — click-through links (web only, no money or stock writes)
| # | Link missing | Evidence |
|---|---|---|
| L1 | Any customer / supplier / project / employee / task field is plain text; make the generic many2one open its record | `views/form/Many2One.tsx`, `widgets.tsx:89-95` |
| L2 | Order ↔ delivery notes (the "Livraison N" button is inert) | `ventes/commandes.form.ts:163-170` |
| L3 | Quote ↔ order (neither form links the other) | `devis.form.ts`, `commandes.form.ts` |
| L4 | Order → several invoices; PO → several bills (open only the first or nothing) | `commandes.form.ts:171`, `achats/commandes.form.ts:243` |
| L5 | Delivery → its invoice, delivery list "origin" column | `inventaire/livraisons.tsx`, `afacturer.ts` |
| L6 | Invoice / bill → its payments; payment → customer / supplier / invoices | `factures.form.ts`, `fournisseurs.ts:403`, `clients.ts:238` |
| L7 | Customer buttons (orders, invoices, quotes, projects, new quote) and supplier "Achats" button are inert | `clients.form.ts:65-69`, `fournisseurs.ts:491` |
| L8 | Project buttons (quotes, orders, invoices, documents) inert; project ↔ chantier link only one way | `projets/projects.tsx:337-340`, `chantiers.tsx:319` |
| L9 | Project Bilan and Journal rows do not open their source record | `projets/bilan.tsx` |
| L10 | Run ↔ project column and link; stock move rows open receipt / transfer; site request → its transfers | `ordres.tsx:71,303`, `inventaire/stock.tsx`, `requests.tsx:131` |
| L11 | Tender "caution" opens an unfiltered list; Checker review has no link to the record behind it | `tenders.tsx:527`, `verification/review.tsx` |
| L12 | `recordPath` lacks delivery_note, project, task, run, employee, tender, guarantee, expense | `documents/logic.ts:211-224` |
| L13 | Activity menu rows are plain counts: no link to the record behind an activity | `shell/ActivityMenu.tsx` |
| L14 | Credit note breadcrumb returns to an invoices-only list | `ventes/factures.avoir.tsx:57-59` |

## Wave 2 — "make the next step" buttons (review stops: money / stock)
| # | Missing | Notes |
|---|---|---|
| N1 | Create delivery from an order (`deliveries.create` has no caller; the old blocker is stale) | $ S/ |
| N2 | Create invoice from a delivery; free-form invoice create; edit a draft (`invoices.update`) | $ |
| N3 | Credit note by line with goods returned to stock (today whole invoice only) | $ S/ |
| N4 | Advance payment / one payment over several invoices; supplier payment with no bill | $ |
| N5 | Reorder list → purchase order prefill; no form reads prefill from the URL today | needs a shared prefill helper |
| N6 | Receipt into a site store, batch and expiry; batch picking on transfers (`batches.*` unused) | S/ |
| N7 | Bill confirm always receives into the default location | S/ |

## Wave 3 — the business chain (needs server work first)
| # | Gap | Notes |
|---|---|---|
| C1 | Tender won creates nothing: no project, no quote, no customer set. `public_buyers.set` has no screen so the buyer picker never shows; "mark won" ignores lots and amount | web can do project + quote; a contract is server work (MP3) |
| C2 | Project has no quotes / orders / invoices / bills / runs: quotes and orders never carry `projectId`; lists have no project filter | srv filter + web, $ |
| C3 | Bill line → project cost (no `projectId` field); expense → project cost (no expense ops) | srv + web, $ |
| C4 | Attendance does not feed timesheets or project labour cost; no screen sets employee hourly cost (`employees.set_wage`); `attendance.day_correct` unused | srv for the bridge, $ |
| C5 | PO / receipt / bill do not point back to the site request or project | srv, $ S/ |

## Wave 4 — shared systems
| # | Gap |
|---|---|
| S1 | No document attach on any record form: `drive.record_documents` and `drive_documents.link` unused; chatter paperclip is a stub |
| S2 | No global search (jump to a record by number or name) |
| S3 | No chatter on employee, chantier, site request, transfer, timesheet line |
| S4 | AI connector switches drawn disabled; no screen for `ai_connections.*`, `ai_tool_calls.list` |
| S5 | `notes.delete`, `activities.reschedule`, `activity_types.save` have no UI |
| S6 | Receivables / payables aging, VAT summary have no screen ("Relances" and "Balance clients" are stubs) |
| S7 | Home has no tile for activities, attendance to approve, site requests, expiring papers |

## Not checked
Whether the sales lists can filter by project (decides if C2 is web-only), whether the server derives hourly cost from day rate, and how an employee is linked to a login. Runtime-built links (from ids) were not walked.
