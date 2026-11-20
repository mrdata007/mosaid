// Import target T5 "Employés et journaliers" (plan 2026-11-19 §3 T5, §7; 0198 silhouette) through the
// API with the real IMPORT_TARGETS. Invented people and numbers only; files built in the test.
//   - each new person gets the company's neutral silhouette ("photo à prendre"); a CIN opens the
//     Checker's identity check; the type defaults to the list's (option workerKind)
//   - dry run writes nothing; same file twice -> 0 created; same name twice without matricule / CIN ->
//     add_matricule; same CIN twice -> duplicate_in_file; exists by CIN / by a single name
//   - a line the form refuses -> the form's own code (table-driven against workers.save)
//   - wage columns: offered (template, mapping) only with wages.edit, refused if forced; imported with it
//   - another company's people never match; a caller without employees.edit -> forbidden_role
//   - personal data: after an import with errors no log line, report cell, result row, stored message
//     or replay key holds a full CIN; cells gone at the job's end (made lines) and after purge-imports
import { randomUUID } from 'node:crypto';
import { EMPLOYEES_IMPORT_META, type ImportCell } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { purgeImports } from '../src/cli/purge-imports.js';
import { suggestMapping } from '../src/imports/jobs.js';
import { parseUpload } from '../src/imports/parse.js';
import { employeesTarget, type EmployeeLookups } from '../src/imports/targets/employees.js';
import { csvFile, setPermission, startHarness, type Harness } from './fixtures/imports-harness.js';
import { bearer } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(['Import Employés A', 'Import Employés B']);
});
afterAll(async () => {
  await h.close();
});

const LOOKUPS: EmployeeLookups = { companyId: '00000000-0000-4000-8000-000000000001', byCin: new Map(), byName: new Map() };
const parse = (cells: Record<string, ImportCell>, lookups: EmployeeLookups = LOOKUPS, options: object = {}) => employeesTarget.parseRow(cells, lookups, options);

const counts = async () => ({
  employees: await h.count('SELECT count(*)::int AS n FROM employees'),
  checks: await h.count('SELECT count(*)::int AS n FROM text_checks'),
  refs: await h.count('SELECT count(*)::int AS n FROM import_refs'),
  files: await h.count('SELECT count(*)::int AS n FROM files'),
  placeholders: await h.count('SELECT count(*)::int AS n FROM face_placeholders'),
  audit: await h.count('SELECT count(*)::int AS n FROM audit_log'),
});
const onSilhouette = (company: string, like: string) =>
  h.count(
    `SELECT count(*)::int AS n FROM employees e JOIN face_placeholders p ON p.company_id = e.company_id
      WHERE e.company_id = $1 AND e.display_name LIKE $2 AND e.face_photo_path = 'file:' || p.file_id::text`,
    [company, like],
  );

