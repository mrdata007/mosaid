// Wave 1 Group E (BUG-007, BUG-020, BUG-021, BUG-046 / Top-10 #10):
// 1. timesheets.log with p_employee_id NULL ("Moi") auto-links a web member without an employees row.
// 2. record_customer_payment_once with method = 'cash' and NULL register uses or creates 'Caisse principale'.
// 3. cash_position() reflects balanced/reconciled bank statements when no newer manual bank balance exists.
// 4. Quote & direct order line discounts (list_price_centimes + discount_bp) persist when they match the net,
//    even without a catalogue price list rule (and still reject mismatched/forged values).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedPartners, type Role, type SeededCatalog, type SeededCompany, type SeededPartners } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let co: SeededCompany;
let otherCo: SeededCompany;
let cat: SeededCatalog;
let partners: SeededPartners;

const as = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId });

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

beforeAll(async () => {
  t = await createTestDb();
  co = await seedCompany(t, 'Atelier Wave1E');
  otherCo = await seedCompany(t, 'Autre Wave1E');
  cat = await seedCatalog(t, co.companyId);
  partners = await seedPartners(t, co);
});

afterAll(async () => {
  await t?.db.close();
});

describe('BUG-007: timesheets.log with p_employee_id NULL for an unlinked member', () => {
  it('owner without an employees row logs own timesheet, replays idempotently, and reuses the created employee', async () => {
    const owner = as(co, 'owner');
    const project = await val<string>(owner, `SELECT app.create_project('Annexe Test', 'test/p.jpg')::text AS v`);
    const task = await val<string>(owner, `SELECT app.task_create_once(gen_random_uuid(), $1, 'Découpe alu', NULL, '{}'::jsonb)::text AS v`, [project]);

    // Pre-condition: owner has no linked employee row yet.
    const before = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM employees WHERE company_id = $1 AND user_id = $2', [co.companyId, co.userIds.owner]));
    expect(before).toHaveLength(0);

    // Invalid / cross-company project still fails with not_found and does NOT create an employee row.
    const otherProj = await val<string>(as(otherCo, 'owner'), `SELECT app.create_project('Autre', 'test/p.jpg')::text AS v`);
    await expect(
      val<string>(owner, `SELECT app.timesheet_log_once(gen_random_uuid(), NULL, $1, NULL, '2026-03-03'::date, 30, 'bad')::text AS v`, [otherProj]),
    ).rejects.toThrow('not_found');
    expect(
      await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM employees WHERE company_id = $1 AND user_id = $2', [co.companyId, co.userIds.owner])),
    ).toHaveLength(0);

    // Real swarm step: 3:30 = 210 minutes on the task with employee = NULL ("Moi").
    const ev = randomUUID();
    const lineId = await val<string>(
      owner,
      `SELECT app.timesheet_log_once($1, NULL, $2, $3, '2026-03-03'::date, 210, 'Découpe profilés aluminium lot 1')::text AS v`,
      [ev, project, task],
    );
    expect(lineId).toMatch(/^[0-9a-f-]{36}$/);

    // Replay with same event returns the same line without creating another employee.
    const replayId = await val<string>(
      owner,
      `SELECT app.timesheet_log_once($1, NULL, $2, $3, '2026-03-03'::date, 210, 'Découpe profilés aluminium lot 1')::text AS v`,
      [ev, project, task],
    );
    expect(replayId).toBe(lineId);

    // Second log reuses the same linked employee row.
    const secondId = await val<string>(
      owner,
      `SELECT app.timesheet_log_once(gen_random_uuid(), NULL, $1, $2, '2026-03-04'::date, 45, 'Suite')::text AS v`,
      [project, task],
    );
    expect(secondId).not.toBe(lineId);

    const linked = await t.asAdmin((q) =>
      q<{ id: string; hourly_cost_centimes: string }>('SELECT id::text, hourly_cost_centimes::text FROM employees WHERE company_id = $1 AND user_id = $2', [
        co.companyId,
        co.userIds.owner,
      ]),
    );
    expect(linked).toHaveLength(1);
    expect(linked[0]!.hourly_cost_centimes).toBe('0');

    // list_employee_faces works for production (timesheets.log / tasks.manage) and includes the new employee.
    const faces = await t.asUser(as(co, 'production'), (q) => q<{ id: string }>('SELECT id::text FROM app.list_employee_faces()'));
    expect(faces.map((f) => f.id)).toContain(linked[0]!.id);
  });
});

