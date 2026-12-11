# Accueil
> **Test des fonctions — 2026-12-11** · commit testé `8af909836` (main du 2026-12-11) · ✅ 8 · ❌ 0 · ⚠️ 0 · — 23

Menu: **Accueil** (one entry, one screen; no sub-menu)

Source: `origin/main` web/src/apps/accueil/{app,page,logic,SalesPanel,ProfilePanel,FinanceWeekTile,CashForecastTile,CalcTiles,NextReceipts,CostBasisNotice,start-pref}.ts(x), i18n/fr/accueil.json, onboarding/GuideEntry.tsx, pwa/InstallCard.tsx, voice-chat/TalkToSaid.tsx.
Route /a/accueil/accueil. First tile of the app grid. Every member may open it (no right needed); **what is on it follows the rights**: a figure the person may not see is simply not drawn (never a 0). No plan lock on Accueil itself; some tiles depend on the plan / company switches (said below).

## Accueil — the owner's home  (route /a/accueil/accueil)
No list, no record: one page. Only the figures the person may read are asked from the server (so no call is refused). While loading: skeleton. If some figure fails: the rest shows and a line "Certains chiffres n'ont pas pu être chargés." + button **Réessayer**. If nothing at all: "Rien à afficher ici pour vous. — Ouvrez Applications pour choisir une activité disponible."
Page title is hidden (screen-reader only "Accueil"); no greeting line.

### Layout (live build)
Main column, top to bottom: notices → guide card → install card → cost-basis notice → "Cette semaine" tile → "Trésorerie à 30 jours" tile → Calculateur tiles → red urgent strip → up to 4 headline tiles → sales chart → "Autres chiffres" tiles. Side column: profile card → Mosaid IA card → "Prochains encaissements". Bottom: checkbox "Ouvrir cette page à la connexion".

### Notices and cards (top of the page)
| Element (FR label) | When visible | What it does | Goes to | Test |
|---|---|---|---|---|
| "La numérotation est suspendue après la restauration. Attendez la vérification du registre avant d'émettre de nouveaux documents." | company owner and the company is in recovery numbering hold | info strip, no button | — | — needs a company in recovery numbering hold (restore); absent on a normal company verified |
| **Facturation officielle activée** — "Vos informations légales sont vérifiées : vos factures portent maintenant un numéro officiel…" with **Voir les paramètres** and **J'ai compris** | once, after invoicing switched itself on (until closed) | Voir les paramètres opens the switch; J'ai compris = `company.ack_invoicing_notice`, hides it for good | Comptabilité › Paramètres (if the person may open it) | — notice appears only once after invoicing switches itself on (the harness company was switched on by SQL); not shown |
| **Premiers pas** card — "n étapes terminées sur N" with a progress bar | owner or a person with `users.manage`, while the onboarding guide is not finished or hidden | whole card is a link | /premiers-pas (the guide: Votre métier, Votre société, Vos données, Votre équipe, Premier devis ou première facture, Votre téléphone) | ✅ |
| **Installer Mosaid sur votre téléphone** — "Plein écran, une icône sur l'écran d'accueil." with **×** (Fermer) | not yet installed / not dismissed (browser preference) | link to the install how-to; × hides the card | /installer | — install card is not drawn in this browser (PWA install mode off in the harness) |
| **Stock valorisé TTC** notice with **Voir le réglage** and **J'ai compris** | owner only, when stock is valued TTC while the company charges VAT on sales; "J'ai compris" hides it 30 days | explains the margin impact; Voir le réglage opens the setting | Comptabilité › Paramètres (bloc TVA sur les achats) | — owner-only notice when stock is valued TTC while charging VAT; company is on HT: absence verified |
| Red strip "n factures en retard · montant" with **Relancer les clients** (or **Voir les factures** without the collections right) | the dashboard sends overdue customer invoices (needs the Comptabilité home rights: `payments.view` / `purchases.view` / `cash.view`) | opens the queue | Comptabilité › Relances (`collection.view`), else Comptabilité › Factures clients filtered "En retard" | ✅ |

