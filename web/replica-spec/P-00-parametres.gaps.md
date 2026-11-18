# P-00 Paramètres — gaps (W12, 2026-11-18)

References: `replica/screens/parametres/P-*.jpg` (Odoo 17, account `mon-atelier1`). Gate specs: `P-01-general-settings-top`,
`P-11-users-list`, `P-21-company-form` (and the Contacts / Employés specs, same run).

## Gates (W12 run, `.diff` port config, replica build)

| Screen | Gate 1 | Gate 2 chrome | Gate 2 whole | Over 8 % explained by |
|---|---|---|---|---|
| K-01-contacts-kanban | pass | 15.4 % | 20.8 % | (c) navbar Contacts · Fournisseurs (two partner ops), no Carte view button; (a) 211 invented customers vs 584 (pager, cards: masked text); (b) systray; (d) our app icon |
| K-02-contacts-list | pass | 20.2 % | 21.1 % | (c) the Ventes customer columns (Nom 370 vs 526 wide, Email / Vendeur / Pays stubs, no Carte button), navbar Fournisseurs; (a) row data; (b) systray |
| E-01-employees-kanban | pass | 12.9 % | 12.9 % | (c) no Département search panel (no department table: cards start at 16 not 236), image card instead of photo fill; (b) systray; (d) app icon |
| P-01-general-settings-top | pass | 36.1 % | 36.4 % | (c) sidebar: 3 rows (Paramètres généraux + links to Ventes / Comptabilité) vs 19 apps; sections Utilisateurs / Appareils et rôles / Sociétés instead of Utilisateurs (e-mail invite) / Langues / Sociétés; (b) systray |
| P-11-users-list | pass | 19.1 % | 19.1 % | (c) no subscription alert band (Odoo upsell, drop: the list sits 86 px higher), Mosaid columns, no default facet; (b) systray |
| P-21-company-form | pass | 11.8 % | 56.9 % | (c) the info line about legal fields above the sheet (moves the sheet 40 px), legal fields empty stubs, no chatter; (b) systray |

Reasons as in the README: (a) company background image, (b) systray icons, (c) a difference by design or by data
we do not have, (d) our icons.

## By design (journey J06, Ali)

- **Never an e-mail invitation.** P-01 "Inviter de nouveaux utilisateurs" (e-mail box + Inviter) and P-12 "Renvoyer
  l'email d'invitation" are not built. A person is created on its own page (name, mobile number, role, face) or as the
  shop phone account (label + a draft-only role); a device is added from the person's form with a **one-time link +
  QR shown on the screen** (POST /v1/auth/enrolments, 10 minutes, single use; the code rides in the #fragment and is
  never stored or logged by the page). The admin's PIN is asked again (pin_required -> PIN in the dialog -> retry).
- **Roles in the place of Groupes (P-13 / P-14):** owner-only editing (roles.list / roles.* refuse anyone else); a
  users.manage holder sees the roles he may give (roles.assignable), read only, with a plain note. Permission ticks
  grouped by app with French labels and the code itself (`sales.view`) next to it; a tick pulls in what it requires,
  untick removes what needs it (same table as db/src/permissions.ts, test). A shop phone role (draft only) takes the
  shop-safe codes only. `connectors.link` (0098, MCP branch) is listed as a tickable code; a server without it answers
  unknown_permission, said in French.
- **People (P-11 / P-12):** columns Nom · Rôle · Type · Téléphone (last digits only) · Statut (Actif / PIN à choisir /
  Bloqué / Archivé) instead of Se connecter · Langue · Dernière authentification · Confirmé. The form: role (people.
  set_role), Archiver / Réactiver (people.set_active), Réinitialiser le PIN / Débloquer on one of the person's active
  phones (people.reset_pin / people.unlock take a deviceId), tabs Appareils (revoke) and Droits d'accès (the role's
  ticks, read only). Who may act on whom is the server's `manageable` (never an owner).
- **Appareils (Mosaid only):** devices.list with the kind (Téléphone / Navigateur / Téléphone d'atelier / Assistant IA
  (connecteur)); `kind` arrives with 0098: until then the page derives it from isShop. Révoquer asks the PIN again.
- **AI connector switches:** drawn disabled with "Bientôt disponible" (the MCP web step).
- **Paramètres généraux:** only what Mosaid has (Utilisateurs, Appareils et rôles, Sociétés, Assistants IA). The
  sidebar links to the existing Ventes (V-20) and Comptabilité (C-60) settings pages: no second copy.

## Stubs (replica build only)

- P-01: Enregistrer / Ignorer and the search box (inert: nothing on this page is saved by them).
- P-20 list: ⠿ handle, Partenaire, Branches columns. P-21 form: every legal field (Adresse, ICE, IF, RC, Patente,
  CNSS, Téléphone, Email, Banque, RIB) and the Branches tab.

## Not drawn

- P-11 subscription alert band (Odoo upsell: drop), the 2FA toggle and Sécurité du compte tab, Préférences tab
  (language, timezone, signatures, VoIP), Langues / Discussion / Statistiques / Intégrations / Outils développeur /
  À propos sections of P-01, Groupes technical tabs (Menus, Vues, Règles).

## Missing ops / fields

- `company.legal_get` / `company.set_legal_details` over `company_legal_details` and `app.set_company_legal_details`
  (0024, Checker 'company_legal' check): the P-21 legal fields and the ICE 15-digit check wait for them.
- `people.rename` (no way to correct a person's name) and `people.set_face`.
- A face file kind on the file route (the upload uses kind `catalog`).
- `devices.list.kind` (0098, MCP branch) on this branch; the AI connector switches (MCP web step).
- `enrolments.list` / `enrolments.cancel` (an unused code cannot be withdrawn before its 10 minutes).
