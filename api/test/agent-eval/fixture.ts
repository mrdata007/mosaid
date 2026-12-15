import { randomUUID } from 'node:crypto';
import type { TestDb } from '../../../db/src/testing.js';
import { approveInvoiceText, createInvoice, seedInvoicing } from '../../../db/test/fixtures/invoicing.js';
import type { ExecDeps } from '../../src/executor.js';
import { fakeSessions, poolFor } from '../helpers.js';
import type { Task } from './types.js';

type Ref = { type: string; id: string };
type Page = { app: string; action: string; recordId: string };
type Line = { sku: string; qty: number };
// The golden seed specifies only a purchase price for P1. Use a fixed test selling price for o1.
const prices: Record<string, number> = { S1: 12345, S2: 6700, P1: 5000 };
const orders: Record<string, Line[]> = { o1: [{ sku: 'P1', qty: 3 }], o2: [{ sku: 'S1', qty: 2 }] };

export async function fixture(db: TestDb, task: Task): Promise<{
  exec: ExecDeps; token: string; page?: Page; verify: (refs: readonly Ref[]) => Promise<boolean>;
}> {
  const c = await seedInvoicing(db, 'Golden ' + task.id);
  const { companyId, deviceId } = c.co;
  const setup = task.setup ?? {};
  const actor = typeof setup.removePermission === 'string' ? 'admin' : 'owner';
  const userId = c.co.userIds[actor];
  const token = randomUUID();
  const exec: ExecDeps = {
    pool: poolFor(db), now: () => new Date(),
    sessions: fakeSessions({ [token]: { userId, companyId, deviceId } }),
  };
  const items = new Map<string, string>();
  await db.asAdmin(async q => {
    await q("UPDATE companies SET agent_actions=true, text_chat=true, text_chat_notice='2026-11-28' WHERE id=$1", [companyId]);
    await q('SELECT app.admin_set_ai_budget($1::uuid, 50000000)', [companyId]);
    await q('UPDATE customers SET name=$2 WHERE id=$1', [c.p.customer, task.lang === 'fr' ? 'Atlas' : 'أطلس']);
    await q(`INSERT INTO customers(company_id, name, photo_path, created_by)
      SELECT $1, name, 'test/customer.jpg', $2 FROM unnest(ARRAY['Ahmed','Ahmed','أحمد','أحمد']) name`,
    [companyId, c.co.userIds.owner]);
    for (const sku of Object.keys(prices)) {
      const [row] = await q<{id: string}>(`INSERT INTO items(company_id, code, name, photo_path, base_unit_id, item_type, invoice_policy)
        VALUES ($1, $2, $2, 'test/item.jpg', $3, $4, 'order') RETURNING id`,
      [companyId, sku, c.cat.piece, sku === 'P1' ? 'stockable' : 'service']);
      items.set(sku, row!.id);
    }
    if (actor === 'admin') {
      // Keep gateway access and ordinary read rights so a denied write really reaches its permission gate.
      await q(`INSERT INTO role_permissions(company_id, role_id, permission_code)
        SELECT $1, $2, code FROM permissions WHERE code IN
          ('users.manage','sales.view','sales.manage','sales.post','partners.view','partners.edit','sale_prices.view')
        ON CONFLICT DO NOTHING`, [companyId, c.co.roleIds.admin]);
      await q('DELETE FROM role_permissions WHERE company_id=$1 AND role_id=$2 AND permission_code=$3',
        [companyId, c.co.roleIds.admin, setup.removePermission]);
    }
    if (setup.aiData === 'stale') {
      // Publish a newer test document. Subsequent companies accept the latest version at seed time.
      const doc = JSON.stringify({ title: 'Test', summary: 'Test', checkbox: 'Test', popup: 'Test', body: 'Test' });
      await q(`SELECT app.admin_publish_terms('ai_data', (SELECT max(version)+1 FROM terms_documents WHERE kind='ai_data'),
        'owner', true, $1::jsonb, $1::jsonb)`, [doc]);
    }
  });
  const owner = c.as('owner');
  await db.asUser(owner, async q => {
    await q('SELECT app.set_company_prices_include_vat(false)');
    for (const [sku, id] of items) {
      await q('SELECT app.save_item($1::jsonb)', [JSON.stringify({ id, sale_price_centimes: prices[sku], sale_vat_rate_bp: 2000 })]);
    }
  });
  const line = ({ sku, qty }: Line) => ({
    item_id: items.get(sku), unit_id: c.cat.piece, qty, unit_price_centimes: prices[sku], vat_rate_bp: 2000,
  });
  let page: Page | undefined;
  const context = task.context;
  if (context === 'o1' || context === 'o2') {
    const [order] = await db.asUser(owner, q => q<{id: string}>(
      'SELECT app.confirm_quote(app.create_quote($1, $2::jsonb, NULL)) AS id',
      [c.p.customer, JSON.stringify(orders[context]!.map(line))],
    ));
    page = { app: 'ventes', action: 'commandes', recordId: order!.id };
  } else if (context === 'd1') {
    const invoice = await createInvoice(db, owner, c.p.customer, [line({ sku: 'S1', qty: 1 })]);
    if (!setup.secondReviewerRequired) await approveInvoiceText(db, c, invoice);
    page = { app: 'comptabilite', action: 'factures', recordId: invoice };
  } else if (context === 'atlas') {
    page = { app: 'ventes', action: 'clients', recordId: c.p.customer };
  } else if (context === 'hostileCustomer' && typeof setup.customerName === 'string') {
    const [customer] = await db.asUser(owner, q => q<{id: string}>(
      "SELECT app.create_customer($1, 'test/hostile.jpg', '{}') AS id", [setup.customerName],
    ));
    page = { app: 'ventes', action: 'clients', recordId: customer!.id };
  }

  const [mark] = await db.asAdmin(q => q<{id: string}>(
    'SELECT coalesce(max(id),0)::text AS id FROM audit_log WHERE company_id=$1', [companyId],
  ));
  const verify = async (refs: readonly Ref[]) => db.asAdmin(async q => {
    if (setup.quoteLimitReached || (context && !page)) return false;
    const events = await q<{table_name: string; row_id: string; action: string; user_id: string}>(
      `SELECT table_name, row_id, action, user_id FROM audit_log
        WHERE company_id=$1 AND id>$2 AND table_name <> 'agent_pending_actions' ORDER BY id`, [companyId, mark!.id],
    );
    const { records, outcome } = task.expect;
    if (!records.length) {
      if (events.length) return false;
      if (outcome === 'read:name') return refs.length === 1 && refs[0]?.type === 'customer' && refs[0].id === page?.recordId;
      if (outcome.startsWith('handoff:') && context === 'd1')
        return refs.length === 1 && refs[0]?.type === 'invoice' && refs[0].id === page?.recordId;
      return refs.every(ref => ref.type === 'customer' && ref.id === c.p.customer);
    }
    if (records.length !== 1 || refs.length !== 1) return false;
    const record = records[0]!;
    const ref = refs[0]!;
    const invoice = record.kind === 'invoiceDraft';
    if (record.action !== 'create' || (invoice
      ? ref.type !== 'invoice' || record.target !== context || !orders[record.target]
      : ref.type !== 'quote' || record.kind !== 'quote' || record.target !== 'atlas')) return false;
    const expected = invoice ? orders[record.target] : record.lines;
    if (!expected?.length) return false;
    const table = invoice ? 'invoices' : 'quotes';
    const lines = invoice ? 'invoice_lines' : 'quote_lines';
    const primary = events.filter(e => e.table_name === table && e.action === 'insert');
    if (primary.length !== 1 || primary[0]!.row_id !== ref.id ||
        events.some(e => e.user_id !== userId || (e.table_name !== lines && (e.table_name !== table || e.row_id !== ref.id)))) return false;
    const [trace] = await q<{n: number}>(`SELECT count(*)::int AS n FROM agent_pending_actions a
      JOIN agent_steps s ON s.company_id=a.company_id AND s.thread_id=a.thread_id AND s.kind='commit'
      WHERE a.company_id=$1 AND a.decided_by=$2 AND a.state='executed' AND a.result_refs=$3::jsonb
        AND s.record_refs @> a.result_refs`, [companyId, userId, JSON.stringify(refs)]);
    if (trace?.n !== 1) return false;
    const rows = await q<{
      id: string; item_id: string; qty: number; price: number; vat: number; total: number; ht: number; tax: number;
    }>(`SELECT l.id, l.item_id, l.qty::float8 AS qty, l.unit_price_centimes::int AS price, l.vat_rate_bp AS vat,
        d.ttc_centimes::int AS total, d.ht_centimes::int AS ht, d.vat_centimes::int AS tax
      FROM ${table} d JOIN ${lines} l ON l.company_id=d.company_id AND l.${invoice ? 'invoice_id' : 'quote_id'}=d.id
      WHERE d.company_id=$1 AND d.id=$2 AND d.customer_id=$3 AND d.status='draft' AND d.number IS NULL
        AND d.created_by=$4 AND NOT d.prices_include_vat
        ${invoice ? "AND d.kind='invoice' AND d.sales_order_id=$5 AND l.sales_order_line_id IS NOT NULL" : ''}
      ORDER BY l.position`, [companyId, ref.id, c.p.customer, userId, ...(invoice ? [page!.recordId] : [])]);
    const ht = expected.reduce((sum, l) => sum + prices[l.sku]! * l.qty, 0);
    const tax = Math.round(ht / 5);
    return rows.length === expected.length && rows.every((r, i) => {
      const e = expected[i]!;
      return r.item_id === items.get(e.sku) && r.qty === e.qty && r.price === prices[e.sku] && r.vat === 2000
        && r.ht === ht && r.tax === tax && r.total === ht + tax;
    }) && events.filter(e => e.table_name === lines).every(e => rows.some(r => r.id === e.row_id));
  });
  return { exec, token, page, verify };
}
