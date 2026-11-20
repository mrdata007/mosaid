# landing/ — public site for mosaid.ma

Static site, no build step: `index.html`, `ar.html`, `styles.css`, `main.js`, `form.js` (+ `demo.html`, `demande-recue.html`, `legal.html`).
The web app lives at `app.mosaid.ma`; this folder is only the marketing page.

- **Layout** modelled on rillet.com (section order, grid, type scale, nav / footer pattern, scroll and hover behaviour).
  **Content is ours**: French copy taken from `PROJECT.md` and `docs/superpowers/plans/*`, Mosaid logo (`brand/logo/`),
  icons and pictures drawn in SVG / CSS, demo figures labelled "Données fictives". No Rillet text, image, font or code.
- **Fonts**: Outfit and IBM Plex Sans / Plex Sans Arabic, SIL OFL 1.1, self-hosted from `@fontsource` (licences in `fonts/`).
  The Arabic font only downloads when Arabic text is on the page (`unicode-range`).
- **Arabic page**: `ar.html` (`lang="ar" dir="rtl"`), written for Moroccan business readers in Arabic with Moroccan
  administrative terms (المقاولة، الزبناء، الأوراش، الصفقات العمومية، الضمان المؤقت، الاقتطاع الضامن…), not a word-for-word
  translation; reviewed by a second agent. Amounts are wrapped in `<bdi dir="ltr">` so "48 120" never flips to "120 48".
  Arabic font: Plex Sans Arabic regular + bold only (other weights map to them). `demo.html` and `legal.html` are French only.
  Both pages link to each other (footer FR / العربية, `hreflang`). `?dir=rtl` still mirrors the French page for a layout check.
- **"Parlez à notre équipe" form** (dialog in `index.html` / `ar.html`, page `demo.html`): posts to
  `https://api.mosaid.ma/v1/public/demo-request` (`api/src/public/demo-request.ts`). `form.js` checks the
  fields (same rules as the API), posts with fetch (form-urlencoded, `Accept: application/json`, no
  cookies: a simple CORS request, no preflight) and shows success / "déjà reçu" / errors in FR or AR.
  Without JavaScript the browser posts the same form and the API answers 303 to `demande-recue.html`
  (`#deja`) or `demo.html?erreur=...#erreur-<code>` (messages shown with CSS `:target`). Hidden honeypot
  field `site_web`. Local test: `?api=http://127.0.0.1:PORT` (loopback pages only) and
  `tools/form-e2e.mjs`.
- **No tracking**: no cookie, no analytics, no request to another host.

## Run locally

```
node landing/tools/serve.mjs 4322      # gzip + cache headers like production, http://127.0.0.1:4322
```

## Tools (screenshots only, output in git-ignored `landing/.ref/`)

| Script | What it does |
|---|---|
| `tools/shots.mjs <url> <prefix> [desktop\|phone]` | one screenshot per screen + full page |
| `tools/sections.mjs <url> <prefix> [desktop\|phone] [single\|wide]` | one screenshot per section |
| `tools/sheet.mjs <out.png> <cols> <width> label=img ...` | side-by-side / contact sheet |
| `tools/check.mjs <url> <outDir> [fr\|ar]` | menus, tabs, sliders, dialog, phone menu, RTL, basic accessibility |
| `tools/perf.mjs <url>` | rough phone load under slow-4G + 4x CPU |
| `tools/form-e2e.mjs <site> <localApi> <outDir>` | the form end to end against a LOCAL API: FR desktop, AR phone, no-JS post, duplicates, errors |

They use Playwright from `web/node_modules` and the installed Chrome.

Lighthouse (in the npx cache, not a project dependency):

```
npx lighthouse@12 http://127.0.0.1:4322/ --form-factor=mobile --view
```

## Deploy (later, not done)

Copy `index.html ar.html demo.html demande-recue.html legal.html styles.css main.js form.js img/ fonts/` to the web root of `mosaid.ma`
(not `tools/`, `.ref/`, `README.md`). nginx: gzip on for html/css/js/svg; `Cache-Control: no-cache` on `.html`,
long cache on the rest (rename files when they change, or add `?v=` in the HTML).