### Finance tiles (owner / finance rights; each hidden when its switch or right is missing)
| Tile (FR title) | When visible | Content | Goes to | Test |
|---|---|---|---|---|
| **Cette semaine** | Finance agent switched on for the company and a weekly letter exists (`cash.view` or `ledger.view`); if the agent is paused it shows "Agent financier en pause : réactivez-le dans les réglages de la Comptabilité." with **Réglages** | Entrées, Sorties, "n clients en retard" / "Aucun client en retard", VAT of the period (estimate or "selon votre déclaration", Collectée, Déductible), alert badge "n points à vérifier" | **Lire la lettre** → Comptabilité › Analyse › Lettres; badge → Comptabilité › Analyse › Alertes; Réglages → Comptabilité › Analyse › Réglages | — needs the Finance agent switched on with a weekly letter; absent verified |
| **Trésorerie à 30 jours** | company switch cash forecast on and `payments.view` + `cash.view` + `supplier_payments.view` | "Point bas prudent", date, status Suffisant / Juste / Risque de découvert, "Solde bancaire à mettre à jour", "Indicatif" | **Voir la prévision** → Comptabilité › Trésorerie prévisionnelle | — company switch cash forecast is off; absent verified |
| **Calculateur de devis** tiles: "Calculs en cours", "Devis en attente de réponse" (+ "Montant hors taxes en attente" with price right), "Devis gagnés" (rate, window of months, "n gagnés sur N décidés", "Montant HT gagné") | `calc.use`, and only while the company has a calculation | counts from `calc.stats` (amounts only with `calc.price`) | each tile links into the Calculateur | — shown only while the company has a calculation; none yet |
| **Prochains encaissements** (side column) | dashboard sales present and `payments.view` | "À encaisser dans les 30 prochains jours", "Dans les 7 prochains jours", "Après 30 jours" (not-yet-late customer invoices); none → "Aucune facture client à encaisser prochainement." | **Voir les factures à encaisser** → Comptabilité › Factures clients "Non payées" | ✅ |

### Figure tiles (one per business reminder, fixed order; each is a big clickable card)
A tile exists only when its figure was read and, for the "reminder" ones, only while > 0. The first four tiles that have a big figure are the headline row; the rest sit under "Autres chiffres". A tile opens its list only if the person may open that screen (otherwise it is a static card).
| Tile (FR title) | Shown when | Big figure + small lines (FR) | Opens | Test |
|---|---|---|---|---|
| **On vous doit** | dashboard sales (Comptabilité home rights) | total unpaid customer invoices; "n factures"; "n en retard" (red, only if no red strip) | Comptabilité › Factures clients, filter Non payées (`f=unpaid`) | — tile not shown (figure absent or 0 for this company / rights) |
| **Vous devez** | dashboard bills (`purchases.view`) | total unpaid supplier bills; "n factures"; "n en retard" (red) | Comptabilité › Factures fournisseurs `f=unpaid` | — tile not shown (figure absent or 0 for this company / rights) |
| **Trésorerie** | dashboard cash (`cash.view`) and the person may open the Comptabilité home | bank + cash boxes; lines "Relevé du {date}", "Banque", "Caisse" (or "Solde bancaire à renseigner" when no bank balance typed) | Comptabilité › Tableau de bord | — tile not shown (figure absent or 0 for this company / rights) |
| **À vérifier** | `text.check` | number of waiting checks "n demandes" | Vérification › Attente | — tile not shown (figure absent or 0 for this company / rights) |
| **Mes activités** | any office member, only while > 0 | overdue + due today; "n en retard" (red), "n pour aujourd'hui" | static (the clock in the top bar opens the activities) | ✅ |
| **Pointage à valider** | `attendance.approve` + `attendance.draft`, > 0 | signed sheets waiting ("200+" at the cap) | Pointage › À valider | — tile not shown (figure absent or 0 for this company / rights) |
| **Demandes de matériaux** | `sites.view`, > 0 | requests waiting for an answer | Chantiers › Demandes `f=demande` | — tile not shown (figure absent or 0 for this company / rights) |
| **Pièces à renouveler** | `drive.view`, > 0 (red if one is already expired) | papers expired or expiring in 30 days | Documents › Pièces de la société `f=expiring,expired` | — tile not shown (figure absent or 0 for this company / rights) |
| **Marchés : prochaines dates** | `tenders.view` | the next 3 tender deadlines: chip J-n / "Aujourd'hui", reference, buyer; "Aucune date proche." ; **Voir tout** | Marchés › Échéances; each reference → the tender | — tile not shown (figure absent or 0 for this company / rights) |
| **Marchés recommandés** | `tenders.view` | picks of the week (top 3: score "n / 100", J-n, object, "IA" chip when read by AI, "lu le / relu le"), "n nouveaux avis dans vos alertes", "n pièces à renouveler", "n semaines chargées", "Cautions bloquées / plafond"; no profile → "Configurez votre profil de recherche"; no pick → "Aucun avis recommandé cette semaine." | Marchés › Recommandés | — tile not shown (figure absent or 0 for this company / rights) |
| **Achats en attente** | `purchases.view` | orders to receive (waiting + late), "n en retard" red | Achats › Bons de commande `f=to_receive` (action "bons") | — tile not shown (figure absent or 0 for this company / rights) |
| **Stock bas** | office member + `stock.view_movements` | items under their minimum (red if > 0) | Inventaire › Réassort | — tile not shown (figure absent or 0 for this company / rights) |
| **Lots à surveiller** | office member + `stock.view_movements`, only while some lot expires within 30 days or is expired | "n lots expirent sous 30 jours", "n lots périmés encore en stock" (red) | Inventaire › Lots `f=expiring` | — tile not shown (figure absent or 0 for this company / rights) |
| **Chantiers en cours** | office member and the Construction Pack is on | accepted jobs "n chantiers acceptés" | Projet › Projets `f=accepted` | — tile not shown (figure absent or 0 for this company / rights) |
| **Photos à prendre** | `employees.edit`, > 0 | "n employés sans photo" | Employés › Photo manquante | — tile not shown (figure absent or 0 for this company / rights) |

