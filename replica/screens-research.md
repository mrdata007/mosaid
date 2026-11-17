# Phone screens: what similar apps do, what we copy, what we avoid

Date: 2026-11-17. For Plan 4 Blocks B-D (worker, owner, office, checker screens). Odoo is not repeated here (see `recon.md`, `fixes.md`).

## 0. How far to trust this (read first)

- Public pages only. No logins, no scraping, no assets saved. I did **not** see screenshots or run any app. "Home screen" notes come from store text, vendor help pages and docs, so they say what the vendor claims, not what I saw.
- Page text was read through a fetch tool that summarises. Review quotes marked "verbatim" were returned in quotation marks by that tool; spot-check them on the linked page before reuse. Reviewer words are research only, never for our ads.
- Blocked or empty: Google Play pages (404 / no reviews), G2 / Capterra / Softwareadvice (403), Khatabook App Store page (429), several App Store pages (404 or 429), Katana's help site by one URL (found another). No Moroccan or Darija app found with real mobile evidence.
- Strongest evidence is the academic work on low-literacy users (section 3). App evidence is thinner and mostly marketing. Rank accordingly.

## 1. Sources

| # | Source | URL | Used for |
|---|---|---|---|
| S1 | OkCredit, App Store (India) | https://apps.apple.com/in/app/okcredit-udhar-bahi-khata/id1488748286 | description, 11 languages, offline, 4 reviews |
| S2 | OkCredit, AppGoblin (Android data) | https://appgoblin.info/apps/in.okcredit.merchant | 4.47 stars, 433K ratings, 48.9M installs, languages |
| S3 | OkCredit site (offline entries sync) | https://okcredit.in/en/ | positioning (via search result) |
| S4 | Vyapar demo / FAQ | https://vyaparapp.in/demo | sale steps, inventory, offline |
| S5 | Vyapar aggregators (iOS 3.47 stars/29 ratings; Android 4.6) | https://apps.appfollow.io/ios/vyapar-billing-accounting/6478382307?country=au | rating gap (search snippet only) |
| S6 | Khatabook, G2 and App Store "Khatabook Vyapar" (languages) | https://www.g2.com/products/khatabook/reviews | languages only, via search snippet; page itself 403 |
| S7 | myBillBook, App Store FR | https://apps.apple.com/fr/app/mybillbook/id1612498254 | description; English only listed; no reviews shown |
| S8 | myBillBook site | https://mybillbook.in | claims offline + Indian languages (search snippet) |
| S9 | Kippa press (TechCrunch, TechCabal) | https://techcrunch.com/2021/11/18/nigerias-kippa-gets-3-2m-pre-seed-for-its-small-business-finance-management-app/ | what it does; no voice or language evidence |
| S10 | Katana operator quick start | https://support.katanamrp.com/en/articles/12586926-shop-floor-operator-quick-start-guide | exact operator flow |
| S11 | Katana Shop Floor usage | https://support.katanamrp.com/en/articles/5967424-using-the-shop-floor-control-app | task list, colours, timer |
| S12 | Katana Shop Floor blog | https://katanamrp.com/blog/shop-floor-control-app/ | QR + 6-digit login |
| S13 | Zoho Inventory, App Store | https://apps.apple.com/app/id1037960494 | 27 languages incl. Arabic, 4 reviews |
| S14 | Sortly review | https://fitsmallbusiness.com/sortly-review/ | camera-first home, offline |
| S15 | Sortly, Trustpilot page 7 | https://au.trustpilot.com/review/sortly.com?page=7 | 4 review quotes |
| S16 | MRPeasy user manual: internet kiosk | https://www.mrpeasy.com/resources/user-manual/reporting/internet-kiosk/ | start / pause button colours (search snippet) |
| S17 | Frappe: "Introducing Frappe Mobile" | https://frappe.io/blog/announcements/introducing-frappe-mobile | ERPNext app discontinued, reason |
| S18 | RedLine (ERPNext sales-rep app, Arabic RTL) | https://discuss.frappe.io/t/beta-release-redline-a-fully-offline-first-flutter-app-for-erpnext-sales-reps/164586 | offline-first field sales, Arabic |
| S19 | Bizom van sales | https://bizom.com/van-sales-software | van-sales day flow, offline |
| S20 | Medhi et al. 2011, ACM ToCHI, "Designing Mobile Interfaces for Novice and Low-Literacy Users" | https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/ToCHI2711_Medhi.pdf | main evidence (PDF read in full) |
| S21 | Microsoft Research, Text-Free UI project | https://www.microsoft.com/en-us/research/project/uis-low-literate-users/ | 570 participants, 3 countries |
| S22 | MicroSave, Mobile Wallet Design for Oral Users | https://www.microsave.net/wp-content/uploads/2017/05/Mobile_Wallet_Design_for_Oral_Users.pdf | oral icons, cash picture, voice caution (PDF read) |
| S23 | Nielsen Norman Group, Lower-Literacy Users | https://www.nngroup.com/articles/writing-for-lower-literacy-users/ | reading behaviour, single column |
| S24 | Daftra (Egypt, Arabic), apps/aggregators | https://mwm.ai/apps/dftr-brnmj-lmhsb/1347814396 | Arabic RTL accounting app exists (search snippet only) |
| S25 | PosXT, "built in Morocco" | https://marocsaas.pages.dev/en/ | Moroccan SME tool with Arabic RTL claim (web, not verified as mobile) |

