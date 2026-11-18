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

## V8 additions (2026-11-18): Facturation, Mosaid's own boxes (below the reference's fold, gate 2 unchanged: 6.2 % / 3.8 %)

| Box | Ours | Missing op (exact contract, audit V8-6 … V8-10) |
|---|---|---|
| Prix TTC | read-only, `me.company.pricesIncludeVat`, disabled tick + "Ne se change pas encore depuis cette page." | `company.set_prices_include_vat` (company.edit · stepUp n · `_once` n · write). Input `{ on: boolean }`; output `Ok`. Calls `app.set_company_prices_include_vat`; changes only documents made afterwards |
| Facturation en service | read-only, `me.company.invoicingLive`, same note | `company.set_invoicing_live` (owner, checked in the DB: `forbidden_role` · stepUp **y** · `_once` n · write). Input `{ on: boolean }`; output `Ok`; errors `mentions_unverified`, `forbidden_role`. **$ REVIEW STOP** (starts legal numbering) |
| Taux de TVA | text from `vat.rates` (active rates, highest first, label with its rate) | `vat.save_rate` (company.edit · stepUp n · `_once` n: upsert on rate · write). Input `{ rateBp: int 0–10000, label: string \| null, active: boolean }`; output `IdAnswer`. No delete (`active = false`) |
| Format des numéros de facture | not drawn | read: `me.company` output + `invoiceNumberFormat: string` and `isOwner: boolean` (shop true as today). Write: `company.set_invoice_number_format` (owner · stepUp **y** · `_once` n · write). Input `{ format }` (tokens `{kind_prefix}`, `{year}`, `{number:0000}`); errors `invalid_event`, locked once invoices exist (`tg_invoice_format_lock`). **$ REVIEW STOP** |

Who sees them: every person who can open the page (sales.manage); the lock tick still needs company.edit. Without
company.edit the page now shows Facturation (read-only) instead of the note "Aucun paramètre de cette page ne vous
est ouvert.".
