// Round 3 of the import engine (plan 2026-11-19 D4): the target hooks, with TEST-ONLY targets
// (fixtures/import-test-target.ts testHooksTarget) and the real customers.* ops.
//   - chained steps (an input built from the line's earlier outputs), ALL warnings kept (check, run,
//     notice lines, rows, report), the info note of an ok line, the "updated" outcome
//   - beforeLines: written once before the lines, idempotent across chunks, nothing kept by the test
//   - whole-file mode (fileSteps + fileKey): one write and one key per file; the same file again -> 0
//   - afterRun: refuses -> the whole file rolled back, back to checked, issue on the first line
//   - prepare: records rewritten knowing the whole file
//   - partners.index: partners.view, company wall, folded names
// Invented companies and values only.
import { randomUUID } from 'node:crypto';
import { fold, type ImportChunkAnswer } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { lineMessages } from '../src/imports/routes.js';
import { buildServer } from '../src/server.js';
import { testHooksTarget } from './fixtures/import-test-target.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
const existing = new Map<string, string>();
const refuse = { on: false };

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: SeededCompany, role: Role = 'owner') => {
  const k = `${c.companyId}.${role}`;
  contexts.set(k, { userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId, isShop: false });
  return k;
};
const csv = (lines: string[]) => Buffer.from(['Nom;Ville', ...lines].join('\r\n') + '\r\n', 'utf8');

