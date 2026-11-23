# Mosaid UI Polish Checklist

Visual polish tracker for `feat/erp-visual-polish`.
Gold-standard reference screens (`SCREEN-001` list and `SCREEN-002` form) are polished first and set the shared component and CSS standards for all subsequent screens.

---

## [DONE] SCREEN-001: Ventes > Factures [GOLD STANDARD LIST] (/a/ventes/factures)
- Summary: Framed control panel and data table in crisp white cards with sticky headers, centered badges, tabular `<bdi dir="ltr">` amounts/dates, and natural `table-layout: auto` at 1024px; transformed phone (`375px`) tables into stacked cards with 44px tap targets and polished `NewInvoiceDialog` with visible input borders and right-aligned primary CTA.
- Verified: FR & AR at 1440x900, 1024x768, 375x812 + New Invoice modal; zero console/network errors, zero overflow, zero small tap targets, `tsc`/`lint`/`vitest` green.
- Page & list def: `web/src/apps/ventes/factures.list.ts`, `web/src/apps/ventes/factures.css`
- Modals / dialogs: `web/src/apps/ventes/factures.new.tsx`, `web/src/apps/ventes/factures.dialog.tsx`
- Shared list engine: `web/src/views/list/ListView.tsx`, `web/src/views/list/ListTable.tsx`, `web/src/views/list/list.css`, `web/src/views/list/widgets.tsx`, `web/src/views/ControlPanel.tsx`, `web/src/views/search/SearchBar.tsx`, `web/src/views/search/SearchPanel.tsx`, `web/src/views/dialog/Dialog.tsx`, `web/src/views/dialog/dialog.css`, `web/src/styles/customer.css`

## [DONE] SCREEN-002: Ventes > Facture Form [GOLD STANDARD FORM] (/a/ventes/factures/:recordId)
- Summary: Styled form sheets with Outfit 800 titles, crisp visible borders and focus rings on all editable inputs/selects/dates, right-aligned tabular line numbers, fit-content RTL-safe totals cards, framed chatter, and 1-column stacked line cards with 44px tap targets on phone (`375px`).
- Verified: FR & AR at 1440x900, 1024x768, 375x812; zero console/network errors, zero overflow, zero small tap targets, all columns fit at 1024px, `tsc`/`lint`/`vitest` (89/89 form tests) green.
- Page & form def: `web/src/apps/ventes/factures.form.ts`, `web/src/apps/ventes/factures.draft.ts`, `web/src/apps/ventes/factures.css`
- Modals / dialogs / tabs: `web/src/apps/ventes/factures.avoir.tsx`, `web/src/apps/ventes/factures.exemption.tsx`, `web/src/apps/comptabilite/money.tsx`, `web/src/views/preview/DocumentPreview.tsx`
- Shared form engine: `web/src/views/form/FormView.tsx`, `web/src/views/form/LinesEditor.tsx`, `web/src/views/form/Statusbar.tsx`, `web/src/views/form/Many2One.tsx`, `web/src/views/form/DateInput.tsx`, `web/src/views/form/widgets.tsx`, `web/src/views/form/form.css`, `web/src/views/chatter/Chatter.tsx`, `web/src/views/chatter/chatter.css`, `web/src/styles/customer.css`

## [DONE] SCREEN-003: Auth > Sign-in, PIN & Setup (/, /enrol)
- Summary: Widened auth card to 408px with Outfit 800 / IBM Plex Sans Arabic titles, 44px bordered inputs with indigo focus rings, tinted error banners, clean vertical separation between primary submit and ghost-bordered secondary buttons, and a subtle divider above recovery actions.
- Verified: FR & AR at 1440x900, 1024x768, 375x812; zero console/network errors, zero overflow, zero small tap targets, `lint` & 32 auth/styles tests green.
- Pages & modals: `web/src/auth/PasswordLoginPage.tsx`, `web/src/auth/FacePickerPage.tsx`, `web/src/auth/SetupPage.tsx`, `web/src/auth/PasswordResetPage.tsx`, `web/src/auth/RecoveryPage.tsx`, `web/src/auth/AuthCard.tsx`, `web/src/auth/PinField.tsx`, `web/src/auth/StepUpDialog.tsx`, `web/src/auth/AccessSheetDialog.tsx`, `web/src/auth/auth.css`, `web/src/auth/access-sheet.css`, `web/src/auth/welcome/WelcomeDialog.tsx`, `web/src/auth/welcome/welcome.css`

