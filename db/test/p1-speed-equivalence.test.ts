// Equivalence tests for 0785 P1 speed pass SQL rewrites:
//   1. app.low_stock_items() vs 0006 GROUP BY/HAVING (normal, secondary, damaged store, zero-stock, site-scoped RLS)
//   2. app.po_open_on_order() vs 0747 LATERAL (draft/closed/cancelled, partial receipt, over-receipt floored at 0)
//   3. app._document_open_rows() / app.document_open() vs 0328 coalesce(invoice_id, supplier_invoice_id) ('in' and 'out')
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, chairLine, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let C: InvoicingCo;

const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> =>
  (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  t.asAdmin((q) => q<T>(sql, params));

async function makeLocation(c: InvoicingCo, name: string): Promise<string> {
  return (await admin<{ id: string }>(
    `INSERT INTO locations (company_id, kind, name, active) VALUES ($1, 'warehouse'::app.location_kind, $2, true) RETURNING id::text AS id`,
    [c.co.companyId, name],
  ))[0]!.id;
}

async function makeItem(c: InvoicingCo, code: string, minQty: number | null): Promise<string> {
  return (await admin<{ id: string }>(
    `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, min_qty_base, tracks_batches, active, invoice_policy, item_type)
     VALUES ($1, $2, $3, 'test/p.jpg', $4, $5, false, true, 'delivery', 'stockable') RETURNING id::text AS id`,
    [c.co.companyId, code, `Item ${code}`, c.cat.piece, minQty],
  ))[0]!.id;
}

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Atlas Equivalence SARL');
}, 180_000);

afterAll(async () => {
  await t.db.close();
});