async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function post(url: string, token: string, payload: object) {
  const res = await app.inject({ method: 'POST', url, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as ImportChunkAnswer & { code?: string } };
}
/** Upload + map (Nom, Ville) -> job id and hash. */
async function job(token: string, target: string, lines: string[]): Promise<{ id: string; hash: string }> {
  const id = randomUUID();
  const up = await app.inject({ method: 'POST', url: `/v1/imports?id=${id}&target=${target}&name=f.csv`, headers: { ...bearer(token), 'content-type': 'text/csv' }, payload: csv(lines) });
  expect(up.statusCode, up.body).toBe(200);
  const m = await op('imports.set_mapping', token, { jobId: id, mapping: { name: 0, city: 1 }, options: {} });
  return { id, hash: (m.body.data as { mappingHash: string }).mappingHash };
}
async function drive(token: string, id: string, phase: 'check' | 'run', hash: string): Promise<ImportChunkAnswer> {
  let from = 0;
  for (;;) {
    const r = await post(`/v1/imports/${id}/${phase}`, token, phase === 'run' ? { fromRow: from, mappingHash: hash } : { fromRow: from });
    if (r.status !== 200) throw new Error(`${phase} ${r.status} ${JSON.stringify(r.body)}`);
    if (r.body.done || r.body.nextRow === from) return r.body;
    from = r.body.nextRow;
  }
}
type Row = { line: number; status: string; code: string | null; warnings: { code: string }[]; info: { code: string } | null };
const rowsOf = async (token: string, id: string) => ((await op('imports.rows', token, { jobId: id, limit: 200 })).body.data as { rows: Row[] }).rows;
const named = async (company: string, like: string) =>
  (await t.asAdmin((q) => q<{ name: string; city: string | null }>(`SELECT name, city FROM customers WHERE company_id = $1 AND name LIKE $2 ORDER BY name`, [company, like])));

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t, 4);
  app = buildServer({
    db: pool,
    config: testConfig(),
    sessions: mirrorSessions(sessions),
    importTargets: new Map([
      ['h_line', testHooksTarget('h_line', { chained: true, existing })],
      ['h_before', testHooksTarget('h_before', { before: true })],
      ['h_whole', testHooksTarget('h_whole', { whole: true, partial: false })],
      ['h_after', testHooksTarget('h_after', { partial: false, refuse })],
      ['h_prep', testHooksTarget('h_prep', { prepare: true })],
    ]),
  });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('line hooks', () => {
  it('chained steps, every warning (notice lines too), info notes, the updated outcome; rows and report show them', async () => {
    const C = await seedCompany(t, 'Crochets Lignes');
    const o = tok(C);
    const hand = (await op('customers.create', o, { name: 'Avert Existant', legal: {} })).body.data as { id: string };
    existing.set(`name:${fold('Avert Existant')}`, hand.id);
    const { id, hash } = await job(o, 'h_line', ['Chaîne Un;Fès', 'Avert Deux;', 'Info Trois;', 'Maj Quatre;', 'Avert Existant;']);
    const checked = await drive(o, id, 'check', hash);
    expect(checked.counts).toEqual({ ok: 3, warning: 2 });
    const c = await rowsOf(o, id);
    expect(c.map((r) => [r.status, r.code, r.warnings.map((w) => w.code), r.info?.code ?? null])).toEqual([
      ['ok', null, [], null],
      ['warning', 'ice_padded', ['ice_padded', 'phone_padded'], null],
      ['ok', null, [], 'stock_value'],
      ['ok', null, [], 'will_update'],
      ['warning', 'exists', ['ice_padded', 'phone_padded'], null],
    ]);
    expect(await named(C.companyId, 'Chaîne%')).toEqual([]);
    const ran = await drive(o, id, 'run', hash);
    expect(ran.counts).toEqual({ created: 3, updated: 1, exists: 1 });
    const r = await rowsOf(o, id);
    expect(r.map((x) => [x.status, x.warnings.length, x.info?.code ?? null])).toEqual([
      ['created', 0, null],
      ['created', 2, null],
      ['created', 0, 'stock_value'],
      ['updated', 0, null],
      ['exists', 2, null],
    ]);
    // chained: the update ran on the id the create returned
    expect(await named(C.companyId, 'Chaîne%')).toEqual([{ name: 'Chaîne Un', city: 'Fès' }]);
    expect(await named(C.companyId, 'Avert Deux')).toEqual([{ name: 'Avert Deux', city: 'Chaîne' }]);
    // BUG-3: the refused-lines file holds refused lines only: warned (imported) lines are not in it
    const rep = await app.inject({ method: 'GET', url: `/v1/imports/${id}/report`, headers: bearer(o) });
    const xml = rep.rawPayload.toString('utf8');
    expect(xml).not.toContain('zéros de tête remis');
    expect(xml).not.toContain('Avert Deux');
  });

  it('lineMessages: error or first warning, then the others, "a ; b"', () => {
    expect(lineMessages({ code: 'ice_padded', params: { field: 'ICE' }, warnings: [{ code: 'ice_padded', params: { field: 'ICE' } }, { code: 'phone_padded' }] })).toBe(
      'ICE : zéros de tête remis, vérifiez ; Valeur : le 0 du début a été remis',
    );
    expect(lineMessages({ code: null, params: null, warnings: [] })).toBe('');
  });
});