## [DONE] SCREEN-004: Shell, Navigation Rail, Header & App Grid (/apps)
- Summary: Expanded the App Grid to fill the workspace cleanly (6x3 balanced desktop grid, 2-column phone grid) with crisp hover borders, Outfit 800 header titles, semibold active rail links, and zero wasted right-hand margin.
- Verified: FR & AR at 1440x900, 1024x768, 375x812 + Global Search dialog; zero console/network errors, zero overflow, zero small tap targets, `lint` & 42 shell/global-search tests green.
- Shell & navigation: `web/src/shell/Shell.tsx`, `web/src/shell/CustomerNav.tsx`, `web/src/shell/Navbar.tsx`, `web/src/shell/HomeGrid.tsx`, `web/src/shell/GlobalSearch.tsx`, `web/src/shell/ActivityMenu.tsx`, `web/src/shell/NoticeMenu.tsx`, `web/src/shell/shell.css`, `web/src/shell/global-search.css`, `web/src/shell/activity-records.css`, `web/src/shell/plan.css`, `web/src/styles/customer.css`, `web/src/styles/customer-layout.css`

## [DONE] SCREEN-005: Accueil > Tableau de bord (/a/accueil/accueil)
- Summary: Balanced the 1024px KPI metrics into a clean 2x2 grid (eliminating the orphan tile), applied Outfit 800 tabular numerals to KPI figures and summary totals, removed noisy radial haze from the sales chart card, and unified card radii and hover borders.
- Verified: FR & AR at 1440x900, 1024x768, 375x812; zero console/network errors, zero overflow, zero small tap targets, `lint` & 29 Accueil tests green.
- Page & panels: `web/src/apps/accueil/page.tsx`, `web/src/apps/accueil/ProfilePanel.tsx`, `web/src/apps/accueil/SalesPanel.tsx`, `web/src/apps/accueil/start.tsx`, `web/src/apps/accueil/accueil.css`, `web/src/voice-chat/TalkToSaid.tsx`, `web/src/voice-chat/voice-chat.css`, `web/src/onboarding/GuideEntry.tsx`, `web/src/onboarding/onboarding.css`

## [DONE] SCREEN-006: Ventes > Devis (List, Kanban, Calendar, Pivot, Graph, Activity & Form) (/a/ventes/devis)
- Summary: Framed Kanban columns, Pivot tables, Graph charts, Calendar, and Activity views in consistent bordered white cards with tabular figures, hover highlights, mobile horizontal scroll-snap on grouped boards, and 44px mobile tap targets for analysis/pivot controls.
- Verified: List (FR & AR), Kanban, Graph, and Pivot at 1440x900, 1024x768, 375x812; zero console/network errors, zero overflow, `lint` & 24 kanban/analysis tests green.
- List & views: `web/src/apps/ventes/devis.list.ts`, `web/src/apps/ventes/devis.kanban.ts`, `web/src/apps/ventes/devis.analysis.ts`, `web/src/apps/ventes/devis.form.ts`, `web/src/apps/ventes/QuoteGuideHint.tsx`, `web/src/views/kanban/KanbanView.tsx`, `web/src/views/kanban/kanban.css`, `web/src/views/calendar/CalendarView.tsx`, `web/src/views/calendar/calendar.css`, `web/src/views/pivot/PivotView.tsx`, `web/src/views/pivot/pivot.css`, `web/src/views/graph/GraphView.tsx`, `web/src/views/graph/graph.css`

