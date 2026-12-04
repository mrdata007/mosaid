// T7 import target tender_lines (plan 2026-11-19 §3 T7; construction pack — its pack_off cases are in
// construction-pack.test.ts): a bordereau file into one tender (+ lot) through the real routes and
// tender_lines.import (tenders.manage). All or nothing. Invented tenders and prices only.
//   - sections and price lines appended in file order, in the lot; rates "20", "20 %", 0.2
//   - whole-file mode: ONE tender_lines.import call, key tender:<id>|sha256(lines)
//   - the same bordereau again -> already imported ("déjà importé"), nothing appended; a different
//     bordereau repeating a line -> imported whole; identical lines inside a file allowed
//   - one bad line (a bad quantity; the op's invalid_rate on every line) -> nothing written
//   - another company's tender -> 404 not_found; its lot -> not_found on the lines
//   - data.import without tenders.manage -> forbidden_role
//   - template -> parseUpload -> every field auto-mapped
import { randomUUID } from 'node:crypto';
import { TENDER_LINES_IMPORT_META, type ImportChunkAnswer, type ImportUploadAnswer } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { suggestMapping } from '../src/imports/jobs.js';
import { parseUpload } from '../src/imports/parse.js';
import { parseRateBp } from '../src/imports/targets/tender-lines.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let C: InvoicingCo;
let Z: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let tender = '';
let lot = '';
let tenderZ = '';
let lotZ = '';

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

const HEAD = 'N° prix;Désignation;Unité;Quantité;Prix unitaire HT;TVA %';
const csv = (lines: string[]) => Buffer.from([HEAD, ...lines].join('\r\n') + '\r\n', 'utf8');

