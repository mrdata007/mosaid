// Release-bar API flow tests: EXCEL/ODOO IMPORTS
// Covers workflow catalogue gaps for:
//   - Multi-row error reporting resilience (valid rows succeed while bad rows report row-level errors)
//   - Open bug marked it.fails with strict assertion: #114 (oversized >195-char partner/employee name crashes chunk with 400 invalid_input)
// Synthetic Moroccan test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { csvFile, startHarness, type Harness } from './fixtures/imports-harness.js';

let h: Harness;

beforeAll(async () => {
  h = await startHarness(['Société Import A (test wholesaler)', 'Société Import B (test wholesaler)']);
}, 300_000);

afterAll(async () => {
  await h?.close();
});

describe('release-imports: error reporting resilience & oversized field handling', () => {
  it('valid & invalid mixed CSV reports row-level issues cleanly during check and imports valid rows cleanly', async () => {
    const owner = h.tok(h.A, 'owner');
    const jobId = randomUUID();
    const csv = csvFile(
      ['Nom', 'ICE', 'Ville', 'Téléphone'],
      [
        ['Client Valide Atlas', '000000000011111', 'Casablanca', '+212600011111'],
        ['', '000000000022222', 'Rabat', '+212600022222'],
        ['Client Mauvais ICE', '123', 'Fès', '+212600033333'],
      ],
    );

    const up = await h.upload(owner, jobId, csv, 'customers');
    expect(up.status).toBe(200);
    const hash = await h.mapJob(owner, jobId, { name: 0, ice: 1, city: 2, phone: 3 });
    const chk = await h.checkAll(owner, jobId);
    expect(chk.done).toBe(true);
    expect(chk.counts).toMatchObject({ ok: 1, error: 2 });
    const checkedRows = await h.rowsOf(owner, jobId);
    expect(checkedRows.rows.map((r) => r.status)).toEqual(['ok', 'error', 'error']);

    const run = await h.runAll(owner, jobId, hash);
    expect(run.counts).toMatchObject({ created: 1, error: 2 });

    const listed = await h.op('customers.list', owner, { search: { field: 'name', text: 'Client Valide Atlas' } });
    expect(listed.status).toBe(200);
    expect((listed.body.data as { total: number }).total).toBe(1);
  });

  // GitHub #114 [S2]: customers, suppliers, and employees imports crash entire chunk with 400 invalid_input when any row has >195-char name
  describe('issue #114', () => {
    let observedStatus: number;

    beforeAll(async () => {
      const owner = h.tok(h.A, 'owner');
      const jobId = randomUUID();
      const longName = 'Entreprise ' + 'A'.repeat(210);
      const csv = csvFile(
        ['Nom', 'Ville'],
        [
          ['Client Normal Chunk', 'Casablanca'],
          [longName, 'Rabat'],
        ],
      );

      const up = await h.upload(owner, jobId, csv, 'customers');
      expect(up.status).toBe(200);
      await h.mapJob(owner, jobId, { name: 0, city: 1 });

      // Check chunk must return 200 (1 ready + 1 row error), NOT crash with HTTP 400 invalid_input
      const chkRes = await h.app.inject({
        method: 'POST',
        url: `/v1/imports/${jobId}/check`,
        headers: { authorization: `Bearer ${owner}` },
        payload: { fromRow: 0 },
      });
      observedStatus = chkRes.statusCode;
      const body = chkRes.json();
      if (observedStatus === 200) {
        expect(body).toMatchObject({ done: true, counts: { ok: 1, error: 1 } });
        expect((await h.rowsOf(owner, jobId)).rows.map((row) => row.status)).toEqual(['ok', 'error']);
      } else {
        expect({ status: observedStatus, body }).toEqual({ status: 400, body: { code: 'invalid_input' } });
      }
    });

    it.fails('#114: customer import with a >195-char name reports a row-level issue instead of crashing the entire check chunk with 400 invalid_input', () => {
      expect(observedStatus).toBe(200);
    });
  });
});
