// Pricing plans, finish (lead's decisions of 2026-11-21):
//   - every public and internal registry op has an explicit read or write classification
//   - a downgraded company still reads (list / get / bordereau, chatter thread) its old records; every
//     write of a locked module answers 403 plan_module_locked and changes no row; plan.legacy names the
//     modules with records; plan.status carries the tier
//   - Atelier's quote form helpers run (items.packaging, items.find_by_code, prices.for_line), and
//     prices.for_line answers the item's own price there (no price list)
//   - the MCP search skips a kind refused with plan_module_locked instead of failing
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isPlanReadOp, PLAN_READ_OPS, requiredPlanForOp } from '@erp/contract';
import { seedCatalog, seedCompany, seedProduction, type Role, type SeededCatalog, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveTerms, createContract, seedContractsCo } from '../../db/test/fixtures/contracts.js';
import type { DbPool } from '../src/db.js';
import { ApiError } from '../src/errors.js';
import { runBatch, type Session, type SessionResolver } from '../src/executor.js';
import { parseMasterKey } from '../src/files/crypto.js';
import { REGISTRY, INTERNAL_REGISTRY, type RegistryEntry } from '../src/registry/index.js';
import { registerReadTools, type ToolRegistrar } from '../src/mcp/tools-read.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { PLAN_WRITE_OPS } from './plan-write-ops.js';

