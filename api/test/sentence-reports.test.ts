// Reports from one sentence: what the assistant may ask for (cardOf), the two new sums (supplier bills, expenses) against known
// documents, rights and companies kept apart, and the Excel / PDF file holding the same figures as the card. Test values only.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { readSheet } from 'read-excel-file/node';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { REPORT_SUBJECTS, REPORTS, reportFigures, reportRead, ReportSpec, reportTitle, type SpendAnswer } from '@erp/contract';
import type { UserCtx } from '../../db/src/testing.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { mapDbError } from '../src/errors.js';
import { runOp } from '../src/executor.js';
import { registerExportRoutes } from '../src/export/routes.js';
import { diskStore } from '../src/files/store.js';
import { webCookies } from '../src/http.js';
import { REGISTRY } from '../src/registry/index.js';
import { cardOf } from '../src/text-chat/cards.js';
import { bearer, fakeSessions, poolFor } from './helpers.js';

const ask = (args: object) => {
  const c = cardOf('afficher_rapport', args, true);
  return c?.kind === 'report' ? c.spec : null;
};
const spec = (s: Partial<ReportSpec> & Pick<ReportSpec, 'subject' | 'by'>): ReportSpec => ReportSpec.parse({ from: null, to: null, name: '', ...s });

describe('what a sentence becomes', () => {
  it('keeps what was said, and uses the usual grouping when none or a wrong one was', () => {
    expect(ask({ sujet: 'ventes', par: 'mois', du: '2026-01-01', au: '2026-12-31', nom: ' Atlas ' })).toEqual({ subject: 'sales', by: 'month', from: '2026-01-01', to: '2026-12-31', name: 'Atlas' });
    expect(ask({ sujet: 'depenses' })).toEqual({ subject: 'expenses', by: 'category', from: null, to: null, name: '' });
    expect(ask({ sujet: 'ventes', par: 'categorie' })?.by).toBe('customer');
    expect(ask({ sujet: 'commandes', par: 'vendeur' })?.by).toBe('salesperson');
    // what is owed is owed today: a period said by mistake is left out
    expect(ask({ sujet: 'impayes_clients', du: '2026-01-01' })).toEqual({ subject: 'unpaid_customers', by: 'customer', from: null, to: null, name: '' });
  });
  it('refuses what is not a report', () => {
    for (const args of [{}, { sujet: 'salaires' }, { sujet: 'ventes', du: 'janvier' }, { sujet: 'ventes', du: '2026-13-01' }, { sujet: 'ventes', du: '2026-12-31', au: '2026-01-01' }, { sujet: 'ventes', nom: 'x'.repeat(101) }, { sujet: 'ventes', sql: 'x' }])
      expect(ask(args), JSON.stringify(args)).toBeNull();
  });
});

