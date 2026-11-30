# Mosaid: pricing tiers, feature gates and usage limits (analysis)

Written 2026-11-30 by the financial-analyst agent. Read-only on the code. Source of truth: `origin/main` at `508f38af` (2026-11-30). No web access was used: outside prices come from `docs/business/modele-economique-decisions-2026-11-21.md` (working tree, "the 21-Nov doc") or are marked **ASSUMPTION**.

All prices are **MAD (DH) HT per month** unless said otherwise.
**FX used: 1 USD = 9.796 DH, 1 EUR = 10.892 DH** (Bank Al-Maghrib, 11 Nov 2026, as cited in the 21-Nov doc, section "Comment lire les chiffres"). Not re-checked.

---

## 0. Short answer

1. **Keep the three published plans and prices.** Atelier 249, Pro 499, Marchés 899 DH HT/month, yearly = 10 months paid. They are already in the code (`db/migrations/0420_pricing_plans.sql`) and on the site (`landing/tarifs.html`). At normal use they give **79-82 % gross margin today** (AI chat off) and **76 % blended** with the chat on. The numbers do not argue for a change before pilots.
2. **Fix three things in the code before selling AI quotas:**
   - Atelier's AI cap (4 USD) cannot always deliver its 100 documents (about 98.6 documents at a 10 % backup rate). Raise it to **5 USD**.
   - One AI budget per company is shared by document reading, Mosaid IA text chat, voice and tender AI. The chat can eat the document quota. **Split the budget per feature** before `TEXT_CHAT` is switched on for anyone.
   - Extra document packs are added by hand with no link to an invoice. **Link each pack to a bill.**
3. **Add two new limits per plan:** Mosaid IA questions per month (30 / 100 / 150) and storage (1 / 3 / 5 GB). Both are cheap to enforce in existing functions.
4. **No 4th paid plan now.** Add a free read-only login for the company's accountant (not counted against the cap), the existing 20 % partner commission, and a "société supplémentaire −20 %" rule for groups. Above 25 logins: "sur devis".
5. **Break-even (base mix 40 % Atelier, 40 % Pro, 20 % Marchés): 16 paying companies without staff, 31 with one support agent.**

---

## 1. Fill in your real numbers (replace these first)

Each line drives the tables below. Change the value, then redo the arithmetic in sections 3 and 5 (the formulas are shown there).

| # | Item | Value used here | Type | Where it comes from | Your real number |
|---|---|---:|---|---|---|
| R1 | Live server (Hetzner CPX32) + IPv4 + backup option + storage box + domain | 521 DH/month | ASSUMPTION (secondary sources) | 21-Nov doc, A4 "Socle" line 1 | |
| R2 | Dedicated CI server (Ryzen 5 3600, 64 GB, 2×512 GB NVMe) | 50 EUR = 545 DH/month | ASSUMPTION (list price of this Hetzner class, from memory) | none | |
| R3 | Older cloud CI server (4 vCPU / 8 GB) | 35.49 EUR = 387 DH/month | ASSUMPTION (same class and price as the live server in the 21-Nov doc) | 21-Nov doc, A1 line 1 | |
| R4 | Claude Max subscription | 200 USD = 1,959 DH | Doc (tier 100 or 200 not confirmed) | 21-Nov doc, A4 | |
| R5 | Gemini subscription | 990 DH | Set by Ali | 21-Nov doc, A4 | |
| R6 | API spend for development and tests (Anthropic + Gemini) | 30 USD = 294 DH | ASSUMPTION (central) | 21-Nov doc, A1 line 31 | |
| R7 | Accountant, RC pro, bank, contact@ mailbox | 700 + 333 + 50 + 149 DH | ASSUMPTION (central) | 21-Nov doc, A4 | |
| R8 | Tender notice reader (platform, not per company) | 15 USD = 147 DH/month max | Code cap | `0696_notice_reader.sql` (CHECK 15 USD/month, 1 USD/day) | |
| R9 | One support agent (when hired) | 5,450 DH/month | ASSUMPTION | 21-Nov doc, A3 | |
| R10 | Payment fee on what customers pay | 2.5 % | ASSUMPTION (brief; bank transfer is likely lower) | brief | |
| R11 | Companies per live server | 30 (hosting share 17.4 DH) | ASSUMPTION, never load-tested | 21-Nov doc used 40 | |
| R12 | Cost of one AI document read | 0.0345 USD = 0.34 DH | 0.030 measured + ASSUMPTION 10 % Opus backup at 0.045 | `api/src/inbox/model-reader.ts:21` (0.030); 21-Nov doc A2 line 16 (0.045) | |
| R13 | Cost of one Mosaid IA question (text chat) | 0.042 USD = 0.41 DH | **ASSUMPTION, not measured** (10k input + 800 output tokens on `gemini-4-neon` at 3 / 15 USD per M) | price: `0219_inbox_reader_gemini.sql:35`; model: `contract/src/ops/text-chat.ts:8` | |
| R14 | Cost of one tender reading + advice | 0.10 + 0.02 USD | 0.10 measured; 0.02 ASSUMPTION | STATUS.md 2026-11-19 (two paid Haiku runs) | |
| R15 | Voice minute (Parler à Mosaid IA) | 0.03 USD | Measured (round 3) | STATUS.md (voice round 3, "$0.03/min") | |
| R16 | E-mail cost (paid Brevo plan) | 0.012 DH per e-mail | ASSUMPTION (≈ 25 USD for 20,000) | none | |
| R17 | Setup work by Mosaid (paid setup, 1,500 DH) | 8 hours | ASSUMPTION | none | |
| R18 | Usage per company (documents, questions, e-mails) | see section 3.3 | ASSUMPTION | no paying customer yet | |

