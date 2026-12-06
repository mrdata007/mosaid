// Import target T1 "Clients" / "Fournisseurs" (plan 2026-11-19 §3 T1, §7; 0197 legal ids) through the
// API with the real IMPORT_TARGETS. Invented companies and values only; files built in the test.
//   - pure rules: ICE padded (warning) / refused with the digit count; phone 9 digits padded (warning);
//     IF / RC / Patente refused outside the bounds, unusual length = warning; RC without city = warning
//   - headers: RC / IF / Patente / ICE / ville du RC synonyms (French, Arabic) resolve; templates
//     download and re-read with every column auto-mapped
//   - a line the form refuses -> the form's own code (table-driven, against customers.create itself)
//   - dry run writes nothing; run creates with the legal ids, each partner opens its Checker check
//   - same file twice -> 0 created; exists (ICE, one name) / ambiguous (several names); duplicates in
//     the file; another company's partners never match; a caller without partners.edit -> forbidden_role
import { randomUUID } from 'node:crypto';
import { CUSTOMERS_IMPORT_META, importMessage, LEGAL_ID_HEADER_SYNONYMS, SUPPLIERS_IMPORT_META, type ImportCell } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { suggestMapping } from '../src/imports/jobs.js';
import { parseUpload } from '../src/imports/parse.js';
import { customersTarget } from '../src/imports/targets/customers.js';
import type { PartnerLookups } from '../src/imports/targets/partners.js';
import { writeXlsx } from '../src/imports/xlsx-write.js';
import { csvFile, setPermission, startHarness, type Harness } from './fixtures/imports-harness.js';
import { bearer } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(['Import Partenaires A', 'Import Partenaires B']);
});
afterAll(async () => {
  await h.close();
});

const NO_LOOKUPS: PartnerLookups = { byIce: new Map(), byName: new Map() };
const parse = (cells: Record<string, ImportCell>, lookups: PartnerLookups = NO_LOOKUPS) => customersTarget.parseRow(cells, lookups, {});

const HEADER = ['Nom', 'ICE', 'IF', 'N° RC', 'Ville du RC', 'Patente', 'Adresse', 'Ville', 'Téléphone', 'Délai de paiement (jours)'];
const MAPPING = { name: 0, ice: 1, taxId: 2, tradeRegister: 3, tradeRegisterCity: 4, professionalTax: 5, address: 6, city: 7, phone: 8, paymentTermsDays: 9 };
const counts = async () => ({
  customers: await h.count('SELECT count(*)::int AS n FROM customers'),
  suppliers: await h.count('SELECT count(*)::int AS n FROM suppliers'),
  checks: await h.count('SELECT count(*)::int AS n FROM text_checks'),
  refs: await h.count('SELECT count(*)::int AS n FROM import_refs'),
  audit: await h.count('SELECT count(*)::int AS n FROM audit_log'),
});