## [DONE] SCREEN-007: Ventes > Bons de commande & À facturer (/a/ventes/commandes, /a/ventes/a-facturer, /a/ventes/livraisons-a-facturer)
- Summary: Inherited gold-standard framed tables, sticky headers, centered badges, tabular `<bdi dir="ltr">` amounts, and phone stacked cards; verified FR & AR at 1440/1024/375 with zero overflow, zero small targets, and 24/24 `commandes.test.tsx` passing.
- Pages & dialogs: `web/src/apps/ventes/commandes.list.ts`, `web/src/apps/ventes/commandes.kanban.ts`, `web/src/apps/ventes/commandes.form.ts`, `web/src/apps/ventes/commandes.analysis.ts`, `web/src/apps/ventes/afacturer.ts`, `web/src/apps/ventes/livraison.dialog.tsx`, `web/src/apps/ventes/factures.dialog.tsx`

## [DONE] SCREEN-008: Ventes > Clients (Kanban, List & Form) (/a/ventes/clients)
- Summary: Verified 4-column responsive Kanban cards and list/form views at 1440/1024/375 with zero overflow, zero console/network errors, and zero small mobile targets.
- Pages & panels: `web/src/apps/ventes/clients.list.ts`, `web/src/apps/ventes/clients.form.ts`, `web/src/apps/ventes/CustomerMailPanel.tsx`, `web/src/apps/ventes/wholesale/CustomerCreditPanel.tsx`, `web/src/apps/ventes/wholesale/CustomerPricesPanel.tsx`, `web/src/apps/ventes/wholesale/CustomerSalesPanel.tsx`, `web/src/apps/ventes/wholesale/wholesale.css`, `web/src/apps/ventes/wholesale/credit.css`

## [DONE] SCREEN-009: Ventes > Produits & Variantes (/a/ventes/produits, /a/ventes/variantes)
- Summary: Verified Produits Kanban/List & form views at 1440/1024/375 with gold-standard card surfaces, visible input borders, and zero overflow or small tap targets.
- Pages & panels: `web/src/apps/ventes/produits.list.ts`, `web/src/apps/ventes/produits.form.ts`, `web/src/apps/ventes/wholesale/ProductSalePanel.tsx`, `web/src/apps/ventes/wholesale/packaging.lists.ts`

## [DONE] SCREEN-010: Ventes > Analyse & Configuration (/a/ventes/analyse-ventes, /a/ventes/parametres, /a/ventes/listes-prix, /a/ventes/limites-remise, /a/ventes/zones-livraison, /a/ventes/alerte-credit)
- Summary: Framed Settings panels in crisp rounded cards with clean auto scrollbars and responsive mobile stacking; added visible borders and 44px mobile tap targets on wholesale discount limit inputs (`smallTargets` 12 -> 0).
- Pages: `web/src/apps/ventes/analyse.ts`, `web/src/apps/ventes/parametres.ts`, `web/src/apps/ventes/configuration.ts`, `web/src/apps/ventes/wholesale/pricelists.ts`, `web/src/apps/ventes/wholesale/DiscountLimits.tsx`, `web/src/apps/ventes/wholesale/RepScopes.tsx`, `web/src/apps/ventes/wholesale/ZonesPage.tsx`, `web/src/apps/ventes/wholesale/CreditSettings.tsx`, `web/src/apps/ventes/wholesale/MesClients.tsx`, `web/src/views/settings/SettingsPage.tsx`, `web/src/views/settings/settings.css`

## [DONE] SCREEN-011: Comptabilité > Tableau de bord (/a/comptabilite/tableau-de-bord)
- Summary: Rounded journal cards (`12px`), aligned `.o-jcard__stat` rows vertically, applied Outfit titles and bold tabular amounts, and removed mismatched outer padding.
- Page: `web/src/apps/comptabilite/dashboard.tsx`, `web/src/apps/comptabilite/comptabilite.css`

