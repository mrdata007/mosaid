# Cheque, effet (LCN) and transfer order printing — architecture

Date: 2026-11-30 · Author: dev-architect · Status: PLAN, nothing built · Board: "later", after the release bar (R1-R6).
Read against `origin/main` (last migration there: 0907). Migration range reserved for this work: **0990-0999**.

Goal: a Moroccan SME prints its cheques, LCN and transfer orders from Mosaid onto the bank's own blank
forms, on a normal office printer, with the amount in words, and follows every paper until the bank has
paid it. It must match GCE (gce-app.ma) and beat it on three things: phone first, Arabic, and every paper
tied to the bill it pays and to the ledger.

---

## 0. The five decisions (read this if nothing else)

1. **One money record, not two.** An issued cheque / LCN is still a row of `payments` (direction `out`), as
   today. The new tables only add what `payments` cannot hold: the cheque book, the paper leaf, the print.
   Status after the paper leaves our hands, ledger postings and bank matching stay on the existing path
   (`app.set_payment_status`, 0305 triggers, 0270 `clear` / `bounce`). Nothing is restated.
2. **The payment is recorded when the paper is GIVEN, not when it is printed.** Prepared and printed
   papers move no money and post nothing. "Remis" calls the existing supplier payment path (PIN, already
   `stepUp`). A printed cheque that is never handed over can be voided without touching the ledger.
3. **Server PDF at true size, A4 sheet by default, calibrated per printer.** pdfkit (already in the API)
   draws only our text at millimetre positions. A layout = boxes in mm per bank form; a printer profile =
   how the form is fed plus an X/Y offset found with a test sheet. No browser HTML printing.
4. **A leaf number is used once.** Every leaf of a book is a row. A leaf is free, reserved, printed, used or
   spoiled, and never goes back to free once ink may have touched it. Reprinting a confirmed leaf needs PIN
   and a reason; a spoiled leaf stays in the register as "annulé".
5. **Transfer orders are our own A4 document, not a bank form (v1).** Beneficiaries get a sealed RIB (same
   sealing as `bank_accounts`, 0262). A changed RIB needs PIN and shows a warning on the next order.

No new service, no library to buy, **no monthly cost**. Physical cost: blank forms to collect (section 9).

---

## 1. Scope

### 1.1 What already exists (reused, not rebuilt)

| Need | Exists on main | Where |
|---|---|---|
| Received cheques / LCN, status, due day, bounced | yes | `payments` (0033), `instruments.list` (0167, `contract/src/ops/portfolio.ts`), screen `web/src/apps/comptabilite/portefeuille.tsx` |
| Issued cheques / LCN as supplier payments (typed by hand, number as free text) | yes | `supplier_payments.record` / `.set_status` (PIN), same portfolio with direction `out` |
| Remittance slip (data, numbering REM-YYYY-NNNN) | yes, **no PDF** | `bank_deposits` (0167). `api/src/pdf/bordereau.ts` is the TENDER price schedule, not a deposit slip |
| Late supplier bills 60 / 120 days | yes, list only | `bills.late_list`, `companies.late_bill_days_first/_second` (0167). 0134 is the public-contract clock, another subject |
| Bank accounts with sealed RIB | yes | `bank_accounts` (0262), permission `cash.manage`, RIB format opaque today |
| Bank statement matching, clear / bounce by cheque number | yes | 0268-0270, `bank_matches` |
| Ledger: issued cheque -> 51419, LCN -> 4415, cleared -> bank | yes | 0305 (`cheques_issued`, `supplier_notes`, `bank` rule keys) |
| Amount in words, French | yes | `app.amount_in_words(centimes)` (0103) |
| Amount in words, Arabic | **no** | to build |
| PIN: 60 min sliding window | yes | `stepUp` ops, `auth.renew_step_up` (0410) |
| PDF engine, Arabic shaping, fonts | yes | `api/src/pdf/render.ts`, `arabic.ts`, IBM Plex Sans Arabic, pdfkit ^0.20.2 |

### 1.2 v1 (this plan)

- Cheque books and LCN books per bank account: series, first and last number, every leaf tracked.
- Prepare a cheque / LCN from one or several supplier bills, from an expense, or free ("autre bénéficiaire").
- Print on the blank form: amount in figures, amount in words (French or Arabic), beneficiary, place, date;
  for an LCN also due date, drawer block, cause. Test print, calibration, batch print.
- Lifecycle: prepared -> printed -> given -> cashed / rejected / cancelled; spoiled leaves; handwritten
  leaves declared after the fact.
- Local transfer orders (single and grouped) as an A4 document, beneficiaries with RIB check.
- Remittance slip PDF and a cover letter for the existing `bank_deposits` (received cheques / LCN).
- Alerts: bills reaching day 60 / 120, LCN falling due this week, cheques in circulation against the bank
  balance, cheques not cashed for a long time.
- Registers exported to Excel (issued cheques, issued LCN, books, transfer orders).
- French and Arabic screens, RTL, 375 px.

### 1.3 Later (not v1)

- International transfer orders (IBAN / SWIFT, currency, fees, Office des Changes papers). UNCONFIRMED
  rules; needs its own facts check.
- Printing on a bank's own transfer form; continuous "lettre-chèque" paper; dot-matrix printers.
- Word export (GCE has it; an editable cheque list in Word has no clear use — ask before building).
- LCN discounting (escompte), endorsement of a received effet to a supplier.
- Two-person rule (preparer different from issuer) as a company setting.
- Reading a received cheque by photo to fill the portfolio (the AI proposal path exists for payments).
- Per-bank ledger accounts: today the ledger has ONE `bank` rule key per company (0302); splitting 5141 by
  bank account is a ledger job, not this one.

### 1.4 How we avoid a second portfolio

- Before "given", the paper lives only in the new table `issued_instruments` (state prepared / printed).
- At "given" a `payments` row is created through the existing recorder; from then on the portfolio
  (`instruments.list`, direction `out`), the supplier statement, aging, ledger and bank matching see it
  exactly as they see a hand-typed cheque today. `issued_instruments.payment_id` is the only link.
- The portfolio screen gains two things only: a column "leaf / book" and a tab for papers not given yet.

---

## 2. Moroccan facts

Legend: **OK** = read in the official text on the date shown. **REPO** = already checked in
`docs/seo/facts-articles-ar.md` on 2026-11-27 against the consolidated Commerce Code. **UNCONFIRMED** = not
read in an official text; must not be coded as a hard rule before it is confirmed.

### 2.1 Cheque form — Bank Al-Maghrib circular 12/G/06 of 7 July 2006 (read 2026-11-30, scanned original)

