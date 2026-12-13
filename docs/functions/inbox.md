> **Function test 2026-12-11 (continued run)** · branch test/functions-rh-shell, real API + production web build + fake inbox reader · ✅ 16 · ❌ 0 · ⚠️ 6 · — 2. Column « Test »: ✅ works · ❌ confirmed app bug (screenshot in docs/functions/shots/) · ⚠️ works with a remark, or not driven (said in the cell) · — not testable / not in live.

# Boîte de réception
Menu: Boîte de réception / Propositions de Mosaid IA
Source: web/src/apps/inbox/*, i18n fr/inbox.json, contract `inbox.*`, `ai_drafts.*`. Mosaid only (no Odoo tile). The tile shows with `inbox.submit` (a sender: sees « Mes envois », no amounts) or `inbox.view` (the office: sees all). Other rights: `inbox.process` (create drafts, reclassify, reject, accept externals), `inbox.manage` (public upload links). Papers arrive from « Envoyé depuis Mosaid », WhatsApp, Lien d'envoi, E-mail, Partage mobile; Mosaid IA reads each one and proposes a draft; nothing is posted from here.

Item states (status bar **Reçu → Lu → À vérifier → Brouillon → Terminé**; also Rejeté, Échec de lecture, Non lu, En lecture). Document types (« Type »): Facture fournisseur, Bon de livraison, Paiement, Commande client, Autre, Illisible, Pas encore lu.

## Boîte de réception — list  (route /a/inbox/boite)
Left panel **Classement** (counts as bubbles): Tous (a sender-only person sees « Mes envois »), Reçus de l'extérieur (hidden for senders), Non lus, Factures fournisseurs, Bons de livraison, Paiements, Commandes clients, Autres, À vérifier; then **Liens d'envoi** (`inbox.manage`) and **Corbeille** (`inbox.submit` or `inbox.process`). List columns: Reçu le, Envoyé par, Type, Tiers, Référence, Montant TTC, Statut (badge); chip « Expéditeur externe » on documents from outside senders. 80 per page with « Page précédente » / « Page suivante ». Empty: « Aucun document ici. — Envoyez une photo ou un PDF de facture, de bon de livraison ou de reçu… »; « Aucun document dans ce filtre. »
| Button / link (FR label) | When visible (state, permission) | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Envoyer des documents (primary) | `inbox.submit` | dialog « Envoyer des documents »: **Choisir les fichiers** (photos JPEG / PNG / WebP or PDF, 5 Mo max per file, 10 pages max; all pages form ONE document), list « Pages choisies » with Retirer, Note (facultative); a banner says whether auto-reading is on (« Lecture automatique activée… » / « …désactivée sur ce serveur : le document sera gardé dans la boîte, mais pas lu »); **Envoyer** (uploads each page then `inbox.upload`), Réessayer, Annuler; toast « Document envoyé : il sera lu dans un instant. » | new item, status Reçu then Lu | ✅ |
| (row click) | any | opens the item | `?item=<id>` | ✅ |
| Liens d'envoi | `inbox.manage` | public upload links tab (below) | `?f=links` | ✅ |
| Corbeille | `inbox.submit` / `inbox.process` | bin tab (below) | `?f=bin` | ⚠️ not verified: the test script stalled on this row (expect(locator).toBeVisible() failed / Locator: getByRole('columnheader', { na…); cause not triaged, not a confirmed app bug |

### Corbeille (`?f=bin`)
Help « Les documents supprimés restent 30 jours ici. Passé ce délai, ils sont supprimés définitivement. » Columns: Supprimé le, par, Effacé définitivement le. Button **Restaurer** per row (`inbox.restore`; aria « Restaurer le document du <date> ») → back to the box. Empty « La corbeille est vide. »

### Liens d'envoi (`?f=links`, `inbox.manage`)
Help « Partagez un lien ou un QR code pour recevoir des factures ou bons de livraison sans compte Mosaid. » If the server disabled public links: « Les liens d'envoi publics sont désactivés sur ce serveur. »
| Button | What it does | Test |
|---|---|---|
| Autoriser la réception via liens publics (switch Activé / Désactivé) | `company.set_inbox_public` turns the public receiving on/off for the company | ✅ |
| Créer le lien (form « Nouveau lien d'envoi »: Libellé du lien, Validité (jours), Fichiers max / jour) | `inbox.links_create`; toast « Lien d'envoi créé. » | ✅ |
| Copier le lien | copies the public address (`/d/<token>`) | ✅ |
| QR code | dialog « QR code du lien d'envoi » (Fermer) | ✅ |
| Changer le lien | `inbox.links_rotate`: new address, the old one stops working | ✅ |
| Révoquer | `inbox.links_revoke` | ✅ |
Table: Libellé, État (Actif / Révoqué / Expiré), Envois, Expire le, Actions.

### Public page: Envoyer un document  (route /d/<token>, no login, FR / العربية switch)
For suppliers or anyone with the link. Tiles « Type de document »: Facture, Bon de livraison, Document RH, Autre. Buttons **Prendre une photo** / **Choisir un fichier** (« Changer » to replace), fields « Votre nom (facultatif) », « Téléphone (facultatif) », **Envoyer le document**. Result « Reçu — Votre document a bien été transmis à <entreprise>. » + **Envoyer un autre document**. Errors: link inactive, file too big (5 Mo), bad format, security scan refused, rate limit, daily link limit. The item lands in the box as « Reçus de l'extérieur » (needs Accepter / Refuser).

## Record: Document reçu — route /a/inbox/boite?item=<id>
Status bar Reçu › Lu › À vérifier › Brouillon › Terminé. Banners: reason the item waits (e.g. « Ce document a déjà été envoyé (même page). », « La lecture est douteuse : vérifiez les champs. », « Fournisseur inconnu : choisissez-le ou créez-le dans Achats. », « Quota mensuel de documents IA atteint… », « Lecture IA coupée : … (Paramètres › Documents acceptés) », « Trop de pages… », « PDF impossible à ouvrir… », and so on), reader state (« Lecture en cours par le lecteur automatique. », « La lecture automatique n'a pas abouti : relancez-la (« Relire »)… »), HR gate (« Classé automatiquement dans le dossier RH protégé : aucun modèle IA ne peut le lire. », « Ce document n'a pas de texte lisible… »), external sender (« Reçu d'un expéditeur externe : vérifiez le document puis cliquez sur Accepter ou Refuser. »). Left: the pages (image or PDF frame, « Page n / N », Page précédente / suivante, « Ouvrir le fichier »; an external PDF asks « Ouvrir un PDF externe » first). Right: header (Reçu le, Envoyé par, Canal, Note, Traité le) then « Lu sur le document »: Tiers (imprimé), Fournisseur dans Mosaid (matched « par l'ICE / par le nom / choisi à la main », or « Nouveau fournisseur ? »), ICE, Référence, Date, Échéance, Total TTC, TVA, Lignes (Description, Quantité, Total); fields read with low confidence have an orange frame (« Lecture incertaine »). A sender who is not the office sees only pages, status and note (« Vous voyez vos envois : le contenu lu et les montants sont réservés au bureau. »).
| Button / link (FR label) | When visible (state, permission) | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Accepter / Refuser | external item not yet accepted, not HR-routed, not drafted/done/rejected/reading, `inbox.process` | `inbox.accept_external` accept true / false; toasts « Document externe accepté. » / « …refusé. » | item continues / is refused | ✅ |
| Ce n'est pas un document RH | HR gate « unknown » or pending, `inbox.process` | `inbox.confirm_not_hr`: lets the reader proceed | – | ✅ |
| Renvoyer vers la boîte | HR gate « hr » (false positive), `inbox.process` + `employees.edit` | `inbox.release_from_rh` | back in the normal box | ⚠️ not tested in this pass: no automated check written for this row |
| Créer le brouillon (primary) | class Facture fournisseur or Bon de livraison, status Lu or À vérifier, not linked, `inbox.process` + `purchases.draft` | dialog « Créer le brouillon »: for a bill « Mosaid crée une facture fournisseur en brouillon… Rien n'est validé : la facture se confirme dans Achats. » / for a delivery slip « …une réception en brouillon… Le stock ne change pas avant sa validation dans Achats. »; supplier: « Garder le fournisseur reconnu » or « Choisir un fournisseur » (list needs `partners.view`; « Aucun fournisseur à choisir : créez-le d'abord dans Achats. »); **Créer le brouillon** (`inbox.create_draft`) / Annuler | supplier bill draft (Comptabilité) or receipt draft (Achats); status Brouillon | ✅ |
| Ouvrir la facture / Ouvrir la réception | item already linked, `purchases.view` | opens the created draft | Comptabilité › Factures fournisseurs › <id> / Achats › Réceptions › <id> | ✅ |
| Reclasser | not linked, status Lu / À vérifier / Échec / Non lu, `inbox.process` | dialog « Reclasser le document »: select « Type de document » then **Reclasser** (`inbox.reclassify`); reason « Type modifié à la main : vérifiez avant de créer le brouillon. » | – | ✅ |
| Relire | not linked, not a duplicate, status Échec / Non lu / À vérifier / Lu, `inbox.process` | `inbox.retry`: re-reads; toast « Le document sera relu dans un instant. » | – | ⚠️ the click is accepted but no message tells that the document will be read again |
| Rejeter | not linked and not already Rejeté / Brouillon / Terminé / En lecture, `inbox.process` | dialog « Rejeter le document » (« Le document reste dans la boîte, marqué Rejeté. Aucun brouillon ne sera créé. ») → **Rejeter** (`inbox.reject`) | status Rejeté | ✅ |
| Supprimer | not linked; office: open or Rejeté item; sender: own open item | dialog « Supprimer le document » (« Le document va dans la corbeille. Vous pouvez le restaurer pendant 30 jours, puis il est supprimé définitivement, avec ses pages. ») → `inbox.bin` | Corbeille | ✅ |
| Ouvrir l'original | item is a duplicate (« Doublon d'un document déjà reçu. ») | opens the first copy | same screen, other item | ⚠️ not tested in this pass: no automated check written for this row |
| Saisir la facture à la main | reading is off or failed, class empty / Facture fournisseur / Autre / Illisible, `purchases.draft` | opens a blank supplier bill | Comptabilité › Factures fournisseurs › nouveau | ⚠️ offered only when the server's auto-reading is OFF (a first run of this stack with the reader off showed the link beside the « lecture désactivée » banner); this stack reads with the fake reader, so the link is not shown |

## Propositions de Mosaid IA  (route /a/inbox/propositions-ia)
Shown to anyone with `stock.view_movements`, `partners.view` or `drive.view`; the server lists only the kinds the person may see. Help: « Ce que Mosaid IA a préparé : rien n'est fait tant qu'une personne n'accepte pas. » Each card: kind (Transfert de stock · Nouvelle fiche · Classement de document), summary, « Préparé par Mosaid IA pour <nom> · <date> ».
| Kind and summary | Accept button, right needed | Effect | Refuse | Test |
|---|---|---|---|---|
| Transfert de stock: « De « <départ> » vers « <arrivée> » », lines « article : qté unité (lot …) » | **Valider le transfert**, `stock.post`; **PIN asked** (`ai_drafts.accept_transfer`, step-up; hint « Valider déplace le stock : Mosaid demande votre PIN. ») | moves the stock; toast « Transfert validé : le stock a été déplacé. »; refused with « Stock insuffisant dans le magasin de départ : rien n'a bougé. » or « Choisissez un lot pour cet article » | **Refuser** (same right, or the author) → `ai_drafts.reject`, « Proposition refusée. » | — not testable: proposals are created by the AI connector only — not testable: no AI key |
| Nouvelle fiche: « Client / Fournisseur « <nom> » », ICE, city, legal name, phone | **Accepter**, `partners.edit` | creates the customer / supplier file (`ai_drafts.accept`); « Fiche créée. Ses mentions légales seront vérifiées comme d'habitude. »; refused if the ICE already exists | Refuser | ⚠️ proposals are made only by an AI connector (op answered 400): accept / refuse cannot be driven from the browser — not testable: no AI key |
| Classement de document: « « <doc> » (aujourd'hui dans « <espace> ») » + « ranger dans… », « étiquettes : … », « lier à une fiche » | **Accepter**, `drive.upload` | moves / tags / links the document in Documents; « Document classé. » | Refuser | — not testable: proposals are created by the AI connector only — not testable: no AI key |
Empty: « Aucune proposition en attente. »

---
## Flows
`Envoyer des documents (photo / PDF) | WhatsApp | e-mail | lien d'envoi /d/<token> --> Reçu --lecture Mosaid IA--> Lu / À vérifier --Créer le brouillon--> Brouillon (facture fournisseur dans Comptabilité, ou réception dans Achats) --Ouvrir la facture / Ouvrir la réception--> confirmation dans Comptabilité / Achats (PIN)`
`Reçu de l'extérieur --Accepter--> lecture ; --Refuser--> refusé` ; `Document RH détecté --> dossier RH (Documents) ; --Renvoyer vers la boîte--> boîte`
`Supprimer --> Corbeille (30 jours) --Restaurer--> boîte`
`Propositions de Mosaid IA: Transfert --Valider le transfert (PIN)--> Inventaire (mouvement de stock) ; Nouvelle fiche --Accepter--> Contacts / Clients-Fournisseurs ; Classement --Accepter--> Documents`
`Paramètres › Documents acceptés (données hors du Maroc) conditionne la lecture IA ; Paramètres › Assistants IA : journal.`


## Arabic and phone pass (2026-12-11)
Arabic desktop and phone: /a/inbox/boite and /propositions-ia pass the automatic checks. Screenshot looked at: ar-phone inbox/boite: mirrored, but the list table is wider than the phone and scrolls sideways inside its own box (the first columns are cut at the edge until swiped): ⚠️ layout, not a page-level overflow.
