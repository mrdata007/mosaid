# E-00 Employés — gaps (W12, 2026-11-18)

References: `replica/screens/employes/E-*.jpg` (Odoo 17, account `mon-atelier1`). Gate spec: `E-01-employees-kanban`
(chrome only). Results: see the table in `P-00-parametres.gaps.md`.

## By design (Ali's RH rules)

- Data = the "Chantier" group of an employee: workers.list / workers.save (C2a). employees.view reads, employees.edit
  changes; the **Salaire** tab (pay basis, day rate) only with wages.view (the server sends null without it); the pay
  keys are sent only by someone holding wages.edit, and only when changed (sending them at all needs the right).
- CIN / CNSS on the form (Informations privées): each change opens the Checker's identity check (banner while it
  waits or after a refusal). The **ID card photo is never shown** (idDocumentId is not read here).
- Faces: the worker's own face file (file route, the server's rules; new uploads kind `face` since 0106). Fixtures
  and baselines: drawn avatars only.
- Chantier (0106): list column and form field (read only) from workers.list siteName, the site of the latest roll
  call; under the field "Selon le pointage du …" (siteLastDay), or "Pas de pointage sur un chantier que vous voyez."
  (none, or a site the caller may not see). Sortable and searchable in the list.
- New employee: its own page (name + face first; workers.save refuses one without a face), then the form.
- Kind (Permanent / Journalier / Tâcheron) as a filter group and a list pill (Mosaid: no such Odoo filter).

## Differences from the reference

- No Département search panel (E-01: 220 px on the left, every card moves): no department in the database.
- Card = the image card of the kanban engine (64 px face box, trade and kind lines), not Odoo's 95 px photo fill
  with job title, work e-mail and presence dot (no e-mail, no presence in workers.list).
- Views Activité / Graphique / Pivot / Hiérarchie: reference buttons only (not built).
- Form: no smart buttons (Documents / Contrats / Congé / Feuilles de temps), no header buttons (Plan de lancement,
  Demande de signature), tabs Informations professionnelles / Badges / Paramètres RH not built; no chatter.

## Stubs (replica build only)

- Menus: Organigramme, Tous les contrats, Départements, Configuration (Départements, Lieux de travail, Raisons du
  départ, Postes de travail, Types d'emploi, Horaires de travail, Plans, Badges).
- Gear Imprimer, Dupliquer.

## Missing ops / fields

- Served by 0106 and wired: the worker's site (siteId / siteName / siteLastDay) and the face file kind.
- Departments, job titles, work e-mail / phone, contracts: no tables.