describe('0785 P1 SQL equivalence', () => {
  it('app.low_stock_items() matches 0006 query for owner and site-scoped user (including damaged exclusion and zero stock)', async () => {
    const store2 = await makeLocation(C, 'Dépôt Annexe');
    const damaged = (
      await admin<{ id: string }>(`SELECT id::text FROM locations WHERE company_id = $1 AND kind = 'damaged' LIMIT 1`, [C.co.companyId])
    )[0]!.id;
    const siteA = await val<string>(C.as('owner'), `SELECT app.create_chantier_once($1, NULL, 'Chantier A', NULL, '{}'::jsonb, 'suivi', NULL)::text AS v`, [randomUUID()]);
    const siteB = await val<string>(C.as('owner'), `SELECT app.create_chantier_once($1, NULL, 'Chantier B', NULL, '{}'::jsonb, 'suivi', NULL)::text AS v`, [randomUUID()]);
    const storeA = (await admin<{ id: string }>('SELECT site_location_id::text AS id FROM chantiers WHERE project_id = $1', [siteA]))[0]!.id;
    const storeB = (await admin<{ id: string }>('SELECT site_location_id::text AS id FROM chantiers WHERE project_id = $1', [siteB]))[0]!.id;

    const itemZero = await makeItem(C, 'EQ-001', 15);
    const itemDmg = await makeItem(C, 'EQ-002', 20);
    const itemSites = await makeItem(C, 'EQ-003', 30);
    const itemExact = await makeItem(C, 'EQ-004', 10);

    await t.asUser(C.as('owner'), async (q) => {
      // EQ-002: 8 usable across warehouse + store2, plus 50 in damaged (excluded!) -> qty = 8 < 20
      await q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 5, 5000, 'test', NULL)`, [itemDmg, C.cat.warehouse]);
      await q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 3, 3000, 'test', NULL)`, [itemDmg, store2]);
      await q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 50, 50000, 'test', NULL)`, [itemDmg, damaged]);
      // EQ-003: 10 in warehouse, 8 in siteA, 15 in siteB -> owner sees 33 >= 30 (NOT low), siteA chief sees 18 < 30 (LOW!)
      await q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 10, 10000, 'test', NULL)`, [itemSites, C.cat.warehouse]);
      await q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 8, 8000, 'test', NULL)`, [itemSites, storeA]);
      await q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 15, 15000, 'test', NULL)`, [itemSites, storeB]);
      // EQ-004: 10 in warehouse == min 10 (NOT low)
      await q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 10, 10000, 'test', NULL)`, [itemExact, C.cat.warehouse]);
    });

    await t.asUser(C.as('owner'), (q) =>
      q('SELECT app.set_chantier_members($1, $2::jsonb)', [siteA, JSON.stringify([{ user_id: C.co.userIds.chef_chantier, role: 'chef' }])]),
    );

    const legacySql = `
      SELECT i.id::text AS item_id,
             coalesce(sum(l.qty_base) FILTER (WHERE loc.kind <> 'damaged'), 0)::numeric(14,3)::text AS qty_base,
             i.min_qty_base::text AS min_qty_base
        FROM public.items i
        LEFT JOIN public.stock_levels l ON l.company_id = i.company_id AND l.item_id = i.id
        LEFT JOIN public.locations loc ON loc.company_id = l.company_id AND loc.id = l.location_id
       WHERE i.company_id = app.current_company_id()
         AND i.active
         AND i.min_qty_base IS NOT NULL
       GROUP BY i.id, i.code, i.min_qty_base
      HAVING coalesce(sum(l.qty_base) FILTER (WHERE loc.kind <> 'damaged'), 0) < i.min_qty_base
       ORDER BY i.code`;
    const newSql = `SELECT item_id::text, qty_base::text, min_qty_base::text FROM app.low_stock_items()`;

    for (const who of [C.as('owner'), C.as('chef_chantier')]) {
      const got = await t.asUser(who, (q) => q<{ item_id: string; qty_base: string; min_qty_base: string }>(newSql));
      const expected = await t.asUser(who, (q) => q<{ item_id: string; qty_base: string; min_qty_base: string }>(legacySql));
      expect(got).toEqual(expected);
    }

    const ownerIds = (await t.asUser(C.as('owner'), (q) => q<{ id: string }>('SELECT item_id::text AS id FROM app.low_stock_items()'))).map((r) => r.id);
    expect(ownerIds).toContain(itemZero);
    expect(ownerIds).toContain(itemDmg);
    expect(ownerIds).not.toContain(itemSites);
    expect(ownerIds).not.toContain(itemExact);

    const chiefIds = (await t.asUser(C.as('chef_chantier'), (q) => q<{ id: string }>('SELECT item_id::text AS id FROM app.low_stock_items()'))).map((r) => r.id);
    expect(chiefIds).toContain(itemSites);
  });

  it('app.po_open_on_order() matches 0747 LATERAL across draft/sent/closed/cancelled, partial, and over-receipt', async () => {
    const sku1 = await makeItem(C, 'PO-EQ-1', 100);
    const makePo = async (qty: number, state: 'draft' | 'sent' | 'closed' | 'cancelled') => {
      const po = await val<string>(C.as('owner'), 'SELECT app.create_purchase_order($1, $2::jsonb)::text AS v', [
        C.p.supplier,
        JSON.stringify([{ item_id: sku1, unit_id: C.cat.piece, qty, line_total_centimes: qty * 100, vat_centimes: 0 }]),
      ]);
      if (state !== 'draft') await val(C.as('owner'), 'SELECT app.send_purchase_order($1) AS v', [po]);
      if (state === 'closed') await t.asUser(C.as('owner'), (q) => q('SELECT app.close_purchase_order($1)', [po]));
      if (state === 'cancelled') await t.asUser(C.as('owner'), (q) => q('SELECT app.cancel_purchase_order($1)', [po]));
      const lineId = (await admin<{ id: string }>('SELECT id::text FROM purchase_order_lines WHERE purchase_order_id = $1', [po]))[0]!.id;
      return { po, lineId };
    };

    await makePo(10, 'draft');
    await makePo(20, 'closed');
    await makePo(30, 'cancelled');
    const poPartial = await makePo(50, 'sent');
    const poOver = await makePo(40, 'sent');

    await val(C.as('owner'), 'SELECT app.draft_receipt($1, $2, NULL, NULL, $3::jsonb, $4)::text AS v', [
      randomUUID(), C.p.supplier, JSON.stringify([{ item_id: sku1, unit_id: C.cat.piece, qty: 10, po_line_id: poPartial.lineId }]), poPartial.po,
    ]);
    const rcPart = await val<string>(C.as('owner'), 'SELECT app.draft_receipt($1, $2, NULL, NULL, $3::jsonb, $4)::text AS v', [
      randomUUID(), C.p.supplier, JSON.stringify([{ item_id: sku1, unit_id: C.cat.piece, qty: 15, po_line_id: poPartial.lineId }]), poPartial.po,
    ]);
    await val(C.as('owner'), 'SELECT app.post_receipt_once($1, $2, false) AS v', [randomUUID(), rcPart]);

    const rcOver = await val<string>(C.as('owner'), 'SELECT app.draft_receipt($1, $2, NULL, NULL, $3::jsonb, $4)::text AS v', [
      randomUUID(), C.p.supplier, JSON.stringify([{ item_id: sku1, unit_id: C.cat.piece, qty: 55, po_line_id: poOver.lineId }]), poOver.po,
    ]);
    await val(C.as('owner'), 'SELECT app.post_receipt_once($1, $2, true) AS v', [randomUUID(), rcOver]);

    const got = await t.asUser(C.as('magasin'), (q) =>
      q<{ item_id: string; on_order_qty_base: string }>('SELECT item_id::text, on_order_qty_base::text FROM app.po_open_on_order() ORDER BY item_id'),
    );
    const expected = await t.asUser(C.as('owner'), (q) =>
      q<{ item_id: string; on_order_qty_base: string }>(
        `SELECT pl.item_id::text,
                sum(greatest(pl.qty_base - coalesce(r.qty, 0), 0))::numeric(14,3)::numeric::text AS on_order_qty_base
           FROM public.purchase_order_lines pl
           JOIN public.purchase_orders po ON po.company_id = pl.company_id AND po.id = pl.purchase_order_id
           LEFT JOIN LATERAL (
             SELECT sum(rl.qty_base) AS qty
               FROM public.receipt_lines rl
               JOIN public.receipts rc ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id
              WHERE rl.company_id = pl.company_id AND rl.po_line_id = pl.id AND rc.status = 'posted'
           ) r ON true
          WHERE pl.company_id = app.current_company_id() AND po.status = 'sent'
          GROUP BY pl.item_id
         HAVING sum(greatest(pl.qty_base - coalesce(r.qty, 0), 0)) > 0
          ORDER BY pl.item_id`,
      ),
    );
    expect(got).toEqual(expected);
    expect(Number(got.find((r) => r.item_id === sku1)?.on_order_qty_base)).toBe(35);
  });

  it('app._document_open_rows() matches 0328 coalesce join for both in (invoices) and out (supplier invoices)', async () => {
    await t.asUser(C.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 20, 760000, 'test', NULL)`, [C.chair, C.cat.warehouse]),
    );

    const inv1 = await val<string>(C.as('office'), 'SELECT app.create_invoice($1, $2::jsonb, $3::date, $4::date)::text AS v', [
      C.p.customer, JSON.stringify([serviceLine(30000)]), '2025-03-01', '2025-03-31',
    ]);
    await approveInvoiceText(t, C, inv1);
    await t.asUser(C.as('office'), (q) => q('SELECT app.post_invoice($1, NULL)', [inv1]));
    await val(C.as('office'), 'SELECT app.record_customer_payment($1, $2::app.payment_method, $3, $4::date, $5::jsonb, NULL, $6::jsonb)', [
      C.p.customer, 'transfer', 12000, '2025-04-02', '{}', JSON.stringify([{ document_id: inv1, amount_centimes: 12000 }]),
    ]);

    const inv2 = await val<string>(C.as('office'), 'SELECT app.create_invoice($1, $2::jsonb, $3::date, $4::date)::text AS v', [
      C.p.customer, JSON.stringify([chairLine(C, 2, 50000)]), '2025-04-10', '2025-05-10',
    ]);
    await t.asUser(C.as('office'), (q) => q('SELECT app.post_invoice($1, $2)', [inv2, C.cat.warehouse]));
    const inv2Line = (await admin<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv2]))[0]!.id;
    const cn = await val<string>(C.as('office'), 'SELECT app.create_credit_note($1, $2::jsonb, $3::date)::text AS v', [
      inv2, JSON.stringify([{ invoice_line_id: inv2Line, qty: 1 }]), '2025-04-12',
    ]);
    await t.asUser(C.as('office'), (q) => q('SELECT app.post_credit_note($1)', [cn]));
    await val(C.as('office'), 'SELECT app.record_customer_payment($1, $2::app.payment_method, $3, $4::date, $5::jsonb, NULL, $6::jsonb)', [
      C.p.customer, 'cheque', 20000, '2025-04-15', JSON.stringify({ number: 'CHQ-1' }), JSON.stringify([{ document_id: inv2, amount_centimes: 20000 }]),
    ]);

    const propose = (kind: string, header: object, lines: object[]) =>
      val<string>(C.as('admin'), `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, $4::app.payable_kind)::text AS v`, [
        randomUUID(), JSON.stringify(header), JSON.stringify(lines), kind,
      ]);
    const billId = await propose(
      'invoice',
      { supplier_id: C.p.supplier, supplier_ref: 'FAC-EQ-1', invoice_date: '2025-05-01', due_date: '2025-06-01', total_centimes: 120000, vat_centimes: 20000 },
      [{ description: 'Lot bois', line_total_centimes: 120000, vat_centimes: 20000, vat_rate_bp: 2000 }],
    );
    await t.asUser(C.as('admin'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [billId]));
    const scn = await propose(
      'credit_note',
      { supplier_id: C.p.supplier, supplier_ref: 'AV-EQ-1', invoice_date: '2025-05-05', total_centimes: 20000, vat_centimes: 0, corrects_id: billId },
      [{ description: 'Remise', line_total_centimes: 20000, vat_centimes: 0 }],
    );
    await t.asUser(C.as('admin'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [scn]));
    await val(C.as('admin'), 'SELECT app.record_supplier_payment($1, $2::app.payment_method, $3, $4::date, $5::jsonb, NULL, $6::jsonb)', [
      C.p.supplier, 'transfer', 50000, '2025-05-10', '{}', JSON.stringify([{ document_id: billId, amount_centimes: 50000 }]),
    ]);

    const legacySql = `
      WITH co AS (SELECT $1::uuid AS id),
      docs AS MATERIALIZED (
        SELECT i.id, i.customer_id AS partner, i.ttc_centimes AS ttc, coalesce(i.due_date, i.invoice_date) AS due
          FROM public.invoices i, co
         WHERE $2::text = 'in' AND i.company_id = co.id AND i.kind IN ('invoice', 'opening') AND i.status = 'posted'
           AND i.invoice_date <= $4::date AND ($3::uuid[] IS NULL OR i.id IN (SELECT unnest($3::uuid[])))
        UNION ALL
        SELECT s.id, s.supplier_id, s.total_centimes, coalesce(s.due_date, s.invoice_date)
          FROM public.supplier_invoices s, co
         WHERE $2::text = 'out' AND s.company_id = co.id AND s.kind IN ('invoice', 'opening') AND s.status = 'confirmed'
           AND s.invoice_date <= $4::date AND ($3::uuid[] IS NULL OR s.id IN (SELECT unnest($3::uuid[])))
      ),
      credits AS (
        SELECT i.corrects_invoice_id AS doc, sum(i.ttc_centimes) AS amt
          FROM public.invoices i, co
         WHERE $2::text = 'in' AND i.company_id = co.id AND i.kind = 'credit_note' AND i.status = 'posted'
           AND i.invoice_date <= $4::date AND i.corrects_invoice_id IS NOT NULL
         GROUP BY 1
        UNION ALL
        SELECT s.corrects_id, sum(s.total_centimes)
          FROM public.supplier_invoices s, co
         WHERE $2::text = 'out' AND s.company_id = co.id AND s.kind = 'credit_note' AND s.status = 'confirmed'
           AND s.corrects_id IS NOT NULL AND s.invoice_date <= $4::date
         GROUP BY 1
      ),
      al AS MATERIALIZED (
        SELECT d.id AS doc, a.payment_id, coalesce((a.fiscal_evidence->>'gross')::bigint,a.amount_centimes) AS amount_centimes, a.amount_centimes AS net
          FROM public.payment_allocations a
          CROSS JOIN co
          JOIN docs d ON d.id = coalesce(a.invoice_id, a.supplier_invoice_id)
         WHERE a.company_id = co.id AND (a.released_at IS NULL OR a.released_on > $4::date)
      ),
      st AS (
        SELECT DISTINCT ON (x.payment_id) x.payment_id, x.status
          FROM public.payment_status_history x, co
         WHERE x.company_id = co.id AND x.on_day <= $4::date AND x.payment_id IN (SELECT al.payment_id FROM al)
         ORDER BY x.payment_id, x.on_day DESC, x.seq DESC
      ),
      pays AS (
        SELECT p.id, st.status
          FROM public.payments p
          CROSS JOIN co
          JOIN st ON st.payment_id = p.id
         WHERE p.company_id = co.id AND p.direction = $2::text AND p.paid_on <= $4::date
           AND st.status NOT IN ('bounced', 'cancelled')
      ),
      sums AS (
        SELECT al.doc, sum(al.amount_centimes) AS paid,
               coalesce(sum(al.net) FILTER (WHERE p.status IN ('recorded', 'deposited')), 0) AS pending
          FROM al JOIN pays p ON p.id = al.payment_id
         GROUP BY al.doc
      )
      SELECT d.id::text AS document_id, d.partner::text AS partner_id, d.due::text AS due_date, d.ttc::bigint AS total_centimes,
             coalesce(c.amt, 0)::bigint AS credited_centimes, coalesce(s.paid, 0)::bigint AS paid_centimes,
             coalesce(s.pending, 0)::bigint AS pending_centimes,
             (d.ttc - coalesce(c.amt, 0) - coalesce(s.paid, 0))::bigint AS open_centimes
        FROM docs d
        LEFT JOIN credits c ON c.doc = d.id
        LEFT JOIN sums s ON s.doc = d.id
       ORDER BY d.id`;

    for (const [dir, ids] of [
      ['in', null],
      ['in', [inv1]],
      ['out', null],
      ['out', [billId]],
    ] as const) {
      const got = await t.asAdmin(async (q) => {
        await q(
          `SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`,
          [C.co.companyId, C.co.userIds.owner],
        );
        return q(
          `SELECT document_id::text, partner_id::text, due_date::text, total_centimes, credited_centimes, paid_centimes, pending_centimes, open_centimes
             FROM app._document_open_rows($1, $2::uuid[], $3::date) ORDER BY document_id`,
          [dir, ids, '2025-06-15'],
        );
      });
      const expected = await admin(legacySql, [C.co.companyId, dir, ids, '2025-06-15']);
      expect(got).toEqual(expected);
      expect(got.length).toBeGreaterThan(0);
    }
  });
});
