# Chantiers
> Function test 2026-12-11 · commit tested `8af909836` · table rows: ✅ 14 · ❌ 0 · ⚠️ 0 · — 2

Menu: Chantiers / Sur le chantier / Demandes

Source: `web/src/apps/chantiers/`, labels `i18n/fr/chantiers.json`. Mosaid only (no Odoo reference). A chantier IS a project (same id) with an address, lots, a team and a site store; the project's own screens stay in Projet. The tile needs `sites.view` (the "construction pack" company setting is not wired yet, so today the tile follows `sites.view`). Every read follows the database's site row rule: a site the person may not see is absent from lists. Writes are the server's (`sites.manage`, `site_requests.draft`, `purchases.manage`, `stock.post` + PIN).

## Chantiers — site list  (route /a/chantiers/chantiers)  `sites.view`
List (`chantiers.list`): columns N° (year-number), Chantier, Ville, Chef de chantier (avatar), Avancement, Demandes (open material requests, red when >0), Début (shown optional), Statut (project status badge: Brouillon / Accepté / Clôturé / Annulé). Filters: Mes chantiers, En cours (default), Archivés. Group by: Ville, Statut. Search: Chantier, Ville. Views: kanban (default; card = name, subtitle, progress bar "Avancement n %", status badge, "n demande(s)"), list.
Buttons on the list: **Nouveau** (`sites.manage`) opens the dialog "Nouveau chantier" (list URL `?new=1`).

### Dialog: Nouveau chantier  (M-CW-11)
Fields: **Projet** (select an open project, or "Nouveau projet" when the person has `projects.manage`), **Nom du chantier** (placeholder "par ex. Villa Bouskoura"; "Choisissez un projet ou saisissez un nom." if both empty), Ville, Adresse, **Stock du chantier** mode (Utilisé à la réception = "direct": what is received on site counts as used at once, e.g. sand, cement; or Stock suivi = stays in the site store until "Utilisé"), **Lots** (ticked default lots: Terrassement, Gros œuvre, Étanchéité, Menuiserie, Électricité, Plomberie, Revêtements, Peinture, VRD). Buttons **Créer le chantier** / **Annuler**. `chantiers.create`: makes the site, its site store (location), its Drive folders and the lots.
Result panel "Fait — et ensuite ?": "Le chantier est créé. Trois choses à faire pour bien démarrer" with links: **1. Fixer le budget** (needs `projects.manage`, goes to Projet › the project), **2. Ajouter l'équipe** (`sites.manage`, goes to the chantier form), **3. Démarrer le pointage** (`attendance.draft`, goes to Pointage › Appel), and the button **Ouvrir le chantier**.

### Record: Chantier — states (the project's): Brouillon → Accepté → Clôturé (side: Annulé)  (route /a/chantiers/chantiers/<projectId>)
Header fields: Avancement (read only, physical progress), Adresse, Ville, Région, Chef de chantier (employee), Contact client, **Stock du chantier** (Utilisé à la réception / Stock suivi, with its help text), **Avancement calculé** (Par lots / Par bordereau), Début prévu, Fin prévue. Banners: "Chantier archivé"; "Le projet de ce chantier est clôturé ou annulé : lecture seule." Edit needs `sites.manage` (saving = `chantiers.update`).
| Button / link (FR label) | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Projet (smart button) | saved site | opens the underlying project | Projet › Projets record | ✅ |
| Demandes (smart button, count of open requests) | saved site | inert (counter only) | — | ✅ |
| Équipe (smart button, member count) | saved site | inert (counter only) | — | ✅ |
| Archiver (gear menu) | `sites.manage`, not archived | confirm "Archiver ce chantier ?" ("Il ne sera plus dans la liste « En cours ». Rien n'est supprimé."); `chantiers.update archived` | site leaves « En cours », banner | ✅ |
| Désarchiver (gear menu) | `sites.manage`, archived | un-archives | same | ✅ |
| Import of the site stores' opening stock (gear menu, `site_opening_stock`) | not archived, `data.import` (+ pack) | opens the Excel import wizard | Import | ✅ |
Tabs:
- **Lots** (all tabs load only when opened): table N°, Lot, Montant prévu (only with `costs.view`), Avancement. Buttons per lot **Avancement** (`sites.manage`): dialog "Avancement du lot <x>" with "Avancement (%)" 0-100 (`project_lots.set_progress`); **Ajouter un lot** (dialog "Nouveau lot": Lot, Montant prévu; `project_lots.save`). Empty: "Aucun lot".
- **Avancement financier** (`costs.view`): "Coûts par lot" table (Lot, Montant prévu, Coût réel, Non affecté, Coût total du chantier); list "Coûts à affecter" (sources: Feuille de temps validée, Mouvement de stock, Pièce fournisseur, Dépense) with **Affecter un lot** (`sites.manage` + `costs.view`): dialog picks the lot (`chantiers.assign_lot`).
- **Équipe**: "Seuls les membres de l'équipe voient ce chantier." table Personne / Rôle (Chef de chantier, Conducteur de travaux, Magasinier, Lecture seule) with **Retirer**; add: **Choisir une personne** + role + **Ajouter**; **Enregistrer l'équipe** (`chantiers.set_members`, `sites.manage`, not archived).
- **Stock du chantier** (the site store): mode line; list of items at the site (Article, Lot, Quantité). Per row (needs `stock.post`, site not archived/closed; **PIN asked**): **Utilisé** (dialog "Utilisé : <article>", Quantité utilisée, `site_stock.use`: out of the store at CMUP, cost goes to the project) and **Compter** (dialog "Compter : <article>", Quantité comptée, `site_stock.count`: one adjustment of counted minus ledger, a gap above 5 000 DH asks the PIN; "Même quantité : rien à corriger."). In "direct" mode, with `stock.view_movements`: section "Reçu et utilisé" listing receipts counted as used, with **Annuler la réception** (`site_stock.cancel_direct_receipt`, PIN, reason required: restores the site cost and cancels the receipt; refused if the material was used/counted/transferred after, or the receipt is tied to a confirmed supplier invoice). "Pas de stock de chantier" if the site has no store.
- **Demandes**: table N°, Demandé par, Pour le, Lignes, Statut; N° links to the request; button **Demander du matériel** (`site_requests.draft`, not archived) goes to the new request page.
- **Intervenants**: Architecte, Bureau d'études, Bureau de contrôle, Responsable sécurité (text fields).