describe('pure line rules', () => {
  it('ICE: a number cell padded back with a warning; a 14-digit text refused with the count; spaces / dots removed', () => {
    const a = parse({ name: 'Atlas', ice: 1234567000089 });
    expect(a).toMatchObject({ ok: true, key: 'ice:001234567000089', record: { ice: '001234567000089' }, warnings: [{ code: 'ice_padded' }] });
    const b = parse({ name: 'Atlas', ice: '00123456700008' });
    expect(b).toEqual({ ok: false, issues: [{ code: 'invalid_value', params: { field: 'ICE', value: '00123456700008', reason: '14 chiffres au lieu de 15' } }] });
    expect(parse({ name: 'Atlas', ice: '001 234.567-000089' })).toMatchObject({ ok: true, record: { ice: '001234567000089' } });
    expect(parse({ name: 'Atlas', ice: 'ABC' })).toMatchObject({ ok: false, issues: [{ code: 'invalid_value', params: { field: 'ICE' } }] });
  });

  it('phone: a 9-digit number cell gets its 0 back (warning); text normalised to one form', () => {
    expect(parse({ name: 'A', phone: 612345678 })).toMatchObject({ ok: true, record: { phone: '0612345678' }, warnings: [{ code: 'phone_padded' }] });
    expect(parse({ name: 'A', phone: '05 22 11 22 33' })).toMatchObject({ ok: true, record: { phone: '0522112233' } });
    expect((parse({ name: 'A', phone: '0612345678' }) as { warnings?: unknown }).warnings).toBeUndefined();
  });

  it('BUG-13 phone: +212 / 00212 / 212 / spaces / dots / dashes / brackets -> 0XXXXXXXXX; foreign kept with +; junk refused naming the field', () => {
    const ok: [string | number, string][] = [
      ['+212 612345678', '0612345678'],
      ['+212612345678', '0612345678'],
      ['00212612345678', '0612345678'],
      ['212612345678', '0612345678'],
      [212612345678, '0612345678'],
      ['+212 (0)6 12 34 56 78', '0612345678'],
      ['06.12.34.56.78', '0612345678'],
      ['06-1234-5678', '0612345678'],
      ['(0522) 11 22 33', '0522112233'],
      ['0033 1 23 45 67 89', '+33123456789'],
    ];
    for (const [cell, phone] of ok) expect(parse({ name: 'A', phone: cell }), String(cell)).toMatchObject({ ok: true, record: { phone } });
    expect(parse({ name: 'A', phone: '612345678' })).toMatchObject({ ok: true, record: { phone: '0612345678' }, warnings: [{ code: 'phone_padded' }] });
    for (const junk of ['abc', '06 12 34', '0612345678901234', '+212 12345']) {
      const r = parse({ name: 'A', phone: junk });
      expect(r, junk).toMatchObject({ ok: false, issues: [{ code: 'invalid_value', params: { field: 'Téléphone', value: junk } }] });
      if (!r.ok) expect(importMessage(r.issues[0]!.code, r.issues[0]!.params)).toMatch(/^Téléphone : valeur illisible \(.+\) — numéro de téléphone illisible/);
    }
    expect(parse({ name: 'A', phone: '' })).toMatchObject({ ok: true, record: { phone: null } });
  });

  it('BUG-5 RC with its city in one cell: number to the RC, city to Ville du RC when that column is empty / unmapped; junk refused', () => {
    const cases: [string, string, string][] = [
      ['1001 Rabat', '1001', 'Rabat'],
      ['123456 Casablanca', '123456', 'Casablanca'],
      ['RC 4567/Rabat', '4567', 'Rabat'],
      ['4567 - Rabat', '4567', 'Rabat'],
      ['RC 123456 - Tribunal de Casablanca', '123456', 'Casablanca'],
      ['R.C. n° 98765, Fès', '98765', 'Fès'],
    ];
    for (const [cell, rc, city] of cases) {
      const r = parse({ name: 'A', tradeRegister: cell });
      expect(r, cell).toMatchObject({ ok: true, record: { tradeRegister: rc, tradeRegisterCity: city }, info: { code: 'rc_city_split', params: { city } } });
      expect((r as { warnings?: unknown }).warnings, cell).toBeUndefined();
    }
    // the mapped city column wins when filled; used when empty
    expect(parse({ name: 'A', tradeRegister: '1001 Rabat', tradeRegisterCity: 'Salé' })).toMatchObject({ ok: true, record: { tradeRegister: '1001', tradeRegisterCity: 'Salé' } });
    expect(parse({ name: 'A', tradeRegister: '1001 Rabat', tradeRegisterCity: '' })).toMatchObject({ ok: true, record: { tradeRegisterCity: 'Rabat' } });
    // "RC 4567" alone: the number, and the usual warning about the missing city
    expect(parse({ name: 'A', tradeRegister: 'RC 4567' })).toMatchObject({ ok: true, record: { tradeRegister: '4567' }, warnings: [{ code: 'rc_city_missing' }] });
    for (const junk of ['Rabat', 'abc 123', '1001 Rabat 12', '12345678901 Rabat', 'RC ???']) {
      expect(parse({ name: 'A', tradeRegister: junk }), junk).toMatchObject({ ok: false, issues: [{ code: 'invalid_value', params: { field: 'N° RC' } }] });
    }
  });

  it('IF / RC / Patente: digits in bounds accepted (normalised); unusual length = warning, never a refusal; letters / too long refused', () => {
    const ok = parse({ name: 'A', taxId: '12.345.678', tradeRegister: 123456, tradeRegisterCity: 'Casablanca', professionalTax: '34567890' });
    expect(ok).toMatchObject({ ok: true, record: { taxId: '12345678', tradeRegister: '123456', tradeRegisterCity: 'Casablanca', professionalTax: '34567890' } });
    expect((ok as { warnings?: unknown }).warnings).toBeUndefined();
    // IF of 6 digits: inside the hard bounds, outside the usual -> warning
    const odd = parse({ name: 'A', taxId: '123456' });
    expect(odd).toMatchObject({ ok: true, record: { taxId: '123456' }, warnings: [{ code: 'legal_id_unusual', params: { field: 'IF' } }] });
    expect(parse({ name: 'A', taxId: '12AB5678' })).toMatchObject({ ok: false, issues: [{ code: 'invalid_value', params: { field: 'IF' } }] });
    expect(parse({ name: 'A', tradeRegister: '12345678901' })).toMatchObject({ ok: false, issues: [{ code: 'invalid_value', params: { field: 'N° RC' } }] });
    expect(parse({ name: 'A', professionalTax: '1234' })).toMatchObject({ ok: false, issues: [{ code: 'invalid_value', params: { field: 'Patente' } }] });
    // RC without the court city: warning
    expect(parse({ name: 'A', tradeRegister: '123456' })).toMatchObject({ ok: true, warnings: [{ code: 'rc_city_missing' }] });
  });

  it('Type, raison sociale, address join, délai; name key folded; several partners of that name -> ambiguous', () => {
    expect(parse({ name: 'Ali  Benali', isCompany: 'Particulier' })).toMatchObject({ ok: true, key: 'name:ali benali', record: { isCompany: false, legalName: null } });
    expect(parse({ name: 'Société Él', isCompany: 'oui' })).toMatchObject({ ok: true, key: 'name:societe el', record: { isCompany: true, legalName: 'Société Él' } });
    expect(parse({ name: 'A', isCompany: 'peut-être' })).toMatchObject({ ok: false, issues: [{ code: 'invalid_value', params: { field: 'Type' } }] });
    expect(parse({ name: 'A', address: '12 rue X', address2: null, postalCode: 20250 })).toMatchObject({ ok: true, record: { address: '12 rue X, 20250' } });
    expect(parse({ name: 'A', paymentTermsDays: '60' })).toMatchObject({ ok: true, record: { paymentTermsDays: 60 } });
    expect(parse({ name: 'A', paymentTermsDays: '60 jours' })).toMatchObject({ ok: false, issues: [{ code: 'invalid_value' }] });
    expect(parse({ name: null })).toMatchObject({ ok: false, issues: [{ code: 'required_missing', params: { field: 'Nom' } }] });
    const two: PartnerLookups = { byIce: new Map(), byName: new Map([['atlas', ['a', 'b']]]) };
    expect(parse({ name: 'ATLAS' }, two)).toEqual({ ok: false, issues: [{ code: 'ambiguous_match', params: { count: 2 } }] });
    expect(parse({ name: 'ATLAS', ice: '001234567000089' }, two)).toMatchObject({ ok: true });
    const one: PartnerLookups = { byIce: new Map(), byName: new Map([['atlas', ['x']]]) };
    const p = parse({ name: 'atlas' }, one);
    if (!p.ok) throw new Error('parse');
    expect(customersTarget.existing(p.record, one)).toBe('x');
  });
});

