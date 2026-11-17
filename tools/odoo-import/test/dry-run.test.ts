// Dry run on the fake Odoo exports: counts, refused rows with reasons, totals — and nothing written
// (no connection is even opened).
import { beforeAll, describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPlan, planIssues, type Plan } from '../src/plan.js';
import { matchInFile, partnerIndex, type OpenItemRecord } from '../src/validate.js';
import { summarize, type EntitySummary } from '../src/report.js';
import { CSV_FILES, EXPECTED, makeXlsxFixtures, TODAY } from './helpers.js';

let csvPlan: Plan;

const byEntity = (plan: Plan): Record<string, EntitySummary> => Object.fromEntries(summarize(plan).map((s) => [s.entity, { ...s, file: '' }]));
const codes = (plan: Plan, entity: string, severity: string): string[] =>
  planIssues(plan)
    .filter((i) => i.entity === entity && i.severity === severity)
    .map((i) => i.code);

beforeAll(async () => {
  csvPlan = await buildPlan(CSV_FILES, TODAY);
});

describe('dry run, CSV exports (French labels and import-compatible names)', () => {
  it('customers: 6 to load; no name rejected; same ICE merged into the first row; bad ICE warned [Verify]', () => {
    const s = byEntity(csvPlan).customers!;
    expect([s.rows, s.toLoad, s.rejected, s.skipped, s.duplicates, s.merged, s.iceWarnings]).toEqual([8, 6, 1, 0, 0, 1, 1]);
    expect(codes(csvPlan, 'customers', 'rejected')).toEqual(['no_name']);
    expect(codes(csvPlan, 'customers', 'warning')).toContain('merged_same_ice');
    expect(csvPlan.customers!.records[0]!.aliases).toEqual([{ row: 7, ref: 'odoo:__export__.res_partner_106_f1a6', name: 'Delta Doublon SARL' }]);
    const alpha = csvPlan.customers!.records[0]!;
    expect(alpha).toMatchObject({
      ref: 'odoo:__export__.res_partner_101_f1a1',
      name: 'Société Fictive Alpha SARL',
      ice: '999999999000001',
      address: '12, Rue Imaginaire, 20000',
      city: 'Casablanca',
      isCompany: true,
    });
    expect(alpha.extra.email).toBe('alpha@example.invalid');
    expect(csvPlan.customers!.records[1]!.ice).toBe('999999999000002'); // spaces dropped
    const gamma = csvPlan.customers!.records.find((r) => r.name === 'Gamma Démo SARLAU')!;
    expect(gamma.ice).toBeNull();
    expect(gamma.address).toBe('Bd Fictif 7, Étage 2');
    expect(csvPlan.customers!.records.find((r) => r.name === 'Mohamed Fictif')!.isCompany).toBe(false);
  });

  it('suppliers (technical names): 4 to load, repeated Odoo id rejected, short VAT kept as tax id', () => {
    const s = byEntity(csvPlan).suppliers!;
    expect([s.rows, s.toLoad, s.rejected, s.warnings]).toEqual([5, 4, 1, 0]);
    expect(codes(csvPlan, 'suppliers', 'rejected')).toEqual(['duplicate']);
    expect(csvPlan.suppliers!.records.find((r) => r.name === 'Transport Démo')).toMatchObject({ ice: null, taxId: '7654321' });
  });

  it('products (; and decimal comma): services skipped, duplicate code and no code rejected, code generated', () => {
    const s = byEntity(csvPlan).products!;
    expect([s.rows, s.toLoad, s.rejected, s.skipped, s.warnings]).toEqual([7, 4, 2, 1, 2]);
    expect(codes(csvPlan, 'products', 'rejected')).toEqual(['duplicate', 'no_code']);
    expect(codes(csvPlan, 'products', 'skipped')).toEqual(['service']);
    expect(codes(csvPlan, 'products', 'warning')).toEqual(['code_generated', 'bad_amount']);
    expect(csvPlan.products!.records.map((p) => [p.code, p.uom, p.salePriceCentimes, p.costCentimes])).toEqual([
      ['BOIS-CH-01', 'Unités', 45000, 31050],
      ['VIS-4x40', 'Unités', 3500, 2140],
      ['ODOO-13', 'L', 6000, 3800],
      ['PEINT-01', 'kg', 125000, null],
    ]);
  });

  it('open customer invoices: 5 to load, totals add up, every refusal has its reason', () => {
    const s = byEntity(csvPlan).customer_invoices!;
    expect([s.rows, s.toLoad, s.rejected, s.skipped, s.partnerNotFound]).toEqual([11, 5, 4, 2, 1]);
    expect(s.residualToLoadCentimes).toBe(EXPECTED.customerResidual);
    expect(s.residualToLoadCentimes).toBe(16_573_506);
    // credit note 500 + unknown partner 800 + duplicate 12 000 + future 100
    expect(s.residualRejectedCentimes).toBe(50_000 + 80_000 + 1_200_000 + 10_000);
    expect(codes(csvPlan, 'customer_invoices', 'rejected').sort()).toEqual(['credit_note', 'duplicate', 'future_date', 'partner_not_found'].sort());
    // Due date before the invoice date (an Odoo typo): loaded, due on the invoice date, flagged [Verify].
    expect(codes(csvPlan, 'customer_invoices', 'warning')).toEqual(['due_before_date']);
    expect(codes(csvPlan, 'customer_invoices', 'skipped').sort()).toEqual(['not_posted', 'paid']);
    expect(csvPlan.customer_invoices!.records.map((r) => [r.number, r.date, r.dueDate, r.residualCentimes])).toEqual([
      ['INV/2025/00101', '2025-01-15', '2025-02-14', 1_200_000],
      ['INV/2025/00102', '2025-02-03', '2025-03-05', 240_050],
      ['INV/2025/00103', '2025-03-10', null, 15_000_000],
      ['INV/2025/00107', '2025-04-01', '2025-04-01', 10_000],
      ['INV/2025/00109', '2025-04-14', '2025-05-14', 123_456],
    ]);
  });

  it('open supplier bills (signed amounts): sign turned to "owed", refund and unknown partner rejected', () => {
    const s = byEntity(csvPlan).supplier_bills!;
    expect([s.rows, s.toLoad, s.rejected, s.skipped, s.partnerNotFound]).toEqual([6, 3, 2, 1, 1]);
    expect(s.residualToLoadCentimes).toBe(EXPECTED.supplierResidual);
    expect(s.residualRejectedCentimes).toBe(30_000 + 10_000);
    expect(csvPlan.supplier_bills!.records.map((r) => [r.number, r.supplierRef, r.partnerRef, r.residualCentimes, r.totalCentimes])).toEqual([
      ['BILL/2025/00031', 'F-2025-778', 'odoo:__export__.res_partner_201_s1', 840_000, 840_000],
      ['BILL/2025/00032', 'QE-1150', 'odoo:__export__.res_partner_202_s2', 53_040, 153_040],
      ['BILL/2025/00034', 'A-1', 'odoo:__export__.res_partner_101_f1a1', 99_999, 99_999],
    ]);
  });

  it('without the partner file the partner check is skipped (warned), not failed', async () => {
    const p = await buildPlan({ customer_invoices: CSV_FILES.customer_invoices }, TODAY);
    expect(byEntity(p).customer_invoices!.toLoad).toBe(6); // Client Inconnu now passes the file check
    expect(codes(p, 'customer_invoices', 'warning').sort()).toEqual(['due_before_date', 'partner_check_skipped']);
  });
});

