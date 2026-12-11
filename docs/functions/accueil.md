# Accueil
> **Test des fonctions â€” 2026-12-11** Â· commit testÃ© `8af909836` (main du 2026-12-11) Â· âœ… 19 Â· âŒ 0 Â· âš ï¸ 0 Â· â€” 12

Menu: **Accueil** (one entry, one screen; no sub-menu)

Source: `origin/main` web/src/apps/accueil/{app,page,logic,SalesPanel,ProfilePanel,FinanceWeekTile,CashForecastTile,CalcTiles,NextReceipts,CostBasisNotice,start-pref}.ts(x), i18n/fr/accueil.json, onboarding/GuideEntry.tsx, pwa/InstallCard.tsx, voice-chat/TalkToSaid.tsx.
Route /a/accueil/accueil. First tile of the app grid. Every member may open it (no right needed); **what is on it follows the rights**: a figure the person may not see is simply not drawn (never a 0). No plan lock on Accueil itself; some tiles depend on the plan / company switches (said below).

## Accueil â€” the owner's home  (route /a/accueil/accueil)
No list, no record: one page. Only the figures the person may read are asked from the server (so no call is refused). While loading: skeleton. If some figure fails: the rest shows and a line "Certains chiffres n'ont pas pu Ãªtre chargÃ©s." + button **RÃ©essayer**. If nothing at all: "Rien Ã  afficher ici pour vous. â€” Ouvrez Applications pour choisir une activitÃ© disponible."
Page title is hidden (screen-reader only "Accueil"); no greeting line.

### Layout (live build)
Main column, top to bottom: notices â†’ guide card â†’ install card â†’ cost-basis notice â†’ "Cette semaine" tile â†’ "TrÃ©sorerie Ã  30 jours" tile â†’ Calculateur tiles â†’ red urgent strip â†’ up to 4 headline tiles â†’ sales chart â†’ "Autres chiffres" tiles. Side column: profile card â†’ Mosaid IA card â†’ "Prochains encaissements". Bottom: checkbox "Ouvrir cette page Ã  la connexion".

### Notices and cards (top of the page)
| Element (FR label) | When visible | What it does | Goes to | Test |
|---|---|---|---|---|
| "La numÃ©rotation est suspendue aprÃ¨s la restauration. Attendez la vÃ©rification du registre avant d'Ã©mettre de nouveaux documents." | company owner and the company is in recovery numbering hold | info strip, no button | â€” | â€” needs a company in recovery numbering hold (restore); absent on a normal company verified |
| **Facturation officielle activÃ©e** â€” "Vos informations lÃ©gales sont vÃ©rifiÃ©es : vos factures portent maintenant un numÃ©ro officielâ€¦" with **Voir les paramÃ¨tres** and **J'ai compris** | once, after invoicing switched itself on (until closed) | Voir les paramÃ¨tres opens the switch; J'ai compris = `company.ack_invoicing_notice`, hides it for good | ComptabilitÃ© â€º ParamÃ¨tres (if the person may open it) | â€” notice appears only once after invoicing switches itself on (the harness company was switched on by SQL); not shown |
| **Premiers pas** card â€” "n Ã©tapes terminÃ©es sur N" with a progress bar | owner or a person with `users.manage`, while the onboarding guide is not finished or hidden | whole card is a link | /premiers-pas (the guide: Votre mÃ©tier, Votre sociÃ©tÃ©, Vos donnÃ©es, Votre Ã©quipe, Premier devis ou premiÃ¨re facture, Votre tÃ©lÃ©phone) | âœ… |
| **Installer Mosaid sur votre tÃ©lÃ©phone** â€” "Plein Ã©cran, une icÃ´ne sur l'Ã©cran d'accueil." with **Ã—** (Fermer) | not yet installed / not dismissed (browser preference) | link to the install how-to; Ã— hides the card | /installer | â€” install card is not drawn in this browser (PWA install mode off in the harness) |
| **Stock valorisÃ© TTC** notice with **Voir le rÃ©glage** and **J'ai compris** | owner only, when stock is valued TTC while the company charges VAT on sales; "J'ai compris" hides it 30 days | explains the margin impact; Voir le rÃ©glage opens the setting | ComptabilitÃ© â€º ParamÃ¨tres (bloc TVA sur les achats) | â€” owner-only notice when stock is valued TTC while charging VAT; company is on HT: absence verified |
| Red strip "n factures en retard Â· montant" with **Relancer les clients** (or **Voir les factures** without the collections right) | the dashboard sends overdue customer invoices (needs the ComptabilitÃ© home rights: `payments.view` / `purchases.view` / `cash.view`) | opens the queue | ComptabilitÃ© â€º Relances (`collection.view`), else ComptabilitÃ© â€º Factures clients filtered "En retard" | âœ… |

