# Admin panel upgrade v2 — changelog and manual checklist

Branch `admin/upgrade-v2` (PR #522), built from #519, #520 and #521. Nothing deployed.
How to run it locally: `docs/admin-upgrade-v2-run.md`.

## Changelog

### New pages
- **Aperçu** (home): 5 KPIs with change vs last period: monthly recurring revenue (HT), paying companies, trials running, renewals due in 14 days, companies active in the last 7 days. "À traiter" cards link to the lists.
- **Abonnements**: dense table of every company (plan, status, paid until, monthly amount, seats, city, sector) with filters, sort and paging kept in the URL. A row opens a side drawer; closing it keeps filters, sort and scroll.
- **Renouvellements**: companies expiring within 14 days or already late.
- **Activité des entreprises**: churn-risk radar (dormant, falling usage, trial ending without payment).
- **Journal des actions**: every staff action with who, when, IP, and a before/after table. Filters by action, staff and date. Actions are shown in French.
- **Infrastructure**: database size, last backup and backup check (stale after 26 h), job heartbeats.
- **Modules**: one switch per module per company; everything is on until switched off.
- **Cmd+K / Ctrl+K**: search a company by name, city, full ICE or full owner e-mail; Enter opens it.

### Virement activation (in the drawer)
- Records the plan choice, the payment and the paid-until date in one database transaction, with one journal line.
- The amount is the grid price (read-only, « Montant reçu à confirmer »). The renewal date is computed, never typed: no free days from this form. Corrections go through the existing paid-until action, which needs a reason.
- A retry after a lost answer reuses the same request id, so it can't record a second payment. The older payment form on the company page now behaves the same way.
- Reviewed independently for money (PASS after 8 fixes).

### Security
- Every admin route has a minimum role checked on the server (lecture < exploitation < admin). A test fails if a new route is not in the table.
- **Staff PIN** (6 digits, stored hashed, 5 wrong tries → locked 15 min, then longer). One PIN covers 60 minutes, sliding. Required for: suspending a company, a module OFF, the payment account, a new access sheet, disabling a staff member. Choosing a PIN counts as typing it.
- Search matches ICE and owner e-mail only on the full value (no guessing letter by letter).
- No delete or impersonate routes exist.

### Design
- Menu grouped: Aperçu, Abonnements, Renouvellements, Entreprises, Diagnostics ▾, Modules, Plus ▾. Below 1200 px one burger menu.
- Tabular figures on every amount, date, count, ICE and IP; skeleton loaders; empty states; one 16 px page gutter; one `<h1>` per page.

### Database (new migrations, nothing dropped or rewritten)
- 1492 tenants, renewals, KPIs, virement activation · 1493 radar, audit search, infrastructure pulse · 1494 staff PIN, role check, module switches (`public.company_modules`, skipped in test copies).

## Checked
- Browser critic: 378 access refusals on 61 routes (no session, company account, too low a role); 16 pages show only the login without a session; PIN gate on all 5 actions incl. lockout; Cmd+K, drawer state, virement and module switches persist after reload; zero console errors; 1440 / 1280 / 1024 / 390 px without overflow or overlap.
- Typecheck (5 packages), lint, admin and web builds; admin API tests; db staff tests; admin and i18n screen tests.

## Manual checklist for Ali (after deploy)
1. Sign in to the admin. **Équipe → PIN**: choose your PIN (each staff member does this once).
2. Aperçu: the 5 numbers look right for Mon Atelier and the test companies.
3. Ctrl+K: find Mon Atelier by name, then by its full ICE.
4. Abonnements: filter + sort, open a company, close it — the list hasn't moved.
5. On a **test company only**: Activer un virement → check the invoice number and the paid-until date, then the payment line on the company page.
6. Modules: switch one module OFF on a test company (PIN asked), sign in as that company and check the module is gone from its menu; switch it back ON.
7. Journal des actions: your steps above appear in French with before/after.
8. Infrastructure: last backup is from today.
9. On your phone: the burger menu reaches every page.

## Left (not in this branch)
- Server-side block of a switched-off module's actions (today it is hidden from the menus only).
- Old "Journal" and "Santé" pages now overlap with "Journal des actions" and "Infrastructure" — remove later if the new ones are enough.
- R4 against a remote stack (`R4_ADMIN_COOKIE`): that staff session needs a PIN typed in the last 60 minutes.