describe('dry run, XLSX exports (date and number cells)', () => {
  it('gives exactly the same records and summary as the CSV files', async () => {
    const xlsx = await makeXlsxFixtures();
    const p = await buildPlan(xlsx, TODAY);
    expect(byEntity(p)).toEqual(byEntity(csvPlan));
    expect(p.customer_invoices!.records).toEqual(csvPlan.customer_invoices!.records);
    expect(p.supplier_bills!.records).toEqual(csvPlan.supplier_bills!.records);
    expect(p.customers!.records.map((r) => ({ ...r, row: 0 }))).toEqual(csvPlan.customers!.records.map((r) => ({ ...r, row: 0 })));
    expect(p.products!.records).toEqual(csvPlan.products!.records);
  });
});

describe('CLI dry run', () => {
  it('is the default, prints the report and never opens a database connection', async () => {
    const out: string[] = [];
    let connected = false;
    const code = await runCli(
      ['--customers', CSV_FILES.customers, '--customer-invoices', CSV_FILES.customer_invoices, '--today', TODAY],
      {
        out: (s) => out.push(s),
        connect: async () => {
          connected = true;
          throw new Error('must not connect');
        },
      },
    );
    expect(code).toBe(0);
    expect(connected).toBe(false);
    const text = out.join('\n');
    expect(text).toContain('DRY RUN (nothing written)');
    expect(text).toContain('amount due to load: 165 735,06 MAD');
    expect(text).toContain('[partner_not_found] INV/2025/00105');
    expect(text).toContain('[ice_format]');
    expect(text).toContain('Nothing was written');
  });

  it('a file missing required columns is reported and gives exit code 1', async () => {
    const out: string[] = [];
    const code = await runCli(['--customer-invoices', CSV_FILES.products, '--today', TODAY], {
      out: (s) => out.push(s),
      connect: async () => {
        throw new Error('must not connect');
      },
    });
    expect(code).toBe(1);
    expect(out.join('\n')).toContain('required column(s) missing');
  });

  it('usage errors: --load without its options, both modes, unknown option -> 2, no connection', async () => {
    const run = (argv: string[]) =>
      runCli(argv, {
        out: () => undefined,
        connect: async () => {
          throw new Error('must not connect');
        },
      });
    expect(await run(['--customers', CSV_FILES.customers, '--load'])).toBe(2);
    expect(await run(['--customers', CSV_FILES.customers, '--load', '--dry-run'])).toBe(2);
    expect(await run(['--customers', CSV_FILES.customers, '--load', '--database-url', 'postgres://x', '--company', 'nope', '--as-owner', 'nope'])).toBe(2);
    expect(await run(['--colour', 'red'])).toBe(2);
    expect(await run([])).toBe(2);
  });
});