### Finance tiles (owner / finance rights; each hidden when its switch or right is missing)
| Tile (FR title) | When visible | Content | Goes to | Test |
|---|---|---|---|---|
| **Cette semaine** | Finance agent switched on for the company and a weekly letter exists (`cash.view` or `ledger.view`); if the agent is paused it shows "Agent financier en pause : rÃ©activez-le dans les rÃ©glages de la ComptabilitÃ©." with **RÃ©glages** | EntrÃ©es, Sorties, "n clients en retard" / "Aucun client en retard", VAT of the period (estimate or "selon votre dÃ©claration", CollectÃ©e, DÃ©ductible), alert badge "n points Ã  vÃ©rifier" | **Lire la lettre** â†’ ComptabilitÃ© â€º Analyse â€º Lettres; badge â†’ ComptabilitÃ© â€º Analyse â€º Alertes; RÃ©glages â†’ ComptabilitÃ© â€º Analyse â€º RÃ©glages | â€” needs the Finance agent switched on with a weekly letter; absent verified |
| **TrÃ©sorerie Ã  30 jours** | company switch cash forecast on and `payments.view` + `cash.view` + `supplier_payments.view` | "Point bas prudent", date, status Suffisant / Juste / Risque de dÃ©couvert, "Solde bancaire Ã  mettre Ã  jour", "Indicatif" | **Voir la prÃ©vision** â†’ ComptabilitÃ© â€º TrÃ©sorerie prÃ©visionnelle | âœ… |
| **Calculateur de devis** tiles: "Calculs en cours", "Devis en attente de rÃ©ponse" (+ "Montant hors taxes en attente" with price right), "Devis gagnÃ©s" (rate, window of months, "n gagnÃ©s sur N dÃ©cidÃ©s", "Montant HT gagnÃ©") | `calc.use`, and only while the company has a calculation | counts from `calc.stats` (amounts only with `calc.price`) | each tile links into the Calculateur | â€” shown only while the company has a calculation; none yet |
| **Prochains encaissements** (side column) | dashboard sales present and `payments.view` | "Ã€ encaisser dans les 30 prochains jours", "Dans les 7 prochains jours", "AprÃ¨s 30 jours" (not-yet-late customer invoices); none â†’ "Aucune facture client Ã  encaisser prochainement." | **Voir les factures Ã  encaisser** â†’ ComptabilitÃ© â€º Factures clients "Non payÃ©es" | âœ… |

