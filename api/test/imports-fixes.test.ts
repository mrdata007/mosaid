// Fix round 2026-11-20 (QA of the Excel / CSV imports), through the API with the real IMPORT_TARGETS.
// Invented companies and values only; files built in the test.
//   BUG-3  the refused-lines file: only the refused lines, their cells as typed (mapped columns, file
//          order) + one reason column; re-sent, it maps itself again
//   BUG-4  footer lines ("TOTAL", "Sous-total", "Total clients exportés" under an empty line) skipped
//   S2-1   "TOTAL QUARTZ 5W30", "Total Energies 20L", "Total Maroc" are lines, not footers
//   S2-2   "Montant TTC" never taken for "Reste à payer" by itself; a file note when mapped beside "Réglé"
//   BUG-8  "valeur refusée" names the column, with the value and the limit
//   BUG-11 an abandoned test no longer blocks the open-jobs quota
//   S3-1   the clean-up of abandoned tests never stops a job that went importing after the list
//   BUG-12 a personal column no field of the target can take is never stored
import { randomUUID } from 'node:crypto';
import { CUSTOMERS_IMPORT_META, STOCK_OPENING_IMPORT_META, importMessage } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { runOp, type Session, type SessionResolver } from '../src/executor.js';
import { ABANDONED_AFTER_MS, expireAbandoned, fileNotes, footerLines, inputIssue } from '../src/imports/engine.js';
import { suggestMapping } from '../src/imports/jobs.js';
import { parseUpload } from '../src/imports/parse.js';
import { REASON_HEADER, reportRow, templateFileName } from '../src/imports/routes.js';
import { customersTarget } from '../src/imports/targets/customers.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';
import { csvFile, startHarness, type Harness } from './fixtures/imports-harness.js';
import { bearer } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(['Import Corrections A', 'Import Corrections B']);
});
afterAll(async () => {
  await h.close();
});

const report = async (token: string, jobId: string) => {
  const res = await h.app.inject({ method: 'GET', url: `/v1/imports/${jobId}/report`, headers: bearer(token) });
  return { status: res.statusCode, bytes: res.rawPayload };
};
const statuses = async (token: string) => {
  const r = await h.op('imports.list', token);
  return new Map((r.body.data as { id: string; status: string }[]).map((j) => [j.id, j.status]));
};

