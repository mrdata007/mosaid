# Comptabilité (Accounting) — screen catalogue

Odoo 17.0 Enterprise (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (window 1440×900 at 150 %
Windows scaling — see README). Screens + metrics in `replica/screens/comptabilite/` (git-ignored). Shared
chrome (navbar, control panel, search, pager, list/kanban/pivot/graph anatomy, form, chatter, dialogs) is in
`00-global.md`; this file lists only what is specific to Comptabilité. No company data here (no partner names,
amounts, numbers, bank details). ID prefix: **C-**.
Shorthand: `x,y WxH | size/weight/line-height | colour | bg | p | m | b | r`.

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| C-00 | Top menus (5 dropdowns) | navbar | documented | — |
| C-01 | Dashboard: 6 journal cards, card ⋮ menus, search, gear | Tableau de bord | documented (+metrics) | C-01-* |
| C-10 | Factures clients list: search, optional cols, selection bar/Actions/Imprimer, group by Statut, kanban | Clients › Factures clients | documented | C-10-* |
| C-11 | Customer invoice form: Brouillon, Non payées, Partiellement réglé, En paiement; 3 tabs; payment popover; Avoir dialog; gear | idem | documented (+3 metrics) | C-11-* |
| C-12 | New invoice form (discarded) | Nouveau | documented | C-12-new-invoice-form |
| C-13 | Notes de crédit list + posted credit note | Clients › Notes de crédit | documented (+metrics) | C-13-* |
| C-14 | Montants clients à régler | Clients › Montants à régler | documented | C-14-* |
| C-15 | Paiements list + payment form (Comptabilisé, Annulé) | Clients › Paiements | documented (+2 metrics) | C-15-* |
| C-16 | Rapports de relance list + follow-up form | Clients › Rapports de relance | documented (+metrics) | C-16-* |
| C-17 | Produits | Clients/Fournisseurs › Produits | partial (= Ventes V-10/V-11) | C-17-* |
| C-18 | Clients / Fournisseurs (partners) | Clients › Clients, Fournisseurs › Fournisseurs | partial (= Ventes V-07) | C-18-* |
| C-20 | Factures fournisseurs list | Fournisseurs › Factures | documented | C-20-* |
| C-21 | Vendor bill form (Brouillon only) | idem | documented (+metrics); other states not seen | C-21-* |
| C-22 | Montants fournisseurs à régler (empty) | Fournisseurs › Montants à régler | documented | C-22-* |
| C-23 | Remboursements (empty) | Fournisseurs › Remboursements | documented | C-23-* |
| C-24 | Paiements fournisseurs | Fournisseurs › Paiements | documented | C-24-* |
| C-25 | Notes de frais de l'employé (list) | Fournisseurs › Notes de frais | partial (forms → Notes de frais app) | C-25-* |
| C-26 | Comptes bancaires (empty) | Fournisseurs › Comptes bancaires | documented | C-26-* |
| C-30 | Pièces comptables list (+ empty) | Comptabilité › Pièces comptables | documented | C-30-* |
| C-31 | Journal entry form (Comptabilisé) | idem › row | documented (+metrics) | C-31-* |
| C-32 | Écritures comptables (journal items, left search panel) | Comptabilité › Écritures comptables | documented (+metrics) | C-32-* |
| C-33 | Transferts automatiques (empty) | Comptabilité › Transferts automatiques | documented | C-33-* |
| C-34 | Écritures analytiques | Comptabilité › Écritures analytiques | documented | C-34-* |
| C-35 | Immobilisations (empty) | Comptabilité › Immobilisations | documented | C-35-* |
| C-36 | Rapprocher = Écritures comptables à lettrer (grouped) | Comptabilité › Rapprocher | documented | C-36-* |
| C-37 | Dates de clôtures comptables dialog | Comptabilité › Dates de verrouillage | documented (closed) | C-37-* |
| C-38 | Rapprochement bancaire (Bank card) — empty; new inline line discarded | Dashboard › Bank | documented; widget / bank line form **not seen (no data)** | C-38-* |
| C-40…C-55 | 16 Analyse reports (shared anatomy + per-report filters/columns) | Analyse › … | documented (+metrics C-40) | C-40…C-55 |
| C-60 | Paramètres (Comptabilité block, all settings listed) | Configuration › Paramètres | documented | C-60-parametres |
| C-61…C-77 | Configuration lists (16) | Configuration › … | documented | C-61…C-77 |
| — | Ajouter un compte bancaire; Catégories de produits | Configuration | not opened (bank-sync wizard) / = Ventes V-25 | — |
| — | Vendor-bill PDF side-by-side viewer; posted/paid/cancelled bills; bank rec widget; Divers entries | — | **not seen**: no such data in this account | — |
| — | Config record forms; phone width | — | not opened (time / screen limit) | — |

---

## C-00 Top menus

Navbar sections: **Tableau de bord** (plain link, no dropdown) · **Clients** · **Fournisseurs** · **Comptabilité** ·
**Analyse** · **Configuration**. Dropdown anatomy = G-07 (`#` = section header, others = items; items under a
header are indented 32px).

| Menu | Items (exact order) |
|---|---|
| Clients | Factures clients · Notes de crédit · Montants à régler · Paiements · Rapports de relance · Produits · Clients |
| Fournisseurs | Factures fournisseurs · Remboursements · Montants à régler · Paiements · Notes de frais de l'employé · Comptes bancaires · Produits · Fournisseurs |
| Comptabilité | `#`Journaux · Pièces comptables · Écritures comptables · `#`Gestion · Transferts automatiques · Écritures analytiques · Immobilisations · `#`Actions · Rapprocher · Dates de verrouillage |
| Analyse | `#`Rapports de relevé · Bilan · Compte de résultat · Flux de trésorerie · Résumé général · Rapport de taxes · `#`Rapports d'audit · Grand livre · Balance générale · Rapport du journal · `#`Rapports de partenaires · Livre des tiers · Balance agée des clients · Balance agée des fournisseurs · `#`Gestion · Analyse des factures · Tableau d'amortissement · Charges constatées d'avance · Produits constatés d'avance · Rapports analytiques |
| Configuration | Paramètres · `#`Facturation · Conditions de paiement · Niveaux de relance · Incoterms · `#`Banques · Ajouter un compte bancaire · Modèles de réconciliation · Synchronisation en ligne · `#`Comptabilité · Plan comptable · Taxes · Journaux · Devises · Positions fiscales · Groupes de journaux · Unités fiscales · `#`Paiements · Fournisseurs de paiement · `#`Gestion · Modèles d'actif · Catégories de produits · `#`Comptabilité analytique · Modèles de distribution analytique · Comptes analytiques · Plans analytiques |

Note: recon.md listed "Incoterms, Banques, Devises…" — this is the exact list. There is no "Relances" item named
like that: it is **Rapports de relance** (Clients) + **Niveaux de relance** (Configuration).

---

## C-01 Tableau de bord de la comptabilité (journal dashboard) — `C-01-dashboard-top.jpg`, `C-01-dashboard-bottom.jpg`, `C-01-card-menu-customer-invoices.jpg` (+ metrics)

Default screen of the app (`account.journal` kanban, dashboard style). Control panel: no "Nouveau" button;
title **Tableau de bord de la comptabilité** (18px) + gear; search with facet **Favoris** (filter); pager
**1-6 / 6**; no view switcher.

Body: bg `#f9fafb`, p 8px; **2 columns** of cards, each 608 wide (x 16 and x 640), gap 16 both ways;
card white, 1px `#d8dadd` border, p 8px 16px, no radius; cards with a colour get a **3px left accent bar**
(`::after`, here `#9872e6` purple, colour index 11). Card height follows the tallest card in the row
(224 for row 1, ~220 for rows 2–3).

Card anatomy:
- Title (journal name, link) 16/500/24, rendered teal `#017e84` (link colour);
  top-right **⋮** toggle (37×39, no caret).
- Left column (~250px): primary button (14/500, white on `#714b67`, p 5px 10px, r 4px, h 32), then
  secondary links (teal 14/400) under it.
- Right column (x 286 in card 1): stat lines = teal link left + amount right-aligned (14/400 `#374151`),
  line height 21; a warning link in **`#9a6b01`** (ochre) for "Écarts dans la séquence".
- Bottom: chart strip 75 tall, bleeding to the card edges (m 16px -16px -8px).
  - Sales / purchase journals: **bar chart**, 6 buckets labelled **Dû · <past week> · Cette semaine ·
    <next week> · <week+2> · Pas dû** (12px grey labels, thin vertical separators). Bars light grey; the "Dû"
    bar in a light purple/pink when it has data.
  - Bank / cash journals: **line chart** (balance over time) — thin pale line with small circle points and a
    very light filled area beneath.

Cards (journal type → content):
| Card | Primary button | Links (left) | Stat lines (right) |
|---|---|---|---|
| Sales journal ("Customer Invoices") | **Nouvelle facture** | — | `N Factures à valider` · `N Factures impayées` · `N Factures en retard` · **Écarts dans la séquence** (ochre) — each with amount |
| Purchase journal ("Vendor Bills") | **Charger** (opens file picker — not clicked) | **Créer manuellement** | `N Factures à valider` + amount. Under the title: the journal's alias e-mail address (14/400 `#374151`) |
| Miscellaneous | **Nouvelle écriture** | — | — (no chart) |
| Bank | **Connecter la banque** (not clicked: online-bank sync wizard) | **Nouvelle transaction** · **Importer un fichier** (file picker, not clicked) | `Paiements` + amount; line chart |
| Cash | **Nouvelle transaction** | — | `Paiements` + amount; line chart |
| Point of Sale | **Nouvelle écriture** | — | — |

**Card ⋮ menu** (dropdown 401×300 below the toggle, right-aligned to card; r 4px, 1px `#d8dadd`, shadow
`0 4.8px 16px rgba(0,0,0,.1)`, p 8px 0). Three columns with column titles (15.4/500 `#111827`, m 10.5px 0)
and plain items (14/400, p 3px 5px); then a row of **12 colour swatches** (first = "no colour", red diagonal);
then footer row **★ Supprimer des favoris** (left) | **Configuration** (right), separated by a vertical rule.
| Journal | Vue / Voir | Nouveau | Analyse / Opérations |
|---|---|---|---|
| Customer Invoices | Factures clients · Notes de crédit · Correspondance des paiements | Facture · Note de crédit · Charger des factures | Analyse: Analyse des factures · Balance agée des clients · Rapports de relance |
| Vendor Bills | Factures fournisseurs · Remboursement · Correspondance des paiements | Facture fournisseur · Remboursement | Analyse: Analyse des factures · Balance agée des fournisseurs |
| Miscellaneous / Point of Sale | Pièces comptables · Écritures à vérifier | Pièce comptable | Opérations: Comptabiliser toutes les écritures (not clicked) |
| Bank | **Voir**: Transactions · Relevés · Paiements | Nouvelle transaction · Importer un fichier · Paiement client · Paiement fournisseur | Lettrage · Rapport de réconciliation |
| Cash | Voir: Transactions · Caisses · Paiements | Paiement client · Paiement fournisseur | Lettrage · Rapport de réconciliation |

Search dropdown: **Filtres**: Favoris · — · Vente · Achats · Liquidités · Divers · — · Archivé · — · Ajouter un
filtre personnalisé. **Regrouper par**: only "Ajouter un groupe personnalisé" (fields of account.journal: Actif,
Alias, Code, Compte bancaire, Compte d'attente, Compte de profit, Compte des pertes, Devise, Type, Séquence…).
Gear menu: Connaissances · Feuille de calcul (insert-into actions).

---

## C-10 Factures clients — list — `C-10-factures-clients-list.jpg`, `C-10-selection-bar.jpg`, `C-10-selection-actions-menu.jpg`, `C-10-group-by-statut.jpg`, `C-10-group-statut-expanded-draft-rows.jpg`, `C-10-factures-clients-kanban.jpg`

Path: Clients › Factures clients (`account.move`, action 230). Control panel: **Nouveau** (primary) · **Charger**
(secondary, file picker — not clicked) · title **Factures clients** + gear. No default facet. Pager `1-80 / N`.
Views: **List · Kanban · Activity** (no pivot/graph/calendar here).

Columns (width at 1280, default set): ☐ 41 · **Numéro** 92 (14/700 ellipsis) · **Client** 293 (flex) ·
**Date de facturation** 144 · **Date d'échéance** 126 · **Activités** 63 · **Hors taxes** 122 (right) ·
**Total** 122 (right, 700) · **Paiement** 132 · **Statut** 100 · optional toggle 32. Row h 40.
- Due date column uses the "remaining days" widget: empty when paid; **red `il y a N jours`** when overdue;
  future dates as plain date. In draft rows the raw date shows (red when past).
- Numéro text turns **red** (`text-danger`) on overdue rows; draft rows are **teal** (whole row decoration-info,
  incl. amounts); an un-numbered draft shows `/`.
- **Paiement** badges (pill 12/500, r 999): `En paiement` and `Partiellement réglé` = warning `#e99d00` (white
  text) · `Non payées` = danger `#d44c59` · (`Payé` = success green; none in this account — every paid customer
  invoice is still "En paiement" because bank lines are not reconciled).
- **Statut** badges: `Brouillon` = info `#17a2b8` · `Comptabilisé` = success `#28a745` · (`Annulé` grey — none
  in customer invoices here).
- Footer: sums under **Hors taxes** and **Total**.

Search — **Filtres**: Mes factures — Brouillon · Comptabilisé · Annulé — À vérifier — Impayé · Payé · Reversed
(sic, untranslated) · Retard — Date de facturation ▸ · Date d'échéance ▸ — Ajouter un filtre personnalisé.
**Regrouper par**: Vendeur · Statut · Équipe commerciale · Date de facturation ▸ · Date d'échéance ▸ · custom
group select. **Favoris**: Enregistrer la recherche actuelle.

Optional columns: ☑ Date de facturation · ☐ Date comptable · ☑ Date d'échéance · ☐ Document d'origine ·
☐ Référence · ☐ Vendeur · ☐ Équipe commerciale · ☑ Activités · ☑ Hors taxes · ☐ Taxe · ☑ Total ·
☐ Total en devises · ☐ Montant dû · ☐ Devise de la facture · ☐ À vérifier · ☑ Paiement ·
☐ Facturation électronique · ☐ Niveau de blocage EDI · ☐ Message d'erreur Edi · ☑ Statut — Ajouter un champ
personnalisé.

Selection mode (1 row ticked): the search bar is replaced by a row of buttons: **`1 sélectionné(s)` ×** (teal
outline pill, light teal bg) · **Enregistrer un paiement** · **🖨 Imprimer** · **⚙ Actions** (all secondary
grey). Imprimer ▸ Factures clients · Factures originales · Factures sans paiement · Feuilles de temps.
Actions ▸ ⤒ Exporter · ⧉ Dupliquer · 🗑 Supprimer · Extourner · Comptabiliser les écritures · Enregistrer un
paiement · Envoyer & imprimer · Envoyer des factures pour numérisation (nothing clicked).

Grouped by Statut: groups `Brouillon (N)` / `Comptabilisé (N)` with ▸ caret, group rows show sums under Hors
taxes/Total; grand total row at bottom; columns re-flow (Client narrower).

Kanban (grouped when a group-by facet is on): column 320 wide (group col 352 incl. p 0 16px), header title
16.8/500 + **+** quick-create at right. Card 320×84: **partner** 14/700 (wraps), top-right **🕒 date** 14/700,
amount 14/400 below, status badge bottom-right 10.5px (Comptabilisé: white on `#28a745`, p 2.6px 8.6px;
Brouillon: outline grey).

---

## C-11 Customer invoice form (`account.move`, out_invoice) — `C-11-*.jpg`, `C-12-new-invoice-form.jpg` (+ metrics: `C-11-invoice-draft`, `C-11-invoice-posted-in-payment`, `C-11-invoice-partial`)

Breadcrumb `Factures clients / <name>` (draft: "Facture brouillon <number>"), gear, **smart button in the
control panel centre**: **Bons de commande 1** (pencil-paper icon, 154×33). Right: **bookmark icon** + pager
`n / 80`.

Statusbar (h 32, m-bottom 8): left buttons; right status arrows **Brouillon › Comptabilisé** (current = teal
outline `#017e84`, bg `#e6f2f3`; others grey `#e7e9ed`). Annulé appears only when cancelled.

| State | Buttons (primary = *) | Ribbon | Notes |
|---|---|---|---|
| Brouillon | *Confirmer · Aperçu · Annuler · *Numériser le document | — | fields editable; Journal required ro |
| Brouillon, new ("Nouveau", discarded) | *Confirmer · Aperçu | — | title shows **Brouillon** (33.6px); Client input focused; Date d'échéance defaults today; save/discard icons (cloud / ↺) next to breadcrumb gear |
| Comptabilisé – Non payées | *Envoyer & Imprimer · *Enregistrer un paiement · Aperçu · Avoir · Remettre en brouillon | — | Montant dû field; big "Montant dû:" under totals |
| Comptabilisé – Partiellement réglé | same as Non payées | **PARTIEL** (green band, 17.5px) | info alert above sheet: "Vous avez **factures ouvertes** pour ce client. Vous pouvez les allouer pour marquer cette facture comme payée." (bg `#d1ecf1`, text `#0e616e`, 2.67px left border) |
| Comptabilisé – En paiement | *Envoyer & Imprimer · Aperçu · Avoir · Remettre en brouillon | **EN PAIEMENT** (14px) | payment line in totals: ⓘ *Payé le <date>* + amount; **Montant dû: 0,00** |

Sheet (white, 1px `#d8dadd`, r 4, p 24): subtitle **Facture client** (14/500 `#111827`), name 33.6/500.
Two columns of fields (label col 166px, values at x 207 / 815; right group from x 649):
| Label | Widget | Draft | Posted |
|---|---|---|---|
| Client | res_partner_many2one (name + address block + " – ICE") | editable (needed to confirm) | ro, teal link |
| Adresse de livraison ? | many2one | editable | ro link |
| Arrêter la presente facture à la somme de | char (custom: amount in words) | editable | editable |
| N° Commande | text (custom) | editable | editable |
| Bon Livraison N° : | text (custom) | editable | editable |
| Date de facturation | date | editable | ro |
| Référence du paiement ? | char | editable | editable |
| Date d'échéance | date + "ou" + Conditions de paiement (many2one, grey placeholder) | editable | editable |
| Date de livraison | date | hidden when empty | ro |
| Journal | many2one | required ro | required ro |
| Montant dû | monetary | — | ro (unpaid states) |

Notebook tabs: **Lignes de facture** · **Écritures comptables** · **Autres informations**.
- Lignes de facture (editable list): ⠿ handle 33 · **Produit** 236 (teal) · **Libellé** 86 · **Unité** 56
  (custom) · **Compte** 273 · **Distribution analytique** 170 · **Quantité** 93 · **UdM** 53 · **Prix** 93 ·
  **Hors taxes** 106 · opt-toggle 33 · 🗑 per row. Optional: ☐ Date de début · ☐ Date de fin · ☐ Rem.% ·
  ☐ Toutes taxes comprises (no Taxes column in this database's view). Section rows **bold**, note rows
  *italic*, both spanning. Links under rows: **Ajouter une ligne · Ajouter une section · Ajouter une note**
  (draft only). Totals block bottom-right (border-top 1px): `Montant hors taxes:` (value 700) · `TVA 20%:` ·
  `Total:` (18.2/700, rule above) · (payment lines) · `Montant dû:` (18.2/500).
- Écritures comptables: **Compte** 292 · **Libellé** 124 · **Distribution analytique** 170 · **Débit** 106 ·
  **Crédit** 106 · **Grilles de taxes** 233 (grey tag pills `+TAUX NORMAL DE 20% (…)`) · an action column with
  teal link **📅 Arrêté des comptes** on income lines · opt-toggle. Footer sums Débit/Crédit.
- Autres informations: `#FACTURE`: Référence client (char) · Vendeur (many2one avatar user) · Équipe commerciale
  (many2one) · Compte bancaire destinataire ? (many2one) · Date de livraison (date). `#COMPTABILITÉ`: Incoterm ?
  · Emplacement associé à l'incoterm (char) · Position fiscale ? · Publication automatique ? (selection,
  required, "Non") · À vérifier ? (checkbox).

Payment info popover (click ⓘ on a payment line): 282×158, header **Infos de la pièce comptable** (bg
`#f0f0f0`); rows Montant : · Mémo : · Date : · Journal : (13px, bold labels); buttons **Annuler le lettrage**
(primary, not clicked) · **Vue** (secondary, right).

Record gear menu: Imprimer ▸ · Dupliquer · Supprimer · Générer un lien de paiement · Partager · Transformer en
facture/note de crédit.
Chatter: Envoyer un message · Note · WhatsApp · Activités | 🔍 · 📎 count · 👤 followers count · Suivre /
Abonné(e). Tracking lines e.g. "Non payées → En paiement (Statut du paiement)". Anatomy = G-22.

**Avoir dialog** (`C-11-dialog-avoir.jpg`, opened and closed with ×, nothing created): title **Avoir**; fields
Motif affiché sur l'avoir (char, focused, teal underline) · Journal ? (many2one) · Date d'extourne (date, today).
Footer: **Extourner** (primary) · **Extourner et créer une facture** · **Ignorer**. Dialog 978 wide (x 151).

Not opened: Enregistrer un paiement (rule), Envoyer & Imprimer (sends), Aperçu (portal, J12), Remettre en
brouillon / Confirmer / Numériser le document (write), Annuler le lettrage.

---

## C-13 Notes de crédit — list + form — `C-13-notes-de-credit-list.jpg`, `C-13-credit-note-posted.jpg` (+ metrics `C-13-credit-note-posted`)

Clients › Notes de crédit (action 231). Same list, search and optional columns as C-10; amounts **negative**
(`-1 234,56 DH`). Only 2 records here (1 Comptabilisé/Non payées, 1 Brouillon — draft row teal, number red when
due date past).
Form = invoice form (C-11) with: subtitle **Note de crédit client**; breadcrumb "<number> (Extourne de :
<invoice>)"; buttons *Envoyer & Imprimer · *Enregistrer un paiement · Aperçu · Remettre en brouillon (**no
Avoir**); info alert "Vous avez **débits en circulation** pour ce client. Vous pouvez les allouer pour marquer
cette note de crédit comme payée."; no smart button.

