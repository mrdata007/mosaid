// 1589 (Ali decision #2 / S4): company.set_prices_include_vat permission, isolation, existing document
// preservation, and explicit proof that the op is NOT auto-exposed to Mosaid IA / MCP tools.
// Note: app.set_company_prices_include_vat (0028) guards on company.edit (same as company.set_lock_confirmed_orders),
// not is_owner; non-owner roles without company.edit are denied with 403 forbidden_role.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { erpSales, permitsSalesOp, type SalesTool } from '../src/agent/tools/erp/catalogue.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { DRAFT_TOOL_OPS, MCP_INTERNAL_OPS, READ_TOOL_OPS, TOOL_OPS } from '../src/mcp/tools.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { VOICE_TOOLS } from '../src/voice-chat/tools.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';

const OP = 'company.set_prices_include_vat';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let customerA: string;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: SeededCompany, role: Role) => {
  const k = `${c.companyId}.${role}`;
  contexts.set(k, { userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId, isShop: false });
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

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier Prix A');
  B = await seedCompany(t, 'Atelier Prix B');
  ({ customer: customerA } = await seedPartners(t, A));
  pool = poolFor(t);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 120_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('company.set_prices_include_vat (1589)', () => {
  it('denies non-owner roles without company.edit, validates input, isolates companies, and leaves existing quotes untouched', async () => {
    const modeOf = async (c: SeededCompany, role: Role = 'worker') =>
      (await data<{ pricesIncludeVat: boolean }>('me.company', tok(c, role))).pricesIncludeVat;

    // Seeded companies start TTC (true).
    expect(await modeOf(A)).toBe(true);
    expect(await modeOf(B)).toBe(true);

    // Non-owner roles without company.edit are denied (403 forbidden_role) with no state change.
    for (const denied of ['ventes', 'worker', 'finance'] as const) {
      expect(await call(OP, tok(A, denied), { on: false }), denied).toEqual({
        status: 403,
        body: { code: 'forbidden_role' },
      });
    }
    expect(await modeOf(A)).toBe(true);

    // Invalid input is rejected before reaching the database.
    expect(await call(OP, tok(A, 'owner'), { on: 'no' })).toMatchObject({
      status: 400,
      body: { code: 'invalid_input' },
    });

    // Create a quote while company A is TTC.
    const { id: quoteId } = await data<{ id: string }>('quotes.create', tok(A, 'ventes'), {
      customerId: customerA,
      lines: [{ description: 'Pose', qty: 1, unitPriceCentimes: 12000, vatRateBp: 2000 }],
    });

    // Owner (company.edit) flips A to HT; B stays TTC; existing quote keeps TTC.
    expect(await call(OP, tok(A, 'owner'), { on: false })).toEqual({ status: 200, body: { data: { ok: true } } });
    expect(await modeOf(A)).toBe(false);
    expect(await modeOf(B)).toBe(true);
    const quote = await data<{ pricesIncludeVat: boolean }>('quotes.get', tok(A, 'ventes'), { quoteId });
    expect(quote.pricesIncludeVat).toBe(true);

    // Owner flips back to TTC.
    expect(await call(OP, tok(A, 'owner'), { on: true })).toEqual({ status: 200, body: { data: { ok: true } } });
    expect(await modeOf(A)).toBe(true);
  });

  it('is NOT auto-exposed to Mosaid IA or MCP tools', () => {
    const mcpOps = new Set<string>([
      ...Object.values(TOOL_OPS).flat(),
      ...Object.values(READ_TOOL_OPS).flat(),
      ...Object.values(DRAFT_TOOL_OPS).flat(),
      ...MCP_INTERNAL_OPS,
      ...VOICE_TOOLS.flatMap((name) => [...READ_TOOL_OPS[name]]),
    ]);
    expect(mcpOps.has(OP)).toBe(false);

    const entry = REGISTRY.get(OP)!;
    expect(entry).toBeDefined();
    for (const tool of Object.keys(erpSales) as SalesTool[]) {
      const spec = erpSales[tool];
      expect((spec.reads as readonly string[]).includes(OP), `${tool}.reads`).toBe(false);
      expect('write' in spec ? spec.write : null, `${tool}.write`).not.toBe(OP);
      expect(permitsSalesOp(tool, 'propose', entry), `${tool}:propose`).toBe(false);
      expect(permitsSalesOp(tool, 'commit', entry), `${tool}:commit`).toBe(false);
    }
  });
});
