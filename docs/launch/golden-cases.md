# Golden Money & VAT Reference Cases (R3 Accountant Sign-Off)

**MONEY - Fable review**

> **Purpose**: Hand-computed arithmetic reference pack for Mosaid's money, VAT, discounting, payment allocation, portfolio, CGI 2026 RAS withholding, BTP décompte rules, Calculateur de devis, and 2026 Moroccan payroll rules. Every G01–G21 case below is executed verbatim against the real Fastify HTTP API (`/v1/op/...`) and PostgreSQL 16 in [`api/test/release-golden.test.ts`](../../api/test/release-golden.test.ts) and asserted to the **exact centime** (`1 MAD = 100 centimes`). Refreshed on **2026-12-07** for `freeze-F7` (`f391f3e8`): all 21 cases (including G16b `#95` and G17b `#103`) are ordinary passing `green` tests (zero `it.fails` remain), and post-Dec-2 golden & money verification suites are documented below.
>
> **Synthetic data only**: All companies, customers, suppliers, ICE/IF numbers, and document amounts are synthetic test fixtures.
>
> **Rounding convention**: PostgreSQL `round(numeric)` — **half away from zero** (`+0.5 → +1`, `-0.5 → -1`).
>
> **Per-rate VAT rounding (W3-A4 / migrations `0735`–`0737`, EN 16931 `BR-CO-17`)**:
> - **HT mode** (`prices_include_vat = false`): each line HT is rounded once (`round(qty × unit_price)` or `round(qty × list_price × (10000 - discount_bp) / 10000)`). Per VAT rate, `rate_vat = round(sum(line_ht) × rate_bp / 10000)`. Any delta against `sum(init_line_vat)` is distributed `±1 centime` per line ordered by `line_ht DESC, position ASC`.
> - **TTC mode** (`prices_include_vat = true`): each line TTC is fixed (`round(qty × unit_price)` or `round(qty × list_price × (10000 - discount_bp) / 10000)`). Per VAT rate, `rate_vat = round(sum(line_ttc) × rate_bp / (10000 + rate_bp))`, `rate_ht = sum(line_ttc) - rate_vat`. Any delta against `sum(init_line_vat)` is distributed `±1 centime` per line ordered by `line_ttc DESC, position ASC`, adjusting `line_ht = line_ttc - line_vat`.
>
> **Moroccan VAT 2026 allow-list (DGI Note Circulaire 737 / migrations `0650`–`0653`)**:
> - Documents dated `>= 2026-01-01` allow `{20%, 10%, 0%}` only (`14%` and `7%` raise `vat_rate_retired`).
> - G01 enables the application’s legacy rates (7% / 14%) to check arithmetic on historical records. Its fixture date selects the historical code path. Actual rates during the 2024–2025 phase-in depended on the goods or services.

---

## Three balances reconciled (all green in `freeze-F7`)

All figures below are in centimes. All three historical discrepancies (`G08b · #127`, `G16b · #95`, `G17b · #103`) have been fixed and now run as ordinary passing `green` tests in [`api/test/release-golden.test.ts`](../../api/test/release-golden.test.ts) (zero `it.fails` remain). Fable checked G01–G18 to the centime; G19–G21 extend that worksheet; the accountant gave OK on G01–G21 on 2026-12-02.

| Case | Arithmetic for the expected balance | Amount returned by the API (`freeze-F7` — all green) |
| --- | --- | --- |
| G08b · #127 | On 28 February the original 50 000 was fully allocated. Invoice open = 120 000 − 50 000 = **70 000**. Advance unallocated = 50 000 − 50 000 = **0**. | **70 000 open, 0 unallocated** (fixed by `#187`). Previously counted both allocations (`30 000` / `−40 000`). |
| G16b · #95 | Invoice 1 200 000 − bank transfer 1 000 000 − certified withholding 200 000 = **0** due. | **0 due** (fixed by PR `#173`, migration `0900_customer_statement_ras`: statement adds a `ras` credit line of `200 000`). Previously left `200 000` due. |
| G17b · #103 | Billed 27 600 000 − paid 8 640 000 − still held 1 476 000 = **17 484 000** outstanding. | **17 484 000 outstanding** (fixed by PR `#265`, migrations `1140`/`1141`: `app.contract_dossier` subtracts only `retenue` still held). Previously deducted the released `960 000` and showed `16 524 000`. |

## Summary Table (R3 Accountant Sign-Off)

| Code | Domain | Scenario Summary | Key Expected Figure(s) (centimes / MAD) | API Test Status | Accountant OK |
|------|--------|------------------|-----------------------------------------|-----------------|---------------|
| **G01** | Multi-rate VAT | 5-rate invoice with legacy-rate arithmetic (7% / 14%) alongside 20%, 10% and 0% Art. 92, HT mode (`2025-12-15`) | HT `129 350 c` (`1 293,50 DH`), VAT `12 070 c` (`120,70 DH`), TTC `141 420 c` (`1 414,20 DH`) | green | OK (2026-12-02) |
| **G02** | Half-away-from-zero rounding | Exact `.xx5` ties (`1.5×333`, `2.5×111`, `1005×10%`), per-rate tie-break, odd bp discounts (`3.33%`, `1.25%`) | Part A: HT `4 011 c`, VAT `702 c`, TTC `4 713 c`; Part B: HT `3 098 c`, VAT `600 c`, TTC `3 698 c` | green | OK (2026-12-02) |
| **G03** | Line discounts (GA-09) | Single-round line discounts (`4×4,20`, `2.5×3,33`, `1000×4,20` at `6%`), zero 2,00 DH drift | HT `397 162 c` (`3 971,62 DH`), VAT `79 432 c` (`794,32 DH`), TTC `476 594 c` (`4 765,94 DH`) | green | OK (2026-12-02) |
| **G04** | Document-wide discount | Every-item `10%` price list rule across 20%, 10%, 0% VAT rates | HT `11 230 c` (`112,30 DH`), VAT `1 006 c` (`10,06 DH`), TTC `12 236 c` (`122,36 DH`) | green | OK (2026-12-02) |
| **G05** | Combined line + global discounts | Global `5%` + item `12%` + stacked manual `14,5%` across 20% & 10% rates with `+1 c` per-rate VAT shift | HT `13 149 c` (`131,49 DH`), VAT `1 775 c` (`17,75 DH`), TTC `14 924 c` (`149,24 DH`) | green | OK (2026-12-02) |
| **G06** | HT vs TTC company | Equal gross equivalence, TTC `3×0,03` per-rate `-1 c` shift, TTC discounted `3×4,20 @ 7%` | Equiv: `15 000 / 2 500 / 17 500 c`; `3×0,03`: `7 / 2 / 9 c`; TTC disc: `977 / 195 / 1 172 c` | green | OK (2026-12-02) |
| **G07** | Partial & multi-invoice payments | 2 invoices (`120 000` + `88 000 c`), partial `33 333 c` + split `120 000 c` (`86 667` + `33 333`) | Open `FA-1 = 0 c` (`paid`), `FA-2 = 54 667 c` (`partial`), Aging & Statement = `54 667 c` | green | OK (2026-12-02) |
| **G08** | Customer advance (acompte) | Unallocated `50 000 c` → invoice `120 000 c` → allocate `50 000` → release → re-allocate `40 000` | On 28 February the invoice had `70 000 c` open and the advance had `0 c` unallocated. Today the figures are `80 000 c` and `10 000 c`. The statement closes at `70 000 c`. | green | OK (2026-12-02) |
| **G09** | Credit note WITH stock return | 3 partial CNs (`returnTo: 'stock'`) on `3×10,02 HT @ 20%` (`3 607 c`), cumulative VAT `[200, 201, 200]` | Stock `10 → 7 → 8 → 9 → 10`; Open `0 c` (`credited`); Net VAT `0 c` | green | OK (2026-12-02) |
| **G10** | Credit note WITHOUT stock return | Commercial credit on `1/2` of `2×500,00 HT @ 20%`, no `returnTo` | Stock stays `8`; Open `60 000 c`; Statement `60 000 c`; Net VAT `10 000 c` | green | OK (2026-12-02) |
| **G11** | Opening balances (`kind='opening'`) | Customer opening `250 000 c` + Supplier opening `180 000 c` + partial/full settlement | VAT `0 c` on issue & settlement; Aging `270 000 c` recv / `0 c` pay | green | OK (2026-12-02) |
| **G12** | Cheque & LCN portfolio | `CHQ 150 000 c` + `LCN 255 000 c` → deposit slip `405 000 c` → CHQ cleared, LCN bounced (`impayé`) | `FA-1` `paid` (`0 c`), `FA-2` `not_paid` (`255 000 c`), Statement `255 000 c`, Settled VAT `25 000 c` | green | OK (2026-12-02) |
| **G13** | Full-month VAT — DEBIT basis | March 2026 (`vatRegime: 'debit'`): paid + unpaid sales, CN, paid + unpaid bills, cash expense, draft | Ledger return: Collected `31 000 c`, Deductible `16 000 c`, Net VAT due `15 000 c` | green | OK (2026-12-02) |
| **G14** | Full-month VAT — CASH basis | March 2026 (`vatRegime: 'encaissement'`): multi-rate partial payment, unpaid inv, portfolio vs cleared CHQ, partial & unpaid bills | Settled & Ledger: Collected `20 286 c` (`17 429` @ 20% + `2 857` @ 10%), Deductible `10 000 c`, Net due `10 286 c` | green | OK (2026-12-02) |
| **G15** | Supplier RAS & cash cap (CGI 2026) | `EQUIPMENT_WORKS` 100% RAS (`20 000 c`), `LISTED_SERVICE` valid ARF 75% RAS (`75 000 c`), cash `600 000 c` over 5 000 DH cap | Net payments `100 000 c` & `525 000 c`, DGI liability `95 000 c`; Cash VAT recovered `83 333 c`, lost `16 667 c` | green | OK (2026-12-02) |
| **G16** | Customer RAS (CGI 2026) & Relevé | `1 200 000 c` TTC invoice (`EQUIPMENT_WORKS`), net `1 000 000 c` + RAS `200 000 c` | Open/Aging/Exposure `0 c`, VAT due `0 c`; Relevé closing `0 c` (`#95` fixed) | green | OK (2026-12-02) |
| **G17** | BTP Décompte & Retenue de Garantie | Public works `M-G17`: D1 (`960 000 c` held) + D2 capped at `7%` (`1 476 000 c` period, `2 436 000 c` cum) + D1 release | Holdbacks open `2 436 000 → 1 476 000 c`; Dossier post-release outstanding `17 484 000 c` (`#103` fixed) | green | OK (2026-12-02) |
| **G18** | Penny-stress multi-line invoices | 30-line HT invoice (`12×20%`, `12×10%`, `6×0%`) + 15-line TTC invoice (`15×0,03 @ 20%`) | HT: `15 282 / 2 531 / 17 813 c` (`+5 c` & `-6 c` shifts); TTC: `37 / 8 / 45 c` (`-7 c` shift) | green | OK (2026-12-02) |
| **G19** | Supplier cash caps | Two bills paid the same day, then 12 days of cash payments in March and an April payment | February deductible/lost `83 333 / 16 667 c`, March `833 333 / 26 667 c`, April `10 000 / 0 c` | green | OK (2026-12-02) |
| **G20** | Credit after payment, cash-basis VAT, then the refund | January invoice paid in full, one of two units credited in February, the credit given back five days later | Customer credit `60 000 c`, February statement `−60 000 c`, collected VAT January `20 000 c` and February `−10 000 c`; after the refund: credit `0`, statement `0`, the VAT of both months unchanged | green | OK (2026-12-02) |
| **G21** | Receivables by due date | Five invoices, one partial payment, June 30 and July 1 aging | June buckets `12 000 / 24 000 / 30 000 / 48 000 / 60 000 c`, total `174 000 c` on both dates | green | OK (2026-12-02) |