## 2. Apps, one by one

### 2.1 OkCredit (India, credit ledger) - S1, S2, S3
- **Home / purpose:** a list of customers with what each owes you. Designed "simple enough for users who are not comfortable with apps" (S2, vendor claim). Adds reminders by WhatsApp or SMS.
- **Entering a record:** from vendor pages: open a customer, enter an amount, mark "gave credit" or "got payment". I could not confirm exact taps.
- **Pictures / voice / numbers:** I found no voice entry and no evidence of picture-first design. It is text + numbers, but in 11 languages.
- **Offline:** yes, entries made offline sync later (S1, S3).
- **Language:** 11 Indian languages plus Hinglish. No Arabic.
- **Reviews (S1, App Store titles):** "Data lost" (reviewer says transactions vanished after an update); "Not showing data" (data hidden after an update and a monthly payment asked); "Great experience" (five-year user, wants quarterly or yearly plans). Praise is for the simple ledger; hate is for lost data and paywalls.
- **Take:** one idea per screen, a person (not a document) as the unit, offline sync. **Avoid:** data that disappears after an update.

### 2.2 Khatabook (India, credit ledger) - S6
- Same job as OkCredit: add customers, record what they owe, WhatsApp reminders. Search snippets say 12-13 languages.
- I could not read the app page or the reviews (blocked). Not verified: voice entry, screen layout, tap counts. G2 snippet says users like simplicity and multi-language support (4.6 from 15 reviews, tiny sample).

### 2.3 Vyapar (India, billing + stock) - S4, S5
- **Sale in the app (vendor FAQ, 8 steps):** Sales, new sale, customer, products, discounts/taxes, review, share and get paid. About 8 steps, text forms; scanning barcodes at checkout is offered.
- **Stock:** low-stock alerts, reorder points, batches, expiry (S4). Offline: yes, lifetime free on mobile (vendor claim).
- **Language:** only "language preferences for invoices" confirmed; app languages not confirmed.
- **Ratings gap (S5, aggregator):** Android 4.6 from about 108K reviews; iOS 3.47 from 29. Capterra has a 1-star "NEVER BUY VYAPAR if you require serious accounting" (title as shown in the search result). Direction only.
- **Take:** it proves shopkeepers will use a phone for billing. **Avoid:** a long form per sale; it is built for people who read GST terms.

### 2.4 myBillBook (India, billing) - S7, S8
- Invoices, stock with low-stock notices, balances and reminders, WhatsApp sharing. App Store FR listing says English only; the site claims Indian languages (contradiction, unresolved). One third-party review (search snippet) says an offline mode was discontinued; I could not open it to confirm.
- No reviews readable. **Lesson only:** offline that is advertised but unreliable costs trust; Plan 4 Task 8 tests this on a real phone.

