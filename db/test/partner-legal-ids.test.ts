// 0197: RC (+ its court city) and patente on customers / suppliers; ICE / IF / RC / patente checked by one
// rule (app.legal_id_norm, app.legal_id_bounds, app.is_valid_legal_id) for partners AND the company.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
});

afterAll(async () => {
  await t.db.close();
});

const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });

async function one<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<T>(sql, params));
  return rows[0]!;
}

const create = async (type: 'customer' | 'supplier', c: UserCtx, name: string, legal: object): Promise<string> =>
  (await one<{ id: string }>(c, `SELECT app.create_${type}($1, 'test/p.jpg', $2::jsonb)::text AS id`, [name, JSON.stringify(legal)])).id;

const update = (type: 'customer' | 'supplier', c: UserCtx, id: string, fields: object): Promise<unknown> =>
  t.asUser(c, (q) => q(`SELECT app.update_${type}($1, $2::jsonb)`, [id, JSON.stringify(fields)]));

interface Row {
  ice: string | null;
  tax_id: string | null;
  trade_register: string | null;
  trade_register_city: string | null;
  professional_tax: string | null;
  legal_rev: number;
}
const row = async (table: string, id: string): Promise<Row> =>
  (await t.asAdmin((q) =>
    q<Row>(`SELECT ice, tax_id, trade_register, trade_register_city, professional_tax, legal_rev FROM ${table} WHERE id = $1`, [id]),
  ))[0]!;

const checks = (type: string, id: string) =>
  t.asAdmin((q) =>
    q<{ rev: number; status: string; snapshot: Record<string, unknown> }>(
      'SELECT subject_rev AS rev, status::text, snapshot FROM text_checks WHERE subject_type = $1 AND subject_id = $2 ORDER BY subject_rev',
      [type, id],
    ),
  );

describe('the rule (app.legal_id_norm / legal_id_bounds / is_valid_legal_id)', () => {
  it('normalises spaces (also U+00A0 / U+202F), dots, dashes; blank -> NULL', async () => {
    const r = await one<{ a: string; b: string; c: string | null; d: string }>(
      as(A, 'office'),
      `SELECT app.legal_id_norm(' 12.345-678 ') AS a, app.legal_id_norm('12' || chr(160) || '345' || chr(8239) || '678') AS b,
              app.legal_id_norm(' .- ') AS c, app.legal_id_norm('IF 12') AS d`,
    );
    expect(r).toEqual({ a: '12345678', b: '12345678', c: null, d: 'IF12' });
  });

  it('bounds: IF 6-10, RC 1-10, patente 5-12; ICE through app.is_valid_ice (15 digits, unchanged)', async () => {
    const r = await one<{ b: unknown }>(as(A, 'office'), 'SELECT app.legal_id_bounds() AS b');
    expect(r.b).toEqual({ tax_id: [6, 10], trade_register: [1, 10], professional_tax: [5, 12] });
    const cases: [string, string, boolean][] = [
      ['ice', '001234567000089', true],
      ['ice', '00123456700008', false],
      ['tax_id', '123456', true],
      ['tax_id', '12345', false],
      ['tax_id', '12345678901', false],
      ['trade_register', '7', true],
      ['trade_register', '12345678901', false],
      ['trade_register', '12A4', false],
      ['professional_tax', '1234', false],
      ['professional_tax', '123456789012', true],
      ['unknown', '123456', false],
    ];
    for (const [k, v, want] of cases) {
      const got = await one<{ ok: boolean }>(as(A, 'office'), 'SELECT app.is_valid_legal_id($1, $2) AS ok', [k, v]);
      expect([k, v, got.ok]).toEqual([k, v, want]);
    }
  });
});