## [DONE] SCREEN-012: Comptabilité > Factures, Avoirs & Paiements clients (/a/comptabilite/factures, /a/comptabilite/avoirs, /a/comptabilite/paiements)
- Summary: Verified gold-standard list cards, modals, and phone layout at 1440/1024/375 with zero overflow, zero console/network errors, and zero small targets.
- Pages & modals: `web/src/apps/comptabilite/clients.ts`, `web/src/apps/comptabilite/money.tsx`, `web/src/apps/comptabilite/money.css`, `web/src/apps/comptabilite/payment.new.tsx`

## [DONE] SCREEN-013: Comptabilité > Factures fournisseurs, Remboursements, Paiements & Hors délai (/a/comptabilite/factures-fournisseurs, /a/comptabilite/paiements-fournisseurs, /a/comptabilite/factures-hors-delai)
- Summary: Verified vendor bills, payments, and overdue screens at 1440/1024/375 with gold-standard tables/dialogs and zero overflow or small tap targets.
- Pages & dialogs: `web/src/apps/comptabilite/fournisseurs.ts`, `web/src/apps/comptabilite/bills.dialogs.tsx`, `web/src/apps/comptabilite/hors-delai.tsx`

## [DONE] SCREEN-014: Comptabilité > Portefeuille, Remises, Rapprochement & Relevé client (/a/comptabilite/portefeuille, /a/comptabilite/remises, /a/comptabilite/rapprocher, /a/comptabilite/releve-client)
- Summary: Framed Relevé client & portfolio filter bars in crisp white cards with visible bordered inputs and 44px mobile tap targets (`smallTargets` 3 -> 0); verified at 1440/1024/375.
- Pages: `web/src/apps/comptabilite/portefeuille.tsx`, `web/src/apps/comptabilite/portfolio.css`, `web/src/apps/comptabilite/remises.tsx`, `web/src/apps/comptabilite/bank-statements.tsx`, `web/src/apps/comptabilite/releve.tsx`

## [DONE] SCREEN-015: Comptabilité > Rapports, Taxes & Paramètres (/a/comptabilite/balance-clients, /a/comptabilite/balance-fournisseurs, /a/comptabilite/rapport-taxes, /a/comptabilite/taxes, /a/comptabilite/parametres)
- Summary: Added visible bordered inputs and 44px mobile tap targets across Balance clients and Rapport taxes filter controls (`smallTargets` -> 0) and framed report filter bars and tables cleanly.
- Pages & dialogs: `web/src/apps/comptabilite/rapports.tsx`, `web/src/apps/comptabilite/configuration.ts`, `web/src/apps/comptabilite/taxes.dialogs.tsx`

## [DONE] SCREEN-016: Achats > Demandes de prix, Bons de commande & Analyse (/a/achats/demandes, /a/achats/bons, /a/achats/receptions, /a/achats/analyse)
- Summary: Verified Achats list, form, KPI, and analysis views at 1440/1024/375 with gold-standard card tables, visible borders, and zero overflow or small targets.
- Pages & dialogs: `web/src/apps/achats/commandes.list.ts`, `web/src/apps/achats/commandes.form.ts`, `web/src/apps/achats/kpis.tsx`, `web/src/apps/achats/facture.tsx`, `web/src/apps/achats/receptions.tsx`, `web/src/apps/achats/analyse.ts`, `web/src/apps/achats/achats.css`

## [DONE] SCREEN-017: Inventaire > Vue d'ensemble (/a/inventaire/apercu)
- Summary: Aligned `.o-opcards` and `.o-stock-recent` flush with the control panel, applied Outfit 700 card titles, and verified FR & AR at 1440/1024/375 with zero overflow, zero small targets, and 52/52 `inventaire.test.tsx` passing.
- Page: `web/src/apps/inventaire/overview.tsx`, `web/src/apps/inventaire/inventaire.css`

