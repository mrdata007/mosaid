// `tsx src/cli/seed-speed-company.ts` — fake pilot-sized company ("Atelier Atlas Test SARL")
// for local speed benchmarks and EXPLAIN ANALYZE diagnostics. Never uses real company data.
//
// Creates:
//   - 1 company ('ht' cost basis, prices_include_vat = false, plan_tier = 'marches')
//   - 1 owner + 1 checker, 50 customers, 20 suppliers
//   - 2 warehouse stores (default + secondary) + 1 damaged location
//   - 13,100 active products (120 with min_qty_base > usable stock for Réassort)
//   - Stock movements across both warehouse stores (+ damaged on a subset)
//   - 30 sales orders + delivery notes + posted invoices, plus 170 posted invoices (200 total: paid/partial/unpaid/overdue)
//   - 0 purchase orders by default (--with-pos adds 60 POs + 25 posted receipts)
//   - 1 browser enrolment code (for PIN setup/login in Playwright)
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { adminEnrolment } from './create-company.js';
import { openAdminDb, requireEnv } from './pg-db.js';

export const SPEED_COMPANY_NAME = 'Atelier Atlas Test SARL';
export const SPEED_PIN = '482913';

const CITIES = ['Casablanca', 'Fès', 'Marrakech', 'Tanger', 'Agadir', 'Oujda', 'Meknès', 'Rabat'] as const;

export interface SpeedSeedSummary {
  companyId: string;
  ownerId: string;
  checkerId: string;
  enrolCode: string;
  pin: string;
  items: number;
  lowStockExpected: number;
  customers: number;
  suppliers: number;
  invoices: number;
  orders: number;
  purchaseOrders: number;
}

async function tx<T>(db: Db, fn: () => Promise<T>): Promise<T> {
  await db.exec('BEGIN');
  try {
    const out = await fn();
    await db.exec('COMMIT');
    return out;
  } catch (e) {
    await db.exec('ROLLBACK');
    throw e;
  }
}

async function id(db: Db, sql: string, params: unknown[] = []): Promise<string> {
  const [row] = await db.query<{ id: string }>(sql, params);
  if (!row?.id) throw new Error(`Seed query returned no id: ${sql.slice(0, 80)}`);
  return row.id;
}

async function approve(db: Db, checkerId: string, ownerId: string, checkIds: string[]): Promise<void> {
  if (checkIds.length === 0) return;
  await db.query("SELECT set_config('app.user_id', $1, true)", [checkerId]);
  await db.query('SELECT app.decide_text_check(check_id, true) FROM unnest($1::uuid[]) AS check_id', [checkIds]);
  await db.query("SELECT set_config('app.user_id', $1, true)", [ownerId]);
}

