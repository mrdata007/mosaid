# Mosaid R6 Gate #6 — 1-Working-Day Human Test Checklist

> **Gate reference:** [`docs/launch/rehearsal-go-live-gate.md`](./rehearsal-go-live-gate.md) (Line #6 — *Human day*)
> **Workflow baseline:** [`docs/launch/workflow-catalogue.md`](./workflow-catalogue.md) (143 green rows across 27 operational areas on `freeze-F7`)
> **Target company:** `Atelier Répétition SARL` (synthetic rehearsal company flagged in `app.test_companies`, synthetic mod-97 ICE `009999999000012` — **strictly synthetic data only**, zero real personal data)

---

## 0. Session Metadata & Hardware Setup

Complete before starting Block 1. Use a real smartphone (viewport **375–390 px**, e.g. iPhone SE/14 or Android Chrome) and a real desktop/laptop browser on a standard Moroccan network connection (4G/Wi-Fi).

| Field | Value |
|---|---|
| **Test date** | `2026-12-___` |
| **Tester name (Ali or named tester)** | |
| **Frozen release tag / commit** | `freeze-F___` (`________`) |
| **Company tested** | `Atelier Répétition SARL` (`009999999000012`, `app.test_companies = true`) |
| **Desktop device & browser** | e.g. Windows/Mac · Chrome/Edge/Safari v___ (`1440×900`) |
| **Phone device & browser (375–390 px)** | e.g. iOS Safari / Android Chrome (`___×___ px`) |
| **Network condition** | e.g. Fiber Wi-Fi / 4G mobile |
| **Start time / End time (Africa/Casablanca)** | `__:__` → `__:__` |

### Pass/Fail Rules for Gate #6

1. **Zero `S1` (blocking)** and **zero `S2` (serious)** defects remain open at day-end.
2. All **6 blocks** are executed across **Desktop + Phone (375–390 px)** and **French + Arabic (RTL)**.
3. Live hardware wall-clock budgets pass:
   - **Sign-in:** target **≤ 3.0 s** (from submit tap/click to `Accueil` interactive).
   - **Invoice create + post:** target **≤ 3.0 s** (from « Valider / Comptabiliser » click to posted `FA-YYYY-NNNN` visible).
4. All numbers display in **Western digits (`0-9`)** in both French and Arabic, and all money figures match expected totals to the centime.

---

## 1. Live Hardware Timing Boxes (Mandatory Measurements)

Measure wall-clock time with a stopwatch (or browser DevTools Network/Performance panel) on live hardware — **3 trials per device** after cold/warm navigation.

### 1A. Sign-in Latency (Target: ≤ 3.0 s)

| Trial | Device / Viewport | Language | Login method | Start (`mm:ss.s`) | Interactive `Accueil` (`mm:ss.s`) | Duration (s) | Pass (≤ 3.0 s)? | Notes |
|---|---|---|---|---|---|---:|---|---|
| 1 | Desktop (`≥ 1280 px`) | FR | Password / PIN | | | | `[ ]` Pass / `[ ]` Fail | |
| 2 | Desktop (`≥ 1280 px`) | AR (RTL) | Password / PIN | | | | `[ ]` Pass / `[ ]` Fail | |
| 3 | Desktop (`≥ 1280 px`) | FR | Re-login after logout | | | | `[ ]` Pass / `[ ]` Fail | |
| 4 | Phone (`375–390 px`) | FR | Password / PIN | | | | `[ ]` Pass / `[ ]` Fail | |
| 5 | Phone (`375–390 px`) | AR (RTL) | Password / PIN | | | | `[ ]` Pass / `[ ]` Fail | |
| 6 | Phone (`375–390 px`) | FR | Re-login / PWA icon | | | | `[ ]` Pass / `[ ]` Fail | |

### 1B. Invoice Create + Post Latency (Target: ≤ 3.0 s)

Measure **two timings** per trial: (a) saving a new 3-line draft invoice (`invoices.create`), and (b) posting the invoice (`invoices.post` → official `FA-YYYY-NNNN` rendered).

| Trial | Device / Viewport | Language | Create draft (s) | Post to `FA-YYYY-NNNN` (s) | Combined / Post Pass (≤ 3.0 s)? | Assigned Number | Notes |
|---|---|---|---:|---:|---|---|---|
| 1 | Desktop (`≥ 1280 px`) | FR | | | `[ ]` Pass / `[ ]` Fail | `FA-2026-____` | |
| 2 | Desktop (`≥ 1280 px`) | FR | | | `[ ]` Pass / `[ ]` Fail | `FA-2026-____` | |
| 3 | Desktop (`≥ 1280 px`) | AR (RTL) | | | `[ ]` Pass / `[ ]` Fail | `FA-2026-____` | |
| 4 | Phone (`375–390 px`) | FR | | | `[ ]` Pass / `[ ]` Fail | `FA-2026-____` | |
| 5 | Phone (`375–390 px`) | FR | | | `[ ]` Pass / `[ ]` Fail | `FA-2026-____` | |
| 6 | Phone (`375–390 px`) | AR (RTL) | | | `[ ]` Pass / `[ ]` Fail | `FA-2026-____` | |

---

## 2. Full Working-Day Walkthrough (6 Operational Blocks)

Tick `[x]` only when observed directly on screen. Record every glitch (even cosmetic) in Section 3.

### Block 1 (08:30–09:30) — Setup, Login, PIN, CGU, Legal Profile & Roles

*Catalogue areas covered: `first steps`, `owner & account`, `PIN, face & verification`, `roles & rights`, `billing & trial`, `Excel/Odoo import`.*

| # | Check | Device | Lang | Done | Result / Notes |
|---|---|---|---|---|---|
| 1.1 | Sign in as **Owner** on Desktop and Phone; record timings in Table 1A. Confirm stacked buttons on Phone Login & PIN screens have clean vertical spacing (≥ 12 px) with no horizontal overflow. | Desktop + Phone | FR | `[ ]` | |
| 1.2 | Open **Paramètres › Téléphone** (PWA install guide) on Phone; confirm OS-specific instructions (iOS Safari / Android / Samsung) render cleanly. | Phone | FR | `[ ]` | |
| 1.3 | Open **Paramètres › Documents acceptés** (`CGU` + `ai_data`): verify published FR/AR texts open cleanly, owner acceptance timestamps are listed, and AI/voice status matches database setting (OFF until `ai_data` accepted). | Desktop | FR + AR | `[ ]` | |
| 1.4 | Open **Paramètres › Société** (legal details: ICE `009999999000012`, IF, RC + court city, Patente, CNSS, capital, address) and **Vérification (Checker)**: verify Checker approval status and invoicing-live toggle. | Desktop | FR | `[ ]` | |
| 1.5 | Check **Abonnement / Essai** (`plan.status`): verify trial badge/days remaining visible to Owner only (hidden from non-owner staff). | Desktop | FR | `[ ]` | |
| 1.6 | Verify **PIN step-up & PIN reduction**: perform a routine draft edit (no PIN asked), a small payment ≤ 10 000 DH (no PIN asked within daily limit), and a sensitive action (role change or accountant export → fresh PIN prompt appears). | Desktop + Phone | FR | `[ ]` | |
| 1.7 | Spot-check **Role Walls**: sign in on a secondary browser/private tab as `ventes` (cannot open `costs.view`, VAT, or payroll), `comptable_lecture` (can read VAT / Balance âgée / Dossier comptable, blocked on writes), and verify `owner`/`admin` never appear on shared-tablet worker tiles. | Desktop | FR | `[ ]` | |
| 1.8 | Check **Guide « Premiers pas »** (`Votre métier`, `Votre société`, `Vos données`, `Votre équipe`, `Premier devis/facture`, `Votre téléphone`): confirm progress bar and « Faire plus tard » / « Reprendre » work cleanly. | Desktop + Phone | FR | `[ ]` | |

---

### Block 2 (09:30–11:15) — Morning Sales, Calculateur de devis, Invoicing & Portal

*Catalogue areas covered: `calculateur`, `sales`, `accountant export` (invoice PDF), `collection`, `customer portal`.*

| # | Check | Device | Lang | Done | Result / Notes |
|---|---|---|---|---|---|
| 2.1 | Open **Calculateur de devis**: create a calculation from a trade template (e.g. *Menuiserie*, *Charpente métallique*, or *BTP second œuvre*), enter quantities, review costs & margin, test minimum-margin warning (Owner confirms), and run **« Et si… »** what-if without mutating the saved calculation. | Desktop | FR | `[ ]` | |
| 2.2 | Save a second version (`v2`) with a reason and open **Comparer les versions** (`v1` vs `v2`): verify totals, categories, and changed lines match to the centime. | Desktop | FR | `[ ]` | |
| 2.3 | Generate the **customer-safe annex PDF** from Calculateur: inspect visually to confirm **zero internal costs, margins, hourly rates, or formulas** appear anywhere on the PDF. Check internal cost sheet opens on demand for Owner only. | Desktop | FR | `[ ]` | |
| 2.4 | Convert Calculateur job to a **Ventes Quote** (`DV-2026-____`): verify totals match Calculateur preview to the centime, and verify the customer-safe annex is filed in Drive (`Ventes` folder). | Desktop | FR | `[ ]` | |
| 2.5 | Confirm Quote → **Sales Order** → create & post **Delivery Note (`BL`)** from default warehouse (verify stock decrements) → create a partial **Bon de retour (`BR`)** before invoicing (verify remaining invoiceable qty decreases and BR PDF prints source BL). | Desktop + Phone | FR | `[ ]` | |
| 2.6 | Create invoice from remaining BL quantity → pass **Checker** first-invoice check (if first invoice for that customer) → post official invoice (`FA-2026-____`). **Record latency in Table 1B (target ≤ 3.0 s).** | Desktop + Phone | FR | `[ ]` | |
| 2.7 | Download official **Invoice PDF**: verify CGI Art. 145 mentions (seller ICE/IF/RC/TP/CNSS/capital, buyer ICE for B2B, per-rate VAT table 20%/10%/0% Art. 92, payment terms, sequential number) and confirm reprint is identical. | Desktop | FR | `[ ]` | |
| 2.8 | Send posted invoice (or quote) **by e-mail with PDF attachment**: verify preview step, double-tap guard (sends once), and sent-history entry. | Desktop | FR | `[ ]` | |
| 2.9 | Execute a **Walk-in Particulier counter sale** (customer without ICE): direct invoice with immediate warehouse delivery + immediate cash payment into cash register → verify stock decrements, cash balance increases, invoice shows `Payée`, PDF omits buyer ICE cleanly. | Phone | FR | `[ ]` | |
| 2.10 | Issue **two Credit Notes (`AV-2026-____`)**: (a) commercial allowance without stock return, (b) return credit note (`returnTo: stock`) restoring stock quantity and marking invoice credited. | Desktop | FR | `[ ]` | |
| 2.11 | Test **Credit limit & Credit hold**: place a test customer on credit hold → confirm new quote is allowed, confirming quote / posting BL is blocked (`credit_hold`), Owner lifts hold with PIN → confirm succeeds. | Desktop | FR | `[ ]` | |
| 2.12 | Inspect **Relances d'impayés** (late invoice appears in queue, reminder prepared with zero penalty, non-blocking banner on new quote) and **Portail client** (Owner enables with PIN, invited customer sees only own invoices and exact open amount). | Desktop | FR | `[ ]` | |

---

### Block 3 (11:30–13:00) — Purchases, Stock, Phone Barcode Scan & Production

*Catalogue areas covered: `purchases`, `stock`, `production`.*

| # | Check | Device | Lang | Done | Result / Notes |
|---|---|---|---|---|---|
| 3.1 | Create a **Purchase Order (`BCF`)** to a synthetic supplier → send PO → record **partial Receipt (`BRF`)** from `magasin`/Owner → confirm PO shows `Réception partielle` and remaining qty → receive balance → verify stock increases and CMUP recalculates accurately. | Desktop | FR | `[ ]` | |
| 3.2 | Post a **Supplier Return (`Bon de retour fournisseur`)** against a posted receipt → verify stock decreases and `purchase_orders.remaining` reopens for replacement receipt. | Desktop | FR | `[ ]` | |
| 3.3 | Propose **Supplier Bill** linked to PO → pass Checker → confirm bill. Also confirm one **Direct supplier bill WITH stock** (no PO/receipt) into a chosen warehouse and verify CMUP updates. | Desktop | FR | `[ ]` | |
| 3.4 | Execute **Stock Transfer** (`Dépôt principal` → `Dépôt annexe`) and **Stock Scrap** (with mandatory reason → `Endommagé` location): verify `usableQtyBase` excludes damaged store and **Réapprovisionnement** lists items below `Stock minimum` taking on-order quantities into account. | Desktop + Phone | FR | `[ ]` | |
| 3.5 | Start a **Zone Count** or **Depot Stock Count** (`INV-2026-____`): enter counted quantities, review variance, post adjustment (PIN requested only if difference > 5 000 DH), and verify stock levels update immediately. | Phone + Desktop | FR | `[ ]` | |
| 3.6 | **Phone Camera Barcode Scan** (375–390 px): open scanner on a receipt, transfer, or stock count; scan an item barcode (+1), scan a carton packaging barcode (+12), hold same barcode in view (counted once), and scan an unknown code (plain message + « Associer à un article » button visible with `catalog.edit`). | Phone | FR | `[ ]` | |
| 3.7 | **Workshop Production (`Fabrication`)**: open/create a BOM + steps → create & launch production run → log & confirm shopfloor step time → consume raw materials (stock out) → close run → verify finished good enters stock at exact material + labour cost, and confirm `production`/`admin` role cannot see cost figures (`costs.view` wall). | Desktop + Phone | FR | `[ ]` | |

---

### Block 4 (14:00–15:30) — Chantiers (BTP), Marchés Publics, Pointage & Paie (RH)

*Catalogue areas covered: `building sites`, `tenders`, `projects`, `payroll`.*

| # | Check | Device | Lang | Done | Result / Notes |
|---|---|---|---|---|---|
| 4.1 | **Chantier & Site Stock**: open a synthetic building site (`Chantier`) with a tracked site store → create a site material request → transfer from depot to site store → consume materials on site → verify **site privacy wall** (`chef_chantier` sees assigned site + depot only, never a second hidden site or depot monetary values). | Desktop + Phone | FR | `[ ]` | |
| 4.2 | **Services Project & Timesheets**: log draft timesheet hours on a Services project task → validate timesheet (line locks) → inspect `Fiche projet` margin & actual labour cost (`costs.view` wall hides cost from non-authorized roles). | Desktop | FR | `[ ]` | |
| 4.3 | **Marchés Publics & Appels d'offres**: browse portal notices board, check `Pour vous` ranked recommendations & search profile on **Phone 375 px** (all fields fit cleanly without clipping), check **Aide au prix** (legal band + comparables, cost floor gated by `costs.view`). | Desktop + Phone | FR | `[ ]` | |
| 4.4 | **Marché & Décomptes**: open a synthetic public contract → verify terms check → draft & approve cumulative `Décompte` D1 & D2 → confirm 10% `retenue de garantie` capped at 7% of contract total, invoice link, and `Dossier marché` outstanding amount keeps released retenue until paid. | Desktop | FR | `[ ]` | |
| 4.5 | **Pointage (Daily Worker Attendance)** on **Phone (375–390 px)**: draft daily roll call for a site → chief signs → propose a new synthetic journalier (optional photo / ID photo) → Checker approves CIN → validate day → run `Corriger la journée` marking 1 worker absent → confirm `attendance.list` counts update immediately and CIN/CNSS remain masked for users without `employees.view`. | Phone + Desktop | FR | `[ ]` | |
| 4.6 | **Paie (Monthly Payroll)**: open monthly run (e.g. synthetic employees) → fill variable bonus & overtime → compute (verify CNSS/AMO/IR/ancienneté) → Owner check → post with fresh PIN (`PAIE-YYYY-NNNN` / `BP-YYYY-NNNN`) → download **Payslip PDF** (verify Moroccan legal mentions & byte-identical reprint). | Desktop | FR | `[ ]` | |
| 4.7 | **Déclarations & Paiement Paie**: inspect CNSS e-BDS monthly rollup (`DS_*.txt` 260-char export requires AF tick), 9421 (DTS) completeness view, **Bank salary file** (`SIMT type 34` / CSV + re-check under lock), and **Occasionnels** (30% IR withholding + bilingual voucher PDF). | Desktop | FR | `[ ]` | |

---

### Block 5 (15:45–17:00) — Trésorerie, Chèques/LCN, Rapprochement, TVA & Dossier Comptable

*Catalogue areas covered: `cash and bank`, `cheques/LCN`, `statement & aging`, `VAT report`, `accountant export`.*

| # | Check | Device | Lang | Done | Result / Notes |
|---|---|---|---|---|---|
| 5.1 | **Caisse & Dépenses**: create/inspect cash register → submit an expense proposal (e.g. 360.00 DH TTC) → confirm (no PIN ≤ 2 000 DH; PIN > 2 000 DH) → test cancelling a confirmed cash expense reverses cash once. | Phone + Desktop | FR | `[ ]` | |
| 5.2 | **Chèques & LCN Clients**: record 2 customer cheques → group into a **Bordereau de remise (`REM-YYYY-NNNN`)** and download the `REM-` PDF → mark Cheque 1 **Encaissé** (settles invoice & enters cash-basis VAT) → mark Cheque 2 **Impayé** with a rejection reason (reopens invoice & updates aging immediately). | Desktop | FR | `[ ]` | |
| 5.3 | **Chèques Fournisseurs & Impression**: open a cheque book on a bank account (verify RIB never leaked) → prepare a draft supplier cheque (test RAS allocation if applicable) → download a **specimen calibration PDF** → hand over cheque (posts `4411 → 51419`) → void one spare leaf with fresh PIN. | Desktop | FR | `[ ]` | |
| 5.4 | **Rapprochement Bancaire**: upload a synthetic bank statement CSV/XLSX preview (verify RIB/account number is masked in preview) → save statement → inspect match proposals → confirm clearing a customer cheque and linking a supplier cheque debit line (`51419 → 5141x`, sets Loi 69-21 effective debit date) → test clean unlink & re-link. | Desktop | FR | `[ ]` | |
| 5.5 | **Prévision de Trésorerie (30 jours)**: open cash forecast → verify 30-day low point, *Prudent* vs *Convenu* toggle, recurring costs, and verify payroll line is hidden from non-payroll roles. | Desktop + Phone | FR | `[ ]` | |
| 5.6 | **Relevé client & Balance âgée**: open `Relevé client` (verify opening balance, posted invoice, credit note, payment/RAS, exact running & closing balance) → open `Balance âgée` (AR & AP buckets: non échu, 1–30, 31–60, 61–90, 90+) → confirm totals match **Accueil** unpaid & overdue KPIs **to the centime**. | Desktop | FR | `[ ]` | |
| 5.7 | **Rapport TVA (Encaissement & Débits)**: open VAT report for the rehearsal month → verify mixed rates (20%, 10%, 0% Art. 92), credit note deductions, supplier cash-cap split (CGI Art. 106 > 5 000 DH/day), and **0.00 DH VAT** on settled opening items. | Desktop | FR | `[ ]` | |
| 5.8 | **Dossier Comptable (XLSX/ZIP Export)**: click export (verify fresh PIN prompt) → open downloaded `.xlsx` in Excel or LibreOffice Calc → confirm every sheet reconciles with `Rapport de taxes` to the centime and totals use live `SUBTOTAL(109,...)` formulas. | Desktop | FR | `[ ]` | |

---

### Block 6 (17:00–18:00) — Arabic (RTL) on Phone & Desktop, Inbox & Mosaid IA Proposals

*Catalogue areas covered: `phone 375 px & Arabic`, `inbox`, `Mosaid IA drafts`, `backups & restore`, `public site`.*

| # | Check | Device | Lang | Done | Result / Notes |
|---|---|---|---|---|---|
| 6.1 | Switch language to **العربية (Arabic)** via UserMenu on **both Desktop and Phone (375–390 px)**: confirm `<html dir="rtl" lang="ar">`, mirrored sidebar/drawer, clean button/tab alignment, **Western digits (`0-9`)** everywhere, and zero untranslated keys or clipped text. | Desktop + Phone | AR (RTL) | `[ ]` | |
| 6.2 | Check specific RTL screens: **Drive workspace panel** (mirrored logical padding), **Achats › Analyse** (month filter formatted in `ar-MA`), **Marchés** search profile at 375 px, and **Accueil** KPI cards. | Desktop + Phone | AR (RTL) | `[ ]` | |
| 6.3 | Execute an **Arabic Quote & Invoice flow**: create/open a customer with Arabic name → create & post quote/invoice (record Arabic timings in Table 1B) → download **Arabic Quote PDF** (verify mirrored RTL table, Arabic legal labels ICE/IF/RC/TP/CNSS/capital, zero French labels, repeated header on page 2 if multi-page) and **Arabic Invoice PDF** (`IBM Plex Sans Arabic`, Western digits). | Desktop + Phone | AR (RTL) | `[ ]` | |
| 6.4 | Export **Arabic Dossier Comptable (XLSX)**: open in Excel/LibreOffice and confirm worksheet is right-to-left (`RTL`) with Arabic headers and the posted Arabic invoice present. | Desktop | AR (RTL) | `[ ]` | |
| 6.5 | **Phone Arabic Barcode Scan (375–390 px)**: open scanner in Arabic RTL on a receipt/count and verify piece, carton, and unknown barcode feedback render clearly RTL. | Phone | AR (RTL) | `[ ]` | |
| 6.6 | **Inbox (`Boîte de réception`)**: enable public upload link (Owner) → upload a synthetic supplier invoice PDF via public link (confirm clear → convert to draft supplier bill) → upload a synthetic payslip PDF via same link (confirm **HR gatekeeper** routes it to RH folder, invisible to AI) → test **Corbeille** (Supprimer → Restaurer). | Desktop + Phone | FR + AR | `[ ]` | |
| 6.7 | **Mosaid IA Proposals (`Propositions de Mosaid IA`)**: confirm `Brouillons autorisés` toggle OFF prevents any AI draft creation → turn ON (after `ai_data` accepted) → review pending AI proposals on the Inbox Proposals screen: accept 1 stock transfer proposal (verify stock moves once after page reload), accept 1 new partner proposal, refuse 1 filing proposal (document stays in place), confirm payment proposal requires PIN, and verify AI never sees HR/payroll/costs without permission. | Desktop | FR | `[ ]` | |
| 6.8 | **Public Site Smoke (`mosaid.ma`)**: open `https://mosaid.ma` on Phone (375–390 px) & Desktop in FR and AR → verify Actualités list loads cleanly, tariffs/pages render with no broken images or horizontal scroll. | Desktop + Phone | FR + AR | `[ ]` | |

---

## 3. Defect & Friction Log

Log **every** issue discovered during the day.

- **S1 (Blocking):** Data loss, wrong money/VAT/stock calculation, security/isolation leak, crash, or inability to complete a core workflow. *(Blocks launch.)*
- **S2 (Serious):** Major workflow friction, broken layout hiding an action, failed PDF/export, or latency > 3 s on sign-in / invoice post. *(Blocks launch.)*
- **S3 (Minor):** Non-blocking UX rough edge, wording typo, minor alignment quirk.
- **S4 (Cosmetic / Idea):** Nice-to-have polish for post-launch.

| ID | Block # | Severity (`S1–S4`) | Screen / Route | Device & Viewport | Lang (`FR`/`AR`) | Expected Behavior | Actual Behavior | Evidence (Screenshot / Request ID) | Owner / Issue # |
|---|---|---|---|---|---|---|---|---|---|
| D-01 | | | | | | | | | |
| D-02 | | | | | | | | | |
| D-03 | | | | | | | | | |
| D-04 | | | | | | | | | |
| D-05 | | | | | | | | | |
| D-06 | | | | | | | | | |

---

## 4. Day-End Summary & Sign-Off (R6 Gate #6)

| Metric | Target | Observed | Status |
|---|---|---|---|
| Blocks completed (1 through 6) | 6 / 6 | `___ / 6` | `[ ]` PASS / `[ ]` FAIL |
| Desktop + Phone (375–390 px) both exercised | Yes | | `[ ]` PASS / `[ ]` FAIL |
| French + Arabic (RTL) both exercised | Yes | | `[ ]` PASS / `[ ]` FAIL |
| Sign-in wall-clock latency (all trials) | ≤ 3.0 s | Max `___ s` | `[ ]` PASS / `[ ]` FAIL |
| Invoice create + post wall-clock latency (all trials) | ≤ 3.0 s | Max `___ s` | `[ ]` PASS / `[ ]` FAIL |
| Open `S1` (blocking) defects | 0 | `___` | `[ ]` PASS / `[ ]` FAIL |
| Open `S2` (serious) defects | 0 | `___` | `[ ]` PASS / `[ ]` FAIL |
| Open `S3` / `S4` notes triaged | Logged | `___` | `[ ]` OK |

### Final Verdict & Signature

- **Gate #6 Verdict:** `[ ]` **PASS** (ready for go-live) · `[ ]` **FAIL** (fix S1/S2 defects and re-test)
- **Tester Name:** `____________________________________`
- **Ali Review / Approval:** `____________________________________`
- **Date (Africa/Casablanca):** `2026-12-____`
- **Comments:**
  > _Notes / follow-up actions:_