## [DONE] SCREEN-018: Inventaire > Réceptions, Livraisons, Retours, Transferts & Rebut (/a/inventaire/receptions, /a/inventaire/livraisons, /a/inventaire/retours, /a/inventaire/interne, /a/inventaire/rebut)
- Summary: Verified stock operations lists and forms at 1440/1024/375 with gold-standard tables, stacked mobile cards, and zero overflow or small tap targets.
- Pages & dialogs: `web/src/apps/inventaire/receptions.tsx`, `web/src/apps/inventaire/livraisons.tsx`, `web/src/apps/inventaire/retours.tsx`, `web/src/apps/inventaire/transferts.tsx`, `web/src/apps/inventaire/reassort.dialog.tsx`

## [DONE] SCREEN-019: Inventaire > Stock, Emplacements, Historique & Entrepôts (/a/inventaire/stock, /a/inventaire/emplacements, /a/inventaire/historique, /a/inventaire/reassort, /a/inventaire/entrepots)
- Summary: Verified Stock views in FR & AR at 1440/1024/375 with tabular figures, bidi isolation, zero overflow, and zero small targets.
- Pages: `web/src/apps/inventaire/stock.tsx`, `web/src/apps/inventaire/configuration.ts`, `web/src/apps/inventaire/inventaire.css`

## [DONE] SCREEN-020: Fabrication > Ordres de fabrication, Consommations & Atelier (/a/fabrication/ordres, /a/fabrication/consommations, /a/fabrication/atelier, /a/fabrication/fiches)
- Summary: Verified Fabrication lists, cards, and forms at 1440/1024/375 with zero overflow, zero console/network errors, and zero small mobile targets.
- Pages: `web/src/apps/fabrication/ordres.tsx`, `web/src/apps/fabrication/apercu.tsx`, `web/src/apps/fabrication/consommations.tsx`, `web/src/apps/fabrication/produits.tsx`, `web/src/apps/fabrication/configuration.ts`, `web/src/apps/fabrication/fabrication.css`

## [DONE] SCREEN-021: CRM > Pipeline, Activités, Prévision & Configuration (/a/crm/pipeline, /a/crm/mes-activites, /a/crm/prevision, /a/crm/analyse, /a/crm/etapes)
- Summary: Framed DragBoard columns in bordered inset cards and enlarged `.o-crm-col__btn` and short `.o-navbar__brand` links to 44x44px on phone (`smallTargets` 9 -> 0); 28/28 `crm.test.tsx` passing.
- Pages: `web/src/apps/crm/board.tsx`, `web/src/apps/crm/opportunities.tsx`, `web/src/apps/crm/config.tsx`, `web/src/apps/crm/ui.tsx`, `web/src/apps/crm/crm.css`, `web/src/views/kanban/DragBoard.tsx`, `web/src/views/kanban/dragboard.css`

## [DONE] SCREEN-022: Contacts > Contacts & Fournisseurs (/a/contacts/contacts, /a/contacts/fournisseurs)
- Summary: Verified Contacts Kanban/List & partner forms at 1440/1024/375 with gold-standard card surfaces and zero overflow or small tap targets.
- Pages: `web/src/apps/contacts/screens.ts`, `web/src/apps/contacts/config.ts`

## [DONE] SCREEN-023: Documents > Drive, Inspecteur, Pièces & Espaces (/a/documents/documents, /a/documents/pieces, /a/documents/espaces, /a/documents/etiquettes, /a/documents/parametres)
- Summary: Framed Drive in a crisp rounded card, harmonized the dark inspector slab with customer light/dark tokens, rounded workspace rows, stacked cleanly on mobile, and fixed all 44px workspace tap targets (`smallTargets` 9 -> 0); 28/28 `documents.test.tsx` passing.
- Pages & inspector: `web/src/apps/documents/DrivePage.tsx`, `web/src/apps/documents/Inspector.tsx`, `web/src/apps/documents/RecordDocuments.tsx`, `web/src/apps/documents/espaces.tsx`, `web/src/apps/documents/etiquettes.tsx`, `web/src/apps/documents/documents.css`, `web/src/apps/documents/record-documents.css`

