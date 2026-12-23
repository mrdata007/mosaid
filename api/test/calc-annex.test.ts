// Calculateur de devis phase 2b (1417): the customer-safe annex PDF and the owner's internal sheet PDF, through the API.
//   - the annex shows the quote's own lines under their groups and sections (detail / one_line / per_unit / merged / whole
//     calculation as one line), quantities, units, unit prices, section totals; its totals ARE the quote's;
//   - its text (extracted from the PDF, FR and AR) holds no cost, margin, rate, formula, hidden section or price-base word;
//   - it is filed with the quote as a Drive document (FR and AR) when the quote is made / updated, refreshed on download;
//   - the internal sheet needs calc.price, is answered and never stored; a métreur / a seller is refused;
//   - calc.annex_map answers a closed list of keys, refuses an AI channel, another company and a calculation with no quote.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { Writable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CalcEstimate } from '@erp/contract';
import { seedCatalog, seedCompany, seedPartners, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { parseMasterKey } from '../src/files/crypto.js';
import { annexColumns, annexDoc, buildAnnexGroups, renderAnnex, type AnnexMapRow, type AnnexQuote } from '../src/pdf/calc-annex.js';
import { money, qtyFr } from '../src/pdf/render.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';
import { lineToPatch, makeCalcClient, type CalcClient } from './calc-helpers.js';
import { pdfPages, pdfTextLayer } from './pdf-text.js';
import { expectNoMoney } from './helpers/no-money.js';

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let filesDir: string;
let A: SeededCompany;
let B: SeededCompany;
let customer = '';
let c: CalcClient;
const errorLogs: string[] = [];

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const s = contexts.get(token);
  return s ? { ...s, pinVerifiedAt: new Date() } : null;
};
const tok = (co: SeededCompany, role: Role) => {
  const k = `${co.companyId}.${role}`;
  contexts.set(k, { userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId, isShop: false });
  return k;
};
const owner = () => tok(A, 'owner');
/** calc.use only (ticked for the test): the métreur. */
const metreur = () => tok(A, 'production');
/** sales.view + sales.manage, no calc code. */
const seller = () => tok(A, 'ventes');
const asOwner = (sql: string, params: unknown[] = []) =>
  t.asUser({ userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId }, (q) => q<Record<string, unknown>>(sql, params));
