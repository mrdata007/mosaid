> **Function test 2026-12-11** · commit tested `d4a19b4ce` (origin/main + this branch's harness) · real API + production web build, 48 employees / 40 on payroll / 3 sites · ✅ 14 · ❌ 0 · ⚠️ 1 · — 1 (rows without a check: 0). Column « Test »: ✅ works · ❌ broken (screenshot in docs/functions/shots/pointage/) · ⚠️ partial · — not testable / not tested.

# Pointage
Menu: Appel du jour / À valider / Nouveaux journaliers / État du mois
Source: web/src/apps/pointage/*, i18n fr/pointage.json, contract ops `attendance.*` and `workers.*`. Mosaid only (no Odoo reference). The tile shows with either `attendance.draft` (site chief) or `attendance.approve` (office); each menu entry then shows by its own right. Mosaid COUNTS DAYS here: no contribution, no IR, no cost (that is Paie). All screens are phone-width first.

Sheet states (one sheet per site and per day): **Pas encore fait** (no sheet) → **Brouillon** → **Signée** (sheet_sign, PIN) → **Validée** (office) or **Refusée** (office, back to the chief; his next save returns it to Brouillon). A Validée sheet never changes; a day is corrected by adding a reversal row.

## Appel du jour — roll call on the site phone  (route /a/pointage/appel, needs `attendance.draft`)
Picker bar « Chantier et jour »: select **Chantier** (the person's sites: their `attendance.my_sites`, or all sites with `sites.view`) and select **Jour** (Aujourd'hui (…), Hier (…), then the 6 days before; roll call allowed today and up to 7 days back). No site: « Aucun chantier — Demandez au bureau de vous ajouter à l'équipe d'un chantier. » Site status badge (Pas encore fait / Brouillon / Signée / Validée / Refusée).
Grid « Ouvriers »: one card per worker (face photo, name, trade, chips « Nouveau » for a worker still proposed, « Sans CNSS » in red; never a CIN, CNSS number, rate or gross). Workers seen on the previous sheet are shown first; button « Autres ouvriers (N) » reveals the rest.
| Button / link (FR label) | When visible (state, permission) | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Présent / ½ journée / Absent (3 big buttons per worker, toggle) | sheet Brouillon or Refusée (editable) | marks the worker; pressing the same again clears the mark | local draft | ✅ |
| « − » / « + » (aria « Moins / Plus d'heures sup. pour <nom> ») with « Heures sup. » | worker marked Présent or ½ journée, editable | overtime by 30-minute steps | local draft | ✅ |
| Ajouter un journalier | editable | dialog « Ajouter un journalier » (below) | proposal for the office | ✅ |
| Autres ouvriers (N) | some workers not shown | shows them all | – | ✅ |
| Enregistrer | editable and changed (or Refusée) | `attendance.sheet_save` (draft); toast « Appel enregistré ». Without network the call is kept on the phone and sent on reconnect: « N appel(s) en attente d'envoi… » | sheet Brouillon | ✅ |
| Signer | editable and at least one worker marked | saves if changed then `attendance.sheet_sign`; **PIN asked** (chief logged in with face + PIN; a shared site phone cannot sign: « Pour signer, le chef de chantier doit être connecté avec son visage et son code PIN. »); toast « Feuille signée : le bureau va la valider » | sheet Signée, then read-only (« Signée par <nom> … Le bureau va la valider. ») | ✅ |
Footer line: « Présents : n · ½ : n · Absents : n » and « N sans réponse ». A Validée sheet shows « Validée par le bureau (<nom>). » A Refusée sheet shows « Refusée par le bureau : <motif> Corrigez puis signez à nouveau. » Refusals said in French: a worker already counted a full day on another site (worker_busy), day too old, proposal pending, site closed.
Dialog **Ajouter un journalier** (needs `attendance.draft`, personal login only): Photo du visage (camera), Photo de la carte (CIN) (never shown back on the phone), Nom et prénom, N° de CIN (1-2 letters + digits), Métier (list), Note; **Envoyer au bureau** / Annuler; creates a proposal (`workers.propose`, the card photo is filed as a locked HR document); toast « <nom> est envoyé au bureau ». The worker appears with the chip « Nouveau » and can be marked present right away.

## À valider — sheets to validate  (route /a/pointage/a-valider, needs `attendance.approve`)
Title « Feuilles à valider ». Filter select « Afficher »: À valider (default) · Refusées · Validées · Brouillons · Toutes. Table columns: Jour, Chantier, Présents, Demi-journées, Signée par, Statut (and chip « N nouveau(x) » when the sheet carries workers awaiting a decision). Count « N feuilles ». Empty: « Rien à valider — Les feuilles signées par les chefs de chantier arrivent ici. »
Row click opens the sheet detail (`?s=<id>&p=<site>&d=<day>`): header site, date, « signée par <nom> (heure) », status badge; the days table (Ouvrier with face, Présence, Heures sup.), chips « À décider » (worker still proposed), « Refusé : non compté », « Correction », « Corrigée »; « N ouvriers comptés ».
| Button / link | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Valider | sheet Signée, `attendance.approve` (not the signer: « Vous en êtes l'auteur : une autre personne du bureau doit décider. ») | `attendance.sheet_validate`; refused with « Un nouveau journalier de cette feuille attend encore une décision… » while a proposal is pending | sheet Validée; days now count in État du mois | ✅ |
| Refuser | sheet Signée | dialog « Refuser la feuille » (« Le chef verra ce motif et pourra corriger puis signer à nouveau. »), required « Motif », button **Refuser** (`attendance.sheet_reject`) | sheet Refusée | ✅ |
| Corriger (per worker row, aria « Corriger : <nom> ») | sheet Validée, row correctable | dialog « Corriger la journée de <nom> »: « Journée corrigée » (Présent / ½ journée / Absent / « Annuler la journée (ne compte plus) »), Heures sup. select, required « Motif de la correction »; **Corriger**; PIN asked (`attendance.day_correct`); « La feuille validée ne change pas : une ligne d'annulation et la journée corrigée sont ajoutées. » | adds reversal + corrected rows; « Aucun changement » if identical | ✅ |
| Breadcrumb « Feuilles à valider » | detail | back | list | ✅ |

## Nouveaux journaliers — day labourers to decide  (route /a/pointage/journaliers, needs `attendance.approve`)
Title « Nouveaux journaliers ». Filter select: À décider (default) · Acceptés · Refusés. Each card: face photo, name, « métier · chantier », « CIN : <n° saisi> », note, « Ajouté par <nom> (heure) », decision note, chip « Décidé par la personne qui l'a ajouté ».
| Button | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Voir la carte | the proposal has an ID photo | dialog « Carte d'identité — <nom> » with the card image; owner / RH only: otherwise « Carte non lisible — Le dossier RH est réservé au propriétaire et aux personnes RH. »; Fermer | – | ✅ |
| Accepter | proposal À décider, `employees.edit` | dialog « Accepter <nom> » (« Recopiez le nom et le n° de CIN depuis la photo de la carte. Le Vérificateur les contrôlera. »): Nom et prénom, N° de CIN, N° CNSS, Métier, Type (Permanent / Journalier / Tâcheron), Taux journalier (only with `wages.edit`); **Accepter** (`workers.accept`) | creates the employee (Employés › Employés) and a Vérification item for the identity; toast « <nom> est accepté » | ✅ |
| Refuser | proposal À décider | dialog « Refuser <nom> » (« Ses photos sont mises à la corbeille. Il ne sera compté sur aucune feuille. »): Motif, choice « N° de CIN saisi sur le chantier »: Garder la CIN / Supprimer la CIN (« Une fois supprimée, la CIN ne pourra pas être récupérée. »); **Refuser** (`workers.reject`) | proposal Refusé | — not verified: the test script could not drive this row (selector, or an earlier step left the screen in another state). Not a confirmed app bug. Last error: expect(locator).toBeVisible() failed / Locator:  getByText('Refusé').first() / Expected: visible |
| Supprimer la CIN | proposal Refusé that still holds a CIN | confirm « Supprimer la CIN de <nom> » → **Supprimer définitivement** (`workers.delete_id_number`) | CIN erased | ⚠️ CIN already erased at refusal (choice Supprimer la CIN): the extra button is not offered |

## État du mois — month summary  (route /a/pointage/mois, needs `attendance.approve`)
Control panel: month picker « ‹ » Mois précédent / « › » Mois suivant (cannot go past the current month); select « Chantier » with « Tous les chantiers » (shown when more than one site). Counts validated sheets only. Table per worker: Ouvrier (name, métier · type), N° de CIN and N° CNSS (with `employees.view`; chips « À vérifier » / « Identité refusée » for the identity check; « Sans n° CNSS » in red), Jours, Demi-journées, Total jours, Heures sup., Chantiers (« <site> : n j + n demi »), Brut (only with `wages.view`: daily rate × days, ½ for a half day, no contributions). Red banner « N ouvriers ont travaillé sans n° CNSS : <noms>. » Empty: « Aucun jour validé ce mois — Seules les feuilles validées par le bureau comptent. »
| Button / link | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Exporter (CSV) | always on this screen | `attendance.export`: downloads a UTF-8 CSV of the month | file | ✅ |
| Préparer la paie de ce mois | `payroll.view` | opens Paie: the run of that month if one exists (not cancelled), else the month list | Paie › Paies du mois (`?run=<id>`) | ✅ |

---
## Flows
`Appel du jour: Présent/½ journée/Absent --Enregistrer--> Brouillon --Signer (PIN)--> Signée --À valider › Valider--> Validée --(Corriger, PIN)--> ligne d'annulation + journée corrigée`
`Signée --Refuser (motif)--> Refusée --chef corrige--> Enregistrer --> Brouillon --Signer--> Signée`
`Ajouter un journalier (chantier) --Envoyer au bureau--> Nouveaux journaliers › Accepter --> Employés (fiche, type Journalier) + Vérification (identité CIN/CNSS)`  and  `… › Refuser --> corbeille`
`Validée --État du mois--> Exporter (CSV)` ; `État du mois › Préparer la paie de ce mois --> Paie › Paies du mois › run (source du temps « Pointage des chantiers »)`
Employés list column « Chantier » = site of the worker's latest roll call.
