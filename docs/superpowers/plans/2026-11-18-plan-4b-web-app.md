# Plan 4b — The web app (Odoo look, Mosaid brand) — Implementation Plan

Replaces the **app parts** of `2026-11-17-plan-4-apps.md` (Blocks B–E were written for an Expo app). Block A (api/, contract/, db/ 0001–0042) stays as built. Written by Fable (delegated by Ali, DECISIONS 2026-11-17 last row).

## For Ali — 5 lines

1. **One web app, in the browser first.** Same screens become the Android / iPhone app later (Capacitor). Nothing is installed on the office computer.
2. **It looks and works like the ERP you use today**, screen by screen, measured against your screenshots, with Mosaid's name, logo and colours. The Mosaid-only screens (owner home, face login, worker, Checker, pictures and speaker) come after, in the same look.
3. **Login on a computer:** the admin makes a one-time link; opening it once ties that browser to the person; then a 6-digit code each day, and again before posting money documents. No password, no SMS, no e-mail.
4. **Builders start today** on what does not depend on the catalogue (tooling, login, the shell, the list engine); each catalogued screen group then becomes one task, Ventes first.
5. **Cost now: zero.** Free libraries only, no new service, no download outside the project (tests drive the Chrome already on the PC). Still yours: server order, deploy, Apple / Google accounts, merge to `main`.

---

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development (or superpowers:executing-plans). Checkbox steps. Test first. **Stop at every REVIEW STOP.** One builder per folder at a time (`web/` vs `api/`+`contract/`+`db/`) — never two agents in the same file.

**Goal:** the pilot office and owner run sales (then the other apps) in a browser, on screens that copy Odoo's layout and behaviour, served by the Block A API, with nothing in the web code that blocks the later phone wrap.

**Branch:** `feature/plan-4b-web` (from `main`). Small commits, one per task. Merge to `main` is Ali's.

**Stack (versions = npm registry `latest` on 2026-11-17; re-check at install, see "Library facts"):**
Vite 8.3 · React 19.3 · TypeScript 7.0 (same as api/) · React Router 8.5 (data mode, `createBrowserRouter`, client only) · TanStack Query 5.108 · Zod 4 via `@erp/contract` only · React Hook Form 7.92 · i18next 27 + react-i18next 18 · Vitest 5.1 + Testing Library (react 16.3, user-event 14.6, jest-dom 7) + jsdom 31 · Playwright 1.65 driving the installed Chrome (`channel: 'chrome'`, no browser download) · pngjs 7 + pixelmatch 8 (diff tool) · stylelint 18 + stylelint-use-logical · plain CSS with `design/tokens.css` (no CSS framework, no CSS-in-JS). Later, when their task comes: Chart.js 4.6 (graph view), FullCalendar 7 (calendar view), @floating-ui/react (dropdown placement), @dnd-kit/core (kanban drag), Capacitor 8.6 (phones).

## Global constraints

- `PROJECT.md` fixed rules and Plan 4's "Global Constraints" still hold where they are not about Expo: database is the authority (no total, VAT, number or permission computed in `web/`); writes only through registry ops; never a role name in web code (screens appear from `me.permissions` codes); secrets from the environment; never claim a test passed without its output; **[Docs]** = open the official page for the installed version before using a call, note the URL in the commit body, stop and report if the docs disagree.
- **Nothing of Odoo's is copied as a file:** no source code, CSS, JS, fonts shipped by Odoo, icons drawn by Odoo, app icons, illustrations, logo or name. We copy what the screen looks like and how it behaves, from screenshots and measured numbers. The string "Odoo" never appears in `web/src` or in the built bundle (test).
- **No company data in git.** `replica/screens/` stays ignored. Committed specs hold numbers and labels only; fixtures use invented names.
- **French strings only through the catalogue** (`web/src/i18n/fr/*.json`); a literal user-facing string in a component fails lint.
- **Logical CSS only** (`inline-start/end`); stylelint fails on `left`/`right`/`margin-left`….
- **The web bundle holds no secret and no token.** Session and device secret live in `httpOnly` cookies the script cannot read (W-D3).
- Every task ends with, pasted as printed: `web/`: `npx vitest run`, `npx tsc --noEmit`, `npm run lint`, `npm run build`, and `npm run e2e` when the task has a screen; `api/` + `contract/` suites when touched; `db/` full suite when a migration was added (check the last number in `db/migrations/` first — today 0042).

## Decisions

### W-D1. Stack: Vite + React SPA **[decided]**

| | Vite + React SPA (chosen) | Next.js | Expo for web (old plan) |
|---|---|---|---|
| Capacitor later | native fit: Capacitor needs a folder with `index.html` — that is `web/dist` | needs static export, and its server features (the reason to pick it) go unused | not Capacitor |
| Servers to run | none new: Caddy serves static files next to the API | a Node web server to keep alive, or static export | none |
| Odoo pixel copy | plain DOM + CSS, full control | same | React Native primitives fight pixel copy |
| Fit with the repo | Vitest already used in api/, contract/, db/ | adds its own build and conventions | Jest, Metro |
| Monthly cost | 0 | 0 | 0 |

Router: **React Router 8, data mode, client-only** (most used, boring). Considered TanStack Router (better typed URL params, smaller community) and no router (Odoo-like action stack by hand: more code to own). Server state: **TanStack Query**. Client state: URL (view type, filters, page, record id) + React context for session; no state library until the phone outbox. Forms: React Hook Form; validation messages come from server codes. **No UI kit** (MUI, Bootstrap, Ant): each would have to be un-styled to reach Odoo's pixels; we own ~20 components instead.

### W-D2. Layout

```
web/
  package.json            own node_modules + lock (root has no npm workspaces: keep it); "@erp/contract": "file:../contract"
  index.html  vite.config.ts  tsconfig.json  vitest.config.ts  playwright.config.ts  .stylelintrc.json
  src/
    main.tsx  router.tsx
    api/        client.ts (callOp)  transport.ts (cookie | bearer | fixture)  errors.ts  query.ts
    auth/       session.tsx  EnrolPage  ChoosePinPage  LoginPage  StepUpDialog
    shell/      Navbar  HomeGrid  AppMenu  Systray  ActionContainer  Breadcrumbs
    views/      ControlPanel  search/ (SearchBar SearchPanel Facet model.ts)  Pager  ViewSwitcher
                list/  kanban/  form/ (Sheet Group Field widgets Statusbar SmartButtons Notebook Lines)
                calendar/  pivot/  graph/  activity/  chatter/  dialog/  toast/  states/ (loading empty error)
    apps/       registry.ts   ventes/ (menu.ts  devis.list.ts  devis.form.ts  …  fixtures/)
    mosaid/     (later) shapes, Photo, Speaker, owner/, worker/, checker/, face login
    i18n/       index.ts  fr/{common,shell,views,ventes}.json  ar/ (empty, falls back to fr)
    styles/     tokens.css (copy of design/tokens.css, test keeps them identical)  brand-map.css  odoo-metrics.css  base.css  fonts.css
  replica-spec/ <screen-id>.json   measured numbers per screen (committed, no data)
  tools/        diff.mjs  metrics.ts
  e2e/          *.spec.ts  __screenshots__/ (our own baselines, invented data)
```

