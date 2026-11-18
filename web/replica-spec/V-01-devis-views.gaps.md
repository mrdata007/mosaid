# V-01 Devis — calendar, pivot, graph, activity views: gaps (W14)

Letters = accepted reasons of plan W-D4b §3. Every number on these views is the database's
(`quotes.aggregate`, `quotes.calendar`, `activities.mine`); the web only lays them out.

## Shared

| Element | Reference | Ours | Reason / when |
|---|---|---|---|
| Systray, tooltips under the switcher | as V-01 list; tooltip of the hovered view button | as V-01 list; no hover in the gate | V-01-devis-list.gaps.md; (a) capture state |
| Search facets | always applied by the client ORM | calendar, pivot and graph send the list's filters and text search to their op (0057: one shared condition with quotes.list, so ids and totals equal the list's); no notice. Still said "Pas appliqué à cette vue : …": a group-by on the calendar (not drawable), a group-by with no pivot / graph dimension, and every facet on the activity view | activity view: **missing API** (d) `quotes.activities` (verdict §5 d), later |
| "Insérer dans feuille de calcul" | spreadsheet app | inert in the replica build, not in the pilot build | (b) Odoo spreadsheet |

## V-01-devis-calendar

| Element | Reference | Ours | Reason / when |
|---|---|---|---|
| ← → buttons | arrow glyphs | chevrons (our icons) | (d) |
| Events | none in November on "Mes devis" | October quotes of the invented data (masked); filters and search applied by the server (quotes.calendar, 0057) | (a) |
| Today circle | red, read from the JPEG ("approx") | `--o-color-danger` circle 26 px, centred 12 px under the row top (F1, provisional) | cataloguer to measure |
| Busy days | events stacked, "+n de plus" | six equal week rows; a cell shows the chips that fit, then "+n de plus" (F1) | — |
| Day / Semaine / Année scales | Odoo time grid | own grid: quotes are dated, not timed, so a day / week is one row of cells; the year = 12 small months, four quarter calls (the op takes 92 days) | by design (no FullCalendar, W14 report) |
| Sidebar filters panel | none on this action | none | — |
| Week numbers, mini calendar, Afficher les week-ends | live | live | — |

## V-01-devis-pivot

| Element | Reference | Ours | Reason / when |
|---|---|---|---|
| Measures | Montant à facturer, Montant hors taxes, Montant impayé, Poids d'expédition, Pourcentage d'acompte, Taux de change, Taxes, Total, Nombre | Montant hors taxes, Taxes, Total, Nombre | (c) the others are not in the database |
| Header group-by menu | Vendeur, Client, Date de la commande + custom group | Client, Statut, Date du devis : Mois / Année; custom group inert | (c) contract dimensions |
| Depth | any number of levels per axis | one level per axis (the op groups by one row and one column dimension) | (c) |
| Row / column / grand totals | client sums | three server calls (rows only, cols only, rows x cols); nothing summed in the browser | by design |
| Tout déplier icon, Télécharger le xlsx | 4-way arrows; download | our corner icon; download inert (no export op) | (d); (c) |
| Rows | months from juin 2024 | octobre 2026 only (invented data) | (a) |
| Cell padding | 8 px | 7.75 px so rows land on 37.5 px at 150 % as the reference (gate 1 within 1 px) | rounding |

## V-01-devis-graph

| Element | Reference | Ours | Reason / when |
|---|---|---|---|
| Bars | 60 customers, thin bars | 5 invented customers, wide bars (masked) | (a) |
| Bar colour | ~#1f77b4 from the screenshot | #1f77b4 (`--o-color-chart`) | cataloguer to confirm |
| Stacked / second group-by | stacks by a second dimension | one dimension (one group-by in the search); Empilé is kept as a toggle | (c) |
| Chart library | their own | Chart.js 4.6.1 (MIT), lazy chunk; no CSP violation (e2e) | — |

## V-01-devis-activity

| Element | Reference | Ours | Reason / when |
|---|---|---|---|
| Columns | nine types incl. Vente incitative de la commande, Demander une signature, Approuver | the company's six types (`activity_types.list`); columns share the width | (b) types tied to other products |
| Rows | records of the search with activities of anyone | the quotes carrying the person's own planned activities (`activities.mine`) | **missing API**: an op listing all planned activities of the records of a list query (c) |
| + Planifier une activité | record picker | inert in the replica build | open (small): picker over quotes.list then the chatter dialog |
| Column toggle (sliders) | live | inert in the replica build | open |
| Notice under the table | — | "Vos activités planifiées sur ces enregistrements." + facets not applied; "Plus de 80 activités …" when the op says total > 80 | (c) as above |
| No activity | empty table (header + Planifier) | replica build: the same empty table; pilot build: the empty state (no inert header) | by design |

## Gate 2 (after the 0057 wiring, 2026-11-18)

- Gate 2 V-01-devis-calendar: chrome 10.0 % (was 12.2), whole 6.8 % (was 7.9). The notice is gone (op (b) wired). Rest of the chrome: systray (V-01 list gaps), chevrons vs arrow glyphs (d), the reference's hover tooltip "Calendar" and mouse cursor over the switcher and its drag marker under the toolbar (a) capture state.
- Gate 2 V-01-devis-pivot: chrome 11.0 %, whole 14.7 % (unchanged: the gate state has no text search, so no notice was on screen). Main cause: systray, our Tout déplier icon (d), one month of invented data (a).
- Gate 2 V-01-devis-graph: chrome 8.7 %, whole 8.7 % (unchanged, same reason). Main cause: systray; bars of 5 invented customers vs 60 (masked, (a)).
- Gate 2 V-01-devis-activity: chrome 24.7 %, whole 22.7 % (unchanged by the V4 polish: bold drawn "+", filled two-bar sliders icon). Main cause: six company activity types against the reference's nine (three belong to products we drop, (b)), so every column moves (accepted by the Fable verdict).