---

## 2. What is in the code today (audit)

### 2.1 Modules

"Sellable" = on `main`, switched on, not marked pilot. "Built, off" = on `main` but off by default or a pilot. "Roadmap" = not on `main` or foundations only: never sell it as existing.

| Module | State | Evidence (migrations / code) | Plan gate today |
|---|---|---|---|
| Sales: quotes, orders, deliveries, invoices, credit notes, payments, discounts and approvals | Sellable | 0028, 0029, 0033, 0049-0059, 0716-0717, 0860 | All plans |
| Customer statements, overdue lists | Sellable | 0560, 0900 | All plans |
| Purchases: orders, receipts, supplier bills, supplier returns | Sellable | 0025, 0026, 0099, 0592, 0593 | All plans |
| Stock: items, stores, moves, counts, transfers, lots and expiry (FEFO), average cost | Sellable | 0006, 0590-0594, 0665, 0745-0756 | All plans |
| VAT: rates 2026, VAT summary, exemptions, per-rate rounding | Sellable | 0016, 0034, 0601, 0650-0654, 0735-0737 | All plans |
| CGI 2026 withholding (RAS), VAT filing data, Simpl-TVA relevé checks | Built (several `[Verify]` notes for the accountant) | 0322, 0325-0332, 0311:399-411 | All plans |
| UBL 2.1 e-invoice export | Built | 0542, 0718, `api/src/einvoice/`, wired in `api/src/server.ts` | All plans |
| Bank accounts, statement import, matching | Built | 0262-0270 | All plans |
| Double-entry ledger (CGNC chart, posting, periods, reports) | Built, activation per company; **not to be sold until an accountant validates it** (21-Nov doc decision 15) | 0300-0332, 0307 | **Not gated** (all plans) |
| Contacts, Drive documents, chatter | Sellable | 0045, 0064, 0101 | All plans (Pro/Marchés record types gated) |
| Excel / CSV / Odoo import | Sellable | 0042, 0195, 0570-0573 | All plans (some targets Pro/Marchés) |
| Roles and rights (RBAC), PIN, face login, lockout, recovery by e-mail | Sellable | 0012-0014, 0041, 0155-0157, 0221 | All plans |
| Read-only accountant role | Sellable | 0771 | All plans (counts as a login) |
| Several companies per user | Sellable (each company has its own plan) | memberships (0002), plan per company (0420) | Per company |
| PWA install on phone | Built | 0790-0792 | All plans |
| Manufacturing, shop-floor screen | Sellable | 0007, 0150, 0680-0682 | **Pro+** |
| Construction sites, site stock, timekeeping | Sellable (also behind the construction pack switch 0175) | 0079, 0080, 0104, 0105, 0175 | **Pro+** |
| Wholesale: price lists, credit limits and holds, sales reps, returns, cheque / LCN portfolio | Sellable | 0089, 0165-0169, 0186 | **Pro+** |
| CRM, projects and timesheets | Sellable | 0145, 0066, 0009 | **Pro+** |
| Public tenders, guarantees, contracts, attachements, décomptes | Sellable | 0068, 0103, 0130-0135, 0185 | **Marchés** |
| Tender AI reading and advice (Claude Haiku) | Built, pilot | 0140, 0141, `api/src/ai/tender-read.ts` | **Marchés** |
| Tender recommendations and notice reader (platform AI) | Built, pilot; reader switched off | 0180-0184, 0696-0700 | **Marchés** |
| AI document reader (inbox: Gemini, Opus backup) | Built, **off by default** (`INBOX_READER=off`) | 0115, 0200, 0219, `api/src/config.ts:49` | All plans, quota per plan (0422) |
| Mosaid IA text chat | Built, **off** (`TEXT_CHAT=off`) | 0850, `api/src/text-chat/` | **Not gated** |
| Voice chat (Gemini Live) | Built, **off** (`VOICE_CHAT=off`), waits for Darija tests | 0225, 0226, 0501-0503 | **Not gated** |
| MCP connector (Claude / ChatGPT read your figures, draft quotes) | Built, switched on per company | 0098, 0112, 0160, 0161, 0904 | Not gated |
| Finance agent V1 (weekly letters, nightly alerts) | Built, **off**; no model, templates only | 0706-0710, `api/src/finance/worker.ts:2` | Not gated |
| Automatic e-mails to customers | Built | 0201-0204, `api/src/mail/run.ts` | Not gated |
| **Payroll** | **Roadmap** (permissions and legal parameters only) | 0950, 0951, `contract/src/ops/payroll.ts` | — |
| **Cheque / LCN / transfer printing** | **Roadmap** (amount in words and RIB only) | 0990, spec `docs/superpowers/specs/2026-11-30-cheque-lcn-transfer-printing.md` | — |
| WhatsApp, online card payment, iPhone app | Roadmap | 21-Nov doc, section D | — |

### 2.2 Plans already in the code