## C-14 Montants clients à régler — `C-14-montants-clients-a-regler.jpg`

Clients › Montants à régler (action 1165, `account.move.line` list, no Nouveau button, no view switcher —
list only). Title **Montants clients à régler** + gear. Columns: ☐ · **Date de facturation** 177 · **Date
d'échéance** 139 · **Pièce comptable** 155 (teal link) · **Partenaire** 128 · **Référence** 212 · **Libellé**
76 · **Montant de la remise** 192 · **Résiduel** 127 (right) · opt 32. Footer: "—" under Montant de la remise,
sum under Résiduel.
Filtres: Ventes · Achats — Date de facturation ▸ · Date d'échéance ▸ — En retard — custom. Regrouper par:
Devise · Partenaire · Journal · Date de facturation ▸ · Date d'échéance ▸. Optional: ☐ Date · ☐ Date d'échéance
de la facture · ☐ Date de remise · ☐ Journal · ☑ Partenaire · ☑ Libellé · ☑ Montant de la remise · ☐ Résiduel en
devise. (Fournisseurs › Montants à régler = same screen, action 1166, "Montants fournisseurs à régler".)

## C-15 Paiements — list + form — `C-15-paiements-list.jpg`, `C-15-paiements-group-statut.jpg`, `C-15-payment-cancelled.jpg`, `C-15-payment-posted.jpg` (+ metrics `C-15-payment-cancelled`, `C-15-payment-posted`)

