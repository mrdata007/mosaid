// 0197 through the API: RC (+ court city) and patente on customers.* / suppliers.*; ICE / IF / RC / patente
// refused by the contract with the code of every other field error (400 invalid_input); the Checker check
// still opens on a create; another company's partner stays out of reach; the contract's bounds equal the
// database's (app.legal_id_bounds), so the two homes of the rule cannot drift apart.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ICE_DIGITS, LEGAL_ID_COLUMNS, LEGAL_ID_KINDS, LEGAL_ID_RULES } from '@erp/contract';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role) => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};
async function call(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await call(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
type Partner = {
  id: string;
  ice: string | null;
  taxId: string | null;
  tradeRegister: string | null;
  tradeRegisterCity: string | null;
  professionalTax: string | null;
  checkStatus: string;
};

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier L');
  B = await seedInvoicing(t, 'Atelier B');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('one rule, two homes', () => {
  it('contract bounds = app.legal_id_bounds(); ICE = 15 in both', async () => {
    const r = (await t.asAdmin((q) => q<{ b: Record<string, [number, number]> }>('SELECT app.legal_id_bounds() AS b')))[0]!.b;
    const fromContract = Object.fromEntries(
      LEGAL_ID_KINDS.filter((k) => k !== 'ice').map((k) => [LEGAL_ID_COLUMNS[k], [LEGAL_ID_RULES[k].min, LEGAL_ID_RULES[k].max]]),
    );
    expect(r).toEqual(fromContract);
    expect(ICE_DIGITS).toBe(15);
    const ice = (await t.asAdmin((q) => q<{ a: boolean; b: boolean; c: boolean }>(`SELECT app.is_valid_ice('001234567890123') AS a, app.is_valid_ice(repeat('1', 14)) AS b, app.is_valid_ice(repeat('1', 15)) AS c`)))[0]!;
    expect(ice).toEqual({ a: true, b: false, c: false });
  });
});

for (const side of ['customers', 'suppliers'] as const) {
  const idKey = side === 'customers' ? 'customerId' : 'supplierId';

  describe(`${side}: RC and patente`, () => {
    it('create with RC, city, patente -> stored as digits, read back by get, Checker check waiting', async () => {
      const { id } = await data<{ id: string }>(`${side}.create`, tok(L, 'owner'), {
        name: `RC ${side}`,
        legal: { taxId: '12.345.678', tradeRegister: '45 678', tradeRegisterCity: 'Casablanca', professionalTax: '501-234-56' },
      });
      const g = await data<Partner>(`${side}.get`, tok(L, 'owner'), { [idKey]: id });
      expect(g).toMatchObject({ taxId: '12345678', tradeRegister: '45678', tradeRegisterCity: 'Casablanca', professionalTax: '50123456', checkStatus: 'waiting' });
    });

    it('update RC -> read back; the legal change opens a new check (waiting again after approval)', async () => {
      const { id } = await data<{ id: string }>(`${side}.create`, tok(L, 'owner'), { name: `Maj ${side}` });
      const type = side === 'customers' ? 'customer' : 'supplier';
      const check = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM text_checks WHERE subject_type = $1 AND subject_id = $2 AND status = 'waiting'`, [type, id])))[0]!.id;
      await data('checks.decide', tok(L, 'owner'), { checkId: check, approve: true });
      expect((await data<Partner>(`${side}.get`, tok(L, 'owner'), { [idKey]: id })).checkStatus).toBe('approved');
      await data(`${side}.update`, tok(L, 'owner'), { [idKey]: id, fields: { tradeRegister: '9876', tradeRegisterCity: 'Tanger' } });
      expect(await data<Partner>(`${side}.get`, tok(L, 'owner'), { [idKey]: id })).toMatchObject({ tradeRegister: '9876', tradeRegisterCity: 'Tanger', checkStatus: 'waiting' });
    });

    it('bad RC / IF / patente / ICE -> 400 invalid_input, the code of any other field error; nothing written', async () => {
      const other = await call(`${side}.create`, tok(L, 'owner'), { name: 'X', legal: { paymentTermsDays: -1 } });
      expect(other).toEqual({ status: 400, body: { code: 'invalid_input' } });
      for (const legal of [{ tradeRegister: 'RC 123' }, { tradeRegister: '12345678901' }, { taxId: 'IF-1' }, { professionalTax: '1234' }, { ice: '12AB' }]) {
        expect([legal, await call(`${side}.create`, tok(L, 'owner'), { name: 'Refusé', legal })]).toEqual([legal, other]);
      }
      const table = side;
      const n = (await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE company_id = $1 AND name = 'Refusé'`, [L.co.companyId])))[0]!.n;
      expect(n).toBe(0);
      const { id } = await data<{ id: string }>(`${side}.create`, tok(L, 'owner'), { name: `Garde ${side}`, legal: { tradeRegister: '11' } });
      expect(await call(`${side}.update`, tok(L, 'owner'), { [idKey]: id, fields: { tradeRegister: 'onze' } })).toEqual(other);
      expect((await data<Partner>(`${side}.get`, tok(L, 'owner'), { [idKey]: id })).tradeRegister).toBe('11');
    });

    it('unusual length within the bounds is accepted (only the form warns)', async () => {
      const { id } = await data<{ id: string }>(`${side}.create`, tok(L, 'owner'), { name: `Long ${side}`, legal: { tradeRegister: '1234567890', taxId: '1234567890' } });
      expect(await data<Partner>(`${side}.get`, tok(L, 'owner'), { [idKey]: id })).toMatchObject({ tradeRegister: '1234567890', taxId: '1234567890' });
    });

    it("another company: B never reads nor changes L's RC", async () => {
      const { id } = await data<{ id: string }>(`${side}.create`, tok(L, 'owner'), { name: `Privé ${side}`, legal: { tradeRegister: '3333' } });
      expect(await data(`${side}.get`, tok(B, 'owner'), { [idKey]: id })).toBeNull();
      const r = await call(`${side}.update`, tok(B, 'owner'), { [idKey]: id, fields: { tradeRegister: '4444' } });
      expect(r.status).toBe(404);
      expect((await data<Partner>(`${side}.get`, tok(L, 'owner'), { [idKey]: id })).tradeRegister).toBe('3333');
    });

    it('no partners.edit -> 403', async () => {
      expect(await call(`${side}.create`, tok(L, 'worker'), { name: 'Refus', legal: { tradeRegister: '12' } })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    });
  });
}