const post = (url: string, token: string, payload: object = {}) => app.inject({ method: 'POST', url, headers: bearer(token), payload });
/** No lang = the quote's document language (the one filed with the quote). */
const annexOf = (token: string, id: string, lang?: 'fr' | 'ar') => post(`/v1/calc/${id}/annex`, token, lang ? { lang } : {});
const sheetOf = (token: string, id: string, lang: 'fr' | 'ar' = 'fr') => post(`/v1/calc/${id}/sheet`, token, { lang });
const pdfOf = (res: { json: () => unknown }) => Buffer.from((res.json() as { pdfBase64: string }).pdfBase64, 'base64');
/** Arabic runs come out of the text layer word by word in drawing order: every word of the phrase is on the page. */
const hasWords = (text: string, phrase: string) => phrase.split(/\s+/).every((w) => text.includes(w));
const download = (token: string, fileId: string) => app.inject({ method: 'GET', url: `/v1/files/${fileId}`, headers: bearer(token) });

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  filesDir = mkdtempSync(join(tmpdir(), 'erp-calc-annex-'));
  app = buildServer({
    db: pool,
    sessions: mirrorSessions(sessions),
    config: testConfig({ logLevel: 'error', filesDir, filesMasterKey: parseMasterKey(randomBytes(32).toString('base64'), 'test')! }),
    logStream: new Writable({ write(chunk, _e, cb) { errorLogs.push(String(chunk)); cb(); } }),
  });
  A = await seedCompany(t, 'Annexe A SARL');
  B = await seedCompany(t, 'Annexe B SARL');
  await seedCatalog(t, A.companyId);
  ({ customer } = await seedPartners(t, A));
  await t.asAdmin(async (q) => {
    await q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'calc.use')`, [A.companyId, A.roleIds.production]);
    await q('UPDATE companies SET prices_include_vat = false WHERE id = $1', [A.companyId]);
    await q(`INSERT INTO units (company_id, code) VALUES ($1, 'm²'), ($1, 'u'), ($1, 'm3') ON CONFLICT (company_id, code) DO NOTHING`, [A.companyId]);
  });
  c = makeCalcClient(app, errorLogs);
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(filesDir, { recursive: true, force: true });
});

// Words that must never be in the annex, in either language.
const FORBIDDEN_WORDS = [
  'FRAIS-INTERNES-SECRETS', 'تكاليف-داخلية-سرية', 'marge', 'Marge', 'coût', 'Coût', 'cout', 'Cout', 'taux', 'Taux', 'Base de prix', 'base de prix',
  'Majoration', 'majoration', 'formule', 'longueur', 'cmup', 'CMUP', 'Repère', 'cost', 'margin', 'markup',
  'الهامش', 'التكلفة', 'تكلفة', 'النسبة', 'الزيادة', 'قاعدة الأثمان',
];

interface Built {
  id: string;
  quoteId: string;
  e: CalcEstimate;
  costs: string[];
}

/**
 * A calculation with two groups and every customer shape: s1 detail (2 lines), s2 detail, s3 MERGED (a secret title, spread
 * over the visible lines), s4 per-unit (Arabic title, 120 m²) and s5 as one line (forfait). Costs typed odd on purpose.
 */
async function annexEstimate(opts: { discountBp?: number; wholeOneLine?: boolean } = {}): Promise<Built> {
  const k = owner();
  const id = await c.create(k, { templateKey: 'libre', title: 'Hangar Benali', customerId: customer });
  let e = await c.get(k, id);
  const base = lineToPatch(e.lines[0]!);
  const second = lineToPatch(e.lines[1]!);
  const g1 = randomUUID();
  const g2 = randomUUID();
  const [s2, s3, s4, s5] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const L = (sectionId: string, position: number, label: string, qty: string, unit: string, o: object = {}) => ({
    ...base,
    id: randomUUID(),
    sectionId,
    position,
    label,
    qtyTyped: qty,
    qtyFormula: null,
    inputs: {},
    unit,
    ...o,
  });
  const s1 = e.sections[0]!.id;
  const l1 = { ...base, label: 'Fouille en rigole', qtyTyped: '35', qtyFormula: null, inputs: {}, unit: 'm3', position: 1 };
  const l2 = { ...second, label: 'Évacuation des terres', qtyTyped: '35', qtyFormula: null, inputs: {}, unit: 'm3', position: 2 };
  const sec = (id: string, groupId: string | null, position: number, title: string, mode: 'lines' | 'per_unit', priceNo: string | null, unit: string | null, qty: string | null) => ({
    id, groupId, position, title, mode, priceNo, unit, qty,
  });
  await c.save(k, e, {
    groups: { upsert: [{ id: g1, position: 1, title: 'Gros travaux' }, { id: g2, position: 2, title: 'Finitions' }], remove: [] },
    sections: {
      upsert: [
        sec(s1, g1, 1, 'Terrassement', 'lines', '1.1', null, null),
        sec(s2, g1, 2, 'Dallage béton', 'lines', null, null, null),
        sec(s3, null, 3, 'FRAIS-INTERNES-SECRETS', 'lines', null, null, null),
        sec(s4, g2, 4, 'طلاء الجدران', 'per_unit', '4.1', 'm²', '120'),
        sec(s5, g2, 5, 'Nettoyage de fin de chantier', 'lines', null, null, null),
      ],
      remove: [],
    },
    lines: {
      upsert: [
        l1,
        l2,
        L(s2, 1, 'Béton B25', '12', 'm3'),
        L(s2, 2, 'Treillis soudé', '300', 'm²'),
        L(s3, 1, 'Frais généraux de chantier', '1', 'u'),
        L(s4, 1, 'Enduit et peinture', '1', 'u'),
        L(s5, 1, 'Nettoyage', '1', 'u'),
      ],
      remove: [],
    },
  });
  e = await c.get(k, id);
  const unitCosts: Record<string, number> = {
    'Fouille en rigole': 7_777,
    'Évacuation des terres': 4_321,
    'Béton B25': 91_357,
    'Treillis soudé': 1_234,
    'Frais généraux de chantier': 5_551_19,
    'Enduit et peinture': 8_989,
    Nettoyage: 3_141_59,
  };
  await c.costs(k, e, e.lines.map((l) => ({ lineId: l.id, unitCostCentimes: unitCosts[l.label] ?? 1000 })));
  e = await c.get(k, id);
  await c.price(k, e, {
    rateBp: 2500,
    ...(opts.discountBp ? { discountBp: opts.discountBp } : {}),
    sections: [
      { sectionId: s3, customerMode: 'merged' },
      { sectionId: s5, customerMode: 'one_line' },
    ],
    ...(opts.wholeOneLine ? { customerMode: 'one_line' as const, customerLabel: 'Fourniture et pose, forfait' } : {}),
  });
  e = await c.get(k, id);
  const costs = e.lines.map((l) => money(l.costCentimes ?? 0)).concat(e.lines.map((l) => money(l.unitCostCentimes ?? 0)), [money(e.costCentimes ?? 0)]);
  const q = await c.data<{ quoteId: string }>('calc.to_quote', k, { clientEventId: randomUUID(), id, revision: e.revision });
  return { id, quoteId: q.quoteId, e: await c.get(k, id), costs };
}

const quoteOf = (quoteId: string) => c.data<AnnexQuote & { customerId: string; customerName: string }>('quotes.get', owner(), { quoteId });

/** Cost strings of the calculation that are not also a price or a quantity the quote legitimately shows. */
function secretCosts(b: Built, q: AnnexQuote): string[] {
  const shown = new Set<string>();
  for (const l of q.lines) {
    shown.add(money(l.unitPriceCentimes));
    shown.add(money(l.htCentimes));
    if (l.listPriceCentimes !== null) shown.add(money(l.listPriceCentimes));
  }
  shown.add(money(q.htCentimes)).add(money(q.vatCentimes)).add(money(q.ttcCentimes));
  return [...new Set(b.costs)].filter((s) => s !== '0,00' && !shown.has(s));
}

describe('the annex PDF (FR)', () => {
  it('shows groups, sections, lines, quantities, units, unit prices and section totals exactly as the quote; totals are the quote\'s', async () => {
    const b = await annexEstimate();
    const q = await quoteOf(b.quoteId);
    const res = await annexOf(owner(), b.id);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { fileName: string; bytes: number; documentId: string | null; filed: boolean };
    const pdf = pdfOf(res);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(body.bytes).toBe(pdf.length);
    const text = pdfTextLayer(pdf);

    // letterhead and customer, like the quote PDF
    expect(text).toContain('Annexe au devis');
    expect(text).toContain('Client 1 SARL');
    expect(text).toContain('BROUILLON'); // the quote is still a draft: same mark as the quote PDF

    // group and section headings; the section names the page; the merged one is nowhere
    for (const s of ['Gros travaux', 'Finitions', '1.1 Terrassement', 'Dallage béton', 'Fouille en rigole', 'Évacuation des terres', 'Béton B25', 'Treillis soudé']) expect(text).toContain(s);
    expect(hasWords(text, 'طلاء الجدران')).toBe(true);
    expect(text).toContain('Nettoyage de fin de chantier');
    expect(text).not.toContain('FRAIS-INTERNES-SECRETS');
    expect(text).not.toContain('Frais généraux');

    // every quote line: quantity, unit and unit price, line total (the quote's own figures)
    for (const l of q.lines) {
      expect(text).toContain(qtyFr(l.qty));
      expect(text).toContain(money(l.unitPriceCentimes));
      expect(text).toContain(money(l.htCentimes));
    }
    expect(text).toContain('m3');
    expect(text).toContain('m²');

    // totals: the quote's, and the sum of the section totals = the quote HT
    expect(text).toContain(`${money(q.htCentimes)} DH`);
    expect(text).toContain(`${money(q.vatCentimes)} DH`);
    expect(text).toContain(`${money(q.ttcCentimes)} DH`);
    const map = await c.data<{ rows: AnnexMapRow[] }>('calc.annex_map', owner(), { id: b.id });
    const groups = buildAnnexGroups(q, map.rows);
    expect(groups.map((g) => g.title)).toEqual(['Gros travaux', 'Finitions']);
    const sections = groups.flatMap((g) => g.sections);
    expect(sections.reduce((n, s) => n + s.totalCentimes, 0)).toBe(q.htCentimes);
    expect(groups.reduce((n, g) => n + g.totalCentimes, 0)).toBe(q.htCentimes);
    expect(q.lines.reduce((n, l) => n + l.htCentimes, 0)).toBe(q.htCentimes);
    for (const s of sections.filter((x) => !x.compact)) expect(text).toContain(`${money(s.totalCentimes)} DH`);
    // 4 quote lines of sections s1 + s2, 1 per-unit, 1 one-line = 6 lines, none from the merged section
    expect(q.lines).toHaveLength(6);
    expect(sections.flatMap((s) => s.lines)).toHaveLength(6);
  });

  it('holds no cost, margin, rate, formula, hidden section or price-base word (text layer AND raw bytes)', async () => {
    const b = await annexEstimate();
    const q = await quoteOf(b.quoteId);
    for (const lang of ['fr', 'ar'] as const) {
      const pdf = pdfOf(await annexOf(owner(), b.id, lang));
      const text = pdfTextLayer(pdf);
      const raw = pdf.toString('latin1');
      for (const w of FORBIDDEN_WORDS) {
        expect([lang, w, text.includes(w)]).toEqual([lang, w, false]);
        expect([lang, w, raw.includes(w)]).toEqual([lang, w, false]);
      }
      const secrets = secretCosts(b, q);
      expect(secrets.length).toBeGreaterThan(4);
      for (const s of secrets) expect([lang, s, text.includes(s)]).toEqual([lang, s, false]);
    }
  });

  it('a discount shows list price and remise like the quote; totals stay the quote\'s', async () => {
    const b = await annexEstimate({ discountBp: 1000 });
    const q = await quoteOf(b.quoteId);
    expect(q.lines.every((l) => l.discountBp === 1000 && l.listPriceCentimes !== null)).toBe(true);
    const text = pdfTextLayer(pdfOf(await annexOf(owner(), b.id)));
    expect(text).toContain('Rem. %');
    expect(text).toContain('10 %');
    for (const l of q.lines) expect(text).toContain(money(l.listPriceCentimes!));
    expect(text).toContain(`${money(q.htCentimes)} DH`);
  });

  it('the whole calculation as one line: only the quote line, no section or group title, totals are the quote\'s', async () => {
    const b = await annexEstimate({ wholeOneLine: true });
    const q = await quoteOf(b.quoteId);
    expect(q.lines).toHaveLength(1);
    const text = pdfTextLayer(pdfOf(await annexOf(owner(), b.id)));
    expect(text).toContain('Fourniture et pose, forfait');
    for (const s of ['Terrassement', 'Dallage', 'Fouille', 'Gros travaux', 'FRAIS-INTERNES-SECRETS']) expect(text).not.toContain(s);
    expect(text).toContain(`${money(q.htCentimes)} DH`);
    const map = await c.data<{ customerMode: string; rows: AnnexMapRow[] }>('calc.annex_map', owner(), { id: b.id });
    expect(map.customerMode).toBe('one_line');
    expect(map.rows.every((r) => r.sectionId === null && r.groupId === null)).toBe(true);
  });

  it('a long annex runs over several pages, with the table header again and "page i / n"', async () => {
    const b = await annexEstimate();
    const q = await quoteOf(b.quoteId);
    const map = await c.data<{ rows: AnnexMapRow[] }>('calc.annex_map', owner(), { id: b.id });
    // 80 copies of the quote lines in the pure document (the page logic is the same code)
    const many: AnnexQuote = { ...q, lines: Array.from({ length: 80 }, (_, i) => ({ ...q.lines[i % q.lines.length]!, quoteLineId: `q${i}`, position: i + 1 })) };
    const rows = many.lines.map((l, i) => ({ ...map.rows[i % map.rows.length]!, quoteLineId: l.quoteLineId, position: i + 1, sectionId: `s${Math.floor(i / 4)}` }));
    const pdf = await renderAnnex(annexDoc(many, rows, { company: { name: 'Annexe A SARL', lines: [] }, buyer: { name: 'Client', lines: [] } }, 'fr'));
    expect(pdfPages(pdf)).toBeGreaterThan(1);
    const text = pdfTextLayer(pdf);
    expect(text).toContain(`page 1 / ${pdfPages(pdf)}`);
    expect(text.split('Désignation').length - 1).toBeGreaterThan(1);
  });
});

describe('the annex PDF (AR, right to left)', () => {
  it('renders in Arabic with the Arabic font, mirrored columns, the quote\'s figures and Arabic section titles', async () => {
    const b = await annexEstimate();
    const q = await quoteOf(b.quoteId);
    const res = await annexOf(owner(), b.id, 'ar');
    expect(res.statusCode).toBe(200);
    const pdf = pdfOf(res);
    const raw = pdf.toString('latin1');
    expect(raw).toMatch(/IBMPlexSansArabic-Regular/);
    expect(raw).toMatch(/IBMPlexSansArabic-Bold/);
    const text = pdfTextLayer(pdf);
    for (const w of ['ملحق عرض الأثمان', 'البيان', 'الكمية', 'الوحدة', 'ثمن الوحدة', 'المبلغ دون ضريبة', 'الضريبة على القيمة المضافة', 'المجموع شامل الضريبة', 'طلاء الجدران']) {
      expect([w, hasWords(text, w)]).toEqual([w, true]);
    }
    expect(res.json()).toMatchObject({ fileName: expect.stringContaining('ملحق عرض الأثمان') });
    for (const l of q.lines) expect(text).toContain(money(l.htCentimes));
    expect(text).toContain(`${money(q.htCentimes)} DH`);
  });

  it('the columns are mirrored: designation at the right edge in Arabic, at the left edge in French; the amount the other way', () => {
    for (const hasDiscount of [false, true]) {
      const fr = annexColumns(false, hasDiscount);
      const ar = annexColumns(true, hasDiscount);
      const last = fr.widths.length - 1;
      expect(fr.xs[0]).toBe(40);
      expect(fr.xs[last]! + fr.widths[last]!).toBeCloseTo(595.28 - 40, 5);
      expect(ar.xs[0]! + ar.widths[0]!).toBeCloseTo(595.28 - 40, 5);
      expect(ar.xs[last]).toBe(40);
      expect(ar.widths).toEqual(fr.widths);
    }
  });
});

describe('filed with the quote (Drive document, existing record-document link)', () => {
  it('making the quote files ONE annex as a document of the quote, in the Ventes folder, readable and customer-safe', async () => {
    const b = await annexEstimate();
    const docs = await c.data<{ count: number; rows: { id: string; name: string; fileId: string; docType: string | null; folderName: string | null; linkedType: string; linkedId: string; currentVersion: number; mime: string }[] }>(
      'drive.record_documents', owner(), { recordType: 'quote', recordId: b.quoteId });
    expect(docs.rows.map((d) => d.docType)).toEqual(['calc_annex']);
    for (const d of docs.rows) {
      expect(d).toMatchObject({ linkedType: 'quote', linkedId: b.quoteId, mime: 'application/pdf', currentVersion: 1 });
      expect(d.name).toBe('Annexe au devis.pdf'); // a draft quote has no number yet; the customer's language is FR
      const f = await download(owner(), d.fileId);
      expect(f.statusCode).toBe(200);
      const text = pdfTextLayer(f.rawPayload);
      expect(text).toContain('Annexe au devis');
      for (const w of FORBIDDEN_WORDS) expect([d.docType, w, text.includes(w)]).toEqual([d.docType, w, false]);
    }
    // a seller (sales.view, no calc code) can read the quote's documents and the annex route too
    expect((await annexOf(seller(), b.id)).statusCode).toBe(200);
  });

  it('asking again with the same quote files nothing new; a changed quote (updated, then sent) is a new VERSION of the same document', async () => {
    const b = await annexEstimate();
    const list = async () =>
      (await c.data<{ rows: { id: string; name: string; currentVersion: number; docType: string }[] }>('drive.record_documents', owner(), { recordType: 'quote', recordId: b.quoteId })).rows;
    const before = (await list()).find((d) => d.docType === 'calc_annex')!;
    const files = async () => Number((await t.asAdmin((q) => q<{ n: string }>('SELECT count(*)::text AS n FROM files WHERE company_id = $1', [A.companyId])))[0]!.n);
    const n0 = await files();
    const again = (await annexOf(owner(), b.id)).json() as { documentId: string };
    expect(again.documentId).toBe(before.id);
    expect(await files()).toBe(n0); // same bytes: no new file, no new version
    expect((await list()).find((d) => d.docType === 'calc_annex')!.currentVersion).toBe(1);

    // « Mettre à jour le devis » after a price change: the annex is refiled (version 2)
    let e = await c.get(owner(), b.id);
    await c.price(owner(), e, { rateBp: 3000 });
    e = await c.get(owner(), b.id);
    await c.data('calc.update_quote', owner(), { id: b.id, revision: e.revision });
    const afterUpdate = (await list()).find((d) => d.docType === 'calc_annex')!;
    expect(afterUpdate).toMatchObject({ id: before.id, currentVersion: 2 });

    // sent from Ventes: the number appears, the draft mark goes: the next download refiles (version 3) and renames
    await asOwner('SELECT app.send_quote($1)::text AS id', [b.quoteId]);
    const q = await quoteOf(b.quoteId);
    expect(q.displayNumber).toMatch(/^DV-/);
    const res = await annexOf(owner(), b.id);
    const body = res.json() as { documentId: string; fileName: string };
    expect(body.documentId).toBe(before.id);
    expect(body.fileName).toBe(`Annexe au devis ${q.displayNumber}.pdf`);
    const sent = (await list()).find((d) => d.docType === 'calc_annex')!;
    expect(sent).toMatchObject({ id: before.id, currentVersion: 3, name: body.fileName });
    const text = pdfTextLayer(pdfOf(res));
    expect(text).toContain(`Annexe au devis ${q.displayNumber}`);
    expect(text).not.toContain('BROUILLON');
    expect(text).toContain(`${money(q.htCentimes)} DH`);
  });

  it('the annex is filed in the quote\'s document language (the customer\'s: AR here); the other language is answered on demand and never stored', async () => {
    await t.asAdmin((q) => q(`UPDATE customers SET preferred_language = 'ar' WHERE company_id = $1 AND id = $2`, [A.companyId, customer]));
    try {
      const b = await annexEstimate();
      expect((await c.data<{ lang: string }>('calc.annex_map', owner(), { id: b.id })).lang).toBe('ar');
      const list = async () =>
        (await c.data<{ rows: { id: string; name: string; fileId: string; docType: string; currentVersion: number }[] }>('drive.record_documents', owner(), { recordType: 'quote', recordId: b.quoteId })).rows;
      const rows = await list();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ docType: 'calc_annex', currentVersion: 1, name: 'ملحق عرض الأثمان.pdf' });
      expect(hasWords(pdfTextLayer((await download(owner(), rows[0]!.fileId)).rawPayload), 'ملحق عرض الأثمان')).toBe(true);
      const files = async () => Number((await t.asAdmin((q) => q<{ n: string }>('SELECT count(*)::text AS n FROM files WHERE company_id = $1', [A.companyId])))[0]!.n);
      const n0 = await files();
      // no lang: the document language, same bytes, nothing new
      const same = (await annexOf(owner(), b.id)).json() as { documentId: string; filed: boolean; fileName: string };
      expect(same).toMatchObject({ documentId: rows[0]!.id, filed: true, fileName: 'ملحق عرض الأثمان.pdf' });
      // the other language on demand: the PDF is answered, nothing is filed, no second document, no new version
      const fr = await annexOf(owner(), b.id, 'fr');
      expect(fr.json()).toMatchObject({ documentId: null, filed: false, fileName: 'Annexe au devis.pdf' });
      expect(pdfTextLayer(pdfOf(fr))).toContain('Annexe au devis');
      const after = await list();
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({ id: rows[0]!.id, currentVersion: 1 });
      expect(await files()).toBe(n0);
    } finally {
      await t.asAdmin((q) => q(`UPDATE customers SET preferred_language = 'fr' WHERE company_id = $1 AND id = $2`, [A.companyId, customer]));
    }
  });

  it('a user without Drive rights still gets the PDF (filed: false) and the quote is made all the same', async () => {
    const b = await annexEstimate();
    await t.asAdmin((q) => q(`DELETE FROM role_permissions WHERE company_id = $1 AND role_id = $2 AND permission_code IN ('drive.view', 'drive.upload')`, [A.companyId, A.roleIds.ventes]));
    const res = await annexOf(seller(), b.id);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ filed: false, documentId: null });
  });
});

describe('the internal sheet PDF', () => {
  it('shows the costs, rates, margins and indicators; refused to calc.use and to a seller; answered and never stored', async () => {
    const b = await annexEstimate();
    const files = async () => Number((await t.asAdmin((q) => q<{ n: string }>('SELECT count(*)::text AS n FROM files WHERE company_id = $1', [A.companyId])))[0]!.n);
    const docs = async () => Number((await t.asAdmin((q) => q<{ n: string }>('SELECT count(*)::text AS n FROM drive_documents WHERE company_id = $1', [A.companyId])))[0]!.n);
    const attach = async () => Number((await t.asAdmin((q) => q<{ n: string }>('SELECT count(*)::text AS n FROM calc_attachments WHERE company_id = $1', [A.companyId])))[0]!.n);
    const [f0, d0, a0] = [await files(), await docs(), await attach()];
    const quoteDocs = async () => (await c.data<{ count: number }>('drive.record_documents', owner(), { recordType: 'quote', recordId: b.quoteId })).count;
    const qd0 = await quoteDocs();

    const res = await sheetOf(owner(), b.id);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { fileName: string; pdfBase64: string; bytes: number; documentId?: unknown; fileId?: unknown };
    expect(Object.keys(body).sort()).toEqual(['bytes', 'fileName', 'pdfBase64']); // no fileId, no documentId: nothing was stored
    expect(res.headers['cache-control']).toBe('no-store');
    expect(body.fileName).toContain('(interne)');
    const text = pdfTextLayer(pdfOf(res));
    expect(text).toContain('FICHE INTERNE');
    expect(text).toContain('Indicateurs');
    expect(text).toContain('Coût total');
    expect(text).toContain('Marge');
    for (const l of b.e.lines) {
      expect(text).toContain(l.label);
      expect(text).toContain(money(l.costCentimes ?? 0));
    }
    expect(text).toContain('FRAIS-INTERNES-SECRETS');
    expect(text).toContain(`${money(b.e.costCentimes ?? 0)} DH`);
    expect(text).toContain('25 %'); // the global rate

    // nothing stored, nothing attached to the quote or the calculation
    expect([await files(), await docs(), await attach(), await quoteDocs()]).toEqual([f0, d0, a0, qd0]);

    // Arabic sheet renders too
    const ar = await sheetOf(owner(), b.id, 'ar');
    expect(ar.statusCode).toBe(200);
    expect(hasWords(pdfTextLayer(pdfOf(ar)), 'وثيقة داخلية')).toBe(true);

    // refused: the métreur (calc.use only) and the seller (no calc code)
    for (const k of [metreur(), seller()]) {
      const r = await sheetOf(k, b.id);
      expect([r.statusCode, (r.json() as { code: string }).code]).toEqual([403, 'forbidden_role']);
    }
    // another company: not found
    expect((await sheetOf(tok(B, 'owner'), b.id)).statusCode).toBe(404);
  });

  it('the internal sheet is never part of what the quote files: the filed annexes hold none of its words', async () => {
    const b = await annexEstimate();
    await sheetOf(owner(), b.id);
    const docs = await c.data<{ rows: { fileId: string }[] }>('drive.record_documents', owner(), { recordType: 'quote', recordId: b.quoteId });
    expect(docs.rows).toHaveLength(1);
    for (const d of docs.rows) {
      const text = pdfTextLayer((await download(owner(), d.fileId)).rawPayload);
      expect(text).not.toContain('FICHE INTERNE');
      expect(text).not.toContain('Indicateurs');
    }
  });
});

describe('calc.annex_map and the routes: rights and walls', () => {
  it('answers a closed list of keys, no money; not_found without a quote or for another company; an AI channel is refused', async () => {
    const b = await annexEstimate();
    const m = await c.data<{ quoteId: string; customerMode: string; rows: Record<string, unknown>[] }>('calc.annex_map', owner(), { id: b.id });
    expect(Object.keys(m).sort()).toEqual(['customerMode', 'lang', 'quoteId', 'rows']);
    expect(m).toMatchObject({ lang: 'fr' });
    expect(m.rows).toHaveLength(6);
    for (const r of m.rows) expect(Object.keys(r).sort()).toEqual(['groupId', 'groupTitle', 'position', 'priceNo', 'quoteLineId', 'sectionId', 'sectionTitle', 'unit']);
    const json = JSON.stringify(m);
    expect(json).not.toContain('FRAIS-INTERNES-SECRETS');
    // walked, not searched as a substring: a random UUID can hold any digits. No cost key, and no value equals a secret cost.
    expectNoMoney(m, {
      keys: /cost|margin/i,
      amounts: [...secretCosts(b, await quoteOf(b.quoteId)).map((s) => s.replace(/\s/g, '')), ...b.e.lines.flatMap((l) => (l.costCentimes === null ? [] : [l.costCentimes]))],
      label: 'calc.annex_map',
    });

    // no quote yet
    const bare = await c.create(owner(), { templateKey: 'libre', title: 'Sans devis', customerId: customer });
    expect((await c.op('calc.annex_map', owner(), { id: bare })).body.code).toBe('not_found');
    expect((await annexOf(owner(), bare)).statusCode).toBe(404);
    // another company
    expect((await c.op('calc.annex_map', tok(B, 'owner'), { id: b.id })).body.code).toBe('not_found');
    expect((await annexOf(tok(B, 'owner'), b.id)).statusCode).toBe(404);
    // a métreur has no sales.view: refused
    expect((await c.op('calc.annex_map', metreur(), { id: b.id })).body.code).toBe('forbidden_role');
    // unauthenticated / bad input
    expect((await app.inject({ method: 'POST', url: `/v1/calc/${b.id}/annex`, payload: {} })).statusCode).toBe(401);
    expect((await post('/v1/calc/not-a-uuid/annex', owner())).statusCode).toBe(400);
    expect((await post(`/v1/calc/${b.id}/annex`, owner(), { lang: 'de' })).statusCode).toBe(400);

    // an AI channel (owner included): refused in the database
    const ctx = { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId };
    const err = await t
      .asUser(ctx, async (q) => {
        await q(`SELECT set_config('app.ai_channel', '1', true)`);
        return q('SELECT app.calc_annex_map($1::uuid)', [b.id]);
      })
      .then(() => null, (x: Error) => x.message);
    expect(err).toBe('forbidden_role');
  });

  const liveDocs = async (quoteId: string) =>
    (await c.data<{ count: number; rows: { docType: string | null }[] }>('drive.record_documents', owner(), { recordType: 'quote', recordId: quoteId }));
  const binned = async (quoteId: string) =>
    t.asAdmin((q) => q<{ doc_type: string; trashed: boolean }>(
      `SELECT doc_type, trashed_at IS NOT NULL AS trashed FROM drive_documents WHERE company_id = $1 AND linked_type = 'quote' AND linked_id = $2`, [A.companyId, quoteId]));

  it('a detached quote has no annex any more: the filed annex goes to the Drive bin (1418), whoever detaches', async () => {
    const b = await annexEstimate();
    expect((await liveDocs(b.quoteId)).rows.map((r) => r.docType)).toEqual(['calc_annex']);
    // the seller holds sales.manage but neither drive.manage nor calc.use: the bin does not depend on the caller's Drive rights
    await t.asAdmin((q) => q(`DELETE FROM role_permissions WHERE company_id = $1 AND role_id = $2 AND permission_code = 'drive.manage'`, [A.companyId, A.roleIds.ventes]));
    await c.data('calc.detach_quote', seller(), { quoteId: b.quoteId });
    expect((await c.op('calc.annex_map', owner(), { id: b.id })).body.code).toBe('not_found');
    expect((await annexOf(owner(), b.id)).statusCode).toBe(404);
    // no live annex on the quote's documents; the document is in the bin (restorable), not erased
    expect((await liveDocs(b.quoteId)).count).toBe(0);
    expect(await binned(b.quoteId)).toEqual([{ doc_type: 'calc_annex', trashed: true }]);
    const log = await t.asAdmin((q) => q<{ action: string }>(`SELECT action FROM drive_events WHERE company_id = $1 AND action = 'trash' ORDER BY seq DESC LIMIT 1`, [A.companyId]));
    expect(log).toEqual([{ action: 'trash' }]);
  });

  it('a draft quote cancelled (its link released) also bins its annex; another quote\'s annex is untouched', async () => {
    const keep = await annexEstimate();
    const gone = await annexEstimate();
    await c.data('quotes.cancel', owner(), { quoteId: gone.quoteId });
    expect((await liveDocs(gone.quoteId)).count).toBe(0);
    expect(await binned(gone.quoteId)).toEqual([{ doc_type: 'calc_annex', trashed: true }]);
    expect((await liveDocs(keep.quoteId)).rows.map((r) => r.docType)).toEqual(['calc_annex']);
  });
});