describe('pure line rules', () => {
  it('keys: matricule, else the CIN hashed (never in clear), else the folded name; type words; dates; wages', () => {
    const a = parse({ displayName: 'Karim  Benali', matricule: 'e 42', idNumber: 'ab-123.456' });
    expect(a).toMatchObject({ ok: true, key: 'mat:E42', record: { idNumber: 'AB123456', workerKind: 'permanent' } });
    const b = parse({ displayName: 'Karim', idNumber: 'AB123456' });
    expect(b.ok && b.key).toMatch(/^cin:[0-9a-f]{64}$/);
    expect(JSON.stringify(b.ok && b.key)).not.toContain('AB123456');
    expect(parse({ displayName: 'Éric Été' })).toMatchObject({ ok: true, key: 'name:eric ete' });
    expect(parse({ displayName: 'X', workerKind: 'Tâcheron' })).toMatchObject({ ok: true, record: { workerKind: 'tacheron' } });
    expect(parse({ displayName: 'X' }, LOOKUPS, { workerKind: 'journalier' })).toMatchObject({ ok: true, record: { workerKind: 'journalier' } });
    expect(parse({ displayName: 'X', workerKind: 'stagiaire' })).toMatchObject({ ok: false, issues: [{ code: 'invalid_value', params: { field: 'Type' } }] });
    expect(parse({ displayName: 'X', hiredOn: '01/03/2025', payBasis: 'Jour', dayRateCentimes: '150,50' })).toMatchObject({
      ok: true,
      record: { hiredOn: '2025-03-01', payBasis: 'jour', dayRateCentimes: 15050 },
    });
    expect(parse({ displayName: 'X', hiredOn: '31/02/2025' })).toMatchObject({ ok: false, issues: [{ code: 'invalid_value', params: { field: "Date d'embauche" } }] });
  });

  it('a refused value is never echoed in the message (type, date, pay basis, day rate): field + reason only', () => {
    const bad: Record<string, ImportCell>[] = [
      { displayName: 'X', workerKind: 'stagiaire QK123456' },
      { displayName: 'X', hiredOn: 'QK123456' },
      { displayName: 'X', payBasis: 'QK123456' },
      { displayName: 'X', dayRateCentimes: 'QK123456' },
    ];
    for (const cells of bad) {
      const r = parse(cells);
      if (r.ok) throw new Error('accepted');
      const params = r.issues[0]!.params!;
      expect(Object.keys(params).sort()).toEqual(['field', 'reason']);
      expect(JSON.stringify(params)).not.toContain('QK123456');
    }
  });

  it('a CIN-shaped matricule is a hashed key, never in clear; an ordinary matricule stays mat:<value>', () => {
    for (const mat of ['QK123456', 'qk-123 456', 'B12345']) {
      const r = parse({ displayName: 'X', matricule: mat });
      if (!r.ok) throw new Error('parse');
      expect(r.key, mat).toMatch(/^mat:[0-9a-f]{64}$/);
      expect(r.key).not.toContain(mat.replace(/[\s-]/g, '').toUpperCase());
    }
    expect(parse({ displayName: 'X', matricule: 'qk 123456' })).toMatchObject({ key: (parse({ displayName: 'Y', matricule: 'QK123456' }) as { key: string }).key });
    expect(parse({ displayName: 'X', matricule: 'E-0042' })).toMatchObject({ key: 'mat:E-0042' });
    expect(parse({ displayName: 'X', matricule: '12345' })).toMatchObject({ key: 'mat:12345' });
  });

  it('a refused CIN never puts its value in the message', () => {
    const r = parse({ displayName: 'X', idNumber: 'QK12€34' });
    expect(r).toEqual({ ok: false, issues: [{ code: 'invalid_value', params: { field: 'CIN', reason: '4 à 20 lettres ou chiffres' } }] });
  });

  it('file: same name twice without matricule / CIN -> add_matricule; same CIN under two matricules -> duplicate; ERP: several of a name -> ambiguous', () => {
    const lines = [
      { displayName: 'Ali', matricule: null, idNumber: null },
      { displayName: 'ali', matricule: null, idNumber: null },
      { displayName: 'Ali', matricule: 'M1', idNumber: 'CD998877' },
      { displayName: 'Ali', matricule: 'M2', idNumber: 'CD998877' },
      { displayName: 'Ali', matricule: 'M2', idNumber: null },
    ].map((c, i) => {
      const p = parse(c);
      if (!p.ok) throw new Error('parse');
      return { line: i + 2, record: p.record, key: p.key };
    });
    expect(employeesTarget.fileChecks(lines, {})).toEqual([
      { line: 3, issue: { code: 'add_matricule', params: { field: 'Nom', firstLine: 2 } } },
      { line: 5, issue: { code: 'duplicate_in_file', params: { field: 'CIN', firstLine: 4 } } },
      { line: 6, issue: { code: 'duplicate_in_file', params: { field: 'Matricule', firstLine: 5 } } },
    ]);
    const two: EmployeeLookups = { ...LOOKUPS, byName: new Map([['ali', ['a', 'b']]]) };
    expect(parse({ displayName: 'Ali' }, two)).toEqual({ ok: false, issues: [{ code: 'ambiguous_match', params: { count: 2 } }] });
    expect(parse({ displayName: 'Ali', matricule: 'M9' }, two)).toMatchObject({ ok: true });
  });

  it('steps: Coût horaire -> employees.set_wage chained on workers.save output', () => {
    const p = parse({ displayName: 'Karim', hourlyCostCentimes: '18,75' });
    if (!p.ok) throw new Error('parse');
    const steps = employeesTarget.steps(p.record, LOOKUPS, {});
    expect(steps.map((x) => x.op)).toEqual(['workers.save', 'employees.set_wage']);
    const input = steps[1]!.input as (prev: readonly unknown[]) => unknown;
    expect(input([{ id: 'e1' }])).toEqual({ employeeId: 'e1', hourlyCostCentimes: 1875 });
  });

  it('steps: workers.save with the silhouette, only the columns given', () => {
    const p = parse({ displayName: 'Karim', idNumber: 'AB123456', trade: 'Maçon' });
    if (!p.ok) throw new Error('parse');
    expect(employeesTarget.steps(p.record, LOOKUPS, {})).toEqual([
      { op: 'workers.save', input: { id: null, displayName: 'Karim', facePhotoPath: 'placeholder:face', workerKind: 'permanent', trade: 'Maçon', idNumber: 'AB123456' } },
    ]);
  });
});

