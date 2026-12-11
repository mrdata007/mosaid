> **Function test 2026-12-11 (continued run)** · branch test/functions-rh-shell, real API + production web build + fake inbox reader · ✅ 35 · ❌ 0 · ⚠️ 5 · — 2. Column « Test »: ✅ works · ❌ confirmed app bug (screenshot in docs/functions/shots/) · ⚠️ works with a remark, or not driven (said in the cell) · — not testable / not in live.

# Employés & Paie
Source: `origin/main` (web/src/apps/employes, web/src/apps/paie, i18n fr/employes.json + fr/paie.json). Two apps on the home grid: **Employés** (tile needs `employees.view`) and **Paie** (tile needs `payroll.view`; the whole Paie app disappears while the company's payroll switch is off, because the server then drops every `payroll.*` right).

Generic controls of every list / form in these apps (same for all apps, described once here):
- List control panel: search box « Rechercher… » with Filtres / Regrouper par / Favoris, view switcher (Kanban / Liste when offered), pager « 1-80 / N » (Précédent / Suivant), column picker (« Colonnes optionnelles »), sort by clicking a header.
- Gear menu (list): **Exporter** (opens the export dialog; NOT on the Employés list, which is paged in the browser: its gear holds only the two import entries): Format, Colonnes affichées / Toutes les colonnes) and, with `data.import` and an import target, **Importer des enregistrements** and **Imports récents** (Excel .xlsx / CSV import wizard: Fichier → Colonnes → Test → Import). Empty list shows « Nouveau » and « Importer depuis Excel ».
- Row selection bar: « N sélectionné(s) », Désélectionner (selection actions: none on these lists).
- Form: Enregistrer / Annuler les modifications (when edited), record pager « 1 / N », gear menu (Actions), chatter « Discussion » under the form (Envoyer un message on most records — the Employé chatter offers only Note + Activités —, Note, Activités, Pièces jointes, Abonnés), « Modifications non enregistrées » guard when leaving.
- Replica-only stubs (menu entries / buttons marked "stub" below) are drawn only in the replica build (Odoo look-alike); they do nothing and are absent in the pilot build.