describe('merged partners (same ICE, nameless copies) catch their invoices', () => {
  it('an invoice written to the merged name finds the kept partner', () => {
    const idx = partnerIndex(csvPlan.customers!.records);
    const item = { partnerName: 'Delta Doublon SARL', partnerRef: null } as unknown as OpenItemRecord;
    const m = matchInFile(item, idx);
    expect(m).toMatchObject({ status: 'found', value: { name: 'Société Fictive Alpha SARL' } });
  });

  it('same name: a copy without ICE is merged (no ambiguity); two different ICEs stay two partners', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'odoo-merge-'));
    const customers = join(dir, 'clients.csv');
    writeFileSync(
      customers,
      [
        '"ID","Nom","Est une société","N° TVA"',
        '"x.p1","MEDLEAU","Vrai","999999999000011"',
        '"x.p2","MEDLEAU","Faux",""',
        '"x.p3","WILAYA TEST","Vrai",""',
        '"x.p4","WILAYA TEST","Faux",""',
        '"x.p5","TWIN SARL","Vrai","999999999000012"',
        '"x.p6","TWIN SARL","Vrai","999999999000013"',
      ].join('\n'),
    );
    const invoices = join(dir, 'factures.csv');
    writeFileSync(
      invoices,
      [
        `"Numéro","Date de facturation","Date d'échéance","Partenaire","Total","Montant dû","Statut","Type","Devise"`,
        '"F-1","2025-01-10","2025-02-10","MEDLEAU","100.00","100.00","Comptabilisé","Facture client","MAD"',
        '"F-2","2025-01-10","2025-02-10","WILAYA TEST","200.00","200.00","Comptabilisé","Facture client","MAD"',
        '"F-3","2025-01-10","2025-02-10","TWIN SARL","300.00","300.00","Comptabilisé","Facture client","MAD"',
      ].join('\n'),
    );
    const p = await buildPlan({ customers, customer_invoices: invoices }, TODAY);
    expect(p.customers!.records.map((r) => [r.name, r.ice, r.aliases.length])).toEqual([
      ['MEDLEAU', '999999999000011', 1],
      ['WILAYA TEST', null, 1],
      ['TWIN SARL', '999999999000012', 0],
      ['TWIN SARL', '999999999000013', 0],
    ]);
    expect(p.customer_invoices!.records.map((r) => r.number)).toEqual(['F-1', 'F-2']);
    expect(codes(p, 'customer_invoices', 'rejected')).toEqual(['partner_ambiguous']);
  });
});
