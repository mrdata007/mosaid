// S1 of the Excel / CSV imports (0195, plan 2026-11-19 D4-D7) through the API, with a TEST-ONLY target
// (fixtures/import-test-target.ts: customers.create per line). Invented companies and values only.
//   - upload: session / role / shop / plan / limits refused BEFORE the body; parse; suggested columns;
//     the personal column masked in the sample
//   - dry run writes nothing: row counts (customers, text checks, refs, audit, counters) equal
//   - a line the form refuses -> the form's own code (invalid_ice, from the database)
//   - run: fresh PIN on every request (401 pin_required, nothing written); only from checked with the
//     same mapping hash; cells deleted at the end; chunk sent twice -> same counts
//   - replay: the same file twice -> 0 created (already_imported); another company never matches
//   - another company's job -> 404 on every route and op
//   - personal value: never in a result line, a report, a log line
//   - downloads: sandbox CSP, nosniff, attachment, no-store
//   - Postgres only: import_busy (409) and two imports of one file at once -> one set of records
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { IMPORT_TARGET_METAS, type ImportChunkAnswer, type ImportUploadAnswer } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { purgeImports } from '../src/cli/purge-imports.js';
import { pgPool, type DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { IMPORT_TARGETS } from '../src/imports/targets/index.js';
import { TOOL_OPS } from '../src/mcp/tools.js';
import { buildServer } from '../src/server.js';
import { testTarget } from './fixtures/import-test-target.js';
import { bearer, onPg, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
const logs: string[] = [];
const existing = new Map<string, string>();

const contexts = new Map<string, { s: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  return { ...c.s, pinVerifiedAt: c.s.isShop ? null : new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) };
};
const tok = (c: SeededCompany, role: Role, opts: { fresh?: boolean; shop?: boolean } = {}) => {
  const k = `${c.companyId}.${role}.${opts.fresh ?? true}.${opts.shop ?? false}`;
  contexts.set(k, { s: { userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId, isShop: opts.shop ?? false }, fresh: opts.fresh ?? true });
  return k;
};

const CIN = 'ZK998877';
const csv = (lines: string[]) => Buffer.from(['Nom;ICE;CIN', ...lines].join('\r\n') + '\r\n', 'utf8');

async function upload(token: string, id: string, body: Buffer, target = 'test_partners', extra: Record<string, string> = {}) {
  const res = await app.inject({
    method: 'POST',
    url: `/v1/imports?id=${id}&target=${target}&name=clients.csv`,
    headers: { ...bearer(token), 'content-type': 'text/csv', ...extra },
    payload: body,
  });
  return { status: res.statusCode, body: res.json() as ImportUploadAnswer & { code?: string } };
}
async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function post(url: string, token: string, payload: object) {
  const res = await app.inject({ method: 'POST', url, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as ImportChunkAnswer & { code?: string } };
}
const MAPPING = { name: 0, ice: 1, cin: 2 };
async function mapJob(token: string, jobId: string, mapping: object = MAPPING): Promise<string> {
  const r = await op('imports.set_mapping', token, { jobId, mapping, options: {} });
  expect(r.status).toBe(200);
  return (r.body.data as { mappingHash: string }).mappingHash;
}
/** Every check chunk to the end; the last answer. */
async function checkAll(token: string, jobId: string): Promise<ImportChunkAnswer> {
  let from = 0;
  for (;;) {
    const r = await post(`/v1/imports/${jobId}/check`, token, { fromRow: from });
    if (r.status !== 200) throw new Error(`check ${r.status} ${JSON.stringify(r.body)}`);
    if (r.body.done) return r.body;
    from = r.body.nextRow;
  }
}
async function runAll(token: string, jobId: string, mappingHash: string): Promise<ImportChunkAnswer> {
  let from = 0;
  for (;;) {
    const r = await post(`/v1/imports/${jobId}/run`, token, { fromRow: from, mappingHash });
    if (r.status !== 200) throw new Error(`run ${r.status} ${JSON.stringify(r.body)}`);
    if (r.body.done) return r.body;
    from = r.body.nextRow;
  }
}
async function rowsOf(token: string, jobId: string) {
  const r = await op('imports.rows', token, { jobId, limit: 200 });
  return r.body.data as { total: number; rows: { line: number; status: string; code: string | null; params: Record<string, unknown> | null; cells: unknown[] | null }[] };
}

const COUNTED = ['customers', 'text_checks', 'import_refs', 'audit_log', 'document_counters', 'invoices'] as const;
async function counts(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const table of COUNTED) {
    out[table] = (await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)))[0]!.n;
  }
  out.counters = (await t.asAdmin((q) => q<{ n: number }>(`SELECT coalesce(sum(last_number), 0)::int AS n FROM document_counters`)))[0]!.n;
  return out;
}
const customersNamed = async (company: string, like: string) =>
  (await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM customers WHERE company_id = $1 AND name LIKE $2`, [company, like])))[0]!.n;
const liveCells = async (jobId: string) =>
  (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM import_job_rows WHERE job_id = $1 AND cells IS NOT NULL', [jobId])))[0]!.n;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Import Api A');
  B = await seedCompany(t, 'Import Api B');
  pool = poolFor(t, 6);
  const logStream = new Writable({
    write(chunk, _enc, cb) {
      logs.push(String(chunk));
      cb();
    },
  });
  app = buildServer({
    db: pool,
    config: testConfig({ logLevel: 'info' }),
    sessions: mirrorSessions(sessions),
    logStream,
    importTargets: new Map([
      ['test_partners', testTarget('test_partners', { existing })],
      ['tender_lines', testTarget('tender_lines', { pack: true })],
      ['test_block', testTarget('test_block', { partial: false })],
    ]),
  });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('targets and contract', () => {
  it('every registered target has its contract meta; no import op is an AI tool', () => {
    for (const [key, target] of IMPORT_TARGETS) expect(IMPORT_TARGET_METAS[key], key).toBe(target.meta);
    expect(Object.values(TOOL_OPS).flat().filter((o) => o.startsWith('imports.'))).toEqual([]);
  });
});

describe('upload', () => {
  it('stages the file; suggests the columns; the personal column is masked in the sample; a retry is the same job', async () => {
    const id = randomUUID();
    const body = csv(['Client Un;001234567000089;' + CIN, 'Client Deux;;']);
    const r = await upload(tok(A, 'owner'), id, body);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id, target: 'test_partners', format: 'csv', headers: ['Nom', 'ICE', 'CIN'], rowCount: 2, suggested: MAPPING, missing: [] });
    expect(r.body.sample[0]).toEqual(['Client Un', '001234567000089', '••••••77']);
    expect(JSON.stringify(r.body)).not.toContain(CIN);
    const again = await upload(tok(A, 'owner'), id, body);
    expect(again.status).toBe(200);
    expect((await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM import_job_rows WHERE job_id = $1', [id])))[0]!.n).toBe(2);
    expect((await op('imports.cancel', tok(A, 'owner'), { jobId: id })).status).toBe(200);
    expect(await liveCells(id)).toBe(0);
  });

  it('refused before the body: no session 401, no data.import 403, shop 403, unknown target 404 (a 10 MB declared body is never read)', async () => {
    const big = { 'content-length': String(10 * 1024 * 1024) };
    const small = csv(['X;;']);
    const res = await app.inject({ method: 'POST', url: `/v1/imports?id=${randomUUID()}&target=test_partners`, headers: { 'content-type': 'text/csv' }, payload: small });
    expect([res.statusCode, res.json()]).toEqual([401, { code: 'no_session' }]);
    // with a declared 10 MB body the size check would answer 413: these answers come first
    const pre = async (token: string, target = 'test_partners') => {
      const r = await app.inject({ method: 'POST', url: `/v1/imports?id=${randomUUID()}&target=${target}`, headers: { ...bearer(token), 'content-type': 'text/csv', ...big }, payload: small });
      return [r.statusCode, (r.json() as { code: string }).code];
    };
    expect(await pre(tok(A, 'ventes'))).toEqual([403, 'forbidden_role']);
    expect(await pre(tok(A, 'owner', { shop: true }))).toEqual([403, 'forbidden_role']);
    expect(await pre(tok(A, 'owner'), 'no_such_target')).toEqual([404, 'not_found']);
    expect(await pre(tok(A, 'owner'))).toEqual([413, 'too_large']);
    // CSP / nosniff on every answer of the scope
    const r = await app.inject({ method: 'POST', url: `/v1/imports?id=${randomUUID()}&target=test_partners`, headers: { ...bearer(tok(A, 'ventes')), 'content-type': 'text/csv' }, payload: small });
    expect(r.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
    expect(r.headers['x-content-type-options']).toBe('nosniff');
  });

  it('a file the parser refuses -> 400 with its code; nothing staged', async () => {
    const id = randomUUID();
    const r = await upload(tok(A, 'owner'), id, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]));
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('old_xls');
    expect((await t.asAdmin((q) => q('SELECT 1 FROM import_jobs WHERE id = $1', [id]))).length).toBe(0);
  });

  it('plan read-only or blocked: refused at upload (and at check)', async () => {
    const C = await seedCompany(t, 'Import Api Plan');
    const setEnd = (days: number) =>
      t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + $2::int WHERE id = $1`, [C.companyId, days]));
    const id = randomUUID();
    expect((await upload(tok(C, 'owner'), id, csv(['Plan Un;;']))).status).toBe(200);
    const hash = await mapJob(tok(C, 'owner'), id);
    try {
      await setEnd(-5);
      expect((await upload(tok(C, 'owner'), randomUUID(), csv(['Plan Deux;;']))).body.code).toBe('account_read_only');
      expect((await post(`/v1/imports/${id}/check`, tok(C, 'owner'), { fromRow: 0 })).body.code).toBe('account_read_only');
      expect((await post(`/v1/imports/${id}/run`, tok(C, 'owner'), { fromRow: 0, mappingHash: hash })).body.code).toBe('account_read_only');
      await setEnd(-40);
      expect((await upload(tok(C, 'owner'), randomUUID(), csv(['Plan Trois;;']))).body.code).toBe('account_blocked');
    } finally {
      await setEnd(30);
    }
  });

  it('limits: a 4th open job -> 409 quota_exceeded before the body', async () => {
    const C = await seedCompany(t, 'Import Api Limites');
    for (let i = 0; i < 3; i++) expect((await upload(tok(C, 'owner'), randomUUID(), csv([`L${i};;`]))).status).toBe(200);
    // another target: the three fresh tests of test_partners still hold their places (BUG-11 frees only
    // the same target's, or ones older than 30 min)
    const r = await upload(tok(C, 'owner'), randomUUID(), csv(['L4;;']), 'test_block', { 'content-length': String(10 * 1024 * 1024) });
    expect([r.status, r.body.code]).toEqual([409, 'quota_exceeded']);
  });
});

