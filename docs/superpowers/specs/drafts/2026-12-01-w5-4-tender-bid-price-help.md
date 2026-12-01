# W5-4 — Tender Bid Price Help (Marchés Publics) (Research & Spec Draft)

**Date:** 2026-12-01 | **Wave:** 5 (Docs-only draft for architecture) | **Status:** Draft

---

## 1. The User Problem

Bidding on Moroccan public tenders (*marchés publics*) is a high-stakes guessing game for SMEs: under the 2023 procurement decree, bidding slightly too low gets you automatically disqualified as "abnormally low," while bidding slightly too high loses to the offer closest below the reference price. Most SME owners—especially those who do not read dense spreadsheets or legal decrees—price their bids by gut feel and lose winnable contracts by 2–5%. They need a simple, visual price-range guide right inside the tender they are preparing, showing the legal safe band and what similar past lots were actually awarded for.

---

## 2. What Mosaid Already Has (Reusable)

Mosaid already has a rich Marchés publics stack and a backend procurement-intelligence engine that is mostly unwired in the UI:

- **Tenders, lots, bordereau & own results:** `public.tenders`, `public.tender_lots`, `public.tender_price_lines`, `public.customers` (`is_public_buyer`, `buyer_type`) (`db/migrations/0068_tenders.sql`, `0103`, `0214`, `0215`, `0660`). Stores `estimate_centimes`, `nature` (`travaux | fournitures | services`), `winner_name`, `winning_amount_centimes`, `our_rank`. Ops: `tenders.*`, `tender_lots.*`, `tender_lines.*` (`api/src/registry/tenders.ts`). Screens: `web/src/apps/marches/tenders.tsx` (`TENDERS_KANBAN`, `TENDERS_LIST`, `TENDER_FORM`), `panels.tsx` (`SummaryPanel`, `LotsPanel`, `BordereauPanel`, `ResultPanel`).
- **Shared PMMP notice catalog & polite importer:** `public.tender_notices`, `public.tender_notice_lots` (`0135`, `0212`, `0213`), `public.tender_notice_ai` (`0696`: 20 closed trade codes + requirements). Polite notice importer in `api/src/notices/` (`importer.ts`, `robots.ts`, `permission.ts`) fetches open notices from `www.marchespublics.gov.ma` at human pace (08:00–12:00 Casablanca, respecting robots/halt-on-refusal) — **does not scrape PVs/results**.
- **Recommendations & own price-position analysis:** `public.tender_reco_profiles`, `public.tender_reco_terms`, `public.tender_history_entries` (`0180`–`0182_marches_reco*.sql`). SQL functions `app._reco_results()`, `app.marches_patterns()`, and `app.marches_price_position()` (`0181_marches_history.sql`) already compute company-wide lost-bid gaps and `% of estimate`. Ops: `marches_reco.*`. Screens: `web/src/apps/marches/reco.tsx` (`RecoPage`), `analyse.tsx` (`AnalysePage`: *Gagné / perdu*, *Prix*, *Anciens résultats*).
- **PV ingestion & Procurement Intelligence engine (backend built, mostly unwired in UI):**
  - `public.tender_pv_revisions` (`0540_procurement_intelligence.sql`): company-scoped parsed PV offers, retained bids, and Art. 44 verification status (`MATCH | MISMATCH | REVIEW_REQUIRED`).
  - Fastify proxy `api/src/procurement-intelligence/routes.ts`: `POST /tenders/ingest-pv-file` (PDF/DOCX/DOC/HTML up to 12 MiB), `GET /api/v1/pmmp/priors`, `POST /api/v1/tenders/optimize-bid`, `POST /api/v1/tenders/auto-cost-cps`.
  - Python microservice `services/procurement-intelligence/`: already implements Décret n° 2-22-431 bands (`erp_core/profiles.py`), Art. 43/44 reference-price Monte Carlo + LP optimizer (`procurement/bid_optimizer.py`), hierarchical Bayesian priors (`procurement/bayesian_calibrator.py`), and offline PV PDF/OCR parsing (`documents/pv_formats.py`).
  - **Current UI wiring:** Only `web/src/apps/marches/pv-upload.tsx` (`PvUpload`) is wired, and only on `NOTICE_FORM` (`web/src/apps/marches/notices.tsx:630`). Neither `/api/v1/pmmp/priors` nor `/api/v1/tenders/optimize-bid` is called anywhere in `web/src/`.

---

## 3. What Is Missing

- **Data & matching logic:**
  - **Lightweight SQL/Fastify bid-range op (always-on, no `costs.view` required):** `optimize-bid` currently requires the optional Python `procurement` service, `costs.view`, and full CMUP line costing. We need a simple SQL-backed op (available to any `tenders.view` user) that returns: (a) the exact Décret 2-22-431 admissible band from `estimate_centimes` and `nature`, and (b) a suggested bid range (p25 / median / p75 of `winning_amount / estimate`) matched from similar past awards.
  - **Unified similarity matching across all award sources:** Combine `tender_pv_revisions`, `tender_history_entries`, and own won/lost `tenders`—matching by `nature`, `tender_notice_ai` trade code, `reco_object_sig` keyword overlap, buyer/region, and estimate size bucket—with a minimum sample-size guard (e.g., show "Not enough comparable awards yet" when n < 3).
  - **Optional shared public award archive (if approved):** Today `tender_pv_revisions` and `tender_history_entries` are strictly company-scoped (`company_id`). If Mosaid wants to help new users who have not uploaded PVs yet, a shared, human-paced public award table (mirroring `tender_notices`, populated only via user-uploaded public PVs or portal-compliant human-paced lookup—no bulk scraping) is not built yet.