## [DONE] SCREEN-024: Projet > Projets, Tableau de tâches, Feuilles de temps & Analyse (/a/projet/projets, /a/projet/mes-taches, /a/projet/taches, /a/projet/feuilles, /a/projet/analyse)
- Summary: Verified Projets cards, DragBoard columns, task lists, and mobile 44px column actions at 1440/1024/375 with zero overflow and zero small tap targets.
- Pages: `web/src/apps/projets/projects.tsx`, `web/src/apps/projets/board.tsx`, `web/src/apps/projets/tasks.tsx`, `web/src/apps/projets/timesheets.tsx`, `web/src/apps/projets/bilan.tsx`, `web/src/apps/projets/config.tsx`, `web/src/apps/projets/ui.tsx`, `web/src/apps/projets/projets.css`

## [DONE] SCREEN-025: Marchés > Appels d'offres, Avis publiés & Recommandés (/a/marches/appels-offres, /a/marches/avis, /a/marches/recommandes)
- Summary: Aligned `.tender-overview` and `.tender-workboard .o-dragboard` flush with the control panel, added visible borders and focus rings to all Avis/Marchés form inputs, and verified 1440/1024/375 with zero overflow and zero small mobile targets.
- Pages & panels: `web/src/apps/marches/tenders.tsx`, `web/src/apps/marches/notices.tsx`, `web/src/apps/marches/reco.tsx`, `web/src/apps/marches/dialogs.tsx`, `web/src/apps/marches/panels.tsx`, `web/src/apps/marches/marches.css`, `web/src/apps/marches/notices.css`, `web/src/apps/marches/reco.css`

## [DONE] SCREEN-026: Marchés > Contrats, Cautions, Décomptes, Paiements, Échéances & Analyse (/a/marches/contrats, /a/marches/cautions, /a/marches/decomptes, /a/marches/paiements, /a/marches/echeances, /a/marches/analyse, /a/marches/configuration)
- Summary: Verified Marchés contract lists, KPIs, and forms at 1440/1024/375 with gold-standard card tables, bordered inputs, zero overflow, and zero small targets.
- Pages: `web/src/apps/marches/contracts.tsx`, `web/src/apps/marches/contract-panels.tsx`, `web/src/apps/marches/dossier.tsx`, `web/src/apps/marches/guarantees.tsx`, `web/src/apps/marches/decomptes.tsx`, `web/src/apps/marches/payments.tsx`, `web/src/apps/marches/next.tsx`, `web/src/apps/marches/analyse.tsx`, `web/src/apps/marches/analyse.css`, `web/src/apps/marches/config.tsx`, `web/src/apps/marches/ai-costs.tsx`

## [DONE] SCREEN-027: Vérification > En attente & Historique (/a/verification/attente, /a/verification/historique)
- Summary: Added crisp visible borders and focus rings to `.o-field__input` / `<select>` filters across Vérification, verified framed tables and 1440/1024/375 responsiveness with zero overflow and zero small targets.
- Pages: `web/src/apps/verification/pages.tsx`, `web/src/apps/verification/review.tsx`, `web/src/apps/verification/tender.tsx`, `web/src/apps/verification/contract.tsx`, `web/src/apps/verification/verification.css`

## [DONE] SCREEN-028: Chantiers > Chantiers, Sur le chantier & Demandes (/a/chantiers/chantiers, /a/chantiers/terrain, /a/chantiers/demandes)
- Summary: Verified Chantiers Kanban/List views and empty states at 1440/1024/375 with framed control panels, zero overflow, and zero small mobile targets.
- Pages: `web/src/apps/chantiers/chantiers.tsx`, `web/src/apps/chantiers/terrain.tsx`, `web/src/apps/chantiers/requests.tsx`, `web/src/apps/chantiers/panels.tsx`, `web/src/apps/chantiers/store.tsx`, `web/src/apps/chantiers/ui.tsx`, `web/src/apps/chantiers/chantiers.css`