Clients › Paiements (action 207, `account.payment`). Control panel: **Nouveau** only. Default facet **Paiements
clients**. Views: **List · Kanban · Graphique · Activity**. Columns: ☐ 41 · **Date** 92 · **Numéro** 130 ·
**Journal** 67 · **Mode de paiement** 141 · **Client** 543 (flex) · **Montant** 121 (right) · **Statut** 100
(badge: Comptabilisé green `#28a745`; Annulé grey; Brouillon info) · opt 32.
Filtres: Paiements clients · Paiements fournisseurs · Transferts internes — Brouillon · Comptabilisé · Envoyé —
Aucun rapprochement bancaire · Lettré — Date de règlement ▸ — custom. Regrouper par: Clients/Fournisseurs ·
Journal · Lignes de mode de paiement · Statut · Date de règlement ▸. Optional: ☐ Montant en devise · ☐ Devise
du paiement · ☐ Activités. Grouped by Statut: Annulé (2) · Comptabilisé (N).

Payment form (no notebook, short sheet 331 tall):
- Smart buttons (joined group, centre of control panel): **≡ 1 Facture** | **≡ Pièce comptable** (posted) —
  only **Pièce comptable** when cancelled.
- Buttons: posted = Remettre en brouillon · Marquer comme envoyé (both secondary, no primary);
  cancelled = Remettre en brouillon. Statusbar: Brouillon › Comptabilisé (+ › Annulé when cancelled).