describe('file hooks', () => {
  it('beforeLines: written once before the lines (across chunks), nothing kept by the test', async () => {
    const C = await seedCompany(t, 'Crochets Avant');
    const o = tok(C);
    const lines = Array.from({ length: 150 }, (_, i) => `Avant ${i + 1};`);
    const { id, hash } = await job(o, 'h_before', lines);
    expect((await drive(o, id, 'check', hash)).counts).toEqual({ ok: 150 });
    expect(await named(C.companyId, 'Pré-ligne')).toEqual([]);
    expect((await drive(o, id, 'run', hash)).counts).toEqual({ created: 150 });
    expect((await named(C.companyId, 'Pré-ligne')).length).toBe(1);
    expect((await named(C.companyId, 'Avant %')).length).toBe(150);
  });

  it('whole-file mode: one write and one key per file; the same file again -> already imported, nothing written', async () => {
    const C = await seedCompany(t, 'Crochets Fichier');
    const o = tok(C);
    const file = ['Bord Un;', 'Bord Deux;', 'Bord Trois;'];
    const a = await job(o, 'h_whole', file);
    expect((await drive(o, a.id, 'check', a.hash)).counts).toEqual({ ok: 3 });
    expect(await named(C.companyId, 'Fichier%')).toEqual([]);
    expect((await drive(o, a.id, 'run', a.hash)).counts).toEqual({ created: 3 });
    expect((await named(C.companyId, 'Fichier%')).map((x) => x.name)).toEqual(['Fichier 3 lignes']);
    expect(await named(C.companyId, 'Bord%')).toEqual([]);
    const b = await job(o, 'h_whole', file);
    const again = await drive(o, b.id, 'check', b.hash);
    expect(again.counts).toEqual({ warning: 3 });
    expect((await rowsOf(o, b.id)).map((r) => r.code)).toEqual(['already_imported', 'already_imported', 'already_imported']);
    expect((await drive(o, b.id, 'run', b.hash)).counts).toEqual({ already_imported: 3 });
    expect((await named(C.companyId, 'Fichier%')).length).toBe(1);
  });

  it('afterRun refuses at run: the whole file rolled back, back to checked, the issue on the first line', async () => {
    const C = await seedCompany(t, 'Crochets Après');
    const o = tok(C);
    refuse.on = false;
    const { id, hash } = await job(o, 'h_after', ['Après Un;', 'Après Deux;']);
    expect((await drive(o, id, 'check', hash)).counts).toEqual({ ok: 2 });
    refuse.on = true;
    try {
      const r = await post(`/v1/imports/${id}/run`, o, { fromRow: 0, mappingHash: hash });
      expect(r.body).toMatchObject({ status: 'checked', done: false, counts: { error: 1, warning: 1 } });
      expect(await named(C.companyId, 'Après%')).toEqual([]);
      expect((await rowsOf(o, id)).map((x) => [x.status, x.code])).toEqual([
        ['error', 'totals_mismatch'],
        ['warning', 'blocked_by_other_line'],
      ]);
      // and the test shows it too
      expect((await drive(o, id, 'check', hash)).counts).toEqual({ error: 1, warning: 1 });
    } finally {
      refuse.on = false;
    }
  });

  it('prepare: records rewritten knowing the whole file', async () => {
    const C = await seedCompany(t, 'Crochets Prépare');
    const o = tok(C);
    const { id, hash } = await job(o, 'h_prep', ['Double Nom;', 'Double Nom;', 'Seul Nom;']);
    expect((await drive(o, id, 'check', hash)).counts).toEqual({ ok: 3 });
    expect((await drive(o, id, 'run', hash)).counts).toEqual({ created: 3 });
    expect((await named(C.companyId, '% Nom%')).map((x) => x.name)).toEqual(['Double Nom (ligne 2)', 'Double Nom (ligne 3)', 'Seul Nom']);
  });
});

describe('partners.index', () => {
  it('partners.view; the company only; folded names; customers or suppliers', async () => {
    const A = await seedCompany(t, 'Index A');
    const B = await seedCompany(t, 'Index B');
    await op('customers.create', tok(A), { name: 'Élan Café', legal: { ice: '001234567000089' } });
    await op('customers.create', tok(B), { name: 'Autre Société', legal: {} });
    await op('suppliers.create', tok(A), { name: 'Fourni Un', legal: {} });
    const list = (await op('partners.index', tok(A), { kind: 'customers' })).body.data as { id: string; name: string; folded: string; ice: string | null; active: boolean }[];
    expect(list.find((p) => p.name === 'Élan Café')).toMatchObject({ folded: 'elan cafe', ice: '001234567000089', active: true });
    expect(list.some((p) => p.name === 'Autre Société')).toBe(false);
    expect(((await op('partners.index', tok(A), { kind: 'suppliers' })).body.data as { name: string }[]).map((p) => p.name)).toContain('Fourni Un');
    expect((await op('partners.index', tok(A, 'worker'), { kind: 'customers' })).body).toEqual({ code: 'forbidden_role' });
    expect((await op('partners.index', tok(A), { kind: 'everyone' })).status).toBe(400);
  });
});