describe('headers and templates', () => {
  it('ICE / IF / RC / Patente / ville du RC: every French and Arabic synonym resolves to its field (customers and suppliers)', () => {
    const fieldOf: Record<string, string> = { ice: 'ice', taxId: 'taxId', tradeRegister: 'tradeRegister', professionalTax: 'professionalTax', tradeRegisterCity: 'tradeRegisterCity' };
    for (const meta of [CUSTOMERS_IMPORT_META, SUPPLIERS_IMPORT_META]) {
      for (const [kind, list] of Object.entries(LEGAL_ID_HEADER_SYNONYMS)) {
        for (const header of [...list, ...(kind === 'taxId' ? ['No IF', 'N IF'] : kind === 'tradeRegister' ? ['No RC', 'Num. RC'] : [])]) {
          const s = suggestMapping(meta, ['Nom', header]);
          expect(s.suggested, `${meta.key}: ${header}`).toEqual({ name: 0, [fieldOf[kind]!]: 1 });
        }
      }
      // a few Arabic ones by hand
      expect(suggestMapping(meta, ['الاسم', 'السجل التجاري (RC)', 'التعريف الضريبي (IF)', 'الرسم المهني (TP)', 'المدينة']).suggested).toEqual({
        name: 0,
        tradeRegister: 1,
        taxId: 2,
        professionalTax: 3,
        city: 4,
      });
    }
  });

  it('the template of each target downloads and re-reads with every column auto-mapped', async () => {
    const owner = h.tok(h.A, 'owner');
    for (const meta of [CUSTOMERS_IMPORT_META, SUPPLIERS_IMPORT_META]) {
      const res = await h.app.inject({ method: 'GET', url: `/v1/imports/templates/${meta.key}`, headers: bearer(owner) });
      expect(res.statusCode).toBe(200);
      const sheet = await parseUpload(res.rawPayload, { maxRows: meta.maxRows });
      const s = suggestMapping(meta, sheet.headers);
      expect(s.missing).toEqual([]);
      expect(Object.keys(s.suggested).sort()).toEqual(meta.fields.map((f) => f.key).sort());
      expect(s.unused).toEqual([]);
      // the example line parses (it is a valid line)
      const cells = Object.fromEntries(Object.entries(s.suggested).map(([k, i]) => [k, sheet.rows[0]![i] ?? null]));
      expect(customersTarget.parseRow(cells, NO_LOOKUPS, {}).ok).toBe(true);
    }
  });
});

