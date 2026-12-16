# Chaque lundi, Mosaid vous dit où est votre argent

Approved pilot scope · Step 1 · One company switch `weekly_money_brief`, off by default.
No ledger, document or total writes. No snapshot table, forecast, recommendation, reminder or model call.
Works with Mosaid IA off. Leave the finance worker, stored letters (0708) and
`nightly_summary` in api/src/ai/router/routes.ts off. Reuse the bilingual count and
direction conventions in api/src/finance/templates.ts.

## What the owner sees

On Accueil next to NextReceipts (web/src/apps/accueil/page.tsx), show the Monday–Sunday
dates and “Mis à jour le …” / “آخر تحديث …”. Live on open and refresh. D = app.today()
in Africa/Casablanca, M = ISO Monday containing D. W = M through M+6 inclusive.
An instrument still pending on Wednesday with Monday's due date stays in W.
Show only nonempty facts, in order. Each opens its own list. Never combine amounts.

| List key and sample French / Arabic label | Exact rows and figure |
| --- | --- |
| late · Retard de plus de 45 jours / تأخر أكثر من 45 يومًا | Customer open rows with original due_date < D−45. Sum open_centimes and count distinct partner_id (clients). |
| bills · Factures fournisseurs de la semaine / فواتير الموردين المستحقة هذا الأسبوع | Supplier open rows with original due_date in W. Count documents and sum open_centimes. |
| incoming · Chèques et LCN clients en attente cette semaine / شيكات وكمبيالات الزبائن قيد الانتظار هذا الأسبوع | public.payments, direction='in', method in ('cheque','lcn'), status in ('recorded','deposited'), due_date in W. Count IDs and sum amount_centimes once per payment. |
| outgoing · LCN émises en attente cette semaine / كمبيالات صادرة قيد الانتظار هذا الأسبوع | Same pending statuses and date window, direction='out', method='lcn' with matching supplier, plus standalone LCN below. Count and sum amount_centimes once per (source,id). |

**Invoices.** Follow api/src/registry/accounting.ts and db/migrations/1253_portal_reads.sql.
Use app.document_open(direction,NULL,D) where open_centimes > 0. Join document_id to
public.invoices.id ('in', posted, customer_id, ttc_centimes) or public.supplier_invoices.id
('out', confirmed, supplier_id, total_centimes). Both include kind invoice/opening and
invoice_date <= D. Require actual non-null source due_date since the helper falls back to
invoice_date. Use today's balance even for Sunday. The two future aging reads in
accueil/logic.ts estimate upcoming receipts and cannot prove individual balances.
Linked credits (corrects_invoice_id / corrects_id) and gross allocations including pending
payments already reduce open. Never subtract pending_centimes again or net other credits.

**Instruments.** Use the portfolio predicates (1185), excluding missing due_date even when
paid_on falls in W. These are due dates, never guaranteed cash. Mirror the outgoing rows of
app.cheques_alerts(M).lcnDueThisWeek.outgoing (1187). Join payments.supplier_id to suppliers.id.
Standalone public.issued_instruments require kind='lcn', state='given', payment_id and outcome
both NULL, due_date in W and app._cheque_payroll_allowed(non_supplier_category,false).
Do not expose the rest of the alerts payload.

## Reads and visibility

Use dedicated registry and contract reads `money.weekly` (no inputs) and
`money.weekly_rows` (list key, cursor, expected revision) over one shared SQL row set.
Use read-only transactions. Require switch, member_no_shop, app.is_owner(), no shop device
or AI principal, existing source plan entitlements and permissions on both calls.
Late requires sales.view + payments.view, bills purchases.view + supplier_payments.view,
incoming payments.view, outgoing supplier_payments.view. Both instrument lists and the payment gate require Pro or Marchés. Omit forbidden sections and
deny their detail reads. No card or mail without an authorized source. Apply RLS and
company_id = app.current_company_id() on every source and join, never a request company ID.
Before counting, repeat project and location visibility checks as in Alertes financières
(1450), including invoice project and every supplier line. No hidden rows in gate or totals.

