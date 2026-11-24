// Wave 1 Group E (BUG-007, BUG-020, BUG-021, BUG-046 / Top-10 #10):
// 1. timesheets.log with p_employee_id NULL ("Moi") auto-links a web member without an employees row.
// 2. record_customer_payment_once with method = 'cash' and NULL register uses or creates 'Caisse principale'.
// 3. cash_position() reflects balanced/reconciled bank statements when no newer manual bank balance exists.
// 4. Quote & direct order line discounts (list_price_centimes + discount_bp) persist when they match the net,
//    even without a catalogue price list rule (and still reject mismatched/forged values).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedPartners, type Role, type SeededCatalog, type SeededCompany, type SeededPartners } from '../src/seed.js';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, ledgerOn, type TestDb, type UserCtx } from '../src/testing.js';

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
    const direct = await val<string>(owner, 'SELECT app.create_sales_order($1, $2::jsonb) AS v', [partners.customer,
      JSON.stringify([{ ...lines[0], price_source: 'manual' }, lines[1]])]);
    expect(await t.db.query('SELECT price_source, discount_bp FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position', [direct]))
      .toEqual([{ price_source: 'manual', discount_bp: 1000 }, { price_source: 'catalog', discount_bp: 500 }]);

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

// Hold one successful writer open and observe the other backend waiting before committing.
// Unlike two sequential requests, this exercises the stale lookup that originally created two rows.
type Writer = { who: UserCtx; sql: string; args: unknown[] };
async function overlapping(first: Writer, second: Writer) {
  const clients = [await openPg(t.url!), await openPg(t.url!)] as const;
  const begin = async (db: Db, who: UserCtx) => {
    await db.exec('BEGIN; SET LOCAL ROLE app_user');
    await db.query("SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', $3, true)",
      [who.userId, who.companyId, who.deviceId ?? '']);
  };
  let pending: Promise<unknown> | undefined;
  try {
    await begin(clients[0], first.who);
    await begin(clients[1], second.who);
    const [backend] = await clients[1].query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await clients[0].query(first.sql, first.args);
    pending = clients[1].query(second.sql, second.args);
    void pending.catch(() => undefined);
    await expect.poll(async () => (await t.db.query<{ blocked: boolean }>(
      'SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked', [backend!.pid]))[0]?.blocked).toBe(true);
    await clients[0].exec('COMMIT');
    await pending;
    await clients[1].exec('COMMIT');
  } finally {
    await clients[0].exec('ROLLBACK');
    await pending?.catch(() => undefined);
    await clients[1].exec('ROLLBACK');
    await Promise.all(clients.map((db) => db.close()));
  }
}
const logSelf = "SELECT app.timesheet_log_once(gen_random_uuid(),NULL,$1,NULL,app.today(),30,'Moi') AS v";
const cashReceipt = "SELECT app.record_customer_payment_once(gen_random_uuid(),$1,'cash',1000,app.today(),'{}',NULL,'[]') AS v";