describe('BUG-3 / BUG-12: the refused-lines file and the stored cells', () => {
  const HEADER = ['Nom', 'ICE', 'Ville', 'CIN gérant', 'Notes'];
  const LINES = [
    ['Bon Un', '001234567000189', 'Rabat', 'AB123456', 'note 1'],
    ['Mauvais ICE', '00123456700009', 'Fès', 'CD123456', 'note 2'], // 14 digits: refused
    ['', '001234567000289', 'Fès', 'EF123456', 'note 3'], // no name: refused
    ['Bon Deux', '', 'Tanger', '', ''],
  ];
  let jobId = '';

  it('a personal column no customer field can take is never stored; the others are', async () => {
    const owner = h.tok(h.A, 'owner');
    jobId = randomUUID();
    const up = await h.upload(owner, jobId, csvFile(HEADER, LINES), 'customers', 'clients-corrections.csv');
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    // the screen's preview still shows the column (masked), so the user sees what he sent
    expect(up.body.sample[0]![3]).toBe('••••••56');
    const stored = await h.t.asAdmin((q) => q<{ cells: unknown[] }>('SELECT cells FROM import_job_rows WHERE job_id = $1 ORDER BY line', [jobId]));
    expect(stored.map((r) => r.cells[3])).toEqual([null, null, null, null]);
    expect(stored.map((r) => r.cells[4])).toEqual(['note 1', 'note 2', 'note 3', null]);
    expect(JSON.stringify(stored)).not.toMatch(/[A-Z]{2}123456/);
  });

  it('after the test: only the refused lines, their cells as typed in the mapped columns, + the reason', async () => {
    const owner = h.tok(h.A, 'owner');
    await h.mapJob(owner, jobId, { name: 0, ice: 1, city: 2 });
    await h.checkAll(owner, jobId);
    const r = await report(owner, jobId);
    expect(r.status).toBe(200);
    const sheet = await parseUpload(r.bytes, { maxRows: 5000 });
    expect(sheet.headers).toEqual(['Nom', 'ICE', 'Ville', REASON_HEADER]);
    expect(sheet.rows.map((x) => x.slice(0, 3))).toEqual([
      ['Mauvais ICE', '00123456700009', 'Fès'],
      [null, '001234567000289', 'Fès'],
    ]);
    expect(sheet.rows.map((x) => x[3])).toEqual(['ligne 3 : ICE : valeur illisible (00123456700009) — 14 chiffres au lieu de 15', 'ligne 4 : Nom est obligatoire']);
    // no accepted line, no empty line, no unmapped column
    expect(r.bytes.toString('utf8')).not.toContain('Bon Un');
    expect(r.bytes.toString('utf8')).not.toContain('note 2');
    // fixed and sent again, the file maps itself (the reason column stays unused)
    const again = suggestMapping(CUSTOMERS_IMPORT_META, sheet.headers);
    expect(again.suggested).toEqual({ name: 0, ice: 1, city: 2 });
    expect(again.unused).toEqual([REASON_HEADER]);
  });

  it('after the run: still only the refused lines; another person gets 404', async () => {
    const owner = h.tok(h.A, 'owner');
    const hash = (await h.op('imports.get', owner, { jobId })).body.data as { mappingHash: string };
    await h.runAll(owner, jobId, hash.mappingHash);
    const sheet = await parseUpload((await report(owner, jobId)).bytes, { maxRows: 5000 });
    expect(sheet.rows.map((x) => x[0])).toEqual(['Mauvais ICE', null]);
    expect((await report(h.tok(h.A, 'admin'), jobId)).status).toBe(404);
    expect((await report(h.tok(h.B, 'owner'), jobId)).status).toBe(404);
  });

  it('reportRow / template names', () => {
    expect(reportRow({ line: 7, cells: ['A', null], code: 'required_missing', params: { field: 'Nom' }, warnings: [] }, 3)).toEqual(['A', null, null, 'ligne 7 : Nom est obligatoire']);
    expect(templateFileName("Factures clients impayées d'ouverture")).toBe('modele-factures-clients-impayees-d-ouverture.xlsx');
    expect(templateFileName('Clients')).toBe('modele-clients.xlsx');
  });
});