### 2.5 Kippa (Nigeria) - S9
- Daily income and expenses, invoices, receipts, inventory, who owes you. CEO says anyone who can use a smartphone can use it; payments product styled like WhatsApp (press coverage). No evidence of voice or local-language UI. Not a model for non-readers. **Take only:** borrowing a look people already know (WhatsApp) lowers fear.

### 2.6 Daftra, PosXT (Arabic / Morocco) - S24, S25
- Daftra: Egyptian accounting app with full Arabic and English; store rating 3.3 from 100 ratings (snippet). PosXT: sold as made in Morocco, Arabic RTL, DGI e-invoice ready; unclear if it has a phone app.
- Nothing found for Darija, voice or non-readers. **This gap is real:** nobody I found targets Moroccan non-readers on a phone.

### 2.7 Katana (shop-floor app) - S10, S11, S12
- **Home:** a list of tasks from open orders, each with product and quantity, sorted by priority; filter by workstation or "materials ready".
- **Login:** operator scans a personal QR code and types a 6-digit code (same idea as our Task 7 enrol + PIN).
- **Production step:** open task, **Start** (timer begins) -> Pause / Resume -> **Finish**, then type quantities used and made. Roughly 2 taps to start and finish, plus a quantity form. Ingredients are colour coded: green ready, yellow awaiting delivery, red not available. A "Quit" button undoes a start by mistake and keeps the time.
- **Pictures / voice:** none described; text buttons. **Offline / language:** not mentioned in any Katana page I read.
- **Reviews:** none readable (Capterra blocked).
- **Take:** start / finish as the whole job, traffic-light stock, an undo for a wrong start, QR + short code login. **Avoid:** typed quantities and comments at the end.

### 2.8 MRPeasy (shop floor) - S16
- Worker sees own operations sorted by planned start; **Start** button changes colour by state (not started, paused, finished); Pause asks "how many done since last start". Barcode scan on a printed job sheet is optional. Works in any browser; native apps recommended on phones. (Search snippet only.)
- **Take:** one button whose colour is the state; ask for a count only at pause or finish.

### 2.9 Zoho Inventory - S13
- Phone app: dashboard, barcode scan, sales/purchase orders, picklists, batches, bin locations. 27 languages **including Arabic**. Rating 4.7 from 1K.
- **Reviews (App Store):** title "Works well but online works better" (web has more tools; tap targets hard on iPad); a reviewer wanted barcode scan to work in every field and automatic decimal points; one login complaint calling the sign-in app "NON-Functional OneAuth app (security WALL)".
- **Take:** scanning into any field and auto decimals (our number pad does both). **Avoid:** a separate sign-in app and a phone UI that is a shrunk desktop screen.

### 2.10 Sortly (stock by photo) - S14, S15
- **Home:** opening the app turns the camera into a scanner; items are folders and photos (S14). Counting = scan in / out. Offline: yes, syncs later.
- **Reviews (S15, Trustpilot, as returned):** "I keep a small shirt inventory on my phone and it is sooo easy to use." / "The app is great and so much easier to use than other inventory control apps I've tried." / one 2-star: "The app works part of the time, the website works some of the time". A roundup quoted in search results gives 4.7 on the App Store, 4.2 on Google Play.
- **Take:** photo of the item is the identity; camera is the first thing. **Avoid:** sync gaps (the 2-star).

