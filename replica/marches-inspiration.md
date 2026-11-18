# Marchés publics — inspiration from two tender sites

Read-only visit on 2026-11-18, public pages only (no sign-in, no forms sent, no downloads). About 30 pages in total.
Sites: **Maroc Business** (maroc-business.com, by ITISSAL Technologies, Rabat) and **J360** (j360.info, by OctopusMind, Nantes, France).
Also checked, for the data question only: the official portal **marchespublics.gov.ma** (PMMP, Trésorerie Générale du Royaume).
Notes describe; nothing below is copied text for our product.

---

## 1. Maroc Business (maroc-business.com)

**What it is:** an old-style Moroccan B2B "veille" portal (since 1993). The public site is a brochure. **Every tender list, search, detail, CPS and result is behind a login.** No tender is visible without an account, so the list/detail fields below come from their own service descriptions, not from screens.

### Features (as described on their public pages)

| Feature | What they say it does | Public? |
|---|---|---|
| AO publics & privés | Team collects, sorts, indexes all tenders, updated daily | Paid (login) |
| Daily e-mail alert | All tenders matching criteria the client picks | Paid |
| Africaal | Tenders from 53 African countries + their CPS (separate site africaal.com) | Paid |
| AO prévisionnels | Buyers' yearly forecast programmes, to prepare early | Paid |
| Archives | Expired tenders and their files kept and searchable | Paid |
| CPS / Résumés CPS | They collect and upload the CPS; also short summaries of CPS | Paid |
| Résultats (via "OMMP") | Award results of the main buyers | Paid |
| États de synthèse (OMMP) | "Dashboards" by their observatory to help decide whether to bid | Paid |
| Bons de commande | Listed in menu (no link) | — |
| Qualification & Classification (QC Conseil) | Consulting to get the BTP qualification/classification certificate or bureau d'études agrément (they claim 1000+ files) | Paid service (human) |
| Sous-traitance / groupement | Listed under "Opportunités d'affaires" (partnerships, groupement / sous-traitant, déstockage, franchise…) | Paid |
| Base d'acheteurs | Supplier directory buyers can search (by activity, keyword, zone) | Paid |
| Ventes aux enchères | State auctions, multi-criteria search (activity, city, organisme) | Paid |
| Index des prix | Official price-revision indexes for State contracts | Paid |
| Événements | Fairs, seminars calendar | Paid |
| Itissal Académie | Training on public procurement | Paid (separate site) |
| Assist' Marchés | Help / coaching to bid and execute | Paid (human) |
| Mobile app | "MB mobile" on Play Store and App Store (badges only, no detail) | — |
| Arabic version | Separate /AR/ site | Yes |