describe('BUG-4: total and footer lines are skipped, never created', () => {
  it('footerLines: TOTAL / Sous-total (numbers beside them) anywhere; a note under an empty line at the end; name-only lines in the data stay', () => {
    const meta = CUSTOMERS_IMPORT_META;
    const head = { mapping: { name: 0, ice: 1, paymentTermsDays: 2 }, rowCount: 8 };
    const rows = [
      { line: 2, cells: ['Atlas', '001234567000189', 30] },
      { line: 3, cells: ['Seul Nom', null, null] }, // a customer with only a name: a line
      { line: 4, cells: ['Sous-total', null, 30] },
      { line: 5, cells: ['Total Maroc', '001234567000289', null] }, // a company named Total, with its ICE: a line
      { line: 6, cells: ['TOTAL', null, null] },
      { line: 7, cells: [null, null, null] },
      { line: 8, cells: ['Fichier exporté le 12/11/2026', null, null] },
      { line: 9, cells: ['Total clients exportés', null, null] },
    ];
    expect([...footerLines(meta, head, rows)]).toEqual([
      [4, 'Sous-total'],
      [6, 'TOTAL'],
      [9, 'Total clients exportés'],
      [7, ''],
      [8, 'Fichier exporté le 12/11/2026'],
    ]);
    // without the empty line, name-only lines at the end are customers
    expect([...footerLines(meta, { ...head, rowCount: 3 }, rows.slice(0, 2).concat([{ line: 4, cells: ['Autre Seul', null, null] }]))]).toEqual([]);
    // a chunk that does not end the file: no tail rule
    expect([...footerLines(meta, { ...head, rowCount: 100 }, rows.slice(5))]).toEqual([[9, 'Total clients exportés']]);
  });

  it('S2-1: a product or a company whose name starts with "Total" is a line, never a footer', () => {
    // stock opening: item + quantity
    const stockHead = { mapping: { item: 0, qty: 1 }, rowCount: 6 };
    const stock = [
      { line: 2, cells: ['Huile Castrol', 10] },
      { line: 3, cells: ['TOTAL QUARTZ 5W30', 12] },
      { line: 4, cells: ['Total Energies 20L', 4] },
      { line: 5, cells: ['Totalgaz bouteille', 7] },
      { line: 6, cells: ['TOTAL', 33] },
    ];
    expect([...footerLines(STOCK_OPENING_IMPORT_META, stockHead, stock)]).toEqual([[6, 'TOTAL']]);
    // customers: name + payment terms
    const custHead = { mapping: { name: 0, paymentTermsDays: 1 }, rowCount: 3 };
    const cust = [
      { line: 2, cells: ['Atlas', 30] },
      { line: 3, cells: ['Total Maroc', 30] },
    ];
    expect([...footerLines(CUSTOMERS_IMPORT_META, custHead, cust)]).toEqual([]);
  });

  it('S2-1: pure total labels (generic words, ":" and a number allowed) are footers; anything else is kept', () => {
    const head = { mapping: { item: 0, qty: 1 }, rowCount: 100 };
    const labels = ['Total', 'TOTAL', 'Sous-total', 'sous total', 'Total général', 'Totaux', 'Grand total', 'Total HT', 'Total TTC :', 'Total articles', 'Total clients exportés', 'Total fournisseurs', 'Total : 12', 'Total (3 lignes)', 'Montant total'];
    const pure = labels.map((l, i) => ({ line: i + 2, cells: [l, 5] }));
    expect([...footerLines(STOCK_OPENING_IMPORT_META, head, pure)].map(([, l]) => l)).toEqual(labels);
    const names = ['Total Energies', 'TOTAL QUARTZ 5W30', 'Total Maroc', 'Total 20L', 'Totalgaz', 'Total HT Atlas', 'Sous-total peinture blanche'];
    const kept = names.map((l, i) => ({ line: i + 2, cells: [l, 5] }));
    expect([...footerLines(STOCK_OPENING_IMPORT_META, head, kept)]).toEqual([]);
  });

  it('S2-1: a total label beside a filled identifier (code, ICE) is a line', () => {
    const head = { mapping: { name: 0, ice: 1, taxId: 2 }, rowCount: 100 };
    const rows = [
      { line: 2, cells: ['Total', '001234567000289', null] },
      { line: 3, cells: ['TOTAL', null, '12345678'] },
      { line: 4, cells: ['TOTAL', null, null] },
    ];
    expect([...footerLines(CUSTOMERS_IMPORT_META, head, rows)]).toEqual([[4, 'TOTAL']]);
  });

  it('through the API: the test marks them, the run creates nothing for them, the refused-lines file leaves them out', async () => {
    const owner = h.tok(h.A, 'owner');
    const id = randomUUID();
    const file = csvFile(
      ['Nom', 'ICE', 'Ville', 'Délai de paiement (jours)'],
      [
        ['Pied Atlas', '001234567000389', 'Rabat', '30'],
        ['Sous-total', '', '', '30'],
        ['Pied Seul', '', '', ''],
        ['', '', '', ''],
        ['Total clients exportés', '', '', ''],
      ],
    );
    expect((await h.upload(owner, id, file, 'customers', 'pied.csv')).status).toBe(200);
    const hash = await h.mapJob(owner, id, { name: 0, ice: 1, city: 2, paymentTermsDays: 3 });
    expect((await h.checkAll(owner, id)).counts).toEqual({ ok: 3, warning: 2 });
    const rows = await h.rowsOf(owner, id);
    expect(rows.rows.map((r) => [r.line, r.status, r.code])).toEqual([
      [2, 'ok', null],
      [3, 'warning', 'footer_skipped'],
      [4, 'ok', null],
      [5, 'ok', 'blank_line'], // BUG-7: an empty line is skipped without a word
      [6, 'warning', 'footer_skipped'],
    ]);
    expect(importMessage('footer_skipped', rows.rows[4]!.params as never)).toBe('ligne ignorée : ligne de total ou de bas de tableau (« Total clients exportés »), pas une fiche');
    const end = await h.runAll(owner, id, hash);
    expect(end.counts).toMatchObject({ created: 2 });
    const names = await h.t.asAdmin((q) => q<{ name: string }>(`SELECT name FROM customers WHERE company_id = $1 AND (name LIKE 'Pied%' OR name ILIKE '%total%') ORDER BY name`, [h.A.companyId]));
    expect(names.map((n) => n.name)).toEqual(['Pied Atlas', 'Pied Seul']);
    // nothing refused: the refused-lines file has its header line only
    const xml = (await report(owner, id)).bytes.toString('utf8');
    expect(xml).toContain(REASON_HEADER);
    for (const v of ['Sous-total', 'Total clients', 'Pied']) expect(xml).not.toContain(v);
  });
});