**Screens are data.** An app screen is a typed *view definition* (`devis.list.ts`: columns, widgets, default filter, filters, group-bys, the op that feeds it) rendered by the generic components in `views/`. No per-screen layout code unless the catalogue shows a one-off. This is what makes 32 apps affordable.

### W-D3. Web login **[security-sensitive: Sonnet review + Fable verdict before use]**

- **Same origin.** The browser talks to one origin: `https://app.mosaid.ma` serves `web/dist` and proxies `/v1/*` to the API (Caddy; in dev, Vite's proxy to `localhost:8080`). No CORS anywhere. `api.mosaid.ma` stays for the native apps later.
- **Enrolment of a browser = one-time link.** The admin's existing `POST /v1/auth/enrolments` (step-up) is unchanged; the screen shows the QR (phones) **and** a link `https://app.mosaid.ma/enrol#c=<code>` (computers). The code sits in the URL fragment, so it never reaches a server log or a Referer. The page posts it to `POST /v1/web/enrol`, then removes it from the address bar. **The server creates the 32-byte device secret** and sets it as a cookie; script never sees it. Same 256-bit single-use 10-minute code as the QR, so the "QR only, no typed codes" decision keeps its meaning (nothing guessable is typed).
- **Cookies:** `__Host-mo_dev` (device secret, `HttpOnly; Secure; SameSite=Strict; Path=/`, long-lived, re-sent on each login to renew) and `__Host-mo_sess` (session token, same flags, 12 h as in Block A). Only SHA-256 hashes are stored, as today.
- **Daily login:** `POST /v1/web/login { pin }` → the server reads the device cookie, runs the same `auth.begin_login` / compare / `auth.finish_login` path, sets the session cookie, answers `{ expiresInSeconds }` (no token in the body). Choose PIN: `POST /v1/web/pin { pin }`. Step-up: existing `POST /v1/auth/step-up { pin }`, session from the cookie. Logout: `POST /v1/web/logout` clears the session cookie; the device cookie stays (the admin revokes a browser like a phone).
- **Which screen to show:** `GET /v1/web/session` → `{ state: 'no_device' | 'needs_pin' | 'signed_out' | 'signed_in', displayName?, faceFileId? }`. It tells the holder of the cookies about himself only.
- **CSRF:** `SameSite=Strict` + `__Host-` prefix, plus on every cookie-authenticated request the API requires the header `X-Mosaid-Web: 1` and an `Origin` in `WEB_ORIGINS` (else `403 bad_origin`). Sibling sub-domains count as "same site" for SameSite, so the header + Origin check is not optional.
- **Headers served with the app (Caddy, Block E; Vite preview in tests):** `Content-Security-Policy: default-src 'self'; img-src 'self' blob: data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`. Fonts are self-hosted (`@fontsource/*`), no third-party request at all.
- **Phones later (Capacitor):** the native shell uses the existing Bearer routes with the secret in Keychain / Keystore; `web/src/api/transport.ts` hides the difference (`cookie` | `bearer`).
- **Pilot limit:** one browser profile = one person. Two people on one PC use two Chrome profiles. Several people per browser arrives with the face-login layer (L2).

**API changes (task W4; no change to existing routes' behaviour for Bearer clients):**

| # | Change | Where |
|---|---|---|
| 1 | `sessionToken(req)` = Bearer header, else `__Host-mo_sess` cookie; used by `/v1/op/:name`, files, step-up, enrolments | `api/src/http.ts`, `server.ts`, `auth/routes.ts`, `files/routes.ts` |
| 2 | New `POST /v1/web/enrol`, `/v1/web/pin`, `/v1/web/login`, `/v1/web/logout`, `GET /v1/web/session` — thin wrappers over the same `auth.*` functions | `api/src/auth/web-routes.ts`, `contract/src/ops/auth.ts` (bodies / answers) |
| 3 | Cookie parsing / setting: `@fastify/cookie` **[Docs: version for Fastify 5]** | `api/package.json`, `server.ts` |
| 4 | CSRF guard for cookie-authenticated requests (`X-Mosaid-Web`, `Origin`) → new API code `bad_origin` | `api/src/auth/web-guard.ts`, `contract/src/errors.ts` |
| 5 | Per-device rate-limit key also reads the device cookie | `auth/routes.ts` |
| 6 | Config: `WEB_ORIGINS` (list), `COOKIE_SECURE` (default `true`; `false` allowed only when `HOST` is loopback) | `api/src/config.ts`, `.env.example` |
| 7 | `auth.device_state(secret_hash)` (SECURITY DEFINER, `app_auth` only) for `GET /v1/web/session`, **only if** `auth.pin_context` + `auth.session_context` cannot answer it — then migration `0043` | `db/migrations/` |
| 8 | `Cache-Control: no-store` on all `/v1/auth/*` and `/v1/web/*` answers; file answers add `Cross-Origin-Resource-Policy: same-origin` | routes |
| 9 | `create-company` / `reset-owner` CLIs also print the enrol link for a computer | `api/src/cli/` |

### W-D4. Copying Odoo pixel by pixel **[colours (first bullet) and gate 2 revised 2026-11-18: see W-D4b]**

- **Geometry from Odoo, hues from Mosaid.** `styles/odoo-metrics.css` holds every measured number as a variable (`--o-navbar-h`, `--o-cp-h`, `--o-list-row-h`, `--o-list-font`, `--o-btn-pad-inline`, …). `styles/brand-map.css` maps each Odoo colour *role* to a Mosaid token: primary button and active facet → `--mo-indigo`; links, active view button, focus outline → `--mo-indigo` / `--mo-indigo-100`; text → `--mo-ink`; status badges → the Mosaid status tokens; borders and greys → `--mo-line*`. Components read only these two files — no number or hex inside a component (stylelint rule).
- **Font:** the catalogue measured a **system stack** (`-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Ubuntu, "Noto Sans", Arial, sans-serif`; Segoe UI on Windows), 14 / 21 px. Copied office screens use that same stack (no font file, nothing of Odoo's). IBM Plex Sans Arabic stays as the Arabic fallback; Outfit stays for the wordmark and the Mosaid-only big numbers; IBM Plex Sans is used on Mosaid-only screens only.
- **Icons:** the same public icon set the catalogue identifies, if its licence is free (to verify: Font Awesome Free); else Lucide. Glyphs and app icons that are Odoo's own drawings are **redrawn by us** in the same box. App tiles on the home grid = Mosaid tiles (same tile size and grid; our icons and the six `--mo-app-*` hues).
- **Labels:** Odoo's usual French labels, exact strings from the catalogue files. The product name and logo are always Mosaid's.
- **Every element of a screen is classified** in its view definition: `live` (backed by an op), `stub` (drawn to match, inert, `aria-disabled`, listed in `web/replica-spec/<screen>.gaps.md`), or `drop` (Odoo-only: upsell, Studio, IAP, VoIP, their support widget). Build flag `VITE_REPLICA=1` shows stubs (for the diff); the pilot build hides them. A stub never fakes data.
- **Phone width:** no Odoo phone reference exists yet (W-D5). Until the phone block (P1), copied screens under 768 px only have to be usable: no sideways page scroll, targets ≥ 44 px, `DESIGN-SYSTEM.md` §5 rules, our own baselines. They are matched to Odoo's phone layout when its reference is captured.
- **Search is not free-form on the server.** Odoo lets the client send any filter; our API runs fixed SQL. Each list op takes one `ListQuery` (`filters: enum[]`, `groupBy: enum | null`, `search: { field: enum, text } | null`, `sort: { field: enum, dir }`, `offset`, `limit ≤ 80`), every value an enum from the contract, mapped inside one fixed parameterised statement. "Filtre personnalisé" and "groupe personnalisé" are stubs. Favourites are kept in the browser (localStorage) until a server op exists.

**The diff loop (three gates; a screen is done when all pass and no line of its catalogue checklist is missing):**

1. **Numbers — the gate that decides** (committed, runs anywhere): `web/replica-spec/<screen>.json` is transcribed from the catalogue (`<ID>.metrics.json` where one exists, else the measured lines of `00-global.md` / `<app>.md`), numbers and CSS values only. A Playwright test opens our screen **in the frame written in the spec** (`viewport_css`, normally 1280 × 631, and `dpr` 1.5) and reads the same properties: **every box value (x, y, w, h, padding, radius) within ±1 CSS px; font size, weight and line height exact; borders compared as "1 px CSS"** (Chrome reports 0.667 at 150 %, which is the same thing). An element with no measured numbers cannot be called done: the cataloguer measures it first.
2. **Edges — a help for the eye, not a pass mark** (local, needs the ignored screenshots): `npm run diff -- <screen-id>` renders our screen with `VITE_REPLICA=1` in the same frame at device scale 1.5, scales it to the reference JPEG's size (1280 wide), turns both to edge maps (colours do not count), masks the data regions, 3 px tolerance (JPEG blur). It prints the mismatch and writes side-by-side, overlay and diff images to `web/.diff/`. **Over 8 % = the QA agent must open the overlay and explain or fix**; the QA agent always ticks the catalogue checklist line by line against the side-by-side. No hard fail on this number: the references are lossy JPEGs. The architect sets the final warning level at W10.
3. **Our own drift** (committed): Playwright `toHaveScreenshot` PNG baselines of each of OUR screens with invented data, `maxDiffPixelRatio 0.002`, at **1280 × 631 CSS, device scale 1.5** (Ali's real screen) and 390 × 844 (device scale 2), LTR; plus one RTL baseline per generic component.

### W-D4b. Colour policy and gate rules **[decided 2026-11-18 at the W10/W11 review — replaces "hues from Mosaid" in W-D4]**

**Why:** Ali's words are "copy Odoo's look pixel by pixel (minus logo and name)" and "acceptable as long as Odoo's logo and name are never used and Mosaid's own brand (name, logo, colours) is applied"; the picture / colour-plus-shape layer is "added on top", and only after the copy ("only then add the screens Odoo lacks … picture / speaker layer"). The only exceptions he names are logo and name. W-D4's "hues from Mosaid" went further than that: a dark navbar, pale badges and solid indigo tiles are a different look, and no gate caught it because gate 1 has no colour and gate 2 ignores colour. W-D4's first bullet is withdrawn; geometry, font, icons, labels, live/stub/drop stay.

**1. Colours — everything as measured, one brand swap.** `brand-map.css` holds the catalogue's values (`00-global.md` colour and role tables) as they are; it is the only file allowed to contain them.
- **Takes Mosaid's brand:** the logo and name everywhere; the reference's brand purple role → Mosaid Indigo: `#714b67` → `--mo-indigo`, its hover `#52374b` → `--mo-indigo-hover`, its light `#f1edf0` → `--mo-indigo-100` (primary buttons, outline-primary "Nouveau", filter facet label, smart-button value, light-primary toggle, loading toast); the focus ring; app tile **icons** (ours, `--mo-app-*` hues).
- **Stays as measured:** navbar **white** `#ffffff` with text `#111827` / `#1f2937`; page `#f9fafb`; surfaces, borders `#d8dadd`, grey buttons `#e7e9ed`, text `#374151` / `#111827` / `#5f636f`; the teal action role (`#017e84`, `#e6f2f3`, `#74b4b9`: links, active view switch, statusbar current step, group-by facet, field focus); info amount `#0180a5`; selected row `#d1ecf1`; **status badges = solid pill, white text, measured fills** (`#28a745`, `#17a2b8`, `#d8dadd` with dark text; our extra states Refusé / Expiré use `#dc3545` and the reference's warning yellow, to be measured by the cataloguer).
- **Mosaid layer (status shape in the badge, pictures, speaker): off on copied screens until Block 4**, behind one switch (`data-mo-layer`); when on it is drawn inside the reference pill, not instead of it. `--mo-nav-*`, the `--mo-*-bg` status pairs and the yellow draft pill are used by Mosaid-only screens only.
- Teal stays for now because it is neither a logo nor a name; turning it indigo later is a one-variable change (Ali's call, listed in "Only Ali").

**2. Gate 1 gains colours.** Spec keys `color`, `backgroundColor`, `borderColor` (computed `rgb`), **exact**, for every element the catalogue gives a colour for; the swap table above is the only allowed mapping (written once in `tools/metrics.ts`, not per spec). A screen with no colour keys is not done.

**3. Gate 2: 8 % stays the warning level, but the comparison must be like with like.**
- Before measuring: mask every data region (menu screens: mask the rows around the menu box); compare the same state (today `V-03-form-devis-state` is compared on the wrong tab — the reference shows "Autres informations", ours "Lignes de la commande": mask below the tab strip or use the matching reference); the replica build shows stubs.
- **Done = chrome regions (navbar, control panel, list header, menu / dialog box, form button row + statusbar) ≤ 8 %, and every remaining difference on the whole screen is a line in `<id>.gaps.md` with one accepted reason.** The diff tool prints both numbers (chrome regions listed in the spec as `chrome`). Still no hard fail on the whole-screen number.
- **Accepted reasons (explain, do not fix):** (a) invented data vs the company's data (text, amounts, avatars, company background image); (b) element classed `drop` (upgrade, Studio, VoIP, Présences, support widget); (c) not in the database yet — a `stub` or absent, with the task that brings it (Vendeur, activities → W12, optional products, sections / notes, Livré / Facturé, smart buttons → S2); (d) our own icon drawing in the same box; (e) Mosaid logo and name; (f) the purple → indigo swap (invisible to the edge diff anyway).
- **Defects (fix, never "explain"):** a colour, background or border that is not the catalogue's (outside the swap); an element that has data or an op behind it but is missing or in another order (form pager "1 / 1" with arrows, customer address + ICE); a label that differs from the catalogue string (statusbar step is "Envoyé", not "Devis envoyé"; the list badge keeps "Devis envoyé"); a different widget for the same field (date); a different flow for the same button (Confirmer); anything that moves a neighbour's box.

**4. Home grid 85 %.** The geometry of the one tile is right (first column x 257, same row and tile size). The number is not a geometry fault: we draw 1 tile against 33 on a photo background, so nearly every edge is unmatched — but gate 1 only proved one tile, never the 6-column wrap. Real defects seen: the tile is a solid indigo square (reference: **white tile, radius 6, coloured icon inside**); the page background is the view grey (reference default `#e7e9ed`; Ali's brown image is company data = reason (a)); the navbar is dark. Fix in W10b: white tiles; `#e7e9ed` background; caption colour for the plain background measured by the cataloguer (the catalogued one is white on the company image); in the replica build the grid shows a stub tile (white tile, our icon, catalogue caption, inert) for every catalogued app so gate 1 checks x / y of tiles 1, 6, 7 and the last one. A company background image is a later option, not built now.

**5. Builder's open points.**
- **Confirmer on a draft = server change, not a web workaround.** New op `quotes.confirm` (`sales.manage`): draft **or** sent → sales order in **one transaction** (a draft is numbered and dated today exactly as `send_quote` does, then accepted; nothing is skipped, the number series stays gap-free). `quotes.accept` stays for phones. The form shows **Confirmer** in "Devis" and "Envoyé" as in the reference; **"Marquer comme envoyé" leaves the button row** and becomes the gear-menu entry "Marquer le devis comme Envoyé" (catalogue wording, `quotes.send`). **Annuler** on a quote has no op today: add `quotes.cancel` (draft or sent → cancelled; the check `(status = 'draft') = (number IS NULL)` must then allow a cancelled quote without a number) — same API task, new migration `0049`, normal review (no money moves), every-op-every-role test extended. Until it merges, Confirmer on a draft is a stub; the browser never chains send + accept as two calls.
- **Date field = our own widget.** Text input showing `dd/mm/yyyy` whatever Windows is set to, strict parsing (also accepts `d/m/yy` and `ddmmyyyy` on blur), value kept as ISO `yyyy-mm-dd`; `<input type="date">` is removed from copied screens (`views/form/widgets.tsx`). Its calendar popover is our own small component (no library), built when the cataloguer has measured the reference popover; until then typing only. Phone width may keep the native picker (P1 decides).
- **Bundle: not a blocker, set a budget.** Today 607 kB raw = **180 kB gzip** in one file. Rule: first load ≤ 250 kB gzip of JS; each app (`apps/<app>`) and each heavy view (calendar, graph, pivot — W14) is a lazy route chunk; FullCalendar and Chart.js never in the first chunk. A build test fails over the budget. `chunkSizeWarningLimit` is not raised to hide it.
- **npm audit: 7 high, all in dev tools** (vite, vitest, stylelint, @vitejs/plugin-react, through picomatch / fdir / tinyglobby); **`npm audit --omit=dev` = 0** (run 2026-11-18). The offered "fix" is a downgrade to older major versions: **not applied; never `npm audit fix --force`.** Accepted while nothing of it ships to the browser, the dev server listens on loopback only, and the tools run on our own files only. Rule: `npm audit --omit=dev` must be 0 at every REVIEW STOP; the dev list is re-checked at each dependency update and upgraded when a fixed version exists.

### W-D5. Reference frame and catalogue method **[revised 2026-11-17 after the Ventes catalogue]**

Facts: Ali's PC runs Windows at 150 % on a 1280 × 800 (CSS) screen; Chrome gives a CSS viewport of 1280 × 631 (575 with the info bar); the screenshot tool returns JPEG only; the tab cannot be narrowed to 390 px. **Nothing on Ali's system is changed.** So:

- **(a) Baseline = 1280 CSS px wide, device scale 1.5, height as written in each spec (631 or 575).** This is the pilot user's real screen, so it is the right target anyway. **The measured numbers are the source of truth** (gate 1); the JPEGs are for the eye and the checklist (gate 2); our own PNGs guard against drift (gate 3). The earlier "PNG at 1440 × 900" request is withdrawn. Web builder: the `playwright.config.ts` desktop project becomes 1280 × 631 at `deviceScaleFactor: 1.5` (regenerate baselines once); the metrics test takes its frame from each spec file.
- **(b) Phone width:** not captured now, and not a blocker. Copied screens stay "usable" under 768 px (W-D4). The Odoo phone reference is taken in the phone block (P1), read-only, by the first of these that works without touching Windows settings: Chrome DevTools device emulation in Ali's Chrome; else Odoo in the browser of a real phone / its Android app, with Ali signing in himself. Gate 1 then applies at that frame; until then there is no phone gate against Odoo.
- **(c) The other 31 apps: same method, same files, full depth, in two waves.** Wave 1 (keeps one app ahead of the builders): Comptabilité → Achats → Inventaire → Fabrication → Contacts → Employés → Paramètres (users and rights, J06). Wave 2: the rest in SCOPE.md order, in the background; it never blocks a builder, and nothing in it is built before Fable writes that app's data plan. Journeys are slotted with the app they touch.
- **Per app the cataloguer delivers:** every screen and state as JPEG + notes (as for Ventes); a `<ID>.metrics.json` for **each form** and for any anatomy not already in `00-global.md` (shared chrome is not re-measured); the data regions to mask; no company data in notes or JSON; the frame recorded in every JSON (`viewport_css`, `dpr`).
- **Missing for Ventes today:** 11 of 76 screenshots have a metrics file. Before a Ventes group is built, its forms and one-off layouts get one (the quote form in each state first).

### W-D6. Languages

French now. i18next with one namespace per app; keys typed from `fr/*.json` (a missing key fails `tsc`). Numbers, money and dates through `Intl` (`fr-MA`), money always `90 720,00 DH`-style (W10c) inside an LTR-isolated span. Arabic later = add `ar/*.json` + `dir="rtl"` on `<html>`; nothing else. Kept ready now by: logical CSS (lint), no string concatenation (interpolation only), plurals through i18next, icons that point (chevrons, arrows, statusbar) mirrored by CSS, digits never mirrored, and the RTL baseline of gate 3.

### W-D7. Ready for phones (Capacitor) without building them now

Static build with relative asset paths; API base from `VITE_API_BASE` (empty = same origin); auth behind `transport.ts`; every write goes through one `callOp()` choke point that already sends a `clientEventId` on draft ops (the outbox slots in there later); file inputs through one `<PhotoInput>`; `viewport-fit=cover` + safe-area insets; no hover-only information. Online-first on the web: no service worker, no offline cache in this plan.

## Tasks

Legend: **[NOW]** needs no catalogue. **[CAT:x]** needs catalogue file / group x. Each task: write failing tests → implement → green → commit.

### Block 0 — start now

**W1. Workspace and tooling [NOW]**
- Files: `web/package.json`, `index.html`, `vite.config.ts` (dev proxy `/v1` → `http://localhost:8080`), `tsconfig.json` (strict, same options as api/), `vitest.config.ts`, `playwright.config.ts` (`channel: 'chrome'`, projects `desktop 1280×631 @1.5` (see W-D5) and `phone 390×844 @2`, web server = `vite preview`), `.stylelintrc.json`, lint config, `src/main.tsx`, `e2e/smoke.spec.ts`; root `package.json` scripts `test:web`, `typecheck` += web; `.gitignore` += `web/dist`, `web/.diff`, `web/test-results`.
- Done when: `npx vitest run` (1 sample test) green; `npx tsc --noEmit` clean; `npm run build` writes `web/dist/index.html`; `npm run e2e` opens the built page in the installed Chrome and saves a screenshot **with no browser download**; a component importing `ALL_OPS` from `@erp/contract` builds and `z` is the contract's instance; lint fails on a planted `margin-left` and on a planted literal French string in JSX, passes when removed; api/, contract/, db/ suites untouched and green.
- Note: `typescript-eslint` 8.73 declares `typescript <6.1` — it does not accept TS 7. Use a linter that does not depend on the TypeScript package (Oxlint **[Docs]**), and if it has no "no literal string in JSX" rule, a small Vitest meta-test that parses `src/**/*.tsx`. Do not downgrade TypeScript.

**W2. Tokens, fonts, base CSS, languages [NOW]**
- Files: `web/src/styles/{tokens.css,brand-map.css,odoo-metrics.css,base.css,fonts.css}`, `web/src/i18n/{index.ts,fr/common.json}`, `web/src/mosaid/Shape.tsx` (the five status shapes; draft = two-tone document), `preview/mosaid-ui.css` (draft SVG to `#FFC21F` / `#6B4400`, dashed border on `.mo-pill[data-s="draft"]` — v0.3 tokens).
- Done when: test proves `web/src/styles/tokens.css` is byte-identical to `design/tokens.css`; fonts load from the bundle (e2e: zero requests to another origin); `odoo-metrics.css` exists with provisional values marked `/* provisional */` (from `design/tokens.css` density) — the test of W10 later forbids that marker; `t()` typed, missing key fails `tsc`; `?rtl=1` sets `dir="rtl"`; money formatter table test (`9072000` → `90 720,00 DH` (W10c), LTR-isolated); the built bundle does not contain the string `odoo` (case-insensitive) outside `replica-spec`.

**W3. API client from the contract [NOW]**
- Files: `web/src/api/{client.ts,transport.ts,errors.ts,query.ts}`, `web/src/api/__tests__/*`, `web/src/apps/fixtures.ts`.
- Interfaces: `callOp<T extends OpDef>(op: T, input: OpInput<T>): Promise<OpOutput<T>>` → `POST /v1/op/<name>`, header `X-Mosaid-Web: 1`, `credentials: 'same-origin'`; input parsed with `op.input` before sending, answer parsed with `op.output`; failures become `ApiFailure { status, code: ApiErrorCode }`; `useOp(op, input)` / `useOpMutation(op)` on TanStack Query with key `[op.name, input]`; `401 no_session` → session context goes to `signed_out`; `401 pin_required` → opens the step-up dialog and retries once. `fixtureTransport(map)` for tests and Playwright: **every fixture is parsed by the op's output schema**, so fixtures cannot drift from the contract.
- Done when: unit tests for each branch above (success, each 401 kind, 403, 409 business code, 429, 500 with `requestId`, network error, schema mismatch → `bad_answer`); no code path stores a token; `tsc` proves a wrong input type or an unknown op name does not compile.

**W4. API: cookie login for browsers [NOW — other builder, `api/` + `contract/` only] — REVIEW STOP (security)**
- Files: table in W-D3.
- Done when (api tests, PGlite + PG16): enrol by link code → `Set-Cookie __Host-mo_dev` with all four flags, no secret in the body; second use of the code → `401 invalid_code`; login with cookie + PIN → session cookie, no token in body; 5 wrong PINs lock exactly as the Bearer path (parallel test reused); cookie-authenticated op without `X-Mosaid-Web` or with a foreign `Origin` → `403 bad_origin`; Bearer clients unchanged (whole existing suite green, counts pasted); logout clears the session cookie and the next op is `401`; revoked device → `GET /v1/web/session` = `no_device`; no cookie value in any log line (log-capture test); `<img>`-style `GET /v1/files/:id` works with the cookie alone and still `404`s for another company. Sonnet security review, then Fable verdict, before W5 is called done.

**W5. Login screens [NOW, after W3; uses W4 through fixtures until it lands]**
- Files: `web/src/auth/*`, `web/src/i18n/fr/auth.json`, `e2e/auth.spec.ts`.
- Screens: enrol (reads `#c=`, posts, wipes the fragment), choose PIN (twice; `weak_pin` shown), login (centred card, PIN field, logo), step-up dialog, session expired, locked (says: ask your admin), logout. Layout = plain card for now; restyled on the catalogue's login page (J03) in W10; faces arrive in L2.
- Done when: component tests for every state and every code (`invalid_login`, `new_pin_required`, `weak_pin`, `invalid_code`, `rate_limited`, offline); the PIN never reaches `localStorage`, `sessionStorage`, the URL or a log (test); e2e against the real local API (docker compose) once W4 is in: enrol → choose PIN → login → an op → step-up → logout.

**W6. Shell skeleton [NOW, after W2–W3]**
- Files: `web/src/router.tsx`, `web/src/shell/*`, `web/src/apps/registry.ts`, `web/src/views/states/*`, `e2e/shell.spec.ts`.
- Interfaces: `AppDef { id, nameKey, icon, hue, needs: PermissionCode[], menu: MenuNode[] }`; routes `/` (home grid), `/a/:app/:action`, `/a/:app/:action/:recordId`; view state in the query string (`view`, `f`, `g`, `q`, `sort`, `page`); breadcrumbs from the navigation stack; an app tile and a menu entry render only if `me.permissions` grants `needs`; error boundary; the four states (loading skeleton, empty, error + retry, success toast).
- Done when: tests — tile hidden without permission, deep link restores view + filters + page, back button walks the breadcrumb, unknown route → home, keyboard: Tab order and visible focus on navbar and grid; own baselines (gate 3) for home grid and an empty app at both sizes + RTL.

**W7. List engine [NOW, after W6]**
- Files: `web/src/views/{ControlPanel,Pager,ViewSwitcher}.tsx`, `views/search/*`, `views/list/*`, `contract/src/ops/common.ts` (`ListQuery`, `ListPage<T>` — coordinate with the api builder, one file owner at a time).
- Interfaces: `ListViewDef<Row> { op, columns: ColumnDef[] (widget: text | date | money | badge | avatar | activity | handle, optional: 'show' | 'hide'), filters, groupBys, defaultFilters, searchFields, selectionActions }`; search model ⇄ URL ⇄ `ListQuery`; facets, panel Filtres / Regrouper par / Favoris, date sub-options, pager `1-80 / 308`, column sort, optional-columns menu, row selection bar, grouped rows with counts and sums, footer totals (sums come from the server).
- Done when: unit tests of the search model (toggle, facet removal, group order, URL round trip); list tests (sort, select all on page, group expand, optional column kept per browser); every state; keyboard (arrows in the panel, Enter toggles, Esc closes and returns focus); gate 3 baselines. All sizes come from `odoo-metrics.css` (stylelint proves no raw px in `views/`).

**W8. Diff tooling [NOW, parallel to W6–W7]**
- Files: `web/tools/{diff.mjs,metrics.ts}`, `web/e2e/replica.spec.ts`, `web/replica-spec/README.md` (the JSON format of W-D4 / W-D5).
- Done when: the tool's own tests pass on synthetic images (identical → 0 %; shifted 1 px → under threshold; shifted 4 px → over; recoloured → 0 %; masked region ignored); `npm run diff -- <id>` with a missing reference prints "no reference" and exits 0 without failing the suite; metrics test reads a sample spec and fails on a 2 px planted difference.

**S1. Sales operations on the API [NOW — api builder, after W4]** (server half of old Task 18; no new business rule)
- Files: `contract/src/ops/{partners,sales}.ts`, `api/src/registry/{partners,sales}.ts`, `api/test/sales-flow.test.ts`, `api/src/cli/seed-demo.ts` (invented company "Atelier Démo", 30 customers, 60 quotes in every state).
- Done when: old Task 18's API tests (HT totals from the server, `not_live`, `check_required`, `pin_required`, permissions per template role); `quotes.list` takes a `ListQuery` and the registry meta-test still proves every SQL is one literal with no substitution; seed is idempotent.

### Block 1 — Odoo chrome, pixel pass **[CAT: `00-global.md` + PNG + metrics]** — REVIEW STOP

**W10. Global chrome to the pixel:** navbar, app menu dropdowns, systray, home grid, control panel, search box and panel, pager, view switcher, list (header, rows, badges, selection bar, optional columns), login page. Files: `styles/odoo-metrics.css`, `styles/brand-map.css`, `replica-spec/G-*.json`, `replica-spec/V-01-devis-list.json`. Done when: no `/* provisional */` left; gates 1–3 pass for `G-01-home-grid`, `V-00-menu-*`, `V-01-devis-list`, `V-01-search-dropdown`, `V-01-search-date-expanded`, `V-01-search-favoris-save`, `V-01-selection-bar`, `V-01-optional-columns`, `V-01-actions-menu`. Gate 1 decides; the architect sets the gate 2 warning level here. Also here: office screens switch to the system font stack (W-D4).

**W11. Form engine [CAT: first form in `ventes.md`]:** sheet, groups, field widgets (char, text, many2one with dropdown, date, money, selection, boolean, tags), statusbar, smart buttons, notebook, editable lines table with sections and notes, totals block, save / discard indicator, dialogs and wizards, toasts. Done when: widget tests (edit, invalid, read-only, required), dirty-leave guard, gates 1–3 on the quote form in each statusbar state catalogued.

**W10b. Review fixes (W-D4b) — before any W12 web work; one web builder, one API builder, QA = a different agent.**

- [ ] **W10b-1 colours (web):** rewrite `styles/brand-map.css` to W-D4b §1 (measured values + the one swap); navbar white; solid badges; white home tiles on `#e7e9ed`; Mosaid shape layer behind `data-mo-layer` (off). Navbar left = our icon of the open app (26 × 26), Mosaid mark on home. Done when: no `--mo-nav-*` or `--mo-*-bg` status token is read by a copied screen (grep test); own baselines regenerated once and looked at.
- [ ] **W10b-2 gate 1 colours (web):** `tools/metrics.ts` + all 13 specs get `color` / `backgroundColor` / `borderColor`; swap table in one place; a planted wrong navbar colour fails the test.
- [ ] **W10b-3 gate 2 like with like (web):** masks on the menu screens; `chrome` regions and two numbers in `tools/diff.mjs` (its synthetic tests extended); right reference state for the quote form. Done when: chrome ≤ 8 % on all 13 screens or the overlay shows only gaps-file lines; README results table replaced.
- [ ] **W10b-4 home grid (web):** stub tiles in the replica build for every catalogued app; gate 1 on tiles 1, 6, 7 and the last.
- [ ] **W10b-5 form defects (web):** form pager (position / count + arrows over the list the user came from); statusbar label "Envoyé"; **Confirmer** and **Annuler** per state as catalogued (wired when W10b-7 merges, stubs until then); "Marquer le devis comme Envoyé" in the gear menu; customer address + ICE under the name (already in `customers.list`).
- [ ] **W10b-6 date widget (web):** as W-D4b §5; tests: 16/12/2026 shown and typed under an en-US browser locale, invalid date refused, empty allowed where optional, ISO sent to the API.
- [ ] **W10b-7 `quotes.confirm` + `quotes.cancel` (API branch: contract + registry + migration 0049):** as W-D4b §5; tests: draft → order gets number and date in one transaction; a failure leaves the draft untouched; sent → order; wrong status refused; cancel rules; every role. Merged into the web branch after the usual review.
- [ ] **W10b-8 bundle budget (web):** lazy route per app; build test ≤ 250 kB gzip first load; chunk table in the task report.
- [ ] **W10b-9 cataloguer (read-only):** measure the date-picker popover, the home caption colour on the default background, the warning / danger badge fills; add them to `00-global.md`.
- [ ] **QA (Sonnet):** opens every `side.png` + `overlay.png`, ticks the catalogue checklist, files each difference as a defect or an accepted reason (a)–(f). W10 and W11 count as done only after this pass.

**W10c. Block-1 QA rulings and fix list (Fable, 2026-11-18) — Block 1 is not proposed for `main` until every box is ticked and QA (a different agent) re-runs.**

Rulings:
- **Currency label = `DH`** on every screen and on the PDFs (`415 824,00 DH`, non-breaking spaces, LTR-isolated), as in the reference and as people say it. `MAD` stays only in data exports (accountant file) and code. One constant in `web/src/i18n/format.ts` and one in the PDF builder; amount inputs accept `DH`, `MAD`, `dhs` or nothing, any case. Replaces the `MAD` examples in W2 / W-D6 and in `DESIGN-SYSTEM.md` §1.3 (owner screens too). [Verify with the accountant: `DH` on the legal invoice PDF.]
- **Document numbers: the database numbering is not changed** (integer per series and year, gap-free, given at sending; invoices keep `FA-YYYY-NNNN` / `AV-…` from their stored `display_number`). A **display number is built on the server** by one SQL function with a fixed format, same pattern as invoices: quote `DV-YYYY-NNNN`, sales order `BC-YYYY-NNNN`, delivery note `BL-YYYY-NNNN` (4 digits, grows if needed; the year is required because numbers restart each year). Ops return `displayNumber`; web and PDF print that string and never build it. A draft has no number: list shows `Brouillon`, the form title `Nouveau` — accepted difference from the reference (which numbers drafts), reason: gap-free numbering at sending. Search on the number accepts `DV-2026-0211`, `2026-211`, `211`, `0211`.
- **Home grid icons:** Odoo's icons are never copied. The pilot build shows only built apps, so no 32-icon set now. The Fable designer draws **8 distinct Mosaid tile icons now** — Ventes, Comptabilité, Achats, Inventaire, Fabrication, Contacts, Employés, Paramètres — (white glyph, 24 px grid, 1.8 px stroke, on the six `--mo-app-*` hues, same tile box as measured); each further app gets its icon when its block starts. Stub tiles in the replica build keep one neutral placeholder; gate 2 on `G-01` masks the inside of the tiles (accepted reason: own artwork).
- **"Refuser":** the button row stays as the reference (Annuler = cancel). The database keeps `refused` (a lost quote is not a cancelled one, and reports need the difference). Add **"Marquer comme refusé"** in the gear menu of a *sent* quote, next to the other secondary actions; it calls the existing refuse function; the quote then shows the badge / statusbar state **Refusé** (grey, like Annulé). No new rule in the database.

Fix list:
- [x] **W10c-1 `DH` (web):** formatter + parser + tests (table: `9072000` → `90 720,00 DH`; inputs `1 200,50`, `1200.5 dh`, `1 200,50 MAD` → `120050`); every fixture, spec mask and baseline regenerated once; no literal `MAD` left in `web/src` outside the parser and its tests (meta-test).
- [x] **W10c-2 `DH` (API / PDF):** PDF builder prints `DH`; test on the draft quote PDF text.
- [x] **W10c-3 display numbers (API branch: migration — check the last number, today 0053 — + contract + registry):** `app._doc_display_number(kind, year, number)` (immutable, fixed format), `displayNumber` on `quotes.*`, orders and delivery-note ops (null for a draft), number search as ruled; tests: `DV-2026-0211`, year change restarts at `0001` with the new year, 10 000th document prints 5 digits, a draft returns null, invoices unchanged (`FA-…` suite untouched and green). db full suite on PGlite + PG16.
- [x] **W10c-4 display numbers (web, after -3):** lists, form title, breadcrumbs, kanban, chatter record label and PDF file name use `displayNumber`; `Brouillon` / `Nouveau` for drafts; gate 1 unchanged.
- [x] **W10c-5 icons (designer, then web):** 8 SVGs in `design/icons/apps/` (designer) + `web/src/shell/icons/` (copy wired by app id); each readable at 46 px and in greyscale, no two alike at a glance (QA checks side by side); own baselines regenerated.
- [x] **W10c-6 "Marquer comme refusé" (web; API only if `quotes.refuse` is not in the registry):** gear item on sent quotes only, hidden without `sales.manage`; state Refusé in badge and statusbar; e2e: send → refuse → no confirm button, no order created.
- [x] **W10c-7 builder fixes from the QA list (web):** Configuration menu: "Paiements en ligne" section as `drop` recorded in the gaps file (not drawn in the pilot build, drawn inert in the replica build); many2one Client underline + caret; header checkbox indeterminate state + selection pill colour; selected-row tint from a measured value (cataloguer measures first: `00-global.md` gives bg `#d1ecf1`, border `#bcd4d9` — map through `brand-map.css`); "Ajouter un champ personnalisé" = `drop` (Studio); search toggle filled state; **PDF: open the window before the `await`** (or use a real link) so popup blockers do not eat it, with a test; a `409` on a quote that already became an order opens that order (`quotes.get` → `orderId`).
- [x] **QA (Sonnet, not the builder):** re-run the Block-1 pass; zero unexplained differences; counts pasted. — done 2026-11-18: verdict READY after the small fixes (Numéro width, glyphs, gaps lines).

**W12. Chatter [CAT: G-22, V-03-chatter] — REVIEW STOP (security):** data, permissions and ops are designed in `2026-11-18-plan-4b-chatter.md` (migration `0045_chatter`: notes, activities, activity types, followers; new code `chatter.post`; tracked changes read from the audit trail through a whitelist; attachments later as W12b). "Envoyer un message" (e-mail to a customer) stays a **stub**: sending e-mail needs Ali's OK and a mail service.

**W13. Kanban** (columns, cards, quick create, drag with @dnd-kit, progress bar). **W14. Calendar, pivot, graph, activity views** (FullCalendar, own pivot table, Chart.js; server aggregates through fixed ops with enum dimensions and measures). Each: gates 1–3 on its Ventes screenshot.

### Block 2 — Ventes, one task per catalogued group **[CAT: `ventes.md`]** — REVIEW STOP at the end

| Task | Group (menu seen in the screenshots) | Server | Done when (besides gates 1–3 on every screen id of the group) |
|---|---|---|---|
| V1 | Commandes › Devis: list, search, selection, actions | S1 | e2e on seeded data: filter, group, sort, page, open a record |
| V2 | Devis form: Devis → Devis envoyé → Bon de commande, lines, totals, tabs | S1 | e2e: create, add lines, server totals shown, send, confirm; step-up asked where the op says so |
| V3 | Devis in kanban, calendar, pivot, graph, activity | S1 + aggregates | each view switches and keeps the search |
| V4 | Commandes › Commandes, Clients (customer list + form), Équipes commerciales | S1 (`partners.*`); teams = stub unless the DB has them | customer checks go to the Checker as today **[x] built 2026-11-18 (V4a Commandes list + order form, V4b Clients kanban / list / form; Équipes = stub, gaps `V-06-equipes.gaps.md`); missing ops listed in STATUS** |
| V5 | À facturer | S2: delivery notes, invoices (`invoicing_live` lock shown) | `not_live` and `check_required` have their dialog **[x] built 2026-11-18 (Commandes à facturer V-08, Créer les factures dialog R-A1 with one clientEventId per order made on open and reused on retry, draft / posted invoice form C-11 with the not_live / check_required dialogs and the lock notice, payment figures only when the server sends them, V-09 help box, Bons de livraison à facturer; Acompte = "Bientôt"; draft lines read-only until `invoices.update`; gaps `V-08-a-facturer.gaps.md`); missing API fields: order-line ids on `orders.get`, invoice-line ids on `invoices.get` (Avoir)** |
| V6 | Produits | existing `products.*`, `items.*` | prices follow permissions (no cost without `costs.view`) **[x] built 2026-11-18 (Produits kanban / list, Variantes list, product form on `stock.items` / `items.list` / `items.save`; Coût only with `costs.view`; Nouveau = stub; gaps `V-10-produits.gaps.md`); missing ops listed in STATUS** |
| V7 | Analyse | aggregates | numbers equal the SQL totals in a fixture test **[x] built 2026-11-18 (V-13 graph line / pivot, V-16 par clients on `orders.aggregate` with the period of "Date de la commande : 365 derniers jours"; numbers = the fixture orders summed again in the test, and on the real API = SQL; V-14 / V-15 / V-13 list = stubs, replica build only; gaps `V-13-analyse-ventes.gaps.md`); missing ops listed in STATUS** |
| V8 | Configuration (Paramètres, Modes d'expédition, Étiquettes, Attributs, Catégories, Unités de mesure; Paiements en ligne = drop) | existing `units.*` + stubs | gaps file lists what the DB lacks **[x] built 2026-11-18 (Unités de mesure list / form on `units.list` / `units.save`, page cut in the web, one row per unit; V-21 … V-25 stub lists in the replica build only (header + blank rows, no request), absent from the pilot build; Paramètres › Facturation read-only: Prix TTC, Facturation en service, Taux de TVA; gaps `V-21-configuration.gaps.md` + `V-20-parametres.gaps.md`); missing ops listed in STATUS** |
| V9 | Aperçu / PDF / e-mail preview / portal page (J12) | old Task 19 (PDF on the server) | draft PDF carries "BROUILLON — sans valeur" **[x] built 2026-11-18 (Aperçu = in-app preview page, no public link, draft mark + no number; gear Imprimer = server PDF; "Envoyer par email" stays a stub, composer preview in the replica build only, nothing sent; real-API e2e reads BROUILLON in the server PDF; gaps `V-03-email.gaps.md`); missing route kinds listed in STATUS** |

Each task's files: `web/src/apps/ventes/<group>.*.ts`, `fixtures/`, `i18n/fr/ventes.json`, `replica-spec/V-*.json`, `e2e/ventes-<group>.spec.ts`, plus contract / registry files when "Server" is not yet built (given to the api builder first). The final list of screen ids per group is the one in `ventes.md`; a group's task is not started before its catalogue lines are `documented`.

### Block 3 — the other apps

Same template as Block 2, in SCOPE.md order: Comptabilité → Achats → Inventaire → Fabrication → Contacts → Employés → … Paramètres › Utilisateurs (J06) carries our roles / people / devices admin (old Task 11). Apps with no backing in the database are catalogued but **not built** until Fable writes their data plan; the home grid shows only built apps.

### Block 4 — Mosaid-only layers (after Ventes is signed off; design from `DESIGN-SYSTEM.md` §1.2, 3, 4, 6 restyled on the Odoo look)

| Layer | What | Replaces old task |
|---|---|---|
| L1 | Picture layer on copied screens: status shape inside every badge, photos in lists / cards / lines, speaker button, Aa text switch; spoken clips (recorded Darija, HTML audio) | 6, 10 |
| L2 | Face + PIN login, several people per browser, shop session on the web | 7 |
| L3 | Owner home and "on vous doit" (touch density), dashboard read ops | 16, 17 |
| L4 | Worker shop floor (faces, steps, material photo, tap-and-count); the no-letters test applies here and on L3 only | 9, 14 |
| L5 | Checker waiting list and go-live switch | 20 |
| L6 | AI material proposals (server, unchanged from old Tasks 13 + 15 — spend needs Ali's OK) | 13, 15 |

### Block 5 — phones and going live (Ali's OK needed where marked)

P1 Capacitor wrap (Android first; `bearer` transport, secure-storage plugin, camera, QR scan) — installing Android Studio / SDK is outside the project: **ask Ali**. P2 Offline outbox on phones (SQLite plugin or IndexedDB, behind `callOp`). P3 Deploy: old Task 21 + Caddy serving `web/dist` on `app.mosaid.ma` with the W-D3 headers — **Ali** (server, DNS, publish). Old Task 22's "browser export" is obsolete. iPhone build needs the Apple account — **Ali** (yearly fee).

## Old Plan 4 tasks: what is still valid

Tasks 1–5 done. Server-side parts of 13, 15, 16, 18, 19, 21, 22 (backups) stay as written. Every `app/…` file path, Expo package, Jest, `expo-sqlite`, `expo-secure-store` and Task 22's browser export are dropped. `PROJECT.md` "Apps later: Expo / Next.js" is out of date (lead to correct).

## Library facts to verify at build

| Point | Read on 2026-11-17 | Check where |
|---|---|---|
| Versions in the stack line | npm registry `latest` | `npm view <pkg> version` at install |
| Vite 8 needs Node `^20.19 || >=22.12` | npm `engines` | vite.dev |
| React Router 8: data mode, `createBrowserRouter` + `RouterProvider` from `react-router` | reactrouter.com/start/modes | same |
| Playwright can drive the installed Chrome with `channel: 'chrome'`; how to skip the bundled-browser download at `npm install` | playwright.dev/docs/browsers (channel confirmed; skip variable **not** confirmed) | playwright.dev |
| `typescript-eslint` 8.73 peer: `typescript <6.1` → not usable with TS 7 | npm peerDependencies | Oxlint docs for the replacement |
| Vite resolves the contract's `.js` import suffixes to `.ts` through the `file:` link; one Zod instance | not checked | W1 done-when proves it |
| `__Host-` cookies need Secure + `Path=/` + no Domain; Secure is accepted from `localhost`; whether the `__Host-` rule is also relaxed on `http://localhost` | MDN Set-Cookie (last point **not** confirmed) | MDN; if not, dev uses plain names behind `COOKIE_SECURE=false` on loopback only |
| Browser cap on cookie lifetime (about 400 days in Chrome) | not confirmed | MDN / browser docs — the login renews the device cookie anyway |
| `@fastify/cookie` 11.1 with Fastify 5 | npm version only | plugin README |
| Capacitor 8: needs `package.json`, a build folder with `index.html` and a `<head>` | capacitorjs.com/docs/getting-started | same |
| Font Awesome Free / Lucide licences; FullCalendar 7 and Chart.js 4 MIT core, no premium plugin | npm licence field (MIT / ISC) | each project's licence page |
| testing-library/react 16.3 peers: React 18 or 19 | npm | — |

## Risks

1. **Size.** 32 apps is years of screens. The view-definition approach is the only thing that keeps it affordable; if a builder writes per-screen layout code, stop him. Pilot scope = Ventes + what the pilot needs from Comptabilité, Inventaire, Fabrication.
2. **Odoo shows things our database does not have** (teams, activities, pricelists, portal). Stubs keep the pixels honest but each gap is real backlog; the gaps files are the list. No stub ever ships in the pilot build.
3. **References are lossy** (JPEG, 150 % screen). The copy is judged on measured numbers, so an element nobody measured can drift unseen: the QA agent ticking the checklist on the side-by-side is the safety net. No Odoo phone reference until P1.
4. **We own the cookie login.** XSS is the main threat: strict CSP, no inline script, no `dangerouslySetInnerHTML` (lint), no third-party script. W4 gets the same review as Block A.
5. **A cleared browser loses its enrolment** (cookie gone) → the admin makes a new link. Acceptable; say it in the admin screen.
6. **Free-form search is gone by design** (fixed SQL). If the pilot needs a filter that is not in the enum, it is a small contract + registry change, not a client change.
7. **Look-alike:** Ali accepted it (DECISIONS). The "no Odoo file, no Odoo string" rule and its test are what keep us on the safe side of it.
8. **Linter gap with TypeScript 7** (above). Low, but W1 must prove the two custom rules really fail a planted mistake.

## Costs

Build: 0. Monthly: 0 new (static files on the same future server). Later, Ali's calls: Nindohost server, Apple developer account (yearly), Google Play (one-off), an e-mail service if "Envoyer un message" is wanted.

## Only Ali

Whether the teal of links and active steps stays as copied or becomes Mosaid indigo (W-D4b; default: stays); merge `feature/plan-4b-web` to `main`; any deploy / DNS; installing Android Studio; store accounts; sending e-mails from the product. Nothing else is waiting on him.
