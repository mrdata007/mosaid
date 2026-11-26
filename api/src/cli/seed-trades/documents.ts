import { randomUUID } from 'node:crypto';
import type { Db } from '../../../../db/src/db.js';
import type { Catalog } from './catalog.js';
import { approve, id, type Team } from './company.js';
import { profiles, type Trade } from './profiles.js';

export async function settle(db: Db, side: 'customer' | 'supplier', partner: string, document: string,
  amount: number, date: string, cash = false) {
  const record = side === 'customer' ? 'app.record_customer_payment_noted' : 'app.record_supplier_payment_noted';
  await db.query(`SELECT ${record}($1, $2, $3, $4, $5::date, '{}', NULL, $6::jsonb)`,
    [randomUUID(), partner, cash ? 'cash' : 'transfer', amount, date, JSON.stringify([{ document_id: document, amount_centimes: amount }])]);
}

export async function seedHistory(db: Db, trade: Trade, catalog: Catalog) {
  const profile = profiles[trade];
  // Three completed Casablanca calendar months, including across the turn of the year.
  const days = await db.query<{ day: string; paid: string }>(`SELECT issued::date::text AS day, (issued::date + 3)::text AS paid
    FROM generate_series(3, 1, -1) AS m CROSS JOIN generate_series(0, $1::integer - 1) AS n
    CROSS JOIN LATERAL (SELECT date_trunc('month', app.today()::timestamp) - make_interval(months => m)
      + make_interval(days => (n * 24 / $1::integer)) AS issued) d ORDER BY issued`, [profile.salesPerMonth]);
  for (const [i, { day, paid }] of days.entries()) {
    const cycle = i % profile.salesPerMonth;
    const customer = catalog.customerIds[(i * 7) % catalog.customerIds.length]!;
    const amount = Math.round(profile.typicalSale * (75 + (i * 17) % 86) / 100);
    const invoice = await id(db, `SELECT app.add_customer_open_item_once($1, $2, $3, $4, $5::date, $5::date + $6::integer) AS id`,
      [randomUUID(), customer, `TEST-VENTE-${day}-${i + 1}`, amount, day, trade === 'shop' ? 0 : 30]);
    if (cycle % 6 !== 5) {
      const payment = cycle % 6 === 4 ? Math.round(amount / 2) : amount;
      await settle(db, 'customer', customer, invoice, payment, trade === 'shop' ? day : paid, trade === 'shop');
    }

    if (cycle % 3 === 0) {
      const supplier = catalog.supplierIds[Math.floor(i / 3) % catalog.supplierIds.length]!;
      const cost = Math.round(amount * 0.68);
      const ref = `TEST-ACHAT-${day}-${i + 1}`;
      const bill = await id(db, `SELECT app.add_supplier_open_item_once($1, $2, $3, $3, $4, $5::date, $5::date + 30) AS id`,
        [randomUUID(), supplier, ref, cost, day]);
      if (cycle % 2 === 0) await settle(db, 'supplier', supplier, bill, cost, paid);
    }
  }
  return days.map(d => d.day);
}

// Receipt posting establishes the lots and stock costs. The PO-derived bill matches those receipt lines.
export async function receivePurchase(db: Db, team: Team, catalog: Catalog, supplier: string, items: Catalog['items'], sequence: number) {
  const qty = 30;
  const lines = items.map(a => ({ item_id: a.id, unit_id: catalog.unit, qty,
    unit_price_centimes: Math.round(a.price * 0.65), vat_rate_bp: 2000 }));
  const order = await id(db, `SELECT app.create_purchase_order_once($1, $2, $3, app.today(), $4) AS id`,
    [randomUUID(), supplier, JSON.stringify(lines), `TEST-BC-${sequence}`]);
  await db.query('SELECT app.send_purchase_order_once($1, $2)', [randomUUID(), order]);
  const ordered = await db.query<{ id: string }>('SELECT id FROM purchase_order_lines WHERE purchase_order_id=$1 ORDER BY position', [order]);
  const receipt = await id(db, `SELECT app.draft_receipt($1, $2, NULL, NULL, $3, $4) AS id`, [
    randomUUID(), supplier, JSON.stringify(items.map((a, i) => ({
      item_id: a.id, unit_id: catalog.unit, qty, po_line_id: ordered[i]!.id,
      batch_number: a.tracksLots ? `TEST-LOT-${sequence}-${i + 1}` : null,
    }))), order,
  ]);
  await db.query('SELECT app.post_receipt_once($1, $2)', [randomUUID(), receipt]);
  const bill = await id(db, `SELECT app.propose_supplier_bill_once($1, NULL, 'invoice',
    jsonb_build_object('supplier_id',$2::uuid,'supplier_ref',$3::text,'invoice_date',app.today(),'due_date',app.today()+30),
    '[]', $4) AS id`, [randomUUID(), supplier, `TEST-FACT-${sequence}`, order]);
  const check = await id(db, 'SELECT app.request_supplier_invoice_check($1) AS id', [bill]);
  await approve(db, team, [check]);
  await db.query('SELECT app.confirm_supplier_invoice_once($1, $2, NULL)', [randomUUID(), bill]);
}