## Sur le chantier — site chief's phone page  (route /a/chantiers/terrain, ?p=<projectId>, ?v=stock|demandes)  `sites.view`
Phone-first, big buttons with icon + word. Without ?p: "Mes chantiers — Choisissez le chantier." picker of the person's sites (a single site opens by itself; an office person with no team sees all sites: "Vous n'êtes dans l'équipe d'aucun chantier : vous les voyez en tant que responsable"); none: "Aucun chantier" with **Créer un chantier** (→ Nouveau chantier) or "Le bureau doit vous ajouter à l'équipe d'un chantier". Site home: name, city, progress bar, three big buttons:
| Button | When visible | What it does | Goes to | Test |
|---|---|---|---|---|
| Demander | `site_requests.draft`, site open (not archived/closed/cancelled) | starts a material request | Nouvelle demande (/a/chantiers/demande?p=) | ✅ |
| Demandes | always | shows this site's requests as cards below (number, status badge, date) | request record | ✅ |
| Stock | always | shows the site store below, with Utilisé / Compter for `stock.post` holders (PIN) | — | ✅ |
| Chantier introuvable | wrong id | "Ce chantier n'existe pas ou vous n'êtes pas dans son équipe." | — | ✅ |

## Demandes — material requests  (route /a/chantiers/demandes)  `sites.view`
List (`site_requests.list`): N° (display number), Chantier, Demandé par, Pour le, Lignes, Date (optional), Statut (Demandée / Commandée / Transférée / Refusée). Filters: Mes demandes, Demandée, Commandée, Transférée, Refusée. Group by Statut, Chantier. Search: Chantier, Article. Button **Nouveau** (`site_requests.draft`) goes to /a/chantiers/demande.

### Page: Nouvelle demande — "Demander du matériel"  (route /a/chantiers/demande, ?p=<projectId>; `site_requests.draft`)
Site picker if no ?p. One or more numbered lines: **Quoi ?** (free text, e.g. "ciment 50 kg") or **Article** from the catalogue ("Pas dans la liste"), **Quantité** with Moins / Plus, **Unité**, **Photo** (Photo / Envoi… / Enlever la photo; ≤5 Mo), **Enlever** (line). Buttons **Autre article** (adds a line), fields **Pour le** (date) and **Note**, **Envoyer** (`site_requests.draft`: "Demande envoyée", then opens the request). "Écrivez ce qu'il faut, choisissez un article ou prenez une photo." if empty. No price is ever shown to the site.