- **Screens:**
  - **Bid Price Range card** on `TENDER_FORM` (`SummaryPanel`, `LotsPanel`, `BordereauPanel`) and `NOTICE_FORM`: visual bar showing the administration's estimate, the legal red zones (abnormally low / excessive), the suggested range from similar past awards, and the list of comparable past lots used.
  - **PV upload & history access** on `TENDER_FORM` (`ResultPanel`) and `AnalysePage` (currently only hidden inside `NOTICE_FORM`), plus a view of uploaded `tender_pv_revisions`.
  - Optional "Advanced bid simulator" button wiring the existing `GET /api/v1/pmmp/priors` and `POST /api/v1/tenders/optimize-bid` when the Python service is enabled.
- **External services:** None required beyond optional use of the existing internal `services/procurement-intelligence` container for PDF/OCR PV parsing.

---

## 4. Moroccan Rules & Facts

- **Décret n° 2-22-431 du 8 mars 2023 relatif aux marchés publics (effective 1 September 2023):**
  - **Automatic elimination thresholds (Art. 43 & 44):** Before computing the reference price, the commission eliminates offers that are:
    - **Excessive:** > **+20%** above the buyer's estimate (*estimation du maître d'ouvrage*).
    - **Abnormally low (OAB):** < **-20%** below estimate for **works (*travaux*)**, or < **-25%** below estimate for **supplies, services, and studies (*fournitures, services et études*)**.
  - **Reference price (*prix de référence*, P):** `P = (Estimate + Mean of retained offers) / 2`. The contract goes to the **most advantageous offer (*mieux-disant*)**, defined as the retained offer **closest to P from below** (or closest above if none are below).
  - **Unit-price check (Art. 44-C):** Even if the total bid is valid, abnormally low principal unit prices trigger a written justification procedure (at least 7 days).
  - Sources: Ministère de l'Économie et des Finances / SGG — [finances.gov.ma](https://www.finances.gov.ma), [marchespublics.gov.ma](https://www.marchespublics.gov.ma) (*any pending 2025/2026 reform moving thresholds to ±15%, referenced as `PROJET_REFORME_15PCT` in `profiles.py`: à vérifier whether enacted*).
- **Public award data on `marchespublics.gov.ma` (PMMP):**
  - Under Art. 46–47 of Décret 2-22-431, buyers must publish an **extract of the commission's PV (*extrait du procès-verbal*)** and **award results (*résultats des appels d'offres / avis d'attribution*)** on `marchespublics.gov.ma` within **24 hours** of finishing evaluation (and display it for at least 15 days).
  - **Format:** Web HTML result pages + downloadable **PDF** extracts (frequently scanned PDFs requiring OCR, which `services/procurement-intelligence` already handles with FR+AR Tesseract). Full internal PVs are not published online; no official open CSV/JSON API is provided (*exact PMMP Terms of Use / robots.txt rules for the Results section: à vérifier before enabling any automated human-paced fetch*). Source: [marchespublics.gov.ma](https://www.marchespublics.gov.ma).

---

## 5. Risks

- **Money / bad bids:** Small sample sizes (1–2 past lots) or mismatched scopes (e.g., comparing road earthworks with building concrete) can suggest a losing or money-losing price. Mitigation: always display sample count `n`, show the comparable lots transparently, label the output as an **indicative range only**, and never hide the user's own cost floor.
- **Privacy & confidentiality:** No HR/payroll data is touched. If a shared cross-company award archive is ever built, it must contain **only public PMMP award facts** (never a tenant's private internal costs, margins, or draft bids).
- **Security & portal compliance:** Strict **no bulk scraping** of `marchespublics.gov.ma`—respect `robots.txt`, human-paced access only, or rely on user-uploaded public PV PDFs (which already works offline via `POST /tenders/ingest-pv-file`). Uploaded PV files must stay sandboxed and size-capped (12 MiB limit already in place).
- **Cost:** SQL range calculation is free; optional Python OCR/Bayesian service runs on Mosaid's own server (CPU/RAM cost only, no per-call LLM fee needed for numeric range calculation).

---

## 6. Open Questions for Ali (Max 3)

1. **Data source for v1:** Should v1 rely **only on each company's own uploaded PVs + past bid history** (zero portal risk, immediate launch), or should we also build a **shared public award table** populated by human-paced PMMP result lookups / anonymized public PV extracts?
2. **Scope of the first UI:** Is a simple visual **"Safe Band + Past Awards Range"** card (pure SQL, works for all `tenders.view` users without CMUP costs) the right v1, keeping the Python Monte Carlo/LP `optimize-bid` tool as a v2 "Pro" feature?
3. **Showing past competitor names:** When listing comparable past awards inside the price-help widget, should we show the public winning company name from the PV, or only the lot title, buyer, date, estimate, and winning %?
