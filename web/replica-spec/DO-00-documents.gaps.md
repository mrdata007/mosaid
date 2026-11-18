# DO-00 … DO-90 Documents (W5, Drive) — what is stub, absent or missing

Built 2026-11-18 on `feature/plan-4b-web` (web/ only) on the Drive ops of 0064 (`contract/src/ops/drive.ts`, 28 ops).
Stub = drawn inert in the replica build only (`VITE_REPLICA=1`); absent = not in the pilot build. Odoo 17 references
in `replica/screens/documents/` (git-ignored); the Odoo 20 trial captures (DO-T01 … T12) are the behaviour reference
(inspector with a selection, preview, upload without a dialog, bin dialog), their layout is not copied (dark theme,
other version).

## Menus (DO-00)

Live: Documents; **Pièces de la société** (Mosaid M-DO-31, drive.view); Configuration › Paramètres (DO-90), Espaces de
travail (DO-10 / 11 / 12), Étiquettes (DO-20) — Configuration needs `drive.manage`.
Replica-only: Actions (DO-21, no workflow rule table), Partages & Emails (DO-22, no share links: D-9, own review
later), Modèles de feuille de calcul (DO-23, no spreadsheets). Drawn inert (drop): Types d'activités, Plans d'activité.

## DO-01 Documents kanban (`DO-01-documents-kanban.json`) — gate 1 pass, gate 2 chrome 16.1 % / whole 18.6 %

Gate 2 over 8 % explained by: (a) the reference was captured with the mouse on Charger: its black tooltip ("Vous
ne pouvez pas charger …") sits over the control panel's bottom edge (ours has the same words as the button's title,
shown on hover only); (c) our navbar has one more entry (Pièces de la société) so Configuration moves 210 px; (b)
systray icons; (d) our gear stub and caret glyphs; (a) data: folder names / counters, document cards (type icon in
the thumbnail zone instead of the reference's picture: **gap V-DO-1**, no server thumbnails yet — a card never fetches
its file, each GET decrypts and writes a download line), the inspector's figures.
Ours, not the reference's: counters per workspace (`drive_documents.aggregate`), the Corbeille count, the storage
meter M-DO-30 (`drive.usage`) at the panel's foot, "Attaché / Pas attaché" (filters `linked` / `unlinked`; the
reference's "Pas un fichier" = URL documents: none here).
Stubs: Charger ▾ (Lien, Demander: D-9), the gear (Connaissances · Feuille de calcul), filters Mes favoris / Mes
activités / types / Demandé / activities, the selection circles, ★ and activity clock on cards, the Activité view,
the document chatter (Envoyer message · Note · Activité; `RecordType` `drive_document` is later, Verdict D1 §8).
Behaviour as the Odoo 20 trial: Charger opens the system's file picker, no dialog; the files appear as cards and the
last one is selected; the bin is asked first ("Déplacer vers la corbeille" · Ignorer), with our honest sentence (the
bin only hides; no purge before the accountant's keeping period, Verdict D1 §8). Selection = one document (the
reference's multi-selection bar and its Actions menu are not built).
Not built (no capture of an in-page viewer in Odoo 17; the file is served in a CSP sandbox): the preview (DO-T05) —
**Aperçu opens the image / PDF in a new tab**; Word / Excel / text are download only.

## DO-02 Documents list (`DO-02-documents-list.json`) — gate 1 pass, gate 2 chrome 15.4 % / whole 16.8 %

Same panel and inspector. Columns Document · Étiquettes (text "Catégorie > Étiquette", not pills) · Contact (stub: no
partner on a document) · Détenteur · Type (PDF / Image / Word / Excel / Texte instead of Fichier / URL) · Créé le.
Gate 2 over 8 %: as DO-01 (tooltip, navbar entry, systray) + data rows.

## DO-10 Espaces de travail (`DO-10-espaces-list.json`) — gate 1 pass, gate 2 chrome 10.3 % / whole 15.8 %

Live: full path, Catégories d'étiquette (categories whose folder is this one). Stubs: ⠿ (no drag order), Actif (archive
is the form's gear action; filter Archivés lists them), **Groupes en écriture / de lecture: `drive_folders.list` has no
rules** (missing: `access` with role names on the list rows, or a `drive_folders.access_all` read for drive.manage).
Rows 41 high (the generic list) vs 39.6 in the reference: not compared. Gate 2 over 8 %: navbar entry, systray, data.

## DO-11 / DO-12 Espace de travail form (`DO-11-espace-form.json`) — gate 1 pass, gate 2 chrome 21.4 % / whole 44 %

Nom (title), Espace de travail parent (read only on system folders: they never move), tabs Étiquettes (the folder's
categories: rename / add with `drive_tags.save_category`; tags are edited on DO-20), Droits d'accès (Groupes en
écriture / de lecture = roles from `roles.assignable`, saved with `drive_folders.set_access`; write wins over read;
no rule: a plain sentence says where the rights come from — parent, RH closed, or open), Description. Smart button
Documents N opens the Drive on that folder; Actions N = stub. Gear: Archiver / Désarchiver (not on system folders).
Gate 2 over 8 %: (c) our parent label fits one line (the reference wraps "Espace de travail parent ?" on two), so the
notebook sits 13 px higher; (c) tags drawn as text in the lines (no pill widget in the lines editor); no FR language
button (one language), no bookmark; (b) systray; (a) data.
Missing: deleting a tag category (no op: the save refuses in plain words, nothing written), the rights log on the
form (Verdict D1 §8 "later, small").

## DO-20 Étiquettes — live, no gate (no measured reference beyond the column list)

One row per category: Espace de travail ("Tous les espaces" when the category is offered everywhere) · Catégorie ·
Étiquettes. A row opens a dialog (name, workspace, rename / add tags). Missing: tag / category delete or archive
(later list), the colour picker.

## DO-90 Paramètres — live, no gate

"Délai de suppression (jours)" shown read only: 30, with the sentence that the bin keeps everything for now. Every
other box (Feuilles de calcul, Signer, Ressources humaines, Produit, Comptabilité, Recrutement) is a stub.

## M-DO-30 / M-DO-31 (Mosaid)

M-DO-30: used / quota from `drive.usage` (bar turns orange at 80 %, red at 95 %). M-DO-31 Pièces de la société: every
visible document with its type, dates and validity (green Valide / orange Expire bientôt / red Expiré from the
server's `expiryState`); filters Expire bientôt / Expiré, group by validity / type / workspace. The type and dates are
set in the Drive inspector (block "Pièce", `drive_documents.set_details`).

## Rights (Verdict D1 web rules)

Buttons follow `canWrite` / `canManage` of `drive_documents.get` and the codes; a read-only company (plan.status
access read_only) gets no Charger and no edits, download stays. 404 = gone from view (the selection drops, a toast
says so); 403 = read only; 409 `quota_exceeded`, `document_linked`, `invalid_transition` and 413 `too_large` each have
their own sentence. The log (`drive_events.list`) shows only for the owner and `audit.view`.
**Decision 10 (RH closed to the Checker):** the web never hides a folder by itself; what the Checker sees is what
the server answers. The real-API e2e writes it down (annotation "decision 10").

## Not built (W12b, next)

"Documents N" smart button + paperclip on every form (`drive.record_documents`); linking a document to a record from
the Drive (the inspector shows and unlinks a link; linking is done from the record's form in W12b).