### Record: Demande de matériel — states: Demandée → Commandée / Transférée, or Refusée  (route /a/chantiers/demandes/<requestId>)
Fields (read only): Chantier, Demandé par, Pour le, Note, Demandé le, Décidé le, Décidé par. Tab **Articles** (lines), tab **Transferts** (when transfers exist, `stock.view_movements`: Article, Trajet "from → to", **Ouvrir le transfert**). Banner "Refusée : <note>".
| Button / link | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Commander (primary) | state Demandée, `purchases.manage` | dialog "Commander au fournisseur": Fournisseur, Livraison prévue, per line Article, Unité, Quantité, Prix unitaire, TVA (0 / 10 / 20 % only; "Chaque ligne requiert un article, une unité, une quantité, un prix et un fournisseur."). **Créer la demande de prix** = `site_requests.to_purchase_order`: a draft purchase order priced here; request goes Commandée | Achats › Bons de commande (/a/achats/bons/<id>) | ✅ |
| Transférer (primary) | state Demandée, `stock.post` (+ PIN) | dialog "Transférer de l'entrepôt au chantier": Depuis (warehouse), Quantité (base unit) per line; **Transférer** = `site_requests.to_transfer`: moves stock depot to the site store; request goes Transférée | Inventaire transfer(s) | ✅ |
| Refuser | state Demandée, `sites.manage` | dialog "Refuser la demande": Pourquoi ? (required) = `site_requests.decide refuse` | state Refusée | ✅ |
| Chantier (smart button) | always | opens the chantier | Chantier record | ✅ |
| Bon de commande (smart button) | after Commander, `purchases.view` | opens the purchase order | Achats › Bons de commande | ✅ opens the draft purchase order right after Commander; the smart button itself not clicked |
| Transferts (smart button, count) | after Transférer | opens the transfer (if one path) | Inventaire transfer | — not tested: the transfer made from the request was checked in stock, not through this button |
Refusals: "Cette demande a déjà été traitée. Rechargez la page.", "Le code PIN n'a pas été confirmé. Rien n'a été fait.", "Depuis le 1er janvier 2026, seuls les taux de TVA de 20 %, 10 % et 0 % s'appliquent".

## Flows
- `Chantiers --Nouveau (Nouveau chantier)--> chantier + magasin de chantier + lots + dossiers Drive --Fait — et ensuite ?--> Projet (budget) / Équipe / Pointage › Appel`
- `Chantier › Équipe --Enregistrer l'équipe--> le chef voit le chantier --> Sur le chantier`
- `Sur le chantier --Demander--> Nouvelle demande --Envoyer--> Demande (Demandée) --Commander--> bon de commande brouillon (Achats) --> réception au chantier --> (mode Utilisé à la réception: compté utilisé; Annuler la réception possible) / (Stock suivi: Utilisé)`
- `Demande (Demandée) --Transférer (PIN)--> transfert entrepôt → stock du chantier (Transférée) --Utilisé / Compter (PIN)--> coût sur le projet / écart de comptage`
- `Demande (Demandée) --Refuser (motif)--> Refusée (banner)`
- `Chantier › Lots --Avancement--> avancement du lot --> Avancement du chantier (par lots ou bordereau)`
- `Chantier › Avancement financier --Affecter un lot--> coût rattaché à un lot (feuille de temps validée, mouvement de stock, pièce fournisseur, dépense)`
- `Chantier --Projet--> Projet › Projets (budget, tâches, feuilles de temps)`; `Calculateur (calcul gagné) --Créer les lots du chantier--> lots du chantier`
- `Pointage › Appel` is reached from "3. Démarrer le pointage"; the project form's chantier links come from Projets.


## Results of every check (including extra checks beyond the table rows)
- ✅ Views: kanban + list
- ✅ Filters: En cours / Archivés / Mes chantiers
- ✅ Search
- ✅ Nouveau → dialog « Nouveau chantier » (Créer le chantier)
- ✅ Fait — et ensuite: Fixer le budget
- ✅ Fait — et ensuite: Ajouter l'équipe
- ✅ Fait — et ensuite: Démarrer le pointage
- ✅ Ouvrir le chantier
- ✅ Annuler (dialog Nouveau chantier)
- ✅ Nouveau chantier from an existing project (Projet select)
- ✅ Projet (smart button)
- ✅ Demandes (smart button, count of open requests)
- ✅ Équipe (smart button, member count)
- ✅ Archiver (gear menu)
- ✅ Désarchiver (gear menu)
- ✅ Import of the site stores' opening stock (gear menu)
- ✅ Tab Lots: Avancement (dialog) + Ajouter un lot
- ✅ Tab Équipe: Ajouter / Retirer / Enregistrer l'équipe
- ✅ Tab Intervenants
- ✅ Tab Avancement financier: Affecter un lot
- ✅ Tab Demandes: table + Demander du matériel
- ✅ Nouvelle demande: Envoyer (lines, quantity, photo-less, Autre article, Enlever)
- ✅ Commander (primary)
- ✅ Refuser
- ✅ Transférer (primary, PIN)
- ✅ Chantier (smart button) on a request
- ⚠️ Tab Stock du chantier: Utilisé (PIN) / Compter: Utilisé and Compter did not ask the PIN (the map says PIN asked: stale since 1320)
- ✅ Tab Stock du chantier: Reçu et utilisé / Annuler la réception (direct mode)
- ✅ Tab Intervenants: edit + save
- ✅ Sur le chantier: picker / Demander / Demandes / Stock
- ✅ Sur le chantier: Chantier introuvable
- ✅ Demandes list: filters, group, search, Nouveau
- ✅ Sur le chantier: picker of my sites (chef)
- ✅ Sur le chantier: Demander (chef, phone)
- ✅ Chef: no price (lots amount hidden)