---

## Detailed Hand Calculations

### G01 — Legacy-rate arithmetic (7% / 14%) on a five-rate HT invoice

**Context**: HT company (`prices_include_vat = false`). The fixture enables the two legacy rates (`oldRates = true`) and uses `2025-12-15` to exercise the application’s historical five-rate arithmetic. The 0% line carries Art. 92 CGI export exemption reference `EXP-2025-G01`.

**Line-by-line arithmetic**:

| Pos | Rate | Qty | Unit HT (c) | Unrounded HT | Rounded HT (c) | Unrounded VAT | Rounded VAT (c) | Line TTC (c) |
|----:|-----:|----:|------------:|-------------:|---------------:|--------------:|----------------:|-------------:|
| 1 | 20% (2000 bp) | 3 | 12 345 | 37 035,0 | 37 035 | `37 035 × 0,20 = 7 407,0` | 7 407 | 44 442 |
| 2 | 14% (1400 bp) | 2 | 8 575 | 17 150,0 | 17 150 | `17 150 × 0,14 = 2 401,0` | 2 401 | 19 551 |
| 3 | 10% (1000 bp) | 5 | 3 333 | 16 665,0 | 16 665 | `16 665 × 0,10 = 1 666,5` | **1 667** (`.5 → up`) | 18 332 |
| 4 | 7% (700 bp) | 4 | 2 125 | 8 500,0 | 8 500 | `8 500 × 0,07 = 595,0` | 595 | 9 095 |
| 5 | 0% (0 bp, Art. 92) | 1 | 50 000 | 50 000,0 | 50 000 | `0,0` | 0 | 50 000 |

**Per-rate `vatBreakdown` & Header totals**:
- `0 bp`: Base `50 000 c`, VAT `0 c`
- `700 bp`: Base `8 500 c`, VAT `595 c`
- `1000 bp`: Base `16 665 c`, VAT `1 667 c`
- `1400 bp`: Base `17 150 c`, VAT `2 401 c`
- `2000 bp`: Base `37 035 c`, VAT `7 407 c`
- **Total HT**: `37 035 + 17 150 + 16 665 + 8 500 + 50 000 = 129 350 c` (`1 293,50 DH`)
- **Total VAT**: `7 407 + 2 401 + 1 667 + 595 + 0 = 12 070 c` (`120,70 DH`)
- **Total TTC**: `129 350 + 12 070 = 141 420 c` (`1 414,20 DH`) — cross-check: `44 442 + 19 551 + 18 332 + 9 095 + 50 000 = 141 420 c`.
- **2026 Retirement Check**: Creating a draft invoice dated `2026-02-01` with a `1400 bp` or `700 bp` line is refused with `vat_rate_retired`.

---

### G02 — Rounding Half Away From Zero Boundaries (`.xx5` Ties & Odd Basis-Point Amounts)

**Context**: HT company (`prices_include_vat = false`, `vat_rounding = 'rate'`), invoice date `2026-02-10`.

#### Part A: Exact `.5` centime ties on `qty × unit_price`, VAT `.5` tie, and per-rate tie-break

| Pos | Rate | Qty | Unit HT (c) | Exact `qty × unit` | Line HT (c) | Init Line VAT (c) | Per-Rate Adj (c) | Final VAT (c) | Line TTC (c) |
|----:|-----:|----:|------------:|-------------------:|------------:|------------------:|-----------------:|--------------:|-------------:|
| 1 | 10% | 1,5 | 333 | `499,5` (tie) | **500** | `round(50,0) = 50` | 0 | 50 | 550 |
| 2 | 10% | 2,5 | 111 | `277,5` (tie) | **278** | `round(27,8) = 28` | 0 | 28 | 306 |
| 3 | 10% | 1 | 227 | `227,0` | 227 | `round(22,7) = 23` | 0 | 23 | 250 |
| 4 | 20% | 1 | 1 002 | `1 002,0` | 1 002 | `round(200,4) = 200` | **+1** (pos 4 wins tie) | **201** | 1 203 |
| 5 | 20% | 1 | 1 002 | `1 002,0` | 1 002 | `round(200,4) = 200` | 0 | 200 | 1 202 |
| 6 | 20% | 1 | 1 002 | `1 002,0` | 1 002 | `round(200,4) = 200` | 0 | 200 | 1 202 |

- **Rate 10%**: `sum(HT) = 500 + 278 + 227 = 1 005 c` → `1 005 × 1000 / 10000 = 100,5` (exact `.5` tie) → `101 c`. `sum(init_vat) = 50 + 28 + 23 = 101 c` (`diff = 0`).
- **Rate 20%**: `sum(HT) = 3 × 1 002 = 3 006 c` → `3 006 × 2000 / 10000 = 601,2` → `601 c`. `sum(init_vat) = 600 c` (`diff = +1 c`). Lines 4, 5, 6 tie at `HT = 1 002`; lowest position (Pos 4) receives `+1 c`.
- **Part A Totals**: `HT = 4 011 c`, `VAT = 702 c`, `TTC = 4 713 c`.

#### Part B: Odd basis-point discounts (`333 bp = 3,33%` and `125 bp = 1,25%`) via Quote → Order → Invoice

1. **Line 1 (20%)**: `qty = 3`, `list = 1 000 c`, `discountBp = 333` (`3,33%`):
   - Displayed net unit: `round(1 000 × 9 667 / 10 000) = round(966,7) = 967 c`
   - Single-round line HT: `round(3 × 1 000 × 9 667 / 10 000) = round(2 900,1) = 2 900 c` (avoids `3 × 967 = 2 901 c` drift)
   - VAT @ 20%: `round(2 900 × 0,20) = 580 c`; TTC: `3 480 c`
2. **Line 2 (10%)**: `qty = 1`, `list = 200 c`, `discountBp = 125` (`1,25%`):
   - Displayed net unit: `round(200 × 9 875 / 10 000) = round(197,5)` (exact `.5` tie) → **`198 c`**
   - Single-round line HT: `round(1 × 200 × 9 875 / 10 000) = round(197,5)` → **`198 c`**
   - VAT @ 10%: `round(198 × 0,10) = round(19,8) = 20 c`; TTC: `218 c`
- **Part B Totals**: `HT = 3 098 c`, `VAT = 600 c`, `TTC = 3 698 c`.

---

### G03 — Line Discounts (GA-09 Single Rounding Once Per Line, HT Mode)

**Context**: HT company (`prices_include_vat = false`), Quote → Confirm (Sales Order) → Invoice → Post. Proves single rounding per line (`0716`/`0717`) eliminates the classic `2,00 DH` wholesale drift on 1 000 units.

| Pos | Rate | Qty | List HT (c) | Disc (bp) | Net Unit (c) | Unrounded `qty×list×(1-d)` | Line HT (c) | Init VAT (c) | Per-Rate Adj | Final VAT (c) | Line TTC (c) |
|----:|-----:|----:|------------:|----------:|-------------:|---------------------------:|------------:|-------------:|-------------:|--------------:|-------------:|
| 1 | 20% | 4 | 420 | 600 (6%) | `round(394,8)=395` | `1 579,20` | **1 579** | `round(315,8)=316` | 0 | 316 | 1 895 |
| 2 | 20% | 2,5 | 333 | 600 (6%) | `round(313,02)=313` | `782,55` | **783** | `round(156,6)=157` | 0 | 157 | 940 |
| 3 | 20% | 1 000 | 420 | 600 (6%) | `395` | `394 800,00` | **394 800** | `78 960` | **-1** (largest HT) | **78 959** | 473 759 |

- **Rate 20%**: `sum(HT) = 1 579 + 783 + 394 800 = 397 162 c` → `round(397 162 × 0,20) = round(79 432,4) = 79 432 c`.
- `sum(init_vat) = 316 + 157 + 78 960 = 79 433 c` → `diff = -1 c` applied to Line 3 (largest HT = `394 800 c`).
- **Totals**: `HT = 397 162 c` (`3 971,62 DH`), `VAT = 79 432 c` (`794,32 DH`), `TTC = 476 594 c` (`4 765,94 DH`).
- Note: Naive double-rounding (`qty × net_unit`) on Line 3 would yield `1 000 × 395 = 395 000 c` (`+200 c = +2,00 DH` error).

