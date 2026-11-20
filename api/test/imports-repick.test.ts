// 0222 re-pick through the API: another sheet / header line of the SAME file on the same job
// (`&repick=1`) uses none of the 20 uploads of the day; the file gate runs again; another file is refused;
// another person's job and a job that ran are never touched; the choice comes back with imports.get.
// Invented companies and values only; files built in the test.
import { randomUUID } from 'node:crypto';
import type { ImportUploadAnswer } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { csvFile, startHarness, type Harness } from './fixtures/imports-harness.js';
import { rawZip, xlsxEntries } from './fixtures-imports.js';
import { bearer } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(['Import Repick A', 'Import Repick B']);
});
afterAll(async () => {
  await h.close();
});

type Up = ImportUploadAnswer & { headerRow: number; code?: string };
async function upload(token: string, id: string, body: Buffer, extra = ''): Promise<{ status: number; body: Up }> {
  const res = await h.app.inject({
    method: 'POST',
    url: `/v1/imports?id=${id}&target=customers&name=clients.xlsx${extra}`,
    headers: { ...bearer(token), 'content-type': 'application/octet-stream' },
    payload: body,
  });
  return { status: res.statusCode, body: res.json() as Up };
}

/** Two sheets: "Clients" (a title line, then the header on line 2) and "Archive". */
function workbook(extraClient = ''): Buffer {
  return rawZip(
    xlsxEntries({
      sheets: [
        { name: 'Clients', rows: [['Export clients 2026'], ['Nom', 'Ville'], ['Atlas Repick', 'Fès'], [`Sud Repick${extraClient}`, 'Agadir']] },
        { name: 'Archive', rows: [['Ancien', 'Ville', 'Note'], ['Nord Repick', 'Tanger', 'vieux']] },
      ],
    }),
  );
}

const jobs = (companyId: string) => h.count('SELECT count(*) AS n FROM import_jobs WHERE company_id = $1', [companyId]);
/** Fills the company's day up to `n` jobs (ended ones: the open-jobs limit is not the point here). */
async function fillDay(companyId: string, userId: string, n: number) {
  const have = await jobs(companyId);
  for (let i = have; i < n; i++) {
    await h.t.asAdmin((q) =>
      q(
        `INSERT INTO import_jobs (id, company_id, target, file_name, sha256, format, headers, row_count, created_by, status, finished_at)
         VALUES ($1, $2, 'customers', 'x.csv', $3, 'csv', '["a"]', 1, $4, 'cancelled', now())`,
        [randomUUID(), companyId, 'f'.repeat(64), userId],
      ),
    );
  }
}

