// T6 import target price_rules (plan 2026-11-19 §3 T6, D6, Q7): the rules of one price list through the
// real routes and ops (price_list_rules.save / .delete, pricelists.manage). Invented data only.
//   - create; the same file again -> "exists" (0 changes), a third time -> already_imported
//   - another price -> "updated" (test: will_update), the rule's price replaced (A -> B -> A -> B ends on B)
//   - the op's own codes per line (table); duplicates in the file; dry run writes nothing
//   - another company's list -> 404 not_found; its article codes -> introuvable
//   - data.import without pricelists.manage -> every line forbidden_role, nothing written
//   - template -> parseUpload -> every field auto-mapped
import { randomUUID } from 'node:crypto';
import { PRICE_RULES_IMPORT_META, type ImportChunkAnswer, type ImportUploadAnswer } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, type Role, type SeededCatalog, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { suggestMapping } from '../src/imports/jobs.js';
import { parseUpload } from '../src/imports/parse.js';
import { parseDecimal } from '../src/imports/targets/price-rules.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let catA: SeededCatalog;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let listA = '';
let listB = '';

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
async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  expect(r.status, `${name}: ${JSON.stringify(r.body)}`).toBe(200);
  return r.body.data as T;
}
async function post(url: string, token: string, payload: object) {
  const res = await app.inject({ method: 'POST', url, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as ImportChunkAnswer & { code?: string } };
}

const HEAD = 'Code article;Unité;Quantité minimum;Prix fixe;Remise %;Valable du;Valable au';
const csv = (lines: string[]) => Buffer.from([HEAD, ...lines].join('\r\n') + '\r\n', 'utf8');

async function prepare(token: string, body: Buffer, options: object): Promise<{ id: string; hash: string }> {
  const id = randomUUID();
  const res = await app.inject({
    method: 'POST',
    url: `/v1/imports?id=${id}&target=price_rules&name=tarifs.csv`,
    headers: { ...bearer(token), 'content-type': 'text/csv' },
    payload: body,
  });
  expect(res.statusCode, res.body).toBe(200);
  const upload = res.json() as ImportUploadAnswer;
  expect(upload.missing).toEqual([]);
  expect(Object.keys(upload.suggested).sort()).toEqual(PRICE_RULES_IMPORT_META.fields.map((f) => f.key).sort());
  const hash = (await data<{ mappingHash: string }>('imports.set_mapping', token, { jobId: id, mapping: upload.suggested, options })).mappingHash;
  return { id, hash };
}
async function checkAll(token: string, jobId: string): Promise<ImportChunkAnswer> {
  let from = 0;
  for (;;) {
    const r = await post(`/v1/imports/${jobId}/check`, token, { fromRow: from });
    if (r.status !== 200) throw new Error(`check ${r.status} ${JSON.stringify(r.body)}`);
    if (r.body.done) return r.body;
    from = r.body.nextRow;
  }
}
async function runAll(token: string, jobId: string, hash: string): Promise<ImportChunkAnswer> {
  let from = 0;
  for (;;) {
    const r = await post(`/v1/imports/${jobId}/run`, token, { fromRow: from, mappingHash: hash });
    if (r.status !== 200) throw new Error(`run ${r.status} ${JSON.stringify(r.body)}`);
    if (r.body.done) return r.body;
    from = r.body.nextRow;
  }
}
/** Upload, check, run: the run's answer. */
async function importFile(token: string, lines: string[], options: object = { priceListId: listA }): Promise<ImportChunkAnswer> {
  const { id, hash } = await prepare(token, csv(lines), options);
  await checkAll(token, id);
  return runAll(token, id, hash);
}
async function rowsOf(token: string, jobId: string) {
  return (await data<{ rows: { line: number; status: string; code: string | null }[] }>('imports.rows', token, { jobId, limit: 200 })).rows;
}

type Rule = { id: string; itemId: string | null; unitId: string | null; minQty: string; fixedPriceCentimes: number | null; discountBp: number | null; validFrom: string | null; validTo: string | null; position: number };
const rules = async (list = listA): Promise<Rule[]> => (await data<{ rules: Rule[] }>('price_lists.get', tok(A, 'owner'), { id: list })).rules;
const ruleRows = async () => (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM price_list_rules WHERE company_id = $1', [A.companyId])))[0]!.n;
const sig = (r: Rule) => [r.itemId, r.unitId, r.minQty, r.fixedPriceCentimes, r.discountBp, r.validFrom, r.validTo];

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Grossiste Tarifs A');
  B = await seedCompany(t, 'Grossiste Tarifs B');
  catA = await seedCatalog(t, A.companyId);
  await seedCatalog(t, B.companyId);
  await t.asAdmin(async (q) => {
    const unit = (await q<{ id: string }>(`SELECT id::text AS id FROM units WHERE company_id = $1 AND code = 'piece'`, [B.companyId]))[0]!.id;
    await q(`INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'B-SEUL', 'Article de B', 'test/b.jpg', $2)`, [B.companyId, unit]);
    await q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'data.import')`, [A.companyId, A.roleIds.ventes]);
  });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  listA = (await data<{ id: string }>('price_lists.save', tok(A, 'owner'), { name: 'Gros A' })).id;
  listB = (await data<{ id: string }>('price_lists.save', tok(B, 'owner'), { name: 'Gros B' })).id;
}, 180_000);
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('decimals', () => {
  it('parseDecimal: number cells and text with one decimal mark, bounded decimals', () => {
    expect(parseDecimal(12.5, 2)).toBe(12.5);
    expect(parseDecimal('12,5', 2)).toBe(12.5);
    expect(parseDecimal('1.125', 3)).toBe(1.125);
    expect(parseDecimal('1,2345', 3)).toBeNull();
    expect(parseDecimal(0.1 + 0.2, 3)).toBe(0.3);
    expect(parseDecimal('1 000', 0)).toBe(1000);
    expect(parseDecimal('abc', 2)).toBeNull();
  });
});

describe('price rules import', () => {
  it('creates; dry run writes nothing; the same file again -> exists (0 changes), then already_imported', async () => {
    const owner = tok(A, 'owner');
    const lines = ['WOOD;;0;45,50;;;', 'SCREW;box;10;400;;2025-01-01;2099-12-31', 'SCREW;piece;;;12,5;;'];
    const before = await ruleRows();
    const { id, hash } = await prepare(owner, csv(lines), { priceListId: listA });
    expect((await checkAll(owner, id)).counts).toEqual({ ok: 3 });
    expect(await ruleRows()).toBe(before);
    expect((await runAll(owner, id, hash)).counts).toEqual({ created: 3 });
    const r1 = await rules();
    expect(r1.map(sig).sort()).toEqual(
      [
        [catA.wood, null, '0.000', 4550, null, null, null],
        [catA.screw, catA.box, '10.000', 40000, null, '2025-01-01', '2099-12-31'],
        [catA.screw, null, '0.000', null, 1250, null, null],
      ].sort(),
    );

    const again = await prepare(owner, csv(lines), { priceListId: listA });
    expect((await checkAll(owner, again.id)).counts).toEqual({ warning: 3 });
    expect((await rowsOf(owner, again.id)).map((r) => r.code)).toEqual(['exists', 'exists', 'exists']);
    expect((await runAll(owner, again.id, again.hash)).counts).toEqual({ exists: 3 });
    expect((await importFile(owner, lines)).counts).toEqual({ already_imported: 3 });
    expect(await rules()).toEqual(r1);
    expect(await ruleRows()).toBe(before + 3);
  });

  it('another price -> updated (will_update at the test); the rule replaced at the same position; A -> B -> A -> B ends on B', async () => {
    const owner = tok(A, 'owner');
    const wood = async () => (await rules()).filter((r) => r.itemId === catA.wood);
    const first = (await wood())[0]!;
    for (const [price, centimes] of [['50,00', 5000], ['45,50', 4550], ['50,00', 5000]] as const) {
      const job = await prepare(owner, csv([`WOOD;piece;0;${price};;;`]), { priceListId: listA });
      expect((await checkAll(owner, job.id)).counts).toEqual({ ok: 1 });
      const info = (await data<{ rows: { info: { code: string } | null }[] }>('imports.rows', owner, { jobId: job.id, limit: 10 })).rows[0]!.info;
      expect(info?.code).toBe('will_update');
      expect((await runAll(owner, job.id, job.hash)).counts).toEqual({ updated: 1 });
      const now = await wood();
      expect(now.length).toBe(1);
      expect(now[0]).toMatchObject({ fixedPriceCentimes: centimes, discountBp: null, position: first.position });
    }
    // the old rules stay (deleted) for the document lines that name them
    const kept = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM price_list_rules WHERE id = $1 AND deleted_at IS NOT NULL', [first.id]));
    expect(kept[0]!.n).toBe(1);
    expect((await rules()).length).toBe(3);
  });

  it("each line refused with the form's own code (table); valid lines still import (partial)", async () => {
    const owner = tok(A, 'owner');
    const cases: [string, string | null][] = [
      ['WOOD;box;;10;;;', 'no_conversion'],
      ['WOOD;;5;10;5;;', 'invalid_event'],
      ['WOOD;;6;;;;', 'invalid_event'],
      ['WOOD;;7;10;;2025-06-01;2025-01-01', 'invalid_date'],
      ['WOOD;;8;;150;;', 'invalid_input'],
      ['NOPE;;;10;;;', 'not_found_ref'],
      ['B-SEUL;;;10;;;', 'not_found_ref'],
      ['WOOD;bidon;;10;;;', 'not_found_ref'],
      ['WOOD;;1,2345;10;;;', 'invalid_value'],
      ['WOOD;;9;1,234;;;', 'invalid_value'],
      [';;;10;;;', 'required_missing'],
      ['WOOD;;20;30;;;', null],
      ['wood;piece;20;31;;;', 'duplicate_in_file'],
    ];
    const before = await ruleRows();
    const { id, hash } = await prepare(owner, csv(cases.map((c) => c[0])), { priceListId: listA });
    await checkAll(owner, id);
    expect((await rowsOf(owner, id)).map((r) => [r.line, r.code])).toEqual(cases.map((c, i) => [i + 2, c[1]]));
    expect(await ruleRows()).toBe(before);
    expect((await runAll(owner, id, hash)).counts).toEqual({ created: 1, error: 12 });
    expect(await ruleRows()).toBe(before + 1);
  });

  it("another company's list -> 404 not_found; data.import without pricelists.manage -> forbidden_role, nothing written", async () => {
    const owner = tok(A, 'owner');
    const job = await prepare(owner, csv(['WOOD;;0;1;;;']), { priceListId: listB });
    const r = await post(`/v1/imports/${job.id}/check`, owner, { fromRow: 0 });
    expect([r.status, r.body.code]).toEqual([404, 'not_found']);
    await op('imports.cancel', owner, { jobId: job.id });

    const ventes = tok(A, 'ventes');
    const before = await ruleRows();
    const v = await prepare(ventes, csv(['WOOD;;30;1;;;', 'SCREW;;30;1;;;']), { priceListId: listA });
    expect((await checkAll(ventes, v.id)).counts).toEqual({ error: 2 });
    expect((await rowsOf(ventes, v.id)).map((x) => x.code)).toEqual(['forbidden_role', 'forbidden_role']);
    expect((await runAll(ventes, v.id, v.hash)).counts).toEqual({ error: 2 });
    expect(await ruleRows()).toBe(before);
  });

  it('the template downloads, parses back and every field maps by itself', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/imports/templates/price_rules', headers: bearer(tok(A, 'owner')) });
    expect(res.statusCode).toBe(200);
    const sheet = await parseUpload(res.rawPayload, { maxRows: PRICE_RULES_IMPORT_META.maxRows });
    const m = suggestMapping(PRICE_RULES_IMPORT_META, sheet.headers);
    expect(m.missing).toEqual([]);
    expect(Object.keys(m.suggested).sort()).toEqual(PRICE_RULES_IMPORT_META.fields.map((f) => f.key).sort());
  });
});
