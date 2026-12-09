# Running the admin app locally (upgrade v2)

The admin program needs the production database logins, so for a local look the project's own e2e server is used:
the REAL admin API and customer API on one throw-away in-memory database (PGlite, all migrations, invented data).
Nothing is kept when it stops. No Docker and no Postgres install needed.

## Start (3 commands, from the repo root)

```bash
# once, packages from the lockfiles only
for d in contract knowledge db api web; do npm --prefix $d ci --no-audit --no-fund; done

# 1. build the admin front end
npm --prefix web run build:admin

# 2. the API side: customer API :8190, admin program :8191, test control :8192 (leave running; ~40 s to boot)
cd web && node ../api/node_modules/tsx/dist/cli.mjs e2e/admin/server.ts

# 3. (second terminal) the admin site on http://localhost:4194, /admin/v1 proxied to :8191
cd web && MOSAID_ADMIN_API_TARGET=http://127.0.0.1:8191 npx vite preview -c vite.admin.config.ts --port 4194 --strictPort
```

The admin site must be opened at exactly `http://localhost:4194` (the API accepts only that origin).
For live reload while editing instead of step 1 and 3: `MOSAID_ADMIN_API_TARGET=http://127.0.0.1:8191 npm --prefix web run dev:admin`
(then set `MOSAID_ADMIN_E2E_ADMIN_ORIGIN` to that dev origin when starting step 2).

## Sign in (invented test staff)

The server writes the generated accounts to `mosaid-admin-e2e.json` in the OS temp folder
(Windows: `%TEMP%\mosaid-admin-e2e.json`). Passwords are random per run.

- `staff.admin` : `admin@mosaid.test` (role admin, password in the file) -> use this one
- `staff.lecture` : `lecture@mosaid.test` (role lecture, read only)
- `staff.first` : `premier@mosaid.test` (admin, forced password change on first login)

Test companies seeded: "Menuiserie Essai Fini" (trial ended, read-only), "Atelier Verrou E2E", "Bureau Mur E2E",
"IA Gamma E2E" (AI usage), plus two demo requests.

## Things to try

- `/apercu` overview, `/abonnements`, `/renouvellements`, `/diagnostics/activite`, `/diagnostics/journal`,
  `/diagnostics/infrastructure`, `/modules`; the "Rechercher ⌘K" button (or Ctrl/Cmd+K) opens the palette.
- PIN: the admin starts without a PIN. Go to Équipe, create one in the PIN card (asks the account password).
  Then suspend a company, issue a new access sheet or disable a staff member: the PIN dialog opens when the server asks.
- Module switches: company page (section Modules) and `/modules`; turning one OFF asks the PIN.

## Stop

Ctrl+C in both terminals (the in-memory database disappears).
