// Ledger Task 2 (0231): the CGNC chart per company, the four technical accounts, sub-accounts.
// Plan: docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md. Names are the official CGNC wording of
// db/data/cgnc.csv (with "T.V.A." written "TVA"); where it differs from the plan's spot-check text, the file wins.
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extractBlock, parseCsv, renderCgncBlock } from '../scripts/cgnc-to-sql.js';
import { migrate } from '../src/migrate.js';
import { seedCompany, seedPartners, type Role, type SeededCompany, type SeededPartners } from '../src/seed.js';
import { createTestDb, expectLedgerCoreClean, ledgerOn, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../src/testing.js';

const CSV = readFileSync(fileURLToPath(new URL('../data/cgnc.csv', import.meta.url)), 'utf-8');
const rows = parseCsv(CSV);
const ORIGINAL_TECHNICAL = ['8900', '34581', '34582', '51419'];
const TECHNICAL = [...ORIGINAL_TECHNICAL, '6589', '7589', '34553', '44581'];
const RAS_NAME = 'État – RAS de TVA subie (art. 117)';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pA: SeededPartners;

const as = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId });
const save = (c: UserCtx, id: string | null, fields: object) =>
  t.asUser(c, (q) => q<{ id: string }>('SELECT app.save_ledger_account($1, $2::jsonb)::text AS id', [id, JSON.stringify(fields)]));

async function idOf(companyId: string, code: string): Promise<string> {
  const r = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = $2', [companyId, code]));
  return r[0]!.id;
}

async function postOn(code: string, o: { late?: string } = {}): Promise<string | null> {
  const x = await idOf(A.companyId, code);
  const counter = await idOf(A.companyId, '7111');
  const lines = [
    { account_id: x, debit: 100, customer_id: pA.customer, supplier_id: pA.supplier },
    { account_id: counter, credit: 100 },
  ];
  const r = await t.asAdmin((q) =>
    q<{ id: string | null }>(`SELECT app._ledger_post($1, 'OD', '2025-02-10', '2025-02-10', 'auto', 'test', $2::uuid, 'post', 'x', $3::jsonb, $4)::text AS id`, [
      A.companyId, randomUUID(), JSON.stringify(lines), o.late ?? 'refuse',
    ]),
  );
  return r[0]!.id;
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  pA = await seedPartners(t, A);
  await ledgerOn(t, A.companyId);
});

afterAll(async () => {
  await t.db.close();
});

