# Odoo catalogue — full scope (nothing missed)

Ali, 2026-11-17: document every Odoo screen one by one, then copy it pixel by pixel (minus Odoo's logo and
name, with Mosaid's brand). This file is the master checklist. Each line gets a status in the app files:
`documented` / `not opened (why)`.

Account: Ali's own `mon-atelier1.odoo.com`, in his Chrome. Read-only: nothing is saved, sent, confirmed,
paid or deleted. Screenshots stay in `replica/screens/` (gitignored); notes contain no company data.

## A. Journeys (end to end, in order, every screen and every email / PDF along the way)

| ID | Journey | Where | Limit |
|---|---|---|---|
| J01 | Visitor → pricing → "Essai gratuit" → sign-up form → app choice → company questions → first login → onboarding | odoo.com (public) | stop before submitting the form unless Ali OKs a trial account (he signs in / verifies the e-mail himself) |
| J02 | Payment gate: plan choice, users count, monthly / yearly, checkout page, payment methods shown, invoice / receipt e-mails, trial-expiry banners and lock screen | odoo.com pricing + in-app banners + "Mon abonnement" | stop before any card or bank field; never pay |
| J03 | Log in, log out, forgotten password, 2-step verification screens, session expired | login page | no reset e-mail sent unless Ali asks |
| J04 | First-run onboarding: company set-up, logo, bank, taxes, "set up" checklists / tours inside each app | in-app | look only |
| J05 | Install / uninstall an app, app store screen | Applications | look only, never install |
| J06 | Invite a user, user form, access rights per app, groups, multi-company switcher | Paramètres › Utilisateurs | never send an invitation |
| J07 | Quote → order → delivery → invoice → payment → reconcile (F01) | Ventes, Inventaire, Comptabilité | read existing records at every stage instead of creating new ones |
| J08 | Request for quote → purchase order → receipt → vendor bill → payment (F02) | Achats, Inventaire, Comptabilité | same |
| J09 | Bill of materials → manufacturing order → consume → produce (F03) | Fabrication | read only (app is empty: document empty states and the "new" forms, discarded) |
| J10 | Late invoice → follow-up (relance) → payment → bank match (F04) | Comptabilité | same |
| J11 | Employee → contract → attendance → leave → payslip; expense by photo | Employés, Présences, Congés, Paie, Notes de frais | same |
| J12 | Every outgoing document: quote / invoice / delivery slip / PO PDFs, their e-mails and the customer portal page | "Aperçu" buttons, portal | open previews only |
| J13 | Discuss / chatter / activities / notifications / search everywhere (command palette) | global | look only |
| J14 | Odoo on a phone: same pages at phone width, and the mobile app if Ali has it | Chrome narrow window | look only |

## B. Global chrome (once)

Home app grid, top navbar, menus, systray (activities, Discuss, company switcher, user menu and each item),
control panel, breadcrumbs, search panel (Filtres / Regrouper par / Favoris), pager, every view type (list,
kanban, calendar, pivot, graph, activity, map, gantt), form anatomy, statusbar, smart buttons, notebook,
chatter, dialogs, wizards, toasts, empty states, loading states, error dialogs, keyboard shortcuts overlay,
settings page anatomy, user preferences, dark mode if present.

## C. Every app (32), every menu entry, every view and state

Order (pilot first): Ventes (pilot) → Comptabilité → Achats → Inventaire → Fabrication → Contacts →
Employés → Paie → Notes de frais → Présences → Congés → Tableaux de bord → Discussion → Paramètres →
Code-barres → Qualité → Point de vente → Projet → Feuilles de temps → Planning → Documents → CRM →
Assistance → Calendrier → To-do → Connaissances → Rendez-vous → Sondages → Signature → Recrutement →
WhatsApp → IoT.

Per app: each menu entry → each view type → search panel options → existing record form (every tab,
every statusbar state seen across records) → new record form (discarded) → every dialog / wizard
reachable without saving → configuration pages → reports → empty states.

## D. After the catalogue

1. Pixel copy, screen by screen, at the same window size (1440 × 900) and at phone width (390).
2. Side-by-side check against each screenshot (`/replica-diff` layout diff); a screen is "done" only when
   nothing on the checklist line is missing.
3. Then the screens Odoo lacks, in the same look.