### Data fields per tender (from their descriptions; not seen)
Objet, organisme (maître d'ouvrage), category of buyer (home page shows a split: ministères / offices / sociétés-banques / autres), CPS file, archives, result/attributaire. Nothing public about caution, estimation, qualification fields.

### Filters
Not visible publicly. They only say "multi-criteria" and alerts "by criteria the client chooses".

### What's paid
Everything. "Accès gratuit" is not free access: it is a **form to request a trial**, then a sales advisor calls. "Demande d'abonnement" is the same kind of form (raison sociale, ville, tél, email). **No prices published.**

### UX — good
- Breadth of the offer is a useful checklist of what Moroccan SMEs ask for: prévisionnels, CPS summaries, results, price-revision indexes, qualification help, groupement search.
- French + Arabic.
- Home page shows live counts ("tenders in progress by buyer type") — simple, reassuring.

### UX — bad
- No product shown before paying: no sample tender, no screenshot of the app, no price.
- Sales-call funnel (form → advisor calls) instead of self-service.
- Dated design (2019 footer, carousel, tag cloud, ad banners), several sub-pages (Résultats, Sous-traitance) just repeat the same Services text.
- Login box on every page, broken menu items (Bons de commande with no link).
- Footer counters disagree between pages (75,000 vs 3,995 tenders).

---

## 2. J360 (j360.info)

**What it is:** a French SaaS that aggregates tenders worldwide (they claim 350,000+ new/month), Morocco is one country page. Modern, clean, self-service, freemium. Protected by an anti-bot check page (passes on its own after a few seconds in a normal browser).

### Features

| Feature | Free account | Paid ("Classic") |
|---|---|---|
| Simple / advanced search, saved searches | Yes | Yes |
| Daily e-mail with new opportunities | Yes | Yes |
| Ongoing tenders (full access) | No (list is "limited") | Yes |
| Calls for projects | No | Yes |
| Awarded contracts (results since 2014) | No | Yes |
| Closed tenders (archive) | No | Yes |
| Business news | Yes | Yes |
| Share searches | Yes | Yes |
| Share ads / share subscription (multi-user) | No | Yes |
| Publish a tender (buyers) / partner search | Yes | Yes |
| Tender tracking (alert when a corrigendum or the result is published) | — | Yes |
| API | — | Paid option (endpoints: saved searches → matching announces; schemas include Amount, Awardee, Buyer, Lot) |
| Custom plan | Analysts build personalised searches; quote on request | — |
| Expertise | Help to answer tenders (consulting) | — |

**Prices (public, ex. tax):** 69 €/month, 186 € / 3 months, 330 € / 6 months, 588 € / year (= 49 €/month). Or **9 € per tender** without subscription. Auto-renewal by default, cancel up to 3 days before. Admin / user roles: the admin invites colleagues to share one subscription.

### Results list — fields per card
Status badge ("Ongoing tender"), objet (title), 2 lines of text snippet with the keyword highlighted, location (flag + country), **remaining time in words** ("2 weeks, 1 day") + deadline date, total amount (Dh), arrow to detail. 10 per page, pagination; total count shown ("2,380 bids found"). Free view says the list is limited and pushes sign-up.

### Tender detail — fields
Breadcrumb (Africa > Morocco), status band + "Copy link", title, remaining time, **Main information**: Buyer (locked: subscribers only), Location, Deadline, Total amount; **Documents**: file names listed (e.g. a DCE .zip) but download locked; **related sectors** (links). Paid version adds lots, amounts, terms of reference, corrigenda, result. Not shown anywhere: caution provisoire, qualification required, visite des lieux, séance d'ouverture, n° AO.

### Filters
Left panel, collapsible sections: **Location** (zone, country, region*), **Sector** (10 families with sub-sectors, searchable list — e.g. Works/construction, IT, Energy/environment, Mobility…), **Information type** (ongoing / prior information notice / calls for projects — locked for free), **Buyer** (locked), **Other criteria** (locked: NGOs, RFI/calls for skills, environmental clause, social clause, SME-friendly, individual consultant), **Deadline / publication date** (locked). Keyword box with simple/advanced mode, search in title, lots or full detail, include/exclude terms. A small "Search filters" help pop-up explains each filter.
No filter for caution amount, budget range, qualification class, or AO type (AOO / restreint / concours / consultation).

### UX — good
- **Remaining time in words** next to the date: instantly readable.
- Status badge colour (green "Ongoing").
- Keyword highlighted in the snippet so you see why it matched.
- Locked items stay visible with a padlock ("subscribers only") — you see what you'd get.
- Free vs paid **comparison table** with ticks/crosses and public prices; pay-per-tender option for occasional bidders.
- Saved search = alert = API feed: one concept used three ways.
- Multi-user subscription with admin/user roles.
- Sector tree with search box.
- Help pop-up explaining filters.

### UX — bad
- Free tier is mostly a teaser (no buyer name, no documents) — users feel baited.
- Snippets are raw cut-off text from the notice (starts mid-word), mostly noise about "download from the portal".
- Amount shown as "264,000.0 Dh" (English format, one decimal) — wrong for a Moroccan user.
- Language toggle silently switched the page to English.
- Nothing Morocco-specific: no caution, no qualification/classification, no PV/attributaire detail on the card, no link to the official consultation.
- They are only a finder: nothing after "you found it".

---

## 3. Official portal (for reference) — marchespublics.gov.ma

Public, free, no login to search. Result list shows per tender: **procedure type (AOO…), Référence (n° AO), Objet, Estimation TTC (DH), Acheteur public, Date limite de remise des plis (date + hour), Lieu d'exécution.** Menus also give public access to: avis d'achat (bons de commande), **extraits de PV, résultats définitifs, rapports d'achèvement, programmes prévisionnels**, a list of excluded companies, signature tools, and an **e-caution** module (`/caution/`, login). ~5,756 consultations in progress on the day.
So the official portal already gives for free what Maroc Business sells as "prévisionnels", "résultats" and "PV". It is the authoritative source — the aggregators mostly point users back to it (most J360 snippets literally say "download the file from the portal").

---

## 4. Ideas for Mosaid

### Adopt (ranked)
1. **Deadline shown as "J-12 · 09 déc. 2026, 10:00"** with colour (green > 14 days, orange ≤ 7, red ≤ 2, grey closed). Both sites hint at it; J360's remaining-time-in-words is the best single UX detail seen.
2. **Tender card = official portal's fields + ours:** type (AOO / AOR / concours / consultation / BC), n° AO, objet, acheteur, lieu, date limite + hour, estimation TTC, **caution provisoire**, qualification/classification asked, visite des lieux date, séance d'ouverture date, link to the official consultation. Neither aggregator shows caution or qualification — they are the first two things a BTP SME checks.
3. **Saved search = alert** (one object; later the same feed in the app's notifications). Keep it simple: sector, region/city, buyer, type, amount range, keywords include/exclude.
4. **Sector tree with search box** (J360) — reuse Mosaid's own activity list, French + Arabic labels.
5. **Pipeline stages** after "found": À étudier → Dossier en préparation → Déposé → Ouverture des plis → Gagné / Perdu, with the PV result (attributaire, montant, our rank) stored on the tender. This is what turns veille into a CRM, which neither site does.
6. **Public price list + free tier that is genuinely useful** (J360's comparison table, not Maroc Business's "call me" form). Locked items shown with a padlock, not hidden.
7. **Results/PV as competitor intelligence** (J360 "who wins at what price", Maroc Business OMMP): later, from results we store ourselves (our own bids + PV pasted) — "on this buyer, the winner was X% under estimate".
8. **Multi-user on one company subscription** with admin/user — Mosaid already has roles; just make sure the tender module respects them (e.g. only owner sees margins).
9. **Prévisionnels**: a list of buyers' forecast programmes to prepare early — official portal publishes them; v1 = pasted link like tenders.

### Avoid
- Showing a tender list you cannot open (teaser-only free tier).
- Raw cut-off notice text as the card description.
- Sales-call funnels and hidden prices.
- English number format; amounts must be `1 404 000,00 DH` (fr-MA).
- Silent language switch; keep the user's FR/AR choice.
- Selling things the State gives for free (PV, résultats, prévisionnels) as if they were exclusive.

### What neither does — Mosaid's angle (from tender to last payment, in one place)
1. **"Ready to bid?" checklist per tender**: papers asked (administratif / technique / financier) matched against the company's papers vault with expiry dates (attestation CNSS, fiscale, RC, certificat de qualification…) → green/orange/red before the deadline. Both sites stop at "here is the tender".
2. **Qualification/classification match**: the company's certificate (secteur, qualification, classe) stored once; tenders asking a higher class flagged "not eligible" or "needs groupement".
3. **Caution tracking**: caution provisoire per bid (amount, bank, issued, to recover within 48 h if lost), caution définitive 3 %, retenue de garantie, release dates — and the money blocked at the bank shown in one total. Nobody tracks this; SMEs do it in Excel.
4. **Pricing from own costs**: BPU/DQE lines priced from Mosaid's purchase and stock history, margin visible to owner only.
5. **Groupement / sous-traitance** stored on the tender (partners, share %, who signs) — Maroc Business only offers a "find a partner" listing.
6. **After the win**: ordres de service, attachements, décomptes (ours vs buyer's approved), invoices from décomptes, penalties, réceptions, late-payment interest — the existing plan §6 already covers this; no competitor touches it.
7. **Calendar of key dates** across all tenders and contracts (visite, dépôt, ouverture, OS de commencement, réception provisoire, fin de garantie) feeding Mosaid's activities/notifications.
8. **Price-revision index helper** (Maroc Business lists the official indexes as a paid item): later, revision formula per contract with indexes typed in.

---

## 5. Data source question — can Mosaid import tenders?

**Short answer: not from these two sites. From the official portal, only with written permission or an official export; until then, the user pastes the link (current plan §6, point "Veille without scraping").**

- **J360 — no.** Their terms (General Terms and Conditions of Use and Sale, last update 2022-06) give a personal, non-transferable licence for the subscriber's professional use only; any other use of the data needs prior written request. They also forbid "using an automated data reading program" and heavy daily viewing, with account blocking. The site is behind an anti-bot wall. Their **paid API** exists, but it is for a subscriber's own saved searches, so redistributing it inside Mosaid would still need a separate written agreement. Governed by French law (Nantes court).
- **Maroc Business — no.** Their mentions légales claim ownership of all site content and even require prior written authorisation **to place a link** to the site ("autorisation préalable et écrite"). Content is behind login, no API, no open data.
- **Official portal (marchespublics.gov.ma) — unclear, so not automatic yet.** Search, PV extracts, results and forecast programmes are public and free without login. But: no RSS, open-data export or API was found on the pages visited; its "Mentions légales" link leads nowhere (`#`); its "Conditions d'utilisation" page only covers technical prerequisites (signature, encryption, browsers) and says nothing about reuse. So there is **no written permission and no written ban**. Safe v1 stays: user pastes the consultation link, Mosaid stores the link and the fields the user types (or that AI reads from the files the user downloaded himself), and a button opens the portal's own search in a new tab.
- **Next step if automatic import is wanted:** write to the TGR (contact listed on the portal: marchespublics@tgr.gov.ma) asking whether an export/RSS/API exists or whether reuse of the public consultation list is allowed; also check data.gov.ma for a procurement dataset. **[Ali's call — needs a message sent, so not done here.]**

---

## 6. Screenshots (gitignored)
Folder: `C:\dev\moussaid\replica\screens\marches-inspiration\`
- `mb-01-home.jpg` — Maroc Business home (hero, subscribe / "free access" / phone buttons)
- `mb-02-services-ao.jpg` — Maroc Business "Appels d'offres" services page
- `mb-03-produits-footer.jpg` — Maroc Business products (Financia, Itissal Académie, Gima, QC Conseil) + footer counters
- `j360-01-results.jpg` — J360 Morocco results with left filter panel
- `j360-02-sector-filter.jpg` — J360 sector tree with search box
- `j360-03-detail-top.jpg` — J360 tender detail (buyer locked, deadline, amount, documents)
- `j360-04-pricing-free-vs-paid.jpg` — J360 free vs paid table + prices
- `pmmp-01-official-search.jpg` — official portal result page header

Limits of this study: Maroc Business's real app (lists, detail, filters, alerts, mobile app) could not be seen without an account; J360 paid views (buyer, documents, results) were not seen; no mobile app was opened.
