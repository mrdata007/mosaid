# Paramètres (Settings, `base` / `base_setup`) — screen catalogue

Odoo 17.0+e (Edition Enterprise, read on the page), FR, account `mon-atelier1`. Frame: CSS viewport **1280 × 631**
(see README). Screens + metrics in `replica/screens/parametres/` (git-ignored — they show user names, e-mails, the
company address). Shared chrome is in `00-global.md`. **No personal data here** (no user names, logins, e-mails,
phones, addresses, IDs). ID prefix: **P-**. Models `res.config.settings`, `res.users`, `res.groups`, `res.company`.
Shorthand: `x,y WxH | size/weight/line-height | colour | bg | p | m | b | r`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b + README "Views that write by themselves". Nothing typed, no tick, no
selection changed; settings left without Enregistrer. **Never clicked:** Nouveau (user / group / company), Inviter,
Renvoyer l'email d'invitation, the statusbar steps, any gear item (Archiver, Dupliquer, Supprimer, Modifier le mot de
passe, Désactiver la 2FA, Envoyer les instructions de réinitialisation, Libellés utilisateur, Tâches assignées, Privacy
Lookup, Imprimer, Ouvrir l'URL du kiosque), the 2FA toggle, any access-rights select / checkbox, the *Employé* smart
button, *Gérer les utilisateurs / Ajouter des langues / Gérer des sociétés* links, *Activer le mode développeur*,
Acheter des crédits, Copier (kiosk URL), the systray Présences button.

**Incidents: none.** Counts: see `employes.md` (one check covers both files).

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| P-00 | Top menus | navbar | documented | P-00-menu-utilisateurs-societes |
| P-01 | Paramètres généraux page (sidebar of apps, all sections) | Paramètres généraux | documented (+metrics) | P-01-* |
| P-11 | Utilisateurs list (+ search, optional cols, gear) and kanban | Utilisateurs & Sociétés › Utilisateurs | documented (+metrics) | P-11-* |
| P-12 | User form: Droits d'accès / Préférences / Sécurité du compte, gear | row (admin user) | documented (+metrics) | P-12-* |
| P-13 | Groupes list | direct action `base.action_res_groups` (menu only in debug mode) | documented | P-13-groups-list |
| P-14 | Group form: 7 tabs | row | documented | P-14-* |
| P-20 | Sociétés list | Utilisateurs & Sociétés › Sociétés | documented | P-20-companies-list |
| P-21 | Company form: Informations générales / Branches, gear, chatter | row | documented (+metrics) | P-21-company-form |
| — | Per-app settings pages (CRM, Ventes, …) | sidebar | only Employés / Paie / Présences / Notes de frais read → `employes.md` E-90…E-93 | — |
| — | New user / group / company forms | Nouveau | **not opened**: brief = never create users; a new user form is dirty at once (default groups) | — |
| — | Technique menu, Traductions, Activer le mode développeur | debug mode | **not opened** (debug mode not entered) | — |
| — | Phone width | — | not captured (README screen limit) | — |

---

## P-00 Top menus — `P-00-menu-utilisateurs-societes.jpg`

Navbar: app name **Paramètres** · **Paramètres généraux** (direct link, action 82) · **Utilisateurs & Sociétés** ▾ →
Utilisateurs · Sociétés. (Without debug mode there is no *Groupes*, *Technique* or *Traductions* menu.)

## P-01 Paramètres généraux — `P-01-general-settings-top.jpg` (+metrics), `-discussion.jpg`, `-bottom.jpg`

- **Control panel:** primary **Enregistrer** 16,54 ~90×32 · secondary **Ignorer** 110,54 68×32 · title "Paramètres"
  14/400 (not the 16.8 breadcrumb) · search box centred 434,54 412×32, autofocused (border `#74b4b9`), placeholder
  "Rechercher…". No pager, no view switcher. Enregistrer/Ignorer always shown (not only when dirty).
- **Left sidebar** 0,103 217 wide, bg `#f9fafb`, scrolls on its own: one row per app, 40 high, 13/400/40, p 0 32 0 16,
  app icon (colour) + label; selected row bg `#e6f2f3`, text `#111827`. Order: Paramètres généraux · CRM · Ventes ·
  Calendrier · Achats · Inventaire · Fabrication · Comptabilité · Projet · Signature · Planning · Feuilles de temps ·
  Employés · Paie · Documents · Recrutement · Présences · Notes de frais · Point de vente. Clicking a row replaces the
  right pane with that app's block (one block in the DOM at a time).
- **Right pane:** section header band full width 217→1264, h 40, bg `#e7e9ed`, 15/500/18 `#111827`, p 11.2 16 11.2 32.
  Settings in 2 columns (box 472 wide, p 0 16, left border line); each = optional checkbox at left (x ≈ 266) + label
  14/500 `#374151` + muted description + controls / teal arrow links "→ …" (btn-link 14/500 `#017e84`).
- **Sections (general block), in order:** *Utilisateurs* (Inviter de nouveaux utilisateurs: e-mail input "Saisir une
  adresse email" + primary **Inviter** | "N Utilisateurs actifs ?" + → Gérer les utilisateurs) · *Langues* ("N Langues" +
  → Ajouter des langues) · *Sociétés* (company card: name bold + address lines + → Mise à jour de l'information | "1
  Société" + → Gérer des sociétés; Mise en page du document: → Configurer la mise en page du document, Couleur de
  l'en-tête / de bouton; Modèles d'email) · *Unités de mesure* (Poids: ◉ Kilogrammes ○ Livres; Volume: ◉ Mètres cubes
  ○ Pieds cubes) · *Discussion* (Activités → Types d'activités; Utiliser les serveurs de messagerie personnalisés;
  Domaine alias (select + →); Utiliser des serveurs ICE Twilio (Twilio Compte SID, Jeton d'authentification du compte
  Twilio); Serveur SFU (URL, Clé); Liste de serveur ICE personnalisée → Serveurs ICE; Restreindre le rendu du modèle;
  WhatsApp; Clé API Tenor GIF, Filtre de contenu Tenor GIF, Limites Tenor GIF; Traduction des messages) ·
  *Statistiques* (Digest d'emails) · *Contacts* (Envoyer le SMS, Autocomplétion de partenaires, Odoo IAP) ·
  *Permissions* (Compte client: ○ Sur invitation ○ Inscription gratuite; Réinitialisation du mot de passe; Droits
  d'accès par défaut; Clefs API) · *Intégrations* (Plugin email, Images Google, Authentification OAuth, Authentification
  LDAP, Bibliothèque d'images Unsplash (Clé d'accès, ID d'application), Géo localisation, Carte itinéraires (Jeton),
  reCAPTCHA (Clé du site, Clé secrète, Score minimum), Cloudflare Turnstile, Asterisk (VoIP): IP du serveur PBX,
  WebSocket, Environnement VoIP) · *Outils développeur* (3 teal links: Activer le mode développeur · … (avec les
  assets) · … (avec les assets test)) · *À propos* (Google Play + App Store black badges, "Odoo 17.0+e (Edition
  Enterprise)", "Copyright © 2004 Odoo S.A. Odoo Enterprise Edition License V1.0").

## P-11 Utilisateurs — `P-11-users-list.jpg` (+metrics), `P-11-users-search-dropdown.jpg`, `P-11-users-kanban.jpg`

- Action 68; default facet **Utilisateurs internes**; views **List** (default) · **Kanban**; pager `1-3 / 3`.
- **Info alert** under the control panel, full width 16,98 1248×74: bg `#d1ecf1`, text `#0e616e` 14/400, p 16, r 4,
  left border `#b9e3ea`: "Tous les utilisateurs ont été utilisés. Vous pouvez toujours ajouter un nouvel utilisateur
  ici. Pour acheter plusieurs utilisateurs à la fois, visitez **votre abonnement** page ou contacter votre représentant
  commercial Odoo." (link 14/500 `#017e84`). Shown on list, kanban and the user form.
- **List columns:** ☐ · **Nom** 205 · **Se connecter** · **Langue** · **Dernière authentification** (dd/mm/yyyy
  hh:mm:ss) · **Statut** (badge pill **Confirmé** bg `#28a745` white 12/500, p 3 9.84, r 800) · optional toggle.
  Optional columns: none (only "+ Ajouter un champ personnalisé").
- **Search:** Filtres: Utilisateurs internes · Utilisateurs du portail | Utilisateurs inactifs | Authentification à deux
  facteurs activée · Authentification à deux facteurs désactivée | Ajouter un filtre personnalisé. Regrouper par: only
  "Ajouter un groupe personnalisé ▾". Favoris: Enregistrer la recherche actuelle ▸.
- **Gear:** Importer des enregistrements · Tout exporter · Connaissances · Feuille de calcul.
- **Kanban:** 3 cards per row, 405×81 (m 4 8), letter tile 64×64 left (coloured, white capital), name 13/700, envelope
  icon + login line, green presence dot top-right, language badge 9.75/400 right.

## P-12 User form — `P-12-user-form-droits-acces.jpg` (+metrics), `-droits-acces-scrolled.jpg`, `-preferences.jpg`, `-securite.jpg`, `P-12-user-gear-menu.jpg`

- **Control panel:** Nouveau (outline) · breadcrumb "Utilisateurs / <name>" + gear · centre smart button **Employé 1**
  (people icon) · right: Knowledge icon · pager. Same info alert band as P-11 under it.
- **Header:** secondary button **Renvoyer l'email d'invitation** left; statusbar right **Jamais connecté › Confirmé**
  (current step bg `#e6f2f3`, border `#017e84`, 14/500 `#111827`).
- **Sheet:** label **Nom** 14/500 over h1 33.6/500 · label **Email ?** over an h2-size input 21/500 · avatar 90×90
  top-right (camera ⊕ placeholder). No chatter on users.
- **Tabs:** Droits d'accès · Préférences · Sécurité du compte (tab 14/400, p 8 16, h 38).
- **Droits d'accès:** 2-column grid of separators (13/700 caps, line under) each with "label ? : select" rows
  (label 14/500 `#111827`, select borderless 455 wide). Separators and fields seen (left → right, top → bottom):
  *SALES* Vente · Point de vente · Signer | *SERVICES* Rendez-vous · Projet · Feuilles de temps · Assistance;
  *ACCOUNTING* Comptabilité · Banque | *INVENTORY* Inventaire · Achats; *MANUFACTURING* Qualité · Fabrication |
  *MARKETING* Sondages; *HUMAN RESOURCES* Planning · Employés · Contrats · Congés · Recrutement · Notes de frais ·
  Présences · Paie | *PRODUCTIVITY* Documents; *ADMINISTRATION* Administration; *OTHER* WhatsApp · Tableau de bord.
  26 selects in all. Option lists (read from the DOM, nothing chosen): Vente = (vide) / Utilisateur : mes documents
  seulement / Utilisateur : tous les documents / Administrateur; Feuilles de temps = … ses propres feuilles de temps
  uniquement / … toutes les feuilles de temps / Administrateur; Comptabilité = Afficher les fonctionnalités de
  comptabilité - Lecture seule / Facturation / Montrer les fonctions de comptabilité complètes / Paramétrage
  facturation; Banque = Valider le compte bancaire; Employés = Gestionnaire : Gérer tous les employés /
  Administrateur; Contrats = Manager de l'employé / Administrateur; Congés = Gestionnaire : Gérer toutes les demandes /
  Administrateur; Recrutement = Interviewer de recrutement / Gestionnaire : Gérer toutes les candidatures /
  Administrateur; Notes de frais = Approbateur de l'équipe / Approbateur de tout / Administrateur; Paie = Manager /
  Gestionnaire : Gérer tous les contrats / Administrateur; Administration = Droits d'accès / Paramètres; most others
  Utilisateur / Administrateur.
- **Préférences:** *LOCALISATION* Langue ? (select + teal globe icon) · Fuseau horaire ? (select) · Notifications ?
  (radio ◉ Recevoir par email ○ Recevoir dans Odoo) · Signature email (html); *SIGNATURES NUMÉRIQUES* Signature
  numérique · Initiales numériques (signature boxes 600 wide with grey "SIGNATURE" placeholder); *VOIP* Nom
  d'utilisateur VoIP / Numéro d'extension · Secret VoIP · Appeler à partir d'un autre périphérique ☐ · Numéro de
  périphérique externe · Rejeter les appels entrants ☐ · Comment passer des appels sur mobile (radio Ask · VoIP ·
  Device's phone); *INVENTAIRE* Entrepôt par défaut.
- **Sécurité du compte:** separator *AUTHENTIFICATION À DEUX FACTEURS* + toggle switch (off) on the same line; muted
  paragraph "L'authentification à deux facteurs ("2FA") est un système de double authentification. …" + ⓘ teal link
  "En savoir plus". (Toggle **not** clicked.)
- **Gear:** Libellés utilisateur | Archiver · Dupliquer · Supprimer | Tâches assignées · Modifier le mot de passe ·
  Désactiver l'authentification à deux facteurs · Envoyer les instructions de réinitialisation du mot de passe ·
  Privacy Lookup.

## P-13 Groupes — `P-13-groups-list.jpg`

Action 67 (reached by URL; no menu without debug). Facet **Groupes internes**; pager `1-80 / 125`; list only. One
column **Nom du groupe** 1191 ("<Application> / <Nom>", e.g. "Congés / Administrateur") + optional toggle.

## P-14 Group form — `P-14-group-form-utilisateurs.jpg`, `P-14-group-form-droits-acces.jpg`

Breadcrumb "Groupes / <App> / <Nom>" + gear; pager. No statusbar, no chatter. Top fields: **Candidature** (= the
application category, as Odoo translates it) · **Nom** (+ teal **FR** translation badge) · **Partager le groupe ?** ☐.
Tabs: **Utilisateurs** (embedded list Nom · Se connecter · Langue · Dernière authentification · Statut + × per row,
"Ajouter une ligne") · **Hérité** · **Menus** (list: Menu) · **Vues** · **Droits d'accès** (embedded list Nom · Modèle ·
Accès en lecture · Accès en écriture · Droit de création · Droit de suppression — teal checkboxes — + 🗑 per row) ·
**Règles sur les enregistrements** (Nom · Modèle · Domaine · Lire · Écrire · Créer · Supprimer) · **Notes**. Nothing
clicked inside the embedded lists (cells are editable).

## P-20 Sociétés — `P-20-companies-list.jpg`

Action 51; no facet; views List (default) · Kanban; pager `1-1 / 1`. Columns: ☐ · ⠿ handle 33 · **Nom de la société**
419 · **Partenaire** 294 · **Branches** 461 · toggle. Gear and search not opened (same anatomy as P-11).

## P-21 Company form — `P-21-company-form.jpg` (+metrics)

Breadcrumb "Sociétés / <name>" + gear; pager; **no smart buttons, no statusbar**. Label "Nom de la société" over h1
33.6/500 (placeholder "par ex. My Company"); logo 90×90 top-right. Tabs: **Informations générales** · **Branches**
(inactive tab text teal `#01585c`).
- Informations générales — left: **Adresse** composite (Rue… · Rue 2… · Ville · État · Code postal · Pays) · **Tax ID ?**
  · **ID de la société ?** · **Devise**; right: **Phone** · **Mobile** · **Email** · **Site web** ("par ex.
  https://www.odoo.com") · **Domaine de messagerie** · **Couleur** (small colour swatch).
- Branches — embedded list Nom de la société · Partenaire · Branches + "Ajouter une ligne" (empty).
- Gear: Imprimer · Supprimer · Ouvrir l'URL du kiosque.
- Chatter below the sheet (Envoyer un message primary · Note · WhatsApp | 🔍 📎 followers Suivre).

## Trial measurements — `mosaid-test-2` (2026-11-18, Odoo 20.0+e, dark mode) — for V-20 / V-21 gaps
Screen `replica/screens/parametres/V-20-T01-parametres-generaux.jpg` (git-ignored; shows an invited e-mail).
- Left app list `.settings_tab` 201 wide, bg `#1f1f23`. Row `.tab` 201×**40**, 13/400 line 40, p `0 32 0 16`,
  r `0 8 8 0`; **selected** bg `#1f2f31` + inset bar `2px 0 0 0 #1cbcb1` (left). App icon box 23 px wide,
  **m-right 10** (icon ↔ name gap 10, not 12).
- Section header `.app_settings_header` 1030×40, 15/500/18, bg `#3e3f47`, p `11.2 16 11.2 32`.
- `.o_settings_container` p `0 16 0 32`, m `16 0 24`; boxes two per row, `.o_setting_box` 472 wide, p `0 16`,
  m `8 0` (so **16 between rows**); right pane p-left 12, m-left 8, **left line 1 device px `#3e3f47`**.
- Label `.o_form_label` 14/500/21, m-bottom 16; help `.text-muted` 14/400 `#b3b4b8/0.76`.
- "?" doc link `a.o_doc_link` 18×19, glyph 14 px, teal `#1cbcb1`, m-right 8.
- Link buttons ("→ Gérer les utilisateurs") 14/500 teal, p `5 10`, h 32. Invitation pill 13/500, p `3 8`, b + text
  primary `#c175ad`, r 800.