## [DONE] SCREEN-029: Employés > Employés, Photos manquantes & Nouvel employé (/a/employes/employes, /a/employes/photo-manquante, /a/employes/nouveau)
- Summary: Verified Employés lists and bordered form controls at 1440/1024/375 with zero overflow and zero small mobile targets.
- Pages: `web/src/apps/employes/screens.ts`, `web/src/apps/employes/new.tsx`, `web/src/apps/employes/photo.tsx`, `web/src/apps/employes/wage.tsx`

## [DONE] SCREEN-030: Pointage > Appel, À valider, Journaliers & Mois (/a/pointage/appel, /a/pointage/a-valider, /a/pointage/journaliers, /a/pointage/mois)
- Summary: Verified Pointage date selector, control bar, and empty/list views at 1440/1024/375 with crisp bordered inputs, zero overflow, and zero small targets.
- Pages: `web/src/apps/pointage/rollcall.tsx`, `web/src/apps/pointage/office.tsx`, `web/src/apps/pointage/journalier.tsx`, `web/src/apps/pointage/correct.tsx`, `web/src/apps/pointage/ui.tsx`, `web/src/apps/pointage/pointage.css`

## [DONE] SCREEN-031: Boîte de réception & Poste de travail (/a/inbox/boite, /a/poste/travail)
- Summary: Enlarged `.o-inbox__filter` controls to 44x44px on phone and verified Inbox & Poste de travail at 1440/1024/375 with zero overflow and zero small mobile targets.
- Pages: `web/src/apps/inbox/pages.tsx`, `web/src/apps/inbox/item.tsx`, `web/src/apps/inbox/upload.tsx`, `web/src/apps/inbox/inbox.css`, `web/src/apps/poste/poste.tsx`, `web/src/apps/poste/poste.css`

## [DONE] SCREEN-032: Paramètres > Général, Utilisateurs, Rôles, Appareils, Sociétés & IA (/a/parametres/general, /a/parametres/utilisateurs, /a/parametres/roles, /a/parametres/appareils, /a/parametres/societes)
- Summary: Rounded `.mo-lang__btn` buttons, framed Settings cards with clean scrollbars and bordered inputs, enlarged `.mo-activity-types__edit` on mobile, and verified 1440/1024/375 with zero overflow and zero small targets.
- Pages & dialogs: `web/src/apps/parametres/general.tsx`, `web/src/apps/parametres/users.ts`, `web/src/apps/parametres/new-person.tsx`, `web/src/apps/parametres/person-edit.tsx`, `web/src/apps/parametres/people-dialogs.tsx`, `web/src/apps/parametres/roles.tsx`, `web/src/apps/parametres/rights.tsx`, `web/src/apps/parametres/devices.ts`, `web/src/apps/parametres/enrolments.ts`, `web/src/apps/parametres/company.ts`, `web/src/apps/parametres/company-metadata.tsx`, `web/src/apps/parametres/notifications.tsx`, `web/src/apps/parametres/voice.tsx`, `web/src/apps/parametres/parametres.css`, `web/src/apps/parametres/voice.css`

## [DONE] SCREEN-033: Profil, Abonnement & Premiers pas (/profil, /abonnement, /premiers-pas)
- Summary: Fixed broken horizontal flex squashing in `.mo-profile__box` into crisp vertical white cards (FR & AR, desktop & phone), styled `.o-offer` plan cards with Outfit 800 headings and 44px `.o-offers__back` targets, and verified 50/50 profile/plan/guide vitest tests passing.
- Pages: `web/src/shell/ProfilePage.tsx`, `web/src/plan/PlanShell.tsx`, `web/src/onboarding/GuidePage.tsx`, `web/src/onboarding/onboarding.css`, `web/src/shell/plan.css`

