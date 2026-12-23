// 1608: the five drafts two people can edit, each with its save and its commit (send / confirm / post), one line of test
// values each. `n` is the quantity or price typed: what tells one save from another.
import { randomUUID } from 'node:crypto';
import type { Role } from '../../src/seed.js';
import type { TestDb } from '../../src/testing.js';
import { approveInvoiceText, createInvoice, serviceLine, type InvoicingCo } from './invoicing.js';

export type Call = [sql: string, params: unknown[]];
export interface DraftKind {
  kind: 'quote' | 'invoice' | 'bill' | 'purchase_order' | 'receipt';
  /** Two people who may save it, one who may commit it, one with no right on it. */
  editors: [Role, Role];
  committer: Role;
  stranger: Role;
  make(t: TestDb, c: InvoicingCo): Promise<string>;
  save(c: InvoicingCo, id: string, n: number, expected: string | null, event: string | null): Call;
  commit(id: string, expected: string | null, event: string): Call;
  /** What the saves write, read as one text by the admin. */
  content: string;
  status: string;
  committed: string;
}

const one = async (t: TestDb, c: InvoicingCo, role: Role, sql: string, params: unknown[]): Promise<string> =>
  (await t.asUser(c.as(role), (q) => q<{ v: string }>(sql, params)))[0]!.v;
const service = (n: number) => JSON.stringify([serviceLine(n * 1000, 'Pose')]);
const wood = (c: InvoicingCo, n: number) => [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: n }];
const billLine = (n: number) => ({ description: 'Transport', line_total_centimes: n * 1200, vat_centimes: n * 200, vat_rate_bp: 2000 });
const billHeader = (c: InvoicingCo, n: number) =>
  ({ supplier_id: c.p.supplier, invoice_date: '2026-01-15', total_centimes: n * 1200, vat_centimes: n * 200 });

export const DRAFTS: DraftKind[] = [
  {
    kind: 'quote', editors: ['ventes', 'admin'], committer: 'ventes', stranger: 'worker',
    make: (t, c) => one(t, c, 'ventes', 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [c.p.customer, service(1)]),
    save: (_c, id, n, expected, event) => ['SELECT app.save_quote_draft($1, $2, $3::jsonb, NULL, $4) AS v', [event, id, service(n), expected]],
    commit: (id, expected) => ['SELECT app.confirm_quote_checked_once(NULL, $1, $2)::text AS v', [id, expected]],
    content: `SELECT string_agg(l.id || ':' || l.unit_price_centimes, ',' ORDER BY l.position) AS v FROM quote_lines l WHERE l.quote_id = $1`,
    status: 'SELECT status::text AS v FROM quotes WHERE id = $1', committed: 'accepted',
  },
  {
    kind: 'invoice', editors: ['office', 'admin'], committer: 'office', stranger: 'worker',
    make: async (t, c) => {
      const id = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(1000)]);
      // the Checker reads the text, not the amounts: approved once, the price may still change
      await approveInvoiceText(t, c, id);
      return id;
    },
    save: (_c, id, n, expected, event) =>
      [`SELECT app.save_invoice_draft($1, $2, '{}'::jsonb, $3::jsonb, NULL, $4) AS v`, [event, id, service(n), expected]],
    commit: (id, expected) => ['SELECT app.post_invoice_checked($1, NULL, NULL, $2) AS v', [id, expected]],
    content: `SELECT string_agg(l.id || ':' || l.unit_price_centimes, ',' ORDER BY l.position) AS v FROM invoice_lines l WHERE l.invoice_id = $1`,
    status: 'SELECT status::text AS v FROM invoices WHERE id = $1', committed: 'posted',
  },
  {
    kind: 'bill', editors: ['achats', 'admin'], committer: 'admin', stranger: 'worker',
    make: (t, c) => one(t, c, 'achats', `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice')::text AS v`,
      [randomUUID(), JSON.stringify({ ...billHeader(c, 1), supplier_ref: `F-${randomUUID().slice(0, 8)}` }), JSON.stringify([billLine(1)])]),
    save: (c, id, n, expected, event) =>
      ['SELECT app.save_bill_draft($1, $2, $3::jsonb, $4::jsonb, NULL, $5) AS v', [event, id, JSON.stringify(billHeader(c, n)), JSON.stringify([billLine(n)]), expected]],
    commit: (id, expected, event) => ['SELECT app.confirm_bill_checked_once($1, $2, NULL, $3)::text AS v', [event, id, expected]],
    content: `SELECT string_agg(l.id || ':' || l.line_total_centimes, ',' ORDER BY l.position) AS v FROM supplier_invoice_lines l WHERE l.supplier_invoice_id = $1`,
    status: 'SELECT status::text AS v FROM supplier_invoices WHERE id = $1', committed: 'confirmed',
  },
  {
    kind: 'purchase_order', editors: ['achats', 'admin'], committer: 'achats', stranger: 'worker',
    make: (t, c) => one(t, c, 'achats', 'SELECT app.create_purchase_order_once($1, $2, $3::jsonb, NULL, NULL)::text AS v',
      [randomUUID(), c.p.supplier, JSON.stringify(wood(c, 1).map((l) => ({ ...l, unit_price_centimes: 1000, vat_rate_bp: 2000 })))]),
    save: (c, id, n, expected, event) => ['SELECT app.save_purchase_order_draft($1, $2, $3::jsonb, NULL, NULL, $4) AS v',
      [event ?? randomUUID(), id, JSON.stringify(wood(c, n).map((l) => ({ ...l, unit_price_centimes: 1000, vat_rate_bp: 2000 }))), expected]],
    commit: (id, expected, event) => ['SELECT app.send_purchase_order_checked_once($1, $2, $3) AS v', [event, id, expected]],
    content: `SELECT string_agg(l.id || ':' || l.qty, ',' ORDER BY l.position) AS v FROM purchase_order_lines l WHERE l.purchase_order_id = $1`,
    status: 'SELECT status::text AS v FROM purchase_orders WHERE id = $1', committed: 'sent',
  },
  {
    kind: 'receipt', editors: ['achats', 'admin'], committer: 'admin', stranger: 'worker',
    make: (t, c) => one(t, c, 'admin', 'SELECT app.draft_receipt($1, $2, NULL, NULL, $3::jsonb, NULL)::text AS v', [randomUUID(), c.p.supplier, JSON.stringify(wood(c, 1))]),
    save: (c, id, n, expected, event) => [`SELECT app.save_receipt_draft($1, $2, '{}'::jsonb, $3::jsonb, $4) AS v`,
      [event ?? randomUUID(), id, JSON.stringify(wood(c, n).map((l) => ({ ...l, line_total_centimes: n * 1200, vat_centimes: n * 200 }))), expected]],
    commit: (id, expected, event) => ['SELECT app.post_receipt_checked_once($1, $2, false, $3) AS v', [event, id, expected]],
    content: `SELECT string_agg(l.id || ':' || l.qty, ',' ORDER BY l.position) AS v FROM receipt_lines l WHERE l.receipt_id = $1`,
    status: 'SELECT status::text AS v FROM receipts WHERE id = $1', committed: 'posted',
  },
];