---

### G04 — Document-Wide (Global) Discount Across Multiple VAT Rates (20%, 10%, 0%)

**Context**: Mosaid intentionally does not store an unallocated header-level `global_discount_bp` column; document-wide discounts are modelled via an **every-item price list rule** (`itemId: null, discountBp: 1000` = `10%`) assigned to the customer, so every line across every VAT rate carries its exact proportional discount and VAT base (required by CGI Art. 145 and EN 16931).

**Lines** (HT mode, `prices.for_line` → `quotes.create` → `quotes.confirm` → `invoices.create` → `invoices.post`):

| Pos | Item | Rate | Qty | List HT (c) | Global Disc | Net Unit (c) | Unrounded HT | Line HT (c) | VAT (c) | Line TTC (c) |
|----:|------|-----:|----:|------------:|------------:|-------------:|-------------:|------------:|--------:|-------------:|
| 1 | Item A | 20% | 3 | 1 234 | 10% (1000 bp) | `round(1110,6)=1 111` | `3 331,8` | **3 332** | `round(666,4)=666` | 3 998 |
| 2 | Item B | 10% | 5 | 755 | 10% (1000 bp) | `round(679,5)=680` | `3 397,5` (tie) | **3 398** | `round(339,8)=340` | 3 738 |
| 3 | Item C | 0% (Art. 92) | 2 | 2 500 | 10% (1000 bp) | `2 250` | `4 500,0` | **4 500** | 0 | 4 500 |

- **Per-rate `vatBreakdown`**: `0 bp → (4 500, 0)`, `1000 bp → (3 398, 340)`, `2000 bp → (3 332, 666)`.
- **Totals**: `HT = 11 230 c` (`112,30 DH`), `VAT = 1 006 c` (`10,06 DH`), `TTC = 12 236 c` (`122,36 DH`).

---

### G05 — Combined Line + Document-Wide Discounts Across Multiple VAT Rates (20% & 10%)

**Context**: HT company. Customer is assigned a price list containing BOTH an every-item global rule (`itemId: null, discountBp: 500` = `5%`) and an item-specific rule (`itemA, discountBp: 1200` = `12%`). Salesperson role `ventes` has `maxDiscountBp = 1000` (`10%` extra manual discount below proposed price).

**Lines** (Quote by `ventes` → Confirm → Invoice → Post):

| Pos | Item | Rate | Qty | List HT (c) | Effective Disc | Net Unit (c) | Unrounded HT | Line HT (c) | Init VAT (c) | Adj | Final VAT (c) | Line TTC (c) |
|----:|------|-----:|----:|------------:|---------------:|-------------:|-------------:|------------:|-------------:|----:|--------------:|-------------:|
| 1 | Item A | 20% | 3 | 1 012 | `12%` (item rule) | `round(890,56)=891` | `2 671,68` | **2 672** | `round(534,4)=534` | **+1** | **535** | 3 207 |
| 2 | Item C | 20% | 4 | 507 | `5%` (global rule) | `round(481,65)=482` | `1 926,60` | **1 927** | `round(385,4)=385` | 0 | 385 | 2 312 |
| 3 | Item B | 10% | 5 | 2 000 | `14,5%` (5% global + 10% manual) | `1 710` | `8 550,00` | **8 550** | `855` | 0 | 855 | 9 405 |

- **Stacked discount check on Line 3**: Global 5% rule proposes `1 900 c`. Extra `10%` limit floor = `round(1 900 × 0,90) = 1 710 c` (`1 - 0,95 × 0,90 = 14,5% = 1450 bp` off list `2 000 c`). `1 710 c` is accepted; `1 709 c` is refused (`400 discount_over_limit`).
- **Rate 20% aggregate**: `sum(HT) = 2 672 + 1 927 = 4 599 c` → Target VAT = `round(4 599 × 0,20) = round(919,8) = 920 c`. `sum(init_vat) = 534 + 385 = 919 c` → `diff = +1 c` allocated to Pos 1 (`2 672 > 1 927`).
- **Rate 10% aggregate**: `HT = 8 550 c`, `VAT = 855 c`.
- **Totals**: `HT = 13 149 c`, `VAT = 1 775 c`, `TTC = 14 924 c` (`3 207 + 2 312 + 9 405 = 14 924 c`).

---

### G06 — HT Company vs TTC (Prices-Include-VAT) Company Comparison

**Context**: Two companies — **Co-HT** (`prices_include_vat = false`, `cost_basis = 'ht'`) and **Co-TTC** (`prices_include_vat = true`, `cost_basis = 'ttc'`).

#### Sub-case A: Identical Economic Multi-Rate Sale
- **Co-HT**: `2 × 5 000 c HT @ 20%` (`HT 10 000, VAT 2 000, TTC 12 000`) + `1 × 5 000 c HT @ 10%` (`HT 5 000, VAT 500, TTC 5 500`) → **`HT 15 000 c, VAT 2 500 c, TTC 17 500 c`**.
- **Co-TTC**: `2 × 6 000 c TTC @ 20%` (`TTC 12 000, VAT = round(12 000 × 2000 / 12000) = 2 000, HT 10 000`) + `1 × 5 500 c TTC @ 10%` (`TTC 5 500, VAT = round(5 500 × 1000 / 11000) = 500, HT 5 000`) → **`HT 15 000 c, VAT 2 500 c, TTC 17 500 c`**.

#### Sub-case B: TTC Per-Rate Rounding (`3 × 0,03 DH TTC @ 20%`)
- 3 lines of `qty = 1, unitPrice = 3 c TTC @ 20%`:
  - Per-line init VAT = `round(3 × 2000 / 12000) = round(0,5) = 1 c` → `sum(init_vat) = 3 c`.
  - Rate 20% aggregate: `S = 9 c`, Target VAT = `round(9 × 2000 / 12000) = round(1,5) = 2 c` (`.5` tie).
  - `diff = 2 - 3 = -1 c` → Pos 1 receives `-1 c`:
    - Pos 1: `TTC = 3, VAT = 0, HT = 3`
    - Pos 2: `TTC = 3, VAT = 1, HT = 2`
    - Pos 3: `TTC = 3, VAT = 1, HT = 2`
  - **Totals**: `HT = 7 c`, `VAT = 2 c`, `TTC = 9 c`.

#### Sub-case C: Discounted TTC Line (`3 × 4,20 DH TTC` at `7%` discount, `20%` VAT)
- `listPrice = 420 c`, `discountBp = 700` → `netUnit = round(420 × 0,93) = round(390,6) = 391 c`.
- Single-round TTC = `round(3 × 420 × 9 300 / 10 000) = round(1 171,8) = 1 172 c`.
- VAT = `round(1 172 × 2 000 / 12 000) = round(195,333…) = 195 c`.
- HT = `1 172 - 195 = 977 c`.

---

### G07 — Partial Payments & Multi-Invoice Payment Allocation

**Context**: HT company, customer K.
1. `FA-1` (`2026-02-05`): `100 000 HT + 20 000 VAT = 120 000 c TTC`.
2. `FA-2` (`2026-02-10`): `80 000 HT + 8 000 VAT = 88 000 c TTC`. Total billed = `208 000 c`.
3. Transfer `P1` (`2026-02-15`, `33 333 c`) allocated `33 333 c` to `FA-1`:
   - `FA-1`: `open = 120 000 - 33 333 = 86 667 c` (`partial`).
   - `FA-2`: `open = 88 000 c` (`not_paid`).
4. Transfer `P2` (`2026-02-20`, `120 000 c`) split across two invoices: `86 667 c` → `FA-1`, `33 333 c` → `FA-2`:
   - `FA-1`: `open = 86 667 - 86 667 = 0 c` (`paid`).
   - `FA-2`: `open = 88 000 - 33 333 = 54 667 c` (`partial`).
   - `P2`: `amountCentimes = 120 000 c`, `allocatedCentimes = 120 000 c`.
5. **Reconciliation**:
   - At February 28, FA-1 (due March 7) is paid. FA-2 (due March 12) has **54 667 c** still to pay. The five buckets in order (not due, 1–30, 31–60, 61–90, over 90 days) are **[54 667, 0, 0, 0, 0] c**. Total open is **54 667 c** and unallocated is **0 c**.
   - `customers.statement` (`2026-02-01`..`2026-02-28`): running balances `120 000 → 208 000 → 174 667 → 54 667 c` (`closingCentimes = 54 667 c`).

---

### G08 — Unallocated Customer Advance (Acompte) & Subsequent Allocation / Release

**Context**: HT company, customer K.
1. `2026-02-02`: Record transfer `P1 = 50 000 c` with `allocations: []`:
   - `P1`: `allocatedCentimes = 0 c`.
   - `receivables.aging`: `totalOpenCentimes = 0 c`, `unallocatedCentimes = 50 000 c`.
   - `customers.exposure`: `onAccountCentimes = 50 000 c`, `invoicesOpenCentimes = 0 c`.
   - `customers.statement`: `closingCentimes = -50 000 c`.
2. `2026-02-10`: Post `FA-1` (`100 000 HT + 20 000 VAT = 120 000 c TTC`):
   - Before allocation: `FA-1.open = 120 000 c` (`not_paid`), `statement.closing = -50 000 + 120 000 = 70 000 c`.
3. `payments.allocate`: `50 000 c` from `P1` → `FA-1`:
   - `FA-1.open = 70 000 c` (`partial`), `P1.allocated = 50 000 c`, `aging`: `open = 70 000 c, unallocated = 0 c`.
4. `payments.release_allocation`: release `50 000 c` allocation:
   - `FA-1.open = 120 000 c` (`not_paid`), `P1.allocated = 0 c`.