describe('the figures', () => {
  let t: TestDb;
  let A: InvoicingCo;
  let B: InvoicingCo;
  let pool: ReturnType<typeof poolFor>;
  const app = Fastify();
  let clock = Date.now();
  const sessions = () => fakeSessions({
    owner: { ...A.as('owner'), deviceId: A.co.deviceId, pinVerifiedAt: new Date() },
    worker: { ...A.as('worker'), deviceId: A.co.deviceId },
    other: { ...B.as('owner'), deviceId: B.co.deviceId },
  });
  const val = async (c: UserCtx, sql: string, params: unknown[]) => (await t.asUser(c, (q) => q<{ v: string }>(sql, params)))[0]!.v;

  async function bill(c: InvoicingCo, total: number, on: string, corrects: string | null = null) {
    const id = await val(c.as('owner'), `SELECT app.propose_supplier_invoice($1, 'scan/f.jpg', NULL, $2::jsonb, $3::jsonb, $4)::text AS v`, [
      randomUUID(), JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: randomUUID(), invoice_date: on, total_centimes: total, vat_centimes: 0, ...(corrects ? { corrects_id: corrects } : {}) }),
      JSON.stringify([{ description: 'Bois', line_total_centimes: total, vat_centimes: 0, vat_rate_bp: 0 }]), corrects ? 'credit_note' : 'invoice',
    ]);
    return id;
  }
  async function expense(c: InvoicingCo, total: number, vat: number, on: string, category: string | null) {
    const id = await val(c.as('owner'), `SELECT app.propose_expense($1, 'test/t.jpg', NULL, $2::jsonb)::text AS v`, [
      randomUUID(), JSON.stringify({ total_centimes: total, vat_centimes: vat, vat_rate_bp: vat ? 2000 : 0, expense_date: on })]);
    await val(c.as('owner'), `SELECT app.confirm_expense($1, $2::jsonb)::text AS v`, [id, JSON.stringify({ paid_from: 'bank', category_id: category })]);
  }

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedInvoicing(t, 'Atelier RAP-A');
    B = await seedInvoicing(t, 'Atelier RAP-B');
    pool = poolFor(t);
    const fuel = await val(A.as('owner'), `SELECT app.create_expense_category('Carburant')::text AS v`, []);
    const food = await val(A.as('owner'), `SELECT app.create_expense_category('Repas')::text AS v`, []);
    await expense(A, 12_000, 2_000, '2026-10-05', fuel);
    await expense(A, 30_000, 0, '2026-11-02', fuel);
    await expense(A, 5_000, 0, '2026-11-30', food);
    await expense(A, 1_000, 0, '2026-12-01', null);
    await expense(B, 999_999, 0, '2026-11-15', null);
    const confirmBill = (id: string) => val(A.as('owner'), 'SELECT app.confirm_supplier_invoice($1)::text AS v', [id]);
    const first = await bill(A, 520_000, '2026-10-10');
    await confirmBill(first);
    await confirmBill(await bill(A, 20_000, '2026-10-20', first)); // the supplier's credit note: taken off
    await confirmBill(await bill(A, 250_000, '2026-11-10'));
    await bill(A, 777_777, '2026-11-11'); // proposed only: not counted
    await val(B.as('owner'), 'SELECT app.confirm_supplier_invoice($1)::text AS v', [await bill(B, 888_888, '2026-11-10')]);
    const invoice = await val(A.as('owner'), 'SELECT app.create_invoice_once($1, $2, $3::jsonb, app.today(), app.today() + 30, NULL)::text AS v', [randomUUID(), A.p.customer, JSON.stringify([serviceLine(1_200_000)])]);
    await approveInvoiceText(t, A, invoice);
    await postInvoice(t, A.as('owner'), invoice);

    app.setErrorHandler((err, _req, reply) => {
      const mapped = mapDbError(err);
      if (!mapped) console.error(err);
      return reply.code(mapped?.status ?? 500).send({ code: mapped?.code ?? 'internal' });
    });
    registerExportRoutes(app, { pool, sessions: sessions(), now: () => new Date(clock), files: diskStore(mkdtempSync(join(tmpdir(), 'erp-rep-'))), cookies: webCookies(false), ipMax: 10_000 });
    await app.ready();
  }, 120_000);
  beforeEach(() => {
    clock += 61_000;
  });
  afterAll(async () => {
    await app.close();
    await pool?.end();
    await t?.db.close();
  });

  const run = async (s: ReportSpec, who = 'owner') => {
    const { op, input } = reportRead(s);
    return runOp({ pool, sessions: sessions(), now: () => new Date() }, REGISTRY.get(op.name)!, who, op.input.parse(input));
  };
  const figures = async (s: ReportSpec, who = 'owner') => reportFigures(s, await run(s, who));
  const file = (s: object, format: 'xlsx' | 'pdf', who = 'owner', lang = 'fr') =>
    app.inject({ method: 'POST', url: '/v1/export/report', payload: { report: 'assistant', params: s, format, lang }, headers: bearer(who) });

  it('expenses by category: the largest first, both days kept, one without a category said so', async () => {
    const all = await figures(spec({ subject: 'expenses', by: 'category' }));
    expect(all.rows.map((r) => [r.label, r.count, r.first, r.total])).toEqual([['Carburant', 2, 40_000, 42_000], ['Repas', 1, 5_000, 5_000], [null, 1, 1_000, 1_000]]);
    expect(all.sum).toEqual({ count: 4, first: 46_000, total: 48_000 });
    const november = await figures(spec({ subject: 'expenses', by: 'category', from: '2026-11-02', to: '2026-11-30' }));
    expect(november.rows.map((r) => [r.label, r.total])).toEqual([['Carburant', 30_000], ['Repas', 5_000]]);
  });

  it('by month in order; supplier bills count once confirmed; a name filters; the other company stays out', async () => {
    expect((await figures(spec({ subject: 'expenses', by: 'month' }))).rows.map((r) => [r.key, r.total])).toEqual([['2026-10', 12_000], ['2026-11', 35_000], ['2026-12', 1_000]]);
    expect((await figures(spec({ subject: 'bills', by: 'month' }))).rows.map((r) => [r.key, r.total])).toEqual([['2026-10', 500_000], ['2026-11', 250_000]]);
    const [supplier] = (await figures(spec({ subject: 'bills', by: 'supplier' }))).rows;
    expect(supplier).toMatchObject({ count: 3, total: 750_000 });
    expect((await figures(spec({ subject: 'bills', by: 'supplier', name: supplier!.label!.toUpperCase() }))).sum.total).toBe(750_000);
    expect((await figures(spec({ subject: 'bills', by: 'supplier', name: 'personne' }))).rows).toEqual([]);
    expect((await figures(spec({ subject: 'bills', by: 'supplier' }), 'other')).sum.total).toBe(888_888);
  });

  it('every report the assistant can name is a valid read, on the screen and in both files', async () => {
    for (const subject of REPORT_SUBJECTS) {
      for (const by of REPORTS[subject]) {
        clock += 61_000;
        const s = spec({ subject, by });
        const f = await figures(s);
        const res = await file(s, 'xlsx');
        expect(res.statusCode, `${subject} ${by} ${res.body.slice(0, 200)}`).toBe(200);
        const rows = await readSheet(res.rawPayload);
        // header, the rows, the total: the last cell is the total in dirhams, as on the card
        expect(rows.at(-1)!.at(-1), `${subject} ${by}`).toBe(f.sum.total / 100);
        expect(rows).toHaveLength(f.rows.length + 2);
      }
    }
    const [sale] = (await figures(spec({ subject: 'sales', by: 'customer' }))).rows;
    expect(sale).toMatchObject({ count: 1, total: 1_200_000 });
    expect((await figures(spec({ subject: 'unpaid_customers', by: 'customer' }))).sum).toEqual({ count: null, first: 0, total: 1_200_000 });
  });

  it('the PDF opens in both languages, and each file is written in the journal', async () => {
    for (const lang of ['fr', 'ar']) {
      clock += 61_000;
      const res = await file(spec({ subject: 'expenses', by: 'month', from: '2026-10-01', to: '2026-12-31' }), 'pdf', 'owner', lang);
      expect(res.statusCode).toBe(200);
      expect(res.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
      expect(res.headers['content-disposition']).toMatch(/mosaid-rapport-\d{4}-\d\d-\d\d\.pdf/);
    }
    const log = await t.asAdmin((q) => q(`SELECT lang, row_count FROM export_log WHERE company_id = $1 AND target = 'assistant' AND format = 'pdf' ORDER BY lang`, [A.co.companyId]));
    expect(log).toEqual([{ lang: 'ar', row_count: 3 }, { lang: 'fr', row_count: 3 }]);
    expect(reportTitle({ subject: 'expenses', by: 'month' }, 'fr')).toBe('Dépenses par mois');
  });

  it('nobody reads what their screens refuse, on the card or in a file; a wrong report is refused', async () => {
    for (const subject of REPORT_SUBJECTS) {
      clock += 61_000;
      const s = spec({ subject, by: REPORTS[subject][0] });
      await expect(run(s, 'worker'), subject).rejects.toThrow();
      expect((await file(s, 'xlsx', 'worker')).statusCode, subject).toBe(403);
    }
    for (const bad of [{}, { ...spec({ subject: 'sales', by: 'month' }), by: 'category' }, { ...spec({ subject: 'sales', by: 'month' }), from: '2026-12-31', to: '2026-01-01' }]) {
      clock += 61_000;
      expect((await file(bad, 'xlsx')).statusCode).toBe(400);
    }
    const spend = (await run(spec({ subject: 'expenses', by: 'category' }))) as SpendAnswer;
    expect(spend.truncated).toBe(false);
  });
});
