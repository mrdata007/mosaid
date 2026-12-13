# Calculateur de devis
> Function test 2026-12-11 · commit tested `8af909836` · table rows: ✅ 51 · ❌ 0 · ⚠️ 4 · — 8

Menu: Calculs / Tarifs / Articles sans valeur / Listes de prix / Réglages

App tile "Calculateur de devis" (violet). Core module on every plan (no plan or pack gate). Opens with `calc.use` (the métreur: quantities only, never a cost). Money pages need `calc.price` + `costs.view` and are hidden from a site-scoped person (`notSiteScoped`). All five screens are custom pages (no list/kanban views). Source: `web/src/apps/calculateur/`, labels `i18n/fr/calc.json`.

Rights summary: `calc.use` (open, quantities, new calc, new version), `calc.price` (costs, margin, prices, "Fiche interne"), `calc.templates` (edit a line's formula), `costs.view` (see costs), `purchase_prices.view` (purchase price helpers), `sales.manage` (make/update the quote), `sales.view` (annex PDF). Owner-only: "pont" buttons (projects, purchases, factory) need the owner session + `costs.view` + `calc.price`, and plan Pro or Marchés for most.

## Calculs — home + calculation editor  (route /a/calculateur/calculs, editor at ?id=<id>)

### Home (no ?id)
List: not a list view. Control panel: breadcrumb "Calculs" and a **Nouveau** button. Page: big **Nouveau calcul** button, model tiles, **Mosaid IA** block, **Calculs récents** cards.

| Button / link (FR label) | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Nouveau (control panel) | always | opens the same model choice as the big button | model tiles shown | ✅ |
| Nouveau calcul (big button) | always | toggles the "Choisissez un modèle" tile area | tiles | ✅ |
| Tile (model name, e.g. "Calcul libre", trades) | after Nouveau calcul; the company's trades first, then common ones | `calc.create` with the model key (or `opportunities.create_calc` when arriving from a CRM card): creates a calculation in state Brouillon, copies the model's measures and lines | editor of the new calculation (?id=) | ✅ |
| Autres métiers | when a trade is set and other models exist | folds out the remaining model tiles (if no trade is chosen every model is shown at once) | tiles | ✅ |
| Calcul pour l'opportunité « … » / Calcul pour le devis de … (banner) | when opened from CRM "Calculer" or Ventes "Calculer avec le Calculateur de devis" | info only; customer and title come in navigation state, never in the URL | — | ⚠️ covered by the Ventes → Calculateur path below |
| Recent card (title, customer or "Sans client", "Version n", price, status chip) | list of recent calculations; empty state "Aucun calcul pour l'instant" | opens the calculation | editor ?id= | ✅ |

**Mosaid IA block** (section "Mosaid IA", drawn only if at least one help is ON for the company and allowed, or proposals wait; ops `calc_ai.state`, `calc_ai.drafts`; plan/pack rules in `ai.errors`: "Cette aide demande l'option Construction", "Cette aide demande la formule Marchés", manager must accept AI terms, monthly AI limit). Intro: "Mosaid IA propose, c'est vous qui décidez. Elle ne donne jamais un prix, un coût ou une marge."

| Button | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Décrire le travail | `suggest` help ON | opens a text box "Décrivez le travail en quelques mots" (max 500 chars) + **Proposer un modèle** | proposal "Modèle proposé : …" | — not testable: needs the Mosaid IA help switched ON and a live AI service (none in the test company) |
| Lire un bordereau | `bordereau` help ON, needs an open tender | picks an "Appel d'offres" and "À partir de la ligne"; **Lire le bordereau**. The tender's calculation is made without AI first (`tender_lines.to_calc`), Mosaid IA only proposes labels and groups. Needs the manager to have opened the tender's calculation ("Aucun appel d'offres ouvert." if none) | proposal "Bordereau : n lignes" | — not testable: needs the Mosaid IA help switched ON and a live AI service (none in the test company) |
| Lire une liste de prix | `prices` help ON | picks a PDF/photo from Documents ("Liste de prix (PDF ou photo)"); **Lire la liste** | proposal "Liste de prix : <fournisseur>" | — not testable: needs the Mosaid IA help switched ON and a live AI service (none in the test company) |
| Proposals list ("Propositions de Mosaid IA") | proposals waiting; else "Aucune proposition en attente." | per proposal: tick lines to keep ("n sur total lignes gardées"), **Appliquer les lignes cochées** (model/bordereau), **Enregistrer les lignes cochées** (price list: supplier, list date, printed price HT/TTC, "Ancien prix", "nouveau", "TVA non lue", "À vérifier"), **Refuser**, **Utiliser ce modèle**, "Suite possible : à partir de la ligne n" | creates the calculation / saves supplier price list rows (Listes de prix) | — not testable: needs the Mosaid IA help switched ON and a live AI service (none in the test company) |

### Record: Calcul — states: Brouillon → Devis fait → Envoyé → Gagné / Perdu / Expiré / Annulé / Abandonné
(`status.*`). A calculation becomes **frozen** ("figé") once its quote has left for the customer: "Le devis est parti chez le client : ce calcul est figé." Frozen = every box disabled; only "Nouvelle version" works.

Layout: desktop = panels side by side (Mesures + Lignes left; Tarifs, Résultat, Devis right). Phone = wizard with five steps (**Mesures, Lignes, Tarifs, Résultat, Devis**) with **Précédent** / **Suivant**; Mesures asks one question per screen ("Question n sur N"). Steps hidden when not applicable: Mesures (no measures in the model), Tarifs (needs `calc.price`), Résultat (needs sell right `canSell`). Every edit saves by itself when the box is left (`calc.save`; money via `calc.costs_set` / `calc.price_set`); a concurrent edit answers "Quelqu'un a modifié ce calcul rechargé, refaites votre changement."

Header
| Button / link | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Nom du calcul (text box) | not frozen | renames the calculation | same | ✅ |
| Status chip, "Version n", "n devis ouvert(s)" | always / version>1 / open quotes>0 | info | — | ✅ |
| Client + Changer | customer set, not frozen, no quote yet | clears the customer to pick another | picker | ✅ |
| Client picker (PartnerPicker "Nom du client") | no customer, not frozen | searches customers; pick = sets customer | same | ✅ |
| Nouveau client « … » | no customer, text ≥2 chars, `partners.edit` | `customers.create` (prospect) then sets it as customer | same | ✅ |
| Nouvelle version (in the "figé" banner) | frozen | opens "Pourquoi une nouvelle version ?" (optional reason, ≤300 chars) with **Créer la version** / **Annuler**. `calc.revise`: copy, version+1, old quote never touched | editor of the new version | ✅ |
| "Raison de cette version : …" note | version >1 | info | — | ✅ shown on version 2 |

Mesures (measures asked of the métreur)
| Control | When | What it does | Test |
|---|---|---|---|
| One numeric box per measure (label FR/AR, unit) | model has measures; not frozen | saves the quantity; bad number: "Écrivez un nombre (par exemple 12,5)." | ✅ |

Lignes (sections, groups, lines)
| Control | When | What it does | Goes to | Test |
|---|---|---|---|---|
| Group title / section block (bordereau no., title, per-unit quantity "Quantité de l'ouvrage") | always (edit if not frozen) | per-unit sections show "Les lignes ci-dessous sont pour 1 <unité>." and, with `calc.price`, Coût unitaire / Coût / Prix | — | ✅ |
| Ajouter une section | not frozen | adds "Nouvelle section" | same | ✅ |
| Ajouter une ligne (drop-down: Matière, Main-d'œuvre, Engin, Sous-traitance, Transport, Autre, Pourcentage) | not frozen | adds a line of that kind | same | ✅ |
| Line row: Ligne (label), Quantité (typed / formula inputs), Résultat, Coût unitaire (DH), Coût, source badges (qty: Saisi, Formule, Collé, Mosaid IA, Copié du devis, Modèle; cost: Produit fabriqué, Saisi, Stock (CMUP), Dernier achat, Achat, Meilleur achat, Fournisseur, Bibliothèque, Tarif, Base de prix Mosaid), "Fabriqué", "Non utilisé", "Coût manquant", "Prix manquant" | always (money columns need `calc.price`) | edit quantity, unit cost; Pourcentage lines: "Pourcentage" box (hidden to métreur: "Pourcentage fixé par le responsable") | — | ✅ |
| Avancé > Formule | `calc.templates`, not frozen | edits the line's quantity formula (errors: "Formule mal écrite", "Nom inconnu", "Division par zéro", "Boucle entre lignes" ...) | — | ✅ |
| Actions de la ligne (⋯) > Article du stock | material line, not frozen | opens item picker (search "Nom, code ou code-barres", shows "En stock", "Sans valeur", cost); pick = sets item, label and unit; **Fermer** | Inventaire item (read) | ✅ |
| ⋯ > Prix depuis mes achats | `calc.price` + `purchase_prices.view`, not frozen, not Pourcentage | purchase picker with period 30/90/365 jours: "Dernier prix payé", "Coût moyen du stock", "Meilleur prix", or one purchase line; **Fermer** | sets unit cost and source | ✅ |
| ⋯ > Enlever | not frozen | removes the line | — | ✅ |
| Modifier / Mettre le prix / Fermer (phone card) | phone | opens the card's boxes | — | ✅ |
| Base de prix Mosaid (picker inside a material line) | `calc.price`; search ≥2 letters; "Afficher les estimations" tick shows estimates with a warning | lists market prices (levels: Données clients, Référence, Estimation); **Utiliser** = `calc.price_base_use_line` (only same unit, not for TTC stock) | sets cost, source "Base de prix Mosaid" | ✅ |
| Listes de prix fournisseurs picker | `calc.price`; line open | choose a "Liste de prix de ce calcul" (`calc.price_list_select`), search rows, **Utiliser ce prix** (`calc.price_list_use_line`: price copied with its date; later list changes do not move the line); "Importer une liste" link if none | Listes de prix | ✅ |
| "Prix de votre dernier achat … Utiliser" (own hint) | line has an item, `purchase_prices.view` | takes last purchase price (`calc.own_hints`) | sets cost | ⚠️ the hint « D'après vos données : dernier achat … Utiliser » never showed: calc.own_hints returns nothing for an item bought through a posted goods receipt (it reads supplier-bill prices in the line unit); not tested with a bill |
| Produit fabriqué (link) > product select > **Utiliser … pour 100 unités à n fabrications** | owner, plan Pro/Marchés, material line, not frozen | `products.cost_for_calc` / `products.apply_calc_cost`: takes the real factory cost of a product. Note: cost already holds overhead. "Aucun coût de fabrication disponible…" if none | line cost set | ✅ |

Tarifs step (`calc.price`)
| Control | What it does | Test |
|---|---|---|
| Rate boxes (one per rate the lines need, per unit) | `calc.rates_save`: writes the company rate (Mes tarifs) | ⚠️ the « libre » model needs no rate |
| Base de prix Mosaid hint + **Utiliser** | `calc.price_base_use_rate`: copies market price into the rate (not for TTC stock) | ✅ |
| Mettre mes tarifs sur les lignes | `calc.apply_rates`: fills lines with the company's rates (primary button when lines miss a cost) | ✅ |

Résultat step (`canSell`; money needs `calc.price`)
| Control | When | What it does | Test |
|---|---|---|---|
| Big price (or "À chiffrer" for a métreur), "Prix par <unité>" | always | shows price HT; cost; margin with traffic light: "Bonne marge" / "Marge juste" / "Marge trop basse" / "Ajoutez les prix pour voir la marge" | — | ✅ |
| Marge chips (Habituelle xx %, other %s) | `calc.price`, not frozen | `calc.price_set` rateBp | same | ✅ |
| Appliquer le minimum | price under the company's "prix minimum d'un chantier" | sets the wanted price to the minimum | same | ✅ |
| Plus d'options: Coefficient, Marge calculée (Sur le prix de vente / Sur le coût), Marge (% du prix de vente) / Majoration (% du coût), Taux, Remise au client (%), Prix voulu (HT), Arrondi du prix (Pas d'arrondi, Au 1/10/100 DH), per section Marge (%) and "Le client voit" (Chaque ligne / Une seule ligne / Caché (réparti)) | `calc.price`, not frozen | `calc.price_set` | same | ✅ |
| Aléas / risque panel | `calc.price` | box "Taux (%)", "Raison (facultatif)", **Ajouter la ligne Aléas / risque**: adds a Pourcentage line in an "Aléas" section. Order of markups: pertes, frais généraux, aléas/risque, marge, arrondi | adds line | ✅ |
| Et si… panel | `calc.price`, costs exist | percent change per cost category (Matières, Main-d'œuvre, Sous-traitance, Engins et machines, Transport, Frais généraux, Aléas / risque, Autre), quick chips, live recompute nothing saved ("Rien n'est enregistré."); **Remettre à zéro**; reason; **Créer une version avec ces changements** (`calc.whatif_version`) | new version editor | ✅ |
| Versions de ce calcul panel | `calc.price`, version list | rows "Version n · état", quote number, reason ("Raison non indiquée"), **Ouvrir**; "Comparer deux versions" with Version de départ / Version à comparer (`calc.compare`: totals, par catégorie de coût, par section, lignes qui ont changé, "Écart", status Sans changement / Changé / Ajouté / Supprimé) | other version's editor | ✅ |

Devis step
| Button / link | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| À chiffrer : envoyer au responsable | not `canPrice` or "to price" blocker, not frozen, not abandoned | `calc.ask_price`: creates an activity for the manager ("il le voit dans ses activités"); second press: "Déjà envoyé au responsable" | activity (Accueil/Activités) | ✅ |
| Quote preview: customer lines (qty × unit price, discount), Total HT / TVA / Total TTC | `canSell` | `calc.quote_preview`; "Prix demandé … prix obtenu … (prix unitaire arrondi)" with **Prix exact en forfait**; "Choisissez le client pour voir le prix exact du devis." | — | ✅ |
| Avant de faire le devis (checks and blockers) | blockers exist | list: Ligne sans prix, Prix manquant (article sans coût), Quantité négative, Ligne à corriger, Unité différente de l'article, Frais « à tout ce qui précède »…; blockers: Le calcul est figé / abandonné / Des lignes sont à corriger / Des prix ou des coûts manquent / Rien à montrer au client / Plus de 200 lignes / Choisissez le client / Un prix de vente manque; each check has **Voir « <ligne> »** which jumps to the line and focuses its price box | line | ✅ |
| Nouveaux prix dans vos achats: **Appliquer** / **Tout appliquer** | `calc.price` + `purchase_prices.view`, not frozen, a newer purchase price exists (`calc.refresh_costs`) | takes the new unit cost(s) | lines | ✅ |
| Ouvrir le devis <n°> | a quote is linked | — | Ventes › Devis record | ✅ opens Ventes › Devis |
| Annexe du devis (PDF) · Annexe en français (PDF) · Annexe en arabe (PDF) | a quote exists, `sales.view` | `POST /v1/calc/:id/annex`: customer-safe annex; the server files it with the quote (Documents of the quote); FR/AR links = other language on demand, not stored | PDF download | ✅ |
| Fiche interne (PDF) | `calc.price` | `POST /v1/calc/:id/sheet`: owner's sheet with costs, margins; never stored or attached | PDF download | ✅ |
| Faire le devis | `calc.price` + `sales.manage`, not frozen, no quote yet (or quote still draft) | `calc.to_quote`: builds the customer lines and creates a Ventes draft quote, writes cost and real margin on it, stores the link; the calculation goes to Devis fait. Under the minimum margin only the owner may confirm ("Seul le propriétaire peut confirmer une marge sous le minimum."). If an older version's quote is open: radio **Remplacer et annuler l'ancien devis** / **Garder les deux** | quote draft; if the calc came from Ventes, goes to the quote; else button "Ouvrir le devis" | ✅ |
| La marge est sous votre minimum. Faire le devis quand même ? **Confirmer** | margin under minimum | re-sends with confirmLowMargin | quote | ✅ |
| Mettre à jour le devis | quote linked and still draft | `calc.update_quote`: rewrites the quote's lines. After a change: "Le calcul a changé depuis le devis : « Mettre à jour le devis » avant de l'envoyer." | quote | ✅ |
| Ouvrir le devis (after making it) | after Faire le devis | — | Ventes › Devis | ✅ |

After the quote is accepted (calc status Gagné) a **connections panel** shows at the top of the editor (owner only, `useBridgeRights`):
| Button | When | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Comparison "Prévu et réalisé" (Poste / Coût prévu / Coût réel, par lot, articles en stock, "Marges du chantier ou du projet" with Par affaire / Par modèle) | owner, plan Pro/Marchés, a project is linked | `projects.calc_compare` / `projects.calc_margins` (estimated margin, quoted margin HT, margin on real costs, invoiced HT net of credit notes) | — | ⚠️ no project yet: checked right after « Affecter le budget » below |
| Créer le projet / chantier: project picker "Nouveau projet" or open project + **Affecter le budget au projet** | no project yet, `projects.manage` | `projects.budget_from_calc`: budget lines on the project (error if project already has budget lines or lots) | Projets | ✅ |
| **Créer les lots du chantier** | `sites.manage` | `project_lots.seed_from_calc` | Chantiers / Projets lots | ✅ |
| **Préparer les achats** (expand) → per line: article, supplier, "Prix d'achat unitaire HT (DH)", "TVA (%)", "Ne pas acheter cette ligne"; **Créer les commandes brouillon** | `purchases.manage` + `stock.view_movements` | `purchase_orders.calc_plan` then `purchase_orders.create_from_calc`: draft purchase orders (stock on hand deducted from need; one invoice per subcontract line) | Achats › "Ouvrir la commande n" links (/a/achats/demandes/<id>) | ✅ |
| **Préparer les fabrications** | project exists, `production.manage`, plan Pro/Marchés | `runs.create_from_calc`: manufacturing orders linked to the project; then "Ordres de fabrication liés au projet : n" | Fabrication › Ordres | ✅ |

Marchés link (editor opened with `?tender=`): **Reporter les coûts unitaires au bordereau** (owner, plan Marchés, `tenders.manage`): `tender_lines.cost_from_calc` writes unit costs on the tender's bordereau ("Coûts unitaires reportés : n"; error "La ligne N° x n'a pas de quantité dans le bordereau").

## Tarifs — Mes tarifs  (route /a/calculateur/tarifs; `calc.price` + `costs.view`, not site-scoped)
List: table Tarif / Montant (DH) per unit / Origine ("Saisi le …", "Importé le …", "Base de prix Mosaid, le …"). Empty: "Aucun tarif".
| Control | What it does | Test |
|---|---|---|
| Ajouter un tarif form: Nom en français, Nom en arabe, Type (Main-d'œuvre, Engin, Sous-traitance, Transport, Matière, Frais généraux, Autre), Unité, Montant (DH); **Enregistrer** | `calc.rates_save` | ✅ |
| Base de prix Mosaid hint per row + Utiliser | copies the market price into the rate | ✅ |

## Articles sans valeur  (route /a/calculateur/sans-valeur; `calc.price` + `costs.view` + `purchase_prices.view`)
List: Article / En stock / Dernier prix d'achat ("Jamais acheté"). Items with stock but cost 0 or unknown; the Calculateur never uses them at 0 DH. Read only: no write (no cost-correction step exists), the text sends the person to Inventaire. Empty: "Tous vos articles ont une valeur". No buttons.

## Listes de prix — Listes de prix fournisseurs  (route /a/calculateur/listes-prix; `calc.price` + `costs.view`)
List: one entry per supplier and date, with "Articles : n", "Fichier : …".
| Button | When | What it does | Goes to | Test |
|---|---|---|---|---|
| Importer une liste | user can import (`canImport calc_price_list`) | opens the generic import wizard (Excel/CSV, choose columns, errors line by line before validating) | Import wizard (loaded route) | ✅ |
| Imports récents | same | opens recent imports | Import wizard | ✅ |
| (note) "Importer un fichier demande le droit d'importer des données." | no import right | info | — | — not tested (needs a user without the import right) |
| Voir les articles / Masquer les articles | per list | folds rows; search "Chercher une référence ou une désignation"; row shows Réf., price HT per unit, TVA, supplier, date | — | ✅ |
Empty: "Aucune liste de prix". Old lists are kept; no price is applied without the user's agreement.

## Réglages  (route /a/calculateur/reglages; `calc.price` + `costs.view`)
Form (`calc.settings_save`): Marge calculée (Sur le prix de vente / Sur le coût), Marge par défaut (%), Marge minimum (%) (under it the margin turns red and the quote needs the owner's confirmation; 0 = no alert; default 10 %), Prix minimum d'un chantier (DH), Arrondi du prix, tick **Contribuer à la Base de prix Mosaid** (anonymous medians of ≥5 companies; owner can stop it), **Enregistrer** ("Enregistré"; "Vérifiez les nombres (marge sur prix de vente : 95 % au plus)").

## Flows
- `Ventes Devis (nouveau) --Calculer avec le Calculateur de devis--> Calculateur › Calculs (modèles, client et titre en état de navigation) --tuile--> Calcul (Brouillon) --Mesures/Lignes/Tarifs--> Résultat --Faire le devis--> Ventes devis brouillon (Calcul: Devis fait) --Envoyer--> calcul figé (Envoyé) --Nouvelle version--> Calcul v2`
- `Ventes Devis brouillon --Calculer cette offre--> Calcul (copie du devis, origine quote_copy)`; `Ventes Devis --Ouvrir le calcul / Détacher du calcul / Annexe du devis (PDF)`
- `CRM carte --Calculer--> Calculateur (tuiles) --> Calcul lié à l'opportunité; CRM onglet Calculs --lien--> Calcul`
- `Marchés appel d'offres --Calculer ce bordereau--> Calcul ?tender= --Reporter les coûts unitaires au bordereau--> bordereau (coûts)`
- `Calcul Gagné --Affecter le budget au projet--> Projets (budget) --Créer les lots du chantier--> lots --Préparer les achats--> Achats demandes brouillon --Préparer les fabrications--> Fabrication ordres --> Prévu et réalisé / Marges`
- `Calcul sans prix (métreur) --À chiffrer : envoyer au responsable--> activité du responsable --> responsable ajoute les prix --> Faire le devis`
- `Listes de prix --Importer une liste--> import --> ligne du calcul --Utiliser ce prix--> coût de ligne`
- `Mosaid IA --Décrire le travail / Lire un bordereau / Lire une liste de prix--> proposition --Appliquer / Enregistrer--> calcul / liste de prix`
- Record-links: a `calc_estimate` record opens /a/calculateur/calculs?id=<id>.

Not in UI (op exists): `calc.abandon` (state Abandonné), `calc.attach` / `calc.detach_file` (calculation attachments), `calc.list`/`calc.stats` are read by the Accueil tiles (CalcTiles), not by this app.


## Results of every check (including extra checks beyond the table rows)
- ✅ Nouveau (control panel)
- ✅ Nouveau calcul (big button)
- ✅ Tile (model name
- ✅ Autres métiers
- ✅ Recent card (title
- ⚠️ Calcul pour l'opportunité: covered by the Ventes → Calculateur path below
- ⚠️ **Mosaid IA block**: the block is drawn only when a help is ON: none is on for the test company; the guarded states need a live AI (not testable here)
- ✅ Nom du calcul (text box)
- ✅ Client picker (PartnerPicker
- ✅ Client + Changer
- ✅ Nouveau client « … »
- ✅ Status chip
- ✅ One numeric box per measure
- ✅ Ajouter une section
- ✅ Ajouter une ligne (drop-down
- ✅ Line row: Ligne (label)
- ✅ Line row: Quantité
- ✅ Line row: Coût unitaire (DH)
- ✅ Avancé > Formule
- ✅ Actions de la ligne (⋯) > Article du stock
- ✅ Actions de la ligne (⋯) > Prix depuis mes achats
- ✅ Actions de la ligne (⋯) > Enlever
- ✅ Listes de prix fournisseurs picker
- ✅ Base de prix Mosaid (picker inside a material line)
- ⚠️ "Prix de votre dernier achat: the hint « D'après vos données : dernier achat … Utiliser » never showed: calc.own_hints returns nothing for an item bought through a posted goods receipt (it reads supplier-bill prices in the line unit); not tested with a bill
- ✅ Produit fabriqué (link)
- ⚠️ Rate boxes (one per rate the lines need: the « libre » model needs no rate
- ✅ Mettre mes tarifs sur les lignes
- ✅ Big price (or "À chiffrer"
- ✅ Marge chips
- ✅ Appliquer le minimum
- ✅ Plus d'options
- ✅ Aléas / risque panel
- ✅ Et si… panel
- ✅ Versions de ce calcul panel
- ✅ Quote preview: customer lines
- ✅ Avant de faire le devis (checks and blockers)
- ✅ Nouveaux prix dans vos achats
- ✅ Fiche interne (PDF)
- ✅ Faire le devis
- ✅ Ouvrir le devis (after making it)
- ✅ Annexe du devis (PDF)
- ✅ Annexe en français (PDF) · Annexe en arabe (PDF)
- ✅ Mettre à jour le devis
- ✅ Nouvelle version (in the "figé" banner)
- ✅ Ajouter un tarif form
- ✅ Base de prix Mosaid hint per row + Utiliser
- ✅ Articles sans valeur (read only, no button)
- ✅ Listes de prix: Importer une liste / Imports récents / Voir les articles
- ✅ Réglages
- ✅ À chiffrer : envoyer au responsable
- ✅ Mesures (métreur): quantities only
- ✅ Faire le devis
- ✅ La marge est sous votre minimum. Faire le devis quand même ? **Confirmer**
- ⚠️ Comparison "Prévu et réalisé": no project yet: checked right after « Affecter le budget » below
- ✅ Créer le projet / chantier: project picker
- ✅ **Créer les lots du chantier**
- ✅ **Préparer les achats** (expand)
- ✅ **Préparer les fabrications**
- ✅ Comparison "Prévu et réalisé" (after budget)
- ✅ Calcul pour le devis de … (banner)
- ✅ Ventes Devis brouillon --Calculer cette offre
- ✅ Group title / section block
- ✅ Marché link: Reporter les coûts unitaires au bordereau
- ✅ Phone wizard: Précédent / Suivant (Mesures, Lignes, Tarifs, Résultat, Devis)
- ✅ Modifier / Mettre le prix / Fermer (phone card)
- ✅ Arabic: screens show no raw key and no Arabic-Indic digit
