# Contacts — screen catalogue

Odoo 17.0 Enterprise (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (see README). Screens + metrics in
`replica/screens/contacts/` (git-ignored — they show names, phones, addresses). Shared chrome is in `00-global.md`.
**No company data here** (no partner names, phones, e-mails, addresses). ID prefix: **K-**. Main model `res.partner`.
Shorthand: `x,y WxH | size/weight/line-height | colour | bg | p | m | b | r`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b. No edits, no Nouveau, no row clicks in Configuration lists except one
country form (look only). Never clicked: Ajouter, any Actions / gear item, colour swatches, Planifier une activité,
Suivre, Envoyer un message / Note / WhatsApp, Voir dans Google Maps.

## INCIDENT / observation — map view writes coordinates

**Opening the *Carte* (map) view made Odoo geocode contacts and save their coordinates.** The view showed
"Localisation de nouvelles adresses …" and within ~5 s **16 contacts** got a new `write_date` (01:19:20–01:19:25 UTC
on 2026-11-18) and now have `partner_latitude` ≠ 0 (16 = 16). Left the view at once (activity view); count re-checked
twice afterwards: still 16, nothing else written. No contact was created, no business field changed (only the
geolocation fields + write date), no chatter line. **Not undone** (an undo is a second write). Same class as the
Inventaire *Réassort* observation: a view that writes by itself. **Rule for next runs: never open the Contacts map
view (or any `view_type=map`) in the real account.**

End-of-session check (search_count, incl. archived; created / written today): res.partner 589 · c0 · **w16** (above);
res.partner.category 7 · 0 · 0; res.partner.title 5 · 0 · 0; res.partner.industry 21 · 0 · 0; res.bank 1 (archived) ·
0 · 0; res.partner.bank 0; res.country 250 · 0 · 0.

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| K-00 | Top menus | navbar | documented | K-00-menu-configuration |
| K-01 | Contacts kanban (default) + search dropdown | Contacts › Contacts | documented (+metrics) | K-01-* |
| K-02 | Contacts list, optional cols, gear, selection bar + Actions | view switcher | documented (+metrics) | K-02-* |
| K-03 | Carte (map) view | view switcher | documented — **see INCIDENT (writes)** | K-03-map |
| K-04 | Activity view | view switcher | documented | K-04-activity |
| K-10 | Company form (Société): smart buttons, Plus menu, 4 tabs, gear, chatter | row | documented (+metrics) | K-10-* |
| K-11 | Person form (Particulier) | row | documented (+metrics) | K-11-* |
| K-20 | Étiquettes de contact list | Configuration › Étiquettes de contact | documented | K-20-etiquettes-list |
| K-21 | Civilités list | Configuration › Civilités | documented | K-21-civilites-list |
| K-22 | Secteurs d'activité list | Configuration › Secteurs d'activité | documented | K-22-secteurs-list |
| K-23 | Pays list + country form | Configuration › Localisation › Pays | documented | K-23-* |
| K-24 | États fédéraux list | Configuration › Localisation › États fédéraux | documented | K-24-etats-list |
| K-25 | Groupe de pays list | Configuration › Localisation › Groupe de pays | documented | K-25-groupes-pays-list |
| K-26 | Banques (empty) | Configuration › Comptes bancaires › Banques | documented | K-26-banques-empty |
| K-27 | Comptes bancaires (empty) | Configuration › Comptes bancaires › Comptes bancaires | documented | K-27-comptes-bancaires-empty |
| — | New contact form, child-contact dialog (*Ajouter*), tag / title / sector / state / group / bank forms, contact with a parent company, smart-button targets | — | **not opened**: brief = no edits; Ajouter opens a create dialog; config lists may be inline-editable (no row clicks) | — |
| — | Actions / gear items (Archiver, Dupliquer, Supprimer, Fusionner, Envoyer un email / SMS, Donner l'accès portal, Traiter les relances automatiques, Télécharger (vCard), Lignes de la fiche de paie, Privacy Lookup), Importer, Voir dans Google Maps | — | **not clicked** (writes / sends / downloads → trial or never) | — |
| — | Phone width | — | not captured (README screen limit) | — |

---

## K-00 Top menus — `K-00-menu-configuration.jpg`

Navbar: app name **Contacts** · **Contacts** (direct link, action 611) · **Configuration**. Configuration dropdown
(`#` = section header): Étiquettes de contact · Civilités · Secteurs d'activité · `#`Localisation · Pays · États
fédéraux · Groupe de pays · `#`Comptes bancaires · Banques · Comptes bancaires (items under a header are indented).

## K-01 Contacts kanban — `K-01-contacts-kanban.jpg` (+metrics), `K-01-search-dropdown.jpg`

Action 611, no default facet; views **Kanban** (default) · **List** · **Carte** · **Activity**; pager `1-80 / 584`
(active contacts). Grid 3 columns; card 400 wide, height grows with content (96 min):
- Left: image block 95×95 flush to the card's left/top/bottom edges (m −8 8 −8 −8): photo, or grey silhouette (person)
  / grey building (company), or a coloured letter tile for users (e.g. red "A").
- Right: **name** 15.4/500/23.1 `#111827`; then (when set) city / "city, country" line and e-mail line 13/400/19.5;
  bottom row: teal outline-less pill counters 10.5/400 `#017e84` (icons: invoice card = invoices count, $ = sales);
  activity clock bottom-right 24×19 teal.
- Search dropdown — Filtres: **Particuliers · Sociétés** | **Factures clients · Factures fournisseurs** | **Archivé** |
  Ajouter un filtre personnalisé. Regrouper par: **Vendeur · Société · Pays** | **Format EDI** | Ajouter un groupe
  personnalisé. Favoris: Enregistrer la recherche actuelle ▸.

## K-02 Contacts list — `K-02-contacts-list.jpg` (+metrics), `K-02-optional-columns.jpg`, `K-02-selection-bar.jpg`, `K-02-selection-actions-menu.jpg`

Columns (no ☆ column): ☐ 41 · **Nom** 526 (14/400, not bold) · Téléphone 123 · Email 248 · Vendeur 77 · Activités 66
(clock) · Ville 99 · Pays 52 · toggle 32. Row h 40.
Optional columns: ☑ Téléphone · ☐ Mobile · ☑ Email · ☑ Vendeur · ☑ Activités · ☑ Ville · ☐ État · ☑ Pays · ☐ N° TVA ·
☐ Format EDI · ☐ Étiquettes · + Ajouter un champ personnalisé.
Gear: Importer des enregistrements · Tout exporter · Connaissances · Feuille de calcul.
Selection bar (centred, replaces the search): "**1** sélectionné(s) ×" + **⚙ Actions ▾** only (no Imprimer). Actions:
Exporter · Archiver · Désarchiver · Dupliquer · Supprimer · Fusionner · Envoyer un email · Envoyer un SMS · Donner
l'accès portal · Traiter les relances automatiques · Télécharger (vCard). Nothing clicked.

## K-03 Carte (map) — `K-03-map.jpg`  ⚠ writes, see INCIDENT

Control panel without Nouveau. Left panel 213 wide: primary button **Voir dans Google Maps** + header "☰ CONTACTS"
(bold caps) + list of geolocated contact names (14/400, truncated with …). Map (Leaflet + Mapbox tiles, credit bottom
right "Leaflet | © Mapbox © OpenStreetMap Improve this map"), zoom + / − top-left, teal pin markers with red count
bubbles for clusters, top info band (light teal) "⟳ Localisation de nouvelles adresses …" while geocoding.

## K-04 Activity — `K-04-activity.jpg` (0.6)

Columns: Email · Appeler · Réunion · État financier · À faire · Rappel · Télécharger un document · Demander une
signature · Approuver; "+ Planifier une activité". Anatomy = G-20.

## K-10 Company form — `K-10-company-form-top.jpg` (+metrics), `K-10-company-plus-menu.jpg`, `K-10-company-tab-contacts-chatter.jpg`, `K-10-company-tab-ventes-achats.jpg`, `K-10-company-tab-comptabilite.jpg`, `K-10-company-tab-notes.jpg`

- **Control panel:** Nouveau · breadcrumb "Contacts / <name>" + gear · centre smart buttons (joined, 33 high):
  **Réunions** · **Opportunités** · **Ventes** · **Achats** (icon + label over count) · **Plus ▾** → Taux de livraisons
  dans les temps ("Pas encore de données") · Facturé (<amount> DH) · Factures fournisseurs · Grand livre des
  partenaires · Documents. Right: Knowledge icon · pager.
- **No header row / statusbar**; sheet starts at y 113.
- Top: radio **○ Particulier ◉ Société** (14/400 `#111827`, checked dot teal) · name = h1 input 33.6 (no visible
  border) · avatar box 90×90 top-right (camera ⊕ placeholder).
- Left group: **Adresse** composite (Rue… · Rue 2… · Ville · État · Code postal · Pays — inline inputs, grey
  placeholders) · **ICE**? (placeholder "par ex. BE0477472701").
- Right group: **Téléphone** · **Mobile** · **Email** · **Site web** ("par ex. https://www.odoo.com") · **Langue**? ·
  **Étiquettes** (placeholder 'par ex. "B2B", "VIP", "Conseil", ...').
- **Tabs:** **Contacts & Adresses** — grey **Ajouter** button + kanban of child contacts / addresses (cards 389×81:
  silhouette + address lines). **Ventes & Achats** — separators *VENTE* (Vendeur? · Conditions de paiement? · Mode de
  livraison?) | *ACHATS* (Acheteur · Conditions de paiement? · Rappel de réception? ☐); *POINT DE VENTE* (Code-barres?)
  | *INFORMATION FISCALE* (Position fiscale?); *DIVERS* (ID de la société? · Référence · Secteur d'activité · Politiques
  SLA?). **Comptabilité** — *COMPTES BANCAIRES* list (Numéro de compte · Banque · Envoyer de l'argent + Ajouter une
  ligne) | *FACTURATION ÉLECTRONIQUE* (Format); *ÉCRITURES COMPTABLES* (Compte client? · Compte fournisseur?).
  **Notes internes** — html field placeholder "Notes internes..." + separator *AVERTISSEMENT SUR LA FACTURE* with radio
  Aucun message / Avertissement / Message bloquant (shows the selected value only in read).
- **Gear (record):** Archiver · Dupliquer · Supprimer · Envoyer un SMS · Lignes de la fiche de paie · Privacy Lookup ·
  Donner l'accès portal · Traiter les relances automatiques · Télécharger (vCard).
- **Chatter** below: Envoyer un message · Note · WhatsApp · Activités | 🔍 📎 followers Suivre; first line "Contact
  créé".

## K-11 Person form — `K-11-person-form-top.jpg` (+metrics), `K-11-person-tab-notes.jpg`, `K-11-person-tab-contacts-chatter.jpg`

Same sheet as K-10 with **◉ Particulier**, plus:
- Under the name: company many2one, placeholder **"Nom de la société …"** (14/400, full width 888).
- Address label replaced by a **type select** (150 wide): Contact · Adresse de facturation · Adresse de livraison ·
  Adresse de relance · Other Address; address placeholders Rue… · Rue 2… · Ville · État · Code postal · Pays.
- Right group adds **Poste** ("par ex. Directeur Commercial") first and **Titre** ("par ex. Monsieur") after Site web.
- Name placeholder on an empty person: "par ex. Brandom Freeman".
- Same 4 tabs, same smart buttons; Contacts & Adresses shows only **Ajouter** when there are no children.

## K-20 … K-27 Configuration lists

All: Nouveau (except Pays) · title + gear · search · pager; **no view switcher** (list only). Not clicked into.
| ID | Title | Columns (width at 1280) | Records | Notes |
|---|---|---|---|---|
| K-20 | Étiquettes de contact | Nom d'affichage 782 · Couleur 425 | 7 | colour column = small square swatch (24×18 approx., coloured fill, 1px border; "no colour" = white with red diagonal) |
| K-21 | Civilités | Titre 603 · Abréviation 603 | 5 | |
| K-22 | Secteurs d'activité | Nom 200 · Nom complet 996 | 21 | long full names, horizontal scrollbar |
| K-23 | Pays | Nom du pays 861 · Code du pays 330 | 250 | **no Nouveau** |
| K-24 | États fédéraux | Nom de l'État 697 · Code de l'État 297 · Pays 198 | 1 748 | |
| K-25 | Groupe de pays | Nom 1206 | 6 | |
| K-26 | Banques | Nom · Code d'identification bancaire · Pays (402 each) | 0 active (1 archived) | empty state **"Créer une banque"** / "Les banques sont les institutions financières auprès desquelles vous et vos contacts avez vos comptes." (no sample rows, plain lines) |
| K-27 | Comptes bancaires | ⠿ handle · Numéro de compte · Banque · Titulaire de compte · Envoyer de l'argent (294 each) | 0 | empty state **"Créer un compte bancaire"** / "D'ici, vous pouvez gérer tous les comptes bancaires liés à vous et à vos contacts." |

**K-23 country form** (`K-23-pays-form.jpg`): breadcrumb "Pays / <country>", **no Nouveau, no gear, no chatter**; pager.
Left: Nom du pays (+ teal **FR** translation badge right) · Devise · Code du pays?; right: Code d'appel du pays ·
Libellé TVA? (+ FR badge) · Code postal requis ☑ · État requis ☐; flag image 90 wide top-right; below, label **États**
and an embedded list Nom de l'État · Code de l'État + Ajouter une ligne.
