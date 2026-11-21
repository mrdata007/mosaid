// Pricing plans, finish (lead's decisions of 2026-11-21):
//   - the read rule of the gate (contract isPlanReadOp) equals the read list of the API tests for every
//     op a plan can lock (module ops, and chatter / notes / activities on a locked record type)
//   - a downgraded company still reads (list / get / bordereau, chatter thread) its old records; every
//     write of a locked module answers 403 plan_module_locked and changes no row; plan.legacy names the
//     modules with records; plan.status carries the tier
//   - Atelier's quote form helpers run (items.packaging, items.find_by_code, prices.for_line), and
//     prices.for_line answers the item's own price there (no price list)
//   - the MCP search skips a kind refused with plan_module_locked instead of failing
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isPlanReadOp, requiredPlanForOp } from '@erp/contract';
import { seedCatalog, seedCompany, type Role, type SeededCatalog, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import { ApiError } from '../src/errors.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { REGISTRY, INTERNAL_REGISTRY, type RegistryEntry } from '../src/registry/index.js';
import { registerReadTools, type ToolRegistrar } from '../src/mcp/tools-read.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig } from './helpers.js';
import { isRead } from './read-ops.js';

// The read-name rule of setup-ops.test.ts (a name that says "read" never needs a write).
const READ_NAME = /\.(list|get|aggregate|calendar|summary|thread|waiting|rates|faces|assignable|mine|on_hand|items|moves|suggest|remaining|margin_analysis|status|permissions|company)$/;

describe('the read rule of the plan gate', () => {
  it('equals the read list for every op a plan can lock', () => {
    const all = [...REGISTRY.values(), ...INTERNAL_REGISTRY.values()];
    const locked = new Set<string>();
    for (const e of all) {
      if (requiredPlanForOp(e.op.name, {})) locked.add(e.op.name);
      const shape = (e.op.input as { shape?: Record<string, unknown> }).shape ?? {};
      if ('recordType' in shape && requiredPlanForOp(e.op.name, { recordType: 'opportunity' })) locked.add(e.op.name);
      if ('linked' in shape && requiredPlanForOp(e.op.name, { linked: { recordType: 'project' } })) locked.add(e.op.name);
    }
    expect(locked.size).toBeGreaterThan(200);
    const wrong = [...locked].filter((n) => isPlanReadOp(n) !== (isRead(n) || READ_NAME.test(n)));
    expect(wrong).toEqual([]);
  });

  it('chatter, notes and activities on a pro record need pro (marchés records: marchés); the core form helpers need nothing', () => {
    for (const rt of ['opportunity', 'project', 'project_task', 'production_run']) {
      expect([rt, requiredPlanForOp('notes.post', { recordType: rt, recordId: randomUUID() })]).toEqual([rt, 'pro']);
      expect([rt, requiredPlanForOp('activities.plan', { recordType: rt })]).toEqual([rt, 'pro']);
    }
    expect(requiredPlanForOp('notes.post', { recordType: 'tender' })).toBe('marches');
    expect(requiredPlanForOp('notes.post', { recordType: 'quote' })).toBeNull();
    for (const n of ['items.packaging', 'items.find_by_code', 'prices.for_line']) expect([n, requiredPlanForOp(n, {})]).toEqual([n, null]);
  });
});

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let A: SeededCompany;
let cat: SeededCatalog;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const s = contexts.get(token);
  return s ? { ...s, pinVerifiedAt: new Date() } : null;
};
const tok = (co: SeededCompany, role: Role) => {
  const k = `${co.companyId}.${role}`;
  contexts.set(k, { userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId, isShop: false });
  return k;
};
const op = async (name: string, token: string, input: object = {}) => {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload: input });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
};
const data = async <T>(name: string, token: string, input: object = {}): Promise<T> => {
  const r = await op(name, token, input);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${r.body.code}`);
  return r.body.data as T;
};
const setTier = (tier: string) => t.asAdmin((q) => q('UPDATE companies SET plan_tier = $2 WHERE id = $1', [A.companyId, tier]));
const count = async (table: string) => (await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE company_id = $1`, [A.companyId])))[0]!.n;

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  app = buildServer({ db: pool, sessions, config: testConfig({ filesDir: mkdtempSync(join(tmpdir(), 'erp-plan-')) }) });
  A = await seedCompany(t, 'Formule A SARL');
  cat = await seedCatalog(t, A.companyId);
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('a downgraded company reads and exports, never writes, in a locked module', () => {
  it('marches -> atelier: reads 200, writes 403 plan_module_locked with no row written; plan.legacy and plan.status', async () => {
    await setTier('marches');
    const k = tok(A, 'owner');
    const tender = await data<{ id: string }>('tenders.create', k, { clientEventId: randomUUID(), reference: 'AO 1/2026', buyerName: 'Commune', object: 'Ancien marché', nature: 'travaux' });
    const opp = await data<{ id: string }>('opportunities.create', k, { clientEventId: randomUUID(), name: 'Ancienne piste', contactName: 'Contact', expectedRevenueCentimes: 100_00, priority: 2 });
    await data('chantiers.create', k, { clientEventId: randomUUID(), name: 'Ancien chantier', lots: ['GO'] });
    await data('notes.post', k, { recordType: 'opportunity', recordId: opp.id, body: 'avant', clientEventId: randomUUID() });

    await setTier('atelier');
    expect((await data<{ tier?: string }>('plan.status', k)).tier).toBe('atelier');
    const perms = await data<string[]>('me.permissions', k);
    for (const c of ['tenders.view', 'crm.view', 'sites.view']) expect([c, perms.includes(c)]).toEqual([c, false]);

    // reads: list / get / the tender bordereau (the PDF's data) / the chatter thread
    const reads: [string, object][] = [
      ['tenders.list', {}],
      ['tenders.get', { tenderId: tender.id }],
      ['opportunities.list', {}],
      ['opportunities.get', { opportunityId: opp.id }],
      ['chantiers.list', {}],
      ['chatter.thread', { recordType: 'opportunity', recordId: opp.id, limit: 5 }],
    ];
    for (const [name, input] of reads) {
      const r = await op(name, k, input);
      expect([name, r.status, r.body.code]).toEqual([name, 200, undefined]);
    }
    expect(((await data<{ rows: unknown[] }>('tenders.list', k)).rows).length).toBe(1);
    // export: the tender's PDF (bordereau) is still made
    const pdf = await app.inject({ method: 'POST', url: `/v1/documents/tender/${tender.id}/pdf`, headers: bearer(k) });
    expect([pdf.statusCode, pdf.body]).toEqual([200, expect.stringContaining('fileId')]);

    // writes: refused before their SQL, nothing written
    const before = { tenders: await count('tenders'), opportunities: await count('opportunities'), chantiers: await count('chantiers'), record_notes: await count('record_notes') };
    const writes: [string, object][] = [
      ['tenders.create', { clientEventId: randomUUID(), reference: 'AO 2/2026', buyerName: 'Commune', object: 'Nouveau', nature: 'travaux' }],
      ['opportunities.create', { clientEventId: randomUUID(), name: 'Nouvelle piste', contactName: 'C', expectedRevenueCentimes: 1, priority: 1 }],
      ['chantiers.create', { clientEventId: randomUUID(), name: 'Nouveau chantier', lots: ['GO'] }],
      ['notes.post', { recordType: 'opportunity', recordId: opp.id, body: 'après', clientEventId: randomUUID() }],
      ['notes.post', { recordType: 'tender', recordId: tender.id, body: 'après', clientEventId: randomUUID() }],
    ];
    for (const [name, input] of writes) {
      const r = await op(name, k, input);
      expect([name, r.status, r.body.code]).toEqual([name, 403, 'plan_module_locked']);
    }
    expect({ tenders: await count('tenders'), opportunities: await count('opportunities'), chantiers: await count('chantiers'), record_notes: await count('record_notes') }).toEqual(before);

    // the read-only entry of the web: the locked modules with records, with the owner's codes there
    const legacy = await data<{ module: string; codes: string[] }[]>('plan.legacy', k);
    // a chantier is carried by its project: both are listed
    expect(legacy.map((m) => m.module)).toEqual(['chantiers', 'crm', 'marches', 'projets']);
    expect(legacy.find((m) => m.module === 'marches')!.codes).toContain('tenders.view');

    // a quote note stays open on Atelier (core module)
    await setTier('marches');
    expect(await data('plan.legacy', k)).toEqual([]);
  });
});

