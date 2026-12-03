# Emil review of every app screen — 2026-12-01

Ali asked for every app screen to be audited after the login and app-shell work (#231, #240). This file is the
findings list for the lead to route. Nothing here is fixed in #240 except what that PR's own table lists.

## How it was done
- **Screens:** all 243 actions of the 19 apps in `APPS` (`web/src/apps/registry.ts`), opened in the built app with
  the mocked API (`e2e/mock-api.ts` `defaultOps`, every permission, invented data). 45 are not real screens:
  43 Comptabilité `replicaOnly` stubs (hidden in pilot/prod by design) and 2 CRM aliases to Ventes. 1 timed out
  (`chantiers/terrain`). **197 screens judged.**
- **Shots:** desktop 1280×800 and phone 375×812 (light, FR) for every screen; dark desktop and Arabic phone for each
  app's first screen. 522 PNGs, kept outside the repo in
  `C:\dev\moussaid-wt\login-redesign-2-scratch\shots\audit\` (`<app>__<screen>__<variant>.png`).
- **Automatic checks per screen:** sideways scroll at 375, untranslated keys on screen, console/page errors, broken
  images, controls under 32 px, smallest form-field font on the phone.
- **Visual review:** 8 read-only critic agents (one per app group), Emil Kowalski's design-engineering rules plus
  the product rules (one primary action, neutral surfaces, 44 px targets, RTL, no raw codes).
- **Code sweep:** hover, press, focus, motion and font-size rules across `web/src`.
- **Caveat:** the shared mock does not answer about 40 list/report ops (CRM, Projet, Marchés, Chantiers,
  Pointage, Employés, Fabrication, Inventaire overview and others), so those screens show their load-error
  state. Their data and table layout could not be judged; re-shoot with seeded fixtures before signing them off.

Owner tags (from the lead, 2026-12-01): **G1** `views/list/**` · **G2** forms, shared date/file inputs ·
**FW1** invoice form, posting, button emphasis · **FW2** blocking errors and next steps, Accueil cash, OCR,
Vérification · **FW3** phone pointage/chantier, offline, tap targets, floating assistant button, header and trial
banner height · **FW4** shell header labels, H1 per view, field error aria, chip contrast ·
**#238** search bar and kanban (open) · **—** unowned.

## 1. Cross-cutting (fix once, fixes many screens)

| # | Sev | Finding | Screens | Suggested fix | Owner |
|---|---|---|---|---|---|
| X1 | Major | **Form fields are 14 px on the phone** (13 px on one screen): iPhone Safari zooms into every field and does not zoom back. `--o-font-size: 14px` (`styles/odoo-metrics.css:7`) is inherited by inputs; the phone override only raises `--mo-font-size` (15 px), which fields do not use. Measured on 110 phone screens. | every screen with a field | `@media (pointer: coarse) { input, select, textarea { font-size: max(16px, 1em); } }` in `styles/base.css` | — |
| X2 | Major | **Error state**: a plain solid crimson square where the icon should be (looks broken, hard on dark), often 2–3 error blocks on one page. The sentence comes from the HTTP status (`views/states/states.tsx:45`): the mock's 404 for unanswered ops gives "Cet enregistrement n'existe pas ou n'est plus disponible." on lists, which is mostly a mock effect — but any real 404 on a list load would show the same wrong sentence, and the generic one ("Mosaid n'a pas pu faire cela…") never says what failed. | every error state; worst on `inventaire/apercu` (3 blocks), `comptabilite/rapprocher` (twice), `paie/mois` | a real alert icon in a soft tone; one error per page; for list/report loads say what failed ("Impossible de charger la liste. Réessayez."); keep "n'existe pas" for a single record | FW2 |
| X3 | Minor | **Placeholder screens open by direct URL** (corrected after the lead's check): 53 "Aucun enregistrement trouvé / Cet écran arrive bientôt" stubs. They are **not in the menu of the live/pilot build** (their menu nodes are `replicaOnly`, shown only with `VITE_REPLICA=1`); the audit opened them by URL. Unlike the Comptabilité stubs (`replicaOnly` on the action too, so a URL redirects home), their actions are not marked, so an old bookmark or a typed URL still opens the stub. Not a menu issue for users. | ventes: equipes, config-equipes, modes-expedition, etiquettes, attributs, categories-produits, analyse-produits (no title) · inventaire: fabrications, vieillissement, performance, parametres, types-operations, strategies, categories-produits, attributs, conditionnements, modes-expedition · achats: parametres, listes-prix, attributs, categories-produits · fabrication: deconstruction, nomenclatures, analyse, parametres · crm: equipes, parametres · projet: parametres, types-activites, plans-activite · documents: actions, partages, modeles · contacts: etiquettes, civilites, secteurs, pays, etats, groupes-pays, banques, comptes-bancaires · employes: departements, config-departements, organigramme, contrats, lieux, raisons-depart, postes, types-emploi, horaires, plans, badges · marches: attachements | mark their actions `replicaOnly` too (as `COMPTA_STUBS` does), so a URL redirects home | — |
| X4 | Major | **Wide tables cut at 375 with no scroll cue**; key columns (number, client, amount, status) off-screen or cut mid-word; rows starting with "Brouillon" cannot be told apart. | comptabilite: factures, avoirs, paiements, factures-fournisseurs, remboursements, paiements-fournisseurs, portefeuille · achats: bons, receptions, demandes, variantes · fabrication: variantes · inventaire: variantes, stock, receptions, livraisons · ventes: variantes · documents: pieces, espaces, etiquettes · parametres: appareils | card rows at 375 (title, party, amount, status) or a sticky first column + edge fade | G1 |
| X5 | Major | **Floating assistant button covers content** on the phone: last row's status pill or amount, chart controls ("12 mois" on Accueil), form fields, a link card. | most phone lists and forms; e.g. comptabilite/factures, factures-hors-delai, tableau-de-bord, ventes/commandes, a-facturer, factures, accueil, inbox/boite, employes/nouveau | bottom padding on scroll content ≥ button height + 16 px, or keep the button off the content column | FW3 |
| X6 | Major | **Controls under 44 px on the phone**: list-row checkboxes ~14 px (236 counts), filter rows in Inbox (~24 px), Marchés reco chips (~24 px) and tabs (~28 px), pager and view-switch (~40×32), gear/"…" glyphs, Paramètres radios, Mes connexions IA language tabs (~38 px). | lists everywhere; inbox/boite; marches/recommandes, analyse; parametres/nouvel-utilisateur, mes-connexions-ia | 44 px hit area (padding, not visual size) | FW3 (G1 for row checkboxes) |
| X7 | Major | **Filter chips overlap the search placeholder** and get cut at the field edge ("Date de la commande : 365 dernier" printed over "Rechercher…"). | ventes: analyse-ventes, analyse-vendeurs, analyse-clients · achats/analyse · crm/prevision · projet/mes-taches · employes/photo-manquante | wrap chips to their own row, or one "2 filtres" chip; hide the placeholder when chips exist | #238 (views/search) |
| X8 | Minor | **Title row has no hierarchy**: the indigo "Nouveau" sits glued to the left of a light title ("Nouveau Réceptions ⚙"); on phone it crowds the title; in RTL the order is not mirrored and "جديد" touches the title. | every list screen | title first (semibold), primary button at the trailing edge, 12–16 px gap; mirror in RTL | FW4 |
| X9 | Minor | **Sub-app tab row has no active state** (you cannot tell which screen you are on) and clips the last tab mid-word without a fade. | achats, fabrication, crm, projet, marches, chantiers, pointage | underline + semibold on the active tab; edge fade on overflow | FW4 |
| X10 | Minor | **Phone header crowding**: three round buttons press against "App / Atelier Démo"; ~110 px of chrome before content; three different side gutters (8 / 12 / 24 px). | all phone screens | one header row, one 16 px gutter | FW3 |
| X11 | Minor | **Ungated hover** outside the shell: 29 `:hover` rules in `apps/**`, 14 in `views/**`, 8 in `assistant/**` (a phone keeps them after a tap). #240 gates the shell and Accueil ones only. | app-specific CSS | same `(hover: hover) and (pointer: fine)` gate + a matching `:active` | — |
| X12 | Minor | **Focus not visible** (`outline: none` + `box-shadow: none`, no `:focus-within` on the container): chatter message box (`views/chatter/chatter.css:187`), activity note (`:433`); document name field shows focus only as a faint bottom line (`apps/documents/documents.css:495`). | records with chatter, Documents | a ring on the composer via `:focus-within`, as the assistant panel does | FW4 |
| X13 | Minor | **View-switch order differs** (kanban first on Produits/Documents, list first elsewhere); on phone it takes its own row. | inventaire/produits, documents, parametres/utilisateurs | one order everywhere, on the title row | G1 |
| X14 | Minor | **"Autres écrans · App" link card** appears on only some screens (achats/bons, inventaire/receptions, parametres/appareils, societes, ventes/categories-udm) and is half hidden by the assistant button on phone. | those screens | show on every list of the app or none | — |

## 2. Screen-specific

| Sev | Screen | Variant | Finding | Suggested fix | Owner |
|---|---|---|---|---|---|
| Blocker | documents/pieces | desk | "Type de pièce" shows raw codes `attestation_cnss`, `attestation_fiscale`. The column is `value: (r) => r.docType` (`apps/documents/screens.ts:35`) while the labels exist in `documents.json` `docTypes` (FR + AR). | map through `docTypes.<code>` | — |
| Major | comptabilite/factures-fournisseurs | desk | "Numéro" shows "Brouillon" on 6 rows (a status in the number column); a "Refusé" row also carries a black "Brouillon". | number empty or the supplier reference; status only in the badge | G1 |
| Major | inventaire/receptions, comptabilite/factures | desk+phone | Draft rows show "Brouillon" or "/" as the reference; "Brouillc" badge cut; draft badge shape differs (dashed vs pill). | "—" or a draft number; one badge shape | G1 |
| Major | inventaire/livraisons | desk | First two rows are the same delivery (BL-2026-0031, same date, origin BC-2026-0087). | check the list query; may be the fixture | — (check) |
| Major | comptabilite/tableau-de-bord | phone | "4 factures à valider" wraps in 3 lines and collides with "21 304,00 DH"; Banque amount under the assistant button. | stack label over amount on narrow screens | FW2 (Accueil cash family) |
| Major | comptabilite/tableau-de-bord | desk+phone | No dominant action: "Créer manuellement" is a plain link while "Mettre à jour le solde" and "Caisse par défaut" are big indigo buttons; amounts float far from labels. | one primary action; amount on the label's baseline | FW1 |
| Major | comptabilite/portefeuille | phone | Stays on grey loading bars, no title (desktop is fine). | check it leaves the loading state on phone | — |
| Major | accueil | desk, dark, phone | Card "Pièces à renouveler": the pill "pièces expirées ou qui expirent bientôt" overflows the card and covers the title. | shorter pill ("Expirent bientôt") or the sentence under the figure | FW2 |
| Major | accueil | desk | "Prochains encaissements" shows the not-found error; "Certains chiffres n'ont pas pu être chargés." sits between the alert and the cards. | one banner above the KPI cards with a quiet retry | FW2 |
| Major | marches/appels-offres | all | Two titles ("Appels d'offres" + "Suivi des appels d'offres"); a big indigo gradient banner outweighs the screen; three competing buttons (Échéances, Recommandés, Nouveau). | drop or neutralise the banner; "Nouveau" the only filled button | — |
| Major | marches/dossier, marches/ia, projet/taches-projet | desk+phone | Opened without a record: "Aucun enregistrement trouvé" / "Proposition introuvable" / "Projet introuvable", dead end. | "Ouvrez un marché pour voir son dossier" + "Retour aux marchés" | FW2 |
| Major | achats/demandes | all | Two KPI blocks fill the first screen; the list starts at the fold; on phone the headers are crushed; on phone-ar the assistant button covers the "3" tile. | one compact KPI row, list first | — |
| Major | achats/bons, demandes, receptions | desk | Reference cut ("BCF-2026-00…") so orders cannot be told apart, while Date has spare room; "Bon de command" pill cut. | min width on Référence; pill sized to text | G1 |
| Major | ventes/commandes | desk | "Entièrement facturé" pill cut mid-word. | widen or ellipsis | G1 |
| Major | ventes/factures | desk | Client names truncated with spare room in the row; empty cells blank. | more width to Client; "—" for empty | G1 |
| Major | ventes/devis, commandes, factures, a-facturer, livraisons-a-facturer | phone | Card mode keeps the grey desktop header row ("Numéro Total Statut Client"); empty labels shown ("Statut du paiement", dates, "Activités"). | hide the header row and empty labels in card mode | G1 |
| Major | ventes/ventes-incitatives | phone | Title clipped ("…incitative"); faded header row runs off-screen; "Autres écrans" half hidden behind the empty text. | let the title wrap; hide the header when empty | G1 |
| Major | ventes/analyse-ventes, achats/analyse | desk+phone | One data period draws a line chart with a single dot and an axis from 400k. | bars (or one figure) for a single period | — |
| Major | ventes/devis | phone-ar | Pager arrows not mirrored; "جديد" touches the title. | mirror the pager; gap after the button | FW4 |
| Major | ventes/devis | desk-dark | Row checkbox nearly invisible; faint activity clock. | checkbox border ≥ 3:1 in dark | G1 |
| Major | documents/documents | phone, phone-ar | Folder tree fills the first screen; files below the fold. | "Espace : Tous ▾" dropdown or drawer; files first | — |
| Major | documents/documents | desk-dark | Detail panel is a flat olive-grey out of the palette. | the elevated dark surface token | — |
| Major | parametres/nouvel-utilisateur, employes/nouveau | phone | Breadcrumb clipped mid-word ("Utilisateurs > Nouvelle p", "Employés > Nouvel emp…"); Enregistrer/Annuler take the row. | title only on phone, or breadcrumb on its own row | FW4 |
| Major | employes/nouveau | desk | Cramped 2-column form, labels flush to inputs, photo field misaligned, no required markers although the intro says name and photo are required; native file input. | one column, labels above, required markers, photo picker first | G2 |
| Major | parametres/appareils | desk | First column squeezed: "Appare" header overlapped by the checkbox, rows "PC …". | min width on Appareil | G1 |
| Major | inbox/boite | phone | Category list (~24 px rows) cut after "Commandes clients" (FR) / "للمراجعة" (AR) with no scroll cue. | 44 px rows, or a horizontal chip row | FW3 |
| Minor | comptabilite/avoirs, portefeuille, taxes | desk | "Cli…", "Date d'encaissement c…", status badges cut ("En…", "Dép…"), "plus en vigueur depuis 2…". | real min widths; wrap the tax line | G1 |
| Minor | comptabilite/parametres | desk+phone | Raw pattern `{kind_prefix}-{year}-{number:0000}` shown as the example. | human example next to it ("FA-2026-0001") | — |
| Minor | comptabilite/releve-client | desk | PDF/Excel disabled far from the hint; "Aucun enregistrement trouvé" before any search. | "Choisissez un client" as the empty title, hint by the buttons | G2 |
| Minor | comptabilite/lettres-finance, reglages-finance | all | One line "L'agent financier n'est pas encore disponible…", no title, no next step. | title + reason + "Retour au tableau de bord" | FW2 |
| Minor | comptabilite/balance-clients, balance-fournisseurs | all | Date field shows "—" as its value. | today's date | — |
| Minor | paie/mois | phone-ar | Title "الأجور" vs FR "Paies du mois"; odd "؛" in the retry sentence. | same wording both languages; check punctuation (Ali can review the Arabic) | — |
| Minor | verification/historique | desk | Filters wrap to two uneven rows. | one filter grid | FW2 |
| Minor | marches/avis | desk+phone | "État de l'import indisponible." stray before the filters; phone filter inputs with different offsets. | banner for the status; stacked full-width inputs | — |
| Minor | marches/echeances vs pointage/mois | desk+phone | "novembre 2026" vs "Novembre 2026"; tiny prev/next chevrons. | one casing; 44 px chevrons | FW3 |
| Minor | pointage/appel, a-valider, journaliers | desk+phone | Status/date select centred in the toolbar, away from the title. | trailing edge like other apps | FW3 |
| Minor | inventaire/stock, variantes | desk | Red "2,00" with no legend; blank cost/price cells next to "0,00 DH" totals. | "Stock bas" tag; "—" for missing values | G1 |
| Minor | inventaire/produits, ventes/produits, achats/produits | desk+phone | "0,00 Unité" with no out-of-stock cue; big grey placeholder on every card. | quiet "Rupture" tag; smaller placeholder | — |
| Minor | inventaire/retours | desk+phone | Info banner in a pill style used nowhere else, 3 lines on phone. | the shared callout style | — |
| Minor | inventaire/regles-reassort | desk+phone | ~100 px gap between the empty text and its buttons. | 16–24 px | — |
| Minor | inventaire/emplacements | desk+phone | Pre-applied "En stock" chip with an empty list and no hint. | "Aucun emplacement avec du stock. Retirez le filtre." | — |
| Minor | ventes/parametres | desk+phone | Disabled-looking checkboxes with "Ne peut pas encore être modifié depuis cette page."; VAT line clipped on phone; Enregistrer shown with no change. | read-only text; wrap; show Enregistrer on change | G2 |
| Minor | ventes/categories-udm, achats/categories-udm | desk+phone | Header "Unité de mesure" looks like a data row with a checkbox. | real header style | G1 |
| Minor | contacts/contacts | desk, dark | Tiny status clocks in 5 colours, no legend; one nearly invisible in dark. | ≥ 16 px with a label; check dark contrast | — |
| Minor | contacts/fournisseurs | desk | 2-column grid vs 3 on Contacts. | one grid | — |
| Minor | documents/documents | desk+phone | "Vous ne pouvez pas ajouter de fichiers dans cet espace" next to an enabled "Ajouter un fichier", even on "Tous". | show only when disabled, with the reason | — |
| Minor | documents/etiquettes | desk+phone | Two blank ghost rows under the data. | remove | G1 |
| Minor | crm/pipeline | desk-dark | Toolbar boundary faint in dark. | 1 px divider or lighter toolbar surface | — |

## 3. What held up
- **No sideways scroll at 375 on any of the 242 screens.** No untranslated keys, "undefined", "NaN" or lorem text.
- The shell (sidebar, header, search, theme switch, Applications/Menu row) is identical everywhere; indigo is
  mostly kept to "Nouveau", primary buttons and active states.
- Arabic phone screens are translated and mirrored (titles, icons, back arrow, numbers readable); dark mode is
  readable apart from the items above.
- Cleanest screens: Paramètres › Général (all variants), Contacts and Produits phone cards, Vérification empty
  states, Règles de réassort, the phone card list of Factures hors délai.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