- **Plan tiers exist.** `public.plan_tiers` (0420) holds `atelier` / `pro` / `marches` with price, yearly price, `max_logins` (5 / 12 / 25), `monthly_ai_docs` (100 / 300 / 600), `monthly_ai_budget_micro_usd` (4 / 12 / 24 USD), pack size 100 docs and pack budget 4 USD.
- `companies.plan_tier` (0420). Default for **new** companies: `pro`. All companies existing at deploy were set to `marches` (0424).
- **Module gates:** `contract/src/ops/plan.ts` (`PRO_PLAN_PREFIXES`, `MARCHES_PLAN_PREFIXES`, `requiredPlanForOp`) checked in `api/src/executor.ts:249-262` (403 `plan_module_locked`). Same rule in SQL: `app.plan_excluded_codes` (0420) and `app._require_plan_record_write` (0455). Locked modules stay readable (`app.plan_legacy_modules`, 0424).
- **Login cap:** `app.create_member` (latest 0772) and `app.set_member_active` (0421). Shared shop accounts are **not counted** (`app._plan_active_logins`, 0420) and have no cap (`app.create_shop_account`, 0039).
- **AI document quota:** `intake.read_reserve` (0422).
- **AI budget (USD, hard stop):** `app._ai_limit` (0422) = override row in `ai_budgets` if any, else the plan budget, plus packs. `app._ai_budget_reserve` (0140) refuses a call if spent + calls in flight + the worst case of the next call > limit.
- **Packs:** `app.admin_add_ai_doc_pack` (0420), staff only, 1-100 packs per call. No invoice reference.
- **Trial:** 30 days full, 30 days read-only, then blocked (0060, `contract/src/ops/plan.ts`). Paid AI calls refused when access is not `full` (0850 `text_chat_begin`, 0225).
- **Staff view:** plan, logins, AI documents, storage per company (`staff.companies_list`, 0423).

### 2.3 Every variable-cost surface

| Surface | Model / provider | Unit cost | Cap in code today | File |
|---|---|---|---|---|
| AI document read | `gemini-4-neon` (3 / 15 USD per M tokens), backup `claude-opus-5-5` (4 / 20) | 0.030 USD measured; 0.045 on Opus | Plan doc quota + plan USD budget. Worst case reserved per read: **0.60 USD** (Gemini: 120k in + 16k out) | `api/src/inbox/model-reader.ts:20-22`, 0219, 0422 |
| Mosaid IA text chat | `gemini-4-neon` | **not measured** (ASSUMPTION 0.042 USD per question); worst case **0.42 USD** per question | 12 per user per minute, **300 per company per day** (`api/src/text-chat/routes.ts:44`); then only the shared USD budget | 0850, `contract/src/ops/text-chat.ts:8` |
| Voice chat | `gemini-3.8-live` | 0.03 USD/min measured | 5 min per talk, 20 min/day, 60 min/month per company, 20 live talks for the whole server (`api/src/config.ts:132-135`) + budget | 0225 |
| Tender reading / advice | `claude-haiku-5-5` | ≈ 0.10 USD per reading | Budget only | 0140, 0141 |
| Tender notice reader | Haiku (default) | — | **Platform cap 1 USD/day, 15 USD/month** (CHECK) | 0696 |
| Names spoken by voice | ElevenLabs | per character | Per company cap (2 USD per 21-Nov doc) | 0111, `api/src/voice/provider.ts:41` |
| MCP connector | The customer's own Claude / ChatGPT pays the model | server CPU only | 60/min and 2,000/day per connection, 10,000/day per company; drafts 300/day per company | `api/src/config.ts:107-116` |
| E-mails to customers | Brevo (HTTP) | ASSUMPTION 0.012 DH each on a paid plan | **200 per company per day** (0202). Brevo free plan = 300 per day **for the whole platform** (21-Nov doc, A1 line 6) | `api/src/mail/run.ts:158` |
| Files and Drive | Server disk + backup box | small | **1 GB per company, same for all plans** (0064 `company_storage.quota_bytes`); uploads outside Drive: 500 files and 1 GB rule (0064:668) | 0064 |
| PDF, Excel, UBL, imports | In-process (pdfkit, own code) | CPU only | Rate limits per IP (`api/src/config.ts:30-32`) | — |
| Finance agent | None (templates, SQL) | 0 | — | `api/src/finance/worker.ts` |
| Backups | Storage box (rclone copy) | 3.20 EUR for 1 TB (21-Nov doc) | **Copy never pruned** (STATUS.md, purge note) | `deploy/` |
| Database growth | PostgreSQL 16, audit rows on most tables, tool-call log kept 12 months (0850 guard) | unknown | none | — |

---

## 3. Cost structure and unit economics

### 3.1 Fixed costs (paid with zero customers), DH per month

| Line | DH / month | Source |
|---|---:|---|
| Live server, IPv4, backups, storage box, domain (R1) | 521 | 21-Nov doc (central) |
| Contact mailbox (Nindohost) | 149 | 21-Nov doc |
| Claude Max (R4) | 1,959 | 21-Nov doc |
| Gemini subscription (R5) | 990 | 21-Nov doc |
| API spend for building and tests (R6) | 294 | ASSUMPTION |
| Bank 50, RC pro 333, accountant 700 (R7) | 1,083 | ASSUMPTION (central) |
| **Subtotal = 21-Nov doc central, no WhatsApp** | **4,996** | 21-Nov doc |
| CI servers (R2 + R3), internal, not COGS | 931 | ASSUMPTION |
| Tender notice reader at its cap (R8) | 147 | `0696` CHECK |
| **F1: fixed costs, no salaries** | **6,074** | sum |
| One support agent (R9) | 5,450 | ASSUMPTION |
| **F2: F1 + one support agent** | **11,524** | sum |