describe('BUG-020: customer cash ("Espèces") payment without pre-created cash register', () => {
  it('record_customer_payment_once with cash and NULL register creates Caisse principale, posts cash, and lets ventes reuse it', async () => {
    const finance = as(co, 'finance');
    const ventes = as(co, 'ventes');

    expect(await t.asAdmin((q) => q('SELECT id FROM cash_registers WHERE company_id = $1', [co.companyId]))).toHaveLength(0);

    const ev1 = randomUUID();
    const p1 = await val<string>(
      finance,
      `SELECT app.record_customer_payment_once($1, $2, 'cash'::app.payment_method, 150000, '2026-03-05'::date, '{}'::jsonb, NULL, '[]'::jsonb)::text AS v`,
      [ev1, partners.customer],
    );
    expect(p1).toMatch(/^[0-9a-f-]{36}$/);

    // Replay is idempotent and does not double-post cash.
    const p1Replay = await val<string>(
      finance,
      `SELECT app.record_customer_payment_once($1, $2, 'cash'::app.payment_method, 150000, '2026-03-05'::date, '{}'::jsonb, NULL, '[]'::jsonb)::text AS v`,
      [ev1, partners.customer],
    );
    expect(p1Replay).toBe(p1);

    // Salesperson (ventes, has payments.record without cash.view) can also record cash with NULL register, reusing the register.
    const p2 = await val<string>(
      ventes,
      `SELECT app.record_customer_payment_once(gen_random_uuid(), $1, 'cash'::app.payment_method, 50000, '2026-03-05'::date, '{}'::jsonb, NULL, '[]'::jsonb)::text AS v`,
      [partners.customer],
    );
    expect(p2).not.toBe(p1);

    const regs = await t.asAdmin((q) => q<{ name: string }>('SELECT name FROM cash_registers WHERE company_id = $1', [co.companyId]));
    expect(regs).toEqual([{ name: 'Caisse principale' }]);

    const pos = (await t.asUser(finance, (q) => q<{ cash: string }>('SELECT cash_centimes::text AS cash FROM app.cash_position()')))[0]!;
    expect(pos.cash).toBe('200000');
  });
});

describe('BUG-021: Banque balance in app.cash_position() reflects balanced bank statements', () => {
  it('shows closing balance of balanced statements when no newer manual entry exists, and manual entry still wins on same/later date', async () => {
    const owner = as(co, 'owner');
    const finance = as(co, 'finance');

    // Before any statement or manual entry: bank is NULL.
    const emptyPos = (await t.asUser(finance, (q) => q<{ bank: string | null; d: string | null }>('SELECT bank_centimes::text AS bank, bank_as_of::text AS d FROM app.cash_position()')))[0]!;
    expect(emptyPos).toEqual({ bank: null, d: null });

    // Create a bank account and enter a balanced statement closing at 60 000,00 DH (6 000 000 centimes).
    const account = randomUUID();
    const key = randomUUID();
    await t.asAdmin(async (q) => {
      await q('INSERT INTO company_file_keys(id, company_id, wrapped_key) VALUES ($1, $2, $3)', [key, co.companyId, 'test:' + Buffer.alloc(60).toString('base64')]);
      await q(
        `INSERT INTO bank_accounts(company_id, id, label, bank_name, rib_key_id, rib_enc, rib_last4)
         VALUES ($1, $2, 'Compte pro', 'Banque Test', $3, $4, '1234')`,
        [co.companyId, account, key, Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56)])],
      );
    });
    const stmtLines = [
      ['2026-03-01', 'VIR CLIENT A', '5000000', '5000000'],
      ['2026-03-02', 'REM CHEQUE 1', '1000000', '6000000'],
    ];
    await val<string>(
      owner,
      `SELECT app.bank_statement_grid_once($1, $2, '2026-03-01'::date, '2026-03-10'::date, 0, 6000000, $3::jsonb)::text AS v`,
      [randomUUID(), account, JSON.stringify(stmtLines)],
    );

    const fromStmt = (await t.asUser(finance, (q) => q<{ bank: string | null; d: string | null }>('SELECT bank_centimes::text AS bank, bank_as_of::text AS d FROM app.cash_position()')))[0]!;
    expect(fromStmt).toEqual({ bank: '6000000', d: '2026-03-10' });

    // A manual balance on the same or later date overrides the statement balance.
    await t.asUser(finance, (q) => q(`SELECT app.set_bank_balance('2026-03-10'::date, 6500000)`));
    const fromManual = (await t.asUser(finance, (q) => q<{ bank: string | null; d: string | null }>('SELECT bank_centimes::text AS bank, bank_as_of::text AS d FROM app.cash_position()')))[0]!;
    expect(fromManual).toEqual({ bank: '6500000', d: '2026-03-10' });
  });
});

