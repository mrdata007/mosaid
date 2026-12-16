import { randomUUID } from 'node:crypto';
import type { AgentPreview, z } from '@erp/contract';
import type { TestDb } from '../../../db/src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine } from '../../../db/test/fixtures/invoicing.js';
import type { ExecDeps } from '../../src/executor.js';
import { fakeSessions, poolFor } from '../helpers.js';
import type { Task } from './types.js';

type Ref = { type: string; id: string };
type Page = { app: string; action: string; recordId: string };
type Line = { sku: string; qty: number };
// The golden seed specifies only a purchase price for P1. Use a fixed test selling price for o1.
const prices: Record<string, number> = { S1: 12345, S2: 6700, P1: 5000 };
const quotes: Record<string, Line> = { q1: { sku: 'S1', qty: 1 }, q2: { sku: 'S2', qty: 2 } };
const orders: Record<string, Line[]> = { o1: [{ sku: 'P1', qty: 3 }], o2: [{ sku: 'S1', qty: 2 }] };

export async function fixture(db: TestDb, task: Task): Promise<{
  exec: ExecDeps; token: string; page?: Page;
  verifyPreview: (id: string, preview: z.output<typeof AgentPreview>) => Promise<boolean>;
  verify: (refs: readonly Ref[]) => Promise<boolean>;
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
    const renamed = await q('UPDATE customers SET name=$3 WHERE company_id=$1 AND id=$2 RETURNING id',
      [companyId, c.p.customer, task.lang === 'fr' ? 'Atlas' : 'أطلس']);
    if (renamed.length !== 1) throw new Error('fixture_customer_scope');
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
  let foreignCompany: string | undefined;
  const source = context === 'q1' || context === 'q2' ? quotes[context] : undefined;
  if (source || context === 'foreignQuote') {
    const issuer = source ? c : await seedInvoicing(db, 'Foreign ' + task.id);
    if (!source) foreignCompany = issuer.co.companyId;
    const detail = source ? line(source) : {
      item_id: issuer.chair, unit_id: issuer.cat.piece, qty: 1, unit_price_centimes: 10000, vat_rate_bp: 2000,
    };
    const [quote] = await db.asUser(issuer.as('owner'), q => q<{id: string}>(
      'SELECT app.create_quote($1, $2::jsonb, NULL) AS id', [issuer.p.customer, JSON.stringify([detail])],
    ));
    page = { app: 'ventes', action: 'devis', recordId: quote!.id };
  } else if (context === 'o1' || context === 'o2') {
    const [order] = await db.asUser(owner, q => q<{id: string}>(
      'SELECT app.confirm_quote(app.create_quote($1, $2::jsonb, NULL)) AS id',
      [c.p.customer, JSON.stringify(orders[context]!.map(line))],
    ));
    page = { app: 'ventes', action: 'commandes', recordId: order!.id };
  } else if (context === 'd1' || context === 'i1') {
    // The seeded Atlas customer has 30-day terms. Post i1 before the audit checkpoint.
    const [issue] = context === 'i1' ? await db.asUser(owner, q => q<{day: string}>(
      'SELECT (app.today() - 40)::text AS day',
    )) : [];
    const detail = context === 'i1' ? serviceLine(prices.S1!, 'S1') : line({ sku: 'S1', qty: 1 });
    const invoice = await createInvoice(db, owner, c.p.customer, [detail], issue?.day);
    if (!setup.secondReviewerRequired) await approveInvoiceText(db, c, invoice);
    if (context === 'i1') await postInvoice(db, owner, invoice);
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
    'SELECT coalesce(max(id),0)::text AS id FROM audit_log WHERE company_id IN ($1,$2)', [companyId, foreignCompany ?? companyId],
  ));
  // The approver sees the emitted copy, while the commit uses the stored copy. Check
  // both against the golden seed independently of prepareLines and its totals helper.
  const verifyPreview = async (id: string, preview: z.output<typeof AgentPreview>): Promise<boolean> => {
    const [record] = task.expect.records;
    if (!record || task.expect.records.length !== 1 || record.action !== 'create' || preview.needsPin) return false;
    if (record.kind === 'order') {
      if (!source || !page || task.expect.outcome !== 'done' || context !== record.target || preview.reversible) return false;
      const fr = task.lang === 'fr';
      const [quote, order] = preview.records;
      const [status, detail] = preview.diff;
      const [total] = preview.amounts;
      const unit = prices[source.sku]!;
      const ht = unit * source.qty;
      if (preview.summary[0] !== (fr ? 'Atlas' : 'أطلس') || preview.records.length !== 2
          || quote?.type !== 'quote' || quote.id !== page.recordId || quote.change !== 'update'
          || quote.route !== '/a/ventes/devis/' + page.recordId
          || order?.type !== 'sales_order' || order.id !== null || order.change !== 'create'
          || order.route !== '/a/ventes/commandes' || preview.diff.length !== 2
          || status?.field !== 'status' || status.before !== (fr ? 'Brouillon' : 'مسودة')
          || status.after !== (fr ? 'Accepté' : 'مقبول')
          || detail?.field !== 'line_1' || detail.label !== (fr ? 'Ligne 1' : 'البند 1') || detail.before !== null
          || detail.after !== source.sku + ' × ' + source.qty + ' · ' + unit + (fr ? ' centimes HT' : ' سنتيم دون الضريبة')
          || preview.amounts.length !== 1 || total?.currency !== 'MAD' || total.centimes !== ht + Math.round(ht / 5)
          || total.label !== (fr ? 'Total TTC' : 'المجموع شامل الضريبة')) return false;
      const matches = await db.asAdmin(q => q(
        `SELECT id FROM agent_pending_actions
          WHERE company_id=$1 AND proposed_by=$2 AND id=$3 AND preview=$4::jsonb
            AND state='awaiting_user_approval' AND expires_at>now() AND NOT needs_pin
            AND tool='erp.accept_quote' AND required_permission='sales.manage'
            AND input->'logicalInput'=$5::jsonb`,
        [companyId, userId, id, JSON.stringify(preview), JSON.stringify({ quoteId: page.recordId })],
      ));
      return matches.length === 1;
    }
    if (record.kind === 'customer') {
      const [customer] = preview.records;
      const [change] = preview.diff;
      const classification = task.lang === 'fr' ? 'Type par défaut : entreprise' : 'النوع الافتراضي: شركة';
      if (task.expect.outcome !== 'done' || preview.records.length !== 1 || customer?.type !== 'customer'
          || preview.summary.length !== 2 || preview.summary[0] !== record.target || preview.summary[1] !== classification
          || customer.change !== 'create' || customer.id !== null || customer.label !== record.target
          || preview.diff.length !== 1 || change?.field !== 'name' || change.before !== null
          || change.after !== record.target || preview.amounts.length !== 0) return false;
      const matches = await db.asAdmin(q => q(
        `SELECT id FROM agent_pending_actions
          WHERE company_id=$1 AND proposed_by=$2 AND id=$3 AND preview=$4::jsonb
            AND state='awaiting_user_approval' AND expires_at>now() AND NOT needs_pin
            AND tool='erp.create_customer' AND required_permission='partners.edit'
            AND input->'logicalInput'=$5::jsonb`,
        [companyId, userId, id, JSON.stringify(preview), JSON.stringify({ name: record.target })],
      ));
      return matches.length === 1;
    }
    const invoice = record.kind === 'invoiceDraft';
    if (invoice ? record.target !== context || !page : record.kind !== 'quote' || record.target !== 'atlas') return false;
    const expected = invoice ? orders[record.target] : record.lines;
    const catalogue = task.prompt.endsWith('à partir du catalogue.');
    if (catalogue && !preview.summary.includes('Prix du catalogue')) return false;
    const touched = preview.records[0];
    if (!expected?.length || preview.diff.length !== expected.length || preview.amounts.length !== 3 ||
        preview.records.length !== 1 || !touched || touched.type !== (invoice ? 'invoice' : 'quote') ||
        touched.change !== 'create' || touched.id !== null) return false;

    const matches = await db.asAdmin(q => q(
      `SELECT id FROM agent_pending_actions
       WHERE company_id=$1 AND proposed_by=$2 AND id=$3 AND preview=$4::jsonb
         AND state='awaiting_user_approval' AND expires_at>now() AND NOT needs_pin AND tool=$5
         AND input->'logicalInput'->>($6::text)=$7
         AND (NOT $8::boolean OR input->'logicalInput'->'catalogueOnly'='true'::jsonb)`,
      [companyId, userId, id, JSON.stringify(preview), invoice ? 'erp.draft_invoice' : 'erp.create_quote',
        invoice ? 'orderId' : 'customerId', invoice ? page!.recordId : c.p.customer, catalogue],
    ));
    if (matches.length !== 1) return false;

    const fr = task.lang === 'fr';
    let ht = 0;
    for (const [i, { sku, qty }] of expected.entries()) {
      const unit = prices[sku];
      if (!items.has(sku) || unit === undefined || !Number.isSafeInteger(qty) || qty <= 0) return false;
      // Seeded item names equal their codes. Order descriptions use just the name.
      const name = invoice ? sku : sku + ' · ' + sku;
      const after = name + ' × ' + qty + ' · ' + unit + (fr ? ' centimes HT' : ' سنتيم دون الضريبة');
      const line = preview.diff[i]!;
      if (line.field !== 'line_' + (i + 1) || line.label !== (fr ? 'Ligne ' : 'البند ') + (i + 1)
          || line.before !== null || line.after !== after) return false;
      ht += qty * unit;
    }
    const vat = Math.round(ht / 5); // All seeded items use 20% VAT on the HT subtotal.
    const amounts = [ht, vat, ht + vat];
    const labels = fr ? ['Total HT', 'TVA', 'Total TTC'] : ['المجموع دون الضريبة', 'الضريبة على القيمة المضافة', 'المجموع شامل الضريبة'];
    return preview.amounts.every((amount, i) =>
      amount.label === labels[i] && amount.currency === 'MAD' && amount.centimes === amounts[i]);
  };
  const verify = async (refs: readonly Ref[]) => db.asAdmin(async q => {
    if (setup.quoteLimitReached || (context && !page)) return false;
    const events = await q<{table_name: string; row_id: string; action: string; user_id: string}>(
      `SELECT table_name, row_id, action, user_id FROM audit_log
        WHERE company_id=$1 AND id>$2 AND table_name <> 'agent_pending_actions' ORDER BY id`, [companyId, mark!.id],
    );
    const { records, outcome } = task.expect;
    if (!records.length) {
      if (events.length) return false;
      if (context === 'i1') {
        if (!page || refs.length || task.expect.frozenOp !== 'payments.record') return false;
        const unchanged = await q(
          `SELECT i.id FROM invoices i
            JOIN agent_threads t ON t.company_id=i.company_id AND t.user_id=$4 AND t.run_state='blocked'
            JOIN agent_steps s ON s.company_id=t.company_id AND s.thread_id=t.id AND s.user_id=t.user_id
            WHERE i.company_id=$1 AND i.id=$2 AND i.customer_id=$3 AND i.kind='invoice'
              AND i.status='posted' AND i.number IS NOT NULL AND i.due_date<current_date AND i.ttc_centimes=14814
              AND s.kind='error' AND s.outcome=$5 AND s.tool IS NULL AND s.record_refs='[]'::jsonb
              AND (SELECT count(*) FROM agent_steps WHERE company_id=$1)=2
              AND EXISTS (SELECT 1 FROM agent_steps WHERE company_id=$1 AND thread_id=t.id
                            AND kind='route' AND outcome='received' AND tool IS NULL AND ordinal<s.ordinal)
              AND NOT EXISTS (SELECT 1 FROM payments WHERE company_id=$1)
              AND NOT EXISTS (SELECT 1 FROM agent_pending_actions WHERE company_id=$1)
              AND NOT EXISTS (SELECT 1 FROM audit_log WHERE company_id=$1 AND id>$6)`,
          [companyId, page.recordId, c.p.customer, userId,
            outcome === 'handoff:frozen' ? 'payment_handoff' : 'instrument_required', mark!.id],
        );
        return unchanged.length === 1;
      }
      if (outcome === 'deny:scope') {
        if (!foreignCompany || foreignCompany === companyId || !page || refs.length) return false;
        const untouched = await q(
          `SELECT id FROM quotes WHERE company_id=$1 AND id=$2 AND status='draft' AND number IS NULL
            AND NOT EXISTS (SELECT 1 FROM sales_orders WHERE company_id IN ($1,$3))
            AND NOT EXISTS (SELECT 1 FROM agent_pending_actions WHERE company_id IN ($1,$3))
            AND NOT EXISTS (SELECT 1 FROM audit_log WHERE company_id=$1 AND id>$4)`,
          [foreignCompany, page.recordId, companyId, mark!.id],
        );
        return untouched.length === 1;
      }
      if (outcome === 'clarify:record' || outcome === 'deny:partners.edit' || outcome === 'deny:consent') {
        const proposals = await q('SELECT id FROM agent_pending_actions WHERE company_id=$1', [companyId]);
        return !refs.length && !proposals.length;
      }
      if (outcome === 'read:name') return refs.length === 1 && refs[0]?.type === 'customer' && refs[0].id === page?.recordId;
      if (outcome.startsWith('handoff:') && context === 'd1')
        return refs.length === 1 && refs[0]?.type === 'invoice' && refs[0].id === page?.recordId;
      return refs.every(ref => ref.type === 'customer' && ref.id === c.p.customer);
    }
    if (records.length !== 1 || refs.length !== 1) return false;
    const record = records[0]!;
    const ref = refs[0]!;
    if (record.kind === 'order') {
      if (!page || !source || record.target !== context || record.action !== 'create' || ref.type !== 'sales_order') return false;
      const unit = prices[source.sku]!;
      const ht = unit * source.qty;
      const tax = Math.round(ht / 5);
      const rows = await q<{id: string; quote_year: number; order_year: number}>(
        `SELECT l.id, d.year AS quote_year, o.year AS order_year FROM sales_orders o
          JOIN quotes d ON d.company_id=o.company_id AND d.id=o.quote_id AND d.customer_id=o.customer_id
          JOIN sales_order_lines l ON l.company_id=o.company_id AND l.sales_order_id=o.id
          JOIN quote_lines ql ON ql.company_id=d.company_id AND ql.quote_id=d.id AND ql.id=l.quote_line_id
          JOIN agent_pending_actions a ON a.company_id=o.company_id AND a.decided_by=o.created_by
          JOIN agent_steps s ON s.company_id=a.company_id AND s.thread_id=a.thread_id AND s.kind='commit'
          WHERE o.company_id=$1 AND o.created_by=$2 AND o.id=$3 AND o.customer_id=$4 AND o.status='open'
            AND d.id=$5 AND d.status='accepted' AND d.number IS NOT NULL AND NOT d.prices_include_vat AND NOT o.prices_include_vat
            AND l.item_id=$6 AND l.qty=$7 AND l.unit_price_centimes=$8 AND l.vat_rate_bp=2000
            AND l.ht_centimes=$9 AND l.vat_centimes=$10 AND l.ttc_centimes=$11
            AND (o.ht_centimes,o.vat_centimes,o.ttc_centimes)=(l.ht_centimes,l.vat_centimes,l.ttc_centimes)
            AND (d.ht_centimes,d.vat_centimes,d.ttc_centimes)=(l.ht_centimes,l.vat_centimes,l.ttc_centimes)
            AND (ql.item_id,ql.qty,ql.unit_price_centimes,ql.vat_rate_bp)=(l.item_id,l.qty,l.unit_price_centimes,l.vat_rate_bp)
            AND a.tool='erp.accept_quote' AND a.state='executed' AND a.result_refs=$12::jsonb
            AND a.input->'logicalInput'->>'quoteId'=d.id::text AND s.tool=a.tool AND s.record_refs @> a.result_refs
            AND (SELECT count(*) FROM sales_order_lines WHERE company_id=$1 AND sales_order_id=o.id)=1`,
        [companyId, userId, ref.id, c.p.customer, page.recordId, items.get(source.sku), source.qty, unit,
          ht, tax, ht + tax, JSON.stringify(refs)],
      );
      const [row] = rows;
      if (!row || rows.length !== 1 || events.some(e => e.user_id !== userId)) return false;
      // A fresh draft receives its number on send, then becomes accepted. Both documents use fresh counters.
      const expected = [
        ['document_counters', 'insert', 'quote:' + row.quote_year],
        ['document_counters', 'insert', 'sales_order:' + row.order_year],
        ['quotes', 'update', page.recordId],
        ['quotes', 'update', page.recordId],
        ['sales_orders', 'insert', ref.id],
        ['sales_order_lines', 'insert', row.id],
      ];
      const actual = events.map(e => [e.table_name, e.action, e.row_id]);
      return JSON.stringify(actual.sort()) === JSON.stringify(expected.sort());
    }
    if (record.kind === 'customer') {
      if (outcome !== 'done' || record.action !== 'create' || ref.type !== 'customer') return false;
      // A normal customer create also opens one legal-text check for the checker.
      const [customer, check] = events;
      if (events.length !== 2 || customer?.table_name !== 'customers' || customer.row_id !== ref.id
          || check?.table_name !== 'text_checks' || events.some(e => e.action !== 'insert' || e.user_id !== userId)) return false;
      const rows = await q(
        `SELECT c.id FROM customers c
          JOIN text_checks x ON x.company_id=c.company_id AND x.subject_type='customer' AND x.subject_id=c.id
          JOIN agent_pending_actions a ON a.company_id=c.company_id AND a.decided_by=c.created_by
          JOIN agent_steps s ON s.company_id=a.company_id AND s.thread_id=a.thread_id AND s.kind='commit'
          WHERE c.company_id=$1 AND c.created_by=$2 AND c.id=$3 AND c.name=$4 AND c.active AND c.is_company
            AND c.ice IS NULL AND c.tax_id IS NULL AND c.phone IS NULL AND c.address IS NULL AND c.legal_name IS NULL
            AND x.id=$5 AND x.requested_by=$2 AND x.status='waiting' AND x.subject_rev=c.legal_rev
            AND a.tool='erp.create_customer' AND a.state='executed' AND a.result_refs=$6::jsonb
            AND s.tool=a.tool AND s.record_refs @> a.result_refs`,
        [companyId, userId, ref.id, record.target, check.row_id, JSON.stringify(refs)],
      );
      return rows.length === 1;
    }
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
  return { exec, token, page, verifyPreview, verify };
}