The founder takes 0 DH (21-Nov doc, A3). WhatsApp is not built and is left out. Claude Max + Gemini = 2,949 DH = **49 % of F1**: the single biggest lever.

### 3.2 Unit costs

| Unit | USD | DH | Note |
|---|---:|---:|---|
| One AI document (blended, R12) | 0.0345 | 0.34 | 0.030 + 10 % × 0.045 |
| One Mosaid IA question (R13) | 0.042 | 0.41 | **Measure first** (`ai.usage_summary` rows with task `text_chat`) |
| One tender reading + advice (R14) | 0.12 | 1.18 | |
| One voice minute (R15) | 0.03 | 0.29 | Not sold yet |
| One e-mail (R16) | — | 0.012 | |
| Hosting share, light / medium (R1 ÷ 30) | — | 17.4 | |
| Hosting share, heavy (× 1.5, more files and rows) | — | 26.1 | ASSUMPTION |
| Payment fee (R10) | 2.5 % of price | | |

### 3.3 COGS per company profile (normal use)

Profiles (ASSUMPTIONS, nothing is measured at a paying customer):
- **Light (TPE, Atelier):** 60 AI documents, 15 Mosaid IA questions, 80 e-mails.
- **Medium (PME, Pro):** 180 documents, 60 questions, 250 e-mails.
- **Heavy (Marchés, AI-heavy):** 350 documents, 10 tender readings, 120 questions, 600 e-mails.

Formula: COGS = AI (USD × 9.796) + hosting share + e-mails × 0.012 + price × 2.5 %.

| Profile | Price | AI | Hosting | E-mail | Payment | **COGS** | **Gross margin** |
|---|---:|---:|---:|---:|---:|---:|---:|
| Light / Atelier, chat ON | 249 | 26.4 | 17.4 | 1.0 | 6.2 | **51.0** | **79.5 %** |
| Medium / Pro, chat ON | 499 | 85.5 | 17.4 | 3.0 | 12.5 | **118.4** | **76.3 %** |
| Heavy / Marchés, chat ON | 899 | 179.4 | 26.1 | 7.2 | 22.5 | **235.1** | **73.8 %** |
| Light / Atelier, chat OFF (today) | 249 | 20.3 | 17.4 | 1.0 | 6.2 | **44.8** | **82.0 %** |
| Medium / Pro, chat OFF (today) | 499 | 60.8 | 17.4 | 3.0 | 12.5 | **93.7** | **81.2 %** |
| Heavy / Marchés, chat OFF (today) | 899 | 130.0 | 26.1 | 7.2 | 22.5 | **185.8** | **79.3 %** |

Example (Pro, chat on): AI = (180 × 0.0345 + 60 × 0.042) = 8.73 USD × 9.796 = 85.5 DH; COGS = 85.5 + 17.4 + 3.0 + 12.5 = 118.4; margin = (499 − 118.4) ÷ 499 = 76.3 %.

**Multi-entity group** (for example 3 companies on Pro): each company is its own plan in the code, so COGS is 3 × 118.4 = 355 DH. At the proposed "−20 % from the second company" (2 × 399 + 499 = 1,297 DH), margin = (1,297 − 355) ÷ 1,297 = **72.6 %**.

**Paid setup (1,500 DH one-off):** 8 hours (R17) × 31.5 DH/hour (support agent 5,450 ÷ 173 h) = 252 DH → 83 % margin. If a freelancer does it at 1,500-2,500 DH a day (21-Nov doc, A3), one day loses money: **do not subcontract setup at this price.**

### 3.4 Worst case: a power user at every cap

The USD budget is a **hard stop** in the database (`app._ai_budget_reserve`), so the AI cost of one company can never pass its budget plus packs it paid for. That is the good news: no AI cost is truly unlimited.

| Plan | AI at cap today (current budget) | COGS | Margin | With proposed caps and budget (section 4) | COGS | Margin |
|---|---:|---:|---:|---:|---:|---:|
| Atelier | 4 USD = 39.2 DH | 66.4 | **73.3 %** | 4.71 USD (100 docs + 30 questions) | 73.3 | **70.5 %** |
| Pro | 12 USD = 117.6 DH | 157.0 | **68.5 %** | 14.55 USD (300 docs + 100 questions) | 182.0 | **63.5 %** |
| Marchés | 24 USD = 235.1 DH | 301.6 | **66.5 %** | 30.60 USD (600 docs + 150 questions + 30 tenders) | 366.3 | **59.3 %** |

"Today" columns: e-mails at 300 / 800 / 1,500 a month, hosting 17.4 / 17.4 / 26.1, fee 2.5 %. Proposed columns: the real spend at every quota; the budget (section 4.2) is a little higher only to hold one call in reserve.

Reading: the 75-80 % target holds **on the blended mix**, not for every power user. The floor stays near **60 %**, and it is bounded. Packs bought on top are profitable (below).