- Title = payment number (33.6/500), no subtitle line.
- Left group (labels ~129px, values x 170): Virement interne (checkbox, ro) · Type de paiement (radio
  **Envoyer / Recevoir**, required ro) · Client (many2one, ro teal link) · Montant (monetary, ro) · Date (date,
  required ro) · Mémo (char, editable).
- Right group (x 649, values x 798–815): Journal (many2one, required ro, teal) · Mode de paiement ? (many2one,
  required ro) · Compte bancaire de la société (many2one, editable — posted only).
- Chatter below (G-22).

## C-16 Rapports de relance (follow-up) — list + form — `C-16-relance-list.jpg`, `C-16-relance-form-top.jpg`, `C-16-relance-form-bottom.jpg` (+ metrics `C-16-relance-form`)

Clients › Rapports de relance (action 608, `res.partner` follow-up view). No Nouveau, no view switcher. Default
facet **Factures en retard**. Columns: ☐ · **Nom** 323 · **Responsable** 89 · **Rappels** 90 (Automatique /
Manuel) · **Statut de la relance** 154 (badge: **Avec factures en retard** warning `#e99d00` dark text;
other values: Dans les délais / Aucune action requise — not seen) · **Prochain rappel** 109 (date, red when
past; remaining-days text) · **Niveau de relance** 123 (e.g. "15 jours") · **Montant dû** 122 · **Total en
retard** 122 · **Activités** 63 · opt 32.
Filtres: Assigné à moi — Automatique · Manuel — Factures en retard · Nécessite une action — custom.
Regrouper par: Vendeur · Pays. Optional: ☐ Vendeur · ☑ Prochain rappel.

Form: smart buttons **👤 Client** | **✎ Factures N**; buttons **Relance** · **Lettrer** (secondary; not
clicked — Relance sends/prints the reminder, Lettrer opens reconciliation); at right of the statusbar the
current level as one teal-outlined button (**15 jours**). Orange ribbon **AVEC FACTURES EN RETARD** (black
text). Title = partner name + trust dot. Fields: Rappels (radio Automatique/Manuel) · Responsable ? (many2one)
· Prochain rappel ? (date). Embedded list of open items with its own pager `1-40 / N`: Date · Référence (teal)
· Date d'échéance (red if past, sorted ^) · Origine · Date prévue · Exclure des suivis (toggle switch) ·
Montant résiduel; striped rows. Under it, right: **Montant dû:** / **Total en retard:** (bold amounts).
Chatter below (OdooBot log lines such as "no follow-up contact e-mail" warnings appear here).

## C-17 Produits (Clients / Fournisseurs) — `C-17-produits-list.jpg`

Clients › Produits (action 252): product list with default facet **Peut être vendu**; views List · Kanban ·
Activity. Columns: ☐ · **Référence interne** 153 · **Nom** 562 · **Prix de vente** 120 · **Taxes à la vente**
173 (grey tag "TVA 20% VENTES") · **Taxes fournisseur** 173 (tag "TVA 20% ACHATS") · opt. Pager "1-80 /
10000+". Product form = Ventes V-11. Fournisseurs › Produits (action 253) = same with facet "Peut être acheté".

## C-18 Clients / Fournisseurs (partners) — `C-18-fournisseurs-kanban.jpg`

Clients › Clients (action 260): partner kanban, default facet **Factures clients** (customers with invoices);
views Kanban · List. Fournisseurs › Fournisseurs (action 261): same, facet **Factures fournisseurs**. Card =
Ventes V-07 (avatar/company icon left, name bold, city, e-mail, small bill-count icon teal, activity clock
bottom-right).

---

## C-20 Factures fournisseurs — list — `C-20-factures-fournisseurs-list.jpg`

