# Mosaid R6 Gate #12 — Owner Onboarding Paths & Timed Rehearsal Sheet

> **Gate reference:** [`docs/launch/rehearsal-go-live-gate.md`](./rehearsal-go-live-gate.md) (Line #12 — *Onboarding & training record*)
> **Target:** Run, record, and time the full owner onboarding journey end-to-end for **both** Moroccan SME starting paths — **Path A (« Démarrer de zéro »)** and **Path B (« Importer depuis Excel / un autre outil »)** — using **strictly synthetic data** (`app.test_companies = true`, mod-97 synthetic ICEs starting with `00999999`).

---

## 0. Session Metadata & Rehearsal Setup

| Field | Path A (« Démarrer de zéro ») | Path B (« Importer depuis Excel ») |
|---|---|---|
| **Rehearsal date** | `2026-12-___` | `2026-12-___` |
| **Owner / Tester name** | | |
| **Facilitator / Observer** | | |
| **Frozen release tag / commit** | `freeze-F___` (`________`) | `freeze-F___` (`________`) |
| **Synthetic company name** | `Atelier Zéro Répétition SARL` | `Atelier Répétition SARL` |
| **Synthetic mod-97 ICE** | `009999993000174` | `009999999000012` |
| **Device & viewport** | Desktop + Phone (`375–390 px`) | Desktop (+ Phone check) |
| **UI language** | `[ ]` FR · `[ ]` AR | `[ ]` FR · `[ ]` AR |
| **Target total elapsed time** | **≤ 20 min** (owner self-paced) | **≤ 35 min** (with 5 starter CSVs + `import-compare`) |

---

## 1. Side-by-Side Path Overview

| Phase | Path A — « Démarrer de zéro » | Path B — « Importer depuis Excel / un autre outil » |
|---|---|---|
| **1. Entry & Activation** | Demo request conversion (or self-signup 7-day trial on the plan chosen on the form) → e-mail activation link → phone verification → choose password & PIN | Same activation flow (or staff `create-company` access sheet) → Owner activates seat & PIN |
| **2. Legal & Consent Gate** | First sign-in → accept published **CGU** (FR/AR) + decide **Mosaid IA (`ai_data`)** consent (OFF by default until accepted) | Same CGU + `ai_data` consent gate on first sign-in |
| **3. Guided Setup (« Premiers pas »)** | Welcome modal → **« Votre métier »** (primary activity) → **« Votre société »** (legal details + Checker approval) | Same **« Votre métier »** + **« Votre société »** (ICE/IF/RC/Patente/CNSS/capital + Checker approval + invoicing live ON) |
| **4. Master Data & Openings** | Manual entry: create 1st customer (+ Checker) & 1st product/service | Import 5 CSV fixtures from [`tools/rehearsal-fixtures/`](../../tools/rehearsal-fixtures/README.md): `customers.csv` (10), `suppliers.csv` (6), `products.csv` (25, tick *Créer les unités manquantes*), `opening-customer-invoices.csv` (5 = `117 251,50 MAD`), `opening-supplier-bills.csv` (4 = `71 346,00 MAD`) |
| **5. Numbering & First Documents** | Create 1st Quote (`DV-YYYY-0001`) → convert & post 1st official Invoice **`FA-YYYY-0001`** (Checker check + PDF) | Set 2026 invoice start number to **`147`** (`#272`, migration `1162`) → verify preview **`FA-2026-0147`** → post 1st invoice **`FA-2026-0147`** & 2nd **`FA-2026-0148`** → confirm cross-year lock |
| **6. Team / Verification Proof** | Invite 1 staff member (role + access sheet / phone enrolment) & confirm « Premiers pas » card completion | Run read-only **`import-compare`** CLI (`--cutoff 2026-03-31`) → verify exact 0-centime match on AR/AP/counts/sequence |

---

## 2. Path A — « Démarrer de zéro » (Timed Step-by-Step Sheet)

Use a fresh synthetic test company (`app.test_companies = true`, valid mod-97 synthetic ICE `009999993000174` — `9999993000174 % 97 = 0`).

| Step | Action & Expected Outcome | Start (`HH:MM:SS`) | End (`HH:MM:SS`) | Duration (`mm:ss`) | Pass | Friction / Notes |
|---:|---|---|---|---|---|---|
| A1 | **Demo conversion or 7-day self-signup:** Submit synthetic prospect (or admin converts demo request in 1 click) → activation e-mail arrives with direct unrewritten link. | | | | `[ ]` | |
| A2 | **Account activation:** Open single-use activation link → verify phone number → set password & personal 4–6 digit PIN → link is spent on completion. | | | | `[ ]` | |
| A3 | **First sign-in + CGU / AI consent gate:** Sign in on Desktop (note latency ≤ 3 s) → read & accept published **CGU** (FR/AR) → explicitly choose **Pas maintenant** or **Accepter** on `ai_data` (verify AI stays OFF if deferred). | | | | `[ ]` | |
| A4 | **Welcome & « Votre métier »:** Claim welcome dialog → pick primary activity (e.g. *Atelier et fabrication* or *BTP, gros œuvre*) in **Premiers pas › Votre métier** → save & confirm step turns `Terminée`. | | | | `[ ]` | |
| A5 | **« Votre société » (Legal profile + Checker):** Fill synthetic legal identity (SARL, capital `100 000 DH`, ICE `009999993000174`, IF `99300011`, RC `99301` Casablanca, Patente `99300011`, CNSS `9930012`, address) → approve in **Vérification** (Checker / Owner self-check) → turn official invoicing **ON** with fresh PIN. | | | | `[ ]` | |
| A6 | **First customer & first product:** Create 1 synthetic B2B customer (valid mod-97 ICE `009999991000131`, approve Checker check) and 1 product/service (unit `pce`, HT price `420,00 DH`, TVA `20 %`). | | | | `[ ]` | |
| A7 | **First Quote (`DV-2026-0001`):** Create a quote for the customer → verify HT/TVA/TTC math → confirm/send quote → download Quote PDF and confirm legal layout. | | | | `[ ]` | |
| A8 | **First Posted Invoice (`FA-2026-0001`):** Create invoice from quote/order → pass Checker first-invoice check → post official invoice → verify exact number **`FA-2026-0001`** (latency ≤ 3 s) and download CGI Art. 145 PDF. | | | | `[ ]` | |
| A9 | **Invite 1 staff member & phone guide:** Open **Premiers pas › Votre équipe** → add 1 synthetic employee (`ventes`, phone `+212600000301`) → generate access sheet / enrolment link → review **Premiers pas › Votre téléphone** (PWA install guide) → verify progress bar updates cleanly. | | | | `[ ]` | |
| **TOTAL A** | **End-to-end Path A elapsed time** *(Target ≤ 20 min)* | | | **`__:__`** | `[ ]` | |

---

## 3. Path B — « Importer depuis Excel / un autre outil » (Timed Step-by-Step Sheet)

Use the synthetic rehearsal company `Atelier Répétition SARL` (`009999999000012`, `app.test_companies = true`) and the 5 pre-verified CSV fixtures in [`tools/rehearsal-fixtures/`](../../tools/rehearsal-fixtures/README.md).

| Step | Action & Expected Outcome | Start (`HH:MM:SS`) | End (`HH:MM:SS`) | Duration (`mm:ss`) | Pass | Friction / Notes |
|---:|---|---|---|---|---|---|
| B1 | **Activation, first sign-in & CGU/AI consent:** Complete owner login, accept published CGU, set `ai_data` choice, and confirm **Votre métier** in the guide. | | | | `[ ]` | |
| B2 | **Company legal profile & Checker approval:** Fill legal details (`009999999000012`, IF `99000011`, RC `99001` Casablanca, Patente `99000011`, CNSS `9900012`, capital `200 000 DH`), approve Checker check, verify 2026 VAT rates (`20%`, `10%`, `0%`) are active, and switch official invoicing **ON**. | | | | `[ ]` | |
| B3 | **Import `customers.csv` (10 rows):** *Contacts › Clients › Importer* → verify all 12 columns auto-map → Dry-run (`10 OK, 0 errors, 0 warnings`) → Run → verify 10 customers created (8 B2B + 2 Particulier) & Checker queue populated. | | | | `[ ]` | |
| B4 | **Import `suppliers.csv` (6 rows):** *Achats › Fournisseurs › Importer* → verify all 12 columns auto-map → Dry-run (`6 OK, 0 errors, 0 warnings`) → Run → verify 6 suppliers created. | | | | `[ ]` | |
| B5 | **Import `products.csv` (25 rows):** *Inventaire › Articles › Importer* → tick **« Créer les unités manquantes »** at step *Colonnes* → verify all 11 columns auto-map → Dry-run (`25 OK, 0 errors, 0 warnings`) → Run → verify 25 products/services across 20%, 10%, 0% VAT created. | | | | `[ ]` | |
| B6 | **Import `opening-customer-invoices.csv` (5 rows):** *Comptabilité › Importer › Factures clients impayées d'ouverture* → set Cutover date `2026-03-31` & Expected total **`117 251,50`** MAD → enter fresh PIN → Dry-run (`5 OK`, exact control total match) → Run → verify `Balance âgée` AR = `117 251,50 MAD` and VAT report = `0,00 MAD`. | | | | `[ ]` | |
| B7 | **Import `opening-supplier-bills.csv` (4 rows):** *Comptabilité › Importer › Factures fournisseurs impayées d'ouverture* → set Cutover date `2026-03-31` & Expected total **`71 346,00`** MAD → Dry-run (`4 OK`, exact control total match) → Run (single PIN window reused) → verify `Balance âgée` AP = `71 346,00 MAD` and VAT report = `0,00 MAD`. | | | | `[ ]` | |
| B8 | **Set 2026 invoice start number (`#272`, migration `1162`):** Approve Checker check for `Menuiserie Atlas Test SARL`. Set next 2026 invoice number to **`147`** (Owner + fresh PIN via `company.set_invoice_start_number`) → verify answer `FA-2026-0147` with `warning: null` (continuing right after `OLD-FA-2026-0146`). | | | | `[ ]` | |
| B9 | **Post first invoice continuing sequence:** Create draft invoice for `Menuiserie Atlas Test SARL` → confirm preview **`FA-2026-0147`** → pass Checker first-invoice check → post → verify **`FA-2026-0147`** (and optionally post #2 → **`FA-2026-0148`**) + verify subsequent start-number edit is refused `409 already_decided`. | | | | `[ ]` | |
| B10 | **Run read-only `import-compare` verification:** Run `npm run import-compare -- --company <UUID> --cutoff 2026-03-31 --codes PAN-MDF18,ACI-IPE160,BTP-CIM45,EXP-MOB00 --format markdown` → confirm `10` customers, `6` suppliers, AR `117 251,50 MAD` (5 open), AP `71 346,00 MAD` (4 open), sampled SKUs `OK`, and sequence `FA-2026-0147` (or `FA-2026-0149` if 2 invoices posted) with zero warning. | | | | `[ ]` | |
| **TOTAL B** | **End-to-end Path B elapsed time** *(Target ≤ 35 min)* | | | **`__:__`** | `[ ]` | |

---

## 4. Friction & Training Notes

Record any step where a first-time Moroccan SME owner paused, asked a question, mis-clicked, or needed extra explanation (use this to refine onboarding help copy or WhatsApp walkthrough notes).

| Path (`A`/`B`) | Step # | Question / Friction Observed | User-facing Fix or Training Note | Severity (`S1–S4`) |
|---|---|---|---|---|
| | | | | |
| | | | | |
| | | | | |
| | | | | |

---

## 5. Gate #12 Summary & Sign-Off

| Metric | Target | Observed | Status |
|---|---|---|---|
| Path A (« Démarrer de zéro ») completed end-to-end | Yes, `FA-2026-0001` posted + 1 staff invited | Duration: `__:__` | `[ ]` PASS / `[ ]` FAIL |
| Path B (« Importer depuis Excel ») completed end-to-end | Yes, 5 CSVs imported + `FA-2026-0147` posted + `import-compare` 0-centime match | Duration: `__:__` | `[ ]` PASS / `[ ]` FAIL |
| Blocking onboarding confusion or errors (`S1` / `S2`) | 0 | `___` | `[ ]` PASS / `[ ]` FAIL |
| Training / help notes captured for support | Recorded above | | `[ ]` OK |

### Final Verdict & Signature

- **Gate #12 Verdict:** `[ ]` **PASS** · `[ ]` **FAIL**
- **Run by (Lead / Facilitator):** `____________________________________`
- **Signed by Ali:** `____________________________________`
- **Date (Africa/Casablanca):** `2026-12-____`
- **Evidence attached:** `[ ]` `import-compare` output · `[ ]` `FA-2026-0001` PDF (Path A) · `[ ]` `FA-2026-0147` PDF (Path B)