describe('BUG-046 / Top-10 #10: Quote line discount (Rem.%) preserved without folding into unit price', () => {
  it('keeps list_price_centimes and discount_bp on free-text and unpriced item lines, copies to order, and rejects forged math', async () => {
    const owner = as(co, 'owner');
    const lines = [
      // Swarm exact values: 450,00 - 10% = 405,00; 320,00 - 5% = 304,00; 275,00 - 15% = 233,75
      { item_id: cat.wood, description: 'Profilé alu', qty: 2, unit_price_centimes: 40500, list_price_centimes: 45000, discount_bp: 1000, vat_rate_bp: 2000 },
      { description: 'Vitrage double', qty: 3, unit_price_centimes: 30400, list_price_centimes: 32000, discount_bp: 500, vat_rate_bp: 2000 },
      { description: 'Pose chantier', qty: 4, unit_price_centimes: 23375, list_price_centimes: 27500, discount_bp: 1500, vat_rate_bp: 1000 },
      // Mismatched math (45000 - 10% = 40500 != 40501): display discount must be dropped to NULL.
      { description: 'Forged', qty: 1, unit_price_centimes: 40501, list_price_centimes: 45000, discount_bp: 1000, vat_rate_bp: 2000 },
    ];
    const qId = await val<string>(owner, 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [partners.customer, JSON.stringify(lines)]);

    const saved = await t.asAdmin((q) =>
      q<{ position: number; net: string; list: string | null; disc: number | null; ttc: string }>(
        `SELECT position, unit_price_centimes::text AS net, list_price_centimes::text AS list, discount_bp AS disc, ttc_centimes::text AS ttc
           FROM quote_lines WHERE quote_id = $1 ORDER BY position`,
        [qId],
      ),
    );
    expect(saved).toEqual([
      { position: 1, net: '40500', list: '45000', disc: 1000, ttc: '81000' },
      { position: 2, net: '30400', list: '32000', disc: 500, ttc: '91200' },
      { position: 3, net: '23375', list: '27500', disc: 1500, ttc: '93500' },
      { position: 4, net: '40501', list: null, disc: null, ttc: '40501' },
    ]);

    // Confirming the quote copies list_price_centimes and discount_bp onto sales_order_lines.
    const orderId = await val<string>(owner, 'SELECT app.confirm_quote($1)::text AS v', [qId]);
    const orderLines = await t.asAdmin((q) =>
      q<{ position: number; net: string; list: string | null; disc: number | null }>(
        `SELECT position, unit_price_centimes::text AS net, list_price_centimes::text AS list, discount_bp AS disc
           FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position`,
        [orderId],
      ),
    );
    expect(orderLines).toEqual([
      { position: 1, net: '40500', list: '45000', disc: 1000 },
      { position: 2, net: '30400', list: '32000', disc: 500 },
      { position: 3, net: '23375', list: '27500', disc: 1500 },
      { position: 4, net: '40501', list: null, disc: null },
    ]);
  });
});