### Figure tiles (one per business reminder, fixed order; each is a big clickable card)
A tile exists only when its figure was read and, for the "reminder" ones, only while > 0. The first four tiles that have a big figure are the headline row; the rest sit under "Autres chiffres". A tile opens its list only if the person may open that screen (otherwise it is a static card).
| Tile (FR title) | Shown when | Big figure + small lines (FR) | Opens | Test |
|---|---|---|---|---|
| **On vous doit** | dashboard sales (ComptabilitÃ© home rights) | total unpaid customer invoices; "n factures"; "n en retard" (red, only if no red strip) | ComptabilitÃ© â€º Factures clients, filter Non payÃ©es (`f=unpaid`) | âœ… |
| **Vous devez** | dashboard bills (`purchases.view`) | total unpaid supplier bills; "n factures"; "n en retard" (red) | ComptabilitÃ© â€º Factures fournisseurs `f=unpaid` | âœ… |
| **TrÃ©sorerie** | dashboard cash (`cash.view`) and the person may open the ComptabilitÃ© home | bank + cash boxes; lines "RelevÃ© du {date}", "Banque", "Caisse" (or "Solde bancaire Ã  renseigner" when no bank balance typed) | ComptabilitÃ© â€º Tableau de bord | âœ… |
| **Ã€ vÃ©rifier** | `text.check` | number of waiting checks "n demandes" | VÃ©rification â€º Attente | âœ… |
| **Mes activitÃ©s** | any office member, only while > 0 | overdue + due today; "n en retard" (red), "n pour aujourd'hui" | static (the clock in the top bar opens the activities) | âœ… |
| **Pointage Ã  valider** | `attendance.approve` + `attendance.draft`, > 0 | signed sheets waiting ("200+" at the cap) | Pointage â€º Ã€ valider | â€” tile not shown (figure absent or 0 for this company / rights) |
| **Demandes de matÃ©riaux** | `sites.view`, > 0 | requests waiting for an answer | Chantiers â€º Demandes `f=demande` | â€” tile not shown (figure absent or 0 for this company / rights) |
| **PiÃ¨ces Ã  renouveler** | `drive.view`, > 0 (red if one is already expired) | papers expired or expiring in 30 days | Documents â€º PiÃ¨ces de la sociÃ©tÃ© `f=expiring,expired` | â€” tile not shown (figure absent or 0 for this company / rights) |
| **MarchÃ©s : prochaines dates** | `tenders.view` | the next 3 tender deadlines: chip J-n / "Aujourd'hui", reference, buyer; "Aucune date proche." ; **Voir tout** | MarchÃ©s â€º Ã‰chÃ©ances; each reference â†’ the tender | âœ… |
| **MarchÃ©s recommandÃ©s** | `tenders.view` | picks of the week (top 3: score "n / 100", J-n, object, "IA" chip when read by AI, "lu le / relu le"), "n nouveaux avis dans vos alertes", "n piÃ¨ces Ã  renouveler", "n semaines chargÃ©es", "Cautions bloquÃ©es / plafond"; no profile â†’ "Configurez votre profil de recherche"; no pick â†’ "Aucun avis recommandÃ© cette semaine." | MarchÃ©s â€º RecommandÃ©s | âœ… |
| **Achats en attente** | `purchases.view` | orders to receive (waiting + late), "n en retard" red | Achats â€º Bons de commande `f=to_receive` (action "bons") | âœ… |
| **Stock bas** | office member + `stock.view_movements` | items under their minimum (red if > 0) | Inventaire â€º RÃ©assort | âœ… |
| **Lots Ã  surveiller** | office member + `stock.view_movements`, only while some lot expires within 30 days or is expired | "n lots expirent sous 30 jours", "n lots pÃ©rimÃ©s encore en stock" (red) | Inventaire â€º Lots `f=expiring` | âœ… |
| **Chantiers en cours** | office member and the Construction Pack is on | accepted jobs "n chantiers acceptÃ©s" | Projet â€º Projets `f=accepted` | âœ… |
| **Photos Ã  prendre** | `employees.edit`, > 0 | "n employÃ©s sans photo" | EmployÃ©s â€º Photo manquante | â€” tile not shown (figure absent or 0 for this company / rights) |

