# Cheque and LCN printing: market check (2026-12-01)

Goal: learn what three Moroccan products do, for Mosaid feature B3. Features only; nothing copied. Pages are thin: all three give almost no technical detail. Everything below is from the pages; guesses are marked.

## Sources

| URL | Loaded | Date read |
|---|---|---|
| https://lbanka.com/fr/imprimer-cheque | yes | 2026-12-01 |
| https://lbanka.com/fr/aide | yes (nothing useful) | 2026-12-01 |
| https://www.theysoft.com/2022/11/impression-des-cheques-effets.html | yes (very short post) | 2026-12-01 |
| https://www.theysoft.com/search/label/Cheque | yes (nothing new) | 2026-12-01 |
| https://gestion-impression-cheques-effets.ma/ | yes (one-page site, no inner pages linked) | 2026-12-01 |

Not read: the demo video on Theysoft (not opened), any downloads. No key fact was found hidden in a file.

## 1. Lbanka (web tool)

1. Banks: the page does not say which banks the cheque printer supports. The site's bank directory lists 15 names: Al Barid Bank, Attijariwafa Bank, Bank Al Yousr, Bank Assafa, Bank of Africa, Banque Populaire, BMCI, Cash Plus, CFG Bank, CIH Bank, Credit Agricole, Credit du Maroc, Saham Bank, Umnia Bank, Wafacash (guess: directory, not necessarily printable banks). Layout is "adapted to the selected bank format"; how templates are made is not explained.
2. Method: not stated (guess: prints a page to be fed into a printer). Printers and paper not named. It warns Lbanka is not a bank and cannot promise every bank accepts every printed format.
3. Fields: amount in figures, amount in words (a separate tool converts to Arabic, French, English), payee, date and place, optional invoice/file reference. Signature is done by hand after checking. LCN zones and crossing mentions: not stated.
4. Calibration: only advice to test-print on blank paper first and adjust settings if misaligned. No offsets or per-bank saving described.
5. Tracking: dashboard table with account number, cheque/effet number, type (Cheque or Effet), issue date, payee, amount, due date, status, invoice, print. Statuses: Echus (overdue), Proche (near), Circulation, Paye. Edit and delete allowed. No reconciliation, export, accounting link or reminders mentioned.
6. Numbers (mm, fonts, BAM norm): none.
7. Price: sign-up described as free; no cheque printing price. Platforms: web dashboard, Chrome extension, Android app, iOS "coming soon". Languages: Arabic, French, English. Users: individuals, professionals, small businesses, associations.
8. Praise: promotional testimonials only (due date tracking, professional look). Claims 100k+ users and 2,000+ businesses (unverified). No complaints visible.

## 2. Theysoft (post, Nov 2022)

1. Banks named: BMCE, BP, CAD, CAM, SG, ATTIJARI, then "...." (not exhaustive). No word on how layouts are obtained.
2. Method, printers, paper: not stated. Claims printing "without a pen", fewer errors.
3. Fields: not stated.
4. Calibration: not stated.
5. Tracking: only a "history" of printed cheques/effets.
6. Numbers: none.
7. Price, platform, languages: not stated. Theysoft sells other business software (commercial management YCOM, POS, etc.), so this is likely an add-on (guess).
8. Reviews: "Aucun commentaire". A demo video is mentioned but was not read.

## 3. GCE (gestion-impression-cheques-effets.ma)

1. Banks: "all banks" claimed, none named. Layout method not stated.
2. Method: prints on a standard printer; "no special printer needed". Models, paper, A4 carrier not stated. Enter the amount in figures and the payee (once); amount in words is automatic.
3. Fields/documents: cheques and effets, accompanying letter, automatic remittance slip (bordereau de remise), local and international transfer orders. Arabic words, LCN zones, crossing mentions: not stated.
4. Calibration: not stated.
5. Tracking: issued and received cheques/effets managed by carnet series; bank reconciliation statuses (debited, cancelled, unpaid); payment-deadline alerts tied to Law 69-21; maturity alerts for issued and received; discounted effets tracking; beneficiary and account management; electronic documents linking accounting papers to bank operations; search, filters, Excel export. No accounting module.
6. Numbers (mm, fonts, norm): none.
7. Price: promo 2,750 MAD net (was 5,500), one-time, "lifetime", multi-user and multi-company included, free support, promo said valid to 31/12/2026, 30-day refund. Platform not stated (guess: Windows desktop with multi-user, unconfirmed). Language: site in French. Users: Moroccan companies, SMEs, groups.
8. Praise: claims 500+ companies (logo image). No written reviews or complaints.

## Comparison

| | Lbanka | Theysoft | GCE |
|---|---|---|---|
| Banks named | 15 in directory (unclear) | 6 + "..." | none ("all") |
| Layout source | "adapted to bank" | unknown | unknown |
| Printer | unknown | unknown | any standard printer |
| Cheque + LCN | yes (type field) | yes | yes |
| Words in letters | tool exists, FR/AR/EN | unknown | automatic, language unknown |
| Calibration | test print, adjust | unknown | unknown |
| Register and status | yes, 4 statuses | history only | yes, by carnet |
| Due-date alerts | status colours only | no | yes |
| Reconciliation | no | no | yes |
| Export | no | no | Excel |
| Extras | none | none | remittance slip, transfer orders, letters |
| Price | free sign-up | unknown | 2,750 MAD once |
| Platform | web, Chrome, Android | unknown | unknown |
| Layout mm numbers | none | none | none |

## What Mosaid B3 should match or beat

- Match bank-by-bank layouts for the main Moroccan banks: Lbanka lists 15 banks, Theysoft names 6 (BMCE, BP, CAD, CAM, SG, Attijari). Beat them by publishing the exact supported list and models.
- Offer a test-print and per-bank offset calibration, saved per bank (and per carnet): Lbanka only says "test on blank paper and adjust"; the others say nothing.
- Print on any standard printer, no special hardware (GCE's selling point).
- Generate amount in words automatically in French and Arabic (Lbanka has such a tool; GCE does it automatically).
- Cover cheques and LCN in one register, with statuses beyond Lbanka's four: add rejected and discounted (GCE tracks unpaid and discounted effets).
- Due-date alerts for issued and received items, including the Law 69-21 payment deadlines (GCE only).
- Tie status to bank reconciliation and to Mosaid accounting entries: GCE has reconciliation statuses but no accounting module; Lbanka and Theysoft have neither. This is Mosaid's natural edge.
- Add export and the related print outputs (remittance slip, transfer order, cover letter) as in GCE, with PDF as well as Excel.

## Open questions

- Exact cheque and LCN sizes in mm, field positions and fonts per bank, and whether Bank Al-Maghrib publishes a norm. None of the three pages gives any number; need the BAM norm text and real specimens from Ali's bank.
- Does each product print on a pre-printed bank cheque (fill-in only) or full print? Not stated anywhere. Needs a demo video (Theysoft) or a hands-on trial, which we may not do without Ali.
- How do they get each bank's layout: built-in templates or user drag-and-drop? Unknown.
- Arabic amount in words, LCN zones (drawer, drawee, due date, RIB, acceptance), "non endossable" and crossing mentions: not confirmed by any page.
- GCE platform (desktop or web) and real user feedback: no reviews found; check Facebook/YouTube channels or ask users.
- Which Lbanka banks are really supported for printing, versus just listed in its bank directory.