describe("Atelier's quote form", () => {
  it('items.packaging, items.find_by_code and prices.for_line run on atelier; prices.for_line gives the item price, not the list', async () => {
    await setTier('marches');
    const k = tok(A, 'owner');
    await t.asAdmin((q) =>
      q('INSERT INTO item_sale_prices (company_id, item_id, price_centimes, vat_rate_bp, price_includes_vat, updated_by) VALUES ($1, $2, 1000, 2000, true, $3)', [
        A.companyId,
        cat.wood,
        A.userIds.owner,
      ]),
    );
    const list = await data<{ id: string }>('price_lists.save', k, { name: 'Liste par défaut', isDefault: true });
    await data('price_list_rules.save', k, { priceListId: list.id, itemId: cat.wood, minQty: 1, fixedPriceCentimes: 90 });
    const line = { customerId: null, lines: [{ itemId: cat.wood, qty: 1 }] };
    const pro = await data<{ lines: { priceCentimes: number; source: string }[] }>('prices.for_line', k, line);
    expect(pro.lines[0]).toMatchObject({ priceCentimes: 90, source: 'rule' });

    await setTier('atelier');
    const atelier = await data<{ lines: { priceCentimes: number; source: string; priceListId: string | null }[] }>('prices.for_line', k, line);
    expect(atelier.lines[0]).toMatchObject({ priceCentimes: 1000, source: 'item', priceListId: null });
    expect((await op('items.packaging', k, { itemId: cat.wood })).status).toBe(200);
    await t.asAdmin((q) => q(`INSERT INTO item_barcodes (company_id, item_id, code, created_by) VALUES ($1, $2, 'BOIS-0424', $3)`, [A.companyId, cat.wood, A.userIds.owner]));
    const found = await op('items.find_by_code', k, { code: 'BOIS-0424' });
    expect([found.status, (found.body.data as { itemId?: string } | undefined)?.itemId]).toEqual([200, cat.wood]);
    // price list writes stay locked
    expect((await op('price_lists.save', k, { name: 'Autre' })).body.code).toBe('plan_module_locked');
    await setTier('marches');
  });
});