describe('the read rule of the plan gate', () => {
  it('classifies every public and internal op exactly once and defaults to write', () => {
    expect([...PLAN_READ_OPS, ...PLAN_WRITE_OPS].sort()).toEqual([...REGISTRY.keys(), ...INTERNAL_REGISTRY.keys()].sort());
    expect(isPlanReadOp('unclassified.list')).toBe(false);
    expect(PLAN_WRITE_OPS.filter(isPlanReadOp)).toEqual([]);
  });

  it('chatter, notes and activities on a pro record need pro (marchés records: marchés); the core form helpers need nothing', () => {
    for (const rt of ['opportunity', 'project', 'project_task', 'production_run', 'product']) {
      expect([rt, requiredPlanForOp('notes.post', { recordType: rt, recordId: randomUUID() })]).toEqual([rt, 'pro']);
      expect([rt, requiredPlanForOp('activities.plan', { recordType: rt })]).toEqual([rt, 'pro']);
    }
    for (const rt of ['tender', 'guarantee', 'public_contract', 'decompte']) {
      expect([rt, requiredPlanForOp('notes.post', { recordType: rt })]).toEqual([rt, 'marches']);
    }
    expect(requiredPlanForOp('notes.post', { recordType: 'quote' })).toBeNull();
    for (const n of ['items.packaging', 'items.find_by_code', 'prices.for_line']) expect([n, requiredPlanForOp(n, {})]).toEqual([n, null]);
  });
});

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let A: SeededCompany;
let cat: SeededCatalog;
let filesDir: string;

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
const setTier = (tier: string, co = A) => t.asAdmin((q) => q('UPDATE companies SET plan_tier = $2 WHERE id = $1', [co.companyId, tier]));
const count = async (table: string) => (await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE company_id = $1`, [A.companyId])))[0]!.n;

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  filesDir = mkdtempSync(join(tmpdir(), 'erp-plan-'));
  const filesMasterKey = parseMasterKey(randomBytes(32).toString('base64'), 'test')!;
  app = buildServer({ db: pool, sessions: mirrorSessions(sessions), config: testConfig({ filesDir, filesMasterKey }) });
  A = await seedCompany(t, 'Formule A SARL');
  cat = await seedCatalog(t, A.companyId);
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(filesDir, { recursive: true, force: true });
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

describe('F2 plan gate coverage', () => {
  it('keeps linked records and documents readable and refuses their mutations by ID', async () => {
    await setTier('pro');
    const k = tok(A, 'owner');
    const { product } = await seedProduction(t, A.companyId);
    const record = { recordType: 'product', recordId: product };
    const post = { ...record, body: 'Note de fabrication' };
    const note = await data<{ id: string }>('notes.post', k, { ...post, clientEventId: randomUUID() });
    const types = await data<{ id: string }[]>('activity_types.list', k);
    const activity = await data<{ id: string }>('activities.plan', k, {
      ...record, activityTypeId: types[0]!.id, summary: 'Vérifier le produit',
      dueDate: '2026-12-01', assignedUserId: A.userIds.owner, clientEventId: randomUUID(),
    });
    const { id: folderId } = await data<{ id: string }>('drive_folders.save', k, { clientEventId: randomUUID(), name: 'Fabrication' });
    const fileId = randomUUID();
    const up = await app.inject({
      method: 'POST', url: `/v1/files?id=${fileId}&kind=drive`,
      headers: { ...bearer(k), 'content-type': 'application/octet-stream' },
      payload: Buffer.from('%PDF-1.4\n%%EOF\n'),
    });
    expect(up.statusCode, up.body).toBe(200);
    const { id } = await data<{ id: string }>('drive_documents.create', k, {
      clientEventId: randomUUID(), folderId, fileId, name: 'Fiche.pdf', linked: record,
    });
    const before = await data('drive_documents.get', k, { id });

    await setTier('atelier');
    const writes: [string, object][] = [
      ['notes.post', { ...post, clientEventId: randomUUID() }],
      ['notes.delete', { noteId: note.id }],
      ['activities.done', { activityId: activity.id }],
      ['activities.cancel', { activityId: activity.id }],
      ['activities.reschedule', { activityId: activity.id, summary: 'Autre' }],
      ['drive_documents.rename', { id, name: 'Autre.pdf' }],
      ['drive_documents.unlink', { id }],
      ['drive_documents.lock', { id, locked: true }],
      ['drive_documents.trash', { id }],
      ['drive_versions.restore', { documentId: id, versionNo: 1, clientEventId: randomUUID() }],
    ];
    for (const [name, input] of writes) {
      expect(await op(name, k, input), name).toEqual({ status: 403, body: { code: 'plan_module_locked' } });
    }
    const thread = await data<{ items: { id: string }[] }>('chatter.thread', k, record);
    expect(thread.items.map((item) => item.id)).toContain(note.id);
    const activities = await data<{ id: string }[]>('activities.for_record', k, record);
    expect(activities.map((item) => item.id)).toContain(activity.id);
    expect(await data('drive_documents.get', k, { id })).toEqual(before);

    await setTier('pro');
    await data('activities.done', k, { activityId: activity.id });
    await data('notes.delete', k, { noteId: note.id });
    await data('drive_documents.rename', k, { id, name: 'Fabrication.pdf' });
  });

  it('gates notes linked to a public contract or décompte after a downgrade to Pro', async () => {
    const c = await seedContractsCo(t, 'Marchés et décomptes');
    await setTier('marches', c.co);
    const k = tok(c.co, 'owner');
    const contract = await createContract(t, c);
    await approveTerms(t, c, contract);
    const { id: decompte } = await data<{ id: string }>('decomptes.create', k, {
      clientEventId: randomUUID(), contractId: contract, periodTo: '2026-02-28',
    });
    const notes = [];
    for (const [type, id] of [['public_contract', contract], ['decompte', decompte]]) {
      // These two subjects are supported by database chatter but excluded from the public input enum.
      notes.push(await c.val<string>(c.as('owner'), 'SELECT app.post_note($1, $2, $3, $4)::text AS v',
        [type, id, 'Note de suivi', randomUUID()]));
    }

    await setTier('pro', c.co);
    for (const noteId of notes) {
      expect(await op('notes.delete', k, { noteId })).toEqual({ status: 403, body: { code: 'plan_module_locked' } });
    }
    expect(await data('contracts.get', k, { contractId: contract })).toMatchObject({ id: contract });
    expect(await data('decomptes.get', k, { decompteId: decompte })).toMatchObject({ id: decompte });

    await setTier('marches', c.co);
    for (const noteId of notes) await data('notes.delete', k, { noteId });
  });

  it('executes a locked batch read in READ ONLY mode and refuses a locked write', async () => {
    await setTier('atelier');
    const k = tok(A, 'owner');
    const tenderRead = REGISTRY.get('tenders.list')!;
    let mode: string | undefined;
    const read: RegistryEntry = {
      ...tenderRead,
      async prepare(input, { conn }) {
        const rows = await conn.query<{ mode: string }>("SELECT current_setting('transaction_read_only') AS mode");
        mode = rows[0]?.mode;
        return tenderRead.params(input);
      },
    };
    const write = REGISTRY.get('opportunities.create')!;
    const coreWrite = REGISTRY.get('drive_folders.save')!;
    const result = await runBatch({ pool, sessions, now: () => new Date() }, k,
      { name: 'imports.run', stepUp: false, shop: false }, {}, async (tx) => {
        await tx.run(read, {});
        const refused = await tx.attempt(() => tx.run(write, {
          clientEventId: randomUUID(), name: 'Piste', contactName: 'Contact', expectedRevenueCentimes: 0, priority: 1,
        }));
        await tx.run(coreWrite, { clientEventId: randomUUID(), name: 'Dossier du lot' });
        return refused;
      }, { commit: true, allowEntry: (entry) => [read, write, coreWrite].includes(entry) });
    expect(mode).toBe('on');
    expect(result).toEqual({ ok: false, status: 403, code: 'plan_module_locked' });
  });

  it('keeps plan decisions and the legacy modules scoped to the signed-in company', async () => {
    const b = await seedCompany(t, 'Formule B SARL');
    const aOwner = tok(A, 'owner');
    const bOwner = tok(b, 'owner');
    await setTier('marches');
    await data('tenders.create', aOwner, { clientEventId: randomUUID(), reference: 'AO A', buyerName: 'Commune', object: 'Marché A', nature: 'travaux' });
    await setTier('atelier');
    await setTier('atelier', b);
    expect(await data('plan.legacy', bOwner)).toEqual([]);
    await setTier('marches', b);
    const input = { clientEventId: randomUUID(), reference: 'AO B', buyerName: 'Commune', object: 'Marché B', nature: 'travaux' };
    expect((await op('tenders.create', aOwner, input)).body.code).toBe('plan_module_locked');
    const tender = await data<{ id: string }>('tenders.create', bOwner, input);

    const legacy = async (token: string) => (await data<{ module: string }[]>('plan.legacy', token)).map(({ module }) => module);
    expect(await legacy(aOwner)).toContain('marches');
    expect(await legacy(bOwner)).toEqual([]);
    await setTier('atelier', b);
    expect(await legacy(bOwner)).toEqual(['marches']);
    expect(await data('tenders.get', bOwner, { tenderId: tender.id })).toMatchObject({ id: tender.id });
    await setTier('marches');
    expect(await legacy(aOwner)).toEqual([]);
    expect(await legacy(bOwner)).toEqual(['marches']);
    await t.asAdmin((q) => q("UPDATE companies SET plan_state = 'locked' WHERE id = $1", [A.companyId]));
    expect((await op('plan.legacy', aOwner)).body.code).toBe('account_blocked');
    expect(await legacy(bOwner)).toEqual(['marches']);
    await t.asAdmin((q) => q("UPDATE companies SET plan_state = 'active' WHERE id = $1", [A.companyId]));
    expect((await op('tenders.create', bOwner, { ...input, reference: 'AO B2', clientEventId: randomUUID() })).body.code).toBe('plan_module_locked');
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
    await data('price_list_rules.save', k, { priceListId: list.id, itemId: cat.wood, minQty: 1, fixedPriceCentimes: 1500 });
    const line = { customerId: null, lines: [{ itemId: cat.wood, qty: 1 }] };
    const pro = await data<{ lines: { priceCentimes: number; source: string }[] }>('prices.for_line', k, line);
    expect(pro.lines[0]).toMatchObject({ priceCentimes: 1500, source: 'rule' });

    await setTier('atelier');
    const atelier = await data<{ lines: { priceCentimes: number; source: string; priceListId: string | null }[] }>('prices.for_line', k, line);
    expect(atelier.lines[0]).toMatchObject({ priceCentimes: 1000, source: 'item', priceListId: null });
    expect(await data('prices.for_line', k, { ...line, pricesIncludeVat: false }))
      .toMatchObject({ lines: [{ priceCentimes: 833, source: 'item', priceListId: null }] });
    const { id: customerId } = await data<{ id: string }>('customers.create', k, { name: 'Client atelier' });
    const seller = tok(A, 'ventes');
    const baseLine = { itemId: cat.wood, qty: 1, vatRateBp: 2000 };
    const { id: quoteId } = await data<{ id: string }>('quotes.create', seller, { customerId, lines: [baseLine] });
    expect(await data('quotes.get', seller, { quoteId })).toMatchObject({ lines: [{ priceSource: 'catalog', unitPriceCentimes: 1000, priceRuleId: null }] });
    expect((await op('quotes.update', seller, { quoteId, lines: [{ ...baseLine, unitPriceCentimes: 900 }] })).body.code).toBe('discount_over_limit');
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