describe('check (dry run) and run', () => {
  const lines = [
    'Atlas Un;001234567000089;',
    'Atlas Deux;001234567000090;',
    'Atlas Mauvais ICE;00123456700009;', // 14 digits: the database's own invalid_ice
    'Atlas Trois;;',
    ';001234567000091;', // no name
    'Atlas Double;001234567000089;', // same ICE as line 2 of the file
    `Atlas CIN;;AX${CIN}`, // refused with the CIN in its params: masked
  ];
  let jobId = '';
  let hash = '';

  it('dry run writes nothing; each line has the code the form would give', async () => {
    jobId = randomUUID();
    const owner = tok(A, 'owner');
    expect((await upload(owner, jobId, csv(lines))).status).toBe(200);
    hash = await mapJob(owner, jobId);
    const before = await counts();
    const end = await checkAll(owner, jobId);
    expect(end).toMatchObject({ status: 'checked', done: true, nextRow: 7, rowCount: 7, counts: { ok: 3, error: 4 } });
    expect(await counts()).toEqual(before);
    const rows = await rowsOf(owner, jobId);
    // the form's own answer for the 14-digit ICE (database invalid_ice, or the schema's invalid_input)
    const form = await op('customers.create', tok(A, 'owner'), { name: 'Forme', legal: { ice: '00123456700009' } });
    expect(form.status).toBeGreaterThanOrEqual(400);
    expect(rows.rows.map((r) => [r.line, r.status, r.code])).toEqual([
      [2, 'ok', null],
      [3, 'ok', null],
      [4, 'error', form.body.code],
      [5, 'ok', null],
      [6, 'error', 'required_missing'],
      [7, 'error', 'duplicate_in_file'],
      [8, 'error', 'invalid_value'],
    ]);
    expect(rows.rows[5]!.params).toEqual({ field: 'ICE', firstLine: 2 });
    // the personal value: masked in the stored message params (cells shown by imports.rows are masked
    // from the contract's field list, which a test-only target has not: covered in imports-jobs.test.ts)
    expect(JSON.stringify(rows.rows.map((r) => r.params))).not.toContain(CIN);
    expect(rows.rows[6]!.params).toEqual({ field: 'CIN', value: '••••••••77' });
    const stored = await t.asAdmin((q) => q<{ p: string }>("SELECT coalesce(params::text, '') AS p FROM import_job_rows WHERE job_id = $1", [jobId]));
    expect(stored.map((x) => x.p).join(' ')).not.toContain(CIN);
    // a chunk sent twice: the same answer, nothing written
    const again = await post(`/v1/imports/${jobId}/check`, owner, { fromRow: 0 });
    expect(again.body).toMatchObject({ status: 'checked', counts: { ok: 3, error: 4 } });
    expect(await counts()).toEqual(before);
  });

  it('run: PIN on every request (401 pin_required, nothing written); only with the checked hash', async () => {
    const before = await counts();
    expect((await post(`/v1/imports/${jobId}/run`, tok(A, 'owner', { fresh: false }), { fromRow: 0, mappingHash: hash })).body.code).toBe('pin_required');
    expect((await post(`/v1/imports/${jobId}/run`, tok(A, 'owner'), { fromRow: 0, mappingHash: 'f'.repeat(64) })).body.code).toBe('stale');
    expect(await counts()).toEqual(before);
  });

  it('run creates the valid lines; cells deleted at the end; a chunk sent twice -> the same counts', async () => {
    const owner = tok(A, 'owner');
    const before = await customersNamed(A.companyId, 'Atlas%');
    const end = await runAll(owner, jobId, hash);
    expect(end).toMatchObject({ status: 'done', done: true, counts: { created: 3, error: 4 } });
    expect(await customersNamed(A.companyId, 'Atlas%')).toBe(before + 3);
    // QA decision: created lines' cells deleted at the end; the 4 refused lines keep theirs (refused-lines file)
    const kept = await t.asAdmin((q) =>
      q<{ status: string; has: boolean }>('SELECT status, cells IS NOT NULL AS has FROM import_job_rows WHERE job_id = $1 ORDER BY line', [jobId]),
    );
    expect(kept.map((k) => [k.status, k.has])).toEqual([
      ['created', false],
      ['created', false],
      ['error', true],
      ['created', false],
      ['error', true],
      ['error', true],
      ['error', true],
    ]);
    // the refused-lines file after Importer: the mapped columns of the refused lines, + the reason ("ligne N : …");
    // the job has ended: its refused lines come from imports.refused_cells (0196), as the author typed them
    const rep = await app.inject({ method: 'GET', url: `/v1/imports/${jobId}/report`, headers: bearer(owner) });
    expect(rep.statusCode).toBe(200);
    const xml = rep.rawPayload.toString('utf8');
    for (const v of ['Atlas Mauvais ICE', '00123456700009', 'Atlas Double', 'Atlas CIN', 'Motif du refus (Mosaid)', 'ligne 4 : ']) expect(xml, v).toContain(v);
    expect(xml).not.toContain('Atlas Un<');
    expect(xml).not.toContain('Atlas Trois');
    expect(xml).toContain(CIN); // the author's own refused line, unmasked (BUG-12)
    const replay = await post(`/v1/imports/${jobId}/run`, owner, { fromRow: 0, mappingHash: hash });
    expect(replay.body).toMatchObject({ replay: true, status: 'done', counts: { created: 3, error: 4 } });
    expect(await customersNamed(A.companyId, 'Atlas%')).toBe(before + 3);
    // each new customer opened its Checker check, as the form does
    const checks = await t.asAdmin((q) =>
      q<{ n: number }>(`SELECT count(*)::int AS n FROM text_checks c JOIN customers u ON u.id = c.subject_id WHERE u.company_id = $1 AND u.name LIKE 'Atlas%'`, [A.companyId]),
    );
    expect(checks[0]!.n).toBe(3);
  });

  it('the same file again -> 0 created (already imported); "exists" for a record already in the ERP', async () => {
    const owner = tok(A, 'owner');
    const id = randomUUID();
    const manual = (await op('customers.create', owner, { name: 'Atlas Manuel', legal: {} })).body.data as { id: string };
    existing.set('name:atlas manuel', manual.id);
    expect((await upload(owner, id, csv([...lines, 'Atlas Manuel;;']))).status).toBe(200);
    const h = await mapJob(owner, id);
    const checked = await checkAll(owner, id);
    expect(checked.counts).toEqual({ warning: 4, error: 4 });
    const before = await customersNamed(A.companyId, 'Atlas%');
    const end = await runAll(owner, id, h);
    expect(end.counts).toEqual({ already_imported: 3, exists: 1, error: 4 });
    expect(await customersNamed(A.companyId, 'Atlas%')).toBe(before);
    const rows = await rowsOf(owner, id);
    expect(rows.rows.find((r) => r.line === 9)).toMatchObject({ status: 'exists' });
  });

  it('BUG-4 all or nothing with a footer: the TOTAL line and the note under the table are skipped, never block the file, never a record', async () => {
    const owner = tok(A, 'owner');
    const id = randomUUID();
    const file = csv(['Pied Un;001234567000489;', 'Pied Deux;001234567000490;', 'TOTAL;;', ';;', 'Total clients exportés : 2;;']);
    expect((await upload(owner, id, file, 'test_block')).status).toBe(200);
    const h = await mapJob(owner, id);
    expect((await checkAll(owner, id)).counts).toEqual({ ok: 3, warning: 2 });
    expect((await rowsOf(owner, id)).rows.map((x) => [x.line, x.status, x.code])).toEqual([
      [2, 'ok', null],
      [3, 'ok', null],
      [4, 'warning', 'footer_skipped'],
      [5, 'ok', 'blank_line'], // BUG-7: an empty line, skipped without a word
      [6, 'warning', 'footer_skipped'],
    ]);
    const end = await runAll(owner, id, h);
    expect(end).toMatchObject({ status: 'done', counts: { created: 2, error: 3 } });
    expect(await customersNamed(A.companyId, 'Pied%')).toBe(2);
    expect(await customersNamed(A.companyId, 'TOTAL')).toBe(0);
    expect(await customersNamed(A.companyId, 'Total%')).toBe(0);
    // not refused lines: the refused-lines file has none
    const rep = await app.inject({ method: 'GET', url: `/v1/imports/${id}/report`, headers: bearer(owner) });
    expect(rep.rawPayload.toString('utf8')).not.toContain('TOTAL');
  });

  it('all or nothing: a clean check, then a line refused at run -> nothing written, back to checked with the error + blocked_by_other_line', async () => {
    const owner = tok(A, 'owner');
    const id = randomUUID();
    expect((await upload(owner, id, csv(['Bloc Un;001234567000389;', 'Bloc Deux;001234567000390;']), 'test_block')).status).toBe(200);
    const h = await mapJob(owner, id);
    expect((await checkAll(owner, id)).counts).toEqual({ ok: 2 });
    // between the test and the import, someone types the second customer by hand
    expect((await op('customers.create', owner, { name: 'Bloc Main', legal: { ice: '001234567000390' } })).status).toBe(200);
    const form = await op('customers.create', owner, { name: 'Bloc Encore', legal: { ice: '001234567000390' } });
    expect(form.status).toBe(409);
    const before = await counts();
    const r = await post(`/v1/imports/${id}/run`, owner, { fromRow: 0, mappingHash: h });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'checked', done: false, counts: { error: 1, warning: 1 } });
    expect(await counts()).toEqual(before);
    expect(await customersNamed(A.companyId, 'Bloc Un')).toBe(0);
    expect((await rowsOf(owner, id)).rows.map((x) => [x.line, x.status, x.code])).toEqual([
      [2, 'warning', 'blocked_by_other_line'],
      [3, 'error', form.body.code],
    ]);
    // run stays refused until the file is fixed
    expect((await post(`/v1/imports/${id}/run`, owner, { fromRow: 0, mappingHash: h })).body.code).toBe('invalid_transition');
    await op('imports.cancel', owner, { jobId: id });
  });

  it('24 h: a job older than 24 h shows no cell, even before the hourly purge ran', async () => {
    const owner = tok(A, 'owner');
    const id = randomUUID();
    expect((await upload(owner, id, csv(['Vingt Quatre;;']))).status).toBe(200);
    await t.asAdmin((q) => q(`UPDATE import_jobs SET created_at = now() - interval '25 hours' WHERE id = $1`, [id]));
    expect(await liveCells(id)).toBe(1); // still stored: the purge has not run
    expect((await op('imports.get', owner, { jobId: id })).body.data).toMatchObject({ sample: [], cellsPurged: true, status: 'expired' });
    expect((await rowsOf(owner, id)).rows.map((r) => r.cells)).toEqual([null]);
    const rep = await app.inject({ method: 'GET', url: `/v1/imports/${id}/report`, headers: bearer(owner) });
    expect(rep.rawPayload.toString('utf8')).not.toContain('Vingt Quatre');
  });

  it('run refused unless checked: before a check, or after the mapping changed -> 409', async () => {
    const owner = tok(A, 'owner');
    const id = randomUUID();
    expect((await upload(owner, id, csv(['Bleu Un;;']))).status).toBe(200);
    const h = await mapJob(owner, id);
    expect((await post(`/v1/imports/${id}/run`, owner, { fromRow: 0, mappingHash: h })).body.code).toBe('invalid_transition');
    await checkAll(owner, id);
    const h2 = await mapJob(owner, id, { name: 0, ice: 1, cin: null });
    expect((await post(`/v1/imports/${id}/run`, owner, { fromRow: 0, mappingHash: h })).body.code).toBe('stale');
    expect((await post(`/v1/imports/${id}/run`, owner, { fromRow: 0, mappingHash: h2 })).body.code).toBe('invalid_transition');
    // a column mapped to no field of the target, or a required field missing -> 400
    await mapJob(owner, id, { name: null, ice: 1 });
    expect((await post(`/v1/imports/${id}/check`, owner, { fromRow: 0 })).body.code).toBe('invalid_input');
    expect((await op('imports.cancel', owner, { jobId: id })).status).toBe(200);
  });
});

