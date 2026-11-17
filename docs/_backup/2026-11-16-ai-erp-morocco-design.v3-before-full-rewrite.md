# AI-native ERP for Moroccan SMEs — Design (v1)

*Date: 2026-11-16 · Status: draft for Ali's approval · Working name: TBD*

Legend: **[Ali]** = decided by Ali in conversation. **[Call]** = proposal by Claude, open to change. **[Verify]** = must be confirmed from an official source before building.

---

## 1. Intent — why this exists

Small and medium manufacturers in Morocco run on paper, Excel, or Odoo. **[Ali]**

The core pain **[Ali]**: when a workshop makes something (example: a chair), nobody records *how* it was made. Next time, they work it all out again from zero. The know-how lives in people's heads.

Consequences (Claude's reading, not contested by Ali): prices are guessed, materials are over-bought or run out, the shop depends on one master worker, and the same mistakes come back.

The product is an **ERP built around AI from the start**: the AI does the typing nobody in the shop will do, and turns what happens on the shop floor into cost, process and time knowledge.

**Two customer types in v1 [Ali]:**
- **Manufacturers** (workshops, small factories) — differentiator: the production memory (§6.1).
- **Wholesalers / distributors** (sell to shops, épiciers, other businesses) — differentiator: the AI turns messy incoming orders (handwritten bons, WhatsApp photos/messages, rep phone orders) into clean sales orders, and keeps credit and stock under control (§6.10).

Both share one core: stock, buying, sales & invoicing, pre-accounting, bank matching, accountant export, HR & payroll. A company switches the manufacturing and/or distribution features on; one company can use both. **[Call]**

**What success looks like** **[Call]**: a pilot workshop uses it daily for at least 8 weeks; after 3 recorded builds of a product, the cost estimate lands within ±15% of the real cost; the office person stops keeping a parallel Excel.

## 2. Users

| User | Reads? | Device | Role |
|---|---|---|---|
| **Worker** (atelier) | No **[Ali]** | Android phone (own or shared shop phone) **[Call]** | Taps photo buttons to start/finish steps, photographs materials used. No text, no speech. |
| **Office person** | Yes, French **[Ali]** | Computer (web browser) **[Call]** | Sets up products, steps, workers, prices. Confirms or corrects every AI proposal. Runs buying, sales, pre-accounting, payroll. |
| **Owner** | Yes **[Call]** | Phone (+ web) | Sees cost, margin, time; gets a quote fast; asks questions in French. |
| **Outside accountant** (fiduciaire) | Yes | Not a user in v1 | Receives a monthly export. **[Ali: shops do pre-accounting in-house, accountant is outside]** |
| **Sales rep** (distributor) | Assume limited — must work with pictures + numbers **[Call]** | Phone, offline | Takes orders at customer shops from a product-photo catalogue; sees customer's balance as a colour (green/orange/red). |
| **Delivery driver** (distributor) | Assume no **[Call]** | Phone, offline | Sees the round as shop-front photos + map; marks delivered / returned; records cash or cheque collected (photo of cheque). |
| **Warehouse worker** (distributor) | No | Phone | Picks orders from photo lists; photographs incoming goods. |

## 3. Goals, non-goals, anti-goals

**Goals (v1 scope, all [Ali])**
1. Production memory (record how things are made → estimate cost, process, time for the next order)
2. Stock
3. Buying
4. Sales & invoicing
5. Pre-accounting
6. Bank statement import + photo-invoice matching to bank lines
7. Accountant export
8. HR & payroll
9. Distribution features: customer price lists, credit limits, rep order-taking, AI order capture (photo/WhatsApp), delivery rounds, driver cash collection, returns, batch & expiry tracking **[Ali: distributors in v1]**

**Non-goals for v1**
- Full general-ledger accounting / tax returns (accountant does it) **[Ali]**
- Agriculture (same engine reused later: a *season* on a *plot* instead of an *order*) **[Call]**
- Arabic UI (French first, Arabic later; build RTL-ready) **[Call, matches Ali's usual rule]**
- Darija voice input (current models too unreliable in noisy workshops — see §5) **[Call]**
- Live bank connection (not possible in Morocco today — see §5)
- Multi-currency, multi-company groups **[Call]**
- Route optimisation (rounds are ordered by hand in v1) **[Call]**
- Direct WhatsApp Business API integration (v1: office uploads screenshots/photos or pastes text) **[Call — avoids Meta approval and per-message cost in v1]**
- Pricing / business model of the product itself (separate discussion)

**Anti-goals — failure even if it "works"**
- A worker has to read or type anything.
- The AI writes a number into the books without a human confirming it.
- An invoice that isn't legally valid in Morocco, or a payslip with a wrong rate.
- It becomes "Odoo with a chatbot": many screens, many forms, same typing burden.
- It stops working when the workshop Wi-Fi drops.

## 4. Approaches considered

| | Approach | Trade-off | Decision |
|---|---|---|---|
| A | Build on Odoo Community + add-ons | Fastest to a complete feature set; but it's the product customers already find heavy, its data model is built for typing, upgrades break add-ons | Rejected |
| **B** | **Own system from scratch, designed around photos, taps, AI** | Slowest; stock/invoicing/payroll built from zero. But the differentiator (worker capture, AI doing the data entry, production memory) is native, and offline/simple UX is possible | **Chosen [Ali]** |
| C | Own front-end + AI on top of ERPNext as engine | Proven back-end ledgers; but two systems to sync, weak Moroccan localization anyway | Rejected |

Slowness of B is handled by **phasing** (§9) so a pilot shop pays before everything is done. **[Ali agreed with B + phases]**

## 5. Constraints (researched 2026-11-16)

1. **Workers can't read; AI doesn't understand Darija well.** **[Ali]** Open Darija speech models self-report ~18–37% word error on hard test sets; their own cards warn they're untested on workshop noise and Darija/French mixing. → Worker capture is **pictures + taps + photos only**.
2. **No open banking in Morocco yet.** Bank Al-Maghrib is still drafting the framework (work started 2023, still in progress in its July 2026 report). → v1 imports statements by **file or photo**. Design the import as a pluggable "statement source" so a live bank feed can be added later.
3. **Mandatory e-invoicing is coming** (CGI art. 145-IX). Reported model: structured **UBL** file, electronically signed, validated in real time by a DGI platform; possibly via private operators. Timeline is **not officially settled** — sources cite a decree still pending, and some claim large companies Jan 2026 / medium July 2026. **[Verify]** against the published decree / DGI. → Invoice data model must hold everything needed for UBL from day one (seller/buyer ICE, lines, TVA breakdown, sequential numbering, status from tax platform), even if v1 only prints PDFs.
4. **Payroll must be exact; rates change yearly.** Blog sources (not official) give: employee CNSS 4.48% capped at 6,000 MAD/month, AMO 2.26% uncapped, employer total ~21.09%; IR scale from Loi de Finances 2025 (0% up to 40,000 MAD/year, then 10/20/30/34/37%); SMIG figures conflict. **[Verify]** every rate on cnss.ma, the Loi de Finances 2026 / DGI, and the SMIG decree. → All rates live in **dated rate tables** editable by an admin, never in code.
5. **Data protection — Law 09-08 / CNDP.** Hosting personal data (employee CIN, salaries, customer data) on servers outside Morocco counts as an international transfer: needs an adequate country or CNDP authorization, and processing must be notified. **[Verify]** with a lawyer before the pilot. This affects hosting choice (§7).
6. **Workshops have weak connectivity.** **[Call]** Worker app must work offline and sync later.
7. **Money:** MAD only; store amounts as integer centimes. **[Call]**
8. **Moroccan payment habits:** cash, cheque, transfer, **LCN / effets** with due dates; salary advances are common. **[Call, from domain knowledge]**

## 6. How it works — the parts decided

### 6.1 Production memory (the heart)

**Setup (office person, once per product):**
- Create a product (e.g. "Beech dining chair") and its steps (Cut, Sand, Assemble, Varnish). For each step, take a **photo of the real step** — this becomes the worker's button.
- Register workers with a photo of their face (used to **attribute** taps on an enrolled shop phone — not a security login, see §7.1) and an **hourly cost entered by hand** (replaced by real payroll cost once phase 3 is live).

**On the shop floor (worker, no text):**
- Worker picks their face, then picks the job (shown as product photo + quantity as dots/number).
- Taps a step photo → **start** (sound + green). Taps again → **done** (sound + check).
- 📷 button → photograph materials taken for the job (planks, screws, varnish tin).
- If a worker forgets to stop, open steps auto-pause at shop closing time and appear in the office's "to check" list. **[Call]**

**What the AI does:**
- Reads material photos → proposes lines ("3 beech planks 2 m, 1 box screws 4×40") matched to stock items. Office person confirms/fixes. Confirmed lines move stock.
- Builds the **recipe** for the product from confirmed runs: materials per unit, steps, time per step, who did it.
- Collects **"last time" notes** (office or owner adds a lesson; AI also proposes them, e.g. "varnish ran out on day 4").

**Estimate for a new order** (computed server-side, deterministic — **AI does not calculate it** **[Call]**):
- Per unit: median of confirmed material quantities × **last purchase price** + median step times × worker hourly cost (+ optional overhead rate per hour, set by owner). Stock value and margins use CMUP; the estimate screen shows both. **[Call, per Fable review]**
- Runs flagged by the office as abnormal are excluded from medians. Leftover material goes back via a "returned to stock" photo. A worker's time on overlapping open jobs is split evenly across them. **[Call]**
- **Fallback if photo reading is weak:** worker taps the item's photo and a count (big number pad). A one-week test on real workshop photos happens **before planning** to measure accuracy. **[Call, per Fable review]**
- Shows a **range** (e.g. 10th–90th percentile) and "based on N past builds". With 1 build: shown as rough.
- Batch runs (20 chairs at once): time and materials divided by quantity.
- The AI's job is to **explain** the estimate in French and answer "why did this one cost more?" using the stored data.

### 6.2 Stock
- Items (raw materials, finished goods), units with conversions (plank ↔ m³, box ↔ pieces).
- Movements: purchase receipt, production consumption, production output, sale delivery, manual adjustment (with reason).
- Locations: main warehouse + one location per delivery vehicle (goods on a truck are still company stock) + "damaged". **[Call]** Valuation: **weighted average cost (CMUP)** **[Call]**.
- Optional per item: **batch number + expiry date**; FEFO (first expiring, first out) suggestion when picking. **[Call]**
- Low-stock alert per item; AI reorder suggestion based on sales speed and supplier lead time (proposal only).

### 6.3 Buying
- Suppliers (with ICE), purchase order, receipt (bon de réception), supplier invoice.
- **Photo of supplier invoice / delivery note → AI fills the document** → office confirms. Printed French documents read well by vision models.
- Last purchase price feeds stock cost and estimates.

### 6.4 Sales & invoicing
- Customers (with ICE when a company), **quote (devis) generated from the estimate** + owner's margin, order, delivery note (BL), invoice, credit note.
- Gap-free sequential numbering per document type and year. Posted invoices are immutable; corrections only via credit note.
- TVA rates from a config table. Legal mentions on invoices (ICE, IF, RC, patente, CNSS, etc.) **[Verify list]**.
- Data model UBL-ready (§5.3). PDF output in v1; e-invoice submission added when DGI rules are final.

### 6.5 Pre-accounting
- Payments in/out: cash, cheque, transfer, LCN/effet (with due date and status: received, deposited, cleared, rejected).
- Expenses with photo receipts.
- Who owes us / who we owe, with aging.
- Cash register (caisse) balance.
- Monthly TVA summary (sales TVA vs. deductible TVA). TVA regime (encaissement vs. débit) set per company **[Verify which applies by default]**.

### 6.6 Bank statement import + matching
- Office drops a statement **PDF/Excel** from e-banking, or photographs a paper one. AI extracts lines (date, label, amount, cheque number).
- **Safety check:** opening balance + sum of lines must equal closing balance; otherwise the import is flagged, not accepted. **[Call]**
- Auto-match each bank line to invoices/payments by amount, date window, counterparty name, cheque/LCN number. One click to confirm.
- Unmatched lines → "4,500 MAD paid on 12 Nov — no invoice. Snap it?" → photo → AI reads → creates the purchase/expense → matched.
- Built behind a "statement source" interface so a live bank feed slots in later.

### 6.7 Accountant export
- Monthly export of sales, purchases, payments, bank, payroll entries, with Moroccan chart of accounts (CGNC) account mapping set per company.
- File format depends on what fiduciaires use **[Open — see §10]**. Start with a clean CSV/Excel journal + PDF copies of documents.

### 6.8 HR & payroll
- Employee file: contract type, CIN, CNSS number, hire date, pay type, rate, payment method.
- **Attendance comes from shop-floor taps**, plus leave/absence entered by office.
- Pay types: monthly, daily, **per piece** (pieces from production runs).
- Advances on salary, deducted from the next payslip.
- Gross → net engine (CNSS, AMO, IR, deductions) using **dated rate tables** (§5.4). Payslip PDF.
- Monthly CNSS declaration file (Damancom) and IR declaration data **[Verify exact formats with CNSS/DGI — do not invent]**.
- Real wage cost per hour feeds the production estimate.
- Recommend the outside accountant checks the first 2–3 payroll months of each pilot.

### 6.9 Owner assistant (AI)
- Owner asks in French: "why did the last chairs cost more?", "who owes me money?", "what should I reorder?"
- AI answers by calling a **fixed set of parameterised read-only queries**, run under the owner's own permissions (RLS); it cannot change records. Text read from documents and WhatsApp is treated as data, never as instructions. Every number in an answer links to its source.

### 6.10 Distribution features (wholesalers / distributors)

**Order capture — where the AI does the typing:**
- Office uploads a **photo of a handwritten order**, a **WhatsApp screenshot**, or pastes WhatsApp text. AI reads it → proposes a sales order (customer, products matched to the catalogue — including local nicknames shops use — quantities). Office confirms/fixes; corrections teach the product-name matching. **[Call]**
- Sales reps take orders on their phone from a **photo catalogue** (big product photos, tap + / −). Works offline, syncs later.

**Prices & credit:**
- Price lists per customer group, plus per-customer exceptions; quantity breaks. **[Call]**
- **Credit limit** per customer + max days overdue. An order that exceeds it is blocked for rep/driver; owner can override. Rep sees the customer as green / orange / red.
- AI flags customers whose paying behaviour is getting worse (proposal only).

**Delivery rounds:**
- Office groups confirmed orders into a round for a vehicle + driver, in a hand-set order. Loading moves stock warehouse → vehicle.
- Driver app: shop-front photo + map pin per stop; per order: **delivered / partly delivered / refused**; photo of signed BL.
- **Collection at the door:** cash (numeric keypad), cheque or LCN (photo → AI reads amount, bank, number, due date → office confirms). End of round: **driver cash reconciliation** — expected vs. handed over, difference flagged.

**Returns:**
- From customer (damaged, expired, refused) → credit note + stock back in (or to "damaged").
- To supplier.

**Owner view for distributors:** margin per product / customer / rep, money owed by customers (by rep and by round), stock at risk of expiring.

## 7. Technical choices **[all Call — Ali handed over the how]**

- **Database & back-end:** PostgreSQL on Supabase; one database, multi-company, **Row Level Security** on every table. Business rules (stock moves, invoice posting, payroll, estimates, matching) run **server-side** (Postgres functions / Edge Functions), never only in the app.
- **Office app:** web (Next.js + TypeScript), French, RTL-ready.
- **Phone app:** one Expo / React Native app with modes by role: **Worker**, **Warehouse**, **Sales rep**, **Driver** (picture-first, offline-first with a local queue that syncs) and **Owner**.
- **AI:** a vision-capable model (default: Claude) for reading photos/PDFs and for the owner assistant. All AI output is a *proposal* stored with its source photo until a human confirms it. Log every AI call (cost, input reference, output) for audit.
- **Hosting:** must be **decided before planning** (it changes the stack: managed Supabase abroad vs. self-hosted Supabase/Postgres in Morocco). The lawyer's brief must cover: the database host, **the AI provider** (photos of invoices, cheques, CINs are sent to a model abroad), and **stored worker face photos**. **[Ali + lawyer]**
- **Tenancy & numbering:** `company_id` on every table; a membership table (one user can belong to several companies); document numbers from a locked counter row per company, document type and year. **[Call, per Fable review]**
- **Audit trail:** every change on financial and payroll records keeps who/when/what.
- **Testing:** unit tests for every calculation (estimate, CMUP, TVA, payroll, matching) with hand-checked examples; payroll tests use official worked examples once rates are verified.

## 8. Data model (core entities, for planning)

Company · User (role: owner / office / worker) · Employee · Product · Step (with photo) · Recipe version · Production run · Step event (start/stop, worker, time) · Material usage (photo, proposed lines, confirmed lines) · Lesson note · Item · Unit conversion · Stock movement · Supplier · Customer · Purchase order / Receipt / Supplier invoice · Quote / Sales order / Delivery note / Invoice / Credit note · Payment (method, LCN/cheque fields) · Expense · Bank statement · Bank line · Match · Rate table (TVA, CNSS, AMO, IR, SMIG; with valid-from date) · Payslip · Leave · Advance · AI proposal (source, output, status, confirmed by) · Location (warehouse / vehicle / damaged) · Batch (number, expiry) · Price list / price rule · Customer credit terms · Product alias (local names for matching) · Delivery round · Round stop · Cash handover · Return.

## 9. Phases

| Phase | Contents | Done when |
|---|---|---|
| **1** | Shared core (stock, buying, sales/invoicing, owner view) + **production memory** + **distributor order side** (price lists, credit limits, AI order capture, rep photo catalogue) | A pilot workshop records real builds for 4 weeks, and a pilot distributor enters all its orders through the system for 4 weeks; both issue real invoices from it |
| **2** | **Distributor field side** (delivery rounds, driver app, cash collection, returns, batch/expiry) + pre-accounting + bank import & matching + accountant export | Pilot distributor runs every round through the driver app for 2 weeks with cash reconciled daily; pilots' accountant accepts one full month's export without re-keying |
| **3** | HR + payroll | Pilots run payroll in parallel with their current method for 2 months with matching results |

Note **[Call]**: adding distributors to v1 roughly adds a third to the v1 work. Phase 1 needs **two pilots** (one workshop, one distributor).

Agriculture, Arabic UI, e-invoice submission and live bank feeds come after phase 3 (e-invoicing may need to move earlier depending on the DGI decree).

## 10. Open items

**For Ali**
- Is there a first pilot workshop (what does it make?) and a first pilot distributor (what does it sell — food, building materials, …?). Shapes setup flow, batch/expiry needs and test data.
- Hosting/legal: willing to pay for a CNDP/legal check before the pilot?
- Product name.

**Research before building ([Verify])**
- E-invoicing decree: dates, thresholds, UBL spec, platform API.
- Official 2026 CNSS / AMO / IR / SMIG figures and declaration file formats.
- Mandatory invoice mentions.
- Which software Moroccan fiduciaires use, to pick the export format.

**Left to the builder**
- Exact screen layouts (French office UI, picture-only worker UI) within the anti-goals above.
- Offline sync mechanism for the worker app.
- Statement parsing approach per bank (start with the 3–4 biggest Moroccan banks' PDF formats).
- Estimate statistics details (percentiles, outlier handling).

## Sources (2026-11-16)

- Darija speech: [VoxaPlus](https://huggingface.co/Nmaghura/VoxaPlus), [MoulSot v0.3](https://huggingface.co/01Yassine/moulsot.v0.3), [wav2vec2 Darija](https://huggingface.co/amineouaki/wav2vec2-darija-combined)
- Open banking: [Morocco World News](https://www.moroccoworldnews.com/2026/07/326932/bank-al-maghrib-bets-on-fintechs-to-accelerate-digital-payments/), [Boursenews](https://boursenews.ma/article/marches/open-banking-maroc-bam-balise-le-terrain), [Fiskil](https://www.fiskil.com/open-finance-tracker/morocco)
- E-invoicing: [Upsilon](https://upsilon-consulting.com/facturation-electronique-maroc-2026/), [Inyad](https://inyad.com/blog/calendrier-facture-electronique-maroc-2026-2028), [Le360](https://fr.le360.ma/economie/facturation-electronique-le-detail-du-calendrier-de-mise-en-place_2EQSNG2DTVB6PGBBHQ6OCFT6CY/), [Sage](https://www.sage.com/fr-ma/blog/e-facture-une-revolution-win-win/)
- Payroll (non-official): [Upsilon CNSS 2026](https://upsilon-consulting.com/cotisations-cnss-maroc-2026/), [Humantal IR 2026](https://humantal.ma/blog/bareme-ir-2026-maroc)
- Data law: [Upsilon transfer](https://upsilon-consulting.com/transfert-international-donnees-personnelles-maroc/), [CNDP procedure 2025](https://www.cndp.ma/wp-content/uploads/2025/07/CNDP_Procedure-de-Notification-des-traitements_20250724.pdf)
