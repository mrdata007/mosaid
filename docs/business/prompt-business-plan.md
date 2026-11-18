# Prompt — business plan + financial model for Mosaid

Copy everything below the line into a new Claude conversation (claude.ai or Claude Code). Attach the files listed in "Inputs I am giving you" if you have them.

---

You are a senior startup CFO and strategy consultant who knows the Moroccan SME market, SaaS economics and Moroccan public procurement. Write a **business plan** and build a **financial model** for my company, **Mosaid**.

## What Mosaid is

- An AI-native ERP (sales, purchasing, stock, invoicing, accounting, manufacturing, projects, CRM, document drive, Moroccan public procurement "marchés publics") for **Moroccan SMEs**, starting with **workshops** (carpentry, metal, small manufacturing) and **companies that bid on public contracts**.
- Built for people who **cannot read**: pictures, status shapes, spoken Darija, face + PIN login. A literate "Checker" (office person or accountant) confirms text and legal fields.
- Web app first, then phones (Android first). Looks and works like Odoo, which many owners already know, but simpler and made for Morocco: DH, ICE / IF / RC / Patente / CNSS on invoices, traites, Moroccan VAT rates, cautions and décomptes for marchés publics.
- **WhatsApp inbox:** staff send a photo of a supplier invoice, delivery slip, payment proof or an order on WhatsApp; AI reads it and files a draft in the ERP for a person to confirm.
- **Pricing model (to be set by the plan):** 30-day free trial, then 30 days read-only, then locked (data kept). Subscription per company, plans to be designed by you. Activation by hand at first; no online payment yet.
- **Stage:** product being built; pilot with a few workshops and public-contract companies planned; no revenue yet. Founder: one person, building with AI agents.

## Inputs I am giving you (use them; ask for anything missing)

- [ ] Hosting quote (Moroccan VPS or European VPS) — monthly cost
- [ ] Domain cost (mosaid.ma ≈ 119 DH/year)
- [ ] AI cost per document read (from our test) and per month per company
- [ ] WhatsApp Business messaging cost (Meta rate card for Morocco)
- [ ] My salary needs and any hires I plan
- [ ] Number of pilot companies and their size
- [ ] Any competitor prices I already know

## What I want

### 1. Business plan (in French, clear, 15–25 pages)

1. Executive summary (1 page).
2. Problem and customer: Moroccan SMEs, how they work today (paper, Excel, accountant, WhatsApp), why existing ERPs fail them (language, literacy, price, complexity).
3. Market sizing for Morocco — TAM / SAM / SOM — **with sources** (HCP, Bank Al-Maghrib, OMPIC, CNSS, Ministry of Industry, marchespublics.gov.ma statistics, World Bank). Show the maths. Then a short note on later markets (Algeria, Tunisia, francophone West Africa).
4. Solution and product, what makes it different, roadmap (web → phones → WhatsApp → marchés publics → more apps).
5. Competition: Odoo, Sage, local Moroccan ERPs and accounting software, Excel + accountant. Table with their **public** prices (cite source and date) and where Mosaid wins or loses.
6. Business model and pricing: propose 3 plans (name, what's included, price in DH HT per month and per year), the trial, add-ons (extra users, AI documents beyond a quota, WhatsApp, storage, marchés publics module), setup / onboarding fees. Justify against willingness to pay of Moroccan SMEs.
7. Go-to-market: pilot, accountants as resellers (fiduciaires), trade associations, chambers of commerce, WhatsApp / Facebook, field sales, partnerships; sales cycle and cost per acquired customer.
8. Operations: hosting, support in Darija, onboarding, the Checker role, data protection (law 09-08, CNDP declaration, data hosted in Morocco or abroad).
9. Team and hiring plan.
10. Legal and tax set-up in Morocco (company form, VAT, auto-entrepreneur vs SARL, invoicing rules), risks and how to reduce them.
11. Funding need, use of funds, milestones; Moroccan funding options (Innov Invest / Tamwilcom, CCG, Maroc PME, incubators such as Technopark, accelerators, angel networks) — check what still exists today.

### 2. Financial model (Excel, 5 years, monthly for year 1–2, then yearly)

Rules:
- **Live formulas everywhere, never typed-in results.** One **Hypotheses** sheet holds every input in blue cells with a note on its source; every other sheet calculates from it.
- Currency DH, amounts HT; show VAT separately where it matters for cash.
- Three scenarios (prudent / central / ambitious) switchable from one cell.

Sheets:
1. Hypotheses (pricing, plan mix, trial → paid conversion, churn, customers acquired per month by channel, CAC per channel, support hours per customer, AI cost per document × documents per customer, WhatsApp cost per message, hosting cost per customer and fixed, payment collection delay, salaries and hiring dates, CNSS and IR on salaries, IS rate, VAT rate, depreciation).
2. Customers (new, trial, converted, churned, active, by plan).
3. Revenue (MRR, ARR, setup fees, add-ons).
4. Costs (variable per customer, fixed, staff with Moroccan payroll charges).
5. P&L (CPC format familiar to Moroccan accountants), cash-flow, balance sheet summary.
6. Unit economics: ARPA, gross margin, CAC, payback months, LTV, LTV/CAC, break-even month, burn and runway.
7. Funding: amount needed for 18–24 months of runway in each scenario.
8. Sensitivity: what moves break-even most (price, conversion, churn, CAC, AI cost).
9. Dashboard: 6–8 key charts and numbers on one page.

### 3. How to work

- **Never invent a number.** Every market figure and competitor price has a source and a date; anything you can't verify goes on the Hypotheses sheet marked "hypothèse — à valider" with your reasoning.
- Before writing, **ask me up to 10 questions** about anything that changes the numbers a lot. Then write.
- Use plain French, short sentences; explain any finance term the first time it appears.
- At the end give me: the 5 assumptions that matter most, what to test in the pilot to confirm them, and what a Moroccan accountant should check.

Deliver: `Mosaid-business-plan.docx` and `Mosaid-modele-financier.xlsx`.