async function prepare(token: string, body: Buffer, options: object): Promise<{ id: string; hash: string }> {
  const id = randomUUID();
  const res = await app.inject({
    method: 'POST',
    url: `/v1/imports?id=${id}&target=tender_lines&name=bordereau.csv`,
    headers: { ...bearer(token), 'content-type': 'text/csv' },
    payload: body,
  });
  expect(res.statusCode, res.body).toBe(200);
  const upload = res.json() as ImportUploadAnswer;
  expect(upload.missing).toEqual([]);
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
const run = (token: string, jobId: string, hash: string) => post(`/v1/imports/${jobId}/run`, token, { fromRow: 0, mappingHash: hash });
async function rowsOf(token: string, jobId: string) {
  return (await data<{ rows: { line: number; status: string; code: string | null }[] }>('imports.rows', token, { jobId, limit: 200 })).rows;
}
const lineCount = async (id = tender) => (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM tender_price_lines WHERE tender_id = $1', [id])))[0]!.n;

async function newTender(c: InvoicingCo, reference: string): Promise<{ tender: string; lot: string }> {
  const owner = tok(c, 'owner');
  const id = (
    await data<{ id: string }>('tenders.create', owner, { clientEventId: randomUUID(), reference, buyerName: 'Commune Test', object: 'Voirie et assainissement', nature: 'travaux' })
  ).id;
  const l = (await data<{ id: string }>('tender_lots.save', owner, { tenderId: id, lotNo: 1, object: 'Terrassements' })).id;
  return { tender: id, lot: l };
}

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'BTP Bordereau C');
  Z = await seedInvoicing(t, 'BTP Bordereau Z');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  ({ tender, lot } = await newTender(C, 'AO 01/2031'));
  ({ tender: tenderZ, lot: lotZ } = await newTender(Z, 'AO 02/2031'));
  // the checker reads tenders (tenders.view) but may not change them; give it data.import
  await t.asAdmin((q) => q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'data.import')`, [C.co.companyId, C.co.roleIds.checker]));
}, 180_000);
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('rates', () => {
  it('parseRateBp: "20", "20 %", "5,5", 20, a percent cell 0.2; out of range refused', () => {
    expect(parseRateBp('20')).toBe(2000);
    expect(parseRateBp('20 %')).toBe(2000);
    expect(parseRateBp('5,5')).toBe(550);
    expect(parseRateBp(20)).toBe(2000);
    expect(parseRateBp(0.2)).toBe(2000);
    expect(parseRateBp(0)).toBe(0);
    expect(parseRateBp('120')).toBeNull();
    expect(parseRateBp('vingt')).toBeNull();
  });
});

describe('bordereau import', () => {
  it('appends sections and price lines in order into the lot; the same bordereau again -> nothing appended', async () => {
    const owner = tok(C, 'owner');
    const file = csv([';TERRASSEMENTS;;;;', '1.1;Fouilles en pleine masse;m3;120;85,00;20', '1.2;Remblais compactés;m3;80,5;40;20 %', '1.3;Évacuation des déblais;forfait;;;']);
    const { id, hash } = await prepare(owner, file, { tenderId: tender, lotId: lot });
    expect((await checkAll(owner, id)).counts).toEqual({ ok: 4 });
    expect(await lineCount()).toBe(0); // dry run
    const r = await run(owner, id, hash);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ done: true, counts: { created: 4 } });
    // one key for the whole file, pointing at the tender
    const refs = await t.asAdmin((q) => q<{ external_ref: string; target_id: string }>(`SELECT external_ref, target_id::text FROM import_refs WHERE company_id = $1 AND entity = 'tender_lines'`, [C.co.companyId]));
    expect(refs.length).toBe(1);
    expect(refs[0]!.external_ref).toMatch(new RegExp(`^tender:${tender}\\|[0-9a-f]{64}$`));
    expect(refs[0]!.target_id).toBe(tender);
    const list = await data<{ lines: { lotId: string | null; kind: string; priceNo: string | null; designation: string; unit: string | null; quantity: string | null; unitPriceCentimes: number | null; vatRateBp: number | null; htCentimes: number | null }[] }>(
      'tender_lines.list',
      owner,
      { tenderId: tender },
    );
    expect(list.lines.map((l) => [l.lotId, l.kind, l.priceNo, l.designation, l.unit, l.quantity, l.unitPriceCentimes, l.vatRateBp, l.htCentimes])).toEqual([
      [lot, 'section', null, 'TERRASSEMENTS', null, null, null, null, null],
      [lot, 'prix', '1.1', 'Fouilles en pleine masse', 'm3', '120.000', 8500, 2000, 1_020_000],
      [lot, 'prix', '1.2', 'Remblais compactés', 'm3', '80.500', 4000, 2000, 322_000],
      [lot, 'prix', '1.3', 'Évacuation des déblais', 'forfait', null, null, null, null],
    ]);

    const again = await prepare(owner, file, { tenderId: tender, lotId: lot });
    expect((await checkAll(owner, again.id)).counts).toEqual({ warning: 4 });
    expect((await rowsOf(owner, again.id)).map((x) => x.code)).toEqual(['already_imported', 'already_imported', 'already_imported', 'already_imported']);
    expect((await run(owner, again.id, again.hash)).body).toMatchObject({ done: true, counts: { already_imported: 4 } });
    expect(await lineCount()).toBe(4);
  });

  it('one unreadable line -> the whole file blocked, nothing written; the op refusing the file -> its code on every line', async () => {
    const owner = tok(C, 'owner');
    const before = await lineCount();
    const file = csv(['2.1;Béton de propreté;m3;10;900;20', '2.3;Coffrage;m2;-4;50;20', '2.5;;m2;1;1;20', '2.6;Acier;kg;100;15;20']);
    const { id, hash } = await prepare(owner, file, { tenderId: tender, lotId: lot });
    await checkAll(owner, id);
    expect((await rowsOf(owner, id)).map((x) => [x.line, x.status, x.code])).toEqual([
      [2, 'ok', null],
      [3, 'error', 'invalid_value'],
      [4, 'error', 'required_missing'],
      [5, 'ok', null],
    ]);
    const r = await run(owner, id, hash);
    expect([r.status, r.body.code]).toEqual([409, 'invalid_transition']);
    expect(await lineCount()).toBe(before);
    await op('imports.cancel', owner, { jobId: id });

    // 12 % is not a rate of the company (0217 seeds 20/14/10/7/0): the ONE call is refused, its code on every line
    const bad = await prepare(owner, csv(['2.1;Béton de propreté;m3;10;900;20', '2.2;Béton armé;m3;10;1500;12']), { tenderId: tender, lotId: lot });
    await checkAll(owner, bad.id);
    expect((await rowsOf(owner, bad.id)).map((x) => [x.line, x.code])).toEqual([
      [2, 'invalid_rate'],
      [3, 'invalid_rate'],
    ]);
    expect(await lineCount()).toBe(before);
    await op('imports.cancel', owner, { jobId: bad.id });
  });

  it('a different bordereau repeating a line of an earlier one is imported whole; identical lines inside a file are kept', async () => {
    const owner = tok(C, 'owner');
    const before = await lineCount();
    const file = csv([';TERRASSEMENTS;;;;', '1.1;Fouilles en pleine masse;m3;120;85,00;20', ';TERRASSEMENTS;;;;', '5.1;Tranchées;ml;40;60;20']);
    const { id, hash } = await prepare(owner, file, { tenderId: tender, lotId: lot });
    expect((await checkAll(owner, id)).counts).toEqual({ ok: 4 });
    expect((await run(owner, id, hash)).body).toMatchObject({ done: true, counts: { created: 4 } });
    expect(await lineCount()).toBe(before + 4);
  });

  it("another company's tender -> 404 not_found; its lot -> not_found on every line; nothing written", async () => {
    const owner = tok(C, 'owner');
    const file = csv(['3.1;Bordures;ml;10;100;20']);
    const a = await prepare(owner, file, { tenderId: tenderZ, lotId: null });
    const r = await post(`/v1/imports/${a.id}/check`, owner, { fromRow: 0 });
    expect([r.status, r.body.code]).toEqual([404, 'not_found']);
    await op('imports.cancel', owner, { jobId: a.id });
    const before = await lineCount();
    const b = await prepare(owner, file, { tenderId: tender, lotId: lotZ });
    await checkAll(owner, b.id);
    expect((await rowsOf(owner, b.id)).map((x) => x.code)).toEqual(['not_found']);
    expect(await lineCount()).toBe(before);
    expect(await lineCount(tenderZ)).toBe(0);
    await op('imports.cancel', owner, { jobId: b.id });
  });

  it('data.import without tenders.manage -> forbidden_role, nothing written', async () => {
    const checker = tok(C, 'checker');
    const before = await lineCount();
    const { id } = await prepare(checker, csv(['4.1;Regards;u;3;1200;20']), { tenderId: tender, lotId: lot });
    await checkAll(checker, id);
    expect((await rowsOf(checker, id)).map((x) => x.code)).toEqual(['forbidden_role']);
    expect(await lineCount()).toBe(before);
    await op('imports.cancel', checker, { jobId: id });
  });

  it('the template downloads, parses back and every field maps by itself', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/imports/templates/tender_lines', headers: bearer(tok(C, 'owner')) });
    expect(res.statusCode).toBe(200);
    const sheet = await parseUpload(res.rawPayload, { maxRows: TENDER_LINES_IMPORT_META.maxRows });
    const m = suggestMapping(TENDER_LINES_IMPORT_META, sheet.headers);
    expect(m.missing).toEqual([]);
    expect(Object.keys(m.suggested).sort()).toEqual(TENDER_LINES_IMPORT_META.fields.map((f) => f.key).sort());
  });
});
