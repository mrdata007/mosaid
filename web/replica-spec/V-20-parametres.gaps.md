# V-20 Ventes › Configuration › Paramètres — gaps

Gate 2 (`npm run e2e:replica`, 2026-11-18, plan 4b Brief W): **V-20-parametres chrome 6.2 % / whole 3.8 %**
(under 8 %): systray (b), the sidebar's app icons are our grid placeholder (d, masked), search box text cursor (a).

Letters = accepted reasons of plan W-D4b §3. Rule used for the settings the database does not have (plan W-D4,
as every other screen): drawn inert with the catalogued state in the replica build, absent from the pilot build.

| Element | Reference | Ours | Reason |
|---|---|---|---|
| Verrouiller les ventes confirmées | checkbox (off in the reference account) | **live**: `company.set_lock_confirmed_orders` on Enregistrer, `me.company` read again; shown only with `company.edit` | — |
| Its description | not captured (below the fold) | "Ne plus modifier les commandes une fois confirmées" (Odoo 17's French help) | to check against the reference when the cataloguer scrolls there |
| Enregistrer / Ignorer | save / discard the page | the same for the live tick (a tick is a draft until Enregistrer); toast "Enregistré" | — |
| Every other box (Variantes, Unités de mesure, Remises, Listes de prix, Modèles de devis, Facture pro forma, Modes de livraison, connectors, Amazon, …) | live settings | stubs: inert, catalogued state (teal when on), replica build only | (c) no such setting in the database |
| Descriptions of the boxes below the fold | shown | only the five captured ones (Catalogue de produits) are drawn | (c) not captured; never invented |
| Sidebar (Paramètres généraux, CRM, Calendrier, …) | every installed app | the replica build draws the catalogued rows inert; the pilot build only "Ventes" | (b)/(c) not built |
| App icons in the sidebar | Odoo's icons | our grid placeholder | (d), masked in gate 2 |
| Search box "Rechercher..." | searches the settings | inert drawing, replica build only | (c) |
| Row gap 16, section end 49, "?" mark size, sidebar icon 20 / gap 12, line beside the text | — | read from the JPEG | `provisional` in `odoo-metrics.css`; cataloguer to measure |
| No company.edit (pilot) | — | a plain note "Aucun paramètre de cette page ne vous est ouvert." | the page needs `sales.manage`, the tick `company.edit` |