Fournisseurs › Factures fournisseurs (action 232). Same anatomy as C-10. Control panel **Nouveau** · **Charger**
(file picker, not clicked). Only **17 records, all Brouillon** (teal rows, number `BILL/YYYY/MM/NNNN` or `/`),
amounts negative (signed). Columns: ☐ 41 · Numéro 139 · **Fournisseur** 213 · Date de facturation 155 ·
Date d'échéance 134 (red when past) · **Référence** 90 · Activités 68 · Hors taxes 111 · Total 111 · Paiement 86
· Statut 84 · opt 32.
Filtres: as C-10 plus **Date comptable ▸**. Regrouper par: Vendeur · Statut · Équipe commerciale · Date de
facturation ▸ · Date d'échéance ▸. Optional: ☑ Date de facturation · ☐ Date comptable · ☑ Date d'échéance ·
☐ Document d'origine · ☐ Référence du paiement · ☑ Référence · ☑ Activités · ☑ Hors taxes · ☐ Taxe · ☑ Total ·
☐ Total en devises · ☐ Montant dû · ☐ Devise de facturation · ☐ À vérifier · ☑ Paiement · ☑ Statut.

## C-21 Vendor bill form (in_invoice) — `C-21-vendor-bill-draft-top.jpg`, `C-21-vendor-bill-lines.jpg` (+ metrics `C-21-vendor-bill-draft`)

Only state seen: **Brouillon** (no posted, paid or cancelled vendor bill exists in this account).
- Smart button **✎ Achats 1** (link to the purchase order) — present on all 17.
- Buttons: ***Confirmer** · **Annuler** (no Aperçu, no Numériser).
- Subtitle **Facture fournisseur**; title = number (or "Brouillon").
- Left: Fournisseur (res_partner_many2one + address) · Référence de la facture (char) · **Saisie automatique ?**
  (many2one, placeholder "Sélectionnez un bon de commande ou une ancienne facture") · Arrêter la presente
  facture à la somme de · N° Commande · Bon Livraison N° : (custom).
- Right: Date de facturation (date) · **Date comptable** (date, required) · Référence du paiement ? · **Compte
  bancaire destinataire ?** (many2one) · Date d'échéance + ou + Conditions de paiement · Journal (required).
- Tabs: Lignes de facture (Produit 246 · Libellé 104 · Unité 56 · Compte 246 · Distribution analytique 170 ·
  Quantité 93 · UdM 53 · Prix 93 · Hors taxes 106; libellé prefixed with the PO number "P0xxxx: …") ·
  Écritures comptables · Autres informations (`#COMPTABILITÉ` only: Incoterm ? · Emplacement associé à
  l'incoterm · Position fiscale ? · Publication automatique ? (req) · À vérifier ?).
- **PDF / attachment side-by-side viewer: not present** — none of the 17 vendor bills has an attachment (chatter
  📎 shows no count on any of them), so Odoo shows the plain full-width form. The viewer (attachment preview
  on the right half, form on the left) could not be documented; uploading was not allowed.

## C-22 Montants fournisseurs à régler — empty state — `C-22-montants-fournisseurs-empty.jpg`

Same screen as C-14 (action 1166); empty: faded sample rows behind + helper: illustration (smiling document on a
purple circle, ~110px), title **Montants à régler** (20.1/700 `#111827`), text "Il semble que vous n'ayez pas de
factures fournisseurs à payer." (16.1/400). Helper block 443 wide centred (x 418).

## C-23 Remboursements (vendor refunds) — empty — `C-23-remboursements-empty.jpg`

Action 233; Nouveau · Charger; views List · Kanban · Activity. Empty helper: **Créer une note de crédit
fournisseur** / "Notez que la façon la plus simple de créer une note de crédit fournisseur est de le faire
directement à partir de la facture fournisseur." Sample rows behind (REF0001…, Statut badges faded).

## C-24 Paiements fournisseurs — `C-24-paiements-fournisseurs-list.jpg`

Action 208 = C-15 list with facet **Paiements fournisseurs**, column **Fournisseur** instead of Client; amounts
negative; 3 posted records. Form = C-15 (Type de paiement "Envoyer").

## C-25 Notes de frais de l'employé — `C-25-notes-de-frais-list.jpg`

Action 833 (`hr.expense.sheet` reports). Nouveau · **Charger** (primary-coloured here); views List · Kanban ·
Tableau croisé dynamique · Graphique. Columns: ☐ · **Employé** 214 (avatar 20px + name) · **Rapport de note de
frais** 414 · Activités 90 · Total 147 · **Statut** 137 (badges: À soumettre = info, Fait = green) · **Statut
du paiement** 204 (Payé = green) · opt. Records/forms → Notes de frais app file (not repeated here).

## C-26 Comptes bancaires (partner bank accounts) — empty — `C-26-comptes-bancaires-empty.jpg`

Action 996 (`res.partner.bank`). Nouveau. Columns: ☐ · ⠿ handle 33 · Numéro de compte · Banque · Titulaire de
compte · Envoyer de l'argent (each 294). Empty helper "Créer un nouveau compte bancaire" (title only).

---

## C-30 Pièces comptables (journal entries) — list — `C-30-pieces-comptables-list.jpg`, `C-30-pieces-comptables-empty-divers.jpg`

Comptabilité › Pièces comptables (action 229). Nouveau; default facet **Comptabilisé**; views List · Kanban ·
Activity. Columns: ☐ 41 · Date 98 · Numéro 140 · Partenaire 487 · Référence 96 · Journal 131 · Total 131 ·
Statut 107 · opt.
Filtres: Non comptabilisé · Comptabilisé — Extourné — À vérifier — Vente · Achats · Banque · Espèces · Divers —
Date ▸ · Date de facturation ▸ — custom. Regrouper par: Partenaire · Journal · Statut · Date ▸ · Date de
facturation ▸. Optional: ☐ Date de facturation · ☑ Partenaire · ☑ Référence · ☐ À vérifier · ☐ Activités.
Empty (Comptabilisé + Divers): helper **Créer une pièce comptable** / "Une pièce comptable consiste en plusieurs
écritures comptables, dont chacune est soit une transaction au débit ou au crédit."

## C-31 Journal entry form (entry) — `C-31-journal-entry-top-autres-info.jpg`, `C-31-journal-entry-lines.jpg` (+ metrics `C-31-journal-entry-posted`)

State seen: Comptabilisé (payment move in Bank journal). No miscellaneous (Divers) entries exist; no draft entry
seen (drafts = invoices/bills only).
Buttons **Écriture d'extourne** · **Remettre en brouillon** (secondary only). Smart group **≡ 1 paiement** |
**≡ Imputations réconciliées**. Title = number; breadcrumb "<number> (<ref>)". Left: Référence (char) + the 3
custom text fields; right: Date comptable (req ro) · Journal (req ro). Tabs **Écritures comptables** (Compte 212
· Partenaire 197 · Libellé 257 · Distribution analytique 170 · Débit 106 · Crédit 106 · Grilles de taxes 152;
footer sums) · **Autres informations** (Publication automatique ? · À vérifier ? | Position fiscale ?).
(Method note: a coordinate click focused the "Bon Livraison N°" text field here; Odoo flagged the form dirty;
it was discarded with the ↺ button — nothing saved.)

## C-32 Écritures comptables (journal items) — `C-32-ecritures-comptables-list.jpg` (+ metrics)

Action 228 (`account.move.line`). No Nouveau. Facet **Comptabilisé**. Views **List · Tableau croisé dynamique ·
Graphique · Kanban**. **Left search panel** (220 wide, white, right border): **Tous** (active, bg `#e6f2f3`,
500) then account-group codes **▸3 ▸4 ▸5 ▸6 ▸7** (expandable). Columns (110 each): Date 92 · Pièce comptable
(teal link) · Compte · Partenaire · Libellé · Débit · Crédit · **Lettrage #** (coloured pill, 13px, r 800 — e.g.
`111`, `P121` for partial; or a small grey button **FAIRE CORRESPONDRE** on unmatched bank lines) ·
Distribution analytique · opt. Horizontal scrollbar.
Filtres: Non comptabilisé · Comptabilisé — À vérifier — Non lettré — Vente · Achats · Banque · Espèces · Divers —
Dette fournisseur · Créance · Les comptes du compte de résultat — Date ▸ · Date de facturation ▸ — custom.
Regrouper par: Pièce comptable · Compte · Partenaire · Journal · Date ▸ · Date de facturation ▸ · Taxes ·
Grilles de taxes · Lettrage #. Optional (20+): ☐ Date de facturation · ☐ Journal · ☑ Partenaire · ☐ Référence ·
☐ Produit · ☑ Libellé · ☐ Date de début · ☐ Date de fin · ☐ Taxes · ☐ Grilles de taxes · ☐ Date de remise ·
☐ Montant de la remise · ☐ Taxe d'origine · ☐ Date d'échéance · ☐ Solde · ☑ Lettrage # · ☐ Résiduel ·
☐ Résiduel en devise …

