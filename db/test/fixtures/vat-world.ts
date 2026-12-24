// A made-up company with its books on, its supplier bills, credit notes and payments, for the tests of the VAT of purchases (1615, 1616).
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { ledgerOn, type TestDb } from '../../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './invoicing.js';

type Row = Record<string, never>;
export type Line = { gross: number; vat: number; rate: number };
export const day = (month: number, d: number) => `2026-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
export const line = (gross: number, rate: number): Line => ({ gross, vat: Math.round((gross * rate) / (10_000 + rate)), rate });
export const sum = (lines: Line[], k: 'gross' | 'vat') => lines.reduce((s, l) => s + l[k], 0);

/** A company with its books on (or not yet), and what the tests do with it. */
export async function world(t: TestDb, { live = true, regime, prorata }: { live?: boolean; regime?: string; prorata?: number } = {}) {
  const c: InvoicingCo = await seedInvoicing(t, randomUUID());
  const company = c.co.companyId;
  const owner = <T extends object = Row>(sql: string, args: unknown[] = []) => t.asUser(c.as('owner'), (q) => q<T>(sql, args));
  const admin = <T extends object = Row>(sql: string, args: unknown[] = []) => t.asAdmin((q) => q<T>(sql, args));
  await admin('UPDATE companies SET prices_include_vat=false WHERE id=$1', [company]);
  await owner("SELECT app.set_company_cost_basis('ht')");
  await admin("UPDATE suppliers SET tax_id='12233' WHERE id=$1", [c.p.supplier]);
  if (live) await ledgerOn(t, company, '2026-08-01');
  const setProrata = (bp: number) => owner('SELECT app.save_ledger_settings($1::jsonb)', [JSON.stringify({ vat_prorata_bp: bp })]);
  if (prorata !== undefined) await setProrata(prorata);
  if (regime) await owner('SELECT app.save_ledger_settings($1::jsonb)', [JSON.stringify({ vat_regime: regime })]);
  const [box] = await owner<{ id: string }>("SELECT app.create_cash_register('Caisse') AS id");
  await owner("SELECT app.post_cash_movement($1,'opening',1000000000,'2026-08-01')", [box!.id]);

  const paper = async (lines: Line[], on: string, corrects?: string, operation = 'GOODS') => {
    const [r] = await owner<{ id: string }>("SELECT app.propose_supplier_invoice($1,'scan/f.jpg',NULL,$2::jsonb,$3::jsonb,$4) AS id", [
      randomUUID(),
      JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: randomUUID(), invoice_date: on, total_centimes: sum(lines, 'gross'), vat_centimes: sum(lines, 'vat'), ...(corrects ? { corrects_id: corrects } : {}) }),
      JSON.stringify(lines.map((l) => ({ description: 'Pose', line_total_centimes: l.gross, vat_centimes: l.vat, vat_rate_bp: l.rate }))),
      corrects ? 'credit_note' : 'invoice',
    ]);
    if (!corrects) await owner("SELECT app.set_cgi_operation('out',$1,$2)", [r!.id, operation]);
    await owner('SELECT app.confirm_supplier_invoice($1)', [r!.id]);
    return r!.id;
  };
  const invoice = async (lines: Line[], on: string, operation = 'GOODS') => {
    const id = await createInvoice(t, c.as('owner'), c.p.customer, lines.map((l) => serviceLine(l.gross - l.vat, 'Pose', { vat_rate_bp: l.rate })), on);
    await owner("SELECT app.set_cgi_operation('in',$1,$2)", [id, operation]);
    await approveInvoiceText(t, c, id);
    await postInvoice(t, c.as('owner'), id);
    return id;
  };
  const invoiceCredit = async (id: string, rate: number, qty: number, on: string) => {
    const [l] = await admin<{ id: string }>('SELECT id FROM invoice_lines WHERE invoice_id=$1 AND vat_rate_bp=$2', [id, rate]);
    const [cn] = await owner<{ id: string }>('SELECT app.create_credit_note_once($1,$2,$3::jsonb,$4) AS id', [randomUUID(), id, JSON.stringify([{ invoice_line_id: l!.id, qty }]), on]);
    await owner('SELECT app.post_credit_note_once($1,$2)', [randomUUID(), cn!.id]);
  };
  const pay = async (doc: string, net: number, on: string, o: { fiscal?: object; cash?: boolean; direction?: 'in' | 'out' } = {}) => {
    const out = o.direction !== 'in';
    return (await owner<{ id: string }>(`SELECT app.record_${out ? 'supplier' : 'customer'}_payment_once($1,$2,$3,$4,$5,'{}',$6,$7::jsonb) AS id`, [
      randomUUID(), out ? c.p.supplier : c.p.customer, o.cash ? 'cash' : 'transfer', net, on, o.cash ? box!.id : null,
      JSON.stringify([{ document_id: doc, amount_centimes: net, ...(o.fiscal ? { fiscal: o.fiscal } : {}) }]),
    ]))[0]!.id;
  };
  const allocation = async (payment: string) =>
    (await admin<{ id: string }>('SELECT id FROM payment_allocations WHERE payment_id=$1 AND released_at IS NULL', [payment]))[0]!.id;
  const release = async (payment: string) => owner("SELECT app.release_allocation_once($1,'out',$2)", [randomUUID(), await allocation(payment)]);
  const cancel = (payment: string, on: string) => owner("SELECT app.set_payment_status_once($1,$2,'out','cancelled',$3::date)", [randomUUID(), payment, on]);
  const declare = (month: number) => owner('SELECT app.declare_vat_return_once($1,2026,$2)', [randomUUID(), month]);
  const openOf = async (doc: string, direction: 'in' | 'out' = 'out') =>
    (await owner<{ v: number }>('SELECT open_centimes::int AS v FROM app.document_open($1,ARRAY[$2::uuid],app.today())', [direction, doc]))[0]!.v;
  /** VAT per rate stored on the live payments of a document. */
  const shares = async (doc: string) => {
    const rows = await admin<{ rate: number; vat: number; lost: number }>(
      `SELECT x.rate_bp AS rate,sum(x.vat)::int AS vat,sum(x.lost)::int AS lost FROM payment_allocations a CROSS JOIN LATERAL jsonb_to_recordset(a.fiscal_evidence->'lines') x(rate_bp int,vat bigint,lost bigint)
        WHERE coalesce(a.invoice_id,a.supplier_invoice_id)=$1 AND a.released_at IS NULL GROUP BY 1`, [doc]);
    return Object.fromEntries(rows.map((r) => [r.rate, r]));
  };
  /** What the return deducts for a bill up to a day: { rate: [vat, lost] }, the rows without VAT left out. */
  const deducted = async (doc: string, on = '2100-01-01') => {
    const rows = await admin<{ rate: number; vat: number; lost: number }>(
      'SELECT r_rate AS rate,sum(r_vat)::int AS vat,sum(r_lost)::int AS lost FROM app._ledger_vat_ded_state($1,$2::date) WHERE r_doc=$3 GROUP BY 1 HAVING sum(r_vat)<>0 OR sum(r_lost)<>0', [company, on, doc]);
    return Object.fromEntries(rows.map((r) => [r.rate, [r.vat, r.lost]]));
  };
  const correction = async (doc: string, on = '2100-01-01') =>
    (await admin<{ vat: number }>("SELECT coalesce(sum(r_vat),0)::int AS vat FROM app._ledger_vat_ded_state($1,$2::date) WHERE r_doc=$3 AND r_kind='bill' AND r_pay IS NULL", [company, on, doc]))[0]!.vat;
  /** What the declared returns deduct, one month after the other, prorata applied. */
  const filed = async () =>
    (await admin<{ v: number }>('SELECT deductible_centimes::int AS v FROM vat_returns WHERE company_id=$1 ORDER BY period_end', [company])).map((x) => x.v);
  /** VAT lost to the cash limit, as the books hold it for a bill. */
  const lostInBooks = async (doc: string) =>
    (await admin<{ v: number }>(
      `SELECT coalesce(sum(l.credit_centimes-l.debit_centimes),0)::int AS v FROM ledger_entries e JOIN ledger_lines l ON (l.company_id,l.entry_id)=(e.company_id,e.id)
        WHERE e.company_id=$1 AND e.source_type='fiscal_allocation' AND l.vat_rate_bp IS NOT NULL
          AND e.source_id IN (SELECT id FROM payment_allocations WHERE supplier_invoice_id=$2 UNION ALL SELECT id FROM supplier_invoices WHERE corrects_id=$2)`, [company, doc]))[0]!.v;
  const recoverable = async () =>
    (await admin<{ v: number }>(
      "SELECT coalesce(sum(l.debit_centimes-l.credit_centimes),0)::int AS v FROM ledger_lines l JOIN ledger_accounts a ON (a.company_id,a.id)=(l.company_id,l.account_id) WHERE l.company_id=$1 AND a.code LIKE '3455%'", [company]))[0]!.v;
  const recheckNotes = async () =>
    (await admin<{ n: number }>('SELECT count(*)::int AS n FROM record_notes WHERE company_id=$1 AND cgi_recheck_allocation_id IS NOT NULL AND deleted_at IS NULL', [company]))[0]!.n;
  /** The return against bill less credits, against the stored shares and against the books. */
  const agree = async (doc: string, credits: Line[], lines: Line[]) => {
    const [stored, back, open] = [await shares(doc), await deducted(doc), await openOf(doc)];
    let lost = 0;
    for (const l of lines) {
      const net = l.vat - sum(credits.filter((x) => x.rate === l.rate), 'vat');
      const paid = stored[l.rate]?.vat ?? 0;
      const [vat, away] = back[l.rate] ?? [0, 0];
      expect(vat, `rate ${l.rate}, open ${open}`).toBe(open <= 0 ? net : Math.min(Math.max(paid, 0), net));
      lost += away!;
    }
    expect(await lostInBooks(doc)).toBe(lost);
  };
  return { c, company, owner, admin, bill: paper, invoice, invoiceCredit, pay, release, cancel, declare, openOf, shares, deducted, correction, filed, setProrata, lostInBooks, recoverable, recheckNotes, agree };
}
export type World = Awaited<ReturnType<typeof world>>;