### Sales chart (live build, `sales.view`)
Panel "Ventes HT (DH)": monthly chart of **Ventes HT** (posted invoices minus posted credit notes, opening balances excluded) and **Reste Ã  facturer (DH)** (orders still to invoice). Buttons **3 mois / 6 mois / 12 mois** (period; 12 mois is the default), an "i" disclosure "En savoir plus sur ces chiffres" with the full note, an accessible table (Mois / Ventes HT / Reste Ã  facturer). Empty: "Aucune vente sur cette pÃ©riode. Essayez une pÃ©riode plus longue ou consultez vos commandes."

### Side column
| Element | When visible | What it does | Goes to | Test |
|---|---|---|---|---|
| Profile card: initial, name, link **Mon profil** | always | shows who is signed in | /profil | âœ… |
| "ActivitÃ©s Ã  venir" (next 3 planned activities of the person; "Aucune activitÃ© prÃ©vue.") | office members | each activity opens its record | the record's screen (via the record link of its type) | âœ… |
| **Mosaid IA** card with mic button "Parler Ã  Mosaid IA" (states Connexionâ€¦ / Mosaid IA vous Ã©coute / chercheâ€¦ / parle; "ArrÃªter la conversation"; countdown "Fin dans n s") | voice chat available, switched on and the person is owner / administrator | first use shows the notice "Parler Ã  Mosaid IA envoie votre voix Ã  Google." with **J'ai compris, parler Ã  Mosaid IA** / Annuler; starts a spoken conversation, read-only, with the figures the person may see | â€” (settings: ParamÃ¨tres â€º Voix) | â€” voice chat is off for the harness company (needs the Google voice switch); card absent as designed |

### Bottom
**Ouvrir cette page Ã  la connexion** (checkbox, a browser preference): when on, signing in lands on Accueil instead of the app grid (until Accueil has been seen once in that page load).

### Replica build only (not seen in live)
A different layout: Odoo-style control panel with breadcrumb and the checkbox in it, all tiles in one grid, no sales chart, no profile column, tender tile as a table.

---

## Flows
`Accueil â€º tile On vous doit --> Factures clients (Non payÃ©es) --> facture --Enregistrer un paiement--> Paiement`
`Accueil â€º bandeau rouge "factures en retard" --Relancer les clients--> Relances --Partager / Email / Pause--> relance enregistrÃ©e`
`Accueil â€º Ã€ vÃ©rifier --> VÃ©rification â€º Attente --> approuver / refuser une fiche ou une facture`
`Accueil â€º Stock bas --> Inventaire â€º RÃ©assort` ; `Lots Ã  surveiller --> Inventaire â€º Lots` ; `Achats en attente --> Achats â€º Bons Ã  recevoir`
`Accueil â€º MarchÃ©s tiles --> MarchÃ©s â€º Ã‰chÃ©ances / RecommandÃ©s --> appel d'offres`
`Accueil â€º Facturation officielle activÃ©e --Voir les paramÃ¨tres--> ComptabilitÃ© â€º ParamÃ¨tres`
`Accueil â€º Premiers pas --> guide en 6 Ã©tapes`
Cross-module jumps: every tile above (ComptabilitÃ©, VÃ©rification, Pointage, Chantiers, Documents, MarchÃ©s, Achats, Inventaire, Projet, EmployÃ©s, Calculateur, Profil, Installer).

---
Counts: 1 screen; 15 figure tiles + 5 special tiles/cards (Cette semaine, TrÃ©sorerie Ã  30 jours, Calculateur de devis, Prochains encaissements, Mosaid IA) + 6 notices / cards; ~45 buttons / links catalogued.


---

## RÃ©sultats des tests â€” Ã©crans et fonctions sans tableau

| Ã‰cran / fonction | Test |
|---|---|
| Sales chart â€” 3 mois / 6 mois / 12 mois | âœ… |
| Sales chart â€” En savoir plus sur ces chiffres | â€” sales chart empty for the period: the disclosure is drawn with the chart; not shown |
| Bottom â€” Ouvrir cette page Ã  la connexion (checkbox) | âœ… |