describe('S2-2: "Montant TTC" taken for the open amount beside a paid column', () => {
  it('upload: not suggested; mapped by hand with "Réglé" left out, the check answers a file note; on "Reste dû" none', async () => {
    const owner = h.tok(h.A, 'owner');
    const options = { cutoverDate: '2025-12-31', expectedTotalCentimes: 100_000 };
    const id = randomUUID();
    const file = csvFile(['N° facture', 'Client', 'Date', 'Montant TTC', 'Réglé', 'Reste dû'], [['TTC-1', 'Client Inconnu TTC', '2025-11-30', '1000,00', '400,00', '600,00']]);
    const up = await h.upload(owner, id, file, 'customer_open_items', 'ouverture.csv');
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.suggested).toMatchObject({ amount: 5 });
    // mapped by hand on the TTC column: warned
    await h.mapJob(owner, id, { reference: 0, partner: 1, date: 2, amount: 3 }, options);
    const checked = await h.checkAll(owner, id);
    const totalNote = { code: 'totals_mismatch', params: { fileTotal: '0,00', expected: '1 000,00' } }; // unresolved customer
    // no devise / statut / type column in the file: the file note says so too (open_file_unchecked)
    expect(checked.fileNotes).toEqual([{ code: 'open_amount_is_ttc', params: { column: 'Montant TTC', paid: 'Réglé' } }, { code: 'open_file_unchecked', params: null }, totalNote]);
    expect(importMessage('open_amount_is_ttc', checked.fileNotes![0]!.params!)).toMatch(/^attention : « Reste à payer » est lu dans la colonne « Montant TTC »/);
    // the same file mapped on the remaining column (a new upload: unmapped cells are dropped at the first test): no note
    const id2 = randomUUID();
    expect((await h.upload(owner, id2, file, 'customer_open_items', 'ouverture-2.csv')).status).toBe(200);
    await h.mapJob(owner, id2, { reference: 0, partner: 1, date: 2, amount: 5 }, options);
    expect((await h.checkAll(owner, id2)).fileNotes).toEqual([{ code: 'open_file_unchecked', params: null }, totalNote]);
  });

  it('fileNotes: only for the opening-invoice targets', () => {
    const headers = ['N° facture', 'Client', 'Date', 'Total TTC', 'Payé'];
    const mapping = { reference: 0, partner: 1, date: 2, amount: 3 };
    expect(fileNotes({ target: 'customer_open_items', headers, mapping })).toEqual([{ code: 'open_amount_is_ttc', params: { column: 'Total TTC', paid: 'Payé' } }, { code: 'open_file_unchecked', params: null }]);
    expect(fileNotes({ target: 'customers', headers, mapping })).toEqual([]);
  });
});