export async function serviceBill(db: Db, team: Team, supplier: string, ref: string, description: string, project: string) {
  const bill = await id(db, `SELECT app.propose_supplier_bill_once($1, NULL, 'invoice',
    jsonb_build_object('supplier_id',$2::uuid,'supplier_ref',$3::text,'invoice_date',app.today(),
                       'due_date',app.today()+30,'total_centimes',96000,'vat_centimes',16000),
    $4::jsonb, NULL) AS id`, [randomUUID(), supplier, ref, JSON.stringify([{
    description, project_id: project, qty: 1, line_total_centimes: 96000, vat_centimes: 16000, vat_rate_bp: 2000,
  }])]);
  const check = await id(db, 'SELECT app.request_supplier_invoice_check($1) AS id', [bill]);
  await approve(db, team, [check]);
  await db.query('SELECT app.confirm_supplier_invoice_once($1, $2, NULL)', [randomUUID(), bill]);
}

export async function currentSales(db: Db, team: Team, trade: Trade, catalog: Catalog, projects: string[], sellable: Catalog['items']) {
  const [status] = await db.query<{ ready: boolean; today: string }>(`SELECT
    NOT (app.company_invoicing_status()->>'mentionsRulesUnverified')::boolean AS ready, app.today()::text AS today`);
  if (status!.ready) await db.query('SELECT app.set_invoicing_live(true)');
  for (let i = 0; i < 4; i++) {
    const customer = catalog.customerIds[i]!;
    const project = projects[i] ?? null;
    const item = sellable.length ? sellable[i % sellable.length] : undefined;
    const qty = trade === 'wholesaler' ? 6 + i : 1;
    const line = item ? { item_id: item.id, qty, vat_rate_bp: 2000, price_source: trade === 'wholesaler' ? 'rule' : 'catalog' } : {
      description: ['Relevé topographique', 'Note de calcul', 'Étude de faisabilité', 'Suivi technique'][i],
      qty, unit_price_centimes: 135_000 + 25_000 * i, vat_rate_bp: 2000,
    };
    const quote = await id(db, `SELECT app.create_quote_once($1, $2, $3, $4, app.today()+30) AS id`,
      [randomUUID(), customer, JSON.stringify([line]), project]);
    if (i === 3) continue; // A fresh estimate for the office to finish.
    await db.query('SELECT app.send_quote($1)', [quote]);
    if (i === 2) continue; // Waiting on the buyer.
    const order = await id(db, 'SELECT app.accept_quote($1) AS id', [quote]);
    const orderLine = await id(db, 'SELECT id FROM public.sales_order_lines WHERE sales_order_id=$1 AND position=1', [order]);
    let invoice: string;
    if (item) {
      const delivery = await id(db, `SELECT app.create_delivery_note_once($1,$2,$3,$4,$5,NULL) AS id`,
        [randomUUID(), customer, JSON.stringify([{ item_id: item.id, qty, sales_order_line_id: orderLine }]), order, project]);
      await db.query('SELECT app.post_delivery_note_once($1,$2)', [randomUUID(), delivery]);
      invoice = await id(db, `SELECT app.create_invoice_from_delivery_notes_once($1, ARRAY[$2::uuid], app.today()) AS id`, [randomUUID(), delivery]);
    } else {
      // Consulting is delivered as project time. Its order can be invoiced directly without moving goods.
      invoice = await id(db, `SELECT app.create_invoice($1, $2, app.today(), app.today()+30, $3, $4) AS id`,
        [customer, JSON.stringify([{ ...line, sales_order_line_id: orderLine }]), order, project]);
    }
    const check = await id(db, 'SELECT app.request_invoice_check($1) AS id', [invoice]);
    await approve(db, team, [check]);
    if (status!.ready) {
      await db.query('SELECT app.post_invoice($1,NULL)', [invoice]);
      if (i === 0) {
        const [row] = await db.query<{ total: number }>('SELECT ttc_centimes::integer AS total FROM invoices WHERE id=$1', [invoice]);
        await settle(db, 'customer', customer, invoice, row!.total, status!.today, trade === 'shop');
      }
    }
  }
  return status!.ready;
}
