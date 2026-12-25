// Gate 1 data proof tests: pure arg parsing + output formatting + DB integration + strictly READ-ONLY proof.
// Fictitious mock companies only (never touches real company data).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../../db/src/db.js';
import { seedCatalog, seedCompany, type SeededCatalog, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import {
  formatImportCompareReport,
  formatInvoiceDisplayNumber,
  formatMad,
  formatQty,
  parseCodesList,
  parseImportCompareArgs,
  runImportCompare,
  type ImportCompareReport,
} from '../src/cli/import-compare.js';

const FAKE_CO = '11111111-1111-4111-8111-111111111111';
const FAKE_USER = '22222222-2222-4222-8222-222222222222';

describe('import-compare CLI: pure arg parsing and formatting', () => {
  it('parses required and optional flags, repeatable --codes, and --codes-file with comments/dedup', () => {
    const fileContent = '# Sampled 30 codes\nWOOD-01, SCREW-02\nSCREW-02; PAINT-03\n\n  # blank\n';
    const args = parseImportCompareArgs(
      [
        '--company',
        FAKE_CO,
        '--cutoff',
        '2026-06-30',
        '--codes',
        'BOLT-00, WOOD-01',
        '--codes',
        'NAIL-04',
        '--codes-file',
        'codes.txt',
        '--user',
        FAKE_USER,
        '--format',
        'markdown',
      ],
      () => fileContent,
    );
    expect(args).toEqual({
      companyId: FAKE_CO,
      cutoffDate: '2026-06-30',
      productCodes: ['BOLT-00', 'WOOD-01', 'NAIL-04', 'SCREW-02', 'PAINT-03'],
      userId: FAKE_USER,
      format: 'markdown',
    });
  });

  it('rejects malformed UUIDs, impossible dates, unknown flags, duplicate flags, and bad format', () => {
    expect(() => parseImportCompareArgs(['--company', 'not-a-uuid', '--cutoff', '2026-06-30'])).toThrow('invalid_input');
    expect(() => parseImportCompareArgs(['--company', FAKE_CO, '--cutoff', '2026-02-30'])).toThrow('invalid_input');
    expect(() => parseImportCompareArgs(['--company', FAKE_CO, '--cutoff', '2026-13-01'])).toThrow('invalid_input');
    expect(() => parseImportCompareArgs(['--company', FAKE_CO])).toThrow('invalid_input');
    expect(() => parseImportCompareArgs(['--company', FAKE_CO, '--cutoff', '2026-06-30', '--format', 'xml'])).toThrow('invalid_input');
    expect(() => parseImportCompareArgs(['--company', FAKE_CO, '--cutoff', '2026-06-30', '--unknown', '1'])).toThrow('invalid_input');
    expect(() => parseImportCompareArgs(['--company', FAKE_CO, '--company', FAKE_CO, '--cutoff', '2026-06-30'])).toThrow('invalid_input');
    expect(() => parseImportCompareArgs(['--company', FAKE_CO, '--cutoff', '2026-06-30', '--user', 'bad'])).toThrow('invalid_input');
  });

  it('formats MAD amounts, quantities, invoice display numbers, and all 4 output formats', () => {
    expect(formatMad(0)).toBe('0,00 MAD');
    expect(formatMad(1250050)).toBe('12 500,50 MAD');
    expect(formatMad(-45005)).toBe('-450,05 MAD');
    expect(formatQty('10.000')).toBe('10');
    expect(formatQty('12.500')).toBe('12.5');
    expect(formatQty('0.125')).toBe('0.125');
    expect(formatQty(null)).toBe('-');
    expect(parseCodesList('A, B;\n# skip\nC')).toEqual(['A', 'B', 'C']);
    expect(formatInvoiceDisplayNumber('{kind_prefix}-{year}-{number:0000}', 'invoice', 2026, 413)).toBe('FA-2026-0413');
    expect(formatInvoiceDisplayNumber('{kind_prefix}/{year}/{number:00000}', 'credit_note', 2026, 7)).toBe('AV/2026/00007');

    const sample: ImportCompareReport = {
      readOnly: true,
      companyId: FAKE_CO,
      companyName: 'Mock Atelier',
      cutoffDate: '2026-06-30',
      customers: { active: 2, inactive: 1, total: 3 },
      suppliers: { active: 1, inactive: 0, total: 1 },
      ar: { openInvoicesCentimes: 150000, unallocatedCentimes: 0, creditCentimes: 0, pendingInstrumentsCentimes: 0, netCentimes: 150000, openCount: 1 },
      ap: { openInvoicesCentimes: 80000, unallocatedCentimes: 0, creditCentimes: 0, pendingInstrumentsCentimes: 0, netCentimes: 80000, openCount: 1 },
      customerOpenInvoices: [
        {
          id: randomUUID(),
          number: 'INV/2026/0001',
          kind: 'opening',
          customerName: 'Client Alpha',
          invoiceDate: '2026-06-10',
          dueDate: '2026-07-10',
          totalCentimes: 150000,
          openCentimes: 150000,
          paymentState: 'not_paid',
        },
      ],
      supplierOpenBills: [
        {
          id: randomUUID(),
          number: 'BILL/2026/0009',
          supplierRef: 'F-900',
          kind: 'opening',
          supplierName: 'Fournisseur Beta',
          invoiceDate: '2026-06-12',
          dueDate: '2026-07-12',
          totalCentimes: 80000,
          openCentimes: 80000,
          paymentState: 'not_paid',
        },
      ],
      stock: [
        { requestedCode: 'WOOD-01', found: true, itemId: randomUUID(), code: 'WOOD-01', name: 'Bois', unitCode: 'm2', qtyBase: '25.500', usableQtyBase: '20.500' },
        { requestedCode: 'MISSING', found: false, itemId: null, code: null, name: null, unitCode: null, qtyBase: null, usableQtyBase: null },
      ],
      invoiceSequence: {
        year: 2026,
        lastNumber: 412,
        nextNumber: 413,
        format: '{kind_prefix}-{year}-{number:0000}',
        nextDisplayNumber: 'FA-2026-0413',
        warning: {
          code: 'below_opening_reference',
          maxOpeningRef: 'ODOO/2026/0500',
          maxOpeningNumber: 500,
          nextNumber: 413,
          suggestedNextNumber: 501,
        },
      },
    };

    const table = formatImportCompareReport(sample, 'table');
    expect(table).toContain('IMPORT COMPARISON REPORT (READ-ONLY)');
    expect(table).toContain('OPEN CUSTOMER INVOICES (AR: 1)');
    expect(table).toContain('OPEN SUPPLIER BILLS (AP: 1)');
    expect(table).toContain('INV/2026/0001');
    expect(table).toContain('BILL/2026/0009');
    expect(table).toContain('1 500,00 MAD');
    expect(table).toContain('800,00 MAD');
    expect(table).toContain('WOOD-01');
    expect(table).toContain('25.5');
    expect(table).toContain('20.5');
    expect(table).toContain('NOT FOUND');
    expect(table).toContain('FA-2026-0413');
    expect(table).toContain('WARNING: <= imported opening ref ODOO/2026/0500 (500), set >= 501');

    const md = formatImportCompareReport(sample, 'markdown');
    expect(md).toContain('# Import Comparison Report (READ-ONLY)');
    expect(md).toContain('## Open Customer Invoices — AR (1)');
    expect(md).toContain('## Open Supplier Bills — AP (1)');
    expect(md).toContain('| INV/2026/0001 | Client Alpha |');
    expect(md).toContain('WARNING: <= imported opening ref ODOO/2026/0500');

    const json = JSON.parse(formatImportCompareReport(sample, 'json')) as ImportCompareReport;
    expect(json.readOnly).toBe(true);
    expect(json.ar.openInvoicesCentimes).toBe(150000);
    expect(json.ap.openInvoicesCentimes).toBe(80000);
    expect(json.invoiceSequence.warning).toEqual(sample.invoiceSequence.warning);

    const tsv = formatImportCompareReport(sample, 'tsv');
    expect(tsv).toContain('AR_OPEN\tINV/2026/0001\tClient Alpha\t2026-06-10\t2026-07-10\t150000\t150000\tnot_paid');
    expect(tsv).toContain('AP_OPEN\tBILL/2026/0009\tF-900\tFournisseur Beta\t2026-06-12\t2026-07-12\t80000\tnot_paid');
    expect(tsv).toContain('STOCK\tMISSING\tNOT_FOUND');
    expect(tsv).toContain('WARNING\tinvoice_sequence\tbelow_opening_reference\tODOO/2026/0500\t500\t413\t501');
  });
});

describe('import-compare CLI: DB integration, cut-off accuracy, isolation, and read-only guarantees', () => {
  let t: TestDb;
  let invA: InvoicingCo;
  let coB: SeededCompany;
  let catB: SeededCatalog;

  beforeAll(async () => {
    t = await createTestDb();
    invA = await seedInvoicing(t, 'Gate1 Compare Mock A');
    coB = await seedCompany(t, 'Gate1 Compare Isolation B');
    catB = await seedCatalog(t, coB.companyId);

    const ownerA = invA.as('owner');
    const ownerB = { userId: coB.userIds.owner, companyId: coB.companyId };

    // Company A already has 1 active customer (invA.p.customer) and 1 active supplier (invA.p.supplier).
    // Add 1 more active customer, 1 inactive customer, and 1 more active supplier.
    const cust2 = (
      await t.asUser(ownerA, (q) =>
        q<{ id: string }>(`SELECT app.create_customer($1, $2, $3::jsonb)::text AS id`, [
          'Client B Mock',
          'placeholder:mock',
          JSON.stringify({ is_company: true, legal_name: 'Client B Mock SARL', address: 'Rabat', ice: '002000000000002' }),
        ]),
      )
    )[0]!.id;
    const custInactive = (
      await t.asUser(ownerA, (q) =>
        q<{ id: string }>(`SELECT app.create_customer($1, $2, $3::jsonb)::text AS id`, [
          'Ancien Client',
          'placeholder:mock',
          JSON.stringify({ is_company: true, legal_name: 'Ancien Client SARL', address: 'Fes' }),
        ]),
      )
    )[0]!.id;
    await t.asAdmin((q) => q(`UPDATE public.customers SET active = false WHERE id = $1`, [custInactive]));

    const supp2 = (
      await t.asUser(ownerA, (q) =>
        q<{ id: string }>(`SELECT app.create_supplier($1, $2, $3::jsonb)::text AS id`, [
          'Fournisseur B Mock',
          'placeholder:mock',
          JSON.stringify({ is_company: true, legal_name: 'Fournisseur B SARL', address: 'Tanger' }),
        ]),
      )
    )[0]!.id;

    // Customer open items (Odoo opening before cut-off 2025-06-30)
    const openCust1 = (
      await t.asUser(ownerA, (q) =>
        q<{ id: string }>(`SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, $2, $3, $4::date, $5::date)::text AS id`, [
          invA.p.customer,
          'ODOO/2025/0010',
          250000, // 2 500,00 MAD
          '2025-06-05',
          '2025-07-05',
        ]),
      )
    )[0]!.id;
    // Partial payment BEFORE cut-off: 500,00 MAD -> leaves 2 000,00 MAD open as of 2025-06-30
    await t.asUser(ownerA, (q) =>
      q(`SELECT app.record_customer_payment_once($1, $2, 'transfer', 50000, '2025-06-20'::date, '{}'::jsonb, NULL, $3::jsonb)`, [
        randomUUID(),
        invA.p.customer,
        JSON.stringify([{ document_id: openCust1, amount_centimes: 50000 }]),
      ]),
    );
    // Payment AFTER cut-off: 1 000,00 MAD on 2025-07-10 -> MUST NOT reduce open amount on 2025-06-30!
    await t.asUser(ownerA, (q) =>
      q(`SELECT app.record_customer_payment_once($1, $2, 'transfer', 100000, '2025-07-10'::date, '{}'::jsonb, NULL, $3::jsonb)`, [
        randomUUID(),
        invA.p.customer,
        JSON.stringify([{ document_id: openCust1, amount_centimes: 100000 }]),
      ]),
    );

    // Posted Mosaid invoice BEFORE cut-off: 1 200,00 MAD TTC (prices_include_vat = true on seeded company)
    const invBefore = await createInvoice(t, ownerA, invA.p.customer, [serviceLine(120000, 'Prestation')], '2025-06-15');
    await approveInvoiceText(t, invA, invBefore);
    await postInvoice(t, ownerA, invBefore);

    // Customer open item AFTER cut-off (2025-07-05) -> MUST BE EXCLUDED at cut-off 2025-06-30!
    await t.asUser(ownerA, (q) =>
      q(`SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, $2, $3, $4::date, $5::date)`, [cust2, 'ODOO/2025/POST', 999900, '2025-07-05', '2025-08-05']),
    );

    // Supplier open bills BEFORE cut-off
    const openSupp1 = (
      await t.asUser(ownerA, (q) =>
        q<{ id: string }>(`SELECT app.add_supplier_open_item_once(gen_random_uuid(), $1, $2, $3, $4, $5::date, $6::date)::text AS id`, [
          invA.p.supplier,
          'BILL/2025/0041',
          'SUP-INV-41',
          180000, // 1 800,00 MAD
          '2025-06-08',
          '2025-07-08',
        ]),
      )
    )[0]!.id;
    // Partial payment to supplier BEFORE cut-off: 300,00 MAD -> leaves 1 500,00 MAD open
    await t.asUser(ownerA, (q) =>
      q(`SELECT app.record_supplier_payment_once($1, $2, 'transfer', 30000, '2025-06-25'::date, '{}'::jsonb, NULL, $3::jsonb)`, [
        randomUUID(),
        invA.p.supplier,
        JSON.stringify([{ document_id: openSupp1, amount_centimes: 30000 }]),
      ]),
    );

    // Second supplier open bill BEFORE cut-off: 700,00 MAD
    await t.asUser(ownerA, (q) =>
      q(`SELECT app.add_supplier_open_item_once(gen_random_uuid(), $1, $2, $3, $4, $5::date, $6::date)`, [
        supp2,
        'BILL/2025/0042',
        'SUP-INV-42',
        70000,
        '2025-06-18',
        '2025-07-18',
      ]),
    );
    // Supplier open bill AFTER cut-off (2025-07-04) -> MUST BE EXCLUDED at cut-off 2025-06-30!
    await t.asUser(ownerA, (q) =>
      q(`SELECT app.add_supplier_open_item_once(gen_random_uuid(), $1, $2, $3, $4, $5::date, $6::date)`, [
        supp2,
        'BILL/2025/POST',
        'SUP-POST',
        500000,
        '2025-07-04',
        '2025-08-04',
      ]),
    );

    // Stock movements on Company A items (invA.cat has WOOD and invA.chair is CHAIR):
    // WOOD: +10 opening on 2025-06-01; +5 receipt on 2025-07-02 (excluded at 2025-06-30);
    //       transfer 2 to damaged today (excluded at 2025-06-30, separated as usableQtyBase vs qtyBase at today).
    await t.asUser(ownerA, (q) =>
      q(
        `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 10, 50000, 'opening_import', NULL, NULL, '2025-06-01T10:00:00+01:00'::timestamptz, 0)`,
        [invA.cat.wood, invA.cat.warehouse],
      ),
    );
    await t.asUser(ownerA, (q) =>
      q(
        `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 5, 25000, 'receipt', NULL, NULL, '2025-07-02T09:00:00+01:00'::timestamptz, 0)`,
        [invA.cat.wood, invA.cat.warehouse],
      ),
    );
    await t.asUser(ownerA, (q) =>
      q(`SELECT app.transfer_stock($1, $2, $3, NULL, 2)`, [invA.cat.wood, invA.cat.warehouse, invA.cat.damaged]),
    );
    // CHAIR: +3.5 opening on 2025-06-30 (on cut-off day in Casablanca) -> INCLUDED!
    await t.asUser(ownerA, (q) =>
      q(
        `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 3.5, 35000, 'opening_import', NULL, NULL, '2025-06-30T22:30:00+01:00'::timestamptz, 0)`,
        [invA.chair, invA.cat.warehouse],
      ),
    );

    // Company B data (isolation check: must NEVER leak into Company A)
    const custB = (
      await t.asUser(ownerB, (q) =>
        q<{ id: string }>(`SELECT app.create_customer($1, $2, $3::jsonb)::text AS id`, [
          'Client Isolation B',
          'placeholder:mock',
          JSON.stringify({ is_company: true, legal_name: 'Client B', address: 'Agadir' }),
        ]),
      )
    )[0]!.id;
    await t.asUser(ownerB, (q) =>
      q(`SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, $2, $3, $4::date, $5::date)`, [custB, 'CO-B/001', 9999900, '2025-06-10', '2025-07-10']),
    );
    await t.asUser(ownerB, (q) =>
      q(`INSERT INTO public.items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'ONLY-B', 'Item B', 'placeholder:mock', $2)`, [
        coB.companyId,
        catB.piece,
      ]),
    );
  });

  afterAll(async () => {
    await t.db.close();
  });

  it('produces exact counts, AR/AP totals, open invoices/bills, and cut-off stock quantities with zero cross-company leakage', async () => {
    const report = await runImportCompare(t.db, {
      companyId: invA.co.companyId,
      cutoffDate: '2025-06-30',
      productCodes: ['WOOD', 'CHAIR', 'UNKNOWN-SKU', 'ONLY-B'],
      userId: null,
      format: 'table',
    });

    expect(report.readOnly).toBe(true);
    expect(report.companyName).toBe('Gate1 Compare Mock A');
    expect(report.customers).toEqual({ active: 2, inactive: 1, total: 3 });
    expect(report.suppliers).toEqual({ active: 2, inactive: 0, total: 2 });

    // AR: 2 000,00 (ODOO/2025/0010 after 500 before cutoff; 1 000 after cutoff ignored) + 1 200,00 (FA-2025-0001) = 3 200,00 MAD
    expect(report.ar.openInvoicesCentimes).toBe(320000);
    expect(report.ar.openCount).toBe(2);
    expect(report.customerOpenInvoices.map((r) => ({ number: r.number, openCentimes: r.openCentimes }))).toEqual([
      { number: 'ODOO/2025/0010', openCentimes: 200000 },
      { number: 'FA-2025-0001', openCentimes: 120000 },
    ]);
    // Sum of listed open invoices matches AR summary to the centime
    expect(report.customerOpenInvoices.reduce((s, r) => s + r.openCentimes, 0)).toBe(report.ar.openInvoicesCentimes);

    // AP: 1 500,00 (BILL/2025/0041 after 300 before cutoff) + 700,00 (BILL/2025/0042) = 2 200,00 MAD
    expect(report.ap.openInvoicesCentimes).toBe(220000);
    expect(report.ap.openCount).toBe(2);
    expect(report.supplierOpenBills.map((r) => ({ number: r.number, supplierRef: r.supplierRef, openCentimes: r.openCentimes }))).toEqual([
      { number: 'BILL/2025/0041', supplierRef: 'SUP-INV-41', openCentimes: 150000 },
      { number: 'BILL/2025/0042', supplierRef: 'SUP-INV-42', openCentimes: 70000 },
    ]);
    expect(report.supplierOpenBills.reduce((s, r) => s + r.openCentimes, 0)).toBe(report.ap.openInvoicesCentimes);

    // Stock at 2025-06-30: WOOD total=10 (excludes 2025-07-02 +5 and later damaged transfer); CHAIR=3.5; UNKNOWN & ONLY-B not found
    expect(report.stock.map((s) => ({ code: s.requestedCode, found: s.found, qty: s.qtyBase, usable: s.usableQtyBase }))).toEqual([
      { code: 'WOOD', found: true, qty: '10.000', usable: '10.000' },
      { code: 'CHAIR', found: true, qty: '3.500', usable: '3.500' },
      { code: 'UNKNOWN-SKU', found: false, qty: null, usable: null },
      { code: 'ONLY-B', found: false, qty: null, usable: null },
    ]);

    // At today's cut-off, WOOD reflects the 2025-07-02 +5 receipt (total=15) and separates the 2 damaged (usable=13)
    const today = (await t.asAdmin((q) => q<{ d: string }>(`SELECT to_char(app.today(), 'YYYY-MM-DD') AS d`)))[0]!.d;
    const reportToday = await runImportCompare(t.db, {
      companyId: invA.co.companyId,
      cutoffDate: today,
      productCodes: ['WOOD'],
      userId: null,
      format: 'table',
    });
    expect(reportToday.stock).toMatchObject([{ requestedCode: 'WOOD', found: true, qtyBase: '15.000', usableQtyBase: '13.000' }]);

    // Invoice sequence info: 1 invoice posted in 2025 -> next is FA-2025-0002, which is <= imported ODOO/2025/0010 (10) -> warns!
    expect(report.invoiceSequence).toEqual({
      year: 2025,
      lastNumber: 1,
      nextNumber: 2,
      format: '{kind_prefix}-{year}-{number:0000}',
      nextDisplayNumber: 'FA-2025-0002',
      warning: {
        code: 'below_opening_reference',
        maxOpeningRef: 'ODOO/2025/0010',
        maxOpeningNumber: 10,
        nextNumber: 2,
        suggestedNextNumber: 11,
      },
    });
    expect(formatImportCompareReport(report, 'table')).toContain('WARNING: <= imported opening ref ODOO/2025/0010 (10), set >= 11');

    // When nextNumber is set past imported opening refs (on a fresh company), CLI reports warning: null
    const invClean = await seedInvoicing(t, 'Gate1 Clean Seq Mock');
    await t.asUser(invClean.as('owner'), (q) =>
      q(`SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, 'ODOO/2025/0042', 10000, '2025-06-01'::date, '2025-07-01'::date)`, [invClean.p.customer]),
    );
    await t.asUser(invClean.as('owner'), (q) => q(`SELECT app.set_invoice_start_number(2025, 43, 'invoice')`));
    const cleanReport = await runImportCompare(t.db, {
      companyId: invClean.co.companyId,
      cutoffDate: '2025-06-30',
      productCodes: [],
      userId: null,
      format: 'table',
    });
    expect(cleanReport.invoiceSequence).toMatchObject({ nextNumber: 43, nextDisplayNumber: 'FA-2025-0043', warning: null });
    expect(formatImportCompareReport(cleanReport, 'table')).not.toContain('WARNING:');
  });

  it('enforces strictly READ-ONLY transaction (BEGIN TRANSACTION READ ONLY, ROLLBACK, zero DB mutations)', async () => {
    const countSnapshot = async () => {
      const [r] = await t.asAdmin((q) =>
        q<{ audit: number; counters: number; invoices: number; bills: number; moves: number }>(
          `SELECT (SELECT count(*)::int FROM public.audit_log) AS audit,
                  (SELECT count(*)::int FROM public.document_counters) AS counters,
                  (SELECT count(*)::int FROM public.invoices) AS invoices,
                  (SELECT count(*)::int FROM public.supplier_invoices) AS bills,
                  (SELECT count(*)::int FROM public.stock_movements) AS moves`,
        ),
      );
      return r!;
    };

    const before = await countSnapshot();
    const execLog: string[] = [];
    const spyDb: Db = {
      async exec(sql) {
        execLog.push(sql.trim());
        await t.db.exec(sql);
      },
      query: (sql, params) => t.db.query(sql, params),
      close: () => t.db.close(),
    };

    await runImportCompare(spyDb, {
      companyId: invA.co.companyId,
      cutoffDate: '2025-06-30',
      productCodes: ['WOOD'],
      userId: invA.co.userIds.owner,
      format: 'table',
    });

    expect(execLog[0]).toBe('BEGIN TRANSACTION READ ONLY');
    expect(execLog).toContain('SET LOCAL default_transaction_read_only = on');
    expect(execLog).toContain('SET LOCAL ROLE app_user');
    expect(execLog[execLog.length - 1]).toBe('ROLLBACK');
    expect(execLog.some((s) => /\bCOMMIT\b/i.test(s))).toBe(false);

    // Proof that PostgreSQL actually rejects any write inside BEGIN TRANSACTION READ ONLY
    await t.db.exec('BEGIN TRANSACTION READ ONLY');
    try {
      await expect(t.db.query(`UPDATE public.companies SET name = 'MUTATED' WHERE id = $1`, [invA.co.companyId])).rejects.toThrow(
        /read-only transaction/i,
      );
    } finally {
      await t.db.exec('ROLLBACK');
    }

    const after = await countSnapshot();
    expect(after).toEqual(before);
  });

  it('refuses unknown company and non-owner --user', async () => {
    await expect(
      runImportCompare(t.db, {
        companyId: randomUUID(),
        cutoffDate: '2025-06-30',
        productCodes: [],
        userId: null,
        format: 'table',
      }),
    ).rejects.toThrow('not_found');

    await expect(
      runImportCompare(t.db, {
        companyId: invA.co.companyId,
        cutoffDate: '2025-06-30',
        productCodes: [],
        userId: invA.co.userIds.worker,
        format: 'table',
      }),
    ).rejects.toThrow('forbidden_role');
  });
});