describe('BUG-8: "valeur refusée" names the column', () => {
  it('inputIssue: the op schema refusal mapped to the file column, with the value and the limit', () => {
    // The name's 120 limit is now checked at parse time (#114: a row issue); a delay of 5000 days still passes parseRow and is refused by the op schema.
    const lookups = { byIce: new Map(), byName: new Map() };
    const cells = { name: 'Délai Long', paymentTermsDays: '5000' };
    const p = customersTarget.parseRow(cells, lookups, {});
    if (!p.ok) throw new Error('parse');
    const issue = inputIssue({ registry: REGISTRY }, customersTarget, cells, customersTarget.steps(p.record, lookups, {}));
    expect(issue).toEqual({ code: 'invalid_input', params: { field: 'Délai de paiement (jours)', value: '5000', reason: '3650 au plus' } });
    expect(importMessage(issue!.code, issue!.params)).toBe('Délai de paiement (jours) : valeur refusée (5000) — 3650 au plus');
  });

  it('an oversized name is refused at parse time (#114), naming the column, the length and the limit', () => {
    const p = customersTarget.parseRow({ name: 'N'.repeat(121) }, { byIce: new Map(), byName: new Map() }, {});
    expect(p.ok).toBe(false);
    if (p.ok) return;
    expect(p.issues[0]).toEqual({ code: 'invalid_input', params: { field: 'Nom', length: 121, max: 120 } });
  });

  it('through the API: the form code stays (invalid_input), the line names the column', async () => {
    const owner = h.tok(h.A, 'owner');
    const id = randomUUID();
    const file = csvFile(['Nom', 'Délai de paiement (jours)'], [['N'.repeat(121), ''], ['Délai Long', '5000']]);
    expect((await h.upload(owner, id, file, 'customers', 'longs.csv')).status).toBe(200);
    await h.mapJob(owner, id, { name: 0, paymentTermsDays: 1 });
    await h.checkAll(owner, id);
    const rows = await h.rowsOf(owner, id);
    expect(rows.rows.map((r) => [r.code, r.params?.field, r.params?.reason ?? `${r.params?.length}/${r.params?.max}`])).toEqual([
      ['invalid_input', 'Nom', '121/120'], // refused at parse time (#114): column, length, limit
      ['invalid_input', 'Délai de paiement (jours)', '3650 au plus'], // refused by the op schema: column, value, limit
    ]);
    await h.op('imports.cancel', owner, { jobId: id });
  });
});

describe('BUG-11: abandoned tests do not hold the open-jobs quota', () => {
  it('a new file for the same target replaces the caller’s unrun tests; fresh tests of another target still count', async () => {
    const owner = h.tok(h.B, 'owner');
    const old = [randomUUID(), randomUUID(), randomUUID()];
    for (const [i, id] of old.entries()) expect((await h.upload(owner, id, csvFile(['Nom'], [[`Quota ${i}`]]), 'customers', `q${i}.csv`)).status).toBe(200);
    await h.mapJob(owner, old[0]!, { name: 0 });
    await h.checkAll(owner, old[0]!); // a finished test, never run: abandoned too
    // another target: the three fresh customer tests are kept -> quota
    const other = await h.upload(owner, randomUUID(), csvFile(['Nom'], [['Fournisseur Quota']]), 'suppliers', 'f.csv');
    expect([other.status, other.body.code]).toEqual([409, 'quota_exceeded']);
    // same target: they are ended and the new file goes in
    const fresh = randomUUID();
    expect((await h.upload(owner, fresh, csvFile(['Nom'], [['Quota Nouveau']]), 'customers', 'n.csv')).status).toBe(200);
    const st = await statuses(owner);
    expect(old.map((id) => st.get(id))).toEqual(['cancelled', 'cancelled', 'cancelled']);
    expect(st.get(fresh)).toBe('uploaded');
    // their cells are gone with them
    expect(await h.count('SELECT count(*)::int AS n FROM import_job_rows WHERE job_id = ANY($1::uuid[]) AND cells IS NOT NULL', [old])).toBe(0);
  });

  it('another target: only once older than ABANDONED_AFTER_MS; another person’s and an importing job never', async () => {
    const owner = h.tok(h.B, 'owner');
    const colleague = h.tok(h.B, 'admin');
    // B now holds 1 open customers test (above); add one of a colleague's and one supplier test
    const mine = randomUUID();
    expect((await h.upload(owner, mine, csvFile(['Nom'], [['Ancien Test']]), 'suppliers', 'a.csv')).status).toBe(200);
    const his = randomUUID();
    const hisUp = await h.upload(colleague, his, csvFile(['Nom'], [['Test Collègue']]), 'customers', 'c.csv');
    expect(hisUp.status, JSON.stringify(hisUp.body)).toBe(200);
    // 3 open: an employees file is refused while they are fresh
    expect((await h.upload(owner, randomUUID(), csvFile(['Nom'], [['Employé Quota']]), 'employees', 'e.csv')).body.code).toBe('quota_exceeded');
    // the caller's own tests grow old: they are ended, the colleague's stays
    await h.t.asAdmin((q) => q(`UPDATE import_jobs SET created_at = now() - make_interval(secs => $2::int) WHERE company_id = $1 AND created_by = $3`, [h.B.companyId, ABANDONED_AFTER_MS / 1000 + 60, h.B.userIds.owner]));
    const e = randomUUID();
    expect((await h.upload(owner, e, csvFile(['Nom'], [['Employé Quota']]), 'employees', 'e.csv')).status).toBe(200);
    const st = await statuses(owner);
    expect(st.get(mine)).toBe('cancelled');
    expect(st.get(his)).toBe('uploaded');
    expect(st.get(e)).toBe('uploaded');
  });
});