### 2.11 ERPNext mobile - S17, S18
- Frappe's own phone app (a window onto the web desk) was pulled in January 2022. Stated reason (S17): "At its current state, the mobile app does not solve any problem that our web version doesn't."
- RedLine (community, beta, no reviews yet): offline queue for sales orders, visits and customer sign-ups; **UI built for Arabic RTL**; syncs after a real reachability check (S18).
- **Lesson:** a phone app that only mirrors the desktop forms is worthless; this is the Odoo mobile complaint again (fixes.md #1).

### 2.12 Van sales for distributors (Bizom) - S19
- Day flow: load van -> plan stops -> invoice on the spot -> collect cash -> settle at end of day. Screens named: Direct Sales, Van Stock, Collections, End-of-day Settlement. Offline invoicing is a headline claim. Printing and languages not stated.
- **Take (phase 1b/2, not Plan 4):** the day as a fixed sequence, stock-in-van, and a settlement step that matches cash to sales. Matches design 7.2 (driver cash stays unconfirmed).

## 3. Research on interfaces for people who cannot read

**R1. Medhi et al. 2011 (S20), 90 low-literacy people in India, Kenya, Philippines, South Africa, then 58 in India.**
- Text UI: **0 of 20** could finish a mobile-banking task. Graphics UI: **100% (20/20)**. Voice-only UI: **72% (13/18)**, but the people who finished did it in **less than half the time** with about a third of the prompts. Women finished the voice UI less often (6 of 10) than men (7 of 8).
- Why voice failed for some: they did not know the idea of banking or of talking to an automatic system. Reading numbers worked: people "could identify the numbers and what they meant" on receipts, but multi-transaction receipts confused them.
- Their rules: graphical cues; voice annotation; local language in text **and** audio; shallow menus; no non-number typing; no scrolling menus; few soft keys; a human helper to introduce the app.
- Typing digits was fine; finding symbols (* and #) was not.

**R2. MicroSave oral-user wallet (S22).** 26 focus groups (illiterate, semi-literate, literate) to make icons. "Oral" icons must be guessable and remembered after a long gap; **a countable picture of cash notes for the balance** at the top gives comfort; avoid clutter; offer a practice "sandbox" offline at sign-up; do not rely on voice alone ("magic bullet" is their phrase; reasons: privacy, background noise, rare languages). 20 people tested "send money": all finished, 6 made no error.

**R3. Nielsen Norman Group (S23).** Lower-literacy users read word by word, miss anything outside the main column, and are hurt by scrolling, moving text and fly-out menus. After a rewrite on 50 users: success 46% -> 82% for lower-literacy. Use one main column and a linear menu. Note: this is about reading-limited web users, not non-readers; it supports "no scrolling, one column", not the picture-only part.

**R4. Microsoft Research text-free UI project (S21).** 570 participants, 700+ field hours, India / Philippines / South Africa; people strongly preferred text-free designs; page gives no task numbers.

Gap: none of these is about **owners** who cannot read running a business, or about Darija. They are all about banking, health or jobs. Treat our owner-dashboard design as untested until Review Stop B and the pilot.

## 4. Patterns to take (ranked)

| # | Pattern | Evidence | Mosaid screen (Plan 4) |
|---|---|---|---|
| 1 | **Pictures first, text never required.** Photo buttons for items, products, steps, people. | R1 (graphics 100% vs text 0%), Sortly (S14, S15), R2 | Task 6 `PhotoButton`, Task 9 steps, Task 12 item/product creation starts with camera |
| 2 | **One job per screen; shallow depth; no scrolling lists to read.** Home = what to do now. | R1 rules 4 and 6, R3, Katana home is "my tasks" (S11), OkCredit one-person screens | Task 9 faces -> jobs -> steps; Task 17 tile grid with one drill level |
| 3 | **One big button whose colour is the state** (start = running = done), with a sound, and an undo for a wrong tap. | MRPeasy (S16), Katana Start/Finish + Quit (S10) | Task 9 step buttons; add a visible undo (see Open Q3) |
| 4 | **Numbers are safe, so use a big number pad and big amounts; show quantity as a countable picture (dots) too.** | R1 (digits fine, symbols not; receipts' numbers understood), R2 (countable cash picture), Zoho review wants auto decimals (S13) | Task 6 `NumberPad`, `AmountText`, `Dots`; money in Task 17 and 18 |
| 5 | **Traffic-light colours for stock and money status**, always with an icon or shape too. | Katana ingredient colours (S11), MRPeasy button colours (S16) | Task 17 tiles and Jobs tile; Task 9 materials; Task 14 "to check" |
| 6 | **Voice as a speaker button the user taps, plus pictures. Never voice as the only road.** | R1 (voice 72% vs graphics 100%, but faster for those who get it), R2 ("not a magic bullet"), design 5.1 fallback | Task 10 `SpeakerButton` on every tile |
| 7 | **Offline that really works, with a visible badge and no data loss.** | OkCredit and Sortly rely on it (S1, S14); myBillBook offline complaint (S8); OkCredit "Data lost" (S1); RedLine (S18) | Task 8 outbox, `SyncBadge` |
| 8 | **Login by a camera code + short number, not a password.** | Katana QR + 6-digit (S10, S12); R1 (digits typed fine) | Task 7 enrol by QR, face + PIN |
| 9 | **Confirm by matching pictures and numbers** (photo on one side, what was understood on the other, tick or cross). | R1 (graphics succeed), R2 ("track flow of inputs and outputs in real time"); no app found doing this for AI proposals | Task 14 confirm proposals |
| 10 | **Practice mode (sandbox) at first use**, working offline, with a fake company. | R2 point e; R1 rule 8 (human helper) | Task 23 non-reader protocol; a "practice" shop account |
| 11 | **Photo identifies a person or customer** (face, shop front). | R2, Sortly photo idea, our design | Task 7 login faces, Task 18 customer photo |
| 12 | **Arabic RTL from the start in layout** (even if screens carry no letters). | Zoho 27 languages incl. Arabic (S13), RedLine Arabic RTL (S18), Daftra (S24) | Task 6 tokens and components: build all with logical start/end |

## 5. Patterns to avoid (ranked)

| # | Avoid | Evidence |
|---|---|---|
| 1 | **A phone app that is the desktop forms made small.** | Frappe pulled its app for this reason (S17); Zoho review "online works better" (S13); Odoo mobile complaints (`fixes.md`) |
| 2 | **Typing quantities, comments and names at the end of a job**, long sale forms (Vyapar's 8 steps), jargon labels ("Get balance"). | Katana final form (S10), Vyapar (S4), R1 (jargon failed even in local language) |
| 3 | **Voice-only answers or voice-only input.** | R1 (28% failed voice UI), R2 (privacy, noise, rare languages) |
| 4 | **Sync that quietly loses or hides data**, and paywalls that lock existing records. | OkCredit reviews "Data lost", "Not showing data" (S1); Sortly 2-star (S15); myBillBook (S8) |
| 5 | Receipts or screens that show **many things at once** (multi-line receipts) and anything that moves, scrolls or opens fly-outs. | R1 (multi-transaction receipts), R3 |
| 6 | A **separate sign-in app / password rules**. | Zoho OneAuth review (S13) |
| 7 | Abstract icons made by literate designers. | R2 (oral vs literate iconography) |

## 6. What this does not tell us

- No app I found serves non-readers who run a business; the closest are credit-ledger apps in Indian languages that still need reading. So our "no letters" rule is ahead of the market and only the research supports it.
- Real tap counts, screen layouts and home screens were not seen. If Ali wants them, open the free apps (Katana demo, Sortly, OkCredit, Zoho) on a phone and I record taps with screenshots.
- Darija: no source on Darija speech output. Plan 4 Task 10 (recorded clips) stays unproven until owners hear it.

## 7. Open questions for Ali

1. **Real devices:** which phones do the pilot workers use (screen size, Android version, camera)? Photo-first screens depend on it.
2. **Faces on login:** are workers happy to have their photo shown on a shared shop phone? (Task 7 depends on it.)
3. **Undo:** if a worker taps a wrong step, who fixes it - the worker (undo button) or the office? I recommend a visible undo for 10 seconds.
4. **Owner reading:** can the pilot owner read digits and the word MAD? The research says digits are fine; confirm with him.
5. **French text layer:** should the office and Checker see French or Arabic text? (Zoho and RedLine show Arabic RTL is expected.)
6. **Voice test:** may we let 5 owners hear Darija clips before recording all 150? Research says voice alone fails for about 1 in 4 first-time users.
7. **Practice shop:** OK to create a fake "demo workshop" inside every pilot account for training?
8. **Field sales:** is the first distributor going offline in vans (Bizom-style day flow)? It changes Plan 5 and 6, not Plan 4.