async function addPurchaseOrders(db: Db, companyId: string, ownerId: string): Promise<number> {
  const existing = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.purchase_orders WHERE company_id = $1', [companyId]);
  if (Number(existing[0]?.n ?? 0) > 0) return Number(existing[0]?.n ?? 0);

  const suppliers = await db.query<{ id: string }>('SELECT id::text AS id FROM public.suppliers WHERE company_id = $1 ORDER BY name', [companyId]);
  const items = await db.query<{ id: string; base_unit_id: string }>('SELECT id::text AS id, base_unit_id::text AS base_unit_id FROM public.items WHERE company_id = $1 ORDER BY code LIMIT 200', [companyId]);
  if (suppliers.length === 0 || items.length === 0) throw new Error('missing suppliers or items for --with-pos');

  await tx(db, async () => {
    await db.exec('SET LOCAL ROLE app_user');
    await db.query(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true), set_config('app.device_id', '', true)`, [companyId, ownerId]);

    for (let i = 0; i < 60; i++) {
      const supplier = suppliers[i % suppliers.length]!.id;
      const lines = Array.from({ length: 4 }, (_, k) => {
        const it = items[(i * 3 + k) % items.length]!;
        return { item_id: it.id, unit_id: it.base_unit_id, qty: 20 + (k * 5), unit_price_centimes: 4500 + k * 700, vat_rate_bp: 2000 };
      });
      const poId = await id(db, `SELECT app.create_purchase_order_once($1, $2, $3, app.today() - ($4::int % 15), $5) AS id`, [
        randomUUID(),
        supplier,
        JSON.stringify(lines),
        i,
        `BC-TEST-${String(i + 1).padStart(3, '0')}`,
      ]);
      // First 20 stay draft; 20..49 sent (some partial receipt); 50..59 sent -> full receipt -> closed
      if (i < 20) continue;
      await db.query('SELECT app.send_purchase_order_once($1, $2)', [randomUUID(), poId]);
      if (i < 35) continue;

      const poLines = await db.query<{ id: string; item_id: string; unit_id: string; qty_base: string }>(
        'SELECT id::text AS id, item_id::text AS item_id, unit_id::text AS unit_id, qty_base::text AS qty_base FROM public.purchase_order_lines WHERE purchase_order_id = $1 ORDER BY position',
        [poId],
      );
      const isFull = i >= 50;
      const rcvLines = poLines.map((l) => ({
        item_id: l.item_id,
        unit_id: l.unit_id,
        qty: isFull ? Number(l.qty_base) : Math.max(1, Math.floor(Number(l.qty_base) / 2)),
        po_line_id: l.id,
      }));
      const receiptId = await id(db, `SELECT app.draft_receipt($1, $2, NULL, NULL, $3, $4) AS id`, [
        randomUUID(),
        supplier,
        JSON.stringify(rcvLines),
        poId,
      ]);
      await db.query('SELECT app.post_receipt_once($1, $2)', [randomUUID(), receiptId]);
      if (isFull) await db.query('SELECT app.close_purchase_order($1)', [poId]);
    }
  });

  const final = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.purchase_orders WHERE company_id = $1', [companyId]);
  return Number(final[0]?.n ?? 0);
}

export async function seedSpeedCompany(db: Db, opts: { withPos?: boolean; reset?: boolean } = {}): Promise<SpeedSeedSummary> {
  if (opts.reset) {
    // Only test-flagged speed company may ever be dropped when --reset is passed
    await db.query(
      `DELETE FROM public.companies c USING app.test_companies t
        WHERE c.id = t.company_id AND c.name = $1`,
      [SPEED_COMPANY_NAME],
    );
  }

  const found = await db.query<{ id: string }>('SELECT id::text AS id FROM public.companies WHERE name = $1 ORDER BY created_at LIMIT 1', [SPEED_COMPANY_NAME]);
  if (found[0]?.id) {
    const companyId = found[0].id;
    const owner = await db.query<{ id: string }>(
      `SELECT m.user_id::text AS id FROM public.memberships m JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        WHERE m.company_id = $1 AND r.template_key = 'owner' AND m.active LIMIT 1`,
      [companyId],
    );
    const checker = await db.query<{ id: string }>(
      `SELECT m.user_id::text AS id FROM public.memberships m JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        WHERE m.company_id = $1 AND r.template_key = 'checker' AND m.active LIMIT 1`,
      [companyId],
    );
    const ownerId = owner[0]!.id;
    const checkerId = checker[0]!.id;
    if (opts.withPos) await addPurchaseOrders(db, companyId, ownerId);
    const enrolCode = await adminEnrolment(db, { companyId, userId: ownerId, isShop: false, label: 'speed benchmark browser', minutes: 60 });
    const [stats] = await db.query<{ items: number; customers: number; suppliers: number; invoices: number; orders: number; pos: number }>(
      `SELECT
        (SELECT count(*)::int FROM public.items WHERE company_id = $1) AS items,
        (SELECT count(*)::int FROM public.customers WHERE company_id = $1) AS customers,
        (SELECT count(*)::int FROM public.suppliers WHERE company_id = $1) AS suppliers,
        (SELECT count(*)::int FROM public.invoices WHERE company_id = $1 AND status = 'posted') AS invoices,
        (SELECT count(*)::int FROM public.sales_orders WHERE company_id = $1) AS orders,
        (SELECT count(*)::int FROM public.purchase_orders WHERE company_id = $1) AS pos`,
      [companyId],
    );
    return {
      companyId,
      ownerId,
      checkerId,
      enrolCode,
      pin: SPEED_PIN,
      items: stats!.items,
      lowStockExpected: 120,
      customers: stats!.customers,
      suppliers: stats!.suppliers,
      invoices: stats!.invoices,
      orders: stats!.orders,
      purchaseOrders: stats!.pos,
    };
  }

  let companyId = '';
  let ownerId = '';
  let checkerId = '';

  await tx(db, async () => {
    companyId = await id(
      db,
      `INSERT INTO public.companies (name, voice_names, voice_listening, voice_chat, ai_connectors_allowed, cost_basis)
       VALUES ($1, false, false, false, false, 'ht') RETURNING id::text AS id`,
      [SPEED_COMPANY_NAME],
    );
    await db.query("INSERT INTO app.test_companies(company_id, origin) VALUES ($1, 'seed')", [companyId]);
    await db.query('SELECT app.create_template_roles($1)', [companyId]);
    await db.query('SELECT app.admin_set_ai_budget($1, 0)', [companyId]);
    await db.query("SELECT app.admin_set_plan_tier($1, 'marches', 'Benchmark company (13k items)')", [companyId]);

    const roleIdOf = async (tpl: string) =>
      id(db, 'SELECT id::text AS id FROM public.company_roles WHERE company_id = $1 AND template_key = $2 AND active LIMIT 1', [companyId, tpl]);

    const ownerRole = await roleIdOf('owner');
    const checkerRole = await roleIdOf('checker');
    ownerId = await id(db, "INSERT INTO public.users (display_name) VALUES ('Salma Atlas (test)') RETURNING id::text AS id");
    checkerId = await id(db, "INSERT INTO public.users (display_name) VALUES ('Idriss Atlas (test)') RETURNING id::text AS id");
    await db.query('INSERT INTO public.memberships (company_id, user_id, role_id) VALUES ($1, $2, $3), ($1, $4, $5)', [
      companyId,
      ownerId,
      ownerRole,
      checkerId,
      checkerRole,
    ]);
    await db.query("INSERT INTO auth.credentials (user_id, phone_e164) VALUES ($1, '+212600099001')", [ownerId]);

    await db.exec('SET LOCAL ROLE app_user');
    await db.query(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true), set_config('app.device_id', '', true)`, [companyId, ownerId]);

    await db.query("SELECT app.mail_settings_set('{\"masterOn\":false,\"c1On\":false,\"c2On\":false,\"c3On\":false,\"i1On\":false,\"m1On\":false,\"m2On\":false}')");
    await db.query('SELECT app.set_company_prices_include_vat(false)');
    await db.query('SELECT app.company_set_legal_details($1::jsonb)', [
      JSON.stringify({
        legal_name: SPEED_COMPANY_NAME,
        legal_form: 'SARL',
        capital_centimes: 50_000_000,
        ice: '000000000099001',
        tax_id: '00099001',
        trade_register: '990001',
        trade_register_city: 'Casablanca',
        professional_tax: '00099001',
        cnss_number: '0099001',
        city: 'Casablanca',
        address: '10, avenue fictive des Industries, Casablanca',
        phone: '+212600099001',
      }),
    ]);

    const legalChecks = await db.query<{ id: string }>(
      "SELECT id::text AS id FROM public.text_checks WHERE company_id = app.current_company_id() AND status = 'waiting' AND subject_type = 'company_legal'",
    );
    await approve(db, checkerId, ownerId, legalChecks.map((r) => r.id));
    await db.query('SELECT app.set_invoicing_live(true)');

    // 2 warehouse stores + 1 damaged location (default warehouse + damaged are seeded by company trigger 0561)
    const locs = await db.query<{ id: string; kind: string; is_default: boolean }>(
      'SELECT id::text AS id, kind::text AS kind, is_default FROM public.locations WHERE company_id = app.current_company_id() AND active',
    );
    const defaultStore = locs.find((l) => l.kind === 'warehouse' && l.is_default)?.id;
    const damagedStore = locs.find((l) => l.kind === 'damaged')?.id;
    if (!defaultStore || !damagedStore) throw new Error('expected default warehouse and damaged locations');
    const secondaryStore = await id(db, `SELECT app.save_location('{"kind":"warehouse","name":"Dépôt Secondaire","is_default":false}') AS id`);

    // 50 customers + 20 suppliers
    const customerEntries = Array.from({ length: 50 }, (_, i) => {
      const city = CITIES[i % CITIES.length]!;
      const serial = String(91000 + i).padStart(5, '0');
      const name = `Client Atlas ${String(i + 1).padStart(2, '0')} SARL`;
      return {
        name,
        legal: {
          legal_name: name,
          is_company: true,
          city,
          address: `${i + 1}, rue fictive du Commerce, ${city}`,
          phone: `+2126000${serial}`,
          ice: `0000000000${serial}`,
          tax_id: `000${serial}`,
          payment_terms_days: 30,
        },
      };
    });
    const customerIds = (
      await db.query<{ id: string }>(
        `SELECT app.create_customer(p->>'name', 'placeholder:web', p->'legal')::text AS id
           FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS x(p, n) ORDER BY n`,
        [JSON.stringify(customerEntries)],
      )
    ).map((r) => r.id);

    const supplierEntries = Array.from({ length: 20 }, (_, i) => {
      const city = CITIES[i % CITIES.length]!;
      const serial = String(92000 + i).padStart(5, '0');
      const name = `Fournisseur Atlas ${String(i + 1).padStart(2, '0')} SARL`;
      return {
        name,
        legal: {
          legal_name: name,
          is_company: true,
          city,
          address: `${i + 1}, zone fictive Nord, ${city}`,
          phone: `+2126000${serial}`,
          ice: `0000000000${serial}`,
          tax_id: `000${serial}`,
          payment_terms_days: 30,
        },
      };
    });
    await db.query(
      `SELECT app.create_supplier(p->>'name', 'placeholder:web', p->'legal')::text AS id
         FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS x(p, n) ORDER BY n`,
      [JSON.stringify(supplierEntries)],
    );

    const partnerChecks = await db.query<{ id: string }>(
      "SELECT id::text AS id FROM public.text_checks WHERE company_id = app.current_company_id() AND status = 'waiting' AND subject_type IN ('customer', 'supplier')",
    );
    await approve(db, checkerId, ownerId, partnerChecks.map((r) => r.id));

    // 13,100 products (set-based bulk INSERT like db/src/seed.ts so 13k items seed in <1s instead of 10m)
    const unitId = await id(db, `SELECT app.save_unit('{"code":"pièce"}')::text AS id`);
    await db.exec('RESET ROLE');
    const TOTAL_ITEMS = 13_100;
    const itemRows = await db.query<{ id: string }>(
      `WITH gen AS (
         SELECT g AS idx,
                'ART-' || lpad(g::text, 5, '0') AS code,
                (ARRAY['Quincaillerie', 'Outillage', 'Électricité', 'Plomberie', 'Peinture', 'Bois', 'Fixation', 'Sécurité'])[1 + ((g - 1) % 8)] AS cat,
                CASE WHEN g <= 120 THEN 25::numeric(14,3) WHEN g <= 320 THEN 10::numeric(14,3) ELSE NULL END AS min_qty,
                (1500 + ((g - 1) % 200) * 250)::bigint AS sale_price
           FROM generate_series(1, $1::int) AS g
       ),
       ins AS (
         INSERT INTO public.items (company_id, code, name, photo_path, base_unit_id, min_qty_base, tracks_batches, active, invoice_policy, category, item_type)
         SELECT $2::uuid, code, cat || ' Standard ' || lpad(idx::text, 5, '0'), 'placeholder:web', $3::uuid, min_qty, false, true, 'delivery', cat, 'stockable'
           FROM gen
         RETURNING id, code
       ),
       joined AS (
         SELECT ins.id, g.idx, g.sale_price
           FROM ins JOIN gen g ON g.code = ins.code
       ),
       ins_cost AS (
         INSERT INTO public.item_catalog_costs (company_id, item_id, cost_centimes)
         SELECT $2::uuid, id, round(sale_price * 0.65)::bigint FROM joined
       ),
       ins_price AS (
         INSERT INTO public.item_sale_prices (company_id, item_id, price_centimes, vat_rate_bp, price_includes_vat, updated_by)
         SELECT $2::uuid, id, sale_price, 2000, false, $4::uuid FROM joined
       )
       SELECT id::text AS id FROM joined ORDER BY idx`,
      [TOTAL_ITEMS, companyId, unitId, ownerId],
    );
    const itemIds = itemRows.map((r) => r.id);
    await db.exec('SET LOCAL ROLE app_user');
    await db.query(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true), set_config('app.device_id', '', true)`, [companyId, ownerId]);

    // Stock movements in both warehouse stores + damaged:
    //   0..59   -> 0 stock (min 25 -> low stock)
    //   60..119 -> 5 in default + 3 in secondary = 8 usable (min 25 -> low stock); 60..69 also have 10 in damaged (excluded from usable)
    //   120..319 -> 40 in default + 20 in secondary = 60 usable (min 10 -> OK)
    //   320..1119 -> 30 in default + 15 in secondary = 45 usable
    const stockRows: { itemId: string; locationId: string; qty: number; val: number }[] = [];
    for (let i = 60; i < 120; i++) {
      stockRows.push({ itemId: itemIds[i]!, locationId: defaultStore, qty: 5, val: 5 * 1000 });
      stockRows.push({ itemId: itemIds[i]!, locationId: secondaryStore, qty: 3, val: 3 * 1000 });
      if (i < 70) stockRows.push({ itemId: itemIds[i]!, locationId: damagedStore, qty: 10, val: 10 * 1000 });
    }
    for (let i = 120; i < 320; i++) {
      stockRows.push({ itemId: itemIds[i]!, locationId: defaultStore, qty: 40, val: 40 * 1200 });
      stockRows.push({ itemId: itemIds[i]!, locationId: secondaryStore, qty: 20, val: 20 * 1200 });
    }
    for (let i = 320; i < 1120; i++) {
      stockRows.push({ itemId: itemIds[i]!, locationId: defaultStore, qty: 30, val: 30 * 1100 });
      stockRows.push({ itemId: itemIds[i]!, locationId: secondaryStore, qty: 15, val: 15 * 1100 });
    }
    for (let start = 0; start < stockRows.length; start += 1000) {
      const slice = stockRows.slice(start, start + 1000);
      await db.query(
        `SELECT app.post_stock_movement((r->>'itemId')::uuid, (r->>'locationId')::uuid, NULL, 'opening', (r->>'qty')::numeric, (r->>'val')::bigint, 'opening_seed', gen_random_uuid())
           FROM jsonb_array_elements($1::jsonb) AS r`,
        [JSON.stringify(slice)],
      );
    }

    // 200 posted customer invoices in chronological order (last 90 days) so app._date_guard('sales_invoice', ...) passes:
    //   - First 170: direct posted invoices (days 89..16 ago)
    //   - Last 30: full quote -> sales order -> delivery note -> posted invoice (days 15..0 ago)
    const [todayRow] = await db.query<{ today: string }>('SELECT app.today()::text AS today');
    const todayStr = todayRow!.today;
    const postedInvoices: { id: string; customerId: string; ttc: number; day: string }[] = [];

    for (let i = 0; i < 170; i++) {
      const daysAgo = 89 - Math.floor((i * 74) / 170);
      const customerId = customerIds[i % customerIds.length]!;
      const itemA = itemIds[320 + (i % 400)]!;
      const lines = [
        {
          item_id: itemA,
          qty: 2 + (i % 4),
          unit_price_centimes: 2500 + (i % 50) * 100,
          vat_rate_bp: 2000,
        },
      ];
      const invId = await id(
        db,
        `SELECT app.create_invoice($1, $2::jsonb, app.today() - $3::int, app.today() - $3::int + 30, NULL, NULL)::text AS id`,
        [customerId, JSON.stringify(lines), daysAgo],
      );
      if (i < customerIds.length) {
        const chk = await id(db, 'SELECT app.request_invoice_check($1)::text AS id', [invId]);
        await approve(db, checkerId, ownerId, [chk]);
      }
      await db.query('SELECT app.post_invoice($1, $2)', [invId, defaultStore]);
      const [row] = await db.query<{ ttc: number; d: string }>('SELECT ttc_centimes::int AS ttc, invoice_date::text AS d FROM public.invoices WHERE id = $1', [invId]);
      postedInvoices.push({ id: invId, customerId, ttc: row!.ttc, day: row!.d });
    }

    // 30 sales orders + deliveries + invoices
    for (let i = 0; i < 30; i++) {
      const daysAgo = 15 - Math.floor((i * 15) / 30);
      const customerId = customerIds[i % customerIds.length]!;
      const itemA = itemIds[120 + (i % 150)]!;
      const qty = 2 + (i % 3);
      const line = { item_id: itemA, qty, vat_rate_bp: 2000, price_source: 'catalog' };
      const quoteId = await id(db, `SELECT app.create_quote_once($1, $2, $3::jsonb, NULL, app.today() + 30)::text AS id`, [
        randomUUID(),
        customerId,
        JSON.stringify([line]),
      ]);
      await db.query('SELECT app.send_quote($1)', [quoteId]);
      const orderId = await id(db, 'SELECT app.accept_quote($1)::text AS id', [quoteId]);
      const orderLineId = await id(db, 'SELECT id::text AS id FROM public.sales_order_lines WHERE sales_order_id = $1 AND position = 1', [orderId]);
      const deliveryId = await id(db, `SELECT app.create_delivery_note_once($1, $2, $3::jsonb, $4, NULL, $5)::text AS id`, [
        randomUUID(),
        customerId,
        JSON.stringify([{ item_id: itemA, qty, sales_order_line_id: orderLineId }]),
        orderId,
        defaultStore,
      ]);
      await db.query('SELECT app.post_delivery_note_once($1, $2)', [randomUUID(), deliveryId]);
      const invId = await id(
        db,
        `SELECT app.create_invoice_from_delivery_notes_once($1, ARRAY[$2::uuid], app.today() - $3::int)::text AS id`,
        [randomUUID(), deliveryId, daysAgo],
      );
      await db.query('SELECT app.post_invoice($1, NULL)', [invId]);
      const [row] = await db.query<{ ttc: number; d: string }>('SELECT ttc_centimes::int AS ttc, invoice_date::text AS d FROM public.invoices WHERE id = $1', [invId]);
      postedInvoices.push({ id: invId, customerId, ttc: row!.ttc, day: row!.d });
    }

    // Payments mix: 120 paid in full, 40 partial (50%), 40 unpaid (mix of overdue from older ones + open from recent ones)
    for (let i = 0; i < 160; i++) {
      const inv = postedInvoices[i]!;
      const amt = i < 120 ? inv.ttc : Math.round(inv.ttc / 2);
      const payDate = inv.day <= todayStr ? inv.day : todayStr;
      await db.query(
        `SELECT app.record_customer_payment_noted($1, $2, 'transfer', $3, $4::date, '{}', NULL, $5::jsonb)`,
        [randomUUID(), inv.customerId, amt, payDate, JSON.stringify([{ document_id: inv.id, amount_centimes: amt }])],
      );
    }
  });

  if (opts.withPos) await addPurchaseOrders(db, companyId, ownerId);

  const enrolCode = await adminEnrolment(db, { companyId, userId: ownerId, isShop: false, label: 'speed benchmark browser', minutes: 60 });
  const [counts] = await db.query<{ items: number; customers: number; suppliers: number; invoices: number; orders: number; pos: number }>(
    `SELECT
      (SELECT count(*)::int FROM public.items WHERE company_id = $1) AS items,
      (SELECT count(*)::int FROM public.customers WHERE company_id = $1) AS customers,
      (SELECT count(*)::int FROM public.suppliers WHERE company_id = $1) AS suppliers,
      (SELECT count(*)::int FROM public.invoices WHERE company_id = $1 AND status = 'posted') AS invoices,
      (SELECT count(*)::int FROM public.sales_orders WHERE company_id = $1) AS orders,
      (SELECT count(*)::int FROM public.purchase_orders WHERE company_id = $1) AS pos`,
    [companyId],
  );
  return {
    companyId,
    ownerId,
    checkerId,
    enrolCode,
    pin: SPEED_PIN,
    items: counts!.items,
    lowStockExpected: 120,
    customers: counts!.customers,
    suppliers: counts!.suppliers,
    invoices: counts!.invoices,
    orders: counts!.orders,
    purchaseOrders: counts!.pos,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const withPos = args.includes('--with-pos');
  const reset = args.includes('--reset');
  const outIdx = args.indexOf('--out');
  const outPath = outIdx >= 0 ? args[outIdx + 1] : undefined;

  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    const t0 = Date.now();
    const res = await seedSpeedCompany(db, { withPos, reset });
    const ms = Date.now() - t0;
    console.log(
      `Seeded "${SPEED_COMPANY_NAME}" (${res.companyId}) in ${(ms / 1000).toFixed(1)}s: ` +
        `${res.items} items (${res.lowStockExpected} low stock), ${res.customers} customers, ` +
        `${res.suppliers} suppliers, ${res.invoices} posted invoices, ${res.orders} orders, ${res.purchaseOrders} POs.`,
    );
    const json = JSON.stringify(res);
    if (outPath) writeFileSync(outPath, json);
    console.log(`SEED_JSON=${json}`);
  } finally {
    await db.close();
  }
}