describe('S3-1: the clean-up of abandoned tests never cancels a run started meanwhile', () => {
  it('a job listed as checked that went importing before its turn is left alone; the other unrun one is ended', async () => {
    await h.t.asAdmin((q) => q(`UPDATE import_jobs SET status = 'cancelled' WHERE company_id = $1 AND status NOT IN ('done', 'cancelled', 'expired')`, [h.A.companyId]));
    const owner = h.tok(h.A, 'owner');
    const racing = randomUUID();
    const idle = randomUUID();
    expect((await h.upload(owner, racing, csvFile(['Nom'], [['Course Un']]), 'customers', 'r.csv')).status).toBe(200);
    expect((await h.upload(owner, idle, csvFile(['Nom'], [['Course Deux']]), 'customers', 'i.csv')).status).toBe(200);
    await h.mapJob(owner, racing, { name: 0 });
    await h.checkAll(owner, racing);
    // the same people as the harness; before the 2nd op (after imports.list), "racing" starts importing
    let calls = 0;
    const sessions: SessionResolver = async (_c, token) => {
      const [companyId, role] = token.split('.') as [string, Role];
      const co = [h.A, h.B].find((c) => c.companyId === companyId)!;
      const s: Session = { userId: co.userIds[role], companyId, deviceId: co.deviceId, isShop: false, pinVerifiedAt: new Date() };
      return s;
    };
    const pool = {
      async connect() {
        calls++;
        if (calls === 2) await h.t.asAdmin((q) => q(`UPDATE import_jobs SET status = 'importing' WHERE id = $1`, [racing]));
        return h.pool.connect();
      },
      end: async () => {},
    };
    const deps = { exec: { pool, sessions, now: () => new Date() }, registry: REGISTRY, targets: new Map(), log: () => {} };
    expect(await expireAbandoned(deps, owner, randomUUID(), 'customers')).toBe(1);
    const st = await statuses(owner);
    expect(st.get(racing)).toBe('importing');
    expect(st.get(idle)).toBe('cancelled');
    expect(await h.count('SELECT count(*)::int AS n FROM import_job_rows WHERE job_id = $1 AND cells IS NOT NULL', [racing])).toBe(1);
    // the internal op answers ended: false on it, and is never public
    const op = INTERNAL_REGISTRY.get('imports.expire_unrun')!;
    expect(await runOp(deps.exec, op, owner, { jobId: racing })).toEqual({ ended: false });
    expect(REGISTRY.has('imports.expire_unrun')).toBe(false);
    expect((await h.op('imports.expire_unrun', owner, { jobId: racing })).status).toBe(404);
    await h.t.asAdmin((q) => q(`UPDATE import_jobs SET status = 'cancelled' WHERE id = $1`, [racing]));
  });
});
