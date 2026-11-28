import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../../db/src/db.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedTrade } from '../src/cli/seed-trades/index.js';
import { parseArgs } from '../src/cli/seed-trades/profiles.js';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
  // 0630 verified the rules; this suite starts from an unverified installation (invoices stay drafts).
  await t.db.query('UPDATE invoice_mention_rules SET verified = false WHERE required');
});
afterAll(async () => { await t?.db.close(); });

const cases = [
  ['wholesaler', 800, 300], ['construction', 4, 12], ['shop', 400, 4],
  ['workshop', 3, 24], ['services', 0, 16],
] as const;

describe('seed-trade', () => {
  it.each(cases)('%s seeds its company and history within 120 seconds', async (trade, items, customers) => {
    const start = performance.now();
    const result = await seedTrade(t.db, [trade, 'Maison Essai']);
    const elapsed = Math.round(performance.now() - start);
    expect(elapsed).toBeLessThan(120_000);
    console.log(`${trade} | ${items} articles | ${customers} customers | ${elapsed} ms`);
    const [co] = await t.db.query(`SELECT c.name, m.master_on OR m.c1_on OR m.c2_on OR m.c3_on OR m.i1_on
      OR m.m1_on OR m.m2_on OR c.voice_chat OR c.voice_listening OR c.voice_names OR c.ai_connectors_allowed AS outbound,
      l.live AS ledger, app._ai_limit(c.id)::int AS budget, c.construction_pack, c.cost_basis::text AS cost_basis
      FROM companies c JOIN app.test_companies t ON t.company_id=c.id JOIN ledger_settings l ON l.company_id=c.id
      JOIN mail_settings m ON m.company_id=c.id WHERE c.id=$1`, [result.companyId]);
    expect(co).toEqual({ name: `Maison Essai (test ${trade})`, outbound: false, ledger: false, budget: 0, construction_pack: trade === 'construction', cost_basis: 'ht' }); // S4: seeded trades are VAT payers, stock valued HT

    const count = async (sql: string) => {
      const [row] = await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, [result.companyId]);
      return row!.n;
    };
    expect(await count('items WHERE company_id=$1')).toBe(items);
    expect(await count('customers WHERE company_id=$1')).toBe(customers);
    expect(await count('memberships m JOIN auth.credentials c ON c.user_id=m.user_id WHERE m.company_id=$1')).toBe(0);
    expect(await count('enrolled_devices WHERE company_id=$1')).toBe(0);
    expect(await count('auth.enrolments WHERE company_id=$1')).toBe(0);
    expect(await count('mail_outbox WHERE company_id=$1')).toBe(0);

    const contacts = await t.db.query<{ phone: string; email: string | null; ice: string; tax_id: string; city: string }>(
      `SELECT phone,email,ice,tax_id,city FROM customers WHERE company_id=$1
       UNION ALL SELECT phone,NULL,ice,tax_id,city FROM suppliers WHERE company_id=$1
       UNION ALL SELECT phone,email,ice,tax_id,city FROM company_legal_details WHERE company_id=$1`, [result.companyId]);
    expect(contacts.filter(c => c.email !== null)).toHaveLength(customers + 1);
    for (const c of contacts) {
      expect(c.phone).toMatch(/^\+2126000\d{5}$/);
      if (c.email !== null) expect(c.email).toMatch(/^[a-z]+-\d{5}@example\.invalid$/);
      expect(c.ice).toMatch(/^0000000000\d{5}$/);
      expect(c.tax_id).toMatch(/^000\d{5}$/);
      expect(c.city).toBeTruthy();
    }
    const [history] = await t.db.query(`WITH previous AS (SELECT date_trunc('month',app.today()::timestamp)::date AS cutoff),
      opened AS (SELECT i.id, i.invoice_date, i.ttc_centimes, coalesce(sum(a.amount_centimes),0) AS paid
        FROM invoices i LEFT JOIN payment_allocations a ON a.company_id=i.company_id AND a.invoice_id=i.id
        WHERE i.company_id=$1 AND i.kind='opening' AND i.status='posted' GROUP BY i.id)
      SELECT count(DISTINCT date_trunc('month',invoice_date))::int AS months,
        min(invoice_date) >= (SELECT cutoff - interval '3 months' FROM previous) AND max(invoice_date)<(SELECT cutoff FROM previous) AS dated,
        bool_or(paid=0) AS unpaid, bool_or(paid=ttc_centimes) AS settled, bool_or(paid>0 AND paid<ttc_centimes) AS partial
      FROM opened`, [result.companyId]);
    expect(history).toEqual({ months: 3, dated: true, unpaid: true, settled: true, partial: true });
    for (const [table, date, criteria] of [
      ['supplier_invoices', 'invoice_date', "kind='opening'"], ['payments', 'paid_on', "direction='in'"], ['payments', 'paid_on', "direction='out'"],
    ]) {
      expect((await t.db.query<{ months: number }>(`SELECT count(DISTINCT date_trunc('month',${date}))::int AS months
        FROM ${table} WHERE company_id=$1 AND ${criteria} AND ${date}<date_trunc('month',app.today()::timestamp)`, [result.companyId]))[0]!.months).toBe(3);
    }

    expect(await count(`invoices i JOIN sales_orders o ON o.id=i.sales_order_id JOIN quotes q ON q.id=o.quote_id
      WHERE i.company_id=$1 AND i.status='draft' AND q.status='accepted'`)).toBe(2);
    if (trade === 'services') {
      expect(await count('stock_movements WHERE company_id=$1')).toBe(0);
      expect(await count('stock_levels WHERE company_id=$1')).toBe(0);
      expect(await count('timesheet_lines WHERE company_id=$1')).toBeGreaterThan(12);
      expect(await count('projects WHERE company_id=$1')).toBe(4);
      expect(await count("supplier_invoices WHERE company_id=$1 AND kind='invoice' AND status='confirmed'")).toBe(2);
    } else {
      expect(await count(`invoice_lines i JOIN delivery_note_lines dl ON dl.id=i.delivery_note_line_id
        JOIN delivery_notes d ON d.id=dl.delivery_note_id JOIN sales_order_lines ol ON ol.id=i.sales_order_line_id
        WHERE i.company_id=$1 AND dl.sales_order_line_id=ol.id AND d.status='posted'`)).toBe(2);
      expect(await count(`supplier_invoice_lines il JOIN supplier_invoices b ON b.id=il.supplier_invoice_id
        JOIN receipt_lines rl ON rl.id=il.receipt_line_id JOIN receipts r ON r.id=rl.receipt_id
        JOIN purchase_order_lines pl ON pl.id=rl.po_line_id
        WHERE il.company_id=$1 AND b.status='confirmed' AND r.status='posted' AND r.purchase_order_id=pl.purchase_order_id`)).toBeGreaterThan(1);
    }
    if (trade === 'wholesaler') {
      const [reps] = await t.db.query(`SELECT count(DISTINCT c.salesperson_user_id)::int AS reps,
        count(DISTINCT c.price_list_id)::int AS lists, count(*)::int AS assigned FROM customers c
        JOIN memberships m ON m.company_id=c.company_id AND m.user_id=c.salesperson_user_id AND m.active
        JOIN company_roles r ON r.id=m.role_id AND r.template_key='rep' WHERE c.company_id=$1`, [result.companyId]);
      expect(reps).toEqual({ reps: 2, lists: 2, assigned: 300 });
      expect(await count(`sales_order_lines l JOIN price_list_rules r ON r.id=l.price_rule_id
        JOIN sales_orders o ON o.id=l.sales_order_id JOIN customers c ON c.id=o.customer_id
        WHERE l.company_id=$1 AND l.price_source='rule' AND r.price_list_id=c.price_list_id
          AND l.discount_bp=r.discount_bp AND l.unit_price_centimes<l.list_price_centimes
          AND c.salesperson_user_id=o.salesperson_user_id`)).toBe(2);
    }
    if (trade === 'shop') expect(await count("payments WHERE company_id=$1 AND direction='in' AND method='cash'")).toBeGreaterThan(10);
    if (trade === 'construction') {
      for (const table of ['chantiers','tenders','site_requests']) expect(await count(`${table} WHERE company_id=$1`)).toBe(4);
      expect(await count(`supplier_invoice_lines l JOIN supplier_invoices b ON b.id=l.supplier_invoice_id
        JOIN suppliers s ON s.id=b.supplier_id JOIN chantiers c ON c.project_id=l.project_id
        WHERE l.company_id=$1 AND s.name LIKE 'Sous-traitance%' AND b.status='confirmed'`)).toBe(4);
    }
    if (trade === 'workshop') {
      expect(await count("production_runs WHERE company_id=$1 AND status='closed' AND output_movement_id IS NOT NULL")).toBe(1);
      expect(await count("stock_movements WHERE company_id=$1 AND batch_id IS NOT NULL AND source_type='material_usage'")).toBeGreaterThan(0);
      expect(await count('stock_levels WHERE company_id=$1 AND batch_id IS NOT NULL AND qty_base>0')).toBeGreaterThan(1);
    }
  }, 120_000);

  it('refuses a duplicate base or suffixed name and keeps the existing company intact', async () => {
    const seed = await seedTrade(t.db, ['shop', 'Comptoir Fictif']);
    for (const name of ['  comptoir fictif  ', seed.name]) {
      await expect(seedTrade(t.db, ['shop', name])).rejects.toThrow('already exists');
    }
    expect(await t.db.query("SELECT id FROM companies WHERE lower(name)=lower($1)", [seed.name])).toEqual([{ id: seed.companyId }]);
    expect(await t.db.query('SELECT count(*)::int AS n FROM customers WHERE company_id=$1', [seed.companyId])).toEqual([{ n: 4 }]);
  }, 120_000);

  it('validates the full command before opening a transaction', () => {
    for (const args of [[], ['clinic','Maison'], ['shop',' '], ['shop','A','B'], ['shop','(test shop)']]) {
      expect(() => parseArgs(args)).toThrow();
    }
    expect(parseArgs(['shop',' Dar Fictif (test shop) ']).name).toBe('Dar Fictif (test shop)');
  });

  it('rolls back identities, registration and catalog when a business write fails and allows a retry', async () => {
    const args = ['services', 'Bureau Reprise'];
    const readState = () => t.db.query(`SELECT (SELECT count(*)::int FROM companies) AS companies,
      (SELECT count(*)::int FROM app.test_companies) AS registered, (SELECT count(*)::int FROM users) AS users,
      (SELECT count(*)::int FROM customers) AS customers`);
    const before = await readState();
    const failing: Db = { ...t.db, query(sql, params) {
      if (sql.includes('app.add_customer_open_item_once')) throw new Error('Simulated interruption');
      return t.db.query(sql, params);
    } };
    await expect(seedTrade(failing, args)).rejects.toThrow('Simulated interruption');
    expect(await readState()).toEqual(before);
    expect((await seedTrade(t.db, args)).name).toBe('Bureau Reprise (test services)');
    await expect(seedTrade(t.db, ['shop', 'Bureau Reprise (test services)'])).rejects.toThrow('already exists');
  });

  it('posts linked current invoices and settles one when the installation has verified its invoice rules', async () => {
    // Simulate an already verified installation in this disposable database. The CLI only reads this configuration.
    const rules = await t.db.query<{ key: string }>('UPDATE invoice_mention_rules SET verified=true WHERE required AND NOT verified RETURNING key');
    try {
      for (const trade of ['services', 'shop']) {
        const seed = await seedTrade(t.db, [trade, 'Facturation Fictive']);
        expect(seed.posted).toBe(true);
        expect(await t.db.query(`SELECT count(*)::int AS posted, count(a.id)::int AS settled
          FROM invoices i LEFT JOIN payment_allocations a ON a.invoice_id=i.id AND a.amount_centimes=i.ttc_centimes
          WHERE i.company_id=$1 AND i.kind='invoice' AND i.status='posted' AND i.sales_order_id IS NOT NULL`, [seed.companyId]))
          .toEqual([{ posted: 2, settled: 1 }]);
      }
    } finally {
      await t.db.query('UPDATE invoice_mention_rules SET verified=false WHERE key=ANY($1::text[])', [rules.map(r => r.key)]);
    }
  }, 120_000);

  it.skipIf(!process.env.TEST_DATABASE_URL)('serializes simultaneous seeds of the same name on PostgreSQL', async () => {
    const other = await openPg(t.url!);
    try {
      const runs = await Promise.allSettled([seedTrade(t.db, ['services', 'Essai Simultané']), seedTrade(other, ['services', 'ESSAI SIMULTANÉ'])]);
      expect(runs.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      expect(runs.find(r => r.status === 'rejected')?.reason.message).toContain('already exists');
      expect(await t.db.query("SELECT count(*)::int AS n FROM companies WHERE lower(name)=lower('Essai Simultané (test services)')")).toEqual([{ n: 1 }]);
    } finally {
      await other.close();
    }
  }, 120_000);
});