Source: https://www.bkam.ma/content/download/498838/4962761/Circulaire%2012G06%20relative%20%C3%A0%20la%20normalisation%20du%20ch%C3%A8que%20%2007072006%20(2).pdf
(listed on https://www.bkam.ma/Trouvez-l-information-concernant/Reglementation/Systemes-et-moyens-de-paiement)

- OK — Size: height **80 mm**, length **175 mm**, tolerance 1 mm each (art. 4). Paper 90-95 g/m², suited to
  laser printers (heat resistant).
- OK — The form is bilingual, Arabic and French; "l'utilisateur est libre de porter les mentions
  obligatoires dans la langue de son choix" (art. 3). So the words may be printed in French or in Arabic.
- OK — Zones of the model (art. 6 and annex): 1 bank name · 2 "DH" then a line for the amount in figures ·
  3 "Payez contre ce chèque" then one or two dotted lines for the amount in words · 4 "À l'ordre de" ·
  5 place · 6 date · 7 place of payment (branch) · 8 account holder name · 9 account number ·
  10 signature · 11 "La signature ne doit pas atteindre la zone ci-dessous" · 12 "Chèque" · 13 "n°" and
  optional series · 14 magnetic line · 15 alternative place for 12 / 13 at the top.
- OK — Bottom band: a **security band 16 mm high from the bottom edge, over the full length**, reserved for
  the CMC7 magnetic line (centre line 8 mm from the bottom). The cheque number is in that line: **7
  digits**. The line also carries bank code (3), locality code (3), account (16), key (2). The bank
  pre-prints all of it. **We never print in the bottom 16 mm and never print the cheque number.**
- OK — The annex is a drawing without dimensions: the circular fixes the zones, **not their coordinates in
  mm**. Each bank places them a little differently. Layouts must be measured on real forms (section 9).
- OK — The stub (talon) layout is left to each bank and is never on the bottom or right edge (art. 7).
- UNCONFIRMED — Whether any later BAM text changed the size or the band (none listed on the BAM page on
  2026-11-30).
- Under Commerce Code art. 310 as amended by law 71-24, effective 29 January 2026, banks issue
  pre-crossed or non-endorsable cheques by default. Crossing bars are bank printing. Mosaid may print
  the words « non endossable » only when enabled on a cheque layout with a dedicated box. The option
  defaults to off. [Bulletin officiel 7478](https://www.sgg.gov.ma/BO/AR/3111/2026/BO_7478_Ar.pdf#page=57)
- The bank owns the counterfoil (talon). B3 prints only on the detached leaf area.

### 2.2 LCN form — BAM decision 20/G/2007 of 27 Feb 2007 and lettre circulaire 41/DOMC/07 of 20 March 2007 (read 2026-11-30)

Sources: https://www.bkam.ma/content/download/498839/4962763/d%C3%A9cision%20r%C3%A9glementaire%2020G2007%20du%20%20formule%20de%20LCN.pdf
and https://www.bkam.ma/content/download/498843/4962771/LC%2041-DOMC-2007.pdf

- OK — In force 2 April 2007; banks deliver the LCN forms to their customers; bilingual; the user chooses
  the language of the mentions (decision art. 3).
- OK — Size: height **105 mm**, length **200 mm**, tolerance 1 mm (LC art. 2). Same paper as the cheque.
- OK — Zones (LC art. 4 and annex): 1 "Lettre de change" + pre-marked identifier (series number, code in
  the series, check key) · 2 order to pay ("Contre cette lettre de change stipulée sans frais, veuillez
  payer la somme indiquée ci-dessous à l'ordre de") · 3 drawer (tireur) name and address, small type ·
  4 beneficiary · 5 place and date of creation, day/month/year · 6 due date, day/month/year · 7 amount in
  figures (DH) · 8 amount in words, must match zone 7 · 9 cause (optional) · 10 acceptance by the drawee,
  signature, date · 11 aval · 12 drawee (tiré) name and address, "devrait être pré-imprimée" · 13 drawee
  bank account, branch, city, "devrait être pré-imprimée" · 14 drawer stamp and **handwritten** signature ·
  15 stamp duty mention · 16 magnetic line · 17 payment order of the drawee to its bank, signature.
- OK — Same bottom band: 16 mm, CMC7. **Never printed by us.**
- OK — As for the cheque, no coordinates in mm are given.
- REPO — Standard LCN compulsory at clearing since 17-03-2008 (Le Matin 2008, read through a summary).
- UNCONFIRMED — Length and structure of the LCN identifier (the text says series + code + key, no digit
  count). Store it as digits text, do not validate a length before real forms are seen.
- B3 decision for supplier payments — The supplier is the drawer (tireur). Print the supplier's name and
  address in small type in zone 3. Zone 4 holds the beneficiary and defaults to the supplier. The drawer
  details and beneficiary can be edited separately. Leave zone 14 blank for the supplier to sign by hand
  and stamp if applicable. The client company is the drawee (tiré) and signs by hand in zone 10 for
  acceptance and in zone 17 for the payment order to its bank (LC 41/DOMC/2007, art. 4).

### 2.3 Mandatory mentions and amount in words — Commerce Code (law 15-95)

- REPO / secondary — Cheque mentions, art. 239: the word "chèque" in the text, the unconditional order to
  pay a set sum, the drawee, the place of payment, date and place of creation, name and signature of the
  drawer. A missing mention means it is not a cheque, save the cases of art. 240.
  Secondary source read 2026-11-30: https://upsilon-consulting.com/cheque-maroc/ (updated 2026).
  The pre-printed form carries most of them; **we add: amount, beneficiary, place, date. The signature is
  always by hand.**
- Under Commerce Code art. 247, the amount in words prevails when it differs from the figures on a
  cheque. Both must come from the same stored integer centimes. Only B1's server speller supplies the
  words printed in zone 3. [Ministry of Justice, Code de commerce, art. 247](https://adala.justice.gov.ma/api/uploads/2024/03/01/Code%20de%20commerce_compressed-1709282723074.pdf#page=88)
- REPO — Bill of exchange mentions, art. 159; presentation on the due day or within 5 working days, art.
  184; protest within 5 working days, art. 197.
- REPO — A cheque is payable on sight (art. 267); presentation within 20 days when issued and payable in
  Morocco, 60 days when issued abroad (art. 268); the bank still pays after the delay (art. 271).
- REPO — Prescription after law 71-24: 1 year (holder against drawer and endorsers), 2 years (against the
  bank), art. 295. UNCONFIRMED: from which day each runs; used only for an information list.

### 2.4 Amount in words — the rules we print

French — **exists and stays** (`app.amount_in_words`, 0103; rules written in that migration's header):
traditional spelling, "vingt et un", "quatre-vingts" / "quatre-vingt-un", "deux cents" / "deux cent un",
"mille" invariable, "un million de dirhams", centimes after "et". UNCONFIRMED: there is no official
Moroccan text fixing this spelling for cheques; it is the acte d'engagement practice. Additions for cheques
(formatting only, in the PDF): first letter capital, filler after the last word.

Arabic spelling is available for review. Ali checks the generated sample in §7.2. Until the
global sign-off `cheque_words_ar_confirmed` is recorded, the form offers French only and displays
« arabe bientôt », including when the interface is Arabic. The database refuses an Arabic paper or
specimen and the private live-job constructor checks the approval before freezing the words.
The proposed spelling uses Modern Standard Arabic, nominative, without vowel marks.
- units before tens joined by و: "أربعة وثلاثون"; hundreds "مائة، مائتان، ثلاثمائة"; thousands "ألف، ألفان،
  ثلاثة آلاف ... عشرة آلاف، أحد عشر ألفا"; "مليون، مليونان، ثلاثة ملايين";
- the counted noun: 1 "درهم واحد", 2 "درهمان", 3-10 "دراهم", 11-99 "درهما", round hundreds / thousands /
  millions "درهم"; centimes the same way with "سنتيم / سنتيمان / سنتيمات / سنتيما";
- dirhams and centimes joined by و.
- Open choices for the reviewer: dual before the noun ("مائتا درهم" vs "مائتان درهم"), "ـون" vs the
  everyday "ـين" forms ("عشرون" vs "عشرين"), 101 ("مائة ودرهم واحد" vs "مائة وواحد درهم"), "سنتيم" vs
  "سنتيما" usage. Banks pay both; we pick ONE and keep it.

### 2.5 Payment delays — law 69-21 (Commerce Code arts. 78-1 to 78-10)

Source, Arabic official text, BO 7204 of 15 June 2023, read 2026-11-30 (and REPO):
https://www.finances.gov.ma/Publication/depp/2023/Loi%2069-21%20code%20de%20commerce%20d%C3%A9lais%20de%20paiement.pdf

- OK — Not applicable to persons with yearly turnover of 2 000 000 DH excl. VAT or less (art. 78-1).
- OK — 60 days from the invoice issue date when nothing is agreed; an agreed delay cannot pass 120 days from
  the invoice issue date; invoice to be issued by the last day of the month of delivery, else the delay
  runs from that month end; periodic dealings of one month or less: from the 1st of the next month; sector
  decrees may go to 180 days (art. 78-2).
- OK — Fine to the Treasury on the unpaid amount incl. VAT: the Bank Al-Maghrib key rate for the first month
  late, then 0.85 % per further month or part of a month; suspended for invoices before a court (78-3).
- OK — Electronic declaration each quarter, before the end of the following month, above 2 000 000 DH
  turnover, even with no late invoice; the detailed statement lists, per late invoice, among others "the
  payment method and its references" (78-4). Transitional: yearly declaration for 2024 and 2025 up to
  50 000 000 DH turnover (law art. 2). Fines apply to invoices from 1 Jan 2025 for the 2-10 M band.
- UNCONFIRMED — Which date counts as "paid" when the bill is settled by an LCN or a post-dated cheque (the
  day the paper is given, or the day it is cashed). The law text read does not say. **Mosaid computes no
  fine**; it shows days and bands, as `bills.late_list` does today. Question for the accountant.
- UNCONFIRMED — Any DGI circular after 2023 changing dates or the declaration format (not searched in depth).

### 2.6 Cheque without funds — what tracking needs (law 71-24)

- REPO — Law 71-24, BO 7478 of 29-01-2026: formal notice then 30 days to regularise, extendable with the
  beneficiary's consent; a 2 % fine stops prosecution; prison 6 months-3 years and fine 5 000-20 000 DH
  remain (arts. 316, 325). Secondary, read 2026-11-30: https://fr.hespress.com/461019-infractions-sur-les-cheques-entree-en-vigueur-du-pl-71-24.html
  and https://upsilon-consulting.com/cheque-maroc/ (also: bank injunction within 2 days of the incident,
  art. 313; ban on issuing cheques 5 years unless regularised, arts. 312-313 — secondary only, UNCONFIRMED).
- OK (BAM page) — circular 5/G/97: certificate of refusal of payment; 6/G/97: central register of incidents.
- What we build from this, information only, "voir le comptable / l'avocat", no legal countdown presented
  as certain:
  - an issued cheque that comes back unpaid is a **red alarm for the owner**, with the reason, the day,
    and a field for the day the bank's injunction / formal notice was received;
  - a received unpaid cheque keeps: reason, certificate of refusal (photo), day received;
  - before giving a cheque: total of our cheques in circulation against the last known bank balance.
- UNCONFIRMED — the list of official rejection reason codes (take them from real bank advices).

### 2.7 Tax rule that makes this feature matter — CGI art. 193 and art. 11-II

- Secondary (read 2026-11-30, https://www.fiscamaroc.com/dispositions-communes-208/article-193-sanction-pour-infraction-aux-dispositions-relatives-au-reglement-des-transactions-284.htm
  and https://www.upsilon-consulting.com/compensation-creances-paiement-especes-limites-fiscales-maroc/):
  a payment of 20 000 DH or more made otherwise than by crossed non-endorsable cheque, bill of exchange,
  magnetic means, bank deposit or transfer, electronic means or set-off is fined (6 % reported); cash
  expenses deductible only up to 5 000 DH a day and 50 000 DH a month per supplier.
- UNCONFIRMED against CGI 2026 itself (the repo has the link: finances.gov.ma CGI-2026-FR.pdf). Used only for
  a hint text ("payez par chèque barré, effet ou virement"), never as a computed amount.

### 2.8 RIB

- OK — The cheque circular (art. 6) states the pieces: account 16 digits, key 2 digits, bank code 3 digits,
  locality code 3 digits = **24 digits**, and refers to BAM circular 8/G/92 of 11 June 1992 on the RIB.
- UNCONFIRMED — The order (bank 3 + locality 3 + account 16 + key 2 is what banks print) and the key
  formula (reported: 97 minus the first 22 digits x 100 modulo 97; circular 8/G/92 not found online).
  **Rule: 24 digits is a hard check from day one. The key check is a WARNING until it has passed on 20 real
  RIBs from at least 5 banks; then it becomes a hard check.**

### 2.9 Transfer order (ordre de virement)

- UNCONFIRMED — No Bank Al-Maghrib standard form was found. The Commerce Code has a chapter on transfers
  (arts. 519 and following, not read). Each bank has its own paper form and usually accepts a signed and
  stamped letter from a company. Content we print (practice, to confirm with two banks): company name, ICE,
  account to debit (full RIB), place and date, beneficiary name, beneficiary bank, beneficiary RIB (24),
  amount in figures and in words, reason (invoice numbers), wished execution day, signature and stamp box.
  Grouped order: one table and the total in words.

---

## 3. Print engine

### 3.1 Choice

| Option | Cost / upkeep | Fit | Verdict |
|---|---|---|---|
| A. Server PDF with pdfkit, positions in mm | zero new dependency; same code path as invoices; testable byte for byte | exact size, fonts embedded, Arabic shaping already solved in `arabic.ts` | **Chosen** |
| B. Browser print of an HTML page (CSS `@page`, mm units) | no server work | each browser adds its own margins and scaling; iOS / Android cannot be trusted; not testable | Refused |
| C. A local print agent on the PC | install on each client PC (ask-first rule), upkeep per OS | exact, silent printing | Later, only if A fails in the field |

### 3.2 Coordinates

- Unit: millimetre, stored as integers of 0.1 mm. Origin: **top-left corner of the bank form**, x to the
  right, y down. PDF points = mm x 72 / 25.4, computed in one function.
- The PDF holds **only our text**: no frame, no logo, no line (on a test print only: a frame and a mark).
- Never in a PDF: the cheque number, the magnetic line, any signature or stamp image.
- A validator refuses any layout with a box touching the bottom 16 mm of the form (plus 1 mm margin).

### 3.3 Layout templates (per bank form)

Table `instrument_layouts` (section 4). One row = one form of one bank in one version:
`kind` (cheque | lcn), `bank_code` (the 3-digit code when known), `label`, `form_w`, `form_h` (1750 x 800,
2000 x 1050), `fields` jsonb, `status` (draft | measured | field_tested), `measured_from` (note: which
real form, which day, who).

`fields` = one entry per key: `x`, `y`, `w`, `h` (box), `font_size`, `min_font_size`, `align`, `max_lines`,
`line_gap`, `dir` (ltr | rtl), `filler`. Keys:
- cheque: `amount_digits`, `amount_words` (2 lines: the second line may start further left, so it takes
  `line2_x`), `payee`, `place`, `date`, and an optional `non_endossable` text box as specified in §2.1.
- lcn: `drawer_name`, `drawer_address`, `payee`, `place_date`, `due_date`, `amount_digits`,
  `amount_words`, `cause`, and optional `drawee_name`, `drawee_address`, `drawee_account`,
  `drawee_branch` (only if the bank left zones 12 / 13 blank).

Rules of drawing:
- Start the amount in figures flush with the left edge of its writing box (cheque zone 2), including on
  Arabic papers. The first digit cannot be preceded by whitespace that could take another digit.
  Use the same integer centimes for both the figures and B1's `app.cheque_amount_in_words`.
- Amount in words: first letter capital; wrapped on word boundaries over `max_lines`; if it does not fit,
  the font shrinks by 0.5 pt steps to `min_font_size` (7 pt); still too long -> error `words_too_long`, the
  user writes that one by hand (the leaf stays reserved). After the last word: a filler line of `—` to
  the end of the box, so nothing can be added.
- Arabic words: through `arabic.ts`, right-aligned, box mirrored (`dir: rtl`).
- Use the selected French or Arabic language across one paper, including the payee, place and issue
  date (`DD/MM/YYYY`). Preserve the spelling of supplied names. The place defaults to the company's
  city. Reject a future cheque issue date inline before saving. French: « Un chèque est payable à vue : sa date ne peut pas être dans le futur. Pour payer plus tard, choisissez une LCN avec une échéance. »
  Arabic: « الشيك مستحق الأداء عند الاطلاع: لا يمكن أن يكون تاريخه في المستقبل. للأداء لاحقاً، اختر كمبيالة (LCN) بتاريخ استحقاق. »
  The server enforces the same rejection. Only a saved paper may enter the live printing flow.
- Beneficiary: upper case as stored; too long -> shrink, then error `payee_too_long`.
- On a supplier LCN, draw `drawer_name` and `drawer_address` in zone 3 using the layout's small type.
  Keep zones 10, 14 and 17 clear of ink on the real form for the signatures described in §2.2.

Where layouts come from:
- **Global layouts** (no company) shipped by us, one per bank form we have measured ourselves. A layout
  is `measured` only when built from a 600 dpi scan of a real form with a ruler in the picture. No layout
  is ever written from memory or from another country's form.
- **Company copy**: a company may copy a global layout and nudge each field (arrows, 0.5 mm steps) after a
  test print. The copy belongs to the company; the global one is untouched.
- Ship a generic BAM template for each form kind as the fallback for every bank. Derive its boxes from
  the proportions of the cheque circular's annex (p. 9) or the LCN circular's annex (p. 6), and mark
  it `draft`. Record the source page and the form boundary used. Bank measurements can replace the
  generic template for that bank and form kind.
- Select a bank template by the first three digits of the account's RIB. Preserve leading zeroes.
  The printing flow needs only that prefix. The initial mappings are 007 Attijariwafa, 011 Bank of
  Africa, 013 BMCI, 021 Crédit du Maroc, 022 SGMB, 101–197 Banque Populaire, 225 CAM, 230 CIH,
  350 Al Barid and 360–366 participative banks. An unknown prefix also selects the generic template.

### 3.4 Printer profile and calibration

Table `printer_profiles` (per company, named: "Imprimante bureau"):
`sheet` (a4 | exact), `feed_edge` and `feed_align` (where the form sits on the A4 sheet path: left, centre,
right; form fed short edge or long edge first), `rotate` (0 | 90 | 180 | 270), `dx`, `dy` (offset, 0.1 mm,
limited to +/- 20 mm), `scale_ok_at` (100 mm ruler check) and `position_leaf_ok_at` (a delivered position specimen checked against the real leaf).

- `sheet = a4` (default): the PDF page is A4. Anchor the form at a fixed registration corner for the
  chosen feed configuration. Apply translation and rotation at unit scale. Show « Taille réelle / 100 % »
  at printing. The calibration sheet verifies the actual output from the viewer and driver.
- `sheet = exact`: the PDF page is exactly the form (175 x 80 or 200 x 105). For printers with a real
  custom-size setting. Offered, not default.
- The PDF catalog sets `ViewerPreferences / PrintScaling = None`. The print action asks for
  « Taille réelle / 100 % ». Confirm the measured 100 mm line on plain paper for this printer and feed.

Calibration, three steps, all on plain paper or on a photocopy, never on a real leaf:
1. **Scale sheet**: a line marked 100 mm and a 10 mm grid. The user measures the line with a ruler and
   taps "100 mm" or "autre". "Autre" -> pictures showing where to switch off "ajuster à la page"; no real
   print is allowed on this profile until the line measures 100.
2. **Position sheet**: the outline of the form and each field filled with sample text ("SPÉCIMEN"), on a
   sheet cut to the form size or on a photocopy of the cheque. The user holds it against a real cheque at
   a window, and moves the print with four arrows (0.5 mm) or types the gap read on the ruler marks
   printed at the corners. Reprint until it sits right.
3. **Confirm**: save the horizontal and vertical correction in 0.5 mm steps for this printer, bank and
   form kind. Apply it uniformly to every field, then apply any individual field nudge. Show the
   warning « Modèle générique, vérifiez sur un vrai chèque » until the issuer explicitly confirms
   that the delivered position specimen aligns against an actual bank leaf. For an LCN, compare it
   to an actual LCN. A scale confirmation alone cannot authorize live printing. A change of layout,
   feed or RIB invalidates the calibration. A field or global nudge requires a fresh position specimen.
   Reading a profile never changes its RIB fingerprint. Saving a changed RIB starts both checks again.

A profile is tied to a printer AND a way of feeding. A new printer, a new driver or a new PC = a new test
(the screen asks "même imprimante que la dernière fois ?" when the device changed).

### 3.5 Printing one paper

B3 HTTP routes generate and deliver scale and position specimens only. They cannot call
`app._instrument_live_job` or deliver a live job, even with its UUID. The following lifecycle belongs
to B4. B4 verifies the issuer’s sliding PIN at every live print, including every replacement. Each physical
leaf has one live job. A replacement uses the next free leaf and stores its own `reprint_reason`.

1. Screen shows, big: the picture of the form, "Mettez le chèque n° 4471203 dans l'imprimante", and how to
   place it (picture from the profile: which edge first, face up or down).
2. The user taps "Le numéro est bon" (a tick on the number). Wrong number -> pick the leaf really on top
   (the skipped leaves must be explained: spoiled, written by hand, or lost — section 4.4).
3. API builds the PDF from the **frozen snapshot** of the print job and streams it (`Cache-Control:
   no-store`, never saved in Drive / files, no file id). In B4, render the snapshot with
   `renderInstrumentJobs` inside the begin transaction before committing. A fit error rolls back the
   attempt and leaves the leaf reserved. The browser opens the print dialog after successful delivery.
4. The screen then asks one question with three big answers:
   - **"Bien imprimé"** -> leaf `printed`. The client submits the SHA-256 of the PDF it received.
   - **"Rien n'est sorti / mauvais papier"** -> retire the leaf as `spoiled` with the answer `nothing_out`.
     A lost PDF response follows this flow. The register identifies the attempt after the screen reopens.
   - **"Raté sur le chèque"** or **"perdu"** -> mark the leaf `spoiled` or `lost`, record the reason and
     optional photo. Keep a spoiled leaf marked « ANNULÉ ». Report a lost leaf to the bank. The issuer
     confirms the new number and records a reprint reason before receiving a replacement PDF.
   Retiring a printing or printed leaf requires the issuer’s current 60-minute PIN window. An OK receipt can be confirmed without a PIN.
   No answer (page closed) -> the leaf stays `printing`; nothing else can use it until someone answers.

### 3.6 Batch printing

- From a selection of prepared cheques of the same book: leaves are given in rising order; one PDF with
  one page per cheque, in the order of the leaves.
- Before: "premier n° 4471203, dernier n° 4471212, 10 chèques" + tick. After: "Tous bien imprimés" or mark
  the bad ones one by one (each bad one: untouched or spoiled, as above).
- Limit 25 per batch (one book). LCN: same. A batch never mixes books or layouts.
- Printers pull loose cheques badly: the help picture recommends feeding detached leaves one by one unless
  the printer has a tray that takes the size. This is a field fact to learn in the pilot (section 9).

### 3.7 Reprint rules

| Leaf state | Print again? |
|---|---|
| reserved, never sent to the printer | B4 first live print requires the issuer’s PIN |
| printing | answer the outstanding job. A lost delivery requires retiring the leaf with a reason |
| answered "rien n'est sorti", spoiled or lost | replace on a fresh leaf with `cheques.issue`, **PIN**, the original job ID and a recorded reason |
| printed (confirmed) and not given | the same replacement retires the confirmed leaf, preserves the frozen paper and records both leaf numbers |
| used (given) | never. Lost paper = opposition at the bank, then a new cheque on a new leaf |
| retired physical number | never reused |

A leaf number can never be attached to a second paper: unique index on the leaf, and the leaf row is the
lock (`FOR UPDATE`) of every print and issue.

---

## 4. Data model

All tables: `company_id` with composite foreign keys, owner `app_owner`, RLS on and forced, no direct
write for `app_user` (writes only through SECURITY DEFINER functions that call `app.require_permission`),
`audit_row` trigger, no DELETE. Money in integer centimes. Names below are a plan; the builder checks them
against the conventions of 0167 / 0262.

### 4.1 Tables

**`instrument_books`** — a cheque book or an LCN book.
`id`, `company_id`, `kind` (cheque | lcn), `bank_account_id` -> `bank_accounts`, `series` (text, may be
empty), `first_number`, `last_number` (digits text, same length, last >= first, at most 500 leaves),
`layout_id`, `received_on`, `status` (active | finished | closed), `note`, created by / at.
Refused: a range that overlaps another book of the same bank account, kind and series (`number_taken`).

**`instrument_leaves`** — one row per paper leaf, created with the book.
`book_id`, `number` (text), `state`: `free` | `reserved` | `printing` | `printed` | `used` | `spoiled` |
`lost`; `issued_instrument_id` (null when free); `spoiled_reason`, `spoiled_by`, `spoiled_at`,
`photo_file_id` (optional photo of the voided leaf).
Unique (`company_id`, `book_id`, `number`). Allowed moves only:
free -> reserved -> printing -> printed -> used; reserved -> free (draft dropped, never sent to a
printer). Printing or printed can move to spoiled or lost. Nothing out counts as spoiled.
Free or reserved can move to spoiled or lost, or to used for a handwritten handover.

**`issued_instruments`** — the paper we write.
`id`, `kind`, `book_id`, `leaf_id` (unique when not null), `bank_account_id`,
target: `supplier_id` | `expense_id` | neither (free beneficiary), `payee_name` (as printed),
`amount_centimes` (> 0), `words_lang` (fr | ar), `words_text` (frozen at print), `place`, `issue_date`
(printed date), `due_date` (LCN: required; cheque: the agreed cashing day, optional, tracking only),
`cause` (LCN), `drawer_name`, `drawer_address` (LCN), `handwritten` (bool),
`state`: `prepared` | `printed` | `given` | `cancelled`,
`payment_id` -> `payments` (set at given, supplier target only),
`outcome` (only when there is NO payment: `cashed` | `rejected` | `cancelled`, with `outcome_on`),
`reject_reason`, `notice_received_on`, given by / at / to whom (`given_to` text, optional photo of the
signed receipt), prepared / printed / cancelled by / at.

**`issued_instrument_allocations`** — which bills a prepared paper will pay: `issued_instrument_id`,
`document_id` (supplier invoice or supplier opening), `amount_centimes`. Copied into the payment's
allocations at given, then kept as history.

**`print_jobs`** — every attempt: `issued_instrument_id` (null for a test), `leaf_id`, `layout_id`,
`layout_version`, `printer_profile_id`, `snapshot` jsonb (every field exactly as drawn, offsets used),
`sha256` of the PDF, `result` (pending | ok | nothing_out | spoiled | test), `requested_by / at`,
`answered_by / at`, `reprint_reason`. A delivered live job is immutable. The leaf stores its first print
answer, signer and time. A later loss or spoil keeps the original answer and adds its own disposition
and evidence. Specimens keep the existing confirmation fields on their jobs.

**`instrument_layouts`**, **`printer_profiles`** — section 3. Global layouts have `company_id` NULL and are
readable by every member, writable by nobody from the app (shipped by migration / admin CLI).

**`payees`** — transfer beneficiaries.
`id`, `supplier_id` (nullable: a payee may be a non-supplier), `name`, `bank_name`, `rib_key_id`,
`rib_enc`, `rib_last4`, `rib_key_ok` (bool: the key check passed), `rib_changed_at`, `rib_changed_by`,
`active`. RIB sealed by the API with the company file key, exactly like `bank_accounts` (0262); the table
is not readable by `app_user`; a read function returns the masked RIB (`•••• 1234`). The clear RIB leaves
the API only inside a transfer-order PDF. Audit snapshot without the cipher (as
`app._bank_account_audit_snapshot`).

**`transfer_orders`** + **`transfer_order_lines`**.
Order: `bank_account_id` (debited), `status` `draft` | `issued` | `sent` | `executed` | `rejected` |
`cancelled`, `number` / `display_number` (`OV-YYYY-NNNN`, given at `issued`, counter of 0003),
`execution_date` wished, `executed_on`, `total_centimes`, `words_text`, `sent_how` (agency | email | web
banking note), created / issued / sent / executed by / at.
Line: `payee_id`, `payee_name`, `rib_last4`, **`rib_enc` copy frozen at `issued`** (the order must keep
the RIB it was signed with even if the payee changes later), `amount_centimes`, `reason`, `supplier_id`,
allocations to bills (child rows as for instruments), `payment_id` (set at executed).

`bank_accounts` change: the RIB stays opaque for old rows; new and edited accounts used for printing must
be 24 digits (the transfer order prints our full RIB). A bank account without a valid RIB can still own a
cheque book, not a transfer order.

### 4.2 Lifecycle and what each step does

| Step | Function (plan name) | Permission | PIN | Effect |
|---|---|---|---|---|
| Prepare | `issued.save` | `cheques.prepare` | no | row `prepared`; bills reserved (4.3); a leaf may be reserved now or at print |
| Print | live begin → PDF → print answer | `cheques.issue` | **yes at live begin** | reserved → printing → printed, spoiled or lost. Snapshot and words frozen |
| Replace a leaf before handover | live begin with previous job ID, new number and reason | `cheques.issue` | **yes** | one new job on a fresh leaf. Original number and disposition kept |
| Give | `issued.give_once` (clientEventId) | `cheques.issue` + `supplier_payments.record` | **yes** | supplier target: calls the existing recorder (`app._record_payment` path: method cheque / lcn, instrument number = the leaf number, bank name = the account's bank, due date, allocations) -> payment `recorded` -> ledger posts (0305). Leaf -> `used`. Expense / free target: no payment, state `given` |
| Cashed | existing `supplier_payments.set_status(cleared)` or bank match `clear` (0270) | as today | as today | payment `cleared`; ledger Dr 51419 / Cr bank. No-payment papers: `issued.set_outcome(cashed)` |
| Rejected | existing `set_status(bounced)` / bank match `bounce` | as today | as today | payment `bounced`, allocations released, bill owed again; alarm to the owner; reason kept on the instrument |
| Cancel before given | `issued.cancel` | `cheques.issue` | **yes if the leaf was printed** | prepared: leaf back to free (never printed) ; printed: leaf `spoiled` |
| Cancel after given | existing `set_status(cancelled)` (recorded -> cancelled only) | as today | as today | payment `cancelled`, leaf stays `used`; "cheque given back and torn" |
| Declare handwritten | `issued.declare_handwritten` | `cheques.issue` | yes when it records a payment | leaf free -> used, instrument `given`, `handwritten = true` |
| Spoil / lose a free leaf | `leaves.void` | `cheques.issue` | **yes** | leaf `spoiled` / `lost`; lost shows "faire opposition à la banque" |

The single source of truth for "cashed / rejected / cancelled" is the **payment** when there is one, the
`outcome` column only when there is none. A view / read function hides that difference from the screens.

`payments.paid_on` cannot be in the future (0033): at "given" it is the day the paper is handed over. The
date printed on the paper is `issue_date`. B2 rejects future issue dates. An LCN can have a later maturity
in `due_date`. A cheque's agreed cashing day is tracked separately and never substitutes for its issue date.

### 4.3 No double payment

- A bill counted on a live prepared / printed instrument or on a live transfer-order line (draft, issued,
  sent) is **reserved** for that amount. Its open amount shown to the payer = open (as today) - reserved.
- A second paper for more than the rest -> `over_allocated` (same code as today) with the name of the
  paper that holds it. Dropping or cancelling the first frees it.
- While a cheque or LCN holds any part of a bill, the ordinary money-out recorder refuses allocations to
  that bill with `over_allocated`, including allocations added to an existing payment. A handover settles
  its own saved lines through the payment linked to the paper. Cancelling the last reservation reopens the bill
  to ordinary payments.
- Bills and the supplier screen show a small badge "Chèque préparé / imprimé" or "Virement en cours".
- Reservation is a read (`app.document_reserved(document_id)`) over the two allocation tables; the
  existing open-amount functions are not restated — the new prepare / issue functions add the check.

### 4.4 Gaps in the book

When the leaf really in the hand is not the next free one, the screen forces an answer for every skipped
leaf: "écrit à la main" (declare amount, beneficiary, date -> handwritten instrument), "abîmé" (spoiled),
"perdu" (lost). A book is `finished` when no leaf is free. The register always shows every number.

Old hand-typed supplier cheques (`supplier_payments.record` with a free-text number) keep working and
stay valid. Once a company has an active book, the web form for a supplier payment by cheque / LCN opens
the new flow instead; the API op itself is not removed. A ledger-check row lists outgoing cheque / LCN
payments with no leaf while a book exists (for the accountant), instead of a hard block in v1.

### 4.5 Permissions, RLS, audit

New permission codes (few on purpose):
- `cheques.prepare` — requires `supplier_payments.view`. Draft cheques, LCN, transfer orders; propose a
  payee without RIB change. Templates: admin, office.
- `cheques.issue` — requires `cheques.prepare` and `supplier_payments.record`. Books, leaves, printing,
  giving, cancelling, printer profiles, company layout copies, payee RIB, issuing and sending transfer
  orders. Template: admin only (as supplier payments today, DECISIONS 2026-11-17).
- Reads: `supplier_payments.view` (company wall first). `comptable_lecture` (0771) reads everything here,
  writes nothing (0902 already guards read-only roles).
- Shop-safe: none. Connector-safe: none (an AI connector must never print or issue a cheque).

Audit: every table audited; `print_jobs` is append-only except its answer; RIB never in an audit snapshot
(0409 masking rule extended to `payees` and `transfer_order_lines`); each PDF with a clear RIB leaves an
audit row (who, which order).

**PIN** (the rule: rare, high-stakes, one PIN lasts 60 min sliding — a batch of 20 cheques is one PIN):
B4 live print, give / issue (it creates the payment), reprint of a confirmed leaf, cancel a printed leaf,
void / lose a leaf, add or change a payee's RIB, transfer order `issued` and `executed`. Preparation,
specimen printing, calibration, book creation, exports and reads do not request a PIN.

---

## 5. Ledger and bank reconciliation

### 5.1 Postings — nothing new for supplier papers

| Event | Entry (existing, 0305) |
|---|---|
| Prepared, printed, spoiled, cancelled before given | none |
| Cheque given to a supplier (payment `recorded`) | Dr supplier (4411) / Cr `cheques_issued` (51419) — journal BQ, day = `paid_on` |
| Cheque cashed (`cleared`) | Dr 51419 / Cr `bank` (5141) on the bank's day |
| Cheque rejected or cancelled after given | Dr 51419 / Cr supplier (the debt is back) |
| LCN given (`recorded`) | Dr supplier (4411) / Cr `supplier_notes` (4415, partner) |
| LCN paid at due date (`cleared`) | Dr 4415 / Cr bank |
| LCN unpaid / cancelled | Dr 4415 / Cr supplier |
| Transfer order executed | one supplier payment per line, method `transfer`, `cleared` at once: Dr supplier / Cr bank on `executed_on` |
| Transfer order draft / issued / sent / rejected | none |

- Cheque for an **expense**: the expense posts itself at confirmation (paid from bank, existing). The
  instrument is tracking only, no entry of its own. Question 6: should an expense paid by a cheque not yet
  cashed sit in 51419 instead of the bank? Today it hits the bank at once; unchanged in v1.
- **Free beneficiary** (owner, tax office, salary, CNSS...): no automatic entry in v1; the paper is
  listed in a ledger-check row "chèques émis sans pièce" until the accountant books it (journal entry) or
  links it. Question 7.
- The existing treasury checks (`cheques_issued`, `notes_issued`, 0305) keep their meaning because the
  payment rows are created by the same recorder.
- Bank charges on unpaid papers: not here (accountant entry, 61472).

### 5.2 Bank reconciliation

- Matching already looks for the payment's `instrument_number` as a word of the bank line label and
  proposes `clear` (0269 / 0270). The leaf number written by the bank in the CMC7 line (7 digits) is now
  exactly what we store, so matching gets better with no change.
- New, small: proposals also offer (a) a **transfer order** for a line whose amount equals the order total
  (one bank line -> one `bank_matches` row per payment of the order; the table already allows several
  rows per line), and confirming it moves the order to `executed` when it was only `sent`; (b) a no-payment
  instrument (expense or free) -> sets its `outcome` to `cashed`.
- A returned issued cheque on the statement: existing `bounce` action; the instrument takes the reason.
- New read "chèques en circulation" per bank account: sum of issued cheques given and not cashed, next to
  the last statement balance (0268) -> the warning before giving a new cheque (information, not a block).

---

## 6. Screens (phone first, 375 px, FR + AR RTL)

App place: Comptabilité › Fournisseurs › **Chèques et effets** (new), plus entry points from a supplier
bill ("Payer") and from the existing Portefeuille. Words kept to a minimum; every state has a colour and a
shape (existing `Shape` component), every action a picture.

**For a worker who reads badly** (role office with `cheques.prepare`, or the owner on the phone):
1. **Home = three big tiles with pictures**: a cheque, an effet, a transfer arrow. Under them one line:
   "À payer cette semaine" with the count and the total.
2. **Who?** Supplier cards with logo / photo and the amount owed, most urgent first (days since the
   invoice shown as a coloured bar: green under 45, orange 45-60, red over 60; second scale to 120 when a
   delay is agreed). Voice search by name (existing voice path) is allowed, not required.
3. **What?** The supplier's open bills as cards with a tick; the total grows at the bottom in big digits.
   For a free amount: a number pad.
4. **Check** — a **drawing of the real cheque** (the bank's colours, the layout's own boxes) filled as it
   will print: amount in digits, the words, the name, the date. A loudspeaker button **reads the amount
   and the name aloud** (French or Darija / Arabic voice, existing TTS) — the person checks by ear.
   A switch FR / ع for the language of the words.
5. **Done**: "Préparé" with a green tick. The office / owner prints later. On the phone the print button
   appears only when the phone has a confirmed printer profile; otherwise "Imprimer au bureau".

**Printing (desktop first, also tablet)**: the wizard of 3.5 — one step per screen: picture of how to put
the leaf, the big number to tick, Print, then the three answers as three large coloured buttons with
pictures (green tick / grey empty tray / red torn cheque). Batch: a list with one tick per leaf.

**Giving**: a list "Imprimés, pas encore remis"; tap a paper -> "Remis à …" (name, optional photo of the
signed receipt or of the cheque itself for the file) -> PIN if the window is closed -> done.

**Following** (the Portefeuille, direction "Fournisseurs", already a kanban): columns Préparé · Imprimé ·
Remis · Encaissé · Impayé · Annulé. The red column sends a notice to the owner.

**The book** ("Carnets"): each book as a strip of small squares, one per leaf, coloured by state (white
free, blue printed, green cashed, red rejected, grey crossed spoiled). Tap a square = that leaf's story.
"Nouveau carnet": pick the bank account, type or photograph the first leaf number, choose 25 / 50 / other.

**Alerts** (existing notification area): bill reaching day 60 / 120 within N days; LCN falling due this
week (ours: "prévoir la provision", with the total per bank account); issued cheque not cashed after 30
days; cheques in circulation above the last bank balance; any unpaid paper.

**Transfer order**: pick payees (cards), amounts from bills, one screen showing the A4 letter, Print or
PDF; then "Envoyé à la banque" and later "Exécuté" (or automatically from the bank statement).

**Settings (owner / admin, desktop)**: printer profiles and calibration, layouts, payees.

RTL: the cheque drawing is NOT mirrored (a cheque is a physical object); only the surrounding screen is.
Digits stay Western (as on Moroccan cheques).

---

## 7. Golden tests

### 7.1 Amount in words — French (server function; cheque formatting adds the capital letter)

| Centimes | Expected |
|---|---|
| 40 | quarante centimes |
| 100 | un dirham |
| 101 | un dirham et un centime |
| 7 171 | soixante et onze dirhams et soixante et onze centimes |
| 8 000 | quatre-vingts dirhams |
| 8 100 | quatre-vingt-un dirhams |
| 9 100 | quatre-vingt-onze dirhams |
| 20 000 | deux cents dirhams |
| 20 100 | deux cent un dirhams |
| 100 000 | mille dirhams |
| 8 000 000 | quatre-vingt mille dirhams |
| 20 000 000 | deux cent mille dirhams |
| 100 000 000 | un million de dirhams |
| 100 000 100 | un million un dirhams |
| 200 000 000 | deux millions de dirhams |
| 99 999 999 | neuf cent quatre-vingt-dix-neuf mille neuf cent quatre-vingt-dix-neuf dirhams et quatre-vingt-dix-neuf centimes |
| 123 456 789 | un million deux cent trente-quatre mille cinq cent soixante-sept dirhams et quatre-vingt-neuf centimes |
| 0, negative | refused (`invalid_amount`): a cheque of zero does not exist |

These follow the rules already tested for 0103; the builder runs them against `app.amount_in_words` first
and reports any that differ before writing code.

### 7.2 Amount in words — Arabic (proposed pending sign-off)

Ali checks the [sample of 64 amounts](../../reviews/cheque-mots-arabe-echantillon.md). It includes the
zero cheque rejection. After acceptance, the lead records the signer, date and signed document using
the existing migration-login CLI. The evidence applies to all companies. An identical retry is safe.
Company owners can read the resulting availability but cannot sign.

```text
npm --prefix api run set-legal-parameter -- --verify --code cheque_words_ar_confirmed --valid-from 2026-12-01 --verified-by "<signer>" --verified-at "<ISO timestamp with timezone>" --verified-doc "<signed document reference>"
```

| Centimes | Proposed |
|---|---|
| 50 | خمسون سنتيما |
| 100 | درهم واحد |
| 200 | درهمان |
| 300 | ثلاثة دراهم |
| 1 100 | أحد عشر درهما |
| 1 200 | اثنا عشر درهما |
| 2 100 | واحد وعشرون درهما |
| 10 000 | مائة درهم |
| 10 100 | (reviewer picks) مائة ودرهم واحد |
| 20 000 | (reviewer picks) مائتا درهم |
| 100 000 | ألف درهم |
| 200 000 | (reviewer picks) ألفا درهم |
| 300 000 | ثلاثة آلاف درهم |
| 1 100 000 | أحد عشر ألف درهم |
| 123 456 | ألف ومائتان وأربعة وثلاثون درهما وستة وخمسون سنتيما |
| 100 000 000 | مليون درهم |
| 200 000 000 | (reviewer picks) مليونا درهم |

Same list in both languages for every test amount; a property test checks 10 000 random amounts for:
never empty, no double spaces, same text from the database function and (if a client preview exists) from
the client — better: **no client implementation at all**, the preview asks the server.

### 7.3 Layout positions (PDF made with `compress: false`, as the existing PDFs, so tests read operators)

- Page box: A4 = 595.28 x 841.89 pt; exact cheque = 496.06 x 226.77 pt; exact LCN = 566.93 x 297.64 pt.
- For a fixture layout (test values, not a real bank): each field's text origin within 0.05 mm of
  (`x + dx`, `y + dy`) after the profile's placement and rotation — one test per `feed_align` and `rotate`.
- Offset: `dx = +1.5 mm`, `dy = -0.5 mm` moves every operator by exactly 4.25 pt and -1.42 pt.
- For every shipped layout, verify the complete calibrated and nudged boxes fit inside the form, above
  the bottom 16 mm (plus the 1 mm design margin). Test the physical bounds on the exact sheet and A4
  carrier. Keep marks off the stub and the magnetic band, including on calibration sheets.
- No image, line, rectangle or crossing bars in a real print. A test print has registration marks and
  the word SPÉCIMEN inside the printable area. Verify that cheque figures start flush left and that
  « non endossable » appears only for an enabled box.
- The cheque number, any RIB of ours, and the signature never appear in a cheque / LCN PDF text.
- Supplier LCN fixture with distinct supplier, beneficiary and client names: the supplier's name and
  address print in zone 3 at the drawer font size, and the beneficiary prints in zone 4. Check the
  rendered bounds after placement and calibration. No printed mark may enter zones 10, 14 or 17.
- Words on two lines: a 110-character amount wraps at a word boundary; a 200-character one shrinks to
  7 pt then fails `words_too_long`; the filler reaches the end of the box.
- Arabic words: right-aligned in the box, shaped (through `arabic.ts`), digits untouched.
- Identical snapshots render identical bytes. Each live attempt freezes a random delivery ID in its
  PDF metadata. A previous PDF for the same amount and payee cannot confirm a replacement leaf.
- Layout validator: a box entering the bottom 17 mm, a box outside the form, a font under 6 pt -> refused.

### 7.4 Number reuse and leaves

- Two books with overlapping ranges on the same account / kind / series -> `number_taken`.
- Two prepared papers race for the same leaf (two connections) -> one wins, the other gets the next leaf.
- Leaf printed then "raté" -> `spoiled`; the same paper takes the next leaf; the spoiled number can never
  be reserved again (attempt -> `instrument_unavailable`).
- After « Rien n’est sorti » or a lost response, the old number is retired. A replacement has its own
  number and job, and the register retains both reasons. The original PDF cannot be downloaded again.
- Replacing a confirmed leaf requires its previous job ID, a reason and a fresh PIN. A handed-over paper
  refuses replacement with `invalid_transition`.
- Print with the page closed (no answer) -> leaf `printing`; preparing another paper skips it; the list
  "à confirmer" shows it.
- Skipping a leaf forces the three-way answer; handwritten declaration creates a payment once
  (same clientEventId twice -> same id).
- Other company's book / leaf / layout copy -> `not_found`; role without `cheques.issue` -> `forbidden_role`.

### 7.5 Lifecycle and money

- Prepare on two bills -> both reserved; a second paper on the same bill for the full amount ->
  `over_allocated`; cancel the first -> free again.
- Give -> exactly one `payments` row (out, cheque, `recorded`, instrument number = leaf number,
  allocations as prepared), ledger entry Dr supplier / Cr 51419; the bill shows "en paiement" (0074).
- Cashed by bank match `clear` -> payment `cleared`, entry Dr 51419 / Cr bank, instrument shows Encaissé.
- Rejected -> allocations released, bill open again, owner notice created, reason stored.
- Cancel after given (torn) -> payment `cancelled`, leaf still `used`, number not reusable.
- Give twice with the same clientEventId -> one payment; with another event id -> `already_decided`.
- LCN: due date required; given -> Dr supplier / Cr 4415; paid -> Dr 4415 / Cr bank.
- Expense target: give creates no payment and no entry; outcome `cashed` by hand or by bank match.
- A period closed in the ledger: giving with a `paid_on` in it is refused as today (the "late = refuse"
  rule of 0305) and the paper stays `printed`.
- Transfer order: RIB with 23 digits refused; bad key -> warning flag `rib_key_ok = false` (hard error
  once 2.8 is confirmed); payee RIB changed after the order was issued -> the order still prints the old
  RIB; executed -> one cleared transfer payment per line, total = order total; executed twice -> once.
- Totals of the order in words = words of the sum of the lines.
- RLS: `app_user` cannot select `payees.rib_enc`; the audit log holds no RIB.

---

## 8. Build blocks

Sizes: S = up to half a day of builder time, M = about a day, L = two to three days. Every block = one PR
with its tests; "MONEY" = Fable review before merge (money, numbers on a cheque, RIB). Order matters:
B1-B3 can run in parallel; never two builders on the same file.

| # | Block | Migration | Size | Review |
|---|---|---|---|---|
| B0 | **Paper first**: collect and scan forms, measure 2 banks, sign the Arabic golden list, confirm the open facts. No code. | — | M (people time) | Ali + accountant |
| B1 | Arabic amount in words (`app.amount_in_words_ar`), cheque word formatting, RIB 24-digit and key functions (pure), golden tests FR + AR | 0990 | M | **MONEY** |
| B2 | Books, leaves, `issued_instruments`, allocations, permissions, prepare / cancel / void, reservation read, contract ops | 0991 | L | **MONEY** |
| B3 | Print engine, global Arabic sign-off and real-leaf calibration. HTTP streams scale and position specimens only. | 0992 | L | normal + security look at the route |
| B4 | PIN-checked live print, answers, reprint with recorded `reprint_reason`, spoil, give via the payment recorder, handwritten papers, outcomes and lifecycle tests | 0993 | L | **MONEY** |
| B5 | Web: Chèques et effets (home, prepare, cheque drawing, print wizard, give, book strip), FR + AR, 375 px, Portefeuille columns | — | L | QA + visual baselines |
| B6 | Web: printer calibration and layout nudge (desktop) | — | M | QA |
| B7 | Payees with sealed RIB (API sealing as bank accounts), RIB change guard, bank account 24-digit rule | 0994 | M | **MONEY** (security) |
| B8 | Transfer orders: tables, numbering, issue / sent / executed, A4 PDF (single and grouped), web screens | 0995 | L | **MONEY** |
| B9 | Alerts and reads: bills near day 60 / 120, LCN due, cheques in circulation vs bank balance, stale cheques | 0996 | M | normal |
| B10 | Bank reconciliation link (transfer order and no-payment instrument proposals) + ledger-check rows | 0997 | M | **MONEY** |
| B11 | Remittance slip PDF + cover letter for `bank_deposits` (received papers), PDF kind added | 0998 (only if a read is missing) | S | normal |
| B12 | Excel exports of the registers (totals as live SUM formulas) | — | S | normal |
| — | Spare for fixes found in review | 0999 | — | — |

Minimum sellable slice: B0 + B1 + B2 + B3 + B4 + B5 + B6 (cheques and LCN printed and tracked). Transfer
orders (B7, B8) are the second slice. Rough total: 12-16 builder days plus the paper work, which is the
real schedule risk.

Final review (Fable) before the feature is switched on for any company: a real cheque and a real LCN of
each supported bank printed by a non-developer following only the screens.

---

## 9. Open questions and the physical test

### 9.1 For Ali

1. **Which banks first?** Proposal: Mon Atelier's bank + the two most common among target clients. Each
   supported bank costs measuring and a field test; "all banks" on day one is not honest.
2. **Phone printing**: accept "prepare and follow on the phone, print from the office PC" for v1? Phone
   printing only after that phone passes the test sheet.
3. **Post-dated cheques**: resolved on 1 December 2026. A future issue date blocks saving (§3.3 and §4.2).
4. **Who may issue**: admin only (as supplier payments today), or also a trusted office role?
5. **Word export**: needed, or is Excel + PDF enough?
6. Selling claim: "works with every bank" must wait for field tests; until then "banques testées : …".

### 9.2 For the accountant

1. Resolved for B3. The supplier is the LCN drawer. See §2.2 for the signature zones.
2. Law 69-21: with an LCN or a post-dated cheque, which day is the payment day for the declaration?
3. Expense paid by cheque not yet cashed: bank at once (today) or through 51419?
4. Cheques to non-suppliers (owner, taxes, CNSS, salaries): which account should hold them until booked —
   leave them to a manual entry (v1), or post to a waiting account?
5. Several bank accounts: is one ledger bank account per company acceptable for the pilot?
6. Rejection reasons to offer in the list (as printed on real bank advices).
7. Arabic wording of amounts: sign the list of 7.2 (and the four open choices of 2.4).
8. Transfer order: does the client's bank accept a signed letter, or only its own form?

### 9.3 Still UNCONFIRMED (must be closed in B0, or stay soft in the product)

- Field coordinates of every bank form (none exist in any official text).
- RIB key formula and field order (circular 8/G/92 not found).
- LCN identifier length.
- Day counts for cheque prescription.
- pdfkit `PrintScaling` support and how Chrome, Edge, Firefox, Android and iOS treat it.
- CGI art. 193 / 11-II wording for 2026; any 69-21 circular after 2023.
- Transfer order content and whether banks take a free letter; all international transfer rules.
- Whether office laser / inkjet printers of clients feed a loose 175 x 80 leaf reliably (the size is
  small; some printers have a minimum paper length).

### 9.4 Physical test kit (B0)

Collect, per bank, **cancelled or specimen** papers — never a live signed cheque:
- 2 cheque leaves (one to scan at 600 dpi with a ruler in the picture, one to print on), with the stub
  side visible; note whether the book is "barré non endossable";
- 2 LCN leaves, same;
- the bank's own transfer order form, if it has one, and the answer to "do you accept a letter?";
- one bank advice of an unpaid cheque / LCN (for the reason wording), details hidden.

Banks, in order: the pilot's bank first, then Attijariwafa bank, Banque Populaire, Bank of Africa, CIH
Bank, Crédit du Maroc, BMCI, Saham Bank (ex Société Générale Maroc), Crédit Agricole du Maroc, Al Barid
Bank. Two banks are enough to start B3; each further bank is half a day of measuring plus a test.

Printers: at least one laser and one inkjet, one with a centre manual feed and one with a side feed. Test
method: photocopy the blank leaf onto 90 g paper, cut to size, print on the copies until the position is
right, then ONE real leaf per bank (afterwards written "ANNULÉ" and kept). Pass = every field inside its
zone, nothing in the bottom 16 mm, the 100 mm line measures 100 mm, twice in a row, by a person who is
not a developer.

### 9.5 Risks

- **Per-bank layouts are the product.** Software is two weeks; trust on paper is the pilot. Plan B0 early.
- **Browser scaling**: one hidden "fit to page" shifts everything by millimetres. Mitigated by the scale
  sheet; not removable.
- **A cheque printed wrong costs a leaf and looks unprofessional.** Hence copies first, and the
  three-answer question.
- **RIB fraud** (a changed beneficiary RIB) is the classic theft: PIN, audit, frozen RIB on issued orders,
  and the "RIB changé il y a N jours" warning are not optional.
- **Two paths for supplier cheques** (old typed form, new flow) until the old one is retired: watched by
  the ledger-check row.
- **Arabic words wrong on a cheque** = a refused cheque. No Arabic printing before the signed list.