describe('customers through the API', () => {
  const lines = [
    ['Atlas Un', '001234567000089', '12345678', '123456', 'Casablanca', '34567890', '12 rue de Fès', 'Casablanca', '0612345678', '60'],
    ['Atlas Deux', '', '', '', '', '', '', 'Rabat', '', ''],
    ['Atlas Trois', '00123456700008', '', '', '', '', '', '', '', ''], // ICE 14 digits
    ['Atlas Quatre', '001234567000089', '', '', '', '', '', '', '', ''], // same ICE as line 2
    ['atlas deux', '', '', '', '', '', '', '', '', ''], // same name as line 3, no ICE
    ['Atlas Cinq', '', '123456', '', '', '', '', '', '', ''], // IF unusual length: warning, imported
  ];
  let jobId = '';
  let hash = '';

  it('dry run writes nothing; the lines get their codes and warnings', async () => {
    const owner = h.tok(h.A, 'owner');
    jobId = randomUUID();
    const up = await h.upload(owner, jobId, csvFile(HEADER, lines), 'customers');
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.suggested).toEqual(MAPPING);
    hash = await h.mapJob(owner, jobId, MAPPING);
    const before = await counts();
    const end = await h.checkAll(owner, jobId);
    expect(end).toMatchObject({ status: 'checked', done: true });
    expect(await counts()).toEqual(before);
    const rows = await h.rowsOf(owner, jobId);
    expect(rows.rows.map((r) => [r.line, r.status, r.code])).toEqual([
      [2, 'ok', null],
      [3, 'ok', null],
      [4, 'error', 'invalid_value'],
      [5, 'error', 'duplicate_in_file'],
      [6, 'error', 'duplicate_in_file'],
      [7, 'warning', 'legal_id_unusual'],
    ]);
    expect(rows.rows[2]!.params).toMatchObject({ field: 'ICE', reason: '14 chiffres au lieu de 15' });
    expect(rows.rows[3]!.params).toEqual({ field: 'ICE', firstLine: 2 });
    expect(rows.rows[4]!.params).toEqual({ field: 'Nom', firstLine: 3 });
  });

  it('run creates the valid lines with their legal ids; each opens its Checker check; cells of the made lines gone', async () => {
    const owner = h.tok(h.A, 'owner');
    expect((await h.post(`/v1/imports/${jobId}/run`, h.tok(h.A, 'owner', { fresh: false }), { fromRow: 0, mappingHash: hash })).body.code).toBe('pin_required');
    const end = await h.runAll(owner, jobId, hash);
    expect(end).toMatchObject({ status: 'done', counts: { created: 3, error: 3 } });
    const made = await h.t.asAdmin((q) =>
      q<{ name: string; ice: string | null; tax_id: string | null; trade_register: string | null; trade_register_city: string | null; professional_tax: string | null; phone: string | null; payment_terms_days: number | null; is_company: boolean; legal_name: string | null }>(
        `SELECT name, ice, tax_id, trade_register, trade_register_city, professional_tax, phone, payment_terms_days, is_company, legal_name
           FROM customers WHERE company_id = $1 AND name LIKE 'Atlas%' ORDER BY name`,
        [h.A.companyId],
      ),
    );
    expect(made.map((m) => m.name)).toEqual(['Atlas Cinq', 'Atlas Deux', 'Atlas Un']);
    expect(made[2]).toMatchObject({ ice: '001234567000089', tax_id: '12345678', trade_register: '123456', trade_register_city: 'Casablanca', professional_tax: '34567890', phone: '0612345678', payment_terms_days: 60, is_company: true, legal_name: 'Atlas Un' });
    expect(made[0]).toMatchObject({ tax_id: '123456' });
    const checks = await h.count(
      `SELECT count(*)::int AS n FROM text_checks c JOIN customers u ON u.id = c.subject_id WHERE c.subject_type = 'customer' AND u.company_id = $1 AND u.name LIKE 'Atlas%'`,
      [h.A.companyId],
    );
    expect(checks).toBe(3);
    // made lines lose their cells now; refused ones keep them for the refused-lines file (24 h purge)
    expect(await h.count(`SELECT count(*)::int AS n FROM import_job_rows WHERE job_id = $1 AND cells IS NOT NULL AND status <> 'error'`, [jobId])).toBe(0);
    expect(await h.count(`SELECT count(*)::int AS n FROM import_job_rows WHERE job_id = $1 AND cells IS NOT NULL AND status = 'error'`, [jobId])).toBe(3);
  });

  it('the same file again -> 0 created (already imported)', async () => {
    const owner = h.tok(h.A, 'owner');
    const id = randomUUID();
    expect((await h.upload(owner, id, csvFile(HEADER, lines), 'customers', 'encore.csv')).status).toBe(200);
    const hh = await h.mapJob(owner, id, MAPPING);
    await h.checkAll(owner, id);
    const before = await counts();
    const end = await h.runAll(owner, id, hh);
    expect(end.counts).toMatchObject({ already_imported: 3, error: 3 });
    expect(end.counts.created ?? 0).toBe(0);
    expect((await counts()).customers).toBe(before.customers);
  });

  it('exists: same ICE typed by hand, one partner of that name; several of that name -> ambiguous; never changed', async () => {
    const owner = h.tok(h.A, 'owner');
    const byIce = await h.op('customers.create', owner, { name: 'Main ICE', legal: { ice: '009876543000012', city: 'Fès' } });
    const byName = await h.op('customers.create', owner, { name: 'Main Nom' });
    await h.op('customers.create', owner, { name: 'Double' });
    await h.op('customers.create', owner, { name: 'DOUBLE' });
    expect([byIce.status, byName.status]).toEqual([200, 200]);
    const id = randomUUID();
    const file = csvFile(['Nom', 'ICE', 'Ville'], [
      ['Autre nom', '009876543000012', 'Tanger'],
      ['main nom', '', ''],
      ['Double', '', ''],
    ]);
    expect((await h.upload(owner, id, file, 'customers', 'exists.csv')).status).toBe(200);
    const hh = await h.mapJob(owner, id, { name: 0, ice: 1, city: 2 });
    await h.checkAll(owner, id);
    const end = await h.runAll(owner, id, hh);
    expect(end.counts).toMatchObject({ exists: 2, error: 1 });
    const rows = await h.rowsOf(owner, id);
    // BUG-10: same ICE under another name -> "existe déjà : <nom existant>"
    expect(rows.rows.map((r) => [r.status, r.code])).toEqual([
      ['exists', 'exists'],
      ['exists', null],
      ['error', 'ambiguous_match'],
    ]);
    expect(rows.rows[0]!.params).toEqual({ name: 'Main ICE', by: 'ICE' });
    expect(importMessage('exists', rows.rows[0]!.params as never)).toBe('existe déjà : Main ICE (même ICE, laissé tel quel)');
    expect(rows.rows[2]!.params).toEqual({ count: 2 });
    // linked, never changed
    const city = await h.t.asAdmin((q) => q<{ city: string }>('SELECT city FROM customers WHERE id = $1', [(byIce.body.data as { id: string }).id]));
    expect(city[0]!.city).toBe('Fès');
  });

  it('a line the form refuses -> the form’s own code (table-driven against customers.create)', async () => {
    const owner = h.tok(h.A, 'owner');
    const cases: { label: string; row: string[]; form: object }[] = [
      { label: 'name of 121 characters', row: ['N'.repeat(121), '', ''], form: { name: 'N'.repeat(121) } },
      { label: 'délai 5000 days', row: ['Délai Long', '5000', ''], form: { name: 'Délai Long', legal: { paymentTermsDays: 5000 } } },
      { label: 'RC city of 61 characters', row: ['Ville Longue', '', 'V'.repeat(61)], form: { name: 'Ville Longue', legal: { tradeRegisterCity: 'V'.repeat(61) } } },
    ];
    const id = randomUUID();
    expect((await h.upload(owner, id, csvFile(['Nom', 'Délai de paiement (jours)', 'Ville du RC'], cases.map((c) => c.row)), 'customers', 'forme.csv')).status).toBe(200);
    await h.mapJob(owner, id, { name: 0, paymentTermsDays: 1, tradeRegisterCity: 2 });
    await h.checkAll(owner, id);
    const rows = await h.rowsOf(owner, id);
    for (const [i, c] of cases.entries()) {
      const form = await h.op('customers.create', owner, c.form);
      expect(form.status, c.label).toBeGreaterThanOrEqual(400);
      expect([c.label, rows.rows[i]!.status, rows.rows[i]!.code]).toEqual([c.label, 'error', form.body.code]);
    }
    await h.op('imports.cancel', owner, { jobId: id });
  });

  it('xlsx number cells: ICE and phone padded back, the line imported with its warning', async () => {
    const owner = h.tok(h.A, 'owner');
    const id = randomUUID();
    const file = writeXlsx([{ name: 'Clients', rows: [['Nom', 'ICE', 'Téléphone', 'IF'], ['Chiffres Un', 2345678000011, 612000111, '123456']] }]);
    const up = await h.upload(owner, id, file, 'customers', 'nombres.xlsx');
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    const hh = await h.mapJob(owner, id, { name: 0, ice: 1, phone: 2, taxId: 3 });
    await h.checkAll(owner, id);
    const checked = (await h.rowsOf(owner, id)).rows as { status: string; code: string | null; warnings?: { code: string }[] }[];
    expect(checked.map((r) => [r.status, r.code])).toEqual([['warning', 'ice_padded']]);
    // every warning of the line is kept: ICE padded, phone padded, IF of unusual length
    expect(checked[0]!.warnings?.map((w) => w.code)).toEqual(['ice_padded', 'legal_id_unusual', 'phone_padded']);
    expect((await h.runAll(owner, id, hh)).counts).toMatchObject({ created: 1 });
    const c = await h.t.asAdmin((q) => q<{ ice: string; phone: string }>(`SELECT ice, phone FROM customers WHERE company_id = $1 AND name = 'Chiffres Un'`, [h.A.companyId]));
    expect(c[0]).toEqual({ ice: '002345678000011', phone: '0612000111' });
  });

  it("another company: B's partner with the same ICE / name never matches; B's import of A's file creates its own", async () => {
    const ownerA = h.tok(h.A, 'owner');
    const ownerB = h.tok(h.B, 'owner');
    expect((await h.op('customers.create', ownerB, { name: 'Seul Chez B', legal: { ice: '007777777000077' } })).status).toBe(200);
    const id = randomUUID();
    expect((await h.upload(ownerA, id, csvFile(['Nom', 'ICE'], [['Seul Chez B', '007777777000077']]), 'customers', 'b.csv')).status).toBe(200);
    const hh = await h.mapJob(ownerA, id, { name: 0, ice: 1 });
    await h.checkAll(ownerA, id);
    expect((await h.runAll(ownerA, id, hh)).counts).toMatchObject({ created: 1 });
    // B imports A's first file: nothing of A's refs matches
    const idB = randomUUID();
    expect((await h.upload(ownerB, idB, csvFile(HEADER, lines), 'customers', 'a.csv')).status).toBe(200);
    const hb = await h.mapJob(ownerB, idB, MAPPING);
    await h.checkAll(ownerB, idB);
    const end = await h.runAll(ownerB, idB, hb);
    expect(end.counts).toMatchObject({ created: 3 });
    expect(end.counts.already_imported ?? 0).toBe(0);
  });

  it('data.import without partners.edit -> every line forbidden_role, nothing written', async () => {
    await setPermission(h, h.A, 'production', 'data.import', true);
    await setPermission(h, h.A, 'production', 'partners.edit', false);
    await setPermission(h, h.A, 'production', 'partners.view', false);
    const tk = h.tok(h.A, 'production');
    const id = randomUUID();
    expect((await h.upload(tk, id, csvFile(['Nom'], [['Interdit Un'], ['Interdit Deux']]), 'customers', 'role.csv')).status).toBe(200);
    const hh = await h.mapJob(tk, id, { name: 0 });
    await h.checkAll(tk, id);
    const before = await counts();
    const end = await h.runAll(tk, id, hh);
    expect(end.counts).toMatchObject({ error: 2 });
    expect((await h.rowsOf(tk, id)).rows.map((r) => r.code)).toEqual(['forbidden_role', 'forbidden_role']);
    expect((await counts()).customers).toBe(before.customers);
  });
});

