# Mosaid: pricing grid (decided 2026-11-21)

Decided by Ali on 2026-11-21: "Yes, go with Fable's grid". Source: Fable 5.2's verdict on `docs/business/modele-economique-decisions-2026-11-21.md`.

All prices are in **MAD, before VAT (HT)**. VAT (20 % expected) is added on the invoice. The exact rule for software sold online, and the VAT on our foreign suppliers, are to be checked with the accountant.

**Enforced by hand at first.** The product doesn't know about plans yet. Login limits, document quotas and module access per plan are set by hand (roles, the construction pack switch, the per-company AI budget). The only plan logic in the app today is the trial.

## 1. The three plans

| | **Atelier** | **Pro** | **Marchés** |
|---|---|---|---|
| **For whom** | Small shop, workshop, trader | Manufacturer, 10-person construction firm, wholesaler with sales reps | Company that bids on public tenders |
| **Price per month** | **249 DH** | **499 DH** | **899 DH** |
| **Yearly (10 months paid)** | **2,490 DH** | **4,990 DH** | **8,990 DH** |
| **Logins** | 5 | 12 | 25 |
| **AI documents a month** (supplier invoices and delivery notes read from a photo or file; the reader is switched on per customer; photo accuracy today 88 % of lines, 76 % of quantities) | 100 | 300 | 600 |
| **AI budget cap** (the company's internal limit, shared by document reading, tender readings and later voice) | ≈ 4 USD | ≈ 12 USD | ≈ 24 USD |
| Sales: quotes, orders, invoices, credit notes, payments, overdue lists and customer statements | ✓ | ✓ | ✓ |
| Purchases: orders, receipts, supplier bills | ✓ | ✓ | ✓ |
| Stock: items, stores, moves, counts, transfers | ✓ | ✓ | ✓ |
| Contacts, documents (Drive), inbox, Excel / CSV import | ✓ | ✓ | ✓ |
| PIN on every money action, roles and rights, face login on shared devices | ✓ | ✓ | ✓ |
| Manufacturing and the shop-floor screen | – | ✓ | ✓ |
| Construction sites, site stock, timekeeping (pointage) | – | ✓ | ✓ |
| Wholesale: price lists, discount limits, credit limits and holds, sales reps, cheque / LCN portfolio, returns | – | ✓ | ✓ |
| CRM (opportunities pipeline) | – | ✓ | ✓ |
| Projects and timesheets | – | ✓ | ✓ |
| Public tenders: tender file, lots, papers vault, guarantees (cautions), bordereau | – | – | ✓ |
| Contracts, attachements, décomptes, contract file and margin | – | – | ✓ |
| Tender recommendations (notices added by hand or from a link) and AI opinion on a tender file | – | – | ✓ (pilot) |
| AI connector (Claude or ChatGPT reads your figures and can prepare draft quotes; built, switched on per company) | ✓ | ✓ | ✓ |
| French (Arabic screens coming), on a computer or in a phone browser (no phone app) | ✓ | ✓ | ✓ |

## 2. Extras and terms

| Item | Price | Note |
|---|---|---|
| Extra 100 AI documents | **99 DH** | It costs Mosaid about 30 DH. No automatic top-up yet: Mosaid raises the company's AI budget by hand. |
| Free trial | **30 days** of full access | No card needed. Then **30 days read-only**, then locked; data is kept. |
| Setup (self-service) | **Free** | Guided Excel / Odoo import. |
| Setup done by Mosaid | **1,500 DH** one-off | Data import plus training. |
| Payment | Quarterly in advance, by bank transfer or cheque | No online card payment yet (setting up CMI costs 15,000–40,000 DH). |
| Yearly plan | 10 months paid for 12 | |
| Accountant partner | 20 % of the plan for 12 months, paid only after the customer pays | Test with 2–3 accounting firms before announcing it. |
| WhatsApp (later, once shipped) | **99 DH / month add-on**, 300 messages included, then **45 DH per extra 100** | **Not sold today.** One Mosaid number. No "unlimited", no number of your own. |

## 3. Costs and break-even (from the decision document)

| | Figure |
|---|---|
| Fixed costs per month, no salaries (central case, Claude Max 200 USD, Gemini 990 DH) | ≈ 5,000 DH (≈ 5,500 with WhatsApp) |
| Mosaid cost per company per month (hosting share plus AI) | Atelier ≈ 42 DH · Pro ≈ 98 DH · Marchés ≈ 116 DH |
| Margin before support, at typical use | Atelier ≈ 83 % · Pro ≈ 80 % · Marchés ≈ 87 % |
| Margin before support, at full quota (no WhatsApp) | Atelier ≈ 81 % · Pro ≈ 77 % · Marchés ≈ 75 % |
| Paying companies to cover fixed costs | ≈ 15 (≈ 12 if Claude drops to the 100 USD tier) |
| With one support agent hired (≈ 5,450 DH a month) | ≈ 31 |
| Atelier customers alone needed to cover costs | ≈ 23. Sell to construction firms and wholesalers first. |

## 4. Not sold or promised yet

| Item | Why |
|---|---|
| WhatsApp, in any form | Channel not built. |
| Voice chat with Said | Built, switched off, still in testing. |
| Accounting (general ledger, accountant export) | Not merged, not checked by an accountant. |
| Automatic tender feed | No import job on the live server, and TGR approval is verbal only. Marchés is sold as a pilot. |
| Online card payment, iPhone app | Not built. |
| "0.15 DH per document" | The measured cost is 0.29 DH. |

## 5. Risks to handle

1. **Small shops don't pay the bills:** target construction firms and wholesalers first.
2. **AI quotas:** tie the AI cap to the plan and switch the document reader on for pilot customers before advertising quotas. The photo reader missed its accuracy target (88 % / 76 % against 90 % / 80 %).
3. **Prices untested, plus legal exposure:** run 5–10 pilots at these prices. File the CNDP authorisation for hosting outside Morocco before any real customer data.
