// Ledger perf measurement (no product code changed). Run: cd db && npx tsx <this file> <size>
import { randomUUID } from 'node:crypto';
import { writeFileSync, appendFileSync } from 'node:fs';
const W = 'file:///C:/dev/moussaid-ledger-perf/db/';
const { createTestDb } = await import(W + 'src/testing.ts');
const { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine } = await import(W + 'test/fixtures/invoicing.ts');

const SIZE = Number(process.argv[2] ?? 300);
const OUT = new URL(`./resultpre-${SIZE}.json`, import.meta.url);
const LOG = new URL(`./logpre-${SIZE}.txt`, import.meta.url);
const log = (m: string) => {
  const s = `[${new Date().toISOString().slice(11, 19)}] ${m}`;
  console.log(s);
  appendFileSync(LOG, s + '\n');
};
const result: any = { size: SIZE, timings: {}, profiles: {} };
const save = () => writeFileSync(OUT, JSON.stringify(result, null, 1));

let seed = 12345;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
const pick = <T,>(a: T[]): T => a[Math.floor(rnd() * a.length)]!;
const ri = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
const dateIn = (m1: number, m2: number) => {
  const m = ri(m1, m2);
  const d = ri(1, 28);
  return `2026-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

const t = await createTestDb();
const val = async (c: any, sql: string, p: unknown[] = []) => (await t.asUser(c, (q: any) => q(sql, p)))[0]?.v;
const time = async <T,>(name: string, fn: () => Promise<T>): Promise<T | undefined> => {
  const s = performance.now();
  try {
    const r = await fn();
    const sec = (performance.now() - s) / 1000;
    result.timings[name] = { sec: +sec.toFixed(2) };
    log(`${name}: ${sec.toFixed(2)} s`);
    save();
    return r;
  } catch (e: any) {
    const sec = (performance.now() - s) / 1000;
    result.timings[name] = { sec: +sec.toFixed(2), error: String(e.message).slice(0, 200) };
    log(`${name}: ERROR ${e.message} after ${sec.toFixed(2)} s`);
    save();
    return undefined;
  }
};

try {
  const c = await seedInvoicing(t, 'Perf Co');
  const as = c.as;
  const co = c.co.companyId;
  await t.asAdmin((q: any) => q('UPDATE companies SET prices_include_vat = false WHERE id = $1', [co]));
  await t.asUser(as('owner'), (q: any) => q(`SELECT app.set_company_cost_basis('ht')`));
  await t.asAdmin((q: any) => q(`UPDATE suppliers SET tax_id = '12345678' WHERE id = $1`, [c.p.supplier]));
  const box = await val(as('admin'), `SELECT app.create_cash_register('Caisse')::text AS v`);
  const category = (
    await t.asAdmin((q: any) =>
      q(`INSERT INTO expense_categories (company_id, name, icon) VALUES ($1, 'Telephone', 'icons/phone.svg') RETURNING id::text AS id`, [co]),
    )
  )[0].id;
  const customers: string[] = [c.p.customer];
  const suppliers: string[] = [c.p.supplier];
  await t.asAdmin(async (q: any) => {
    const owner = c.co.userIds.owner;
    const checker = c.co.userIds.checker;
    const approve = (type: string, id: string) =>
      q(
        `INSERT INTO text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, status, requested_by, decided_by, decided_at) VALUES ($1,$2,$3,1,$4::jsonb,'approved',$5,$6,now())`,
        [co, type, id, JSON.stringify({ legal_name: 'seed' }), owner, checker],
      );
    for (let i = 0; i < 40; i++) {
      const id = (
        await q(
          `INSERT INTO customers (company_id, name, photo_path, legal_name, ice, city, legal_rev, created_by, address, payment_terms_days) VALUES ($1,$2,'test/p.jpg',$3,$4,'Casablanca',1,$5,'2 rue Client',30) RETURNING id::text AS id`,
          [co, `Client P${i}`, `Client P${i} SARL`, `0000000001${String(i).padStart(5, '0')}`, owner],
        )
      )[0].id;
      await approve('customer', id);
      customers.push(id);
    }
    for (let i = 0; i < 15; i++) {
      const id = (
        await q(
          `INSERT INTO suppliers (company_id, name, photo_path, legal_name, ice, city, legal_rev, created_by, tax_id) VALUES ($1,$2,'test/p.jpg',$3,$4,'Casablanca',1,$5,'12345678') RETURNING id::text AS id`,
          [co, `Fourn P${i}`, `Fourn P${i} SARL`, `0000000002${String(i).padStart(5, '0')}`, owner],
        )
      )[0].id;
      await approve('supplier', id);
      suppliers.push(id);
    }
  });
  const mv = async (type: string, qty: number, value: number | null, at: string) =>
    t.asAdmin(async (q: any) => {
      await q(`SELECT set_config('app.user_id', $1, true)`, [c.co.userIds.owner]);
      await q(`SELECT set_config('app.company_id', $1, true)`, [co]);
      return q(
        `SELECT app._post_stock_movement($1,$2,NULL,$3::app.movement_type,$4::numeric,$5::bigint,'test',NULL,NULL,$6::timestamptz,0::bigint)::text AS id`,
        [c.cat.wood, c.cat.warehouse, type, qty, value, at],
      );
    });

  // ---- generate ----
  const gs = performance.now();
  await mv('receipt', 5_000_000, 5_000_000 * 5000, '2025-06-01T10:00:00Z');
  await val(as('admin'), `SELECT app.post_cash_movement($1, 'opening', 1000000000, '2025-01-05')::text AS v`, [box]);
  const invs: { id: string; net: number; rem: number; cust: string }[] = [];
  let refNo = 0;
  const postInv = async (date: string) => {
    const cust = pick(customers);
    const lines: object[] = [serviceLine(ri(5, 200) * 1000, 'Pose'), serviceLine(ri(2, 80) * 1000, 'Deplacement')];
    if (rnd() < 0.6) lines.push({ item_id: c.cat.wood, qty: ri(1, 20), unit_price_centimes: ri(60, 120) * 100, vat_rate_bp: 2000 });
    const id = await createInvoice(t, as('office'), cust, lines, date);
    await approveInvoiceText(t, c, id);
    await postInvoice(t, as('office'), id, c.cat.warehouse);
    const net = (await t.asAdmin((q: any) => q(`SELECT ttc_centimes::text AS n FROM invoices WHERE id=$1`, [id])))[0]?.n;
    invs.push({ id, net: Number(net ?? 0), rem: Number(net ?? 0), cust });
  };
  const hist = Array.from({ length: 60 }, () => `2025-${String(ri(1, 12)).padStart(2, '0')}-${String(ri(1, 28)).padStart(2, '0')}`).sort();
  for (const d of hist) await postInv(d);
  const dates = Array.from({ length: SIZE }, () => dateIn(1, 10)).sort();
  const instr = () => JSON.stringify({ number: `N-${randomUUID().slice(0, 6)}`, bank_name: 'Banque Test' });
  const counts: Record<string, number> = { invoice: 0, bill: 0, custpay: 0, cheque: 0, supppay: 0, expense: 0, stock: 0 };
  const kinds: [string, number][] = [
    ['invoice', 0.28],
    ['bill', 0.14],
    ['custpay', 0.2],
    ['supppay', 0.08],
    ['expense', 0.1],
    ['stock', 0.2],
  ];
  for (let i = 0; i < SIZE; i++) {
    let r = rnd();
    let kind = 'stock';
    for (const [k, p] of kinds) {
      if (r < p) {
        kind = k;
        break;
      }
      r -= p;
    }
    const date = dates[i]!;
    counts[kind]!++;
    if (kind === 'invoice') await postInv(date);
    else if (kind === 'bill') {
      const total = ri(10, 400) * 1000;
      const vat = Math.round(total / 6);
      const goods = rnd() < 0.5;
      const line = goods
        ? { item_id: c.cat.wood, unit_id: c.cat.piece, qty: ri(5, 50), line_total_centimes: total, vat_centimes: vat, vat_rate_bp: 2000 }
        : { description: 'Sous-traitance', line_total_centimes: total, vat_centimes: vat, vat_rate_bp: 2000 };
      const id = await val(as('achats'), `SELECT app.propose_supplier_invoice($1,'test/f.jpg',NULL,$2::jsonb,$3::jsonb,'invoice'::app.payable_kind)::text AS v`, [
        randomUUID(),
        JSON.stringify({ supplier_id: pick(suppliers), supplier_ref: `P-${++refNo}`, invoice_date: date, total_centimes: total, vat_centimes: vat }),
        JSON.stringify([line]),
      ]);
      await val(as('achats'), 'SELECT app.confirm_supplier_invoice($1) AS v', [id]);
    } else if (kind === 'custpay') {
      const inv = invs.length ? pick(invs.slice(-200)) : undefined;
      const m = rnd();
      const method = m < 0.5 ? 'transfer' : m < 0.75 ? 'cash' : 'cheque';
      const canAlloc = !!inv && inv.rem >= 100 && rnd() < 0.8;
      const amount = canAlloc ? Math.max(100, Math.min(inv!.rem, Math.floor(inv!.net / 2))) : 10000;
      const allocs = canAlloc ? [{ document_id: inv!.id, amount_centimes: amount }] : [];
      if (canAlloc) inv!.rem -= amount;
      const cust = canAlloc ? inv!.cust : pick(customers);
      const pid = await val(
        as('office'),
        `SELECT app.record_customer_payment($1,$2::app.payment_method,$3,$4::date,$5::jsonb,$6,$7::jsonb,NULL,NULL)::text AS v`,
        [cust, method, amount, date, method === 'cheque' ? instr() : '{}', method === 'cash' ? box : null, JSON.stringify(allocs)],
      );
      if (method === 'cheque') {
        counts.cheque!++;
        if (rnd() < 0.7) {
          await t.asUser(as('office'), (q: any) =>
            q(`SELECT app.set_payment_status($1,'cleared'::app.payment_status,$2::date)`, [pid, `2026-${date.slice(5, 7)}-28`]),
          );
        }
      }
    } else if (kind === 'supppay') {
      const m = rnd() < 0.6 ? 'transfer' : 'cheque';
      await val(
        as('admin'),
        `SELECT app.record_supplier_payment($1,$2::app.payment_method,$3,$4::date,$5::jsonb,NULL,'[]'::jsonb,NULL,NULL)::text AS v`,
        [pick(suppliers), m, ri(5, 100) * 1000, date, m === 'cheque' ? instr() : '{}'],
      );
    } else if (kind === 'expense') {
      const id = await val(as('driver'), 'SELECT app.propose_expense($1,$2,NULL,$3::jsonb)::text AS v', [randomUUID(), 'test/ticket.jpg', '{}']);
      const cash = rnd() < 0.5;
      await t.asUser(as('admin'), (q: any) =>
        q('SELECT app.confirm_expense($1,$2::jsonb)', [
          id,
          JSON.stringify({
            total_centimes: ri(2, 50) * 1000,
            vat_centimes: 0,
            vat_rate_bp: 2000,
            category_id: category,
            supplier_id: pick(suppliers),
            expense_date: date,
            paid_from: cash ? 'cash' : 'bank',
            ...(cash ? { cash_register_id: box } : {}),
          }),
        ]),
      );
    } else {
      const ty = pick(['receipt', 'receipt', 'issue_production']);
      await mv(ty, ri(1, 30), ty === 'receipt' ? ri(1, 30) * 5000 : null, `${date}T10:00:00Z`);
    }
    if (i % 500 === 499) log(`generated ${i + 1}/${SIZE} (${((performance.now() - gs) / 1000).toFixed(0)} s)`);
  }
  result.generate = { sec: +((performance.now() - gs) / 1000).toFixed(1), counts, extraHistory2025: 60, customers: customers.length, suppliers: suppliers.length };
  const dbcount = async (tbl: string) => {
    try {
      return Number((await t.asAdmin((q: any) => q(`SELECT count(*)::text n FROM ${tbl} WHERE company_id=$1`, [co])))[0].n);
    } catch {
      return -1;
    }
  };
  result.rows = {
    invoices: await dbcount('invoices'),
    supplier_invoices: await dbcount('supplier_invoices'),
    payments: await dbcount('payments'),
    stock_movements: await dbcount('stock_movements'),
  };
  log(`generated: ${JSON.stringify(result.generate)} rows ${JSON.stringify(result.rows)}`);
  save();

  const owner = as('owner');
  await t.db.exec('ANALYZE');
  result.dbUrl = t.url; result.company = co; result.users = c.co.userIds; save(); log('PRE-ACTIVATION DB KEPT ' + t.url); process.exit(0);
  await t.db.exec(`CREATE EXTENSION IF NOT EXISTS pg_stat_statements`);
  await t.db.exec(`SET pg_stat_statements.track = 'none'`);
  await time('activate_dry_run', () => val(owner, `SELECT app.ledger_activate('2026-01-01'::date, true, true) AS v`));
  await time('activate_real', () => val(owner, `SELECT app.ledger_activate_once($1, '2026-01-01'::date, true)::text AS v`, [randomUUID()]));
  result.entries = Number((await t.asAdmin((q: any) => q(`SELECT count(*)::text n FROM ledger_entries WHERE company_id=$1`, [co])))[0].n);
  result.lines = Number((await t.asAdmin((q: any) => q(`SELECT count(*)::text n FROM ledger_lines WHERE company_id=$1`, [co])))[0].n);
  log(`ledger entries ${result.entries}, lines ${result.lines}`);
  await t.db.exec('ANALYZE');
  const checks = async () => t.asUser(owner, (q: any) => q(`SELECT code, diff_centimes::text d, blocking FROM app.ledger_checks()`));
  const ck = await time('ledger_checks_cold', checks);
  result.checks_red = (ck as any[] | undefined)?.filter((r) => r.blocking && r.d !== '0');
  await time('ledger_checks_warm', checks);
  await time('vat_return_read_m1', () => t.asUser(owner, (q: any) => q(`SELECT * FROM app.ledger_vat_return(2026, 1)`)));
  await time('trial_balance_year', () => t.asUser(owner, (q: any) => q(`SELECT * FROM app.ledger_trial_balance('2026-01-01'::date,'2026-12-31'::date,NULL)`)));
  await time('vat_declare_jan', () => val(owner, `SELECT app.declare_vat_return_once($1, 2026, 1)::text AS v`, [randomUUID()]));
  await time('vat_declare_feb', () => val(owner, `SELECT app.declare_vat_return_once($1, 2026, 2)::text AS v`, [randomUUID()]));
  await time('lock_month_jan', () => val(owner, `SELECT app.lock_period_once($1, 2026, 1)::text AS v`, [randomUUID()]));
  await time('lock_month_feb', () => val(owner, `SELECT app.lock_period_once($1, 2026, 2)::text AS v`, [randomUUID()]));

  const profile = async (name: string, fn: () => Promise<unknown>) => {
    await t.db.exec(`SELECT pg_stat_statements_reset()`);
    await t.db.exec(`SET pg_stat_statements.track = 'all'`);
    const s = performance.now();
    try {
      await fn();
    } catch (e: any) {
      log(`profile ${name} error ${e.message}`);
    }
    const sec = (performance.now() - s) / 1000;
    await t.db.exec(`SET pg_stat_statements.track = 'none'`);
    const rows = (await t.db.query(
      `SELECT calls::text, round(total_exec_time::numeric)::text total_ms, round(mean_exec_time::numeric,3)::text mean_ms, rows::text, shared_blks_hit::text hit, shared_blks_read::text rd, left(regexp_replace(query, '\\s+', ' ', 'g'), 260) q, queryid::text qid FROM pg_stat_statements WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database()) ORDER BY total_exec_time DESC LIMIT 14`,
    )) as any[];
    result.profiles[name] = { sec: +sec.toFixed(2), top: rows };
    log(`profile ${name}: ${sec.toFixed(1)} s`);
    save();
  };
  await profile('ledger_checks', checks);
  await profile('vat_declare_mar', () => val(owner, `SELECT app.declare_vat_return_once($1, 2026, 3)::text AS v`, [randomUUID()]));
  await profile('lock_month_mar', () => val(owner, `SELECT app.lock_period_once($1, 2026, 3)::text AS v`, [randomUUID()]));
  await profile('vat_return_read', () => t.asUser(owner, (q: any) => q(`SELECT * FROM app.ledger_vat_return(2026, 4)`)));
  await profile('trial_balance', () => t.asUser(owner, (q: any) => q(`SELECT * FROM app.ledger_trial_balance('2026-01-01'::date,'2026-12-31'::date,NULL)`)));
  result.dbUrl = t.url;
  result.company = co;
  result.users = c.co.userIds;
  save();
  log('DONE (database kept for EXPLAIN)');
} catch (e: any) {
  log(`FATAL ${e.stack ?? e}`);
  result.fatal = String(e.stack ?? e).slice(0, 1500);
  save();
}
process.exit(0);