### 3.5 Cost risks in the code

| # | Risk | Where | What happens | Fix (recommended cap) |
|---|---|---|---|---|
| C1 | **One shared AI budget** for documents, chat, voice and tenders | `app._ai_limit` (0422), `app._ai_budget_reserve` (0140/0225/0850) | Once chat is on, an owner who chats a lot blocks document reading before the document quota is reached. The quota on the price page becomes false. | Separate sub-budgets per task class (section 6.3). |
| C2 | **Atelier budget too small for its own quota** | `plan_tiers` row `atelier` (0420) | Each read reserves a 0.60 USD worst case. (4 − 0.60) ÷ 0.0345 = **98.6 documents** before the block, below the promised 100. Pro (330) and Marchés (678) are fine. | Atelier budget 5 USD. |
| C3 | **Chat cost not measured, expensive model** | `TEXT_CHAT_MODEL = 'gemini-4-neon'` (`contract/src/ops/text-chat.ts:8`), 3 / 15 USD per M tokens | 300 questions a day per company allowed (`routes.ts:44`); worst case 0.42 USD per question. Only the budget stops it. | Monthly question quota per plan; measure; test a cheaper model (DECISIONS.md 2026-11-17: cheapest model first). |
| C4 | **Packs and budgets set by hand, no billing link** | `app.admin_add_ai_doc_pack` (0420: up to 100 packs = +400 USD per call); `app.admin_set_ai_budget` (0140: up to 1,000,000 USD); an `ai_budgets` row **overrides** the plan budget (0422) | Revenue leak (pack given, not invoiced) or cost leak (typo). | Invoice reference required; max 10 packs per call; staff list of override rows. |
| C5 | **Trial AI** | New companies default to `pro` (0420) → 12 USD of AI per trial | Up to 118 DH of AI per trial if the reader or chat is switched on. | Trial budget 2 USD. |
| C6 | **E-mail volume** | 200 e-mails per company per day (0202) vs Brevo free 300 per day for all | At about 30 active companies the free plan is not enough; sends queue. | Budget a paid Brevo plan (R16); per-plan daily cap 50 / 150 / 300. |
| C7 | **Storage and backups** | 1 GB per company for every plan (0064); backup copy never pruned (STATUS.md) | Disk and backup box grow with no tie to price. | 1 / 3 / 5 GB per plan, extra 5 GB = 49 DH; prune the remote copy. |
| C8 | **Server capacity unknown** | — | Companies per server never measured; a second server is a step cost (+521 DH). | Load test before 30 companies. |
| C9 | **Shop accounts uncapped** | `app.create_shop_account` (0039) | Low cost (draft-only), but a fairness hole in the login cap. | 2 / 5 / 10 shared devices per plan. |

---

## 4. Recommended plans

### 4.1 Prices (unchanged)

| | **Atelier** | **Pro** (highlighted) | **Marchés** |
|---|---:|---:|---:|
| For whom | Shop, small workshop, trader | Manufacturer, building firm, wholesaler with reps | Company bidding on public tenders |
| Monthly, DH HT | **249** | **499** | **899** |
| Yearly, DH HT (10 months paid, −16.7 %) | **2,490** | **4,990** | **8,990** |
| Billing | Quarterly in advance, bank transfer or cheque (21-Nov doc decision 9) | same | same |

Why keep them: they are coded and published, give 79-82 % today, and there is no customer data yet to justify a change. The cut that would matter (Marchés at 999, or 500 documents instead of 600) only raises the Marchés worst case from 59 % to about 63-64 %. Decide it after 5-10 pilots, not now.

### 4.2 Limits per plan (value metrics)

Bold = new or changed. Everything else is already in `plan_tiers` (0420).

| Limit | Atelier | Pro | Marchés | Enforced today? |
|---|---:|---:|---:|---|
| Personal logins | 5 | 12 | 25 | Yes (0421 / 0772) |
| Accountant read-only login (role `comptable_lecture`) | **+1 free** | **+1 free** | **+1 free** | No: counts today |
| Shared shop devices | **2** | **5** | **10** | No cap today |
| AI documents a month | 100 | 300 | 600 | Yes (0422) |
| **Mosaid IA questions a month** (once switched on) | **30** | **100** | **150** | No: only 300/day |
| Voice minutes a month (roadmap: not sold) | **0** | **30** | **60** | Env value for all (60) |
| Tender readings | — | — | budget only | Budget |
| **Storage** | **1 GB** | **3 GB** | **5 GB** | 1 GB for all |
| Automatic e-mails a day | **50** | **150** | **300** | 200 for all |
| Sales and purchase documents (invoices, quotes, orders) | Unlimited | Unlimited | Unlimited | No limit (cost is CPU only) |
| **AI budget hard stop now, chat off (internal, never shown in USD)** | **5 USD** (was 4) | 12 USD | 24 USD | Yes (0422), Atelier value to change |
| **AI budget after the split (6.3): documents + assistant + tenders** | **4.05 + 1.68 = 5.73 USD** | **10.95 + 4.62 = 15.57 USD** | **21.30 + 6.72 + 3.84 = 31.86 USD** | No (new) |