---
# Employés
Menu: Employés (header: Employés · Photo manquante · [stub] Organigramme · [stub] Tous les contrats) / [stub] Départements / Configuration (headers: Employé › [stub] Départements, [stub] Lieux de travail, [stub] Motifs de départ · Recrutement › [stub] Postes de travail, [stub] Types d'emploi · Contrats › [stub] Horaires de travail · Planning d'activités › [stub] Plans d'intégration et de départ · Défis › [stub] Badges)

All entries except « Employés » and « Photo manquante » are replica-only stubs (`replicaOnly`): no table behind them (Départements, Organigramme, Contrats, the Configuration lists). They open a header-only list with blank rows (columns listed below).

## Employés › Employés — Kanban / Liste of workers  (route /a/employes/employes)
Needs `employees.view`. Op `workers.list` (the whole small set, cut in the page).
- Views: **Kanban** (default; card = photo of the face, name, « métier · type »; third line « Photo à prendre » if the photo is missing) and **Liste**. Activité / Graphique / Pivot / Hiérarchie are not built.
- List columns: Nom de l'employé, Métier, Type (badge Permanent / Journalier / Tâcheron), Chantier (site of the last roll call), Date d'embauche, CNSS (« À immatriculer » / « Immatriculé »), Photo (badge « Photo à prendre »). Default sort name asc, 80 per page.
- Filters: Permanent · Journalier · Tâcheron (one group) · Sans n° CNSS · Archivé · Photo manquante. Search fields: Employé, Métier, Chantier. No group-by.
- Buttons: **Nouveau** (needs `employees.edit`) → opens page « Nouvel employé » (below). Gear: no Exporter on this list; Importer des enregistrements / Imports récents (import target « employees », needs `data.import`).
- Row click → employee form `/a/employes/employes/<id>`.

### Page: Nouvel employé  (route /a/employes/nouveau, needs `employees.edit`)
| Button / field | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Nom de l'employé (required), Métier (free text with suggestions), Type d'employé (Permanent / Journalier / Tâcheron, default Journalier) | always | form fields | – | ✅ |
| Photo du visage (take or choose a photo; required, max 5 Mo) | always | picks the face the team will tap on the site phone | – | ✅ |
| Enregistrer | always | uploads the face (kind face), then `workers.save` creates the employee; messages « Obligatoire. », « Choisissez la photo du visage. », « La photo dépasse 5 Mo. » | opens the new employee form | ✅ |
| Annuler | always | back to the list | Employés › Employés | ⚠️ works (saved, then cancelled); but the refusal « Choisissez le mois. » sits at the top of the dialog, out of view when the person pressed Enregistrer at the bottom (screenshot Versements-IR-refusal-out-of-view.png) |

### Record: Employé — no statusbar (active / archived; archived = read-only, no archived banner is drawn)
Header: name field « Nom de l'employé », photo. Left: Métier (selection), Type d'employé (required), Chantier (read-only, from the roll calls, hint « Selon le pointage du … » or « Aucun pointage sur un chantier auquel vous avez accès. »). Right: Date d'embauche, Date de départ, CNSS (read-only). Banner: « Photo à prendre : … » if on the silhouette; « Identité (CIN / CNSS) en attente du Vérificateur. » / « Le Vérificateur a refusé l'identité (CIN / CNSS) : corrigez-la. »
| Button / link (FR label) | When visible (state, permission) | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Ajouter la photo (primary) | active employee still on the silhouette, `employees.edit` | dialog « Photo du visage · <nom> »: pick a face photo, **Enregistrer la photo** / Annuler; saves `facePhotoPath` with `workers.save`; the employee leaves « Photo manquante » | same record | ✅ |
| Coût horaire | active employee, `wages.edit` | dialog « Coût horaire de <nom> »: field « Coût horaire » (DH par heure), never shows the current value; **Enregistrer** (`employees.set_wage`); a 0 DH needs a second click (« Cliquez à nouveau sur Enregistrer pour confirmer »); max 10 000 DH/h; comma for centimes. Feeds project costs | same record; toast « Coût horaire enregistré » | ✅ |
| Enregistrer (form save) | after an edit, `employees.edit`, employee active | `workers.save` with changed fields; if CIN or CNSS changed: « Enregistré. La CIN et le n° CNSS sont envoyés au Vérificateur. » | Vérification › À vérifier (worker identity check) | ⚠️ saved + toast; text_checks lookup by SQL not possible (table name differs) |
| Gear › Archiver | active, `employees.edit` | confirm « Archiver l'employé »: « <nom> n'apparaîtra plus sur les feuilles de présence. Vous pourrez le réactiver. » → `workers.save active=false` | list | ✅ |
| Gear › Réactiver | archived, `employees.edit` | `workers.save active=true`; refused with « Cette personne a déjà une fiche employé active… » if another active file exists | same record | ⚠️ archived form is read-only but shows no archived banner (map says banner) |
| Gear › Imprimer | replica build only | stub | – | — not testable: replica build only — not in live |
| Gear › Dupliquer | replica build only | stub | – | — not testable: replica build only — not in live |
Tabs:
- **Informations privées** (visible with the form): N° de CIN, N° CNSS (each change goes to the Checker), « Vérification de l'identité » read-only: Jamais vérifiée / En attente du Vérificateur / Vérifiée / Refusée par le Vérificateur / Remplacée. The ID card photo is never shown here.
- **Salaire** (needs `wages.view`): Base de paie (Au mois / À la journée / À l'heure / À la tâche), Taux (DH). Editable only with `wages.edit`.
- **Paie** (needs `payroll.view`; only on an existing record): see "Onglet Paie" below.
Chatter: notes / activities on the employee (record type `employee`, `employees.view`).

### Onglet Paie (payroll C2)
Two blocks: « Conditions de paie » (current terms: À partir du mois, Base de paie, amount line « Salaire de base par mois / par jour / par heure », Source du temps de travail, Contrat, Date de référence ancienneté, Adhérent à la CIMR, Profil de paie, Assujetti CNSS for a gérant; plus « À partir de <mois> : <montant> (<base>) » for scheduled changes) and « Situation et paiement » (À partir du mois, Personnes à charge, Situation familiale, Adresse, Mode de paiement, RIB masked or « Aucun RIB »).
| Button | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Modifier les conditions | `payroll.prepare`, employee active (a gérant profile: owner only; others see « Profil confidentiel du gérant : seul le propriétaire modifie ces conditions. ») | dialog « Conditions de paie de <nom> »: À partir du mois (applies from the 1st), Base de paie (Au mois / À la journée / À l'heure), amount, Source du temps de travail (Saisie par les RH / Pointage des chantiers / Feuilles de temps), Contrat (CDI / CDD / Contrat de chantier / Autre), Date de référence ancienneté (proposed = hire date), Adhérent à la CIMR, and for the owner: Profil de paie (Salarié / Gérant (confidentiel)) + Assujetti CNSS. **Enregistrer** (`payroll.pay_terms_set`) / Annuler | same tab, toast « Enregistré » | ⚠️ saved + toast; amount not read back by SQL (table name differs) |
| Modifier la situation | `payroll.prepare`, active | dialog « Situation de <nom> »: À partir du mois, Personnes à charge (0-20), Situation familiale (Non renseignée / Célibataire / Marié(e) / Divorcé(e) / Veuf(ve)), Adresse, Mode de paiement (Virement / Espèces / Chèque). **Enregistrer** (`payroll.pay_facts_set`) | same tab | ✅ |
| Changer le RIB | `payroll.prepare`, active | dialog « RIB de <nom> »: 24 digits with valid key; **PIN asked** (`payroll.rib_set`, step-up); new RIB applies from this month | same tab | ✅ |
Errors said in French: « RIB non valide : il faut 24 chiffres avec la bonne clé. », « Le code PIN est nécessaire pour changer le RIB. », etc.

## Employés › Photo manquante  (route /a/employes/photo-manquante)
Needs `employees.edit`. Same list as Employés with the filter « Photo manquante » pre-applied (employees created by an Excel import and still on the grey silhouette). Row → same employee form, where « Ajouter la photo » takes the picture. Same gear menu.

## Stub screens (replica build only)
Header-only lists, all needing `employees.view`; no buttons work:
- Départements (also « Configuration › Employé › Départements»): columns Département, Responsable, Société.
- Lieux de travail: Lieu de travail, Adresse professionnelle. · Motifs de départ: Motif. · Postes de travail: Poste, Département. · Types d'emploi: Type d'emploi. · Horaires de travail: Horaire de travail, Heures par semaine (moyenne). · Plans d'intégration et de départ: Plan. · Badges: Badge, Description.
- Organigramme, Tous les contrats: empty "not built" pages (no list).

---
# Paie
Menu: Paies du mois / Paramètres paie / Paiements occasionnels / Déclaration CNSS / Déclaration annuelle (9421) / Reprise des cumuls
Tile needs `payroll.view` (owner and RH). Pay data is never sent to the AI assistant. Rights: `payroll.view` reads, `payroll.prepare` writes/computes, `payroll.check` checks, `payroll.post` validates, `payroll.pay` pays, `payroll.declare` annual declaration. PIN (step-up, 60 min sliding) is asked on: Valider la paie, Changer le RIB, Enregistrer un paiement, Annuler le fichier de virement, confirm / reverse of an occasional payment, and advances above the PIN amount threshold.

## Paies du mois — month list and run wizard  (route /a/paie/mois)
### List
One card per month, newest first: month name, status badge (Brouillon / Vérifiée / Validée / Annulée), chip « Complémentaire » (supplementary run), « À recalculer », « Pas encore calculée »; « N personnes payées · M hors paie »; if computed: Net à payer, Salaire brut, Charges patronales. Intro: « Une paie par mois : saisissez le temps et les primes, calculez, puis faites vérifier. » Empty state « Aucune paie pour l'instant ».
| Button | When visible | What it does | Goes to | Test |
|---|---|---|---|---|
| Ouvrir un mois | `payroll.prepare` | dialog « Ouvrir la paie d'un mois »: field Mois (suggests the next month); **Ouvrir** (`payroll.run_open`) adds every employee with pay terms for that month and lists the others as « hors paie »; if the month exists: « Voir la paie de ce mois »; Annuler | the new run | ✅ |
| (card click) | any | opens the run | `/a/paie/mois?run=<id>` | ✅ |

### Run page `?run=<id>` — states: Brouillon → Vérifiée → Validée (or Annulée)
Header « Paie de <mois> », status badge, « Complémentaire » chip. Breadcrumb back to « Paies du mois ». Three-step bar **Temps et saisies → Calcul → Contrôle** (default step: first not done). 
| Button / link | When visible (state, permission) | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Annuler ce brouillon | state Brouillon, `payroll.prepare` | dialog « Annuler la paie de <mois> ? » « Annuler le brouillon » (`payroll.run_cancel`, destructive) / « Garder »; the month can be re-opened | month list, status Annulée | ✅ |
| Step 1 « Temps et saisies »: Lire le temps et calculer (first time) / Recalculer | Brouillon or Vérifiée, `payroll.prepare` | `payroll.run_compute`: reads validated Pointage and Feuilles de temps, computes each payslip; summary « N personnes calculées, M hors paie, K avec un point bloquant » | same page | ✅ |
| Saisir (per person; aria « Saisir le mois de <nom> ») | Brouillon or Vérifiée, `payroll.prepare` | dialog « Saisie du mois : <nom> » (see below) | – | ✅ |
| (person row click) | any | person card (below) | `?run=…&step=…&p=<employeeId>` | ✅ |
| Je sais, continuer (on a « Hors paie » person who has validated time) | blocking warning `excluded_has_time`, `payroll.prepare`, run not Validée/Annulée | dialog « Laisser <nom> hors paie » → **Confirmer** (confirms it is intended; then Recalculer) | same page, chip « Confirmé : recalculez pour en tenir compte. » | ✅ |
| Step 2 « Calcul »: Calculer la paie / Recalculer | `payroll.prepare` | as above; shows « Totaux du mois » (Net à payer, Salaire brut, Charges patronales) and « Net à payer par personne » | same page | ✅ |
| Step 3 « Contrôle » — Marquer comme vérifiée | state Brouillon, `payroll.check` (not the preparer unless owner), no blocking point | `payroll.run_check` → Vérifiée. Disabled with « Impossible tant qu'il reste un point bloquant » | status Vérifiée | ✅ |
| Valider la paie | state Vérifiée, `payroll.post` | dialog « Valider la paie de <mois> » showing head count and net; **PIN asked** (`payroll.run_post`): numbers the payslips (BP-AAAA-NNNN), writes the accounting entry (OD) | status Validée; payslips listed | ⚠️ validated, numbered PAIE-/BP-; no accounting entry was written because the accounting ledger is not activated in this company |
| Bulletins de paie (card) → « Bulletin de paie (PDF) » per person | state Validée or reversed after posting | PDF of the payslip; first print asks « Date de paiement » (« Payé le », fixed at first print) → Imprimer le bulletin / Annuler; a missing legal mention (adresse société, n° CNSS société/employé, emploi, date d'embauche, date de paiement) lists « Le bulletin ne peut pas être fait. Il manque : … » | downloaded PDF | ✅ |
| Fichier de virement | state Validée, `payroll.pay` | dialog « Fichier de virement des salaires »: Compte émetteur, Date d'exécution, Format du fichier (CSV configurable / SIMT type 34 – needs the SIMT issuer code from Paramètres paie), for CSV: Séparateur, Format de date, Format du montant, Inclure la ligne d'en-tête, Colonnes (Nom du bénéficiaire, RIB, Montant, Référence, Motif, N° bulletin, Date d'exécution, RIB émetteur); **Télécharger le fichier**. If a file exists: « Un fichier a déjà été généré le … » → Régénérer quand même | batch recorded in « Fichiers générés » | ✅ |
| Enregistrer le paiement | state Validée, `payroll.pay` | dialog « Enregistrer un paiement »: Objet (Salaires nets (4432) / CNSS (4441) / IR retenu (44525) / CIMR (4443)), Mode (Virement bancaire / Chèque / Espèces (caisse) – cash only for wages), Compte bancaire or Caisse, Date de paiement, Montant (DH, max = reste à payer), Référence, Note; **Enregistrer**, **PIN asked** (`payroll.run_pay`): accounting payment entry | « Règlements de la paie » table (Dû / Payé / Reste à payer) and « Paiements enregistrés » | ✅ |
| Annuler le fichier de virement | per generated file, owner, not yet voided | dialog with required « Motif »; **PIN** (`payroll.transfer_batch_void`): use only if the file was not sent to the bank; unblocks cash / cheque wages for those people | chip « Annulé » | ✅ |
Not in the web UI: `payroll.run_reverse` (reverse a posted run) exists in the contract but no button.

### Dialog: Saisie du mois : <nom> (`payroll.run_fill`)
Header line « Payé : <base> · Temps : <source> »; if the run is Vérifiée: « une nouvelle saisie la remet en brouillon ». Sections (shown by the person's pay basis / time source):
- **Temps travaillé**: switch « Saisir le temps à la main pour ce mois » (then Pourquoi ? required), « Présence journalière : compter les feuilles de temps en jours », Jours complets, Demi-journées, Heures travaillées, Jours d'absence non payée, Jours déclarés à la CNSS (facultatif).
- **Jours payés**: Congé payé, Jour férié payé, Jour férié travaillé.
- **Heures supplémentaires**: Jour (+25 %), Nuit (+50 %), Repos, de jour (+50 %), Repos, de nuit (+100 %).
- **Primes et remboursements**: « Ajouter une prime » / « Ajouter un remboursement » (rubrique + montant DH; Retirer), and « Assurance maladie (part salariale) » lines.
- **Avances reprises**: open advances can be added in one tap (« Avances en cours à retenir »), or « Ajouter une avance » (Référence de l'avance + Montant).
- **Confirmations**: « Je sais que cette personne n'a pas encore de n° CNSS : la payer quand même. », « Entrée ou sortie en cours de mois : je compte ce mois à la main … ».
Buttons: Enregistrer (toast « Saisie enregistrée. Recalculez la paie. »), Annuler. Validation messages « Jours complets : un nombre entier de 0 à 31 », etc.

### Person card (`&p=<employeeId>`)
Badges (base, time source, Saisi, points bloquants); « Gains », « Retenues », « Remboursements », « Charges patronales », net lines (Salaire brut, Net imposable, Net, Net à payer), « Jours déclarés à la CNSS », « Ancienneté ». Changes since last month (« Changements depuis … », RIB-changed chip).
| Button | When | What it does | Goes to | Test |
|---|---|---|---|---|
| Modifier la saisie | `payroll.prepare`, Brouillon / Vérifiée | opens the Saisie dialog | – | ✅ |
| Fiche de l'employé | `employees.view` | opens the employee form | Employés › Employés › <id> | ✅ |
| Bulletin de paie (PDF) | run Validée, person paid | as above | PDF | ✅ |
| « Avances sur salaire » block: Donner une avance | `payroll.pay` | dialog « Avance sur salaire — <nom> »: Montant (DH), Date de versement, Mode de versement (Espèces / Virement / Chèque), Caisse or Compte bancaire (facultatif), Récupération sur paie (Retenue intégrale sur la prochaine paie / Retenue mensuelle fixe + Retenue mensuelle (DH)), Motif / note; **Enregistrer l'avance** (`payroll.advance_give`; PIN above the threshold; cash or bank movement) | list of advances: chip « À récupérer » / « Récupérée », « Reste … », **Reçu PDF** per advance | ✅ |

## Paramètres paie  (route /a/paie/reglages, `payroll.view`; saves need `payroll.prepare`)
Cards: **Contrat CIMR** (current contract line; À partir du mois, Part salariale (%), Part patronale (%), Produit CIMR: Al Kamil / Al Mounassib; **Enregistrer le contrat** `payroll.settings_set`; both rates empty = no contract; toast « Contrat CIMR enregistré. Recalculez les paies ouvertes. »), **Virements SIMT** (Code émetteur SIMT (6 caractères); **Enregistrer le code**), **Rubriques de paie** (read-only list: kind Gain / Retenue / Charge patronale / Remboursement / Information, behaviour, « Inactive »).

## Paiements occasionnels  (route /a/paie/occasionnels, `payroll.view`)
For people who are not staff, paid once; IR withheld at source (rate of the year shown: « Retenue IR <année> : x % du brut », chip « Taux pas encore validé par le comptable » = can prepare, not confirm). Year selector (‹ ›). List of cards: date · number, status (Brouillon / Confirmé / Annulé), Montant brut, IR retenu, Net à payer. Below: « État annuel par bénéficiaire » with **Télécharger en CSV** / **Télécharger en PDF**.
| Button | When | What it does | Goes to | Test |
|---|---|---|---|---|
| Nouveau paiement | `payroll.prepare` | dialog: Bénéficiaire (existing list or « Nouveau bénéficiaire »: Nom et prénom, CIN, Adresse), Date du paiement, Travail fait, Montant brut (DH), Mode de paiement = Virement (cheque / cash "bientôt"), Compte bancaire; live preview Montant brut / Retenue IR / Net à payer; **Préparer** (`payroll.occasional_create`) | opens the draft (`?p=<id>`) | ✅ |
| Confirmer le paiement | draft, `payroll.pay` | PIN; gives the number, books charge, IR payable to DGI, and bank outflow (`payroll.occasional_confirm`) | status Confirmé | ✅ |
| Supprimer le brouillon | draft, `payroll.prepare` | removes the draft, nothing booked | list | ✅ |
| Annuler ce paiement | confirmed, owner only | dialog with required « Motif de l'annulation »; PIN; reverse entry (number stays used) | status Annulé | ✅ |
| Reçu (PDF) | not an unnumbered cancelled draft | downloads the voucher | PDF | ✅ |
| Retour à la liste | detail | – | list | ✅ |

## Déclaration CNSS  (route /a/paie/cnss, `payroll.view`; load needs `payroll.prepare`)
Month selector (Mois précédent / Mois suivant). Card **Préétabli CNSS du mois**: **Charger le préétabli** / **Charger un nouveau préétabli** (file AFFEBDS .txt from Damancom, parsed in the browser; errors « Ligne n : … »). Card **Correspondance avec les salariés** (matched count; preétabli persons without Mosaid employee; paid employees missing from the preétabli, chip « Sans numéro CNSS »). Card **Fichier BDS**: lists blocking points (« Le fichier ne peut pas être produit (N point(s) à régler) » with refusals such as missing CNSS numbers, days over 26, capped over real…), totals (Salaire réel total, Salaire plafonné total, Allocations familiales reversées), checkbox « Je confirme ce montant d'allocations familiales reversé à la CNSS », **Télécharger le fichier BDS** (`payroll.cnss_bds_record`). Needs a Validée run for the month and the company CNSS number (Paramètres › Sociétés). Warning shown: format follows the 2006 CNSS spec, to verify before the first filing.

## Déclaration annuelle (9421)  (route /a/paie/declaration, needs `payroll.declare`)
Year selector. Cards: **État de la déclaration** (« Tout est rempli » or « Il manque N information(s) » / « À vérifier »), **Totaux de l'année**, **Déclarant** (company data read from the fiche société with link « Modifier la fiche société » → Paramètres › Sociétés; Commune du siège picker (search name or code); Fax; Représentant légal + pièce, **Enregistrer** `payroll.dts_declarant_set`), **Salariés** (per person: Complet or gap chips Nom et prénom / Type de pièce / N° de pièce; **Modifier**/**Compléter** dialog: Nom, Prénom, Pièce d'identité (CIN / Carte de séjour), IF, PPR, Matricule interne; « Fiche employé » link → Employés), **Versements IR à la DGI** (per month: Versé / Écart / Non saisi; **Ajouter un versement**: Mois de paie concerné, Date du versement, Principal, Pénalité, Majorations, Moyen de paiement (Télépaiement / Espèces / Chèque), Référence de paiement, N° de quittance; **Annuler** per payment), « Comment Mosaid remplit le fichier » (choices to confirm with the accountant). File buttons: **Télécharger le fichier (.xml)** and **Version .zip** (disabled until nothing is missing: « Complétez d'abord les points en rouge ci-dessus. »). Help: Simpl-IR › EDI › « Envoi de fichiers EDI ».

## Reprise des cumuls  (route /a/paie/reprise, `payroll.view`; entering needs `payroll.prepare`)
For a mid-year start: year-to-date amounts already paid by the previous payroll. Year selector. Banner « N à saisir avant la première paie : <noms> ». Per person card with state chip (Saisi / Aucune paie avant Mosaid / Verrouillé / À saisir / Rien à reprendre).
| Button | When | What it does | Test |
|---|---|---|---|
| Saisir les cumuls / Corriger | not locked, `payroll.prepare` | form « Cumuls de <nom> »: Mois payés, Brut (exonérés compris), Brut imposable, Frais professionnels, Net imposable, IR retenu, Jours déclarés CNSS, Exonéré : transport / panier / représentation / autres, CNSS / AMO / CIMR / Assurance maladie salarié, Réductions pour charges de famille déduites; Note; **Enregistrer** (`payroll.opening_ytd_set`) / Annuler | ✅ |
| Aucune paie avant Mosaid | state not already "none" | `payroll.opening_ytd_none` for that person | ✅ |
| Aucune paie avant Mosaid pour toutes les personnes listées | people still missing | confirm checkbox then button: `payroll.opening_ytd_none_all` | ✅ |
| Télécharger le modèle / Fichier CSV rempli / Enregistrer N reprise(s) | `payroll.prepare` | multi-person CSV import (separator « ; »), rejected lines listed | ✅ |
A year with a validated run is « Verrouillé ».

---
## Flows
- `Pointage › Appel du jour --Signer--> feuille Signée --Valider (bureau)--> Validée --État du mois › Préparer la paie de ce mois--> Paie › Paies du mois`
- `Employés › Nouveau --Enregistrer--> fiche --onglet Paie › Modifier les conditions--> conditions de paie --Paie › Ouvrir un mois--> run Brouillon --Lire le temps et calculer / Saisir--> Calcul --Marquer comme vérifiée--> Vérifiée --Valider la paie (PIN)--> Validée + écriture OD + bulletins numérotés --Fichier de virement / Enregistrer le paiement (PIN)--> règlements (4432 / 4441 / 44525 / 4443)`
- `Validée --Déclaration CNSS: charger le préétabli → Télécharger le fichier BDS--> Damancom` ; `Validée (année) --Déclaration annuelle (9421): compléter, versements IR → Télécharger le fichier (.xml)--> Simpl-IR`
- `Employés fiche › CIN / n° CNSS modifiés --> Vérification › À vérifier`
- `Paie person card › Fiche de l'employé --> Employés › Employés › <id>`; `Déclaration annuelle › Modifier la fiche société --> Paramètres › Sociétés`
- `Employés › Photo manquante --> fiche › Ajouter la photo`


## Arabic and phone pass (2026-12-11)
Arabic desktop 1280x631 and phone 390x844 were driven on /a/employes/employes, /a/employes/nouveau, /a/pointage/*, /a/paie/{mois,reglages,reprise,occasionnels,cnss,declaration}: RTL on, Western digits only, no raw keys, no sideways scroll of the page, no page error. Screenshots looked at: ar-phone paie/mois (header, « فتح شهر » button, empty state mirrored, OK) and ar-phone employes/employes (cards, Arabic roles, long Latin name wraps, OK).

## Findings of the 2026-12-11 run (money first)
- ❌ Paramètres paie, card « Rubriques de paie » is EMPTY on a company that has not opened a pay run yet: payroll.rubrics_list returns 0 rows until the first run seeds them (screenshot shots/employes-paie/Rubriques-de-paie.png). Needs lead (db/api).
- ✅ December run validated end to end (people with time but no pay terms confirmed on screen, Recalculer, Marquer comme vérifiée, Valider la paie with PIN): 40 payslips BP-2026-nnnn, PAIE-2026-0001. No accounting entry (ledger not activated in the test company).
- ✅ 38 payslips with no opening balance recomputed independently (CNSS 4,48 % capped 6 000, AMO 2,26 %, frais pro 35/25 %, DGI annual barème, 600 DH per dependant): identical to the centime, IR within 1 centime (engine uses monthly deductions 833,33 x 12).
- ✅ 3 people checked on screen and in the PDF text: monthly (Brahim Zniber 27: gross 7 833,15, CNSS 268,80, AMO 177,03, frais pro 1 958,29, IR 102,48, net to pay 7 285,00); monthly + seniority 10 % + 12 h overtime (Said Idrissi 21: gross 8 414,40, CNSS 268,80, AMO 190,17, frais pro 2 103,60, IR 287,04, net 7 669,00); hourly + seniority + 10 h overtime (Jamal Skalli 29: gross 2 040,89, CNSS 91,43, AMO 46,12, IR 0, net 1 904,00). The payslip prints the net taxable salary but not the frais professionnels amount. Net to pay is rounded to the dirham (line Arrondies).
- ✅ Transfer file (CSV): one line per person paid by transfer (zero-net people left out), total = sum of those nets; re-issue asks the PIN; cancel needs a motif. CNSS BDS built from a fictitious préétabli: totals equal the payslips. 9421 XML: totals equal the year's payslips.
- Screen notes: the line « N personnes calculées… » is never seen (the screen jumps to step 2); the « Ajouter un versement » refusal sits out of view in the dialog; that date is a native date field.