5. `payments.allocate`: re-allocate `40 000 c` from `P1` → `FA-1`:
   - `FA-1.open = 80 000 c` (`partial`), `P1.allocated = 40 000 c`, `aging (today)`: `open = 80 000 c, unallocated = 10 000 c`.
   - `customers.statement`: unchanged `closingCentimes = 70 000 c` (`120 000 - 50 000`, independent of internal allocation split).
   - **Historical aging on 28 February 2026** uses the original allocation of `50 000 c`, which was still effective that day. Invoice open = `120 000 − 50 000 = 70 000 c`. Unallocated advance = `50 000 − 50 000 = 0 c`. After the release, the replacement allocation is `40 000 c`, giving the current balances in step 5. G08b checks the historical pair as an ordinary regression for #127.

---

### G09 — Credit Note WITH Return to Stock (`returnTo: 'stock'`) — Cumulative Per-Rate Rounding

**Context**: HT company, stocked item `chair`, opening warehouse stock `10` units.
1. `FA-1` (`2026-02-10`): 3 lines of `chair`, `qty = 1`, `unitPrice = 1 002 c HT @ 20%`, delivered from warehouse (`stock: 10 → 7`):
   - Per-rate VAT = `round(3 006 × 0,20) = round(601,2) = 601 c` (`+1 c` on line 1).
   - Header: `HT = 3 006 c`, `VAT = 601 c`, `TTC = 3 607 c`.
2. Partial Credit Note `AV-1` (`2026-02-12`, line 1, `qty = 1`, `returnTo: 'stock'`):
   - Cum HT = `1 002 c` → Cum VAT = `round(200,4) = 200 c` → `AV-1`: `HT 1 002, VAT 200, TTC 1 202 c`.
   - Warehouse stock: `7 → 8`. `FA-1.open = 3 607 - 1 202 = 2 405 c`.
3. Partial Credit Note `AV-2` (`2026-02-14`, line 2, `qty = 1`, `returnTo: 'stock'`):
   - Cum HT = `2 004 c` → Cum VAT = `round(400,8) = 401 c` → `AV-2` VAT = `401 - 200 = 201 c`!
   - `AV-2`: `HT 1 002, VAT 201, TTC 1 203 c`.
   - Warehouse stock: `8 → 9`. `FA-1.open = 2 405 - 1 203 = 1 202 c`.
4. Partial Credit Note `AV-3` (`2026-02-16`, line 3, `qty = 1`, `returnTo: 'stock'`):
   - Cum HT = `3 006 c` → Cum VAT = `601 c` → `AV-3` VAT = `601 - 401 = 200 c`.
   - `AV-3`: `HT 1 002, VAT 200, TTC 1 202 c`.
   - Warehouse stock: `9 → 10` (fully restored).
5. **Final Reconciliation**:
   - Sum of 3 credit notes = `3 006 HT / 601 VAT / 3 607 TTC` (zero centime residual).
   - `FA-1`: `openCentimes = 0 c`, `paymentState = 'credited'`.
   - `vat.summary(2026, 2)`: `invoice (+3 006, +601)` + `credit_note (-3 006, -601)` → net `0 c`.

---

### G10 — Credit Note WITHOUT Return to Stock (Commercial Allowance)

**Context**: HT company, stocked item `chair`, opening warehouse stock `10` units.
1. `FA-1` (`2026-02-10`): `chair`, `qty = 2`, `unitPrice = 50 000 c HT @ 20%`, delivered from warehouse (`stock: 10 → 8`):
   - `HT = 100 000 c`, `VAT = 20 000 c`, `TTC = 120 000 c`.
2. Credit Note `AV-1` (`2026-02-15`): `qty = 1`, `returnTo` omitted:
   - `HT = 50 000 c`, `VAT = 10 000 c`, `TTC = 60 000 c`.
   - Warehouse stock stays **`8`** (zero stock movement created).
3. **Final Reconciliation**:
   - `FA-1`: `openCentimes = 60 000 c`, `paymentState = 'partial'`.
   - `customers.statement`: `+120 000 - 60 000 = 60 000 c` closing.
   - `vat.summary(2026, 2)`: `invoice (+100 000, +20 000)` + `credit_note (-50 000, -10 000)` → net collected VAT `+10 000 c`.

---

### G11 — Opening Customer Invoice & Opening Supplier Bill (`kind = 'opening'`)

**Context**: HT company, `2026-02`.
1. Real posted invoice `FA-1` (`2026-02-05`, due `2026-03-07`): `100 000 HT / 20 000 VAT / 120 000 TTC`.
2. Customer opening item (`customer_open_items.add`, `reference = 'OLD-FA-2025-001'`, `250 000 c`, `date = '2026-02-01'`, `dueDate = '2026-02-20'`):
   - `kind = 'opening'`, `vatCentimes = 0 c`, `ttcCentimes = 250 000 c`, `openCentimes = 250 000 c`, `displayNumber = null`, `openingRef = 'OLD-FA-2025-001'`.
3. Supplier opening item (`supplier_open_items.add`, `reference = 'OLD-FF-2025-001'`, `supplierRef = 'FOURN-OLD-1'`, `180 000 c`, `date = '2026-02-01'`, `dueDate = '2026-02-25'`):
   - `kind = 'opening'`, `vatCentimes = 0 c`, `totalCentimes = 180 000 c`, `openCentimes = 180 000 c`.
4. **Before payments**:
   - `vat.summary(2026, 2)`: `lines` has ONLY `FA-1` (`100 000 HT, 20 000 VAT`); `settled = []`; `openingSettled = []`.
   - `invoices.aggregate`: ONLY `FA-1` (`ht = 100 000 c, ttc = 120 000 c`).
   - `receivables.aging`: `120 000 + 250 000 = 370 000 c`; `payables.aging`: `180 000 c`.
5. **Payments on openings**:
   - Customer transfer `100 000 c` (`2026-02-15`) allocated to `OLD-FA-2025-001` → `open = 150 000 c` (`partial`), `receivables.aging = 270 000 c`.
   - Supplier transfer `180 000 c` (`2026-02-16`) allocated to `OLD-FF-2025-001` → `open = 0 c` (`paid`), `payables.aging = 0 c`.
   - **`vat.summary(2026, 2).settled` stays `[]`** (0 VAT collected and 0 VAT deductible on opening settlements), while `openingSettled` separately reports `[{ side: 'collected', count: 1, totalCentimes: 100 000 }, { side: 'deductible', count: 1, totalCentimes: 180 000 }]` (migration `0781`).
   - On February 15 the company owes the supplier 180 000 c, due February 25, so its five buckets are **[180 000, 0, 0, 0, 0] c**. After payment on February 16 the supplier drops out of the February 28 aging report.
   - On February 28 the current invoice is due March 7, and the opening invoice is 8 days overdue. The receivable buckets are **[120 000, 150 000, 0, 0, 0] c**. Their sum is **270 000 c**.
   - `customers.statement`: `+250 000 (OLD-FA-2025-001) + 120 000 (FA-1) - 100 000 (payment) = 270 000 c`.

---

### G12 — Cheque & LCN Portfolio: Deposit Slip → Cleared vs Bounced (`impayé`)

**Context**: HT company, customer K (`2026-02`).
1. `FA-1` (`2026-02-01`): `125 000 HT + 25 000 VAT = 150 000 c TTC`.
2. `FA-2` (`2026-02-02`): `212 500 HT + 42 500 VAT = 255 000 c TTC`.
3. `2026-02-05`: Record Cheque `CHQ-G12` (`150 000 c`, allocated to `FA-1`) + LCN `LCN-G12` (`255 000 c`, due `2026-03-05`, allocated to `FA-2`):
   - Both `status = 'recorded'`. `FA-1` & `FA-2`: `openCentimes = 0 c`, `paymentState = 'in_payment'`.
   - `receivables.aging`: `totalOpen = 0 c`, `pendingInstruments = 405 000 c`.
4. `2026-02-08`: `bank_deposits.save([CHQ-G12, LCN-G12])` (`totalCentimes = 405 000 c`) → `bank_deposits.done` (`REM-2026-0001`, both `deposited`).
5. `2026-02-12`: `CHQ-G12 → cleared`:
   - `FA-1`: `paymentState = 'paid'`, `openCentimes = 0 c`.
   - `receivables.aging`: `pendingInstruments = 255 000 c`.
   - `vat.summary(2026, 2).settled`: `collected = 25 000 c`.
6. `2026-02-18`: `LCN-G12 → bounced` (`impayé`):
   - Allocation auto-released → `FA-2` reverts to `paymentState = 'not_paid'`, `openCentimes = 255 000 c`.
   - `receivables.aging`: `totalOpen = 255 000 c`, `pendingInstruments = 0 c`.
   - `customers.exposure`: `invoicesOpen = 255 000 c`, `bouncedCount = 1`, `bouncedCentimes = 255 000 c`, `bouncedUnsettled = true`.
   - `customers.statement`: `+150 000 + 255 000 - 150 000 - 255 000 + 255 000 (payment_bounced) = 255 000 c`.
   - `vat.summary(2026, 2).settled`: remains `collected = 25 000 c` (bounced LCN = `0 c`).

---

### G13 — Full Month VAT Report — DEBIT Basis (`régime des débits`)

**Context**: HT company (`cost_basis = 'ht'`), ledger live from `2026-01-01`, `vatRegime = 'debit'`, supplier with `tax_id` & ICE, cash register funded `1 000 000 c`, mapped expense category. Period: **March 2026 (`2026-03`)**.