## C-33 Transferts automatiques — `C-33-transferts-automatiques-empty.jpg`

Action 569. Nouveau. Columns Nom 209 · Date de début 377 · Date d'arrêt 327 · Fréquence 294. Empty: only faded
sample rows (REF0001… Annuel / Trimestriel / Mensuel), **no helper text**.

## C-34 Écritures analytiques — `C-34-ecritures-analytiques-list.jpg`

Action 132. Nouveau; views **List · Kanban · Graphique · Tableau croisé dynamique · Grille** (5). Columns: Date
262 · Description 269 · **Default** 194 (analytic plan column, named after the plan) · **Projets** 186 · Montant
296 (footer sum). 2 records.

## C-35 Immobilisations — empty — `C-35-immobilisations-empty.jpg`

Action 596. Nouveau; List · Kanban · Activity. Columns: Nom de l'immobilisation 228 · Date d'acquisition 174 ·
Valeur d'origine 155 · Mode 189 · Valeur comptable 170 · Valeur amortissable 172 · Statut 92. Empty helper
"Créez une nouvelle immobilisation." (title only), faded sample rows with statuses En cours / Annulé /
Brouillon / En attente.

## C-36 Rapprocher → "Écritures comptables à lettrer" — `C-36-rapprocher-a-lettrer.jpg`

Comptabilité › Rapprocher (action 1070) opens a **grouped journal-items list**, not the bank widget. Control
panel: big primary button **Lettrage automatique** (2 lines, 128×53) · title **Écritures comptables à lettrer**
(ellipsis) + gear. Facets: **Non lettré** (filter) · **Compte > Partenaire** (group, nested). No view switcher.
Group rows 43 tall: name 14/500 `#111827` + count, and an inline teal link-button **Lettrage automatique** on
every group (14/500 `#017e84`, p 5px 10px); sums Débit / Crédit / Résiduel on the group row. Sub-groups indented
(caret at x 48). Columns: ☐ 59 · Date 92 · Pièce comptable 192 · Libellé 192 · Débit 104 · Crédit 104 ·
Lettrage # 192 · Résiduel 104 · Distribution analytique 192 · opt. Nothing reconciled/clicked.

## C-37 Dates de verrouillage — dialog — `C-37-dialog-dates-cloture.jpg`

Opens as a modal over the current screen (980×371 at x 150, y 102): title **Dates de clôtures comptables**. Two
columns, each with an uppercase separator (13/700) and an italic grey hint:
- **CLÔTURE DE LA GESTION COMPTABLE QUOTIDIENNE.** — *Protégez certaines pièces comptables spécifiques* —
  Date de clôture des pièces comptables ? (date, placeholder "Choisissez une date pour verrouiller.") · Date de
  verrouillage de la TVA ? (date).
- **CLÔTURE DE PÉRIODE COMPTABLE** — *Protégez toutes les pièces comptables* — Date de clôture pour tous les
  utilisateurs ? (date).
Footer: **Sauvegarder** (primary) · **Annuler**. Closed with ×, nothing saved.

## C-38 Bank journal → Rapprochement bancaire (bank statement lines) — `C-38-rapprochement-bancaire-empty.jpg`, `C-38-bank-lines-list-empty.jpg`, `C-38-bank-line-new-inline-row.jpg`

Dashboard › Bank card title → **Rapprochement bancaire** (`account.bank.statement.line`), breadcrumb
"Tableau de bord de la comptabilité / Rapprochement bancaire". Facet **Journal | Bank** (facet with grey label
part "Journal" + value). Views **Kanban · List**. **No bank statement line exists** in this account (Bank and
Cash), so the reconciliation widget (left list of lines / right matching panel) could not be seen.
Empty state: illustration + **Rien à faire ici !** / "Aucune transaction correspondant à vos filtres n'a été
trouvée." / teal link **Retour à Tableau de bord de la comptabilité**.
List columns: ☐ · Date 92 · Libellé 227 · Partenaire 227 · Montant 104 · Solde courant 104 · Relevé 227 · ID
227 · opt. **Nouveau** in list = inline editable row (Date pre-filled today and selected, Libellé, Partenaire
many2one ▾, currency "DH", Montant 0,00, Solde courant 0,00 DH) with control-panel buttons **Enregistrer** ·
**Ignorer** — discarded with Ignorer, nothing saved. The bank-line form / statement form: **not seen** (no data).

---

## C-40 … C-55 Analyse (reports)

All "Rapports de relevé / d'audit / de partenaires" are Odoo **accounting reports** (one shared anatomy,
metrics `C-40-report-bilan.metrics.json`): control panel left **PDF** (primary) · **XLSX** · **▾** (menu:
Enregistrer) + report title (ellipsis); then filter buttons (grey `#e7e9ed`, icon + label, wrap on 2 rows); a
full-width info alert "Il y a **pièces non comptabilisées** avant ou au cours de cette période." (centred);
grey page with a white centred "paper" (800 wide for statements, full width for ledgers); header cell with the
period, column headers; rows 12.8px: level-0 grey band bold uppercase, level-1/2 bold, level-3 normal indented;
every other amount column shaded light grey; ▸ carets on expandable lines; amounts are clickable (not clicked).
Nothing exported or printed.

Shared filter dropdowns (seen on Bilan / CPC):
- Date (balance-type): Aujourd'hui · Fin du mois dernier · Fin du dernier trimestre · Fin du dernier exercice
  fiscal · À la date du [date] · Appliquer. Period-type: Ce mois · Ce trimestre · Cet exercice fiscal · Le mois
  dernier · Le dernier trimestre · Dernier exercice fiscal · Du [ ] au [ ] · Appliquer.
- Journaux : Tous les journaux → checklist of journals (Bank · Cash · Cash Basis Taxes · Customer Invoices ·
  Exchange Difference · Inventory Valuation · Miscellaneous Operations · Point of Sale · Vendor Bills).
- Groupage analytique par → Comptes · Plans. Filtre analytique (ledgers) → analytic account picker.
- Options : Pièces comptabilisées uniquement → Inclure les entrées brouillon · Inclure des simulations
  analytiques · Tout déplier · Masquer les lignes à 0.