describe('suppliers through the API', () => {
  it('creates suppliers with RC / patente; exists by ICE; replay -> 0 created', async () => {
    const owner = h.tok(h.A, 'owner');
    expect((await h.op('suppliers.create', owner, { name: 'Fournisseur Main', legal: { ice: '005555555000055' } })).status).toBe(200);
    const header = ['Fournisseur', 'ICE', 'RC', 'Tribunal', 'TP', 'Identifiant fiscal'];
    const file = csvFile(header, [
      ['Sud Matériaux', '004444444000044', '98765', 'Agadir', '45678901', '87654321'],
      ['Fournisseur Main bis', '005555555000055', '', '', '', ''],
    ]);
    const id = randomUUID();
    const up = await h.upload(owner, id, file, 'suppliers', 'fournisseurs.csv');
    expect(up.status).toBe(200);
    expect(up.body.suggested).toEqual({ name: 0, ice: 1, tradeRegister: 2, tradeRegisterCity: 3, professionalTax: 4, taxId: 5 });
    const hh = await h.mapJob(owner, id, up.body.suggested);
    const before = await counts();
    await h.checkAll(owner, id);
    expect(await counts()).toEqual(before);
    expect((await h.runAll(owner, id, hh)).counts).toMatchObject({ created: 1, exists: 1 });
    const s = await h.t.asAdmin((q) =>
      q<{ trade_register: string; trade_register_city: string; professional_tax: string; tax_id: string }>(
        `SELECT trade_register, trade_register_city, professional_tax, tax_id FROM suppliers WHERE company_id = $1 AND name = 'Sud Matériaux'`,
        [h.A.companyId],
      ),
    );
    expect(s[0]).toEqual({ trade_register: '98765', trade_register_city: 'Agadir', professional_tax: '45678901', tax_id: '87654321' });
    expect(
      await h.count(`SELECT count(*)::int AS n FROM text_checks c JOIN suppliers s ON s.id = c.subject_id WHERE c.subject_type = 'supplier' AND s.name = 'Sud Matériaux'`),
    ).toBe(1);
    const id2 = randomUUID();
    expect((await h.upload(owner, id2, file, 'suppliers', 'encore.csv')).status).toBe(200);
    const h2 = await h.mapJob(owner, id2, up.body.suggested);
    await h.checkAll(owner, id2);
    const end = await h.runAll(owner, id2, h2);
    expect(end.counts.created ?? 0).toBe(0);
    expect(end.counts).toMatchObject({ already_imported: 2 });
  });
});