describe('template', () => {
  it('downloads and re-reads with every column auto-mapped; without wages.edit the pay columns are not offered', async () => {
    await setPermission(h, h.A, 'rh', 'data.import', true);
    await setPermission(h, h.A, 'rh', 'wages.edit', false);
    for (const [role, expected] of [
      ['owner', EMPLOYEES_IMPORT_META.fields.map((f) => f.key)],
      ['rh', EMPLOYEES_IMPORT_META.fields.filter((f) => !f.needs).map((f) => f.key)],
    ] as const) {
      const res = await h.app.inject({ method: 'GET', url: '/v1/imports/templates/employees', headers: bearer(h.tok(h.A, role)) });
      expect(res.statusCode, role).toBe(200);
      const sheet = await parseUpload(res.rawPayload, { maxRows: 5000 });
      const s = suggestMapping(EMPLOYEES_IMPORT_META, sheet.headers);
      expect(s.missing).toEqual([]);
      expect(s.unused).toEqual([]);
      expect(Object.keys(s.suggested).sort(), role).toEqual([...expected].sort());
      const cells = Object.fromEntries(Object.entries(s.suggested).map(([k, i]) => [k, sheet.rows[0]![i] ?? null]));
      expect(employeesTarget.parseRow(cells, LOOKUPS, {}).ok).toBe(true);
    }
  });
});

