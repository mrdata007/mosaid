# Mon Atelier go-live gate (v2, 2026-11-28, from Fable's review)

Ali: Mon Atelier is a serious company; nothing may break for them. Their team does not start until every line
is true, with its proof written next to it. v1 was a bug-fix checklist; v2 (Fable) adds the data proof, a human
day, a freeze, proven recovery and rollback, alarms, separation and consent. Full review:
scratchpad fable-go-live-gate.md (2026-11-28).

## Release bar for every company (Ali, 2026-11-28: "100% without any problems")

No software can be proven to have zero bugs; the bar turns "100%" into checks that can pass or fail. Mosaid is
released to Mon Atelier or any company only when ALL hold on the frozen version:

| # | Must be true | How we prove it |
|---|---|---|
| R1 | Every workflow a company uses is listed (sales, purchases, stock, production, sites, payments, cheques/LCN, VAT, accountant export, roles/PIN, phone, Arabic, import) | Workflow catalogue, Ali signs it as complete |
| R2 | Each workflow has an automated end-to-end test on the real API and database, passing in CI | Catalogue: 100% of rows with a green test |
| R3 | Money is exact: reference scenarios with totals checked by the accountant run automatically | Golden tests green; accountant's OK on the expected figures |
| R4 | Clean streak: the swarm finds 0 blocking and 0 serious problems for 3 rounds in a row (at least 7 days) on the frozen version, on all 4 trade profiles (workshop, building, wholesale, services) | Swarm log |
| R5 | Holds under load: 10 people at once on a company the size of Mon Atelier (13,000 products, a year of documents) with no error and sign-in/invoice ≤ 3 s | Load test report |
| R6 | The 13 lines of the Mon Atelier gate below | Gate table |

Even then, the shadow run with Odoo stays: it is what guarantees a hidden problem cannot stop their business.

## The gate (Mon Atelier, Fable v2)

| # | Must be true | How we prove it | Owner | Status |
|---|---|---|---|---|
| 1 | Imported data equals Odoo at one cut-off date | Table: customers, suppliers, total owed by customers, total owed to suppliers, each open invoice by number, stock quantity on 30 sampled products | Lead builds, Ali signs | not started |
| 2 | Next invoice number follows Odoo's last one, no gap | Screenshot of both | Lead | not started |
| 3 | Fixes A-D live, then **freeze**: bug fixes only | PRs, CI 9/9, deploy log, frozen commit | Gemini, lead | A live; B fix round; C, D building |
| 4 | Money fixes reviewed | Fable verdict on block D | Fable | waiting on D |
| 5 | Swarm rehearsal on a fresh copy, on the frozen version: 0 blocking, 0 serious, documents exact to the centime | Report and triage | Gemini, lead | after freeze |
| 6 | Human day: owner and 2 staff do their real tasks on the copy, on their own phones | Task list ticked; sign-in and invoice under 3 s | Ali | after 5 |
| 7 | One real month of Mon Atelier VAT and sales export matches Odoo | Written OK | Accountant | after 3 |
| 8 | Full restore from the off-site box onto an empty machine, up to sign-in, timed | Drill log with duration | Lead, Ali (key) | off-site live; drill pending |
| 9 | Broken backup or app down alerts Ali's phone | One forced failure of each | Lead | not started |
| 10 | Rollback rehearsed: previous version runs on the new database | Drill log | Lead | not started |
| 11 | Test companies cannot reach Mon Atelier's data; no AI builder can reach the live server key | Isolation test in CI; deploy key out of builders' reach | Lead, Ali | not started |
| 12 | Accounts, roles, PINs, owner trained; unfinished features off for Mon Atelier | Checklist signed | Ali | not started |
| 13 | Mon Atelier agrees in writing to data leaving Morocco, or voice and AI reading are off for them | Signed note | Ali | open |

## Rules once live

- One official system at a time. Odoo stays official during the shadow run while one person re-enters the day in
  Mosaid; one switch day at a month start; Odoo read-only for 2 months after.
- Compare three numbers daily (invoiced total, cash received, document count); any gap explained the same day.
- First 4 weeks: bug fixes only, at most two night deploys a week (after 21:00), never at month end or VAT week,
  Ali told beforehand.
- Every database change keeps the previous version working; rollback = previous version. Restoring a backup is for
  disasters only (it loses the day's work).
- Support: one phone number; blocking problem -> reply within 30 min in working hours, fix or rollback the same day;
  if Mosaid is down, they invoice in Odoo.
- Swarms on test companies only, outside Mon Atelier's working hours.
- Hourly database backup during working hours (dump is about 16 MB).

## Order (Fable)

1. Days 1-3: data proof (1-2), finish B, C, D, Fable reviews D.
2. Days 4-5: deploy, freeze, alarms, isolation test, builders off the live key.
3. Days 6-8: swarm rehearsal, one fix round.
4. Days 9-10: restore and rollback drills, accountant check.
5. Days 11-12: human day, setup, training.
6. From about 14 December: shadow run. Official switch 1 January 2027 (to confirm with Ali). Add a week if
   rehearsal 2 is not clean.
