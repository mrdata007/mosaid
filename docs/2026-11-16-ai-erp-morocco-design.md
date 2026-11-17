# AI-native ERP for Moroccan SMEs — Design (v1)

*Date: 2026-11-16 · Status: **APPROVED by Ali on 2026-11-16** (revision 5) · Working name: TBD · Scope: manufacturers + distributors + public tenders + project history + dashboards + no-reading principle + Checker*

Legend: **[Ali]** = decided by Ali. **[Call]** = proposal by Claude, open to change. **[Fable]** = added from the Fable 5.2 architect review. **[Verify]** = must be confirmed from an official source before building.

---

## 0. The rule above all others **[Ali]**

**The ERP must be easy to use for someone who cannot read.** Most Moroccan business owners, and most workers, drivers and warehouse staff, can't read. This applies to **every role, including the owner and the office.**

What this means in practice **[Call]**:
- **Pictures, colours, numbers, sounds — not text.** Every action is a big photo or icon button. Status is a colour (green / orange / red). Amounts are big numbers with "MAD".
- **The system speaks.** Any screen, figure or alert can be read aloud in **Darija** (French as an option) with one tap on a speaker button. *(Darija speech output must be tested with real owners — §5.1.)*
- **Nobody types.** Data comes from photos (read by AI), taps, number pads, and the system itself.
- **Confirming = matching pictures and numbers.** The AI shows the photo it read next to what it understood (e.g. invoice photo + "12,400 MAD · supplier logo/photo"); the user taps ✓ or ✗.
- **Text is a layer, never a requirement.** Literate users (an office helper, the accountant) can switch on full text tables and French labels.
- **Legal documents are still correct and complete in text** (invoices, bids, payslips) — the system generates them; humans don't write them.
- **Test rule:** every screen is tested with a person who doesn't read before it ships. A screen that needs reading to use fails.
- **Three kinds of fields on every confirmed document [Fable]:**
  1. *Picture & number fields* (amount, quantity, date, photo) — the non-reader confirms.
  2. *Machine-checked fields* — totals arithmetic, TVA sums, duplicates, ICE format **[Verify format]**, bid lines summing to the total. The system blocks posting if they fail.
  3. *Text-only fields* (legal name, ICE value, TVA rate choice, line descriptions, bid lines vs. tender file) — approved by a literate **Checker** (office helper or the outside accountant) **before posting bids, payroll, and the first invoice per customer**, and whenever a customer's or supplier's legal details change. **[Ali]**
- In short: **no reading for daily work; setup and legal checks may need the Checker.** **[Ali, per Fable]**
- **Spoken output is on tap only**, never automatic; the morning briefing is off by default. **[Fable]**

## 1. Intent — why this exists

Small and medium businesses in Morocco run on paper, Excel, or Odoo. **[Ali]**

The core pain **[Ali]**: when a business makes or delivers something, nobody records *how* it was done, what it used, what it cost and what it earned. Next time they work it all out again. Know-how and history live in people's heads.

The product is an **ERP built around AI from the start**: the AI does the reading and typing, people tap and take photos, and the system turns daily activity into cost, time and profit knowledge, shown as pictures, colours and spoken summaries.

**Customer types in v1 [Ali]:**
- **Manufacturers** (workshops, small factories) — differentiator: the production memory (§6.1).
- **Wholesalers / distributors** — differentiator: AI turns messy incoming orders (handwritten bons, WhatsApp photos) into clean orders, and keeps credit and stock under control (§6.10).
- **Companies bidding on public tenders** (marchés publics) — differentiator: AI reads tender files and the system runs the contract to final payment (§6.12).

All share one core: stock, buying, sales & invoicing, payments, pre-accounting, bank matching, accountant export, project history, dashboards, HR & payroll. A company switches on the feature sets it needs; one company can use several. **[Call]**

**What success looks like** **[Call]**: a pilot company's owner, who doesn't read, uses the dashboards daily without help for 8 weeks; after 3 recorded builds of a product the cost estimate is within ±15% of real cost; the office stops keeping a parallel Excel.

## 2. Users