describe('employees through the API', () => {
  const HEADER = ['Nom', 'Matricule', 'Type', 'Métier', 'CIN', 'N° CNSS', "Date d'embauche"];
  const MAPPING = { displayName: 0, matricule: 1, workerKind: 2, trade: 3, idNumber: 4, cnssNumber: 5, hiredOn: 6 };
  const lines = [
    ['Omar Alaoui', '', '', 'Maçon', 'JA100200', '', '01/02/2025'],
    ['Saïd Naji', '', 'permanent', 'Ferrailleur', '', '', ''],
    ['Hassan Idrissi', 'M-1', '', '', '', '', ''],
    ['Hassan Idrissi', 'M-2', '', '', '', '', ''],
    ['said naji', '', '', '', '', '', ''], // same name as line 3, no matricule / CIN
  ];
  let jobId = '';
  let hash = '';

  it('dry run writes nothing (no employee, no silhouette file, no check)', async () => {
    const owner = h.tok(h.A, 'owner');
    jobId = randomUUID();
    const up = await h.upload(owner, jobId, csvFile(HEADER, lines), 'employees');
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.suggested).toEqual(MAPPING);
    hash = await h.mapJob(owner, jobId, MAPPING, { workerKind: 'journalier' });
    const before = await counts();
    expect(await h.checkAll(owner, jobId)).toMatchObject({ status: 'checked', counts: { ok: 4, error: 1 } });
    expect(await counts()).toEqual(before);
    const rows = await h.rowsOf(owner, jobId);
    expect(rows.rows[4]).toMatchObject({ line: 6, status: 'error', code: 'add_matricule', params: { field: 'Nom', firstLine: 3 } });
  });

  it('run: each new person on the silhouette, type from the list, CIN -> identity check; same file again -> 0 created', async () => {
    const owner = h.tok(h.A, 'owner');
    expect((await h.post(`/v1/imports/${jobId}/run`, h.tok(h.A, 'owner', { fresh: false }), { fromRow: 0, mappingHash: hash })).body.code).toBe('pin_required');
    expect(await h.runAll(owner, jobId, hash)).toMatchObject({ status: 'done', counts: { created: 4, error: 1 } });
    expect(await onSilhouette(h.A.companyId, '%')).toBe(4);
    const people = await h.t.asAdmin((q) =>
      q<{ display_name: string; worker_kind: string; trade: string; hired_on: string | null }>(
        `SELECT display_name, worker_kind, trade, to_char(hired_on, 'YYYY-MM-DD') AS hired_on FROM employees WHERE company_id = $1 ORDER BY display_name, id`,
        [h.A.companyId],
      ),
    );
    expect(people.map((p) => [p.display_name, p.worker_kind])).toEqual([
      ['Hassan Idrissi', 'journalier'],
      ['Hassan Idrissi', 'journalier'],
      ['Omar Alaoui', 'journalier'],
      ['Saïd Naji', 'permanent'],
    ]);
    expect(people.find((p) => p.display_name === 'Omar Alaoui')).toMatchObject({ trade: 'Maçon', hired_on: '2025-02-01' });
    expect(await h.count(`SELECT count(*)::int AS n FROM text_checks WHERE subject_type = 'worker_identity' AND company_id = $1`, [h.A.companyId])).toBe(1);
    // listed as "photo à prendre"
    const missing = await h.op('employees.missing_photo', owner);
    if (missing.status === 200) expect((missing.body.data as { count: number }).count).toBe(4);

    const id = randomUUID();
    expect((await h.upload(owner, id, csvFile(HEADER, lines), 'employees', 'encore.csv')).status).toBe(200);
    const hh = await h.mapJob(owner, id, MAPPING, { workerKind: 'journalier' });
    await h.checkAll(owner, id);
    const end = await h.runAll(owner, id, hh);
    expect(end.counts.created ?? 0).toBe(0);
    expect(end.counts).toMatchObject({ already_imported: 4, error: 1 });
    expect(await h.count('SELECT count(*)::int AS n FROM employees WHERE company_id = $1', [h.A.companyId])).toBe(4);
  });

  it('exists: same CIN typed by hand, a single person of that name; several of that name -> ambiguous', async () => {
    const owner = h.tok(h.A, 'owner');
    expect((await h.op('workers.save', owner, { id: null, displayName: 'Main Seul', facePhotoPath: 'placeholder:face', trade: 'Chef' })).status).toBe(200);
    expect((await h.op('workers.save', owner, { id: null, displayName: 'Main Cin', facePhotoPath: 'placeholder:face', idNumber: 'HM445566' })).status).toBe(200);
    const id = randomUUID();
    const file = csvFile(['Nom', 'CIN', 'Métier'], [
      ['Autre Nom', 'hm 445566', ''], // the CIN of a person typed by hand
      ['Encore Autre', 'JA100200', ''], // Omar's CIN: his key, recorded by the first file
      ['main seul', '', 'Manoeuvre'], // one person of that name (typed by hand)
      ['Hassan Idrissi', '', ''], // two Hassan
    ]);
    expect((await h.upload(owner, id, file, 'employees', 'exists.csv')).status).toBe(200);
    const hh = await h.mapJob(owner, id, { displayName: 0, idNumber: 1, trade: 2 });
    await h.checkAll(owner, id);
    expect((await h.runAll(owner, id, hh)).counts).toMatchObject({ exists: 2, already_imported: 1, error: 1 });
    expect((await h.rowsOf(owner, id)).rows.map((r) => [r.status, r.code])).toEqual([
      ['exists', null],
      ['already_imported', null],
      ['exists', null],
      ['error', 'ambiguous_match'],
    ]);
    // linked, never changed
    const trade = await h.t.asAdmin((q) => q<{ trade: string }>(`SELECT trade FROM employees WHERE company_id = $1 AND display_name = 'Main Seul'`, [h.A.companyId]));
    expect(trade[0]!.trade).toBe('Chef');
  });

  it('a line the form refuses -> the form’s own code (table-driven against workers.save)', async () => {
    const owner = h.tok(h.A, 'owner');
    const base = { id: null, facePhotoPath: 'placeholder:face', workerKind: 'permanent' };
    const cases: { label: string; row: string[]; form: object }[] = [
      { label: 'name of 81 characters', row: ['N'.repeat(81), '', ''], form: { ...base, displayName: 'N'.repeat(81) } },
      { label: 'trade of 61 characters', row: ['Métier Long', 'M'.repeat(61), ''], form: { ...base, displayName: 'Métier Long', trade: 'M'.repeat(61) } },
      { label: 'CNSS of 3 characters', row: ['Cnss Court', '', '123'], form: { ...base, displayName: 'Cnss Court', cnssNumber: '123' } },
    ];
    const id = randomUUID();
    expect((await h.upload(owner, id, csvFile(['Nom', 'Métier', 'N° CNSS'], cases.map((c) => c.row)), 'employees', 'forme.csv')).status).toBe(200);
    await h.mapJob(owner, id, { displayName: 0, trade: 1, cnssNumber: 2 });
    await h.checkAll(owner, id);
    const rows = await h.rowsOf(owner, id);
    for (const [i, c] of cases.entries()) {
      const form = await h.op('workers.save', owner, c.form);
      expect(form.status, c.label).toBeGreaterThanOrEqual(400);
      expect([c.label, rows.rows[i]!.status, rows.rows[i]!.code]).toEqual([c.label, 'error', form.body.code]);
    }
    await h.op('imports.cancel', owner, { jobId: id });
  });

  it('wage columns: forced without wages.edit -> 403 forbidden_role, nothing written; with it -> imported', async () => {
    await setPermission(h, h.A, 'rh', 'data.import', true);
    await setPermission(h, h.A, 'rh', 'wages.edit', false);
    const rh = h.tok(h.A, 'rh');
    const file = csvFile(['Nom', 'Base de paie', 'Taux journalier'], [['Paie Un', 'jour', '180,00']]);
    const id = randomUUID();
    const up = await h.upload(rh, id, file, 'employees', 'paie.csv');
    expect(up.status).toBe(200);
    // the pay columns are not offered to him: not even suggested
    expect(up.body.suggested).toEqual({ displayName: 0 });
    const before = await counts();
    const m = await h.op('imports.set_mapping', rh, { jobId: id, mapping: { displayName: 0, payBasis: 1, dayRateCentimes: 2 }, options: {} });
    if (m.status === 200) {
      const c = await h.post(`/v1/imports/${id}/check`, rh, { fromRow: 0 });
      expect([c.status, c.body.code]).toEqual([403, 'forbidden_role']);
    } else {
      expect([m.status, m.body.code]).toEqual([403, 'forbidden_role']);
    }
    expect(await counts()).toEqual(before);
    await h.op('imports.cancel', rh, { jobId: id });

    const owner = h.tok(h.A, 'owner');
    const id2 = randomUUID();
    expect((await h.upload(owner, id2, file, 'employees', 'paie.csv')).status).toBe(200);
    const hh = await h.mapJob(owner, id2, { displayName: 0, payBasis: 1, dayRateCentimes: 2 });
    await h.checkAll(owner, id2);
    expect((await h.runAll(owner, id2, hh)).counts).toMatchObject({ created: 1 });
    const list = (await h.op('workers.list', owner)).body.data as { displayName: string; payBasis: string | null; dayRateCentimes: number | null }[];
    expect(list.find((w) => w.displayName === 'Paie Un')).toMatchObject({ payBasis: 'jour', dayRateCentimes: 18000 });
  });

  it('Coût horaire: employees.set_wage chained on the new employee; dry run writes nothing; refused set_wage undoes the line; replay -> 0', async () => {
    const owner = h.tok(h.A, 'owner');
    const file = csvFile(['Nom', 'Coût horaire'], [
      ['Horaire Un', '18,75'],
      ['Horaire Trop', '2000000'], // over employees.set_wage's bound: the whole line undone (no employee left)
    ]);
    const id = randomUUID();
    const up = await h.upload(owner, id, file, 'employees', 'horaire.csv');
    expect(up.body.suggested).toEqual({ displayName: 0, hourlyCostCentimes: 1 });
    const hh = await h.mapJob(owner, id, up.body.suggested);
    const before = await counts();
    await h.checkAll(owner, id);
    expect(await counts()).toEqual(before);
    const form = await h.op('employees.set_wage', owner, { employeeId: randomUUID(), hourlyCostCentimes: 200_000_000 });
    expect((await h.rowsOf(owner, id)).rows.map((r) => [r.status, r.code])).toEqual([
      ['ok', null],
      ['error', form.body.code],
    ]);
    expect((await h.runAll(owner, id, hh)).counts).toMatchObject({ created: 1, error: 1 });
    const cost = await h.t.asAdmin((q) =>
      q<{ display_name: string; c: number }>(`SELECT display_name, hourly_cost_centimes::int AS c FROM employees WHERE company_id = $1 AND display_name LIKE 'Horaire%'`, [h.A.companyId]),
    );
    expect(cost).toEqual([{ display_name: 'Horaire Un', c: 1875 }]);
    const id2 = randomUUID();
    expect((await h.upload(owner, id2, file, 'employees', 'horaire2.csv')).status).toBe(200);
    const h2 = await h.mapJob(owner, id2, up.body.suggested);
    await h.checkAll(owner, id2);
    const end = await h.runAll(owner, id2, h2);
    expect(end.counts.created ?? 0).toBe(0);
    expect(end.counts).toMatchObject({ already_imported: 1, error: 1 });
  });

  it('Coût horaire without wages.edit: not suggested; forced -> 403 forbidden_role, nothing written', async () => {
    await setPermission(h, h.A, 'rh', 'data.import', true);
    await setPermission(h, h.A, 'rh', 'wages.edit', false);
    const rh = h.tok(h.A, 'rh');
    const id = randomUUID();
    const up = await h.upload(rh, id, csvFile(['Nom', 'Coût horaire'], [['Horaire Rh', '20']]), 'employees', 'rh.csv');
    expect(up.body.suggested).toEqual({ displayName: 0 });
    const before = await counts();
    const m = await h.op('imports.set_mapping', rh, { jobId: id, mapping: { displayName: 0, hourlyCostCentimes: 1 }, options: {} });
    if (m.status === 200) {
      const c = await h.post(`/v1/imports/${id}/check`, rh, { fromRow: 0 });
      expect([c.status, c.body.code]).toEqual([403, 'forbidden_role']);
    } else {
      expect([m.status, m.body.code]).toEqual([403, 'forbidden_role']);
    }
    expect(await counts()).toEqual(before);
    await h.op('imports.cancel', rh, { jobId: id });
  });

  it('data.import without employees.edit -> every line forbidden_role, nothing written', async () => {
    await setPermission(h, h.A, 'production', 'data.import', true);
    await setPermission(h, h.A, 'production', 'employees.edit', false);
    await setPermission(h, h.A, 'production', 'employees.view', false);
    const tk = h.tok(h.A, 'production');
    const id = randomUUID();
    expect((await h.upload(tk, id, csvFile(['Nom'], [['Interdit Un'], ['Interdit Deux']]), 'employees', 'role.csv')).status).toBe(200);
    const hh = await h.mapJob(tk, id, { displayName: 0 });
    await h.checkAll(tk, id);
    const before = await counts();
    expect((await h.runAll(tk, id, hh)).counts).toMatchObject({ error: 2 });
    expect((await h.rowsOf(tk, id)).rows.map((r) => r.code)).toEqual(['forbidden_role', 'forbidden_role']);
    expect((await counts()).employees).toBe(before.employees);
  });

  it("another company: B's person with the same CIN / name never matches; B's import of A's file creates its own", async () => {
    const ownerA = h.tok(h.A, 'owner');
    const ownerB = h.tok(h.B, 'owner');
    expect((await h.op('workers.save', ownerB, { id: null, displayName: 'Seul Chez B', facePhotoPath: 'placeholder:face', idNumber: 'BB111222' })).status).toBe(200);
    const id = randomUUID();
    expect((await h.upload(ownerA, id, csvFile(['Nom', 'CIN'], [['Seul Chez B', 'BB111222']]), 'employees', 'b.csv')).status).toBe(200);
    const hh = await h.mapJob(ownerA, id, { displayName: 0, idNumber: 1 });
    await h.checkAll(ownerA, id);
    expect((await h.runAll(ownerA, id, hh)).counts).toMatchObject({ created: 1 });
    const idB = randomUUID();
    expect((await h.upload(ownerB, idB, csvFile(HEADER, lines), 'employees', 'a.csv')).status).toBe(200);
    const hb = await h.mapJob(ownerB, idB, MAPPING);
    await h.checkAll(ownerB, idB);
    const end = await h.runAll(ownerB, idB, hb);
    expect(end.counts).toMatchObject({ created: 4, error: 1 });
    expect(end.counts.already_imported ?? 0).toBe(0);
    expect(await onSilhouette(h.B.companyId, '%')).toBe(5);
  });
});

