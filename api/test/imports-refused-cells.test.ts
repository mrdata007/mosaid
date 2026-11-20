// 0196 imports BUG-12 through the API, with the real employees target (T5). Invented numbers only.
// - an unmapped CIN-like column is never kept once the test starts (stored cells: null)
// - imports.refused_cells (internal): the author's refused lines after the run, the mapped CIN NOT
//   masked, so he can fix and send them again; anyone else not_found; never a public op
// - imports.rows (the screen's read) still masks the CIN
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Session, SessionResolver } from '../src/executor.js';
import { runOp } from '../src/executor.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';
import { csvFile, startHarness, type Harness } from './fixtures/imports-harness.js';
import type { Role } from '../../db/src/seed.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(['Refused Cells A', 'Refused Cells B']);
});
afterAll(async () => {
  await h.close();
});
afterEach(async () => {
  await h.t.asAdmin((q) => q(`UPDATE import_jobs SET status = 'cancelled' WHERE status NOT IN ('done', 'cancelled')`));
});

/** The harness's tokens are "<companyId>.<role>.<fresh>": the same people for a direct runOp. */
const sessions: SessionResolver = async (_c, token) => {
  const [companyId, role] = token.split('.') as [string, Role];
  const co = [h.A, h.B].find((c) => c.companyId === companyId);
  if (!co) return null;
  const s: Session = { userId: co.userIds[role], companyId, deviceId: co.deviceId, isShop: false, pinVerifiedAt: new Date() };
  return s;
};
const refusedCells = (token: string, jobId: string) =>
  runOp({ pool: h.pool, sessions, now: () => new Date() }, INTERNAL_REGISTRY.get('imports.refused_cells')!, token, { jobId });
// runOp throws the database error itself (the HTTP layer maps it): its message is the code
const codeOf = (p: Promise<unknown>) => p.then(() => 'ok', (e: Error) => e.message);

describe('BUG-12: refused lines unmasked for their author only', () => {
  const LONG = 'N'.repeat(81); // 80 characters at most: refused
  let jobId = '';

  it('the run: the unmapped CIN column is gone from the stored cells', async () => {
    const owner = h.tok(h.A, 'owner');
    jobId = randomUUID();
    const up = await h.upload(owner, jobId, csvFile(['Nom', 'Matricule', 'CIN', 'CIN conjoint'], [[LONG, 'RC2', 'AB778899', 'SP112200'], ['Emp Refus Un', 'RC1', 'CD445566', 'SP334455']]), 'employees');
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    const hash = await h.mapJob(owner, jobId, { displayName: 0, matricule: 1, idNumber: 2 });
    await h.checkAll(owner, jobId);
    await h.runAll(owner, jobId, hash);
    const stored = await h.t.asAdmin((q) => q<{ cells: unknown[] | null }>('SELECT cells FROM import_job_rows WHERE job_id = $1 ORDER BY line', [jobId]));
    expect(JSON.stringify(stored)).not.toMatch(/SP112200|SP334455/);
    expect(stored[0]!.cells).toEqual([LONG, 'RC2', 'AB778899', null]);
    expect(stored[1]!.cells).toBeNull(); // created: cells deleted at the end of the run
  });

  it('imports.refused_cells: the author gets the CIN as typed; anyone else not_found', async () => {
    const owner = h.tok(h.A, 'owner');
    expect(await refusedCells(owner, jobId)).toEqual([{ line: 2, cells: [LONG, 'RC2', 'AB778899', null] }]);
    expect(await codeOf(refusedCells(h.tok(h.A, 'admin'), jobId))).toBe('not_found');
    expect(await codeOf(refusedCells(h.tok(h.B, 'owner'), jobId))).toBe('not_found');
    // never a public op
    expect(REGISTRY.has('imports.refused_cells')).toBe(false);
    expect((await h.op('imports.refused_cells', owner, { jobId })).status).toBe(404);
  });

  it('imports.rows (the screen) still masks the CIN, for the author too', async () => {
    const rows = await h.rowsOf(h.tok(h.A, 'owner'), jobId);
    expect(JSON.stringify(rows)).not.toContain('AB778899');
    expect(rows.rows.find((r) => r.status === 'error')!.cells).toEqual([LONG, 'RC2', '••••••99', null]);
    expect((await h.op('imports.rows', h.tok(h.A, 'admin'), { jobId })).status).toBe(404);
  });
});