Gate on **5** distinct visible posted invoices (kind invoice, invoice_date <= D, paid included)
**or 2** distinct visible payments (cheque/lcn, either permitted direction, paid_on <= D,
status other than cancelled). History includes cleared and bounced instruments, excludes
standalone leaves to avoid counting issuance and payment twice. Keep these thresholds for
pilot. They measure recorded history even after settlement. Below gate show only
“Vos factures ouvertes et vos chèques ou LCN à échéance apparaîtront ici.” /
“ستظهر هنا الفواتير غير المسددة والشيكات أو الكمبيالات المستحقة.”
Above gate with no matches show “Aucune ligne à afficher cette semaine
dans ces listes.” / “لا توجد بنود لعرضها هذا الأسبوع في هذه القوائم.” Suppress mail in both cases.

Return D, M, state and facts (key, count, integer centimes as decimal string, opaque
revision over date, scope and ordered proof values). Sum in SQL, format exactly two
decimal places with Western digits and DH. Bureau, RTL with isolated amounts, ≥44 px
targets. Link each fact to Accueil's own list by key, since f=unpaid and f=week do not
match these predicates. Show reference, party, due date, status and amount, sorted by
due date/source/id, 50 per page. Bind cursor to company, user, key and revision.
On any change discard old pages and refresh card and proof together. On read error show
retry, never zero. No amounts in URLs, logs or persistent browser cache.

## Optional French email (off by default)

The owner can opt in and out in Mosaid Finance → Synthèse hebdomadaire. Separate operations `money.weekly_email` and
`money.set_weekly_email` accept no recipient, tenant or rollout input. Consent belongs to
one continuous period of ownership and one verified address. A transfer revokes the
departing owner's consent for that company immediately, even if the same owner returns.
Changing the address or losing verification revokes consent across the person's companies.
Restoring the original address or verification requires a fresh opt-in. Only preferences
and lifecycle delivery state are written.

The lifecycle timer checks up to 25 subscriptions per minute from Monday 08:00
Africa/Casablanca. A quiet or insufficient history gets no message. The outbox key covers
the event, company, owner and Monday. On claim, including retries, require the original
subscription to still hold that event ID. A later opt-in cannot revive pending mail.
Recheck current facts, week, owner, company switch, plan access and verified address. A transient failure
for one company is retried separately. Existing at-least-once delivery and expiry apply.

Before enabling, the lead must map `weekly_money_brief` in the lifecycle workflow to the
[French template](../docs/weekly-money-email-fr.html) with subject “Votre point de la semaine
est prêt”. Its only business link opens the Finance summary and requires the normal session. The webhook
receives the event, verified recipient, blank name, `fr` and empty params. Keep
`WEEKLY_MONEY_EMAIL` unset on both API and sender until the template is available. Only
`on` opts each service in. The sender also requires the existing lifecycle webhook config.
Follow the [workflow configuration and offline verification steps](../deploy/n8n/workflows/weekly-money-brief.md).

## Acceptance fixtures for implementation (integer centimes)

D = Monday 2026-12-14. Assert exact proof IDs, counts and sums independently of the helper.

| List | Included | Expected |
| --- | --- | --- |
| late | A and B same customer, 29 Oct and 28 Oct. A 100001 less credit 10002 and pending allocation 30003. B 19999. | 1 client, 2 rows, 79995 (799,95 DH) |
| bills | C Monday 50005 less 10001 paid, E Sunday 60006 | 2 bills, 100010 |
| incoming | F recorded cheque 30003 allocated to A, G deposited LCN 70008, both due in W | 2 items, 100011 |
| outgoing | H recorded supplier LCN 88009 plus its linked leaf, I standalone given LCN 11992, both due in W | H and I only, 2 items, 100001 |

- Add three paid posted invoices for five. Isolate gates at 4/1, 5/0, 0/2. Draft, opening,
  cancelled payment, future and foreign rows cannot unlock. Test quiet, off and error states.
- Exclude 30 Oct (45 days), missing dates, 13 and 21 Dec from W, settled bills and hidden
  payroll. Bounce F on D and expect late 109998 and incoming 70008. Cover released and
  reallocated payments as in db/test/aging-released-reallocated.test.ts.
- Check cross-company IDs, denied roles, project revocation between pages, 51 rows, equal
  amounts, Monday rollover, Arabic RTL and digits. Mock lifecycle delivery, repeat Monday,
  revoke opt-in before claim, verify French and no financial payload. No live delivery.