### Sales chart (live build, `sales.view`)
Panel "Ventes HT (DH)": monthly chart of **Ventes HT** (posted invoices minus posted credit notes, opening balances excluded) and **Reste à facturer (DH)** (orders still to invoice). Buttons **3 mois / 6 mois / 12 mois** (period; 12 mois is the default), an "i" disclosure "En savoir plus sur ces chiffres" with the full note, an accessible table (Mois / Ventes HT / Reste à facturer). Empty: "Aucune vente sur cette période. Essayez une période plus longue ou consultez vos commandes."

### Side column
| Element | When visible | What it does | Goes to | Test |
|---|---|---|---|---|
| Profile card: initial, name, link **Mon profil** | always | shows who is signed in | /profil | ✅ |
| "Activités à venir" (next 3 planned activities of the person; "Aucune activité prévue.") | office members | each activity opens its record | the record's screen (via the record link of its type) | ✅ |
| **Mosaid IA** card with mic button "Parler à Mosaid IA" (states Connexion… / Mosaid IA vous écoute / cherche… / parle; "Arrêter la conversation"; countdown "Fin dans n s") | voice chat available, switched on and the person is owner / administrator | first use shows the notice "Parler à Mosaid IA envoie votre voix à Google." with **J'ai compris, parler à Mosaid IA** / Annuler; starts a spoken conversation, read-only, with the figures the person may see | — (settings: Paramètres › Voix) | — voice chat is off for the harness company (needs the Google voice switch); card absent as designed |

### Bottom
**Ouvrir cette page à la connexion** (checkbox, a browser preference): when on, signing in lands on Accueil instead of the app grid (until Accueil has been seen once in that page load).

### Replica build only (not seen in live)
A different layout: Odoo-style control panel with breadcrumb and the checkbox in it, all tiles in one grid, no sales chart, no profile column, tender tile as a table.

---

## Flows
`Accueil › tile On vous doit --> Factures clients (Non payées) --> facture --Enregistrer un paiement--> Paiement`
`Accueil › bandeau rouge "factures en retard" --Relancer les clients--> Relances --Partager / Email / Pause--> relance enregistrée`
`Accueil › À vérifier --> Vérification › Attente --> approuver / refuser une fiche ou une facture`
`Accueil › Stock bas --> Inventaire › Réassort` ; `Lots à surveiller --> Inventaire › Lots` ; `Achats en attente --> Achats › Bons à recevoir`
`Accueil › Marchés tiles --> Marchés › Échéances / Recommandés --> appel d'offres`
`Accueil › Facturation officielle activée --Voir les paramètres--> Comptabilité › Paramètres`
`Accueil › Premiers pas --> guide en 6 étapes`
Cross-module jumps: every tile above (Comptabilité, Vérification, Pointage, Chantiers, Documents, Marchés, Achats, Inventaire, Projet, Employés, Calculateur, Profil, Installer).

---
Counts: 1 screen; 15 figure tiles + 5 special tiles/cards (Cette semaine, Trésorerie à 30 jours, Calculateur de devis, Prochains encaissements, Mosaid IA) + 6 notices / cards; ~45 buttons / links catalogued.


---

## Résultats des tests — écrans et fonctions sans tableau

| Écran / fonction | Test |
|---|---|
| Sales chart — 3 mois / 6 mois / 12 mois | ✅ |
| Sales chart — En savoir plus sur ces chiffres | — sales chart empty for the period: the disclosure is drawn with the chart; not shown |
| Bottom — Ouvrir cette page à la connexion (checkbox) | ✅ |
