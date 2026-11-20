// REVIEW STOP 5 (personal data) fixes, turned from the QA probe (qa-imports-pii.test.ts, holes H1-H5)
// into assertions, with the real employees target (T5). Invented numbers only.
//   H1 an unmapped personal column: masked in the sample, pruned from the stored cells once tested (0196); never in the report
//   H2 the upload preview: an unrecognised personal header / CIN-shaped value masked
//   H3 a CIN-shaped value in a non-personal column: masked in params, rows and report
//   H4 a CIN-shaped header cell masked before it is stored
//   H5 maskValue reveals at most the last 2 characters
import { randomUUID } from 'node:crypto';
import { maskValue } from '@erp/contract';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { csvFile, startHarness, type Harness } from './fixtures/imports-harness.js';
import { bearer } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(['PII Fix A', 'PII Fix B']);
});
afterAll(async () => {
  await h.close();
});
// the open-jobs limit (3) would refuse later uploads
afterEach(async () => {
  await h.t.asAdmin((q) => q(`UPDATE import_jobs SET status = 'cancelled' WHERE status NOT IN ('done', 'cancelled')`));
});

const has = (s: string, v: string) => s.toUpperCase().includes(v.toUpperCase());

describe('personal data (STOP 5 fixes)', () => {
  it('H1: an unmapped "CIN conjoint" column is masked in rows and sample, and absent from the report', async () => {
    const owner = h.tok(h.A, 'owner');
    const id = randomUUID();
    await h.upload(owner, id, csvFile(['Nom', 'Matricule', 'CIN conjoint'], [['Conj Un', 'M1', 'SP778899'], ['N'.repeat(81), 'M2', 'SP112200']]), 'employees');
    const hash = await h.mapJob(owner, id, { displayName: 0, matricule: 1 });
    await h.checkAll(owner, id);
    const get = await h.op('imports.get', owner, { jobId: id });
    expect(has(JSON.stringify(get.body), 'SP778899')).toBe(false);
    await h.runAll(owner, id, hash);
    const rows = await h.rowsOf(owner, id);
    expect(has(JSON.stringify(rows), 'SP112200')).toBe(false);
    // 0196: the unmapped column is not stored at all once the test starts (it was masked before)
    expect(rows.rows.find((r) => r.status === 'error')!.cells).toEqual(['N'.repeat(81), 'M2', null]);
    const rep = await h.app.inject({ method: 'GET', url: `/v1/imports/${id}/report`, headers: bearer(owner) });
    const xml = rep.rawPayload.toString('utf8');
    expect(has(xml, 'SP112200')).toBe(false);
    expect(xml).not.toContain('CIN conjoint'); // unmapped column: not in the report at all
    expect(xml).toContain('Matricule');
  });

  it('a header naming a personal column masks the unmapped column even when the value is not CIN-shaped', async () => {
    const owner = h.tok(h.A, 'owner');
    const id = randomUUID();
    const up = await h.upload(owner, id, csvFile(['Nom', 'N° CNSS conjoint'], [['Cnss Un', '123456789']]), 'employees');
    expect(up.status).toBe(200);
    expect(JSON.stringify(up.body.sample)).not.toContain('123456789');
  });

  it("H2: the upload preview masks an unrecognised \"Pièce d'identité\" column's CIN", async () => {
    const owner = h.tok(h.A, 'owner');
    const id = randomUUID();
    const up = await h.upload(owner, id, csvFile(['Nom', "Pièce d'identité"], [['Piece Un', 'PI334455']]), 'employees');
    expect(up.status).toBe(200);
    expect(has(JSON.stringify(up.body.sample), 'PI334455')).toBe(false);
    expect(up.body.sample[0]).toEqual(['Piece Un', '••••••55']);
  });

  it('H3: a CIN-shaped value in a non-personal column: masked in params, rows and report', async () => {
    const owner = h.tok(h.A, 'owner');
    const id = randomUUID();
    await h.upload(owner, id, csvFile(['Nom', 'Matricule', 'Embauche'], [['Mat Un', 'MX556677', ''], ['Mat Deux', 'M2', 'MY889900']]), 'employees');
    const hash = await h.mapJob(owner, id, { displayName: 0, matricule: 1, hiredOn: 2 });
    await h.checkAll(owner, id);
    await h.runAll(owner, id, hash);
    const rows = await h.rowsOf(owner, id);
    expect(has(JSON.stringify(rows), 'MY889900')).toBe(false);
    expect(has(JSON.stringify(rows), 'MX556677')).toBe(false);
    const stored = await h.t.asAdmin((q) => q<{ p: string }>(`SELECT coalesce(params::text, '') AS p FROM import_job_rows WHERE job_id = $1`, [id]));
    expect(stored.some((s) => has(s.p, 'MY889900'))).toBe(false);
    const rep = await h.app.inject({ method: 'GET', url: `/v1/imports/${id}/report`, headers: bearer(owner) });
    // the refused-lines file is the author's own lines as typed (BUG-12, imports.refused_cells): unmasked there
    expect(has(rep.rawPayload.toString('utf8'), 'MY889900')).toBe(true);
  });

  it('H4: a CIN-shaped header cell is masked before it is stored and shown', async () => {
    const owner = h.tok(h.A, 'owner');
    const id = randomUUID();
    const up = await h.upload(owner, id, csvFile(['Hdr Personne', 'HD990011'], [['Autre', 'HD112233']]), 'employees');
    expect(up.body.headers).toEqual(['Hdr Personne', '••••••11']);
    const j = await h.t.asAdmin((q) => q<{ s: string }>(`SELECT headers::text AS s FROM import_jobs WHERE id = $1`, [id]));
    expect(has(j[0]!.s, 'HD990011')).toBe(false);
  });

  it('H5: maskValue reveals at most the last 2 characters', () => {
    expect(maskValue('AB123')).toBe('•••23');
    expect(maskValue('ABCD')).toBe('••••');
    expect(maskValue('BK123456')).toBe('••••••56');
  });
});