| Document | Date | Status / Settlement | Rate | Base HT (c) | VAT (c) | In `vat.summary.lines`? | In `ledger.vat_return` (Debit)? |
|----------|------|---------------------|-----:|------------:|--------:|-------------------------|---------------------------------|
| `FA-1` L1 | 2026-03-04 | Posted, Paid (`2026-03-10`) | 20% | 100 000 | 20 000 | Yes (`collected`) | Yes (`+20 000`) |
| `FA-1` L2 | 2026-03-04 | Posted, Paid (`2026-03-10`) | 10% | 50 000 | 5 000 | Yes (`collected`) | Yes (`+5 000`) |
| `FA-1` L3 | 2026-03-04 | Posted, Paid (Art. 92) | 0% | 40 000 | 0 | Yes (`collected`) | Yes (`base 40 000, vat 0`) |
| `FA-2` | 2026-03-12 | Posted, **UNPAID** | 20% | 60 000 | 12 000 | Yes (`collected`) | **Yes (`+12 000` — debit basis)** |
| `AV-1` (on `FA-2`) | 2026-03-18 | Posted credit note (`0,5×`) | 20% | -30 000 | -6 000 | Yes (`collected`) | Yes (`-6 000`) |
| Draft invoice | 2026-03-20 | Draft | 20% | 50 000 | 10 000 | **No** | **No** |
| `FF-1` (bill) | 2026-03-05 | Confirmed, Paid (`2026-03-15`) | 20% | 60 000 | 12 000 | Yes (`deductible`) | Yes (`+12 000`) |
| `FF-2` (bill) | 2026-03-08 | Confirmed, **UNPAID** | 10% | 50 000 | 5 000 | Yes (`deductible`) | **No (`0` — CGI Art. 101 paid rule)** |
| `DEP-1` (expense) | 2026-03-14 | Confirmed, Paid (cash) | 20% | 20 000 | 4 000 | Yes (`deductible`) | Yes (`+4 000`) |

**Expected Totals (March 2026)**:
- **`ledger.vat_return(2026, 3)` (`debit`)**:
  - Collected @ 20%: base `100 000 + 60 000 - 30 000 = 130 000 c`, VAT `26 000 c`
  - Collected @ 10%: base `50 000 c`, VAT `5 000 c`
  - Total Collected: **`31 000 c`** (`310,00 DH`)
  - Deductible @ 20% (`FF-1` + `DEP-1`): `12 000 + 4 000 = 16 000 c` (`160,00 DH`)
  - **Net VAT Due**: `31 000 - 16 000 = 15 000 c` (`150,00 DH`), Credit `0 c`.

---

### G14 — Full Month VAT Report — CASH Basis (`régime des encaissements`)

**Context**: HT company (`cost_basis = 'ht'`), ledger live from `2026-01-01`, `vatRegime = 'encaissement'`, supplier with `tax_id` & ICE. Period: **March 2026 (`2026-03`)** (with February and April cross-checks).

1. **Multi-rate Invoice `FA-1`** (`2026-02-25`): `100 000 HT @ 20%` (`20 000 VAT`) + `50 000 HT @ 10%` (`5 000 VAT`) → `150 000 HT / 25 000 VAT / 175 000 TTC`.
   - Partial transfer #1 (`2026-03-05`, `100 000 c`):
     - Total settled VAT: `round(100 000 × 25 000 / 175 000) = round(14 285,714…) = 14 286 c`.
     - Per-rate split:
       - 20%: `round(100 000 × 20 000 / 175 000) = round(11 428,571…) = 11 429 c`
       - 10%: `round(100 000 × 5 000 / 175 000) = round(2 857,142…) = 2 857 c`
       - Parity check: `11 429 + 2 857 = 14 286 c`.
   - Remainder transfer #2 (`2026-04-05`, `75 000 c`):
     - April gets exact remainder: `25 000 - 14 286 = 10 714 c` (`8 571 c` @ 20% + `2 143 c` @ 10%).
2. **Unpaid Sales Invoice `FA-2`** (`2026-03-06`, `50 000 HT / 10 000 VAT / 60 000 TTC`): **`0 c`** in March.
3. **Sales Invoice `FA-3` paid by portfolio Cheque** (`2026-03-08`, `20 000 HT / 4 000 VAT / 24 000 TTC`): cheque received `2026-03-10`, deposited `2026-03-15`, NOT cleared → **`0 c`** in March.
4. **Sales Invoice `FA-4` paid by Cheque received Feb, CLEARED March**:
   - Invoice `2026-02-20` (`30 000 HT / 6 000 VAT / 36 000 TTC`), cheque received `2026-02-26`, deposited `2026-03-02`, cleared `2026-03-12` → **`0 c`** in Feb, **`+6 000 c`** in March.
5. **Partially Paid Supplier Bill `FF-1`** (`2026-03-03`, `100 000 HT / 20 000 VAT / 120 000 TTC @ 20%`): transfer `60 000 c` on `2026-03-18` → `round(60 000 × 20 000 / 120 000) = 10 000 c` deductible in March.
6. **Unpaid Supplier Bill `FF-2`** (`2026-03-07`, `60 000 HT / 6 000 VAT / 66 000 TTC @ 10%`): **`0 c`** in March.

**Expected Totals (March 2026)**:
- **`vat.summary(2026, 3).settled`**: `collected = 14 286 + 6 000 = 20 286 c`, `deductible = 10 000 c`.
- **`ledger.vat_return(2026, 3)` (`encaissement`)**:
  - Collected @ 20%: `11 429 + 6 000 = 17 429 c`
  - Collected @ 10%: `2 857 c`
  - Total Collected: **`20 286 c`**
  - Total Deductible: **`10 000 c`** (`20%`)
  - **Net VAT Due**: `20 286 - 10 000 = 10 286 c` (`102,86 DH`).
- **Adjacent months**: Feb `vat.summary.settled = []`; Apr `vat.summary.settled` `collected = 10 714 c`.

---

### G15 — Supplier Bills with Withholding / RAS (CGI 2026 Art. 117) & Cash Cap

**Context**: HT company (`cost_basis = 'ht'`), ledger live from `2026-01-01`, payment date `2026-09-01` (post `2026-07-01` CGI 2026 RAS effective date), cash box funded `5 000 000 c`.

1. **Bill A — 100% VAT RAS (`EQUIPMENT_WORKS`, no valid ARF)**:
   - Supplier S1 (`PRIVATE_ASSUJETTI`, `arfIssuedOn: null`), bill `120 000 c TTC` (`100 000 HT / 20 000 VAT @ 20%`).
   - `ras_bp = 10 000` (100%): `RAS = round(20 000 × 10000 / 10000) = 20 000 c`, `net cash transfer = 120 000 - 20 000 = 100 000 c`.
   - Attempting `120 000 c` net transfer is refused (`net_settlement_mismatch`). Paying `100 000 c` with `fiscal: { grossCentimes: 120000, certificateRef: 'RAS-SUP-100' }` sets `bills.get.openCentimes = 0` (`paid`).
2. **Bill B — 75% VAT RAS (`LISTED_SERVICE`, `INDIVIDUAL_SUPPLIER` WITH valid ARF)**:
   - Supplier S2 (`INDIVIDUAL_SUPPLIER`, `arfIssuedOn: '2026-06-01'`, valid on `2026-09-01` since expiry is `2026-12-01`), bill `600 000 c TTC` (`500 000 HT / 100 000 VAT @ 20%`, above 5 000 DH small-service threshold).
   - `ras_bp = 7 500` (75%): `RAS = round(100 000 × 7500 / 10000) = 75 000 c`, `net cash transfer = 600 000 - 75 000 = 525 000 c`.
   - Submitting the gross `600 000 c` as the net payment is refused with `net_settlement_mismatch`. The bill still has `600 000 c` open. Paying `525 000 c` with `fiscal: { grossCentimes: 600000, certificateRef: 'RAS-SUP-75' }` sets `bills.get.openCentimes = 0` (`paid`).
3. **Bill C — Cash Deduction Cap (`5 000 DH / day` = `500 000 c`, CGI Art. 106)**:
   - Supplier S1, bill `600 000 c TTC` (`500 000 HT / 100 000 VAT @ 20%`, `GOODS`), paid in full `600 000 c` cash on `2026-09-01`:
   - `eligible = 500 000 c`
   - `recovered VAT = round(100 000 × 500 000 / 600 000) = round(83 333,333…) = 83 333 c`
   - `lost VAT = 100 000 - 83 333 = 16 667 c`
4. **DGI liability**. After Bill A, the posted credit to account **44581** is **20 000 c**. Bill B posts a separate **75 000 c** credit to that account. There are no debits. The September trial balance therefore closes at **20 000 + 75 000 = 95 000 c** credit (**950,00 DH** owed to the DGI).
5. **VAT Return (`2026-09`)**:
   - Total Deductible = `20 000 + 100 000 + 83 333 = 203 333 c`
   - Total Lost = `16 667 c`
   - `ledger.checks`: zero blocking differences.

---

### G16 — Customer Invoice Withholding / RAS (CGI 2026 Art. 117) & Customer Statement (`#95`)

**Context**: HT company (`cost_basis = 'ht'`), ledger live from `2026-01-01`, invoice dated `2026-09-01`.
1. Invoice `FA-RAS`: `1 000 000 HT + 200 000 VAT @ 20% = 1 200 000 c TTC`, classified `EQUIPMENT_WORKS`.
2. Customer pays net `1 000 000 c` transfer on `2026-09-05` with `fiscal: { grossCentimes: 1200000, certificateRef: 'RAS-CLI-2026-01' }`:
   - Discharged gross = `1 200 000 c` = `1 000 000 c` bank transfer + `200 000 c` certified VAT RAS.
3. **Expected Balances & Tax**:
   - `invoices.get`: `openCentimes = 0 c`, `paymentState = 'paid'`.
   - `receivables.aging`: `totalOpenCentimes = 0 c`.
   - `customers.exposure`: `invoicesOpenCentimes = 0 c`, `receivableCentimes = 0 c`.
   - `ledger.vat_return(2026, 9)`: `collected = 200 000 c`, `withheld = 200 000 c`, `due = 0 c`.
   - `customers.statement(2026-09-01..2026-09-30)`: **expected `closingCentimes = 0 c`** (fixed by PR `#173`, migration `0900_customer_statement_ras`: `app.customer_statement` emits a `ras` credit line of `200 000 c` and closes at `0 c`; `G16b (#95)` passes as an ordinary `green` regression test).

