# Code-barres — screen catalogue

Odoo 17.0+e (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (see README). Screens + metrics in
`replica/screens/code-barres/` (git-ignored — they show warehouse names and counts). Shared chrome: `00-global.md`.
**No company data here.** ID prefix: **CB-**. Models: `stock.picking.type`, `stock.picking`, `stock.quant`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b + README + brief extra (no scanning action that could validate / count).
**No key was pressed** on these pages (the barcode client listens to keyboard input as a scanner).
**Never clicked:** *Toucher pour scanner* (camera scanner), **Ajustements d'inventaire** (opens the barcode inventory
count, which edits quant counts), the ‹ back chevron, operation-type cards (open the barcode picking list → a picking
opens the scanning/validation screen), gear items.

## Incidents: none

**Counts** (`search_count`; all · created today · written today), before → after:

| Model | Before | After |
|---|---|---|
| stock.picking | 5549 · 0 · 0 | 5549 · 0 · 0 |
| stock.quant | 14 · 0 · 0 | 14 · 0 · 0 |
| stock.move | 19477 · 0 · 0 | 19477 · 0 · 0 |
| stock.move.line | — | 16153 · 0 · 0 |

## Checklist

| ID | Screen / state | Path | Status | Screens (+metrics) |
|---|---|---|---|---|
| CB-00 | Top menus | — | documented — **no navbar at all** (full-screen client action) | — |
| CB-01 | Main menu "Scan du code-barres" | Code-barres | documented (+metrics) | CB-01-main-menu |
| CB-10 | Opérations kanban (operation types) | main menu › Opérations | documented (+metrics) | CB-10-operations-kanban |
| — | Barcode picking list / picking scan screen | card | not opened: leads to the validate screen | — |
| — | Ajustements d'inventaire (barcode count) | main menu | not opened: counting screen | — |
| — | Barcode settings | Inventaire › Paramètres › Code-barres | not in this app's menus (lives in Inventaire settings, see inventaire.md) | — |

---

## CB-01 Main menu — `CB-01-main-menu.jpg` (+metrics)

- **No navbar, no control panel.** Page background: light lilac/grey gradient with soft diagonal shapes; a centred
  white column 550 wide (r 4, p 24 16) slightly above the top edge.
- Title **Scan du code-barres** (33.6/500 `#111827`) with a teal **‹** back chevron on the left.
- Scan picture 200×94: black barcode bars with a red laser line, a translucent plum box with 📷 and "Toucher pour
  scanner" (12/500 white).
- Bullet hints (16.8/400, key words bold): "Scanner un(e) **type d'opération** pour créer un nouveau transfert." ·
  "Scanner un(e) **emplacement** pour créer un nouveau transfert depuis cet emplacement." · "Scanner un(e)
  **document** pour l'ouvrir." · "Scanner un(e) **produit** pour montrer son emplacement et sa quantité."
- Hairline, then two big primary buttons 243×95 (20/500 white on `#714b67`, r 4): **Opérations** · **Ajustements
  d'inventaire (0)**.

## CB-10 Opérations — `CB-10-operations-kanban.jpg` (+metrics)

Still no navbar. Control panel 59 high: breadcrumb "Code-barres / **Opérations**" + gear (Connaissances · Feuille de
calcul), search, pager `1-11 / 11`; no Nouveau, no view switcher. Cards 405×97 (3 per row, m 4 8, p 8, b `#d8dadd`):
operation type name 15.4/500 (Réceptions · Transferts internes · Livraisons · Retours · Manufacturing · Commandes du
PdV…), warehouse name in caps below, then "N À traiter" (muted 76 %). Cards with a colour get a light tint of it as
background (e.g. red 20 %) plus a coloured left border; uncoloured cards are white. Search: Filtres *Archivé* ·
custom; Regrouper par **Type d'opération** · **Entrepôt** · custom.