describe('the chart file and the migration', () => {
  it('the migration block is exactly what the script makes from the CSV', () => {
    const sql = readFileSync(`${MIGRATIONS_DIR}0301_cgnc_chart.sql`, 'utf-8').replace(/\r\n/g, '\n');
    expect(extractBlock(sql)).toBe(renderCgncBlock(CSV));
  });

  it('shape: 8 class roots, no duplicate code, every code\'s parent exists, only classes 1 to 8', () => {
    const codes = rows.map((r) => r.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(rows.filter((r) => r.level === 1).map((r) => r.code)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
    for (const r of rows.filter((x) => x.level > 1)) expect([r.code, codes.includes(r.code.slice(0, -1))]).toEqual([r.code, true]);
    // 422 four-digit accounts (as in the official count); rubriques and postes are 38 / 120 here because the
    // official "24/25", "294/295" and "613/614" headings are two rows each (a ledger code is digits only).
    expect(rows.filter((r) => r.level === 4).length).toBe(422);
    expect(rows.filter((r) => r.level === 5).length).toBe(297);
  });

  it('the 4 technical codes are not in the official list; their parents are (3458, 5141) or the class root (8)', () => {
    const codes = new Set(rows.map((r) => r.code));
    for (const c of ORIGINAL_TECHNICAL) expect([c, codes.has(c)]).toEqual([c, false]);
    expect(codes.has('3458') && codes.has('5141') && codes.has('8')).toBe(true);
  });
});

describe('a company\'s chart', () => {
  it('has every account of cgnc_accounts plus the technical accounts; levels 1-3 are groups, 4-5 digits postable', async () => {
    const co = (await t.asAdmin((q) => q<{ id: string }>(`INSERT INTO companies (name) VALUES ('Neuve') RETURNING id::text AS id`)))[0]!.id;
    const n = await t.asAdmin((q) =>
      q<{ total: string; tech: string; groups: string; badgroups: string; tpl: string }>(
        `SELECT count(*)::text AS total,
                count(*) FILTER (WHERE technical)::text AS tech,
                count(*) FILTER (WHERE is_group)::text AS groups,
                count(*) FILTER (WHERE is_group <> (length(code) <= 3) AND NOT technical)::text AS badgroups,
                count(*) FILTER (WHERE from_template)::text AS tpl
           FROM ledger_accounts WHERE company_id = $1`,
        [co],
      ),
    );
    expect(n[0]).toEqual({
      total: String(rows.length + TECHNICAL.length),
      tech: String(TECHNICAL.length),
      groups: String(rows.filter((r) => r.level <= 3).length),
      badgroups: '0',
      tpl: String(rows.length),
    });
    const tech = await t.asAdmin((q) => q<{ code: string; is_group: boolean; from_template: boolean }>(`SELECT code, is_group, from_template FROM ledger_accounts WHERE company_id = $1 AND technical ORDER BY code`, [co]));
    expect(tech).toEqual(TECHNICAL.slice().sort().map((code) => ({ code, is_group: false, from_template: false })));
  });

  it('new RAS postings default to 34553 and accept an explicit legacy account', async () => {
    const get = () => t.asAdmin((q) => q<{ code: string }>(`
      SELECT a.code FROM ledger_account_rules r
      JOIN ledger_accounts a ON a.company_id = r.company_id AND a.id = r.account_id
      WHERE r.company_id = $1 AND r.key = 'vat_withheld' AND r.scope_type IS NULL
    `, [B.companyId]));
    const [seeded] = await t.asAdmin((q) => q<{ id: string; name: string; parent: string; is_group: boolean }>(`
      SELECT a.id, a.name, p.code AS parent, a.is_group
        FROM ledger_accounts a JOIN ledger_accounts p ON p.company_id = a.company_id AND p.id = a.parent_id
       WHERE a.company_id = $1 AND a.code = '34553'
    `, [B.companyId]));
    expect(seeded).toMatchObject({ name: RAS_NAME + ' [Verify]', parent: '3455', is_group: false });
    expect(await get()).toEqual([{ code: '34553' }]);
    await t.asUser(as(B, 'owner'), (q) => q(
      "SELECT app.save_ledger_rule('vat_withheld', NULL, NULL, NULL, (SELECT id FROM ledger_accounts WHERE company_id=app.current_company_id() AND code='34581'))",
    ));
    expect(await get()).toEqual([{ code: '34581' }]);
  });

  it('upgrades existing charts and leaves a preexisting 34553 and historical RAS lines intact', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cgnc-ras-'));
    const file = '0319_ledger_cash_differences.sql';
    const routing = '0325_ras_receivable_routing.sql';
    // 1165 restates post_ledger_entry_once (0319) and payment settlement helpers (0328/0329); 1180-1182 build on
    // 1165/1166; 1189 (W4-7b) restates 1180 functions. Hold them out of the pre-0319 set so 0319..0329 apply
    // first, then apply 1165..1189 in order.
    const holdBack = [
      '1165_ledger_per_bank_account.sql',
      '1166_ledger_per_bank_reports.sql',
      '1180_issued_instrument_bank_links.sql',
      '1181_loi_69_21_bank_debit_date.sql',
      '1182_vat_reverted_clear_fix.sql',
      '1189_cheque_extras_with_bank_link.sql',
      // 1320 (PIN reduction) restates 1165 functions (post_cash_movement, record_supplier_payment_once, confirm_expense, ...)
      '1320_pin_reduction.sql',
      // 1593 revokes the 1165 bodies (record_supplier_payment, 10 arguments) behind the 1320 PIN gates: applied after them.
      '1593_pin_gated_money_bodies.sql',
      // 1596 (issued cheques) reads payments.bank_account_id, a column of 1165.
      '1596_issued_cheques_one_count.sql',
      // 1601 (customer refunds) patches 1320's app.pin_threshold: applied after it.
      '1601_customer_refunds.sql',
      // 1604 (services are not stock) restates app._credit_rows with the lines of 1601: applied after it.
      '1604_service_items_not_stock.sql',
      // 1606 (settings of a used product) restates app._is_service_item of 1604: applied after it.
      '1606_item_settings_with_history.sql',
      // 1607 puts its guard on 1601's customer_refunds.
      '1607_cancel_matched_guard.sql',
      // 1621 patches app.bank_undo_once and the bank choices of 1601: applied after it.
      '1621_known_problems_2.sql',
      // 1622 patches the same functions as 1621: applied after it.
      '1622_known_problems_3.sql',
      // 1637 (income tax paid rounded up) restates app.payroll_run_pay_once of 1165: applied after it.
      '1637_ir_payment_rounded_up.sql',
      // 1641 (cancel a salary payment) patches 1189's app._ledger_from_pay_run, 1601's cash entry and 1637: applied after them.
      '1641_payroll_payment_cancel.sql',
    ];
    let previous: TestDb | undefined;
    try {
      for (const name of readdirSync(MIGRATIONS_DIR).filter((name) => /^\d{4}_.*\.sql$/.test(name) && name !== file && !holdBack.includes(name) && (name < routing || name >= '0400'))) {
        copyFileSync(join(MIGRATIONS_DIR, name), join(dir, name));
      }
      const upgrade = previous = await createTestDb(dir);
      const existing = await seedCompany(upgrade, 'Caisse avant CAI');
      const custom = await seedCompany(upgrade, 'Caisse avec compte personnalisé');
      const chart = (id: string) => upgrade.db.query<{ id: string; code: string; name: string; parent_id: string | null; technical: boolean; active: boolean }>(
        'SELECT id, code, name, parent_id, technical, active FROM ledger_accounts WHERE company_id = $1 ORDER BY code', [id],
      );
      await upgrade.asUser(as(custom, 'owner'), (q) => q(
        `SELECT app.save_ledger_account(NULL, '{"code":"34553","name":"TVA personnalisée"}'::jsonb)`,
      ));
      const existingBefore = await chart(existing.companyId);
      const customBefore = await chart(custom.companyId);
      const oldRas = existingBefore.find(({ code }) => code === '34581')!;
      const oldCounter = existingBefore.find(({ code }) => code === '4488')!;
      await ledgerOn(upgrade, existing.companyId);
      const [past] = await upgrade.db.query<{ id: string }>(
        `SELECT app._ledger_post($1, 'OD', '2025-02-10', '2025-02-10', 'auto', 'test_withholding', $2, 'record',
                                 'Attestation de test', $3::jsonb, 'refuse')::text AS id`,
        [existing.companyId, randomUUID(), JSON.stringify([{ account_id: oldRas.id, debit: 725 }, { account_id: oldCounter.id, credit: 725 }])],
      );
      const historical = () => upgrade.db.query(
        `SELECT id, account_id, debit_centimes::text AS debit, credit_centimes::text AS credit
           FROM ledger_lines WHERE company_id = $1 AND entry_id = $2 ORDER BY line_no`, [existing.companyId, past!.id],
      );
      const historicalBefore = await historical();
      expect(historicalBefore).toContainEqual(expect.objectContaining({ account_id: oldRas.id, debit: '725', credit: '0' }));

      copyFileSync(join(MIGRATIONS_DIR, file), join(dir, file));
      expect(await migrate(upgrade.db, dir)).toEqual(['0319']);
      const existingAfter = await chart(existing.companyId);
      const customAfter = await chart(custom.companyId);
      const withoutNew = (accounts: Awaited<ReturnType<typeof chart>>, added: string[]) =>
        accounts.filter(({ code }) => !added.includes(code));
      expect(withoutNew(existingAfter, ['34553', '6589', '7589'])).toEqual(existingBefore);
      expect(withoutNew(customAfter, ['6589', '7589'])).toEqual(customBefore);
      expect(existingAfter.find(({ code }) => code === '34553')).toMatchObject({
        name: RAS_NAME, parent_id: existingBefore.find(({ code }) => code === '3455')!.id, technical: true, active: true,
      });
      expect(await historical()).toEqual(historicalBefore);
      const [rule] = await upgrade.db.query<{ account_id: string }>(
        "SELECT account_id FROM ledger_account_rules WHERE company_id = $1 AND key = 'vat_withheld'", [existing.companyId],
      );
      expect(rule?.account_id).toBe(oldRas.id);
      expect(await migrate(upgrade.db, dir)).toEqual([]);
      expect(await chart(existing.companyId)).toEqual(existingAfter);
      copyFileSync(join(MIGRATIONS_DIR, routing), join(dir, routing));
      expect(await migrate(upgrade.db, dir)).toEqual(['0325']);
      const account = (id:string) => upgrade.db.query<{code:string}>(
        "SELECT a.code FROM ledger_account_rules r JOIN ledger_accounts a ON (a.company_id,a.id)=(r.company_id,r.account_id) WHERE r.company_id=$1 AND r.key='vat_withheld'", [id]);
      expect(await account(existing.companyId)).toEqual([{code:'34553'}]);
      expect(await account(custom.companyId)).toEqual([{code:'34581'}]);
      expect(await historical()).toEqual(historicalBefore);

      for (const next of readdirSync(MIGRATIONS_DIR).filter(name => /^032[6-9]_/.test(name))) {
        copyFileSync(join(MIGRATIONS_DIR, next), join(dir, next));
      }
      expect(await migrate(upgrade.db, dir)).toEqual(['0326', '0327', '0328', '0329']);
      expect((await chart(existing.companyId)).find(a => a.code === '34553')?.name).toBe(RAS_NAME + ' [Verify]');
      expect((await chart(custom.companyId)).find(a => a.code === '34553')?.name).toBe('TVA personnalisée');
      expect(await historical()).toEqual(historicalBefore);

      for (const next of holdBack) {
        copyFileSync(join(MIGRATIONS_DIR, next), join(dir, next));
      }
      expect(await migrate(upgrade.db, dir)).toEqual(['1165', '1166', '1180', '1181', '1182', '1189', '1320', '1593', '1596', '1601', '1604', '1606', '1607', '1621', '1622', '1637', '1641']);
      expect(await historical()).toEqual(historicalBefore);
    } finally {
      await previous?.db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('exact names of the spot-check accounts', async () => {
    const want: Record<string, string> = {
      '3421': 'Clients',
      '4411': 'Fournisseurs',
      '4455': 'Etat, TVA facturée',
      '34552': 'Etat - TVA récupérable sur les charges',
      '51111': 'Chèques en portefeuille',
      '6114': 'Variation de stocks de marchandises',
      '71321': 'Variation des stocks de produits finis',
      '1191': "Résultat net de l'exercice (créditeur)",
    };
    const got = await t.asAdmin((q) => q<{ code: string; name: string }>(`SELECT code, name FROM ledger_accounts WHERE company_id = $1 AND code = ANY($2::text[])`, [A.companyId, Object.keys(want)]));
    expect(Object.fromEntries(got.map((r) => [r.code, r.name]))).toEqual(want);
  });

  it('every account\'s parent_id is the longest existing shorter code', async () => {
    const bad = await t.asAdmin((q) =>
      q<{ code: string }>(
        `SELECT a.code FROM ledger_accounts a LEFT JOIN ledger_accounts p ON p.company_id = a.company_id AND p.id = a.parent_id
          WHERE a.company_id = $1 AND length(a.code) > 1
            AND (p.id IS NULL OR p.code <> (SELECT max(x.code) FROM ledger_accounts x
                                             WHERE x.company_id = a.company_id AND length(x.code) < length(a.code) AND left(a.code, length(x.code)) = x.code
                                               AND length(x.code) = (SELECT max(length(y.code)) FROM ledger_accounts y WHERE y.company_id = a.company_id AND length(y.code) < length(a.code) AND left(a.code, length(y.code)) = y.code)))`,
        [A.companyId],
      ),
    );
    expect(bad).toEqual([]);
  });

  it('partner_kind: customer on 3421 3423 3424 3425 3427 4421, supplier on 4411 4413 4415 4417 3411, nothing else', async () => {
    const r = await t.asAdmin((q) => q<{ code: string; partner_kind: string }>(`SELECT code, partner_kind FROM ledger_accounts WHERE company_id = $1 AND partner_kind IS NOT NULL ORDER BY code`, [A.companyId]));
    expect(r).toEqual([
      { code: '3411', partner_kind: 'supplier' },
      { code: '3421', partner_kind: 'customer' },
      { code: '3423', partner_kind: 'customer' },
      { code: '3424', partner_kind: 'customer' },
      { code: '3425', partner_kind: 'customer' },
      { code: '3427', partner_kind: 'customer' },
      { code: '4411', partner_kind: 'supplier' },
      { code: '4413', partner_kind: 'supplier' },
      { code: '4415', partner_kind: 'supplier' },
      { code: '4417', partner_kind: 'supplier' },
      { code: '4421', partner_kind: 'customer' },
    ]);
  });

  it('accounts with official sub-accounts are postable: a line is accepted on each; a poste (342) is not', async () => {
    for (const code of ['3421', '4411', '5161', '6125', '6126', '6131', '6581', '7121', '7124', '3121', '3122', '3123', '5141', '4455']) {
      expect([code, await postOn(code)]).toEqual([code, expect.any(String)]);
    }
    await expect(postOn('342')).rejects.toThrow('account_not_postable');
    await expect(postOn('34')).rejects.toThrow('account_not_postable');
    await expectLedgerCoreClean(t, as(A, 'owner'));
  });

  it('the reference tables cannot be changed or read by app_user', async () => {
    await expect(t.asAdmin(async (q) => { await q('SET LOCAL ROLE app_owner'); return q(`UPDATE cgnc_accounts SET name = 'x' WHERE code = '3421'`); })).rejects.toThrow('immutable_row');
    await expect(t.asUser(as(A, 'owner'), (q) => q('SELECT 1 FROM cgnc_accounts'))).rejects.toThrow(/permission denied/);
  });

  it('isolation: B\'s owner sees only B\'s accounts; office sees none', async () => {
    const b = await t.asUser(as(B, 'owner'), (q) => q<{ c: string }>('SELECT DISTINCT company_id::text AS c FROM ledger_accounts'));
    expect(b).toEqual([{ c: B.companyId }]);
    expect((await t.asUser(as(A, 'office'), (q) => q('SELECT 1 FROM ledger_accounts'))).length).toBe(0);
  });
});

describe('save_ledger_account', () => {
  it('owner adds 514101 under 5141 -> created, 5141 is still postable; 44551 under 4455 too', async () => {
    const id = (await save(as(A, 'owner'), null, { code: '514101', name: 'BMCE compte courant' }))[0]!.id;
    const row = await t.asAdmin((q) => q<{ parent: string; is_group: boolean; from_template: boolean; technical: boolean }>(
      `SELECT p.code AS parent, a.is_group, a.from_template, a.technical FROM ledger_accounts a JOIN ledger_accounts p ON p.id = a.parent_id WHERE a.id = $1`, [id]));
    expect(row).toEqual([{ parent: '5141', is_group: false, from_template: false, technical: false }]);
    expect(await postOn('5141')).toEqual(expect.any(String));
    await save(as(A, 'owner'), null, { code: '44551', name: 'TVA facturée 20 %' });
    expect(await postOn('4455')).toEqual(expect.any(String));
    // a line on the new sub-account works too
    const counter = await idOf(A.companyId, '7111');
    await t.asAdmin((q) => q(`SELECT app._ledger_post($1, 'OD', '2025-02-11', '2025-02-11', 'auto', 'test', gen_random_uuid(), 'post', 'x', $2::jsonb, 'refuse')`, [
      A.companyId, JSON.stringify([{ account_id: id, debit: 50 }, { account_id: counter, credit: 50 }]),
    ]));
  });

  it('a sub-account of 3421 inherits the customer rule; the audit trail records the creation', async () => {
    const id = (await save(as(A, 'owner'), null, { code: '342101', name: 'Clients export' }))[0]!.id;
    const r = await t.asAdmin((q) => q<{ partner_kind: string }>(`SELECT partner_kind FROM ledger_accounts WHERE id = $1`, [id]));
    expect(r[0]!.partner_kind).toBe('customer');
    const au = await t.asAdmin((q) => q<{ n: string }>(`SELECT count(*)::text AS n FROM audit_log WHERE company_id = $1 AND table_name = 'ledger_accounts' AND row_id = $2`, [A.companyId, id]));
    expect(au[0]!.n).toBe('1');
  });

  it('a company-made account can be renamed and deactivated; its code changes only while unused', async () => {
    const owner = as(A, 'owner');
    const id = (await save(owner, null, { code: '613190', name: 'Loyer atelier' }))[0]!.id;
    await save(owner, id, { name: 'Loyer atelier Aïn Sebaâ' });
    await save(owner, id, { code: '613191' });
    await save(owner, id, { active: false });
    const r = await t.asAdmin((q) => q<{ code: string; name: string; active: boolean }>(`SELECT code, name, active FROM ledger_accounts WHERE id = $1`, [id]));
    expect(r).toEqual([{ code: '613191', name: 'Loyer atelier Aïn Sebaâ', active: false }]);
    await save(owner, id, { active: true });
    const counter = await idOf(A.companyId, '7111');
    await t.asAdmin((q) => q(`SELECT app._ledger_post($1, 'OD', '2025-02-12', '2025-02-12', 'auto', 'test', gen_random_uuid(), 'post', 'x', $2::jsonb, 'refuse')`, [
      A.companyId, JSON.stringify([{ account_id: id, debit: 70 }, { account_id: counter, credit: 70 }]),
    ]));
    await expect(save(owner, id, { code: '613188' })).rejects.toThrow('account_in_use');
    await save(owner, id, { name: 'Loyer (renommé)' });
  });

  it('a code change on an account that has sub-accounts -> account_in_use', async () => {
    const owner = as(A, 'owner');
    const p = (await save(owner, null, { code: '61411' + '9', name: 'Etudes spéciales' }))[0]!.id;
    await save(owner, null, { code: '6141190', name: 'Sous-compte' });
    await expect(save(owner, p, { code: '614118' })).rejects.toThrow('account_in_use');
  });

  it('refusals: template row (any field) and technical row -> immutable_row; bad code -> invalid_event; no parent -> invalid_event; taken -> code_taken', async () => {
    const owner = as(A, 'owner');
    const tpl = await idOf(A.companyId, '3421');
    await expect(save(owner, tpl, { name: 'Autres clients' })).rejects.toThrow('immutable_row');
    await expect(save(owner, tpl, { active: false })).rejects.toThrow('immutable_row');
    await expect(save(owner, await idOf(A.companyId, '8900'), { name: 'Pivot' })).rejects.toThrow('immutable_row');
    await expect(save(owner, await idOf(A.companyId, '51419'), { active: false })).rejects.toThrow('immutable_row');
    await expect(save(owner, null, { code: '34A1', name: 'x' })).rejects.toThrow('invalid_event');
    await expect(save(owner, null, { code: '12345678901', name: 'x' })).rejects.toThrow('invalid_event');
    await expect(save(owner, null, { code: '9999', name: 'x' })).rejects.toThrow('invalid_event'); // no 4-digit parent
    await expect(save(owner, null, { code: '342', name: 'x' })).rejects.toThrow('code_taken'); // a poste exists already
    await expect(save(owner, null, { code: '1', name: 'x' })).rejects.toThrow('code_taken');
    await expect(save(owner, null, { code: '3421', name: 'x' })).rejects.toThrow('code_taken');
    await expect(save(owner, null, { code: '34219', name: '  ' })).rejects.toThrow('invalid_event');
    await expect(save(owner, null, { code: '34219', name: 'x', other: 1 })).rejects.toThrow('invalid_event');
    await expect(save(owner, randomUUID(), { name: 'x' })).rejects.toThrow('not_found');
  });

  it('office -> forbidden_role; another company\'s account -> not_found', async () => {
    await expect(save(as(A, 'office'), null, { code: '51410', name: 'x' })).rejects.toThrow('forbidden_role');
    const mine = (await save(as(A, 'owner'), null, { code: '613199', name: 'Autre loyer' }))[0]!.id;
    await expect(save(as(B, 'owner'), mine, { name: 'vol' })).rejects.toThrow('not_found');
  });
});