- Rapport: <variant> → e.g. Compte de résultat · Compte de Produits et Charges (CPC) (MA).
- Units: En .DH · En DH · En KDH · En MDH. Comparaison (period comparison panel — opened empty in JS, not
  documented further).

| ID | Report | Filter buttons (after PDF/XLSX/▾) | Columns / body |
|---|---|---|---|
| C-40 `C-40-bilan.jpg` | Bilan | À la date du · Comparaison · Journaux · Groupage analytique par · Options · Rapport: Bilan (MA) · En .DH | À la date du: Brut · Amort - Prov · Net; ACTIF / ACTIF IMMOBILISÉ / Immobilisations… (Moroccan layout) |
| C-41 `C-41-compte-de-resultat-cpc.jpg` | Compte de résultat | <année> · Comparaison · Journaux · Groupage analytique · Options · Rapport: CPC (MA) · En .DH | Opérations · Opér. des exerc. précéd. · Totaux; EXPLOITATION / I - PRODUITS D'EXPLOITATION … TOTAL I |
| C-42 `C-42-flux-de-tresorerie.jpg` | Flux de trésorerie | <mois> · Journaux · Options (3) · En .DH | Balance; Trésorerie et équivalents, solde initial (▸) · Augmentation de la trésorerie… · activités d'exploitation / d'investissement / de financement |
| C-43 `C-43-resume-general.jpg` | Résumé général | <année> · Comparaison · Options · En .DH | Balance; sections Espèces · **Rentabilité** · **Bilan** (section titles teal) |
| C-44 `C-44-rapport-de-taxes.jpg` | Rapport de taxes | extra button **Écriture de clôture** (not clicked) · <mois> · Comparaison · Options · Rapport: Déclaration de la TVA (MA) · En .DH | Base · Taxe s/ Base · Prorata (%) · Taxe Due/Déd.; numbered lines "10 - …", pencil icon on manual lines; audit sub-table (Taxes appliquées / Grilles de taxes impactées) |
| C-45 `C-45-grand-livre.jpg` | Grand livre | **search box** · <mois> · Journaux · Filtre analytique · Options · En .DH | Date · Communication · Partenaire · Débit · Crédit · Balance; one ▸ line per account; Total; negative balances red |
| C-46 `C-46-balance-generale.jpg` | Balance générale | search · <mois> · Comparaison · Journaux · Filtre analytique · Options · En .DH | Solde initial (Débit/Crédit) · <mois> (Débit/Crédit) · Solde final (Débit/Crédit); ⋮ menu per account line; zero amounts greyed |
| C-47 `C-47-rapport-du-journal.jpg` | Rapport du journal | <année> · Journaux · Options · En .DH | full width; one grey band per journal "Customer Invoices (INV)" ▸; expanded: Nom (teal) · Compte · Libellé · Débit · Crédit · Solde; "Solde de départ" line; tag "Écritures comptables" |
| C-48 `C-48-livre-des-tiers.jpg` | Livre des tiers | search · <année> · Compte : Partenaires commerciaux · Partenaires · Options · En .DH | JRNL · Compte · Date d'échéance · Nombre équivalent · Débit · Crédit · Balance · Date de facturation; one ▸ line per partner |
| C-49 `C-49-balance-agee-clients.jpg` | Balance âgée des clients | À la date du · Compte : Client · Partenaires · Options : · En .DH | Compte · Date Prévue · À la Date · 1-30 · 31-60 · 61-90 · 91-120 · Plus de 120 jours · Total · Date de facturation (sortable ⇅ headers); horizontal scroll |
| C-50 `C-50-balance-agee-fournisseurs-empty.jpg` | Balance âgée des fournisseurs | same with Compte : Fournisseur | empty: only header + "Balance agée des fournisseurs" line |
| C-51 `C-51-analyse-des-factures-graph.jpg` | Analyse des factures (`account.invoice.report`) | standard search; facets **Facturé** · **Clients** | views **Graphique** (default, line chart "Total hors taxes" by month) · **Tableau croisé dynamique**; toolbar Mesures ▾ · Insérer dans feuille de calcul · bar/line/pie · stacked · cumulative · sort (G-19 anatomy) |
| C-52 `C-52-tableau-amortissement-empty.jpg` | Tableau d'amortissement | <mois> · Options · En .DH | empty: **Aucune donnée à afficher !** / "Il n'y a aucun donnée à afficher pour les filtres donnés." |
| C-53 / C-54 `C-53-…`, `C-54-…` | Charges / Produits constatés d'avance | extra button **Générer une écriture ▾** (not clicked) · search · <mois> · Comparaison · Journaux · Filtre analytique · Options · En .DH | empty (same helper as C-52) |
| C-55 `C-55-rapports-analytiques-pivot.jpg` | Rapports analytiques (`account.analytic.line`) | standard search | views **Tableau croisé dynamique** (default) · List · Kanban · Graphique · Grille; pivot "Total / juin 2023 / Montant" (G-18) |

---

## C-60 Paramètres (Comptabilité block) — `C-60-parametres.jpg`