---

### G17 — BTP Décompte with Retenue de Garantie (10%, 7% Cap), Held & Released (`#103`)

**Context**: Public works contract `M-G17`, CCAG-T terms (`retenueBp = 1000` [10%], `retenueCapBp = 700` [7%], `retenueBasis = 'ttc'`, `paymentDays = 60`):
- `L1` Terrassement: `1 000 m³ × 5 000 c HT @ 20%` = `5 000 000 c HT`
- `L2` Béton: `200 m³ × 120 000 c HT @ 20%` = `24 000 000 c HT`
- Initial contract: `29 000 000 HT / 5 800 000 VAT / 34 800 000 TTC`.
- Retenue cap = `round(34 800 000 × 700 / 10 000) = 2 436 000 c`.

#### Décompte n°1 (`2026-02-28`): `L1 = 400 m³`, `L2 = 50 m³`
- `HT = 400 × 5 000 + 50 × 120 000 = 8 000 000 c`
- `VAT = 1 600 000 c`, `TTC = 9 600 000 c`
- `Retenue = round(9 600 000 × 10%) = 960 000 c` (`< 2 436 000` cap)
- `Net = 9 600 000 - 960 000 = 8 640 000 c`
- Invoiced (`2026-03-15`, due `2026-05-14`), posted, paid `8 640 000 c` transfer (`2026-04-01`).

#### Décompte n°2 (`2026-03-31`): `L1 = 1 000 m³`, `L2 = 150 m³`
- Cum `HT = 1 000 × 5 000 + 150 × 120 000 = 23 000 000 c`, Cum `VAT = 4 600 000 c`, Cum `TTC = 27 600 000 c`
- Uncapped cum retenue = `2 760 000 c` → **Capped at `2 436 000 c`** (`retenueCapReached = true`)
- Period `HT = 15 000 000 c`, Period `VAT = 3 000 000 c`, Period `TTC = 18 000 000 c`
- Period retenue = `2 436 000 - 960 000 = 1 476 000 c` (not `1 800 000 c`!), Period net = `16 524 000 c`
- Invoiced (`2026-04-15`), posted.
- **Before release**: `holdbacks.list` open = `2 436 000 c`; `contracts.dossier`: `billedHt = 23 000 000`, `billedTtc = 27 600 000`, `paid = 8 640 000`, `retenueHeld = 2 436 000`, `outstanding = 16 524 000`.

#### Retenue Release of D1 (`960 000 c`, `2026-04-20`) via `contracts.holdback_release`
- `holdbacks.list(state: 'open')`: `openCentimes = 1 476 000 c` (D2 only); `state: 'released'`: D1 shows `releasedOn = '2026-04-20'`.
- `contracts.dossier`: `blocked.retenueHeldCentimes = 1 476 000 c`.
- **Expected `billing.outstandingCentimes` after release (before buyer pays the released retenue)**: `16 524 000 + 960 000 = 17 484 000 c` (fixed by PR `#265`, migrations `1140`/`1141`: `app.contract_dossier` subtracts only `retenue` still held, keeping the released unpaid `960 000 c` in `billing.outstandingCentimes`; `G17b (#103)` passes as an ordinary `green` regression test).

---

### G18 — Penny-Stress Multi-Line Invoices (30 Lines HT & 15 Lines TTC)

#### Part A: 30-Line HT Invoice Across 3 Rates (20%, 10%, 0%)
1. **Lines 1–12 (`20%`)**: 12 lines × `1 002 c HT`:
   - `sum(HT) = 12 024 c`
   - Init line VAT = `round(1 002 × 0,20) = round(200,4) = 200 c` → `sum(init_vat) = 2 400 c`
   - Target per-rate VAT = `round(12 024 × 0,20) = round(2 404,8) = 2 405 c`
   - `diff = +5 c` → Lines 1–5 get `+1 c` (`vat = 201 c, ttc = 1 203 c`); Lines 6–12 stay `vat = 200 c, ttc = 1 202 c`.
2. **Lines 13–24 (`10%`)**: 12 lines × `105 c HT`:
   - `sum(HT) = 1 260 c`
   - Init line VAT = `round(105 × 0,10) = round(10,5) = 11 c` (`.5` tie) → `sum(init_vat) = 132 c`
   - Target per-rate VAT = `round(1 260 × 0,10) = 126 c`
   - `diff = -6 c` → Lines 13–18 get `-1 c` (`vat = 10 c, ttc = 115 c`); Lines 19–24 stay `vat = 11 c, ttc = 116 c`.
3. **Lines 25–30 (`0%`, Art. 92)**: 6 lines × `333 c HT`:
   - `sum(HT) = 1 998 c`, `VAT = 0 c`, `TTC = 1 998 c`.
4. **Part A Totals**:
   - `HT = 12 024 + 1 260 + 1 998 = 15 282 c` (`152,82 DH`)
   - `VAT = 2 405 + 126 + 0 = 2 531 c` (`25,31 DH`)
   - `TTC = 15 282 + 2 531 = 17 813 c` (`178,13 DH`)
   - Exact invariants: `sum(line.ht) = header.ht`, `sum(line.vat) = header.vat`, `sum(line.ttc) = header.ttc`, and every `vatBreakdown` row equals `round(base × rate / 10 000)` with **0 centimes drift**.

#### Part B: 15-Line TTC Penny-Stress Invoice (`15 × 0,03 DH TTC @ 20%`)
- 15 lines × `3 c TTC @ 20%`:
  - `S = sum(TTC) = 45 c`
  - Init line VAT = `round(3 × 2000 / 12000) = round(0,5) = 1 c` → `sum(init_vat) = 15 c`
  - Target per-rate VAT = `round(45 × 2000 / 12000) = round(7,5) = 8 c` (`.5` tie)
  - `diff = 8 - 15 = -7 c` → Lines 1–7 get `-1 c` (`vat = 0 c, ht = 3 c, ttc = 3 c`); Lines 8–15 stay `vat = 1 c, ht = 2 c, ttc = 3 c`.
- **Part B Totals**: `HT = 7×3 + 8×2 = 37 c`, `VAT = 8 c`, `TTC = 45 c`.

---

### G19 — Daily and monthly cash ceilings for one supplier

All bills are goods at 20% VAT, paid in cash to the same supplier. VAT is one sixth of TTC. The daily gross ceiling is **5 000 DH = 500 000 c** and the monthly ceiling is **50 000 DH = 5 000 000 c**. For each payment, take the smallest of its gross amount and the remaining daily and monthly allowances. Deductible VAT is the payment VAT multiplied by eligible gross divided by gross, rounded to the nearest centime.

| Cash paid | Gross paid (c) | Eligible gross (c) | Deductible VAT (c) | Lost VAT (c) |
| --- | ---: | ---: | ---: | ---: |
| February 5, first bill | 300 000 | 300 000 | 50 000 | 0 |
| February 5, second bill | 300 000 | 500 000 − 300 000 = 200 000 | round(50 000 × 200 000 / 300 000) = 33 333 | 50 000 − 33 333 = 16 667 |
| March 1–10, one bill each day | 10 × 480 000 = 4 800 000 | 4 800 000 | 10 × 80 000 = 800 000 | 0 |
| March 11 | 300 000 | 5 000 000 − 4 800 000 = 200 000 | round(50 000 × 200 000 / 300 000) = 33 333 | 16 667 |
| March 12 | 60 000 | 0 | 0 | 10 000 |
| April 1 | 60 000 | 60 000 | 10 000 | 0 |

February’s cash VAT return shows **83 333 c deductible and 16 667 c lost**. In March, the 5 000 000 c monthly allowance runs out on the 11th. The return shows **800 000 + 33 333 = 833 333 c deductible** and **16 667 + 10 000 = 26 667 c lost**. These add to the **860 000 c** VAT paid in March. The fresh April allowance covers the full **10 000 c** of VAT.

### G20 — Later credit on a paid invoice under the cash VAT regime

| Date | Customer transaction (c) | Customer balance (c) | Collected VAT for the month (c) |
| --- | --- | ---: | ---: |
| January 10 | Two units × 50 000 HT = 100 000 HT, plus 20 000 VAT = 120 000 TTC | 120 000 due | 0 before collection |
| January 15 | Bank transfer of 120 000, allocated in full | 120 000 − 120 000 = 0 | 100 000 × 20% = **20 000** |
| February 5 | Credit note for one unit, 50 000 HT + 10 000 VAT = 60 000 TTC | 0 − 60 000 = **−60 000** | −50 000 × 20% = **−10 000** |
| February 10 | Refund of the credit by bank transfer, 60 000 | −60 000 + 60 000 = **0** | unchanged: the credit note already gave the VAT back |

Before the refund, at February 28, receivables aging shows **0 c open**, **0 c unallocated** and **60 000 c customer credit** available for a refund or future settlement. The February customer statement opens at **0 c** and closes at **−60 000 c**. Reading both months after the credit note leaves January at **20 000 c collected** and records the reversal in February. Across both months, collected VAT is **20 000 − 10 000 = 10 000 c**, the VAT on the one unit retained.

After the refund of February 10 (`customer_refunds.record`), the customer is no longer in the receivables aging of February 28, the February statement closes at **0 c** (credit note 60 000 c, refund 60 000 c), one more cent is refused, and the collected VAT is still **20 000 c** in January and **−10 000 c** in February.

### G21 — Five due-date buckets and a partial payment

All five invoices are dated February 15. On June 20 the customer pays **6 000 c** against invoice C. Age is measured from each invoice’s due date. The due date itself is day zero.