describe('roles, other company, pack', () => {
  it("another company's job -> 404 on every route and op; B's own import of the same file never matches A's refs", async () => {
    const owner = tok(A, 'owner');
    const id = randomUUID();
    expect((await upload(owner, id, csv(['Cèdre Un;001234567000189;']))).status).toBe(200);
    const h = await mapJob(owner, id);
    const b = tok(B, 'owner');
    expect((await post(`/v1/imports/${id}/check`, b, { fromRow: 0 })).status).toBe(404);
    expect((await post(`/v1/imports/${id}/run`, b, { fromRow: 0, mappingHash: h })).status).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/v1/imports/${id}/report`, headers: bearer(b) })).statusCode).toBe(404);
    for (const [name, body] of [
      ['imports.get', { jobId: id }],
      ['imports.rows', { jobId: id }],
      ['imports.set_mapping', { jobId: id, mapping: MAPPING, options: {} }],
      ['imports.cancel', { jobId: id }],
    ] as const) {
      expect([name, (await op(name, b, body)).status]).toEqual([name, 404]);
    }
    expect(((await op('imports.list', b)).body.data as { id: string }[]).map((j) => j.id)).not.toContain(id);
    // same people in the other company: A's ICE 001234567000089 was imported by A; B gets "ok"
    const idB = randomUUID();
    expect((await upload(b, idB, csv(['Atlas Un;001234567000089;']))).status).toBe(200);
    await mapJob(b, idB);
    expect((await checkAll(b, idB)).counts).toEqual({ ok: 1 });
    await op('imports.cancel', b, { jobId: idB });
    await op('imports.cancel', owner, { jobId: id });
  });

  it('the owner sees an admin job in the list, but not its lines; admin holds data.import; ventes is refused', async () => {
    const adm = tok(A, 'admin');
    const id = randomUUID();
    expect((await upload(adm, id, csv(['Olivier Un;;']))).status).toBe(200);
    const list = (await op('imports.list', tok(A, 'owner'))).body.data as { id: string; mine: boolean; createdAtText: string }[];
    expect(list.find((j) => j.id === id)).toMatchObject({ mine: false, createdAtText: expect.stringMatching(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/) });
    expect((await op('imports.rows', tok(A, 'owner'), { jobId: id })).status).toBe(404);
    expect((await op('imports.get', tok(A, 'owner'), { jobId: id })).body.data).toMatchObject({ id, sample: [] });
    expect((await op('imports.get', adm, { jobId: id })).body.data).toMatchObject({ id, sample: [['Olivier Un', null, null]] });
    expect((await op('imports.list', tok(A, 'ventes'))).body).toEqual({ code: 'forbidden_role' });
    expect((await op('imports.targets', tok(A, 'ventes'))).body).toEqual({ code: 'forbidden_role' });
    const offered = (await op('imports.targets', adm)).body.data as { key: string }[];
    for (const m of offered) expect(IMPORT_TARGET_METAS[m.key], m.key).toBeDefined();
    await op('imports.cancel', adm, { jobId: id });
  });

  it('a step the caller may not do -> every line forbidden_role, nothing written', async () => {
    // a custom role holding data.import but not partners.edit
    const roleId = (
      await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) => q<{ id: string }>(`SELECT app.create_role('Import seul')::text AS id`))
    )[0]!.id;
    await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) => q(`SELECT app.set_role_permissions($1, ARRAY['data.import'])`, [roleId]));
    await t.asAdmin((q) => q('UPDATE memberships SET role_id = $3 WHERE company_id = $1 AND user_id = $2', [A.companyId, A.userIds.rh, roleId]));
    const who = tok(A, 'rh');
    const id = randomUUID();
    expect((await upload(who, id, csv(['Pin Un;;', 'Pin Deux;;']))).status).toBe(200);
    await mapJob(who, id);
    const before = await counts();
    expect((await checkAll(who, id)).counts).toEqual({ error: 2 });
    expect((await rowsOf(who, id)).rows.map((r) => r.code)).toEqual(['forbidden_role', 'forbidden_role']);
    expect(await counts()).toEqual(before);
    await op('imports.cancel', who, { jobId: id });
  });

  it('pack target: pack_off at upload, template, check, run, report while off; hidden from the list and get', async () => {
    const owner = tok(A, 'owner');
    const id = randomUUID();
    expect((await upload(owner, id, csv(['Lot Un;;']), 'tender_lines')).status).toBe(200);
    const h = await mapJob(owner, id);
    expect((await op('company.set_construction_pack', owner, { on: false })).status).toBe(200);
    try {
      const big = { 'content-length': String(10 * 1024 * 1024) };
      expect((await upload(owner, randomUUID(), csv(['Lot Deux;;']), 'tender_lines', big)).body.code).toBe('pack_off');
      const tpl = await app.inject({ method: 'GET', url: '/v1/imports/templates/tender_lines', headers: bearer(owner) });
      expect([tpl.statusCode, (tpl.json() as { code: string }).code]).toEqual([403, 'pack_off']);
      expect((await post(`/v1/imports/${id}/check`, owner, { fromRow: 0 })).body.code).toBe('pack_off');
      expect((await post(`/v1/imports/${id}/run`, owner, { fromRow: 0, mappingHash: h })).body.code).toBe('pack_off');
      const rep = await app.inject({ method: 'GET', url: `/v1/imports/${id}/report`, headers: bearer(owner) });
      expect([rep.statusCode, (rep.json() as { code: string }).code]).toEqual([403, 'pack_off']);
      expect(((await op('imports.list', owner)).body.data as { id: string }[]).map((j) => j.id)).not.toContain(id);
      expect((await op('imports.get', owner, { jobId: id })).status).toBe(404);
      // a general target is untouched
      expect((await upload(owner, randomUUID(), csv(['Hors pack;;']))).status).toBe(200);
    } finally {
      await op('company.set_construction_pack', owner, { on: true });
    }
    expect((await op('imports.get', owner, { jobId: id })).status).toBe(200);
    await op('imports.cancel', owner, { jobId: id });
  });
});

describe('downloads, logs, purge', () => {
  it('template and report: xlsx attachments with sandbox CSP, nosniff, no-store; report lines masked', async () => {
    const owner = tok(A, 'owner');
    const tpl = await app.inject({ method: 'GET', url: '/v1/imports/templates/test_partners', headers: bearer(owner) });
    expect(tpl.statusCode).toBe(200);
    for (const res of [tpl]) {
      expect(res.headers['content-type']).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      // BUG-8: the template is named after the target's French label
      expect(String(res.headers['content-disposition'])).toMatch(/^attachment; filename="modele-clients-test\.xlsx"/);
      expect(res.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.rawPayload.subarray(0, 2).toString('latin1')).toBe('PK');
    }
    const id = randomUUID();
    expect((await upload(owner, id, csv([`Rapport;;AX${CIN}`, 'Rapport Bon;;']))).status).toBe(200);
    await mapJob(owner, id);
    await checkAll(owner, id);
    const rep = await app.inject({ method: 'GET', url: `/v1/imports/${id}/report`, headers: bearer(owner) });
    expect(rep.statusCode).toBe(200);
    expect(String(rep.headers['content-disposition'])).toMatch(/^attachment; filename="lignes-refusees-clients\.xlsx"/);
    // BUG-006: on an Arabic screen (?lang=ar) the file name is Arabic too
    const repAr = await app.inject({ method: 'GET', url: `/v1/imports/${id}/report?lang=ar`, headers: bearer(owner) });
    expect(repAr.statusCode).toBe(200);
    const dispositionAr = String(repAr.headers['content-disposition']);
    expect(dispositionAr).not.toContain('lignes-refusees');
    expect(decodeURIComponent(dispositionAr.split("filename*=UTF-8''")[1]!)).toBe('الأسطر-المرفوضة-clients.xlsx');
    expect(rep.headers['cache-control']).toBe('no-store');
    expect(rep.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
    // BUG-3: the author's own refused line, as he typed it (CIN included), to fix and send again; the
    // accepted line is not there (another person gets 404: see the isolation test)
    expect(rep.rawPayload.toString('utf8')).toContain(`AX${CIN}`); // stored zip: the XML is plain text inside
    expect(rep.rawPayload.toString('utf8')).toContain('Rapport');
    expect(rep.rawPayload.toString('utf8')).not.toContain('Rapport Bon');
    await op('imports.cancel', owner, { jobId: id });
    expect(await liveCells(id)).toBe(0);
  });

  it('no log line holds a cell value', () => {
    const all = logs.join('\n');
    expect(all).toContain('import_chunk');
    for (const v of [CIN, 'Atlas Un', '001234567000089', 'Client Un', 'Rapport']) expect(all, v).not.toContain(v);
    // the file name of the upload URL (?name=clients.csv) is masked in the request lines
    expect(all).toContain('/v1/imports?');
    expect(all).not.toContain('clients.csv');
  });

  it('purge-imports: cells of jobs older than 24 h deleted, expired', async () => {
    const C = await seedCompany(t, 'Import Api Purge');
    const id = randomUUID();
    expect((await upload(tok(C, 'owner'), id, csv(['Vieux;;']))).status).toBe(200);
    await t.asAdmin((q) => q(`UPDATE import_jobs SET created_at = now() - interval '25 hours' WHERE id = $1`, [id]));
    const r = await purgeImports(t.db);
    expect(r.expired).toBeGreaterThanOrEqual(1);
    expect(await liveCells(id)).toBe(0);
    expect((await op('imports.get', tok(C, 'owner'), { jobId: id })).body.data).toMatchObject({ status: 'expired', cellsPurged: true });
    await expect(purgeImports(t.db, 7)).rejects.toThrow('invalid_input');
  });
});

describe.runIf(onPg)('Postgres 16: concurrency', () => {
  it('a chunk while another of the same company and target holds the lock -> 409 import_busy', async () => {
    const owner = tok(A, 'owner');
    const id = randomUUID();
    expect((await upload(owner, id, csv(['Busy Un;;']))).status).toBe(200);
    await mapJob(owner, id);
    const other = pgPool(t.url!, 1);
    const conn = await other.connect();
    try {
      await conn.query(`SELECT pg_advisory_lock(hashtextextended('import:' || $1 || ':test_partners', 0))`, [A.companyId]);
      const r = await post(`/v1/imports/${id}/check`, owner, { fromRow: 0 });
      expect([r.status, r.body.code]).toEqual([409, 'import_busy']);
      await conn.query(`SELECT pg_advisory_unlock(hashtextextended('import:' || $1 || ':test_partners', 0))`, [A.companyId]);
      expect((await post(`/v1/imports/${id}/check`, owner, { fromRow: 0 })).status).toBe(200);
    } finally {
      conn.release();
      await other.end();
    }
    await op('imports.cancel', owner, { jobId: id });
  });

  it('two imports of the same file at once (owner and admin) -> one set of records', async () => {
    const file = csv(['Duo Un;001234567000289;', 'Duo Deux;001234567000290;']);
    const jobs = [
      { token: tok(A, 'owner'), id: randomUUID() },
      { token: tok(A, 'admin'), id: randomUUID() },
    ];
    const hashes: string[] = [];
    for (const j of jobs) {
      expect((await upload(j.token, j.id, file)).status).toBe(200);
      hashes.push(await mapJob(j.token, j.id));
      await checkAll(j.token, j.id);
    }
    // both at once; the loser is either told import_busy (and retries) or finds the keys taken
    const runOnce = async (j: { token: string; id: string }, h: string) => {
      for (let i = 0; i < 20; i++) {
        const r = await post(`/v1/imports/${j.id}/run`, j.token, { fromRow: 0, mappingHash: h });
        if (r.status === 200) return r.body;
        expect(r.body.code).toBe('import_busy');
        await new Promise((ok) => setTimeout(ok, 150));
      }
      throw new Error('never ran');
    };
    const [r1, r2] = await Promise.all([runOnce(jobs[0]!, hashes[0]!), runOnce(jobs[1]!, hashes[1]!)]);
    expect((r1.counts.created ?? 0) + (r2.counts.created ?? 0)).toBe(2);
    expect(await customersNamed(A.companyId, 'Duo%')).toBe(2);
  });
});
