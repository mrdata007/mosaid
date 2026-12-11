> **Function test 2026-12-11 (continued run)** · branch test/functions-rh-shell, real API + production web build + fake inbox reader · ✅ 11 · ❌ 0 · ⚠️ 8 · — 1. Column « Test »: ✅ works · ❌ confirmed app bug (screenshot in docs/functions/shots/) · ⚠️ works with a remark, or not driven (said in the cell) · — not testable / not in live.

# Documents
Menu: Documents / Pièces de la société / Configuration (Paramètres · Espaces de travail · Étiquettes · [stub] Actions · [stub] Partages et e-mails · [drop, inert] Types d'activités · [drop, inert] Plans d'activité · [stub] Modèles de feuille de calcul)
Source: web/src/apps/documents/*, registry.ts DOCUMENTS, i18n fr/documents.json, contract ops `drive.*`. Tile needs `drive.view`. Rights: `drive.view` reads, `drive.upload` adds files, `drive.manage` (owner) configures, `audit.view` sees the log, `portal.manage` shares to the customer portal. A read-only company (plan expired) can view and download but nothing else. Stubs / « drop » entries exist only in the replica build.

## Documents — the drive (kanban / list + workspace panel + inspector)  (route /a/documents/documents)
Needs `drive.view`. Layout: control panel (upload button, breadcrumb, search bar, pager 80 per page, view switcher **Kanban** (default) / **Liste**; « Activité » is a stub), left panel **Espace de travail**, centre = files, right = inspector « Infos et étiquettes ». URL state: `?ws=` workspace, `?att=` linked filter, `?doc=` selected document (this is also the link other apps use to open a document).
- Left panel: « Tous » (all), the workspace tree (caret toggles « Afficher ou masquer les espaces sous <nom> »), « Corbeille » (the bin; documents stay there for the retention days), and **Lié à** group with « Lié » / « Non lié » toggles (documents attached / not attached to a record). Bottom: storage meter « Stockage — <utilisé> sur <quota> » (red/orange by fill).
- Filters: Mes documents · Mes favoris [stub] · Mes activités [stub] | PDF/Document, Feuille de calcul, Image/Vidéo, URL [stubs] | Verrouillé · Demandé [stub] | Expire bientôt · Expiré | company paper types (Attestation fiscale, Attestation CNSS, Registre de commerce, Statuts, Pouvoirs, Attestations de références, Certificat de qualification, Assurance, Annexe de devis, « Pièces de la société » = any vault paper) | Activités en retard / du jour / futures [stubs]. Search field: Document (name). No group-by.
- Liste columns: Document, Étiquettes, Contact, Propriétaire, Type, Créé le (sort by header). Kanban card: file icon (PDF / Image / Word / Excel / Texte), name, tags, owner initial; one click selects (inspector opens), double-click on a previewable file opens the preview.
| Button / link (FR label) | When visible (state, permission) | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Ajouter un fichier (primary) | `drive.upload`, a workspace chosen in which the person can write, company not read-only. Otherwise hint: « Vous pouvez consulter cet espace de travail, mais pas y ajouter de fichiers » / « Vous ne pouvez pas ajouter de fichiers dans cet espace de travail » | file picker (multiple); each file uploaded (kind drive, 25 Mo max; PDF, images, Word .docx, Excel .xlsx, text, CSV) then `drive.documents_create`; list « Fichiers envoyés » shows Envoi… / Réessayer / Ignorer; toast « Document ajouté » and the new document is selected | new document in the workspace | ✅ |
| Caret next to the upload button › Ajouter une pièce d'identité | a workspace is chosen and it does not already require an identity type | dialog « Type de pièce d'identité » (Carte nationale d'identité (CIN) / (CNI) / Carte de séjour / Passeport) then file picker | document with identity type (locked HR paper) | ⚠️ not tested in this pass: no automated check written for this row |
| Type de pièce d'identité select | workspace flagged « identity type required » (HR identity papers) | must be chosen before « Ajouter un fichier » is enabled | – | ⚠️ not tested in this pass: no automated check written for this row |
| Corbeille (panel) | always | shows deleted documents; empty: « La corbeille est vide » | – | ⚠️ not verified: the test script could not drive this row in this pass (selector or earlier state); not a confirmed app bug |
Empty states: « Aucun document ici — Cliquez sur « Ajouter un fichier » … » / « Choisissez un espace de travail à gauche pour y ajouter des fichiers. »

### Inspector — Infos et étiquettes (right panel, one document selected)
Nothing selected: « Documents » count and « Taille » total + « Aucun document sélectionné ».
Fields: Nom du document (editable on blur / Enter, needs write), badge « Verrouillé », « Dans la corbeille », « Annulé » (the linked accounting record was cancelled), Espace de travail (select = move; only writable workspaces), Propriétaire, Étiquettes (chips with ✕ « Retirer l'étiquette », select « Ajouter des étiquettes… » offering the workspace's categories as « Catégorie > Étiquette »), Lié à (link to the record screen when the person may open it, e.g. Devis, Facture client…; button **Délier**; otherwise « Aucune fiche liée »).
| Button / link (FR label) | When visible (state, permission) | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Aperçu | previewable file (PDF, image, text) | opens the file in a new tab | – | ✅ |
| Télécharger | always | downloads the current version | file | ✅ |
| Nouvelle version | `canWrite` (drive.upload + folder write, not locked, not in bin, company not read-only) | file picker; `drive.documents_new_version`; toast « Nouvelle version enregistrée » | version list | ✅ |
| Verrouiller / Déverrouiller | `canManage`, not in bin | `drive.documents_lock` toggles; a locked document refuses changes | – | ✅ |
| Corbeille | `canManage`, not in bin | confirm « Déplacer vers la corbeille » (« Le document quitte son espace de travail et passe dans la corbeille, d'où il peut être restauré. » / « Pour l'instant, la corbeille ne libère pas d'espace de stockage. ») → `drive.documents_trash`; refused if linked to an accounting paper or a tender (« Ce document est lié à une pièce comptable ou à un marché… ») | bin | ✅ |
| Restaurer | `canManage`, in bin | `drive.documents_restore`; toast « Document restauré » | back to its workspace | ✅ |
| Supprimer définitivement | `canManage` and the server says the document is deletable (its linked record was cancelled from draft, never posted) | confirm « Supprimer définitivement » (« …impossible de le récupérer. »), `drive.documents_delete_permanently` | gone | ⚠️ not tested in this pass: no automated check written for this row |
| Délier | document linked, can write | `drive.documents_unlink` | – | ⚠️ not tested in this pass: no automated check written for this row |
| Section « Pièce »: Type de pièce (list of company paper types, identity types, « Autre… » free type), Émise le, Expire le + badge Expiré / Expire bientôt / Valide; **Enregistrer** | can write | `drive.documents_set_details`; makes the file a dated company paper (appears in Pièces de la société, and Marchés uses expiry) | – | ⚠️ not verified: the test script could not drive this row in this pass (selector or earlier state); not a confirmed app bug |
| Section « Partager avec le client »: Choisir un client + **Partager avec le client** / **Retirer** | `portal.manage`, not in bin, company active; never HR / identity papers (« Les documents RH ou pièces d'identité ne peuvent jamais être partagés sur l'espace client. »); needs the customer portal switched on in Paramètres | makes the document visible in that customer's portal | Espace client | ⚠️ not tested in this pass: no automated check written for this row |
| Section « Versions »: Télécharger la version n; **Restaurer la vn** | can write; not for the current version | restore creates a new version (copy of vN) | – | ✅ |
| Section « Journal » (list: Consulté, Téléchargé, Ajouté, Nouvelle version, Version restaurée, Renommé, Détails modifiés, Déplacé, Étiquettes modifiées, Lié, Délié, Verrouillé, Déverrouillé, Mis à la corbeille, Restauré, Supprimé définitivement…) | `audit.view` or owner | read-only log of this document | – | ✅ |
Replica build only: stub chatter bar (Envoyer un message / Note / Activité) under the inspector.
Other apps: the « Pièces jointes » block on a record (Chatter) uses the same drive: list of documents linked to the record with **Télécharger <nom>**, Espace de travail select, **Joindre un fichier** (and « Ajouter une pièce d'identité »), hint « PDF, images, Word, Excel, texte : 25 Mo maximum. » The record's attachments link back to Documents via `?doc=<id>`.

## Pièces de la société — papers with expiry  (route /a/documents/pieces)
Needs `drive.view`. Generic list over `drive.documents_list` (no Nouveau; row does not open). Columns: Document, Type de pièce, Espace de travail, Émise le, Expire le, Validité (badge Expiré red / Expire bientôt orange / Valide green). Filters: Expire bientôt · Expiré · Mes documents. Group by: Validité · Type de pièce · Espace de travail. Default sort Expire le asc. Empty state « Aucune pièce pour l'instant — Ajoutez un document dans Documents et indiquez son type et sa date d'expiration… » with a link to Documents. Used by Marchés (tender file checks).

## Configuration › Espaces de travail  (routes /a/documents/espaces, /a/documents/espaces/new, /a/documents/espaces/<id>)
Needs `drive.manage`. List columns: Ordre [stub handle], Espace de travail (path), Actif [stub], Catégories d'étiquettes, Groupes en écriture [stub], Groupes en lecture [stub]; filter « Archivés ». Button **Nouveau** (link to the new form, `drive.manage`).
### Record: Espace de travail — states: actif / archivé
Fields: Nom (required, e.g. Finance), Espace de travail parent. Tabs: **Étiquettes** (lines: Catégorie, Étiquettes; **Ajouter une ligne**), **Droits d'accès** (Groupes en écriture, Groupes en lecture; hint explains the default: parent's rights apply / HR space only owner + RH / open space: anyone opening Documents can read, uploaders can write), **Description**.
| Button / link | When visible | What it does | Goes to | Test |
|---|---|---|---|---|
| Enregistrer | edited | `drive.folders_save`, then move (`drive.folders_move`), access rules (`drive.folders_set_access`), tag categories; errors: « Un espace ou une catégorie porte déjà ce nom à cet endroit. », system spaces cannot be moved | same record | ✅ |
| Documents (smart button, count) | existing space | opens the drive filtered on this space | Documents › Documents (`?ws=<id>`) | ⚠️ not verified: the test script stalled on this row (expect(page).toHaveURL(expected) failed / Expected pattern: /ws=/ / Received s…); cause not triaged, not a confirmed app bug |
| Actions (smart button) | replica build only | stub | – | — not testable: replica build only — not in live |
| Gear › Archiver / Désarchiver | `drive.manage` | confirm « Archiver cet espace de travail ? » (« Il disparaît du panneau de gauche. Ses documents restent enregistrés ; il peut être désarchivé. ») → `drive.folders_archive` | list | ✅ |

## Configuration › Étiquettes  (route /a/documents/etiquettes)
Needs `drive.manage`. List: Espace de travail (or « Tous les espaces »), Catégorie, Étiquettes. Button **Nouveau** → dialog « Nouvelle catégorie d'étiquettes »; click a row → dialog « Catégorie d'étiquettes »: Catégorie (name), Espace de travail select (« Tous les espaces » default), tags list (rename inline) + « Nouvelle étiquette… » input; **Enregistrer** (`drive.tags_save_category`, `drive.tags_save`) / Annuler. Empty: « Aucune catégorie d'étiquettes ».

## Configuration › Paramètres  (route /a/documents/parametres)
Needs `drive.manage`. Settings page, section « Centralisation des fichiers »: **Délai de suppression (jours)** = days a document stays in the bin before final deletion, 7 to 3650; editable by the owner only, **PIN asked** (`drive.set_retention`); errors « Rien n'a été modifié : saisissez un nombre entier de jours, de 7 à 3650. », « Seul le propriétaire peut modifier ce réglage. ». The other boxes (Feuilles de calcul, Signature + link « Aller aux Modèles de documents à signer », Ressources humaines, Produit, Comptabilité, Recrutement) are inert descriptions copied from the reference.

## Stub screens (replica build only)
- Actions: columns Ordre, Espace de travail associé, Nom du bouton d'action, Créé le.
- Partages et e-mails: Espace de travail associé, Nom, Type de partage, Autorisations, Créé par, Créé le, Statut.
- Modèles de feuille de calcul: Nom, Créé par, Créé le, Fichier de feuille de calcul.
- Types d'activités, Plans d'activité: drawn inert in the menu, no screen.

---
## Flows
`Ajouter un fichier --> document (Espace de travail) --Inspector › Pièce: Type + Expire le--> Pièces de la société (rouge/orange/vert) --> Marchés (pièces du dossier)`
`Document › Corbeille --> Corbeille (délai de suppression, Paramètres) --Restaurer--> espace` ; `--Supprimer définitivement (si pièce liée annulée)--> supprimé`
`Document lié à une fiche (Lié à: Devis, Facture client, Employé, Appel d'offres…) --lien--> fiche de l'autre app` ; `fiche › Pièces jointes › Joindre un fichier --> Documents (lié)`
`Inspector › Partager avec le client --> Espace client (portail)`
`Espaces de travail › Documents (smart button) --> Documents filtré sur l'espace` ; `Pièce d'identité d'un journalier (Pointage › Ajouter un journalier) --> dossier RH, lisible par le propriétaire et RH`


## Arabic and phone pass (2026-12-11)
Arabic desktop and phone: /a/documents/documents and /pieces pass the automatic checks. Screenshot looked at: ar-desktop documents (panel on the right, inspector on the left, digits Western, Latin file names stay readable).