| Invoice | Due in 2026 | HT + 20% VAT = TTC (c) | Open after payment (c) | Days overdue on June 30 | June 30 bucket |
| --- | --- | ---: | ---: | ---: | --- |
| A | June 30 | 10 000 + 2 000 = 12 000 | 12 000 | 0 | Not due |
| B | May 31 | 20 000 + 4 000 = 24 000 | 24 000 | 30 | 1–30 |
| C | May 1 | 30 000 + 6 000 = 36 000 | 36 000 − 6 000 = **30 000** | 60 | 31–60 |
| D | April 1 | 40 000 + 8 000 = 48 000 | 48 000 | 90 | 61–90 |
| E | March 31 | 50 000 + 10 000 = 60 000 | 60 000 | 91 | Over 90 |

The invoices total **180 000 c**. After the payment, **174 000 c** remains. The June 30 buckets sum to **12 000 + 24 000 + 30 000 + 48 000 + 60 000 = 174 000 c**. On July 1 their ages reach 1, 31, 61, 91 and 92 days. In the same bucket order the balances are **0, 12 000, 24 000, 30 000, 108 000 c**. The oldest bucket combines **48 000 + 60 000**, and the total stays **174 000 c**.

---

## Additional Golden & Money Verification Suites in `freeze-F7`

Beyond G01–G21 in `api/test/release-golden.test.ts`, `freeze-F7` (`f391f3e8`) ships three additional families of centime-exact automated money verification suites. Every figure below is asserted verbatim against the real PostgreSQL engine and HTTP API on synthetic fixtures.

### 1. Calculateur de devis — Golden Cases (11 public worked examples)

Every case below reproduces a published trade worked example with independent decimal hand-checks and asserts that `calc.quote_preview` equals the quote read back from `quotes` (`ht_centimes`, `vat_centimes`, `ttc_centimes`, `estimate_cost_centimes`, `margin_bp`) to the exact centime (20 % VAT, HT company except the TTC mechanics case).

#### Phase 0 + 1 Starter Templates & Fable Mechanics (`api/test/calc-golden.test.ts`)

| Exact Test Title | Key Verified Centime Figures |
| --- | --- |
| `Charpente métallique: EN 10365 masses -> 960,6 kg; cost 31 111,37; 20 % margin; one line in kg (achievable price) or exact forfait` | Sections: Acier `1 454 444 c` / `1 818 056 c`, Atelier `690 238 c` / `862 798 c`, Transport & montage `966 455 c` / `1 208 069 c`. Total cost **`3 111 137 c`**, base price **`3 888 923 c`**. Per-kg line (`960,6 kg × 4 048 c`): HT **`3 888 509 c`**, VAT **`777 702 c`**, TTC **`4 666 211 c`** (`margin_bp = 1999`). Forfait v2: exact HT **`3 888 923 c`**. |
| `BTP gros œuvre: CEMEX 350 kg ciment + 2 t mélange + 170 L eau per m³; per-unit sections; mark-up 25 %` | Section 1.1 (`12 m³`, unit cost `185 770 c`, unit price `232 213 c`, HT `2 786 556 c`) + Section 2.1 (`50 m²`, unit cost `10 525 c`, unit price `13 156 c`, HT `657 800 c`). Cost **`2 755 490 c`**, HT **`3 444 356 c`**, VAT **`688 871 c`**, TTC **`4 133 227 c`**. |
| `Négoce: valeur en douane 11 000 + consommation 1 100 + douane 2 200 = 14 300 (the source VAT base); 25 % margin` | Landed cost **`1 430 000 c`** (`1 000 000 + 50 000 + 50 000 + 110 000 + 220 000`), 25 % margin → HT **`1 906 667 c`**, VAT **`381 333 c`**, TTC **`2 288 000 c`** (`margin_bp = 2500`). |
| `Atelier / fabrication: 600 u x 62,50 + 1 400 h x 65 + 74 765 = 203 265,00 for 300 pieces (677,55 each); sold at cost (owner confirms)` | Cost **`20 326 500 c`** (`3 750 000 + 9 100 000 + 7 476 500`), `300 × 67 755 c` → HT **`20 326 500 c`**, VAT **`4 065 300 c`**, TTC **`24 391 800 c`** (`margin_bp = 0`). |
| `Calcul libre: 300 x 677,55 + 850 h x 80 + 42 585 = 313 850,00; remise 10 % on free-text lines (one rounding per line)` | Cost **`31 385 000 c`**, 10 % discount (`18 293 850 + 6 120 000 + 3 832 650`) → HT **`28 246 500 c`**, VAT **`5 649 300 c`**, TTC **`33 895 800 c`** (`margin_bp = 0`). |
| `Services: 15 j x 200 + 80 % charges + 320 divers = 5 720,00 (the source); target 6 500,00 -> 6 499,95 obtained over 15 days` | Cost **`572 000 c`** (`300 000 + 240 000 + 32 000`), target `650 000 c` → `15 j × 43 333 c` = HT **`649 995 c`**, VAT **`129 999 c`**, TTC **`779 994 c`** (`margin_bp = 1200`). |
| `Mechanics (Fable review): bars of 6 m (waste then step), a merged section spread line by line, rounding to 100 DH, a TTC company` | `20,5 m + 5 % = 21,525 m → 4 × 6 m = 24 m` (`60 000 c`), merged transport `18 750 c` spread via largest remainder, 100 DH rounding (`153 750 → 150 000 c`), TTC mode → `20,5 × 4 878 c + 6 × 13 333 c` = TTC **`179 997 c`**, per-rate VAT **`30 000 c`**, HT **`149 997 c`**. |

#### Phase 2a Trade Templates (`api/test/calc-golden-p2a.test.ts`)

| Exact Test Title | Key Verified Centime Figures |
| --- | --- |
| `BTP second œuvre: Castorama 7,20 m² of tiles (+10 %), Parexlanko 3,5 kg/m² in 25 kg sacks, Siniat S47 spacings; mark-up 25 %` | Carrelage cost `183 000 c` (`228 750 c` base) + Faux plafond cost `281 500 c` (`351 875 c` base); total cost **`464 500 c`**, base `580 625 c` → quote lines `7,2 × 31 771 = 228 751 c` + `20 × 17 594 = 351 880 c` → HT **`580 631 c`**, VAT **`116 126 c`**, TTC **`696 757 c`** (`margin_bp = 2000`). |
| `Peinture: Habitatpresto 25 m² x 2 couches / 10 m²/L = 5 L, +10 %, pots de 5 L -> 10 L; margin 20 %, price 116,00 DH/m²` | Cost **`232 000 c`** (`37 500 + 90 000 + 4 500 + 100 000`), 20 % margin → `25 m² × 11 600 c` = HT **`290 000 c`**, VAT **`58 000 c`**, TTC **`348 000 c`** (`margin_bp = 2000`). |
| `Menuiserie: Studyraid baie 900 x 2100 mm -> 11,968 m of profiles, +5 %, bars of 6 m -> 3 bars (18 m); margin 25 %` | Cost **`161 750 c`** (`72 000 + 46 650 + 18 000 + 4 100 + 21 000`), 25 % margin → HT **`215 667 c`**, VAT **`43 133 c`**, TTC **`258 800 c`** (`margin_bp = 2500`). |
| `Transport: travail-industrie.com 600 km en 2 jours = 276 + 634,78 + 48 = 958,78 EUR; margin 20 %, price per km rounded to 2,00` | Roulage `32 400 c` + Véhicule & chauffeur `63 478 c` = cost **`95 878 c`**, base `119 848 c` → `600 km × 200 c` = HT **`120 000 c`**, VAT **`24 000 c`**, TTC **`144 000 c`** (`margin_bp = 2010`). |

---

### 2. Moroccan 2026 Payroll — Golden Payslips & Real-Payslip Rules

#### Golden Payslips G1–G12 (`db/scripts/payroll-golden.ts`, checked by `db/test/payroll-compute.test.ts` & `docs/payroll/golden-payslips-2026.xlsx`)

All 12 cases verify 2026 Moroccan parameters (CNSS employee `4,48 %` / employer `8,98 %` capped at `600 000 c`, AMO `2,26 %` / `4,11 %` uncapped, AF `6,40 %`, TFP `1,60 %`, frais pro `35 %` ≤ `7 800 000 c/yr` / `25 %` above with monthly cap `TRUNC(35 000 / 12, 2) = 291 666 c`, 2026 IR barème `0 %–37 %`, family reduction `60 000 c/yr` per dependent capped at 6 = `360 000 c/yr`, and `ROUNDUP` net to pay to whole dirham):

| Case | Scenario | Gross (c) | CNSS / AMO (c) | Frais pro (c) | Net taxable (c) | IR (c) | Net (c) | Net to pay (c) | Employer total (c) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **G1** | SMIG mensuel (`191 h × 17,92`) | 342 272 | 15 334 / 7 735 | 119 795 | 199 408 | 0 | 319 203 | **319 300** | 72 184 |
| **G2** | `5 000,00` mensuel | 500 000 | 22 400 / 11 300 | 175 000 | 291 300 | 0 | 466 300 | **466 300** | 105 450 |
| **G3** | Seuil frais pro `6 500,00` (`35 %`) | 650 000 | 26 880 / 14 690 | 227 500 | 380 930 | 4 760 | 603 670 | **603 700** | 132 595 |
| **G4** | `6 501,00` (`25 %`, cliff verified) | 650 100 | 26 880 / 14 692 | 162 525 | 446 003 | 11 267 | 597 261 | **597 300** | 132 607 |
| **G5** | `6 500,00`, 2 dependents (IR floor 0) | 650 000 | 26 880 / 14 690 | 227 500 | 380 930 | 0 | 608 430 | **608 500** | 132 595 |
| **G6** | `8 000,00`, 3 dependents | 800 000 | 26 880 / 18 080 | 200 000 | 555 040 | 12 675 | 742 365 | **742 400** | 150 760 |
| **G7** | Tranche 30 %, `11 000,00` | 1 100 000 | 26 880 / 24 860 | 275 000 | 773 260 | 81 978 | 966 282 | **966 300** | 187 090 |
| **G8** | Base `15 000` + 6 yr seniority + cap, 2 dep | 1 650 000 | 26 880 / 37 290 | 291 666 | 1 294 164 | 246 683 | 1 339 147 | **1 339 200** | 253 695 |
| **G9** | Tranche 37 %, `40 000`, 7 dep (cap 6) | 4 000 000 | 26 880 / 90 400 | 291 666 | 3 591 054 | 1 070 357 | 2 812 363 | **2 812 400** | 538 280 |
| **G10** | Journalier BTP (`22 j + 2×½ + 8 h HS`, adv `50 000 c`) | 363 750 | 16 296 / 8 221 | 127 313 | 211 920 | 0 | 339 233 | **289 300** | 76 715 |
| **G11** | Horaire (`191 h × 20`, HS day/night, 3 yr, 1 dep) | 439 950 | 19 710 / 9 943 | 153 983 | 256 314 | 0 | 410 297 | **410 300** | 92 786 |
| **G12** | `7 800,00`, 3 unpaid days (`/26`), 1 dep | 690 000 | 26 880 / 15 594 | 172 500 | 475 026 | 9 170 | 638 356 | **638 400** | 137 439 |

