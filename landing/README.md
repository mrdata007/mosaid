# landing/ — public site for mosaid.ma

Static site, served as it is: `index.html`, `ar.html`, `tarifs.html`, `ar-tarifs.html`, `styles.css`, `main.js`, `form.js`
(+ `demo.html`, `demande-recue.html`, `legal.html`), and the topic pages.

**Topic pages** (search engine pages, French, Arabic, one in English) and `sitemap.xml` are written by
`node tools/seo/build.mjs` from `tools/seo/pages/*.mjs`, and committed: edit the sources, not the HTML. Their styles are in
`pages.css`. Keywords, rules for what may be claimed and the commands: `docs/seo/README.md`.

**Articles** (`articles/`, French `articles/<slug>.html` and Arabic `articles/ar-<slug>.html`) come from
`tools/seo/articles/{fr,ar}/*.mjs`; the topic list is `tools/seo/articles/topics.mjs`.
**Actualités** (`actualites/index.html` list, `actualites/article.html?slug=`) are two static shells from `tools/seo/actualites/pages.mjs`;
`actualites.js` fills them from `GET https://api.mosaid.ma/v1/public/site-posts` (the posts are written by n8n workflow 11 through
`POST /v1/public/site-posts`, migration 1459). Check at 360 px against a mock API: `node tools/actualites-360-check.mjs`.
The web app lives at `app.mosaid.ma`; this folder is only the marketing page.

- **Home page kept short** (Ali, 2026-12-25): one pill, one huge line, one sentence, one button, the product picture, eight
  tiles, the video. Details belong on the topic pages: do not add text sections back to `index.html` / `ar.html`.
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
  fields (same rules as the API) as a step-by-step chat (one question at a time, summary with "Modifier", answers kept in
  sessionStorage until sent; the plain fields stay for no-JS and as fallback), posts with fetch (form-urlencoded, `Accept: application/json`, no
  cookies: a simple CORS request, no preflight) and shows success / "déjà reçu" / errors in FR or AR.
  Without JavaScript the browser posts the same form and the API answers 303 to `demande-recue.html`
  (`#deja`) or `demo.html?erreur=...#erreur-<code>` (messages shown with CSS `:target`). Hidden honeypot
  field `site_web`. Local test: `?api=http://127.0.0.1:PORT` (loopback pages only) and
  `tools/chat-e2e.mjs` (chat, CSP, mock API) and `tools/form-e2e.mjs` (real local API).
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
| `tools/seo/build.mjs [--check]` | writes the topic pages and the sitemap |
| `tools/seo/check.mjs [--report]` | titles, descriptions, canonical, languages, links, sitemap, structured data, keywords (no browser) |
| `node --test tools/seo/outils/words.test.mjs` | amount in words (French and Arabic, `words.js`): 40 cases, expected spellings in `tools/seo/outils/words.cases.mjs` |
| `tools/seo/og-image.mjs` | draws the share pictures `img/og/mosaid-{fr,ar}.png` |
| `tools/perf.mjs <url>` | rough phone load under slow-4G + 4x CPU |
| `tools/chat-e2e.mjs [shotsDir]` | the demo chat, FR + AR, phone + desktop, keyboard, dialog, no-JS, production CSP, mock API, screenshots |
| `tools/form-e2e.mjs <site> <localApi> <outDir>` | the chat end to end against a LOCAL API: FR dialog, AR phone, duplicates, errors, no-JS post |

They use Playwright from `web/node_modules` and the installed Chrome.

Lighthouse (in the npx cache, not a project dependency):

```
npx lighthouse@12 http://127.0.0.1:4322/ --form-factor=mobile --view
```

## Deploy (later, not done)

The server's web image copies the whole of `landing/` (without `tools/`, `.ref/`, `*.md`; `deploy/web.Dockerfile`). On another
server, do the same. nginx: gzip on for html/css/js/svg; `Cache-Control: no-cache` on `.html`,
long cache on the rest (rename files when they change, or add `?v=` in the HTML).