| User | Reads? | Device | Role |
|---|---|---|---|
| **Owner / CEO** | Assume **no** **[Ali]** | Phone (+ tablet/web) | Dashboards, alerts, approvals (big ✓ / ✗), spoken summaries, asks for charts. |
| **Office person / CFO role** | Maybe; design for **no** **[Ali]** | Computer or tablet | Sets up products, steps, customers, prices; confirms AI proposals; runs buying, sales, payments, payroll, tenders. |
| **Worker** (atelier) | No | Enrolled shop phone | Taps photo buttons to start/finish steps, photographs materials. |
| **Warehouse worker** | No | Enrolled phone | Picks orders from photo lists, photographs incoming goods. |
| **Sales rep** (distributor) | Assume no | Phone, offline | Takes orders from a product-photo catalogue; customer shown green/orange/red. |
| **Delivery driver** | Assume no | Phone, offline | Round as shop-front photos + map; delivered/returned; photographs cheques; enters cash on a number pad. |
| **Outside accountant** | Yes | Not a user in v1 | Receives a monthly export. **[Ali]** |

**Reality check [Call]:** some tasks involve reading by nature (a 60-page tender file, a contract). The AI reads them and gives a **spoken + pictorial summary** (deadlines on a calendar, amounts, checklist of documents with photos). A literate person (accountant, family member, office helper) may still be needed for final checks on tenders — see §10.

## 3. Goals, non-goals, anti-goals

**Goals (v1 scope, all [Ali])**
1. Production memory (record how things are made → estimate cost, process, time)
2. Stock
3. Buying
4. Sales & invoicing
5. Pre-accounting
6. Bank statement import + photo-invoice matching
7. Accountant export
8. HR & payroll
9. Distribution: price lists, credit limits, rep orders, AI order capture, delivery rounds, driver cash, returns, batch & expiry
10. **Project history**: full record of every project — materials, cost, time, profit, planned vs. actual
11. **Public tender CRM**: winning tenders *and* running the contract after the win (option B)
12. **Dashboards for CEO / CFO** with no setup, readable without reading

**Non-goals for v1**
- Full general-ledger accounting / tax returns (accountant does it) **[Ali]**
- Agriculture (same engine later: a season on a plot) **[Call]**
- Understanding free Darija speech as the *only* way in (speech recognition is unreliable — see §5.1; voice questions are optional with a picture fallback) **[Call]**
- Live bank connection (not possible in Morocco today)
- Multi-currency, multi-company groups; route optimisation; direct WhatsApp Business API **[Call]**
- Pricing / business model of the product itself

**Anti-goals — failure even if it "works"**
- **Any user has to read or type to do their job.**
- The AI writes a number into the books without a human confirming it.
- An invoice that isn't legally valid, a bid with a wrong figure, or a payslip with a wrong rate.
- It becomes "Odoo with a chatbot": many screens, many forms.
- It stops working when the Wi-Fi drops.

## 4. Approaches considered

| | Approach | Trade-off | Decision |
|---|---|---|---|
| A | Odoo Community + add-ons | Fastest to features; but heavy, typing-based, and the no-reading rule is impossible on Odoo's screens | Rejected |
| **B** | **Own system from scratch, built around photos, taps, voice output and AI** | Slowest; but the only way to meet §0 | **Chosen [Ali]** |
| C | Own front-end on ERPNext as engine | Two systems to sync; weak Moroccan localisation | Rejected |

Slowness of B is handled by phasing (§9).

## 5. Constraints (researched 2026-11-16)