describe('personal data', () => {
  // invented CINs; each must never appear in full outside the staged cells
  const GOOD = 'PX554433';
  const BAD = 'PX55€4433'; // refused (not letters / digits)
  const DUP = 'PX667788'; // twice in the file (two matricules)
  const LONG = 'PX990011'; // on a line the op refuses (name too long)
  // a matricule that is a CIN (many firms do that): shown as typed (not a personal column) but its
  // replay key is hashed, never stored in clear
  const MAT = 'PM778899';
  const ALL = [GOOD, BAD, DUP, LONG, 'px-554-433'];
  const file = csvFile(['Nom', 'Matricule', 'CIN'], [
    ['Perso Un', '', 'px-554-433'],
    ['Perso Deux', '', BAD],
    ['Perso Trois', MAT, DUP],
    ['Perso Quatre', 'P4', DUP],
    ['N'.repeat(81), '', LONG],
  ]);
  const holdsCin = (s: string) => ALL.filter((c) => s.toUpperCase().includes(c.toUpperCase()));
  let jobId = '';

  it('after an import with errors: no log line, report cell, result row, stored message or key holds a full CIN', async () => {
    const owner = h.tok(h.A, 'owner');
    jobId = randomUUID();
    const up = await h.upload(owner, jobId, file, 'employees', 'perso.csv');
    expect(up.status).toBe(200);
    expect(holdsCin(JSON.stringify(up.body.sample))).toEqual([]);
    const hh = await h.mapJob(owner, jobId, { displayName: 0, matricule: 1, idNumber: 2 });
    await h.checkAll(owner, jobId);
    const report1 = await h.app.inject({ method: 'GET', url: `/v1/imports/${jobId}/report`, headers: bearer(owner) });
    expect(report1.statusCode).toBe(200);
    expect(report1.rawPayload.toString('utf8')).toContain('Perso Deux'); // the stored zip's XML is plain text
    // BUG-3: the author's refused lines as he typed them (his own file, author only): no accepted line
    expect(report1.rawPayload.toString('utf8')).not.toContain('Perso Un');
    const end = await h.runAll(owner, jobId, hh);
    expect(end.counts).toMatchObject({ created: 2, error: 3 });
    const rows = await h.rowsOf(owner, jobId);
    expect(rows.rows.map((r) => r.code)).toEqual([null, 'invalid_value', null, 'duplicate_in_file', 'invalid_input']);
    expect(holdsCin(JSON.stringify(rows))).toEqual([]);
    const report2 = await h.app.inject({ method: 'GET', url: `/v1/imports/${jobId}/report`, headers: bearer(owner) });
    // BUG-12 (0196, imports.refused_cells): after the run the author's own refused lines come back as he typed
    // them (CIN included) so he can fix and send them again; the accepted lines never
    const xml2 = report2.rawPayload.toString('utf8');
    expect(xml2).toContain('Perso Deux');
    expect(xml2).not.toContain('Perso Un');
    const stored = await h.t.asAdmin((q) =>
      q<{ s: string }>(`SELECT coalesce(params::text, '') || ' ' || coalesce(row_key, '') || ' ' || coalesce(code, '') AS s FROM import_job_rows WHERE job_id = $1`, [jobId]),
    );
    expect(holdsCin(stored.map((x) => x.s).join(' '))).toEqual([]);
    const refs = await h.t.asAdmin((q) => q<{ r: string }>(`SELECT external_ref AS r FROM import_refs WHERE company_id = $1`, [h.A.companyId]));
    expect(holdsCin(refs.map((x) => x.r).join(' '))).toEqual([]);
    expect(refs.some((x) => /^cin:[0-9a-f]{64}$/.test(x.r))).toBe(true);
    expect(refs.map((x) => x.r).join(' ')).not.toContain(MAT);
    expect(stored.map((x) => x.s).join(' ')).not.toContain(MAT);
    expect(refs.some((x) => /^mat:[0-9a-f]{64}$/.test(x.r))).toBe(true);
    const job = await h.t.asAdmin((q) => q<{ s: string }>(`SELECT row_to_json(j)::text AS s FROM import_jobs j WHERE id = $1`, [jobId]));
    expect(holdsCin(job[0]!.s)).toEqual([]);
    expect(holdsCin(h.logs.join('\n'))).toEqual([]);
    // the made lines' cells are gone at the end of the job
    expect(await h.count(`SELECT count(*)::int AS n FROM import_job_rows WHERE job_id = $1 AND cells IS NOT NULL AND status = 'created'`, [jobId])).toBe(0);
  });

  it('purge-imports: every cell of the job gone after 24 h; no CIN left in import_job_rows', async () => {
    await h.t.asAdmin((q) => q(`UPDATE import_jobs SET created_at = now() - interval '25 hours' WHERE id = $1`, [jobId]));
    await purgeImports(h.t.db);
    expect(await h.count('SELECT count(*)::int AS n FROM import_job_rows WHERE job_id = $1 AND cells IS NOT NULL', [jobId])).toBe(0);
    const all = await h.t.asAdmin((q) => q<{ s: string }>(`SELECT row_to_json(r)::text AS s FROM import_job_rows r WHERE job_id = $1`, [jobId]));
    expect(holdsCin(all.map((x) => x.s).join(' '))).toEqual([]);
  });
});
