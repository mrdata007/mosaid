# V-40 .. V-49 / I-86 .. I-104 — wholesale screens (GW1 + GW2): gaps

Reference: Odoo 20 trial (behaviour only, catalogue `ventes.md` V-40..V-49, `inventaire.md` I-86..I-104).
No Odoo 17 pixel reference exists for these screens: gate 2 does not apply to them; gate 3 baselines are ours.

| Ref | Reference has | We draw | Why |
|---|---|---|---|
| V-41 | Groupes de pays column, kanban view, ⠿ handle | Nom · Par défaut · Prix (HT/TTC) · Validité · Règles; list only | no country groups; list order = default first then name |
| V-42 | Imprimer button, "Daily Rates" smart button, Groupes de pays field | name, Liste par défaut, Prix saisis (mode), Valable du / jusqu'au; tab Règles | no price-list print, no currency rates |
| V-43 | Apply ○Remise ○**Surcharge** ●Prix fixe; Catégorie; Arrondir à / Ajouter; live example "100 × 0,9 = 90" | Remise and Prix fixe only; Produit (or every product), Unité, Quantité minimum, Validité | Verdict G1/G2: Surcharge, category and rounding left out; the example would compute a price in the browser (prices from server only): "Prix aujourd'hui" column of the rules tab shows the server's preview instead |
| V-45 | Liste de prix many2one + "→" link in Ventes & Achats | select + M- table "Prix du client" in tab Ventes & Achats | customer's own prices are Mosaid's |
| V-46 | Credit limit alert above the sheet (limit + total due with this document) | drawn (`.o-credit-alert`, measured colours) on open quotes and orders; + days late, + bounced not settled; without payments.view one sentence, no amount | GW2c, warn only (decision 9); the order form keeps it while open (Odoo hides it after confirming: V-50) |
| C-90 | Paramètres › Limite de crédit de vente + default limit | M- page Configuration › Alerte de crédit (orange %, PIN); no default limit | the warn % is Mosaid's; current % read through customers.exposure (me.company does not send it yet) |
| C-91 | tab Comptabilité: Total du compte client · DMP · Limite du partenaire (checkbox + amount) | Limite de crédit · Jours de retard max. (credit.manage, PIN) + M-V-31 credit card (bar, colour, bounced apart) | no DMP; no "last payments" list on the card (no op) |
| V-07 | Vendeur in tab Ventes & Achats | Vendeur (sales.manage), Zone + Note de visite (partners.edit) in a "Vendeur et tournée" block | zone / visit note are Mosaid's |
| V-03 | Vendeur in "Autres informations" | read-only Vendeur under the dates (Autres informations is a stub tab) | shown only when the server sends it |
| M-V-40 | — | Mes clients / Ma commande, phone width first, online only | the offline outbox is P2; a rep types no price (the proposal or a Rem.% within his limit) |
| V-48 | optional columns Variante · Délai · Marge · Marge (%) · Coût unitaire · Hors taxes / TTC | optional: Qté de conditionnements · Conditionnement (hidden) · Rem.% (shown on quotes, hidden on orders) | no margins on lines |
| V-49 | ○Remise globale ○Montant fixe; "Avantage total" in the totals | "Sur toutes les lignes de commande" only; no Avantage total | Verdict G1/G2: global and fixed-amount discounts left out; totals stay the server's |
| I-86 / I-87 | setting box on/off + "→ Unités et conditionnements" | not changed (Paramètres boxes stay as drawn) | always on; the lists are in Configuration › Unités de mesure |
| I-88 / I-89 | units list with Contient / Unité de référence; unit form with "Codes-barres des emballages" smart button | "Conditionnements": one row per item packaging (Produit · Conditionnement · Contient · Unité · Ventes · Achats · Codes-barres) | packaging = the item's unit conversion (plan G-4), not a unit-wide ratio |
| I-90 / I-98 | inline-editable barcode rows | read-only list; barcodes are written on the product (tab Vente) | items.save takes the item's whole list |
| I-101 | purchase lines unit limited to "for purchase" | helper ready (`lineUnitsFor('purchase')`), not wired | Achats lines belong to the Achats web lane |
| I-102 .. I-104 | receipt lines in product unit + packaging columns | not drawn | Inventaire lane |
| M- | orange mark under the proposal | `td[data-mark=warning]` on Prix unitaire / Rem.% with the proposal in the title | Mosaid's own |