Each part = what the quota can really spend plus one worst-case call held in reserve: documents = quota × 0.0345 + 0.60; assistant = questions × 0.042 + 0.42; tenders (Marchés) = 30 × 0.12 + 0.24 (Haiku worst case, 400k in + 16k out above 100k tokens).

### 4.3 Features per plan (only what is on `main`)

| Feature | Atelier | Pro | Marchés |
|---|:-:|:-:|:-:|
| Sales: quotes, orders, deliveries, invoices, credit notes, payments, statements, overdue lists | ✓ | ✓ | ✓ |
| Purchases: orders, receipts, supplier bills, supplier returns | ✓ | ✓ | ✓ |
| Stock: stores, moves, counts, transfers, lots and expiry (FEFO), average cost | ✓ | ✓ | ✓ |
| VAT 2026, VAT summary, withholding (RAS) | ✓ | ✓ | ✓ |
| UBL 2.1 e-invoice export, accountant export (Excel / CSV / PDF) | ✓ | ✓ | ✓ |
| Bank accounts, statement import and matching | ✓ | ✓ | ✓ |
| Contacts, Drive, inbox, Excel / CSV / Odoo import | ✓ | ✓ | ✓ |
| PIN, roles and rights, face login on shared devices, phone install (PWA) | ✓ | ✓ | ✓ |
| AI document reading (pilot, switched on per company) | ✓ | ✓ | ✓ |
| MCP connector (Claude / ChatGPT, switched on per company) | ✓ | ✓ | ✓ |
| Manufacturing, shop-floor screen | – | ✓ | ✓ |
| Construction sites, site stock, timekeeping | – | ✓ | ✓ |
| Wholesale: price lists, credit limits and holds, reps, returns, cheque / LCN portfolio | – | ✓ | ✓ |
| CRM, projects and timesheets | – | ✓ | ✓ |
| Public tenders, guarantees, contracts, attachements, décomptes, contract file and margin | – | – | ✓ |
| Tender AI reading, advice and recommendations (pilot) | – | – | ✓ |

**Built but not to be sold yet** (show as "bientôt" or nothing): Mosaid IA text chat and voice (off), finance agent (off), double-entry ledger (until an accountant signs it off; recommended for **Pro+** when sold, see 6.2).

**Roadmap, separate price later:** payroll (suggest an add-on per employee), cheque / LCN / transfer printing (suggest inside Pro, it fits wholesale), WhatsApp (99 DH add-on, already decided), online card payment, iPhone app.

### 4.4 Add-ons and other terms

| Item | Price | Cost to Mosaid | Margin | Status |
|---|---:|---:|---:|---|
| +100 AI documents | 99 DH | 100 × 0.34 = 33.8 DH | **63 %** (after 2.5 % fee) | Decided, coded (manual) |
| +100 Mosaid IA questions | 99 DH | 100 × 0.41 = 41.1 DH | **56 %** | New; only after the cost is measured |
| +5 GB storage | 49 DH | ASSUMPTION < 5 DH | > 85 % | New |
| Setup by Mosaid | 1,500 DH once | 252 DH (R17) | 83 % | Decided |
| Setup self-service | free | — | — | Decided |
| Second and later company of the same owner | −20 % on that company's plan | as one company | ≈ 73 % (group of 3 Pro) | New, billed by hand |
| More than 25 logins | sur devis | — | — | New |
| Accountant partner | 20 % of the plan for 12 months, after payment | — | — | Decided, test with 2-3 firms |
| Free trial | 30 days full, 30 read-only, then locked | AI capped at 2 USD (proposed) | — | Coded (0060) |

**Fiduciaire / multi-dossier plan: not now.** The code has the accountant role (0771) and one login in many companies, but no view across companies and no group billing. Sell it as the free accountant login plus the partner commission. Build a real multi-dossier plan only when that view exists.

---

## 5. Margins and break-even

### 5.1 Per plan: normal use vs worst-case power user (chat on, proposed caps)

| Plan | Price | Normal COGS | Normal margin | Normal contribution | Worst COGS | Worst margin | Worst contribution |
|---|---:|---:|---:|---:|---:|---:|---:|
| Atelier | 249 | 51.0 | 79.5 % | 198.0 | 73.3 | 70.5 % | 175.7 |
| Pro | 499 | 118.4 | 76.3 % | 380.6 | 182.0 | 63.5 % | 317.0 |
| Marchés | 899 | 235.1 | 73.8 % | 663.9 | 366.3 | 59.3 % | 532.7 |
| **Blended, base mix 40/40/20** | 479 avg | 114.8 avg | **76.0 %** | | | | |

### 5.2 Break-even

For break-even the server is in fixed costs, so the contribution per company leaves hosting out: contribution = price − AI − e-mail − payment fee. Normal use, chat on: **Atelier 215.4, Pro 398.0, Marchés 689.9 DH**.

| Mix (Atelier / Pro / Marchés) | Average contribution | Break-even on F1 (6,074, no salary) | Break-even on F2 (11,524, one support agent) |
|---|---:|---:|---:|
| Conservative 60 / 30 / 10 | 317.6 | 6,074 ÷ 317.6 = 19.1 → **20** | 11,524 ÷ 317.6 = 36.3 → **37** |
| **Base 40 / 40 / 20** | 383.3 | 15.8 → **16** | 30.1 → **31** |
| Aggressive 20 / 50 / 30 | 449.0 | 13.5 → **14** | 25.7 → **26** |

