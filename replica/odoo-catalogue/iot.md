# IoT — screen catalogue

Odoo 17.0+e (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (see README). Screens in
`replica/screens/iot/` (git-ignored). Shared chrome: `00-global.md`. **No company data here.** ID prefix: **IO-**.
Models: `iot.box`, `iot.device`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b + README + brief extras (no connect / scan). Views by URL only.
**Never clicked / opened:** **Connecter** (opens the IoT-box pairing wizard with a token), the menu **Effacer les
périphériques sélectionnés › Reports › Reset Linked Printers** (a server action that acts on click — not opened).

## Incidents: none

**Counts** (`search_count`; all incl. archived · created today · written today), before → after:

| Model | Before | After |
|---|---|---|
| iot.box | 0 · 0 · 0 | 0 · 0 · 0 |
| iot.device | 0 · 0 · 0 | 0 · 0 · 0 |

**Empty app:** no box, no device.

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| IO-00 | Top menus | navbar | documented | — |
| IO-01 | IoT Box kanban (empty) | IoT Box | documented | IO-01-iot-box-kanban-empty |
| IO-10 | Périphériques kanban (empty, grouped facet) | Périphériques | documented | IO-10-peripheriques-kanban-empty |
| — | Reset Linked Printers | Effacer les périphériques sélectionnés › Reports | not opened (server action) | — |
| — | Connect wizard, box / device forms | — | not opened (pairing; no record exists) | — |
| — | List views | switcher | not captured (empty) | — |

---

## IO-00 Menus

Navbar: **IoT** (blue wifi logo) · **IoT Box** (direct) · **Périphériques** (direct) · **Effacer les périphériques
sélectionnés ▾** (header *Reports* › Reset Linked Printers).

## IO-01 IoT Box — `IO-01-iot-box-kanban-empty.jpg`

Control panel: primary **Connecter** (in place of Nouveau) · title "IoT Box" + gear; views Kanban\* · List. Empty (no sample
data): smiling-document illustration, **Aucune IoT Box trouvée !** / "Cliquez sur connecter pour ajouter une IoT Box."
**Search** — Filtres: Ajouter un filtre personnalisé only. Regrouper par: custom group select (10 fields).

## IO-10 Périphériques — `IO-10-peripheriques-kanban-empty.jpg`

No create button; title "Périphériques" + gear; default facet **⧉ IoT Box** (group-by, teal icon); views Kanban\* · List.
Empty grouped kanban = plain grey page (no helper text, no columns).
**Search** — Filtres: Ajouter un filtre personnalisé. Regrouper par: Type de périphérique · IoT Box · Connexion | custom
group select (15 fields).