describe('first-use transactions and role scope', () => {
  it.skipIf(!process.env.TEST_DATABASE_URL).each([true, false])('shares the employee link with HR, HR first = %s', async (hrFirst) => {
    const company = await seedCompany(t, 'HR race');
    const owner = as(company, 'owner'), member = as(company, 'production');
    const project = await val<string>(owner, "SELECT app.create_project('Projet','test/p.jpg') AS v");
    const hr = { who: owner, sql: 'SELECT app.save_employee($1::jsonb)', args: [{
      user_id: member.userId, display_name: 'Employé RH', face_photo_path: 'placeholder:face',
    }] };
    const self = { who: member, sql: logSelf, args: [project] };
    await overlapping(hrFirst ? hr : self, hrFirst ? self : hr);
    await val(member, logSelf, [project]);
    const linked = await t.db.query<{ id: string; display_name: string }>(
      'SELECT id, display_name FROM employees WHERE company_id=$1 AND user_id=$2 AND active', [member.companyId, member.userId]);
    expect(linked).toEqual([{ id: expect.any(String), display_name: 'Employé RH' }]);
    expect(await t.db.query('SELECT DISTINCT employee_id FROM timesheet_lines WHERE project_id=$1', [project]))
      .toEqual([{ employee_id: linked[0]!.id }]);
  });

  it.skipIf(!process.env.TEST_DATABASE_URL).each([true, false])('reactivation and first Moi leave one active employee, HR first = %s', async (hrFirst) => {
    const company = await seedCompany(t, 'Réactivation');
    const owner = as(company, 'owner'), member = as(company, 'production');
    const project = await val<string>(owner, "SELECT app.create_project('Projet','test/p.jpg') AS v");
    const save = 'SELECT app.save_employee($1::jsonb) AS v';
    const original = await val<string>(owner, save, [{
      user_id: member.userId, display_name: 'Fiche RH', face_photo_path: 'placeholder:face',
    }]);
    await val(owner, save, [{ id: original, active: false }]);
    const restore = { who: owner, sql: save, args: [{ id: original, active: true }] };
    const self = { who: member, sql: logSelf, args: [project] };
    if (hrFirst) {
      await overlapping(restore, self);
    } else {
      await expect(overlapping(self, restore)).rejects.toThrow('employee_already_active');
    }
    await val(member, logSelf, [project]);
    const active = await t.db.query<{ id: string; timesheet_provisional: boolean }>(
      'SELECT id, timesheet_provisional FROM employees WHERE company_id=$1 AND user_id=$2 AND active',
      [member.companyId, member.userId]);
    expect(active).toHaveLength(1);
    expect(active[0]!.timesheet_provisional).toBe(!hrFirst);
    expect(active[0]!.id === original).toBe(hrFirst);
    expect(await t.db.query('SELECT employee_id FROM timesheet_lines WHERE project_id=$1', [project]))
      .toEqual([{ employee_id: active[0]!.id }, { employee_id: active[0]!.id }]);
  });

  it('tasks.manage sees only self and employees assigned to managed projects, with or without timesheets.log', async () => {
    const company = await seedCompany(t, 'Visibilité des équipes');
    const owner = as(company, 'owner'), member = as(company, 'checker');
    const role = await val<string>(owner, "SELECT app.create_role('Gestion des tâches') AS v");
    const permissions = (codes: string[]) => val(owner, 'SELECT app.set_role_permissions($1,$2::text[]) AS v', [role, codes]);
    await permissions(['tasks.manage', 'timesheets.log']);
    await val(owner, 'SELECT app.set_member_role($1,$2) AS v', [member.userId, role]);
    const worker = (name: string, userId?: string) => val<string>(owner, 'SELECT app.save_employee($1::jsonb) AS v', [{
      display_name: name, face_photo_path: 'placeholder:face', user_id: userId,
    }]);
    const self = await worker('Moi', member.userId);
    const report = await worker('Équipe');
    const unassigned = await worker('Sans projet');
    const faces = async () => (await t.asUser(member, (q) => q<{ id: string }>('SELECT id FROM app.list_employee_faces()'))).map(e => e.id).sort();
    expect(await faces()).toEqual([self]);
    await permissions(['tasks.manage']);
    expect(await faces()).toEqual([self]);
    const project = await val<string>(owner, "SELECT app.create_project('Projet','test/p.jpg') AS v");
    await t.db.query('UPDATE projects SET manager_user_id=$1 WHERE id=$2', [member.userId, project]);
    const task = await val<string>(owner, "SELECT app.task_create_once(gen_random_uuid(),$1,'Tâche',NULL,'{}') AS v", [project]);
    await t.db.query('INSERT INTO project_task_assignees(company_id,task_id,employee_id) VALUES ($1,$2,$3)', [member.companyId, task, report]);
    expect(await faces()).toEqual([self, report].sort());
    await permissions(['tasks.manage', 'timesheets.log']);
    expect(await faces()).toEqual([self, report].sort());
    await permissions(['tasks.manage', 'timesheets.log', 'employees.view']);
    expect(await faces()).toEqual([self, report, unassigned].sort());
  });

  it('limits faces to the self-logger and project assignments, preserves old lines when HR links a real worker, and posts no cost', async () => {
    const company = await seedCompany(t, 'Self logger');
    const owner = as(company, 'owner'), member = as(company, 'checker');
    const [role] = await t.db.query<{id:string}>("INSERT INTO company_roles(company_id,name) VALUES ($1,'Saisie de temps') RETURNING id", [member.companyId]);
    await t.db.query("INSERT INTO role_permissions(company_id,role_id,permission_code) VALUES ($1,$2,'timesheets.log')", [member.companyId, role!.id]);
    await t.db.query("UPDATE memberships SET role_id=$1 WHERE company_id=$2 AND user_id=$3", [role!.id, member.companyId, member.userId]);
    await ledgerOn(t, member.companyId);
    const project = await val<string>(owner, "SELECT app.create_project('Projet','test/p.jpg') AS v");
    const real = await val<string>(owner, "SELECT app.save_employee($1::jsonb) AS v", [{display_name:'Employé RH',face_photo_path:'placeholder:face'}]);
    const managed = await val<string>(owner, "SELECT app.save_employee($1::jsonb) AS v", [{display_name:'Équipe',face_photo_path:'placeholder:face'}]);
    const faces = () => t.asUser(member, (q) => q<{id:string}>('SELECT id FROM app.list_employee_faces()'));
    expect(await faces()).toEqual([]);
    const countLedger = async () => (await t.db.query<{n:number}>('SELECT count(*)::int AS n FROM ledger_entries WHERE company_id=$1', [member.companyId]))[0]!.n;
    const before = await countLedger();
    const first = await val<string>(member, logSelf, [project]);
    const [line] = await t.db.query<{employee_id:string; cost:string}>(
      'SELECT employee_id,hourly_cost_centimes::text AS cost FROM timesheet_lines WHERE id=$1', [first]);
    expect(line!.cost).toBe('0');
    expect(await faces()).toEqual([{id:line!.employee_id}]);
    expect(await val(member,'SELECT app.timesheet_cost_pending($1) AS v',[line!.employee_id])).toBe(true);
    await t.db.query('UPDATE projects SET manager_user_id=$1 WHERE id=$2', [member.userId, project]);
    const task = await val<string>(owner, "SELECT app.task_create_once(gen_random_uuid(),$1,'Tâche',NULL,'{}') AS v", [project]);
    await t.db.query('INSERT INTO project_task_assignees(company_id,task_id,employee_id) VALUES ($1,$2,$3)', [member.companyId,task,managed]);
    expect((await faces()).map(e => e.id).sort()).toEqual([line!.employee_id,managed].sort());
    await val(owner, 'SELECT app.save_employee($1::jsonb) AS v', [{id:real,user_id:member.userId}]);
    const next = await val<string>(member, logSelf, [project]);
    expect(await t.db.query('SELECT employee_id FROM timesheet_lines WHERE id=$1', [next])).toEqual([{employee_id:real}]);
    expect(await t.db.query('SELECT id FROM employees WHERE company_id=$1 AND user_id=$2 AND active',[member.companyId,member.userId])).toEqual([{id:real}]);
    expect(await countLedger()).toBe(before);
    await val(owner, 'SELECT app.set_employee_hourly_cost($1, 10000) AS v',[line!.employee_id]);
    expect(await val(member,'SELECT app.timesheet_cost_pending($1) AS v',[line!.employee_id])).toBe(false);
    expect(await t.db.query('SELECT hourly_cost_centimes::text AS cost FROM timesheet_lines WHERE id=$1',[first])).toEqual([{cost:'0'}]);
  });

  it.skipIf(!process.env.TEST_DATABASE_URL).each([true, false])('a manager and first cash payment create the same till, manager first = %s', async (managerFirst) => {
    const company = await seedCompany(t, 'Cash race'), customer = (await seedPartners(t,company)).customer;
    const manager = { who: as(company,'owner'), sql: "SELECT app.create_cash_register_once(gen_random_uuid(),'Caisse principale','test/till.jpg')", args: [] };
    const payment = { who: as(company,'ventes'), sql: cashReceipt, args:[customer] };
    await overlapping(managerFirst ? manager : payment, managerFirst ? payment : manager);
    expect(await t.db.query('SELECT name,photo_path FROM cash_registers WHERE company_id=$1 AND active',[company.companyId])).toEqual([{name:'Caisse principale',photo_path:'test/till.jpg'}]);
    expect(await t.db.query('SELECT kind FROM cash_movements WHERE company_id=$1',[company.companyId])).toEqual([{kind:'payment_in'}]);
  });

  it('refuses ambiguous cash without writing, then selects the designated till for the salesperson', async () => {
    const company = await seedCompany(t,'Two tills'), owner = as(company,'owner'), sales = as(company,'ventes');
    const customer = (await seedPartners(t,company)).customer;
    await val(owner,"SELECT app.create_cash_register('Ancienne') AS v");
    const chosen = await val<string>(owner,"SELECT app.create_cash_register('Seconde') AS v");
    await expect(val(sales,cashReceipt,[customer])).rejects.toThrow('cash_default_required');
    expect(await t.db.query('SELECT id FROM payments WHERE company_id=$1',[company.companyId])).toEqual([]);
    await expect(val(sales,'SELECT app.set_default_cash_register_once(gen_random_uuid(),$1) AS v',[chosen])).rejects.toThrow('forbidden_role');
    await val(owner,'SELECT app.set_default_cash_register_once(gen_random_uuid(),$1) AS v',[chosen]);
    const payment = await val<string>(sales,cashReceipt,[customer]);
    expect(await t.db.query('SELECT register_id,kind FROM cash_movements WHERE company_id=$1 AND source_id=$2',[company.companyId,payment]))
      .toEqual([{register_id:chosen,kind:'payment_in'}]);
  });

  it('keeps the manual company total through partial or stale coverage, identically for a cash-only reader', async () => {
    const company = await seedCompany(t,'Two accounts'), owner = as(company,'owner'), reader = as(company,'checker');
    await t.db.query("INSERT INTO role_permissions(company_id,role_id,permission_code) VALUES ($1,$2,'cash.view') ON CONFLICT DO NOTHING",[company.companyId,company.roleIds.checker]);
    const key = randomUUID(), a = randomUUID(), b = randomUUID();
    await t.db.query('INSERT INTO company_file_keys(id,company_id,wrapped_key) VALUES ($1,$2,$3)',[key,company.companyId,'test:'+Buffer.alloc(60).toString('base64')]);
    for (const [id,label] of [[a,'A'],[b,'B']]) {
      await t.db.query("INSERT INTO bank_accounts(company_id,id,label,bank_name,rib_key_id,rib_enc,rib_last4) VALUES ($1,$2,$3,'Banque',$4,$5,'1234')",
        [company.companyId,id,label,key,Buffer.concat([Buffer.from('MSDRV1\0\0'),Buffer.alloc(56)])]);
    }
    const statement = (id:string, day:string, close:number, open = close - 100) => val(owner,'SELECT app.bank_statement_grid_once(gen_random_uuid(),$1,$2,$2,$3,$4,$5::jsonb) AS v',
      [id,day,open,close,JSON.stringify([[day,'Virement',String(close-open),String(close)]])]);
    const position = (ctx:UserCtx) => t.asUser(ctx,q=>q('SELECT bank_centimes::text AS bank,bank_as_of::text AS day,accounts FROM app.cash_position_detail()'));
    await val(owner,"SELECT app.set_bank_balance('2026-03-09',101000) AS v");
    await statement(a,'2026-03-10',11000);
    const partial = [{bank:'101000',day:'2026-03-09',accounts:[
      {id:a,name:'A',closingCentimes:11000,asOf:'2026-03-10'}, {id:b,name:'B',closingCentimes:null,asOf:null},
    ]}];
    expect(await position(reader)).toEqual(partial);
    expect(await position(owner)).toEqual(partial);
    await expect(val(reader,'SELECT count(*) AS v FROM app.bank_statements_list()')).rejects.toThrow('forbidden_role');
    await statement(b,'2026-03-09',90000);
    expect((await position(reader))[0]).toMatchObject({bank:'101000',day:'2026-03-09'});
    await statement(b,'2026-03-11',92000,90000);
    expect((await position(reader))[0]).toMatchObject({bank:'103000',day:'2026-03-10'});
    expect(await position(owner)).toEqual(await position(reader));
  });
});
