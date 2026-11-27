# SEO of mosaid.ma

Started 2026-11-27.

## Files

| File | What it is |
|---|---|
| `keywords.csv` | The target keywords: language, topic, search intent, page, source. Opens in Excel (UTF-8, `;`). |
| `keyword-coverage.csv` | Where each keyword is found on its page (title, description, headings, text, alt) and its share of the text. Written by `node landing/tools/seo/check.mjs --report`. |
| `sources/suggest*.json` | The raw search suggestions the list comes from. |
| `articles-review.md` | How the articles were checked, and what a lawyer, accountant or native editor should still confirm. |
| `facts-articles-{fr,ar}.md` | The writers' fact logs (statement, source), made before the check. |

## Where the keywords come from

- **autocomplete**: a suggestion returned by Google's autocomplete endpoint for Morocco (`gl=ma`) on 2026-11-27. It shows that
  people type the phrase; it says nothing about how often. The check fails if such a line is not in `sources/`.
- **editorial**: a trade or product term we chose; it did not appear in the suggestions.
- **Search volume: not verified for any keyword.** No keyword tool (Google Search Console, Keyword Planner, Ahrefs, Semrush)
  was connected. No number was estimated.
- Search intent is our own judgement (informationnel / commercial / transactionnel).

A keyword counts as placed when its meaningful words follow each other on the page, ignoring accents, small words and plurals
("logiciel comptabilité maroc" is met by "logiciel de comptabilité au Maroc").

## Articles

20 topics in French and Arabic under `landing/articles/`, listed at `/articles/` and `/articles/ar.html`. Topics:
`landing/tools/seo/articles/topics.mjs`; texts and each article's keywords: `articles/{fr,ar}/*.mjs`. The build refuses an
article that breaks the rules of `articles/lint.mjs` (lengths, links, keywords present and not stuffed, not already used
on another page). The keyword list holds both the page keywords and the article keywords.

## Searches we do not target, on purpose

They were seen in the suggestions, but Mosaid does not offer what the person is looking for:

| Searches | Why not |
|---|---|
| "... gratuit", "... pdf", "... excel gratuit" | The person wants a free tool or a document. |
| logiciel de paie, bulletin de paie, CNSS | No payroll. |
| gestion des engins de chantier, métré | Not built. |
| GMAO, logiciel menuiserie 3D | No maintenance or design software. |
| pointage reconnaissance faciale, système de pointage (appareil) | No face recognition, no device. |
| veille appels d'offres, appel d'offres gratuit | No automatic notice feed. |
| logiciel en darija, برنامج ... مجاني | Not offered. |
| simpl tva login, portail ... connexion | The person wants the official site. |
| Sage, Odoo, Topaze and other product names | Other companies' brands. |

Some searches have a page that answers honestly "not today" (plan comptable marocain, facturation électronique DGI,
assistant IA, logiciel menuiserie avec dessin). They may bring visitors who leave; remove them if the figures say so.

## What the pages may claim

Only what a customer can use today. At 2026-11-27, **do not claim**: face recognition; engines, fuel or vehicle papers;
piece counts per production step; delivery rounds; WhatsApp; a phone app or offline use; an AI assistant that answers
questions; the Claude / ChatGPT connector; darija read-aloud; general ledger, CGNC bookkeeping, VAT filing, retenue à la
source, electronic invoicing with the DGI, payroll; an automatic feed of tender notices; hosting in Morocco; CNDP
compliance; typing fields beside a photo in the inbox, or the inbox making a draft while AI reading is off (what works: type
the supplier bill and attach its file). Public tenders are in the Marchés plan only. **Say "pilot"** for: AI reading of invoices (not on by default), tender recommendations, AI opinion on a tender
file. When one of these ships, change the pages in the same release.

## Changing the pages

```
node landing/tools/seo/build.mjs          # after editing landing/tools/seo/pages/*.mjs or the home page dialogs
node landing/tools/version-assets.mjs     # after editing a .css or .js file (then build again)
node landing/tools/seo/check.mjs --report # titles, descriptions, canonical, languages, links, sitemap, structured data, keywords
node landing/tools/check.mjs              # menus, forms, accessibility basics, desktop and phone
node landing/tools/contrast.mjs           # colour contrast
```

The hand-written pages (home, prices, trial) are edited directly; set their date in `tools/seo/pages/static.mjs`.

## After the deploy (needs Ali)

1. Google Search Console: add the property `mosaid.ma` (DNS record at the registrar), send `https://mosaid.ma/sitemap.xml`,
   ask for indexing of the home page and the French topic pages. Same in Bing Webmaster Tools.
2. After 4 to 8 weeks, Search Console gives real search figures: replace "non vérifié" in the list and drop what brings nothing.
3. Ranking also needs links from other sites (CGEM, Maroc PME, trade press, partner accountants, directories) and a Google
   Business Profile once the company exists. Pages alone do not guarantee a position.
