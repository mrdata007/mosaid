> **Function test 2026-12-11 (continued run)** · branch test/functions-rh-shell, real API + production web build + fake inbox reader · ✅ 5 · ❌ 0 · ⚠️ 6 · — 0. Column « Test »: ✅ works · ❌ confirmed app bug (screenshot in docs/functions/shots/) · ⚠️ works with a remark, or not driven (said in the cell) · — not testable / not in live.

# Vérification
Menu: À vérifier / Historique
Source: web/src/apps/verification/*, i18n fr/verification.json, contract `checks.*`. The « Checker » (Vérificateur): a second person re-reads what someone else entered and approves or refuses it. Tile and both screens need `text.check`. The same right draws the Checker counter in the top bar (see shell.md). The person who asked the check (or typed the bill) cannot decide it, except the owner, who then shows as « Auto-approuvé » (server rule, 403 `forbidden_role`: « Refusé par le serveur : vous avez vous-même demandé cette vérification… »).

Check states: **En attente → Approuvée / Refusée / Remplacée** (Remplacée = the subject changed and a new request replaced it).
What can be checked (« Objet »): Informations légales de la société · Fiche client · Fiche fournisseur · Première facture d'un client · Facture fournisseur sans pièce · Identité d'un ouvrier · Offre d'un appel d'offres · Caution bancaire · Certificat de qualification · Conditions d'un marché · Décompte approuvé par le maître d'ouvrage · « Type non pris en charge » (a type this version does not know: nothing can be decided).

## À vérifier — the waiting queue  (route /a/verification/attente)
Count line « N demandes ». Filters: search « Rechercher un contact ou une référence fournisseur », select « Type » (Tous les types or one object type), select « Demandé par » (Tout le monde or a person), select « Âge » (Toutes / Moins de 24 h / Plus de 3 jours / Plus de 7 jours), **Effacer les filtres**. Table columns: (checkbox, contact cards only), Type (button), Objet (contact name, or supplier · reference + Total TTC for a bill, or worker / tender / contract label; hidden contact names read « Nom du contact indisponible »), Demandé par, Demandé le, Attente (« Aujourd'hui » / « N jours », highlighted at 7 days or more). Pager 50 per page. Empty: « Rien à vérifier. — Les demandes arrivent ici : fiches clients et fournisseurs, factures sans pièce, identités des ouvriers, offres et cautions des appels d'offres. » or « Aucune demande ne correspond à ces filtres. »
| Button / link (FR label) | When visible (state, permission) | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| (row or Type button click) | any row | opens the review screen of that check | `?c=<checkId>` (below) | ✅ |
| Sélectionner cette page (header checkbox) / row checkbox | contact cards only (Fiche client / Fiche fournisseur); other types show « À vérifier individuellement » | selects cards for a batch (max 2000) | – | ✅ |
| Sélectionner les N fiches correspondantes | more matching contact cards than selected | selects every matching client / supplier card across pages (`checks.bulk_ids`) | – | ⚠️ not tested in this pass: no automated check written for this row |
| Bar « N fiche(s) sélectionnée(s) »: Désélectionner | selection not empty | clears | – | ✅ |
| Approuver la sélection | selection not empty | dialog listing counts by type, **Confirmer** → sends chunks of 100 (`checks.decide_many`); progress « n / total », **Arrêter**; result « N approuvées / N refusées / N ignorées » with per-card outcomes (« Modifiée depuis son affichage », « Déjà décidée », « Vous avez demandé cette vérification », « Fiche introuvable », « À vérifier individuellement ») and links back to each card; **Réessayer** after an interruption; **Retour à la liste** | contacts approved | ✅ |
| Refuser la sélection | selection not empty | same dialog with required « Motif » (max 500 characters) | contacts refused | ⚠️ not verified: the test script stalled on this row (locator.click: Timeout 10000ms exceeded. / Call log: / - waiting for getByRole…); cause not triaged, not a confirmed app bug |

## Review screen — one check  (route /a/verification/attente?c=<id>; also reachable from Historique)
Breadcrumb « À vérifier › <name> » (or « Retour à la liste »). Header: object, who asked and when (« Demandé par <nom> le <date> »), after a decision « Décidé par <nom> le <date> », status badge (En attente / Approuvée / Refusée / Remplacée), banner « Auto-approuvé : … » (also « sans pièce scannée » for a bill). A content banner appears if the subject was modified since the request: « Approbation impossible : refusez cette demande ; une nouvelle demande sera créée pour le nouveau contenu. » (Approuver is then disabled). Body by object:
- **Facture fournisseur sans pièce**: Fournisseur, Référence, Date de facture, Échéance, Total TTC, TVA, Saisie par, Pièce (« Sans pièce : aucun scan joint, saisie à la main. » / button « Ouvrir la pièce » loaded in the page; needs purchases access: « La pièce n'est visible qu'avec l'accès aux achats… »); lines table (Description, Quantité, Prix unitaire, TVA, Total; credit-note reason, off-invoice discount, return reason); « Lignes au moment de la demande » compared with now; duplicate warning (« Doublon : ce fournisseur a déjà une facture comptabilisée avec ce numéro… » — cannot be confirmed even if approved: refuse).
- **Identité d'un ouvrier**: Nom, CIN, N° CNSS compared « Demandé / Maintenant » (« Modifié depuis la demande »), Photo du visage, Photo de la pièce d'identité (visible only while waiting), privacy note.
- **Fiche client / fournisseur**: Nom, Raison sociale, ICE (« 15 chiffres » ok / « L'ICE doit comporter 15 chiffres. » / « ICE non renseigné. »), RC, IF, Patente, Adresse, Ville, Téléphone (current state only: « Vous voyez la fiche telle qu'elle est maintenant. »).
- **Première facture d'un client**: Client, Numéro, Brouillon, Date de facture, Total TTC, « C'est la première facture de ce client : relisez son nom et son ICE. », and « Justificatifs des lignes à 0 % » (exemption article / out-of-scope reference per line).
- **Informations légales de la société**: forme juridique, capital social, e-mail, banque, RIB, ICE / RC / IF etc., asked vs current.
- **Appels d'offres / caution / certificat de qualification** (Marchés): tender file with price schedule (« Pièces prêtes : x sur y », no cost shown, lots), guarantee (amount, bank, reference vs the bank's paper) and qualification (compare with the certificate); link « Ouvrir dans Documents » to the paper; « Demandé sur la version n ; la version actuelle est la m. »
- **Conditions d'un marché / Décompte approuvé**: contract terms (days, months, basis TTC / HT, penalties per day…) to compare with the CPS; decompte (n°, « Travaux arrêtés au », « Approuvé le », cumuls HT / TTC, Retenue de garantie, Pénalités, Net cumulé, Net de la période, « Le net saisi correspond aux chiffres » Oui / Non).
| Button / link (FR label) | When visible (state, permission) | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Approuver (primary) | check En attente, object readable, subject not changed since the request, not the requester (except owner), `text.check` | `checks.decide` approve (company legal info: `checks.decide_company_legal`, PIN asked; approving switches official invoicing on); toast « Vérification approuvée. »; the subject becomes verified (e.g. the supplier bill can then be confirmed, the contact stops being flagged) | status Approuvée; back to the queue | ⚠️ not verified: the test script stalled on this row (expect(page).not.toHaveURL(expected) failed / Expected pattern: not /c=/ / Rec…); cause not triaged, not a confirmed app bug |
| Refuser | check En attente | dialog « Refuser la vérification » (« Expliquez en quelques mots ce qui ne va pas : le demandeur le lira. »): required « Motif » (max 500), **Refuser** / Annuler; toast « Vérification refusée. » | status Refusée; requester sees the reason | ⚠️ not verified: the test script stalled on this row (locator.click: Timeout 10000ms exceeded. / Call log: / - waiting for getByRole…); cause not triaged, not a confirmed app bug |
| Réessayer | after a network failure | resends the decision (same event) | – | ⚠️ not tested in this pass: no automated check written for this row |
| Ouvrir la fiche | the record has a screen and the person may open it | opens the subject record | Comptabilité › Factures fournisseurs / Factures / Clients / Fournisseurs, Marchés (Appels d'offres, Cautions, Contrats, Décomptes), Employés › Employés › <id> | ✅ |
| Retour à la liste | decided / not found | back to the queue | – | ⚠️ not verified: the test script could not drive this row in this pass (selector or earlier state); not a confirmed app bug |
Refusals said in French: déjà traitée, stale (« Ce dossier a été modifié depuis son ouverture : rechargez la page… »), forbidden, network.

## Historique — decided checks  (route /a/verification/historique)
Same page layout with decided checks: columns Type, Objet, Demandé par, Statut (Approuvée / Refusée / Remplacée, plus « Auto-approuvé », the note, « Décidé dans un lot de N »), Décidé par, Décidé le. Filters: search, Type, Demandé par, **Toutes les décisions / Approuvée / Refusée**, Décidé par, **Du / Au** dates, sort « Plus anciennes / Plus récentes ». No batch selection. Row → the same review screen (read-only). Empty: « Aucune décision pour l'instant. »

---
## Flows
`Employés › fiche (CIN / n° CNSS modifiés) | Pointage › Accepter un journalier --> À vérifier (Identité d'un ouvrier) --Approuver / Refuser--> Vérifiée / Refusée (fiche employé: bandeau)`
`Contacts / Comptabilité: nouvelle fiche client ou fournisseur --> À vérifier (Fiche client / fournisseur) --Approuver la sélection (lot)--> fiche vérifiée`
`Comptabilité › Factures fournisseurs (saisie sans pièce) --> À vérifier --Approuver--> la facture peut être confirmée (PIN)`
`Ventes: première facture d'un client --> À vérifier --Approuver--> facture confirmable`
`Marchés: offre, caution, certificat de qualification, conditions du marché, décompte approuvé --> À vérifier --Approuver--> étape suivante du dossier`
`Paramètres › Sociétés (informations légales) --> À vérifier (Informations légales de la société) --Approuver (PIN)--> facturation officielle activée`
`Barre du haut: compteur « N À vérifier » --> Vérification › À vérifier` ; `Ouvrir la fiche --> app du dossier`


## Arabic and phone pass (2026-12-11)
Arabic desktop and phone: /a/verification/attente and /historique pass the automatic checks. Screenshot looked at: ar-phone verification/attente (cards, checkboxes, « الفلاتر » button, counts Western, OK).