describe('customers and suppliers: RC, its city, patente', () => {
  for (const type of ['customer', 'supplier'] as const) {
    const table = `${type}s`;

    it(`${type}: create stores the ids as digits; the revision-1 check snapshot holds RC, city, patente`, async () => {
      const id = await create(type, as(A, 'admin'), `Atlas ${type}`, {
        ice: '001 234 567 000 0' + (type === 'customer' ? '11' : '12'),
        tax_id: '12.345.678',
        trade_register: '45 678',
        trade_register_city: 'Casablanca',
        professional_tax: '501-234-56',
      });
      const r = await row(table, id);
      expect(r).toMatchObject({ tax_id: '12345678', trade_register: '45678', trade_register_city: 'Casablanca', professional_tax: '50123456', legal_rev: 1 });
      expect(r.ice).toMatch(/^[0-9]{15}$/);
      const cs = await checks(type, id);
      expect(cs.map((c) => [c.rev, c.status])).toEqual([[1, 'waiting']]);
      expect(Object.keys(cs[0]!.snapshot).sort()).toEqual(
        ['address', 'city', 'ice', 'is_company', 'legal_name', 'professional_tax', 'tax_id', 'trade_register', 'trade_register_city'],
      );
      expect(cs[0]!.snapshot).toMatchObject({ trade_register: '45678', trade_register_city: 'Casablanca', professional_tax: '50123456' });
    });

    it(`${type}: a change of RC / city / patente bumps the revision and opens a check; a phone change does not`, async () => {
      const id = await create(type, as(A, 'admin'), `Bois ${type}`, {});
      await update(type, as(A, 'admin'), id, { trade_register: '1234' });
      expect((await row(table, id)).legal_rev).toBe(2);
      await update(type, as(A, 'admin'), id, { trade_register_city: 'Fès' });
      expect((await row(table, id)).legal_rev).toBe(3);
      await update(type, as(A, 'admin'), id, { professional_tax: '12345678' });
      expect((await row(table, id)).legal_rev).toBe(4);
      await update(type, as(A, 'admin'), id, { trade_register: '1 234' }); // the same digits: nothing changes
      await update(type, as(A, 'admin'), id, { phone: '0522000000' });
      expect((await row(table, id)).legal_rev).toBe(4);
      expect((await checks(type, id)).map((c) => c.status)).toEqual(['superseded', 'superseded', 'superseded', 'waiting']);
      await update(type, as(A, 'admin'), id, { trade_register: null, trade_register_city: null, professional_tax: null });
      expect(await row(table, id)).toMatchObject({ trade_register: null, trade_register_city: null, professional_tax: null, legal_rev: 5 });
    });

    it(`${type}: bad values refused (ICE -> invalid_ice, the others -> invalid_event); nothing written`, async () => {
      const bad: [object, string][] = [
        [{ trade_register: 'RC 12' }, 'invalid_event'],
        [{ trade_register: '12345678901' }, 'invalid_event'],
        [{ trade_register: '.-' }, 'invalid_event'],
        [{ tax_id: 'IF-1' }, 'invalid_event'],
        [{ tax_id: '12345' }, 'invalid_event'],
        [{ professional_tax: '1234' }, 'invalid_event'],
        [{ trade_register_city: 'x'.repeat(61) }, 'invalid_event'],
        [{ ice: '12345' }, 'invalid_ice'],
        [{ ice: '001-234-567-000-08X' }, 'invalid_ice'],
      ];
      const before = await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE company_id = $1`, [A.companyId]));
      for (const [legal, code] of bad) {
        await expect(create(type, as(A, 'admin'), 'Refus', legal)).rejects.toThrow(code);
      }
      const after = await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE company_id = $1`, [A.companyId]));
      expect(after[0]!.n).toBe(before[0]!.n);
      const id = await create(type, as(A, 'admin'), `Garde ${type}`, { trade_register: '99' });
      await expect(update(type, as(A, 'admin'), id, { trade_register: 'abc' })).rejects.toThrow('invalid_event');
      expect((await row(table, id)).trade_register).toBe('99');
    });

    it(`${type}: unusual but within the bounds is accepted (the warning is the form's)`, async () => {
      const id = await create(type, as(A, 'admin'), `Inhabituel ${type}`, { tax_id: '1234567890', trade_register: '7', professional_tax: '123456789012' });
      expect(await row(table, id)).toMatchObject({ tax_id: '1234567890', trade_register: '7', professional_tax: '123456789012' });
    });

    it(`${type}: another company's partner is never updated (not_found); B reads none of A's RC`, async () => {
      const id = await create(type, as(A, 'admin'), `Privé ${type}`, { trade_register: '3333' });
      await expect(update(type, as(B, 'admin'), id, { trade_register: '4444' })).rejects.toThrow('not_found');
      expect((await row(table, id)).trade_register).toBe('3333');
      const seen = await t.asUser(as(B, 'admin'), (q) => q<{ id: string }>(`SELECT id::text FROM ${table} WHERE trade_register = '3333'`));
      expect(seen).toEqual([]);
    });
  }

  it('a role without partners.edit cannot set an RC', async () => {
    await expect(create('customer', as(A, 'worker'), 'Refus', { trade_register: '12' })).rejects.toThrow('forbidden_role');
  });

  it('an old free-text IF (before 0197) stays readable and editable: other keys still save', async () => {
    const id = await create('customer', as(A, 'admin'), 'Ancien IF', {});
    await t.asAdmin((q) => q(`UPDATE customers SET tax_id = 'IF: 12/34' WHERE id = $1`, [id]));
    await update('customer', as(A, 'admin'), id, { trade_register: '555', city: 'Rabat' });
    expect(await row('customers', id)).toMatchObject({ tax_id: 'IF: 12/34', trade_register: '555' });
  });
});

describe('company legal details: the same rule', () => {
  const legalSet = (c: UserCtx, p: object) => t.asUser(c, (q) => q('SELECT app.company_set_legal_details($1::jsonb) AS r', [JSON.stringify(p)]));
  const legal = async () =>
    (await t.asAdmin((q) =>
      q<{ ice: string; tax_id: string; trade_register: string; professional_tax: string }>(
        'SELECT ice, tax_id, trade_register, professional_tax FROM company_legal_details WHERE company_id = $1',
        [A.companyId],
      ),
    ))[0]!;

  it('dots and dashes accepted now (spaces only before), stored as digits', async () => {
    await legalSet(as(A, 'owner'), { ice: '001.234.567.000.089', tax_id: '12-345-678', trade_register: '45.678', trade_register_city: 'Casablanca', professional_tax: '501 234 56' });
    expect(await legal()).toEqual({ ice: '001234567000089', tax_id: '12345678', trade_register: '45678', professional_tax: '50123456' });
  });

  it('the bounds of 0106 are kept: refused below / above, letters refused', async () => {
    for (const [p, code] of [
      [{ tax_id: '12345' }, 'invalid_event'],
      [{ tax_id: 'IF-1234' }, 'invalid_event'],
      [{ trade_register: '12345678901', trade_register_city: 'Fès' }, 'invalid_event'],
      [{ professional_tax: '1234' }, 'invalid_event'],
      [{ ice: '12345' }, 'invalid_ice'],
    ] as [object, string][]) {
      await expect(legalSet(as(A, 'owner'), p)).rejects.toThrow(code);
    }
    // an RC without its city is still refused for the company
    await legalSet(as(B, 'owner'), { trade_register: null, trade_register_city: null });
    await expect(legalSet(as(B, 'owner'), { trade_register: '123' })).rejects.toThrow('invalid_event');
  });
});