1. **Darija speech.** *Understanding* speech: open models self-report ~18–37% word errors on hard tests, untested on noise and Darija/French mixing → not a primary input. *Speaking* Darija (text-to-speech) looks more workable: a 2026 open model (Habibi) claims to beat the leading commercial service, but this is the authors' own claim. **[Verify]** with a **listening test with 5+ real owners** before planning. **Pass mark [Fable]:** all 5 owners correctly repeat back 10 spoken amounts and 5 alerts. **Fallback [Fable]:** the system only ever speaks a fixed list of phrases plus numbers, so if TTS fails, use **human-recorded Darija clips** for the phrase list and build numbers from recorded parts. Audio is cached per phrase either way (keeps cost down).
2. **No open banking in Morocco yet** (Bank Al-Maghrib still drafting). → statements imported by file or photo, behind a pluggable "statement source".
3. **E-invoicing is coming** (CGI art. 145-IX; UBL, signed, DGI-validated). Dates not officially settled. **[Verify]** → invoice data model UBL-ready from day one.
4. **Payroll must be exact; rates change yearly.** Blog figures only (CNSS 4.48% employee capped at 6,000 MAD; AMO 2.26%; IR 0–37%; SMIG conflicting). **[Verify]** → dated rate tables, never in code.
5. **Data protection (Law 09-08 / CNDP).** Hosting abroad = international transfer → adequacy or CNDP authorisation. **[Verify]** with a lawyer, including the AI provider, stored face photos, **voice recordings sent to an AI provider, and tender and payroll documents**. **[Fable]**
6. **Weak connectivity** → phones work offline. **[Call]**
7. **Money:** MAD, integer centimes. **[Call]**
8. **Payment habits:** cash, cheque, transfer, LCN/effets, salary advances. **[Call]**
9. **Public procurement.** Décret n° 2-22-431 (March 2023, in force Sept 2023 per most sources). Bids filed electronically on marchespublics.gov.ma; tender files download free. **No public API found.** Guarantee %, retention %, payment deadlines and late-payment interest **not found in research — [Verify]** in the decree and CCAG. → v1 reads **downloaded tender PDFs** with AI; no portal scraping unless its terms allow **[Verify]**.

## 6. How it works

### 6.1 Production memory