describe('MCP search', () => {
  it('skips a kind refused with plan_module_locked and answers the others', async () => {
    await setTier('marches');
    const k = tok(A, 'owner');
    await data('customers.create', k, { clientEventId: randomUUID(), name: 'Client Recherche' }).catch(() => undefined);
    const tools = new Map<string, (args: unknown, extra: unknown) => Promise<unknown>>();
    const ends: string[] = [];
    const server: ToolRegistrar = {
      registerTool: ((name: string, _def: unknown, cb: (args: unknown, extra: unknown) => Promise<unknown>) => {
        tools.set(name, cb);
      }) as never,
    } as ToolRegistrar;
    // chantiers.list refused as if the plan locked it (before any SQL)
    const refused: RegistryEntry = { ...REGISTRY.get('chantiers.list')!, prepare: () => Promise.reject(new ApiError(403, 'plan_module_locked')) } as RegistryEntry;
    const registry = new Map(REGISTRY);
    registry.set('chantiers.list', refused);
    registry.set('connectors.produced_items', INTERNAL_REGISTRY.get('connectors.produced_items')!);
    registerReadTools(server, {
      pool,
      registry,
      now: () => new Date(),
      mcp: {} as never,
      host: { sessions: () => sessions, webBase: 'https://app.test' },
      audit: { begin: async () => ({ callId: randomUUID(), limited: false }), end: async (_p: unknown, _t: unknown, _c: unknown, o: { result: string }) => { ends.push(o.result); return true; } },
    } as never);
    const search = tools.get('search')!;
    const ctx = { http: { authInfo: { token: k, scopes: ['mosaid.read'], clientId: 'test', extra: {} } } };
    const r = (await search({ query: 'Client' }, ctx)) as { isError?: boolean; content: { text: string }[] };
    expect([r.isError, ends]).toEqual([undefined, ['ok']]);
    // the same search with the error code unknown to the skip list fails as a whole (the check above is real)
    const broken: RegistryEntry = { ...REGISTRY.get('chantiers.list')!, prepare: () => Promise.reject(new ApiError(400, 'invalid_input')) } as RegistryEntry;
    registry.set('chantiers.list', broken);
    const r2 = (await search({ query: 'Client' }, ctx)) as { isError?: boolean };
    expect([r2.isError, ends]).toEqual([true, ['ok', 'invalid_input']]);
  });
});
