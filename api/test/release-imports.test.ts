// Release-bar API flow tests: EXCEL/ODOO IMPORTS
// Covers workflow catalogue gaps for:
//   - Multi-row error reporting resilience (valid rows succeed while bad rows report row-level errors)
//   - #114: an oversized partner/employee name or matricule is a row issue, not a crashed chunk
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

  // GitHub #114 [S2]: an oversized name / matricule is a row issue, never a crashed chunk
  describe('issue #114', () => {
    const longName = 'Entreprise ' + 'A'.repeat(210);

    async function listed(op: string, owner: string, text: string): Promise<number> {
      if (op === 'employees.list') {
        const r = await h.op(op, owner, {});
        return (r.body.data as { displayName: string }[]).filter((e) => e.displayName === text).length;
      }
      const r = await h.op(op, owner, { search: { field: 'name', text: text.slice(0, 60) } });
      expect(r.status).toBe(200);
      return (r.body.data as { total: number }).total;
    }

    const cases = [
      { target: 'customers', op: 'customers.list', header: ['Nom', 'Ville'], map: { name: 0, city: 1 }, good: 'Client Chunk Valide 114', rows: [['Client Chunk Valide 114', 'Fès'], [longName, 'Rabat'], ['Autre Client Valide 114', 'Agadir']] },
      { target: 'suppliers', op: 'suppliers.list', header: ['Nom', 'Ville'], map: { name: 0, city: 1 }, good: 'Fournisseur Chunk Valide 114', rows: [['Fournisseur Chunk Valide 114', 'Fès'], [longName, 'Rabat'], ['Autre Fournisseur Valide 114', 'Agadir']] },
      { target: 'employees', op: 'employees.list', header: ['Nom', 'Matricule'], map: { displayName: 0, matricule: 1 }, good: 'Karim Chunk Valide', rows: [['Karim Chunk Valide', 'M114'], ['Salma Matricule Longue', 'M' + '9'.repeat(200)], ['Autre Employe Valide', 'M115']] },
    ];

    async function check(c: (typeof cases)[number]): Promise<void> {
      {
        const owner = h.tok(h.A, 'owner');
        const jobId = randomUUID();
        const csv = csvFile(c.header, c.rows);
        const up = await h.upload(owner, jobId, csv, c.target);
        expect(up.status).toBe(200);
        const hash = await h.mapJob(owner, jobId, c.map);

        const chk = await h.post(`/v1/imports/${jobId}/check`, owner, { fromRow: 0 });
        expect(chk.status, JSON.stringify(chk.body)).toBe(200);
        expect(chk.body).toMatchObject({ done: true, counts: { ok: 2, error: 1 } });
        const rows = (await h.rowsOf(owner, jobId)).rows;
        expect(rows.map((r) => r.status)).toEqual(['ok', 'error', 'ok']);
        expect(rows[1]!.code).toBe('invalid_input');

        const run = await h.runAll(owner, jobId, hash);
        expect(run.counts).toMatchObject({ created: 2, error: 1 });
        // the same chunk sent again: nothing is created twice
        const again = await h.post(`/v1/imports/${jobId}/run`, owner, { fromRow: 0, mappingHash: hash });
        expect(again.status, JSON.stringify(again.body)).toBe(200);
        expect(await listed(c.op, owner, c.good)).toBe(1);
        expect(await listed(c.op, owner, c.rows[1]![0]!)).toBe(0);
      }
    }

    it('#114: customers import with an oversized value reports a row issue, imports the valid rows, and a retried chunk adds nothing', () => check(cases[0]!));
    it('#114: suppliers import with an oversized value reports a row issue, imports the valid rows, and a retried chunk adds nothing', () => check(cases[1]!));
    it('#114: employees import with an oversized value reports a row issue, imports the valid rows, and a retried chunk adds nothing', () => check(cases[2]!));
  });
});