**Setup (office, once per product):** create the product and its steps; take a **photo of each real step** (becomes the worker's button). Register workers with a face photo and an **hourly cost entered by hand** (replaced by payroll cost once payroll is live). **[Fable]**

**Shop floor (worker):** pick own face → pick the job (product photo + quantity as dots/number) → tap step = start (sound, green), tap again = done (sound, ✓) → 📷 photograph materials. Open steps auto-pause at closing time and go to the office "to check" list.

**AI:** reads material photos → proposes lines matched to stock items → office confirms by ✓/✗ next to the photo → stock moves. **Fallback if photo reading is weak:** worker taps the item's photo + a count on a big number pad. **A one-week test on real workshop photos happens before planning.** **[Fable]**

**Recipe:** built from confirmed runs (materials per unit, steps, times, who). Runs flagged abnormal are excluded; leftovers go back via a "returned to stock" photo; a worker's time on overlapping jobs is split evenly. **[Fable/Call]**

**Estimate (server-side, deterministic; AI does not calculate it):** median material quantities × **last purchase price** + median step times × hourly cost (+ optional overhead). Stock value and margins use CMUP. Shown as a range with "based on N builds" as a dots indicator. AI **explains** it aloud on request. **[Fable/Call]**

### 6.2 Stock
- Items with photos; units with conversions.
- Locations: warehouse + one per delivery vehicle + "damaged". Valuation CMUP.
- Optional batch number + expiry; FEFO suggestion.
- Low-stock alert (colour + sound); AI reorder proposal.

### 6.3 Buying
- Suppliers (with photo/logo and ICE), PO, receipt, supplier invoice.
- **Photo of supplier invoice / delivery note → AI fills it** → ✓/✗ confirm.

### 6.4 Sales & invoicing
- Customers (photo of shop front/logo, ICE), quote from estimate + margin, order, delivery note, invoice, credit note.
- Server-assigned gap-free numbering per document type and year; posted invoices immutable.
- TVA from config; mandatory mentions **[Verify]**; UBL-ready data.

### 6.5 Payments & pre-accounting
- **Customer and supplier payments + opening balances are in phase 1** (credit limits and dashboards need them). **[Fable]**
- Methods: cash, cheque, transfer, LCN/effet (due date, status). Cheques/LCN entered by photo.
- Expenses by photo; who-owes-us / who-we-owe with aging; cash register; monthly TVA summary (regime **[Verify]**).

### 6.6 Bank statement import + matching
- Drop PDF/Excel or photograph statement → AI extracts lines → **opening + lines = closing** check, else flagged.
- Auto-match by amount, date window, name, cheque/LCN number → ✓ to confirm.
- Unmatched line → "4,500 MAD, 12 Nov, no invoice — 📷?" (spoken).

### 6.7 Accountant export
- Monthly journal with CGNC account mapping + PDF copies. Format per what fiduciaires use **[Open]**.

### 6.8 HR & payroll
- Employee file; attendance from taps + leave entered by office; **office approves attendance and piece counts before payroll** **[Fable]**.
- Monthly / daily / per-piece pay; advances; gross→net with dated rate tables; payslip PDF (+ spoken amount for the worker).
- CNSS (Damancom) and IR declaration data **[Verify formats]**. Accountant checks the first 2–3 months.

### 6.9 Owner assistant
- Owner asks by tapping a **picture question menu** ("who owes me?", "how much cash?", "best product?") or by voice (optional, with picture confirmation of what was understood).
- Answers are **spoken + shown as a picture/chart**.
- Runs only a **fixed set of parameterised read-only queries** under the owner's own permissions; text from documents/WhatsApp is data, never instructions. **[Fable]**

### 6.10 Distribution
- **Order capture:** office uploads a photo of a handwritten order / WhatsApp screenshot → AI proposes the order (products matched incl. local nicknames) → ✓/✗.
- **Rep app:** photo catalogue, tap + / −, offline.
- **Prices & credit:** price lists per customer group + exceptions; credit limit + max days overdue; blocked orders need owner override (one tap). AI flags customers who pay worse and worse.
- **Delivery rounds:** office builds rounds; loading moves stock to the vehicle; driver marks delivered / partial / refused, photographs signed BL; cash on a number pad, cheques/LCN by photo; end-of-round cash reconciliation (difference flagged).
- **Returns:** from customers (credit note + stock back / damaged) and to suppliers.

### 6.11 Project history **[Ali]**
- Every job can be a **project** (custom order, big contract, public tender); small daily sales don't need one. **[Call]**
- Links automatically: quote/bid → order/contract → production runs → purchases → stock used → deliveries → invoices / progress statements → payments → guarantees → lessons.
- **Project sheet — planned vs. actual:** materials (quantities + MAD), labour (hours + MAD), other costs, total cost, sale price, **profit and margin**, duration, money received vs. held back, days paid late. Gaps shown in colour; spoken summary.
- Timeline, documents, photos, people. Findable years later by picture/category.
- **Nobody types the history.** Unassigned costs → AI proposes the project → ✓/✗.
- Closed projects feed estimates and bids.

### 6.12 Public tender CRM — win and run **[Ali: option B]**

**Winning:**
- Pipeline: spotted → studying → preparing → submitted → won / lost / cancelled.
- **AI reads the downloaded tender file** (avis, RC, CPS, bordereau des prix) → proposes deadlines (on a calendar), required documents (checklist with icons), guarantee amount, lots, and a **price schedule pre-filled from cost history**. Spoken summary for the owner.
- **Company document vault** with expiry (attestation fiscale, CNSS, RC, statuts, references) → alerts before expiry; per-tender ready/missing checklist.
- Bid pricing uses the estimate engine + project history; owner sets margin.
- Results recorded (winner, winning price) → competitor price history per buyer.
- Submission stays on the national portal with the company's electronic certificate; the system prepares the files. **[Call]**

**Running the contract:**
- Won bid → project. Service orders (start/stop/restart), deadline, penalties.
- **Guarantees:** caution provisoire, caution définitive, retenue de garantie — amounts, bank, fees, release dates, alerts to claim release.
- **Progress statements (attachements / décomptes):** quantities delivered vs. price schedule, then a list of **configurable add / deduct lines** (e.g. retention, penalties, advances, price revision, TVA — exact list **[Verify]**) → our proposed amount. **The buyer's approved décompte is the authority:** we record its figure and reconcile any gap line by line. Then invoice → submitted / approved / paid, with **days waiting** shown as a growing red counter. **[Fable]**
- **Bid checks [Fable]:** bid lines must sum to the total (machine check); each line shown side by side with the tender file's line; text approval per §0 before submission.
- **Acceptance:** provisional and final dates; final triggers guarantee release.
- All rates and rules (guarantee %, retention %, penalties, payment deadlines) are **values per contract taken from its CPS**, never hard-coded. **[Call]**

### 6.13 Dashboards for CEO / CFO **[Ali]**

**Ready-made, no setup.** One home screen per role, built from tiles:

| Tile | Shows |
|---|---|
| Cash | Bank + cash register today; arrow vs. last month |
| Money owed to us | Total, red part overdue; top 5 customers as photos |
| Money we owe | Total, due this week |
| Profit | This month vs. last month; by product / project / customer |
| Stock | Value; items running out; items expiring |
| Projects | On track / at risk / losing money (green / orange / red) |
| Public contracts | Owed by the state, days waiting, guarantees tied up at banks |
| Payroll | This month's total, advances outstanding |

- Big numbers, colours, arrows, photos, **speaker button on every tile**. Tap a tile to drill down (still pictures + numbers).
- **A tile only appears once its data source is live [Fable].** In phase 1a: Cash uses a **manually entered bank balance** + cash register; Profit is labelled **gross margin** (materials + labour) until expenses and payroll are live; Public contracts and Payroll tiles appear in later phases.
- **Ask for a chart:** via the picture question menu or voice ("sales by month", "this year vs. last year") → the AI picks one of a set of **pre-built, tested chart types** and fills it from read-only queries. It never invents numbers. **[Call]**
- Morning **spoken briefing** (optional): "Cash 182,000 dirhams. Three customers late. Varnish running out." **[Call]**

## 7. Technical choices **[Call — Ali handed over the how]**

- **Database & back-end:** PostgreSQL (Supabase or self-hosted — see hosting). `company_id` on every table, **Row Level Security** everywhere, membership table (one user, several companies). Business rules run **server-side** only. **[Fable]**
- **Numbering:** locked counter row per company, document type and year; server-assigned only. **[Fable]**
- **Apps:** one Expo / React Native app (phone + tablet) with role modes — Owner, Office, Worker, Warehouse, Rep, Driver — all picture-first; plus a web app (Next.js) for office work on a computer, same picture-first design with an optional text layer. French + Darija voice; RTL-ready for Arabic later.
- **AI:** a vision-capable model (default Claude) for reading photos/PDFs and the assistant; a Darija TTS engine (chosen after the §5.1 test). All AI output is a proposal stored with its source until a human confirms. Every AI call logged (cost, input reference, output).
- **Hosting:** **decide before planning** — managed abroad (+ CNDP) vs. Moroccan host (self-hosted). Lawyer's brief covers database, AI provider, face photos. **[Fable / Ali + lawyer]**
- **Audit trail** on all financial, payroll and tender records.
- **Testing:** unit tests for every calculation (estimate, CMUP, TVA, payroll, matching, décomptes) with hand-checked examples; **every screen tested with a non-reader**.

### 7.1 Roles, devices and trust **[Fable]**

| Role | Device | Creates | Confirms / posts |
|---|---|---|---|
| Owner | phone/tablet | anything | anything; overrides credit blocks |
| Office | tablet/web | documents, setup, tenders | AI proposals, attendance, piece counts, invoices, payments, payroll |
| Worker | enrolled shop phone | taps, material photos (drafts) | nothing |
| Warehouse | enrolled phone | picking, receipt photos (drafts) | nothing |
| Rep | own login (photo + PIN) | draft orders | nothing |
| Driver | own login (photo + PIN) | delivery status, collections (drafts) | nothing; handover confirmed by office |

- Shop phones are enrolled to one company; "pick your face" = attribution, not security.
- Logins for owner/office: **device-bound, 6-digit PIN or fingerprint**, lockout after 5 wrong tries; **PIN re-entry required** for credit overrides and for posting invoices, payments and payroll. No passwords to read. **[Fable]**
- **Checker** role **[Ali]**: literate office helper or outside accountant, own login, can be remote. Sees the full text layer. Approves text fields (§0) on bids, payroll runs, first invoice per customer, and legal-detail changes; cannot post money movements alone. Items waiting for the Checker show as an orange "waiting for check" tile to the owner.

### 7.2 Offline rules **[Fable]**
- Phones create **drafts only**; the server is the only authority and assigns numbers.
- At sync the server **re-checks credit and stock**; failures go to the "to check" list.
- Every event stores device time and server time.
- Driver cash/cheques stay "unconfirmed" until office confirms the handover.

## 8. Data model (core entities)

Company · User · Membership (role) · Enrolled device · Employee (manual hourly cost until payroll) · Opening balance · **Project** · **Project budget** (planned figures, frozen when the quote/bid is accepted) **[Fable]** · *project link on every cost document* **[Fable]** · Product · Step (photo) · Recipe version · Production run · Step event · Material usage (photo, proposed, confirmed) · Lesson · Item (photo) · Unit conversion · Location (warehouse / vehicle / damaged) · Batch (number, expiry) · Stock movement · Supplier · Customer · Price list / rule · Credit terms · Product alias · Purchase order / Receipt / Supplier invoice · Quote / Sales order / Delivery note / Invoice / Credit note · Payment (method, cheque/LCN fields) · Expense · Bank statement · Bank line · Match · Delivery round · Round stop · Cash handover · Return · Company document (expiry) · Tender · Tender lot · Bid · Guarantee · Service order · Progress statement · Acceptance · Penalty · Rate table (dated) · Payslip · Leave · Advance · AI proposal · Dashboard tile config · Saved chart.

## 9. Phases **[Call — order for Ali to confirm]**

| Phase | Contents | Done when |
|---|---|---|
| **1a** | Shared core (stock, buying, sales/invoicing, payments + opening balances, **expenses by photo, manual bank balance**) + **production memory** + **project history** + **CEO/CFO dashboards** + owner assistant | A workshop pilot (owner who doesn't read) runs its real jobs, quotes and invoices through it and uses the dashboard daily without help for **4 weeks** (the 8-week success measure in §1 comes after) **[Fable]** |
| **1b** | Distributor order side (price lists, credit, AI order capture, rep app) | A distributor pilot enters all its orders through it for 4 weeks |
| **2** | Distributor field side (rounds, driver app, cash, returns, batch/expiry) + pre-accounting + bank matching + accountant export | Driver rounds reconciled daily for 2 weeks; accountant accepts one month's export without re-keying |
| **3** | **Public tender CRM (win + run)** — own phase **[Fable]** | One real tender prepared and one contract's décomptes reconciled to the buyer's figures |
| **4** | HR + payroll | Pilots run payroll in parallel with their current method for 2 months with matching results |

Fable's recommendation to split phase 1 into 1a/1b is applied. Every new feature set adds work: v1 is now a large product (Fable: phase 1 alone could take most of a year). Agriculture, Arabic UI, e-invoice submission and live bank feeds come after phase 3.

**Gates — per phase [Fable]:**
- **Before planning 1a:** hosting decided (+ lawyer's CNDP view); invoice mentions + e-invoicing applicability to SMEs confirmed; one-week **photo-reading test**; **Darija voice test** passed (or fallback chosen); Checker named for the 1a pilot.
- **Before planning 3 (tenders):** tender rules and décompte add/deduct lines taken from the decree/CCAG; tender type chosen (supplies / works / services).
- **Before planning 4 (payroll):** official 2026 rates and declaration formats.

## 10. Open items

**For Ali**
- First pilots: which workshop, which distributor, which tender company? What do they make/sell?
- Who builds it (you + Claude, a hired team, both)?
- Willing to pay for a lawyer (CNDP) before the pilot?
- Distributors: every sale invoiced, or BL + monthly invoice?
- Phones: shared or personal; who buys them?
- Monthly budget for AI calls, voice and photo storage per customer company.
- ~~Checker acceptable?~~ **Yes [Ali]**. Still open: who is the Checker at each pilot?
- Tenders: which type first — supplies, works (site works don't fit workshop "steps"), or services?
- ~~May the office see the profit and payroll tiles?~~ **Owner only [Ali, 2026-11-17]** — office may enter wage rates and see sale prices, but not costs, margins, profit or stock value; same for the Checker.
- Product name.

**Research [Verify]**
- E-invoicing decree; official 2026 CNSS/AMO/IR/SMIG and declaration formats; invoice mentions; fiduciaire software formats; public procurement figures in décret 2-22-431 and CCAG; portal terms of use; Darija TTS options and licences.

**Left to the builder**
- Exact screen layouts within §0; offline sync mechanism; statement parsing per bank; estimate statistics details; chart catalogue.

**Review:** Fable 5.2 (chief architect) — *Signed off with conditions* on revision 3 (2026-11-16). Conditions applied: phase dependencies (§6.1, §6.5), roles & trust (§7.1), offline rules (§7.2), hosting/lawyer scope (§7), invoice and photo-test gates (§9). Revision 4 re-checked by Fable 5.2 — *Signed off with conditions*: planning may start for **phase 1a only** once its gates are met; tenders must be fixed before phase 3 is planned. Fixes applied in revision 5: field classes (§0), voice pass mark + fallback (§5.1), lawyer scope (§5.5), live-data tiles and 1a expenses/bank balance (§6.13, §9), décompte lines + bid checks (§6.12), project budget entity (§8), tenders as own phase, per-phase gates, login rules (§7.1). Checker decision made by Ali (literate Checker). Revision 5 awaiting Ali's approval.

## Sources (2026-11-16)

- Darija speech recognition: [VoxaPlus](https://huggingface.co/Nmaghura/VoxaPlus), [MoulSot v0.3](https://huggingface.co/01Yassine/moulsot.v0.3), [wav2vec2 Darija](https://huggingface.co/amineouaki/wav2vec2-darija-combined)
- Darija speech output: [Habibi, arXiv 2601.13802](https://arxiv.org/html/2601.13802v1), [Amalas et al., arXiv 2409.01217](https://alphaxiv.org/overview/2409.01217v1), [SpeechGen ar-MA](https://speechgen.io/en/tts-arabic-morocco/)
- Open banking: [Morocco World News](https://www.moroccoworldnews.com/2026/07/326932/bank-al-maghrib-bets-on-fintechs-to-accelerate-digital-payments/), [Boursenews](https://boursenews.ma/article/marches/open-banking-maroc-bam-balise-le-terrain), [Fiskil](https://www.fiskil.com/open-finance-tracker/morocco)
- E-invoicing: [Upsilon](https://upsilon-consulting.com/facturation-electronique-maroc-2026/), [Inyad](https://inyad.com/blog/calendrier-facture-electronique-maroc-2026-2028), [Le360](https://fr.le360.ma/economie/facturation-electronique-le-detail-du-calendrier-de-mise-en-place_2EQSNG2DTVB6PGBBHQ6OCFT6CY/), [Sage](https://www.sage.com/fr-ma/blog/e-facture-une-revolution-win-win/)
- Payroll (non-official): [Upsilon CNSS 2026](https://upsilon-consulting.com/cotisations-cnss-maroc-2026/), [Humantal IR 2026](https://humantal.ma/blog/bareme-ir-2026-maroc)
- Data law: [Upsilon transfer](https://upsilon-consulting.com/transfert-international-donnees-personnelles-maroc/), [CNDP procedure 2025](https://www.cndp.ma/wp-content/uploads/2025/07/CNDP_Procedure-de-Notification-des-traitements_20250724.pdf)
- Public procurement: [Décret 2-22-431 (OFPPT copy)](https://newweb.ofppt.ma/sites/default/files/Decret_marches_publics_n_2_22_431_du_09_03_2023_Fr.pdf), [Médias24](https://medias24.com/2023/03/24/marches-publics-le-nouveau-decret-entrera-en-vigueur-en-septembre-2023/), [maroc.ma portal features](https://www.maroc.ma/index%2Ephp/fr/actualites/marches-publics-des-capsules-videos-pour-vulgariser-les-nouvelles-fonctionnalites-du-portail), [AMMC tender notice](https://www.ammc.ma/sites/default/files/Avis%20FR_AOO-010-2026-DTDOD.pdf)