The brief's "about 30 paying SMEs" is the base mix **with one support agent**. Without staff, about 16.

### 5.3 Sensitivity

| Case | Contribution A / P / M | Conservative | Base | Aggressive |
|---|---|---:|---:|---:|
| Base (above) | 215.4 / 398.0 / 689.9 | 20 / 37 | 16 / 31 | 14 / 26 |
| **AI use × 2** | 188.9 / 312.5 / 510.5 | 24 / 45 | 21 / 39 | 18 / 34 |
| **30 % pay yearly** (10 months for 12) | 203.2 / 373.7 / 646.1 | 21 / 39 | 17 / 33 | 15 / 28 |

(Each cell: break-even on F1 / on F2.)

- **AI × 2** drops normal margins to Atelier 68.9 %, Pro 59.1 %, Marchés 53.9 % (before the budget cap bites; Atelier's own budget caps it at 5 USD). The chat cost (R13) is the number that moves this most. Measure it before switching chat on.
- **30 % yearly** lowers revenue by 30 % × 2/12 = 5 %, but cash comes 12 months early. Worth it while cash is short.
- **12-month target**, base mix: at 50 companies, monthly revenue 23,950 DH, contribution 19,167 DH, **+7,642 DH a month after F2**. At 100 companies: 47,900 DH revenue, **+26,809 DH a month after F2** (a second server, R1, comes off that).

---

## 6. Implementation recommendations

Everything below touches **money (budgets, packs, billing) or permissions (gates, login cap)**. Each item needs its own review before merge (Fable on money, per the agent-roles memory), on a branch, never on `main`.

### 6.1 The plan enum

Keep the existing enum. **Do not add a value.**

```
plan_tier ∈ {'atelier', 'pro', 'marches'}   -- contract/src/ops/plan.ts PLAN_TIERS; CHECK in public.plan_tiers (0420)
```

Add columns to `public.plan_tiers` (new migration, data in the table, not in code):

| Column | atelier | pro | marches |
|---|---:|---:|---:|
| `monthly_ai_budget_micro_usd` (change; step 1 sets Atelier to 5,000,000, step 4 sets the sums below) | 5,730,000 | 15,570,000 | 31,860,000 |
| `monthly_docs_budget_micro_usd` (new) | 4,050,000 | 10,950,000 | 21,300,000 |
| `monthly_assistant_budget_micro_usd` (new, text + voice) | 1,680,000 | 4,620,000 | 6,720,000 |
| `monthly_tenders_budget_micro_usd` (new) | 0 | 0 | 3,840,000 |
| `monthly_chat_questions` (new) | 30 | 100 | 150 |
| `monthly_voice_minutes` (new) | 0 | 30 | 60 |
| `storage_quota_bytes` (new) | 1 GB | 3 GB | 5 GB |
| `max_shop_accounts` (new) | 2 | 5 | 10 |
| `mail_daily_cap` (new) | 50 | 150 | 300 |
| `trial_ai_budget_micro_usd` (new, same for all) | 2,000,000 | 2,000,000 | 2,000,000 |

Docs budget = quota × 0.0345 + 0.60 reserve. Example Pro: 300 × 0.0345 + 0.60 = 10.95 USD.

### 6.2 Feature-flag matrix and how today's gates map to it

| Feature | Gate today | Recommended | Change |
|---|---|---|---|
| Core sales, purchases, stock, VAT, UBL, bank, Drive, import | none (all) | all | none |
| Manufacturing, sites, timekeeping, wholesale, CRM, projects | `PRO_PLAN_PREFIXES` + `plan_excluded_codes` + `_require_plan_record_write` | Pro+ | none |
| Tenders, contracts, tender AI | `MARCHES_PLAN_PREFIXES` + same SQL | Marchés | none |
| Ledger (manual entries, periods, close, reports) | **none** | Pro+, once sold | Add `ledger.` writes to Pro in `plan.ts` **and** `plan_excluded_codes`; automatic posting by triggers must keep running for a downgraded company. **Money.** |
| Finance agent | none (env `FINANCE_AGENT`) | Pro+ | Add `finance_` ops to Pro, keep reads in `PLAN_READ_OPS`. |
| Mosaid IA text chat | none | all plans, quota per plan | Quota in SQL (6.3). **Money.** |
| Voice chat | none | Pro+ (0 minutes on Atelier) | `voice_chat_begin` reads plan minutes. **Money.** |
| MCP connector | none | all | none |
| Construction pack switch (0175) | separate switch | keep as a switch inside Pro | none (two gates: plan and pack; keep them consistent) |

The two lists in TypeScript (`contract/src/ops/plan.ts`) and SQL (`0420 plan_excluded_codes`, `0455 _require_plan_record_write`) must change together. The 0455 comment says so already.

### 6.3 Where each quota must be enforced

| Quota | Function / file | What to change |
|---|---|---|
| AI documents | `intake.read_reserve` (0422) | Already done. Check against `monthly_docs_budget` too (C1). |
| AI budget split | `app._ai_limit` (0422), `app._ai_spent` (0140), `app._ai_budget_reserve` (0140, restated 0225, 0850) | Add a task class (`docs`, `assistant` = text + voice, `tenders`): limit and spent per class; total stays the hard stop. |
| Mosaid IA questions | `app.text_chat_begin` (0850); API limits `TEXT_TURN_LIMITS` (`api/src/text-chat/routes.ts:44`) | Count this month's `ai_usage` rows with task `text_chat` against `monthly_chat_questions`; return `limited = 'chat_quota'`. |
| Voice minutes | `app.voice_chat_begin` (0225); env `VOICE_CHAT_MONTH_MINUTES` (`api/src/config.ts:134`) | Use `least(env, plan minutes)`; the env becomes a server ceiling. |
| Logins | `app.create_member` (0772), `app.set_member_active` (0421), `app._plan_active_logins` (0420) | Leave out one active member on the `comptable_lecture` template role. **Permissions.** |
| Shop devices | `app.create_shop_account` (0039) | Same lock and count as `create_member`. |
| Storage | `company_storage.quota_bytes` (0064), upload check (0064 ≈ line 682), `app.admin_set_plan_tier` (0424) | Set the quota from the plan on every plan change (never below bytes used). |
| E-mails | `mail` settings `daily_cap` (0202), `api/src/mail/run.ts:158` | Take `least(company cap, plan cap)`. |
| Packs | `app.admin_add_ai_doc_pack` (0420), staff screens (`staff.*`, 0423) | Required invoice reference; max 10 packs per call; also a chat pack. **Money.** |
| Budget overrides | `app.admin_set_ai_budget` (0140), `ai_budgets` | Show override rows in the staff list; warn above 2 × the plan budget. |
| Trial | `app._ai_limit` | When `plan_state = 'trial'`, use `least(plan budget, trial budget)`. |
| Module gates | `requiredPlanForOp` (`contract/src/ops/plan.ts`), `api/src/executor.ts:249` | Only the ledger / finance additions in 6.2. |

### 6.4 Build order

1. **Atelier budget 4 → 5 USD** (one data migration on `plan_tiers`). Small, fixes a promise on the price page. Money review.
2. **Pack billing link and caps on staff tools** (C4). Before the first paid pack.
3. **Trial AI budget** (C5). Before the first trial with AI switched on.
4. **AI budget split per task class** (C1). Before `TEXT_CHAT` or `VOICE_CHAT` is on for any customer.
5. **Measure the chat cost** on a test company (never on the pilot's data); then **chat question quota** and the chat pack. Test a cheaper model on the same questions first.
6. **Storage and e-mail caps per plan**; paid Brevo plan; prune the backup copy.
7. **Free accountant login** and shop-device cap (permissions review).
8. Later: ledger and finance agent to Pro+ (when sold), voice minutes per plan (when voice ships), multi-company discount (billing outside the app), payroll and printing add-ons (when built).

---

## 7. Top 5 risks

1. **Chat eats the document quota.** One shared USD budget (C1), and Atelier's budget already falls short of 100 documents (C2). Fix before selling AI quotas.
2. **The chat cost is a guess on an expensive model.** `gemini-4-neon` at 3 / 15 USD per M tokens, up to 300 questions a day per company. If R13 is double, blended margin drops below 70 % and break-even rises from 31 to 39 (with support).
3. **Manual money operations.** Packs and budget overrides set by hand, without an invoice link and with very high ceilings (C4): revenue or cost can leak with no alarm.
4. **Fixed costs dominate, revenue starts late.** F1 is 6,074 DH with no salary, 49 % of it two AI subscriptions. No company gets Mosaid until R1-R6 pass (release bar, target early Feb 2027). An Atelier-heavy mix needs 37 companies to carry one support agent.
5. **Untested capacity and legal steps.** Companies per server never load-tested (C8), backups not pruned (C7), e-mail free plan too small (C6). The CNDP authorisation for hosting abroad is still open in the 21-Nov doc (decision 10). Nothing here claims CNDP compliance.

---

## 8. Assumptions Ali must replace with real numbers

R1 server bill (Hetzner invoice, IPv4 included or not) · R2 and R3 CI server bills · R4 Claude Max tier (100 or 200 USD) · R6 real API spend from both consoles · R7 accountant, RC pro, bank, mailbox quotes · R9 support salary (Agadir, Darija) · R10 real fee of a bank transfer or CMI · R11 companies per server (load test) · R12 Opus backup rate (from `ai_usage`) · **R13 real cost per Mosaid IA question** (from `ai_usage`, task `text_chat`) · R14 cost of a tender advice · R16 Brevo plan price · R17 hours per paid setup · R18 real usage per customer type (first 5-10 pilots) · plan mix (share of Atelier / Pro / Marchés) · share paying yearly · FX rate after 11 Nov 2026.

---

Done · Tested · Failed · Left · Your call

- **Done:** code audit on `origin/main` (modules, plan gates, quotas, AI costs and caps); cost model; three plans with limits; margins, break-even and sensitivity; implementation plan with file and function names.
- **Tested:** arithmetic run in a small script (scratchpad, not in the repo). No code, database or app was run. No real customer data was read.
- **Failed:** nothing.
- **Left:** every value in section 1; chat cost measurement; server load test; no web prices checked (Hetzner CI prices are from memory).
- **Your call:** keep 249 / 499 / 899 (recommended) or move Marchés to 999 after pilots; the new limits (chat questions, storage, shop devices); free accountant login; ledger in Pro+ when it is sold; −20 % for a second company.