describe('re-pick on the same job', () => {
  it('at 20 uploads today: another sheet, then another header line, still work on the same job; a new upload is refused', async () => {
    const owner = h.tok(h.A, 'owner');
    const id = randomUUID();
    const first = await upload(owner, id, workbook());
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect([first.body.sheetName, first.body.headerRow, first.body.headers]).toEqual(['Clients', 2, ['Nom', 'Ville']]);
    await h.mapJob(owner, id, { name: 0, city: 1 });
    await fillDay(h.A.companyId, h.A.userIds.owner, 20);
    expect(await jobs(h.A.companyId)).toBe(20);

    const other = await upload(owner, id, workbook(), '&repick=1&sheet=Archive');
    expect(other.status, JSON.stringify(other.body)).toBe(200);
    expect([other.body.id, other.body.sheetName, other.body.headerRow, other.body.headers, other.body.rowCount]).toEqual([id, 'Archive', 1, ['Ancien', 'Ville', 'Note'], 1]);
    expect(await jobs(h.A.companyId)).toBe(20);
    const staged = await h.t.asAdmin((q) => q<{ line: number; cells: unknown[] }>('SELECT line, cells FROM import_job_rows WHERE job_id = $1 ORDER BY line', [id]));
    expect(staged).toEqual([{ line: 2, cells: ['Nord Repick', 'Tanger', 'vieux'] }]);

    // the choice comes back after a reload; the mapping made on the other reading is gone
    const got = (await h.op('imports.get', owner, { jobId: id })).body.data as { status: string; sheetName: string; headerRow: number; headers: string[]; mapping: object; mappingHash: string | null };
    expect(got).toMatchObject({ status: 'uploaded', sheetName: 'Archive', headerRow: 1, headers: ['Ancien', 'Ville', 'Note'], mapping: {}, mappingHash: null });

    const title = await upload(owner, id, workbook(), '&repick=1&sheet=Clients&headerRow=1');
    expect(title.status, JSON.stringify(title.body)).toBe(200);
    expect([title.body.sheetName, title.body.headerRow, title.body.headers]).toEqual(['Clients', 1, ['Export clients 2026', '']]);
    expect((await h.op('imports.get', owner, { jobId: id })).body.data).toMatchObject({ sheetName: 'Clients', headerRow: 1 });

    // the re-pick test works on the new reading
    const hash = await h.mapJob(owner, id, { name: 0 });
    expect((await h.checkAll(owner, id)).status).toBe('checked');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await jobs(h.A.companyId)).toBe(20);

    const fresh = await upload(owner, randomUUID(), workbook());
    expect([fresh.status, fresh.body.code]).toEqual([409, 'quota_exceeded']);
  });

  it('another file on re-pick -> 400 invalid_event, the job unchanged; the file gate still runs', async () => {
    const owner = h.tok(h.B, 'owner');
    const id = randomUUID();
    expect((await upload(owner, id, workbook())).status).toBe(200);
    const before = await jobs(h.B.companyId);
    const changed = await upload(owner, id, workbook(' bis'), '&repick=1&sheet=Archive');
    expect([changed.status, changed.body.code]).toEqual([400, 'invalid_event']);
    expect((await h.op('imports.get', owner, { jobId: id })).body.data).toMatchObject({ sheetName: 'Clients', headerRow: 2 });
    // a refused file is refused on re-pick too (never reaches the job)
    const bad = await upload(owner, id, Buffer.from('%PDF-1.4 pas un tableur'), '&repick=1');
    expect(bad.status).toBe(400);
    expect(await jobs(h.B.companyId)).toBe(before);
  });

  it("another person's job: refused, untouched; a re-pick on an unknown id: not_found", async () => {
    const owner = h.tok(h.B, 'owner');
    const id = randomUUID();
    expect((await upload(owner, id, workbook())).status).toBe(200);
    const admin = h.tok(h.B, 'admin');
    const r = await upload(admin, id, workbook(), '&repick=1&sheet=Archive');
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect((await h.op('imports.get', owner, { jobId: id })).body.data).toMatchObject({ sheetName: 'Clients', headerRow: 2 });
    const unknown = await upload(owner, randomUUID(), workbook(), '&repick=1&sheet=Archive');
    expect([unknown.status, unknown.body.code]).toEqual([404, 'not_found']);
  });

  it('a job that ran: re-pick refused (invalid_transition), its lines kept', async () => {
    const owner = h.tok(h.A, 'owner', { fresh: true });
    await h.t.asAdmin((q) => q(`DELETE FROM import_jobs WHERE company_id = $1 AND status = 'cancelled' AND file_name = 'x.csv'`, [h.A.companyId]));
    const id = randomUUID();
    const csv = csvFile(['Nom', 'Ville'], [['Client Repick Run', 'Oujda']]);
    expect((await upload(owner, id, csv)).status).toBe(200);
    const hash = await h.mapJob(owner, id, { name: 0, city: 1 });
    await h.checkAll(owner, id);
    expect((await h.runAll(owner, id, hash)).status).toBe('done');
    const r = await upload(owner, id, csv, '&repick=1&headerRow=1');
    expect([r.status, r.body.code]).toEqual([409, 'invalid_transition']);
    expect(await h.count('SELECT count(*) AS n FROM import_job_rows WHERE job_id = $1', [id])).toBe(1);
  });
});