Settings anatomy = G-24 (left app list, Comptabilité active; control panel **Enregistrer** · **Ignorer**;
nothing toggled). Section bands (grey full-width, 16/500) and settings in this exact order (☑ on / ☐ off /
· value field):
**Localisation fiscale**: · Localisation fiscale ? (Package "MA Maroc", button **⟳ Recharger**) —
**Import comptable**: · Configuration initiale ("→ Réviser manuellement (soldes de fin d'année)", "→ Importer
(pour l'historique complet)") — **Taxes**: · Taxes par défaut · Périodicité de la déclaration de revenus ·
Méthode d'arrondi · ☐ TaxCloud · ☐ AvaTax · ☐ Vente à distance intracommunautaire UE · ☐ Comptabilité de
trésorerie · Pays d'imposition — **Devises**: · Devise principale — **Factures clients**: · Options d'envoi
par défaut · ☑ Envoi postal · ☑ Adresses du client · ☑ Avertissements · ☐ Arrondi des paiements en espèces ·
☐ Intrastat · Incoterm par défaut · ☐ Reçu sur vente · ☑ Conditions générales par défaut · ☐ Limite de crédit
de vente · ☑ Montant total de la facture en toutes lettres — **Paiements clients**: ☑ Paiement des factures en
ligne · ☐ Paiements par lot · ☐ Prélèvement SEPA (SDD) · ☐ Codes QR — **Factures fournisseurs**: ☐ Reçu
d'achat · ☐ Prédire le produit sur la facture fournisseur — **Paiements fournisseurs**: ☐ Chèques · ☐ Virement
SEPA (SCT) — **Numérisation**: ☑ Numérisation des documents (sub: Factures fournisseurs · Factures clients) ·
☑ Ligne de facturation unique par taxe — **Comptes par défaut**: Enregistrer les transactions bancaires et les
paiements dans : · Enregistrer les écritures à reporter dans : · Comptes de remise séparés sur les factures ·
Enregistrer les remises dans : — **Valorisation de stock**: Propriétés générales du compte · ☐ Comptabilité
automatique — **Banque et liquidités**: ☑ Importation de CSV, XLS et XLSX · ☐ Import QIF · ☑ Import OFX ·
☑ Import CAMT — **Périodes fiscales**: Exercice fiscal · Date de basculement comptable · ☐ Exercices fiscaux ·
☑ Rapports dynamiques — **Analytique**: ☑ Comptabilité analytique · ☐ Gestion du budget · ☐ Analyse des
marges — **Analyse**: ☐ Ajouter les totaux en-dessous des sections — **Comptabilité Storno**: ☐ Comptabilité
Storno — **Mode Fiduciaires**: Encodage rapide.

## C-61 … C-77 Configuration lists (all: Nouveau + title + gear, standard search; nothing opened for edit)

| ID | Screen | Views | Columns (exact) | Notes |
|---|---|---|---|---|
| C-61 | Conditions de paiement | List · Kanban | ⠿ · Conditions de paiement | 11 rows; Nouveau has a ▾ split ("Activer le menu déroulant") |
| C-62 | Niveaux de relance | List · Kanban | Description · Retard d'échéance (right) · Envoyer un email · Envoyer un message SMS · Envoyer une lettre · Automatique (checkboxes, teal when on) · Activité | 1 level ("15 jours", 15) |
| C-63 | Incoterms | List | Code · Nom | 11 rows (EXW … DDP, French names uppercase) |
| — | Ajouter un compte bancaire | — | — | **not opened**: launches the online bank-sync / bank-account wizard (third-party institution picker) |
| C-64 | Modèles de réconciliation | List | ⠿ · Nom · Type · Validation automatique (checkbox) | 2 rows (Invoices/Bills Perfect Match / Partial Match) |
| C-65 | Synchronisation en ligne | List | Nom · Statut · Type de fournisseur · Dernière actualisation | no Nouveau; empty helper "Synchronisation en ligne / Pour créer une synchronisation avec votre institution bancaire, veuillez cliquer sur **ajouter un compte bancaire**." |
| C-66 | Plan comptable | List · Kanban | Code · Nom du compte · Type · Autoriser le lettrage (toggle) · **Vue** (teal button per row) | buttons Nouveau · **Importer**; facet **Compte actif**; **left search panel** (Tous · ▸1…▸9 account classes); pager 1-80 / 629 |
| C-67 | Taxes | List · Kanban | ⠿ · Nom de la taxe · Description · Type de taxe · Portée de la taxe · Libellé sur les factures · Actif (toggle; inactive rows greyed) | facet **Vente ou Achats** |
| C-68 | Journaux | List · Kanban | ⠿ · Nom du journal · Type · Groupes de journaux · Code · Compte par défaut | 9 journals |
| C-69 | Devises | List · Kanban | Devise · Symbole · Nom · Dernière mise à jour · Unité par MAD · Actif (toggle) | 169 rows, MAD active only |
| C-70 | Positions fiscales | List · Kanban | ⠿ · Position fiscale | empty: "Créer une nouvelle position fiscale" |
| C-71 | Groupes de journaux | List | ⠿ · Groupe de journaux · Journaux exclus | empty: "Créer un groupe de journaux / Les groupes de journaux sont utilisés dans les rapports pour afficher ensemble les données pertinentes." |
| C-72 | Unités fiscales | List | Nom · Pays | empty, no helper text |
| C-73 | Fournisseurs de paiement | Kanban · List | cards: logo left, name bold, small "TEST"/state tag, **Installer** button (primary, bottom-right), coloured left edge | 16 providers; same as Ventes V-26; Installer not clicked |
| C-74 | Modèles d'actif | List · Kanban | Nom de l'immobilisation · Compte d'immobilisations · Compte de dépréciation · Mode · Nombre d'amortissements · Durée de la période | empty: "Créez un nouveau modèle d'immobilisations." |
| — | Catégories de produits | — | — | same screen as Ventes V-25 (not repeated) |
| C-75 | Modèles de distribution analytique | List | Préfixe des comptes · Partenaire · Produit · Distribution analytique | empty, no helper |
| C-76 | Comptes analytiques | List · Kanban | Nom · Référence · Client · Plan · Débit · Crédit · Solde | 5 rows |
| C-77 | Plans analytiques | List | ⠿ · Nom · Applicabilité par défaut · Couleur (swatch) | 2 plans (Default, Projets) |

---

## Supplier documents for AI training (count only)

- Vendor bills: **17**, all draft, **0 attachments** (chatter 📎 empty on every one; checked one by one).
  Each is linked to 1 purchase order (smart button "Achats 1").
- Lead's figure (from Documents): 299 attachments are Odoo-generated customer-invoice PDFs; 5 expense receipts.
  Purchase-order attachments were not counted here (4 000+ RFQs; belongs to the Achats pass).

## Not opened / not seen (and why)

- Vendor bill **side-by-side PDF viewer**: no bill has an attachment; uploading not allowed.
- Posted / paid / cancelled **vendor bills**, **Payé** customer invoice, **Annulé** invoice: none exist.
- **Bank reconciliation widget** and **bank statement line / statement forms**: no statement lines exist.
- **Divers** (miscellaneous) journal entry, draft journal entry: none exist.
- Buttons never clicked (write/send/print/import): Confirmer, Valider, Enregistrer un paiement, Envoyer &
  Imprimer, Aperçu (portal → J12), Remettre en brouillon, Écriture d'extourne, Numériser le document, Charger
  (file picker), Importer un fichier, Connecter la banque, Ajouter un compte bancaire, Lettrage automatique,
  Lettrer, Relance, Annuler le lettrage, FAIRE CORRESPONDRE, Comptabiliser toutes les écritures, Écriture de
  clôture, Générer une écriture, PDF/XLSX exports, Installer, Recharger, Importer (plan comptable).
- Wizards opened and closed (nothing written): Avoir (C-11), Dates de clôtures comptables (C-37).
- Record forms of config items (payment term, follow-up level, tax, journal, account, currency, analytic
  account/plan): not opened (time) — second pass.
- Phone width: same limitation as Ventes (README).

## Wholesale pass — credit limit (TRIAL `mosaid-test-2`, Odoo **20.0+e**, 2026-11-18)

Setting ticked in the trial: Comptabilité › **Limite de crédit de vente**. Screens in `replica/screens/comptabilite/`.

| ID | Screen / state | Status | Screens |
|---|---|---|---|
| C-90 | Paramètres › Comptabilité: ☑ **Limite de crédit de vente** "Déclencher des alertes lors de la création de factures et de commandes clients pour des partenaires dont le total des créances dépasse une limite. Définir une valeur supérieure à 0,0 pour activer la vérification du plafond de crédit" + sub-field **Limite de crédit par défaut** [0,00 DH] | documented | C-90-parametres-limite-credit |
| C-91 | Client form › tab Comptabilité › section **LIMITES DE CRÉDIT**: Total du compte client (?) 0,00 DH · Délai moyen de paiement (DMP) (?) 0,00 · **Limite du partenaire** (?) ☑ + amount (1 000,00 DH). Tooltip: "Définir une valeur supérieure à 0,0 pour activer la vérification du plafond de crédit" | documented | C-91-client-limite-credit-partenaire |

Behaviour (see ventes.md V-46 / V-50): over-limit quote shows an orange warning only; Confirmer is not blocked and no
permission is asked. Mosaid's "Bloquée — crédit / Débloquer (PIN)" strip therefore has no Odoo screen to copy (M- screen).
Invoice-side warning not opened (no invoice created).
Measurements: section title `.o_horizontal_separator` 13/700/19.5 #495057 m 24px 0 16px, underline sh 0 1px 0 #e6e6e6;
label 14/500 #212529 (145 wide); checkbox 14×14 bg/border #017e84 r 3.5px; amount field 384 wide 14/400.