#### Real Moroccan Payslip Rules (`db/test/payroll-real-payslip-rules.test.ts`, migrations `1175`–`1176`)

All seven real-payslip rules (`DIFF-1`..`DIFF-7`, signed off by Ali on 2026-12-02/03) and December/leaving-month regularisations pass as ordinary green tests:

- `DIFF-1 frais professionnels cap = 35 000 / 12 TRUNCATED: 2 916,66 a month (Mosaid: 2 916,67)` — Monthly cap `291 666 c`; HIGH salary (`2 401 500 c` base + `120 075 c` seniority) gives `net_taxable = 2 146 041 c`.
- `DIFF-2 net to pay rounded UP to the whole dirham with an "Arrondies" gain line (low salary: + 0,82)` & `DIFF-2 net to pay rounded UP for the high salary too (net 22 425,83 → 22 426,00, "Arrondies" 0,17)` — LOW (`541 718 c → 541 800 c`, `arrondi_net = 82 c`) and HIGH (`2 242 583 c → 2 242 600 c`, `arrondi_net = 17 c`).
- `DIFF-3 IR 37 % bracket = net taxable × 37 % − 2 283,33 (monthly deduction), to the centime` — `round(2 146 041 × 0,37 − 228 333) = 565 702 c`.
- `DIFF-4`–`DIFF-7` & `once signed: exempt, lines as days × daily amount, net to pay rounded up; the posted entry balances to the centime` — Signed 2026 ceilings (panier `2 × SMIG/h = 35,84 DH/j`, transport `50 000 c/mo`, représentation `10 %` of base salary = `200 000 c` on `2 000 000 c` base); posted ledger entry balances to the centime (`Dr 61711 = 441 082 c`, `Dr 61713 = 130 442 c`, `Cr 4432 = 541 800 c`).
- `R5 two per-day lines of one exempt code share ONE ceiling built from their days added up (Fable review)` — `10 + 16 = 26` days share `26 × 3 584 = 93 184 c` ceiling, keeping full `80 600 c` panier exempt.
- `a full year at the cap: 11 × 2 916,66 then December 2 916,74 = 35 000,00; net taxable and IR follow` & `a leaver in June is regularised in June: 35 000 × 6 / 12 = 17 500,00` — 11 × `291 666 c` + Dec `291 674 c` = exact **`3 500 000 c`** YTD (`ytd_ir_centimes = 13 204 281 c`); June leaver regularised to exact **`1 750 000 c`**.

---

### 3. Post-Dec-2 Money Rules Covered by Automated Tests

| Rule / Issue | Test File & Exact Test Title(s) | Verified Centime & Ledger Invariants |
| --- | --- | --- |
| **Holdback release from Paiements (`#315`)** | `api/test/cross-module/chain-04-marches-publics-retenue.test.ts` — `step 8: retenue released 2026-05-01 (contracts.holdback_release) -> only Dr 3421 / Cr 3423 960 000; revenue and VAT untouched` & `step 9: released retenue paid 500 000 (06-10) + 460 000 (06-20) -> receivable exactly 0; clock and interest unchanged` | D1 billed `8 000 000 c` HT / `1 600 000 c` VAT / `9 600 000 c` TTC (`960 000 c` held on `3423`); net `8 640 000 c` paid (`4 000 000 + 4 640 000 c`, moratory interest `25 304 c` display-only); releasing `960 000 c` posts strictly **`Dr 3421 / Cr 3423 = 960 000 c`** leaving `7124 = −8 000 000 c` and `4455 = −1 600 000 c` untouched; subsequent `500 000 + 460 000 c` clears `3421` to `0 c` and `5141` to `9 600 000 c`. |
| **Supplier bill VAT rate preservation & unverified-rate guard (`#316`, `#326`)** | `db/test/achats-a3d.test.ts` — `carries a uniquely reconstructed typed-total VAT rate to every receipt slice without changing centimes`, `P1-16 residual: a typed line with no single fitting rate is flagged to check, its VAT stays as typed; a fitting or zero-VAT line is not`, `cumulative rounding across 3 partial bills (typed_total and unit_price): sum matches PO line to the centime (X2-003)` | Typed PO `598 c` TTC / `100 c` VAT split across 3 receipts preserves `vat_rate_bp = 2000` with exact slices `199/33`, `200/34`, `199/33` (historical `10 700 / 700` preserves `700 bp`); ambiguous (`5 / 1`) or unmapped (`1 000 / 50`) lines are flagged `vat_unverified = true`, holding bill in `needs_check` (`vat_unverified`, exact typed VAT `151 c`); 3 partial bills of `0.111` sum to exact `100 c` TTC / `17 c` VAT (`33/6 + 34/5 + 33/6`). |
| **Issued cheque `51419 -> 5141x` clearing & Loi 69-21 (`#303`)** | `api/test/cross-module/chain-13-cheque-bank-link-69-21.test.ts` — `sets up two bank accounts, confirms a 75-day-old supplier bill, prints and hands over a cheque on bank 2 (4411 -> 51419)`, `links the cheque to bank 2 statement debit line -> posts 51419 -> bank2 5141x, sets Loi 69-21 effective debit date, keeps PR #292 guard`, `safely unlinks (reverses 51419->5141x via _ledger_reverse_entry) and re-links cleanly via Rapprochement bancaire` | `240 000 c` TTC (`40 000 c` VAT) supplier bill handed over via cheque posts `Dr 4411 / Cr 51419 = 240 000 c` in Bank 2 journal (bill remains `openCentimes = 240 000` for Loi 69-21); linking Bank 2 debit line posts **`Dr 51419 / Cr 5141x = 240 000 c`** and sets `openCentimes = 0`, `settledOn = today`; unlink reverses `Dr 5141x / Cr 51419 = 240 000 c` and reopens Loi 69-21; re-link clears cleanly. |
| **Per-bank ledger posting (`#250`)** | `api/test/ledger-per-bank.test.ts` — `routes multi-bank payments, slips, statements, and reports through HTTP ops` | Legacy `5141 = 10 000 c`, Bank 1 (`51411` / `BQ1`) `+80 000 c − 500 c` fee (`6147`) = `79 500 c` (Bank 1 closing `89 500 c`), Bank 2 (`51412` / `BQ2`) `−30 000 c` supplier transfer → `ledger.bank_reconciliation` total ledger **`59 500 c`** (`10 000 + 79 500 − 30 000`), statement balance `80 000 c`. |
| **RISMA 20 % VAT subscription invoice (`#380`, `#435`)** | `db/test/paid-subscriptions.test.ts` — `a trial company pays a quarter: active at once, the period starts at the END of the trial, grace +10, the chosen tier, invoice FAC-<year>-<n> at 20 %`; `api/test/admin-billing.test.ts` — `is a PDF with the totals to the centime, the seller block with every identifier, and the client identity`, `a discount: the invoice shows the list price line, a « Remise » line with its reason, and the totals of the price charged` | Grid at 20 % VAT (yearly = 10 months for 12): Atelier Q **`74 700 + 14 940 = 89 640 c`**, Atelier Y `249 000 + 49 800 = 298 800 c`, Pro Q `149 700 + 29 940 = 179 640 c`, Pro Y **`499 000 + 99 800 = 598 800 c`**, Marchés Q `269 700 + 53 940 = 323 640 c`, Marchés Y `899 000 + 179 800 = 1 078 800 c`. Discounted Pro Q (`149 700 − 29 700 = 120 000 c` HT + `24 000 c` VAT = **`144 000 c`** TTC) with frozen seller identity for byte-identical reprints. |

---

## Sign-Off (R3 — `freeze-F7`)

| Scope | Reviewer | Status | Date / Reference |
| --- | --- | --- | --- |
| G01–G21 golden money & VAT reference cases (`release-golden.test.ts`) | Accountant | **Approved (OK)** | 2026-12-02 |
| G01–G18 centime audit; Calculateur mechanics (`calc-golden.test.ts`); payroll multi-line allowance ceiling (`payroll-real-payslip-rules.test.ts`); W4-7a cheque-bank-link (`chain-13`) | Fable | **Verified to the centime** | 2026-12-02 – 2026-12-05 |
| Real Moroccan payslip rules (`DIFF-1`..`DIFF-7`, migrations `1175`–`1176`) & 2026 exempt payroll allowances ceilings | Ali | **Signed off** | 2026-12-02 / 2026-12-03 |
| **`freeze-F7` (`f391f3e8`) additions**: reconciled `G16b (#95)` & `G17b (#103)` (zero `it.fails`), Calculateur 11 golden cases, payroll G1–G12 + regularisations, post-Dec-2 money rules (`#250`, `#303`, `#315`, `#316`, `#326`, `#380`, `#435`) | **Ali** | _Pending sign-off_ | _Signature / Date: ___________________ / 2026-12-____ |
| **`freeze-F7` (`f391f3e8`) additions** (same scope above) | **Accountant** | _Pending sign-off_ | _Signature / Date: ___________________ / 2026-12-____ |
