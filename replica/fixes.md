# What Odoo users hate, what's missing, and our angle

**Sample: 135 unique reviews, 5 sources** — Trustpilot 55, Apple App Store 43 (FR/US/GB), Hacker News 23, French web 9, Odoo forum 5. 104 had star ratings. Collected 2026-11-17.
- Every quote is verbatim and linked (`reviews.csv`); all 69 Trustpilot quotes were re-checked word for word on the live pages.
- **Blocked / missing:** G2, Capterra, GetApp (refused automated access — not bypassed); Reddit (refused); Google Play (no reviews visible). **No Moroccan/MENA reviews found.**
- **Bias:** Trustpilot skews negative; App Store reviews are often about the mobile app only. Treat ranks as direction, not statistics.
- Separate first-party evidence (not reviews): Ali's own Odoo account — 2 888 goods receipts never processed, 190 unpaid invoices (23.6 M DH), manufacturing unused (see `recon.md`).
- Reviewers' words are research only — **never** on our landing page or ads, and Odoo's name never in our product name or ads.

## 1. What they hate (ranked by `reviews.py`, low stars weigh more)

| # | problem | reviews | sources | quotes |
|---|---|---|---|---|
| 1 | The mobile app is weak / unusable | 27 | 3 | "Clunky web app — Unusable" ([App Store](https://apps.apple.com/us/app/odoo/id1272543640?see-all=reviews)); "Odoo needs to update this app — The barcode app is really bad." ([App Store](https://apps.apple.com/us/app/odoo/id1272543640?see-all=reviews)) |
| 2 | Price, per-user licences, hidden costs | 21 | 3 | "Coûts cachés (maintenance de code, credits pour sms, credits pour scan ...)" ([Trustpilot FR](https://www.trustpilot.com/review/odoo.com?languages=fr)) |
| 3 | Customising needs developers / modules | 23 | 5 | "The software is advertised as highly customisable, but in my experience" ([Trustpilot](https://www.trustpilot.com/review/odoo.com?page=2)) |
| 4 | Support slow or unhelpful | 18 | 3 | "Support inefficace et peu réactif." ([App Store FR](https://apps.apple.com/fr/app/odoo/id1272543640?see-all=reviews)) |
| 5 | Upgrades / migrations break things | 16 | 4 | "ne marche pas en version 19" ([App Store FR](https://apps.apple.com/fr/app/odoo/id1272543640?see-all=reviews)) |
| 6 | Implementation needs consultants, long and painful | 16 | 3 | "Their software is over complicated and implementation process was terrible." ([Trustpilot](https://www.trustpilot.com/review/odoo.com)) |
| 7 | Too complex, not user friendly | 12 | 4 | "If you're looking for a client-centric and easy to use UX- & UI-friendly system, don't go with Odoo." ([Trustpilot](https://www.trustpilot.com/review/odoo.com?page=2)) |
| 8 | Commercial practices (pushy sales, training at 2 500 €, fine print, billing after cancellation) — from the hand-read list | ~8 | 2 | "Entre les formations à 2 500 € et les petites lignes cachées dans le devis" ([Trustpilot FR](https://www.trustpilot.com/review/odoo.com?languages=fr)) |
| — | Inventory / stock problems | 13 | 4 | avg 3.5★ — mixed, not a strong complaint here |
| — | Manufacturing, data entry, small-business fit | 2–3 each | 1–2 | **thin** — not a trend in this sample |

## 2. What is missing (asked by name) — all thin

- A working mobile app (password reset, timer, barcode) — App Store, 3 reviews.
- Subscription flexibility — Trustpilot, 1.
- Documentation for the small adjustments people need — Hacker News, 1.

## 3. What is unsolved (positioning)

- **Businesses without IT staff or budget for consultants** — implementation + customisation complaints together = 39 reviews across 5 sources. This is the gap.
- **Non-technical users** — complexity (12) + mobile (27). Nobody in the sample talks about users who **cannot read**; that is our own insight from Ali's market, not review evidence.
- **Morocco** — no evidence in the sample (no reviews found). Our Moroccan-specific case rests on Ali's account data and design research, and must be validated with the pilot.

## 4. Fix plan (evidence × cheapness)

| # | fix in our ERP | size | where | evidence |
|---|---|---|---|---|
| 1 | Phone app that really works: offline, picture-first, every role (Plan 4) | L | Plan 4 Blocks B–D | mobile 27 / 3 sources |
| 2 | Set-up in a day without consultants: Odoo/Excel import + ready-made sector templates + AI fills data from photos | M | Odoo import (building) + Plan 4 Block C | implementation 16, customisation 23 |
| 3 | No developers needed: CEO configures roles, products, steps by taps; no custom code per client | M | Plan 4 Block C (already the design) | customisation 23 |
| 4 | One clear price, everything included (no SMS/scan credits, no paid "implementation" upsell), cancel anytime | S | pricing — `/replica-launch` | price 21, commercial ~8 |
| 5 | Updates never break: one hosted version, every update tested on PostgreSQL 16 before release, no per-client code | S | Block E process (already our test discipline) | upgrades 16 |
| 6 | Local support in Darija/French on WhatsApp/phone, answer within the day | S | operations | support 18 |
| 7 | Simple by default: max 2 views per screen, spoken help, no-reading rule | (core) | Plan 4 | complexity 12 |

Rows added to `features.csv` with `original = no`.

## 5. The angle (recommendation first)

**A (recommended)**
> For Moroccan workshops and distributors who can't pay consultants and developers to make an ERP work, [our app] sets itself up in a day — from photos and taps, in Darija — and works on the phones your team already has.
> Evidence: implementation + customisation, 39 reviews across 5 sources; mobile, 27 across 3.

**B**
> For small-business owners tired of per-user licences, credits and fine print, [our app] is one clear monthly price with everything included.
> Evidence: price 21 + commercial practices ~8, 3 sources.

**C**
> For teams that work on the shop floor, not at a desk, [our app] is a phone app that works offline, by taps and photos.
> Evidence: mobile app, 27 reviews across 3 sources.

A wins because it combines the two biggest review themes with what only we do (no-reading, Darija, photos). B is the pricing line inside A. C becomes the product demo.

Next: `/replica-brand` (name, palette, voice) — and a lawyer before any comparison with Odoo by name.
