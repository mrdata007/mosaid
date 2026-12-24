# Mosaid installable web app (PWA): architecture

> 2026-12-24: the service worker and everything offline below are replaced by [docs/offline.md](../../offline.md).

Read on origin/main 80c94c3b (migrations end at 0761). Design only; nothing built or tested.

## 0. Facts that shape the design (checked on official docs)
- iOS 26: any site added to the Home Screen opens as a separate web app by default, no manifest needed. The "paired in Safari, not paired in the app" problem already exists today.
- iOS 17.2+: Safari copies the site's cookies into the web app once, at install. Separate afterwards. A bonus, never relied on.
- Chrome 108+ offers install with a manifest only; no service worker needed.
- Our CSP `default-src 'self'` already allows a same-origin worker and manifest.

## 1. Manifest
- File `web/public/manifest.webmanifest`, linked statically from `web/index.html` (not `admin.html`).
- `name` and `short_name`: "Mosaid". `id`, `start_url`, `scope`: "/". `display`: "standalone". `background_color` and `theme_color`: "#FFFFFF" (top bar colour). `lang`: "fr", `dir`: "auto".
- One manifest for FR and AR: the name is the brand. The app language keeps coming from the account.
- Icons in `web/public/icons/`: `icon-192.png`, `icon-512.png` (any), `icon-maskable-512.png` (symbol inside the middle 80%, indigo #3B2BF5 to the edges), `apple-touch-icon-180.png` (square, opaque). Source `brand/logo/mosaid_app_icon.svg`, rendered by a small script using Playwright (already installed). PNGs committed.
- `index.html` adds: manifest link, apple-touch-icon link, `theme-color` meta, `apple-mobile-web-app-title`.
- No screenshots, no shortcuts: they go stale and add nothing for the pilot.

## 2. Service worker
Decision: a tiny hand-written `web/public/sw.js` (about 40 lines, scope "/"). No Workbox, no vite-plugin-pwa: they precache the whole build by default, which we do not want.
- Its only job: show an offline screen. It caches exactly three public files: `/offline.html`, `/offline.css`, `/icons/icon-192.png`.
- It answers only page navigations: network first, `/offline.html` if the network fails. Any error falls through to a plain fetch.
- Never touched, never cached: `/v1/*` (API, files, PDFs, face photos), `/assets/*`, `/voice-pack/*`, `/healthz`. The browser's normal cache keeps handling hashed assets.
- `offline.html`: static, FR and AR on one page, a "Réessayer" link to "/". No inline script or style (CSP).
- Updates: nothing versioned in the worker except the offline page (`CACHE = 'mosaid-offline-v1'`). Deploys work exactly as today. `skipWaiting` + `clients.claim` are safe because it serves no app code.
- Open sessions across a deploy (gap today): on `vite:preloadError` show "Nouvelle version, Recharger". No automatic reload (unsaved forms).
- Logout, revoke, shared phones: the cache holds no user or company data, so nothing to purge. A test asserts the cache holds exactly those three files.
- Registered only in production builds and only when the session answer says `pwa: 'on'`.
- No push handler.

## 3. CSP, headers
- No CSP change in `web/vite.config.ts` or `deploy/caddy/Caddyfile`. The smoke test stays equal.
- No Caddy change: the existing `@pages` rule already sends `Cache-Control: no-cache` for `sw.js`, the manifest, `offline.html`, the icons.
- `deploy/scripts/smoke.sh` gains two checks: `/sw.js` is JavaScript with `no-cache`; the manifest is `application/manifest+json`.
- Camera for scanning needs no CSP or header change (same as the microphone today).

## 4. Pairing
Session cookies, device secret, PIN step-up: unchanged.

**Admin side (laptop).** "Ajouter un appareil" shows the QR as today. When the company switch is on: the link becomes `/enrol?app=1#c=<code>`, and a button "Afficher le code à taper" reveals a 12-digit code. After redemption the dialog shows "Appareil inscrit: <label>" with "Révoquer".

**Android.** Camera scans, Chrome (or the installed app) opens `/enrol`, redeems at once as today. Install afterwards; storage is shared. One scan.

**iPhone.** Camera scans, Safari opens `/enrol?app=1`. On iOS, not standalone, `app=1`: the page does NOT redeem. It shows three picture steps: Partager, "Sur l'écran d'accueil", Ajouter; then "Ouvrez Mosaid et scannez le QR encore". Small link "Continuer dans Safari" redeems as today. In the installed app the no-device screen shows two big buttons: "Scanner le QR" and "Taper le code", above the existing password form. Two scans, same code, one deterministic path that also covers re-pairing an already installed app.

**Owner already paired in Safari** who installs from the in-app card: on iOS 17.2+ the app opens paired (cookie copy). Otherwise: Safari, own person, "Ajouter un appareil", reveal the code, type it in the app.

**In-app scanner.** Library `qr` (paulmillr): pure JS, zero dependencies, MIT, maintained, about 15 to 20 kB gzip as a lazy chunk (builder confirms with the bundle-budget table; first load must not grow). Rejected: WASM decoders (need `wasm-unsafe-eval` in the CSP), BarcodeDetector (absent on iOS, would mean two paths). The scanner accepts only a link with our own origin, path `/enrol`, and a 43-character code; it never opens a scanned address.

**Typed code.**
- 12 digits shown `1234 5678 9012`, always left-to-right, numeric keypad. Digits because phones here often carry an Arabic keyboard. Arabic-Indic digits are converted.
- Made by the API with `crypto.randomInt`, stored as a SHA-256 hash, only when the client asks (`withShortCode: true`) and the company switch is on.
- Same life as the QR: 10 minutes, one use for QR and code together, cancelled together.
- New route `POST /v1/web/enrol/short`, same origin checks and same transaction as `/v1/web/enrol` (revoke the old device of this browser, clear the session).
- Limits: 5 tries per IP per 10 minutes. 60 wrong codes server-wide per 10 minutes pauses typed codes for 10 minutes (`short_code_paused`) and logs an alarm; QR and password keep working.
- No per-code counter: a wrong guess cannot be tied to a code. The server-wide cap does that job.

**Security review.**
- Brute force: 10^12 codes, at most about 3 million wrong guesses a year, so about 3 in a million per year per code alive. A stolen pairing still needs the person's PIN, except for a brand-new person (he chooses it) and the shop phone (shows faces).
- Phishing ("read me the code"): warning under the code "Ne donnez jamais ce code par téléphone ou message"; a PIN is needed to create it; the admin sees the new device and can revoke on the spot.
- Shoulder-surfing: hidden until tapped; one use, so a thief blocks the real phone and the admin notices. The QR has the same exposure today.
- Planted QR: own-origin check; the existing "replace this device?" confirmation stays.
- Paused typed codes are a nuisance attack only.
- The "installed" mark is self-declared: display only, never a security decision.

**"Installed app" on the device record.** Standalone clients send header `x-mosaid-display: standalone` (a header, because bodies are strict). After a successful enrol or login the API stamps `enrolled_devices.app_seen_at`. Devices list gains column "Mode": "Application installée" or "Navigateur".

**Contract rule.** Answers are strict objects, so every new field is opt-in: `GET /v1/web/session?welcome=1&app=1` returns `pwa: 'on' | 'off' | 'kill'`. Deploy API before web.

**Migrations (0790 to 0794).**
- `0790_install_app_switch.sql`: `companies.install_app boolean NOT NULL DEFAULT false`; `app.set_company_install_app(boolean)` owner only, modelled on `app.set_company_voice` (latest 0501); `auth.device_install_app(secret_hash)` for the session answer.
- `0791_enrol_short_code.sql`: `auth.enrolments.short_code_hash`; `app.create_enrolment` restated from **0041** with a fifth argument (the 4-argument form calls it with NULL); new `auth.redeem_web_enrolment_short`: exactly one live match, company switch on, then calls `auth.redeem_web_enrolment` (latest **0155**, unchanged). `auth.redeem_enrolment` (0041) unchanged.
- `0792_device_installed_app.sql`: `enrolled_devices.app_seen_at`; new `auth.mark_installed_app(secret_hash)`; `app.list_devices()` restated from **0112** with the new column.
- 0793 and 0794 spare.

## 5. Install UX
- Android: keep the `beforeinstallprompt` event; card on Accueil "Installer Mosaid sur ce téléphone" with Installer and Plus tard (hidden 30 days). Permanent entry in the user menu.
- iPhone: same card; the button opens the three picture steps.
- Hidden when already installed. On shared phones only someone with `users.manage` sees it.
- Installed app: user menu gains "Recharger l'application" (no browser reload button there).
- FR and AR in `shell.json`, `auth.json`, `parametres.json`.
- Switch: Paramètres, general, owner only, default off, same pattern as the voice switches. It gates the card, the worker, the short code and `app=1`. The manifest itself is public: on iOS 26 anyone can already install.
- Server switch `PWA_MODE` = `off` (default), `on`, `kill`.

## 6. Notifications
Out of scope. They need keys, a sender, a permission prompt and a push handler; the pilot needs none of it.

## 7. Testing and rollback
- DB and API: code is one-time, expired, cancelled, switch off refused, two live matches refused, both limits, old device revoked, header stamps the device.
- Unit: scanner link check, digit conversion, platform detection, switch gating.
- Playwright (Chromium): manifest valid and icons load; worker registers only with `pwa: 'on'`; cache holds exactly three files; offline navigation shows the offline page; kill removes the worker; iPhone user agent on `/enrol?app=1` does not redeem.
- Real devices (Ali, on a test company):
  - iPhone: scan, install steps, open app, scan again, PIN, close and reopen (still paired), revoke on laptop (app shows no device), re-pair by typed code, open a PDF, WhatsApp and phone links, airplane mode screen, Arabic layout and notch, install from the in-app card and note whether the app opens paired (record the iOS version).
  - Android: scan, PIN, install prompt, open from icon (paired), airplane mode, PDF download, uninstall.
  - One shared workshop phone: faces, PIN, idle return.
- Rollback: soft, set `PWA_MODE=kill` and restart the API; each client unregisters the worker and deletes its cache on its next load. Hard, deploy `web/public/sw-kill.js` as `sw.js` (the worker removes itself). Company switch off stops promotion only.

## 8. Work split
- **A (first, alone).** Migrations 0790 to 0792; `api/src/auth/web-routes.ts`, `routes.ts`, `config.ts`, new `api/src/registry/install-app.ts`; `contract/src/ops/auth.ts` plus the new op; web plumbing `web/src/auth/web-api.ts` and `session.tsx` (expose `pwa`, `enrolShort`); `web/src/api/transport.ts` header; new `web/src/pwa/platform.ts` exporting `isStandalone()` and `isIos()`.
- **B (after A).** `web/public/*` (manifest, `sw.js`, `sw-kill.js`, offline page, icons), `web/index.html`, the rest of `web/src/pwa/*` (register, kill, install card, iPhone steps, preload error), shell menu and Accueil mount, `fr|ar/shell.json`, `deploy/scripts/smoke.sh`, e2e `pwa.spec.ts`.
- **C (after A, parallel with B).** `web/src/auth/pages.tsx`, new `web/src/auth/pair/*` (scanner, code form), `web/package.json` and lock (`qr`, exact version), `web/src/apps/parametres/people-dialogs.tsx`, `devices.ts`, `logic.ts`, `general.tsx` (switch), `fr|ar/auth.json` and `parametres.json`.
- **D (after B and C).** Extra e2e, the real-device checklist, the kill runbook.

## 9. Risks, and checks before enabling for Mon Atelier
- iOS cookie copy is unverified with our `__Host-` httpOnly cookies. Nothing depends on it; record the result.
- iOS standalone quirks: PDFs, external links, camera permission asked again. Device checklist.
- The server-wide limit lives in API memory: correct with one API container only.
- The manifest goes live for everyone at deploy. Low risk; the lead decides.
- Before enabling: all tests green; A reviewed by a second agent (logins); the kill tried on live with a test company; iPhone and Android checklists signed by Ali; `PWA_MODE=on` with Mon Atelier's switch still off for a few days.
- Cost: no new service, no monthly fee. One small library.

Sources: webkit.org/blog/17333 (Safari 26), webkit.org/blog/14787 (Safari 17.2), developer.chrome.com/blog/update-install-criteria, jsr.io/@paulmillr/qr.
