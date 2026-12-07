// Gate #7 Simulated-Month VAT Recount — End-to-End API & Live-Formula XLSX Verification.
// Executes a complete synthetic March 2026 SME month ("Atelier Répétition SARL") through the real
// Fastify HTTP API (/v1/op/...) and database (PGlite locally, PG16 in CI), independently recomputes
// every VAT figure in pure TypeScript (zero imports from Mosaid VAT/ledger calculators), asserts
// 0 centimes delta across vat.summary AND ledger.vat_return, verifies stock/CMUP/payroll/ledger
// checks, verifies live-host/non-synthetic target guards, and parses the generated .xlsx ZIP/XML
// to confirm live Excel formulas and exact figures.

import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, payrollNoEarlierPay, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import {
  buildRehearsalScenario,
  isValidMod97Ice,
} from '../../tools/rehearsal-month/scenario.js';
import {
  executeRehearsalMonth,
  validateRehearsalTarget,
  verifySyntheticRehearsalCompany,
  writeRehearsalReports,
  type RehearsalApiClient,
  type RehearsalRole,
} from '../../tools/rehearsal-month/run.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let tempOutDir = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const ctx = contexts.get(token);
  return ctx ? { ...ctx, pinVerifiedAt: new Date() } : null;
};

function tok(c: InvoicingCo, role: Role): string {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
}

/** Minimal ZIP reader (parses Central Directory + inflates raw deflate entries) for verifying generated .xlsx bytes. */
function readZipEntries(buf: Buffer): Map<string, string> {
  // Locate End of Central Directory record (0x06054b50).
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Invalid ZIP: EOCD not found');

  const entryCount = buf.readUInt16LE(eocd + 10);
  let pos = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, string>();

  for (let i = 0; i < entryCount; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) throw new Error('Invalid ZIP central directory header');
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');

    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`Invalid local header for ${name}`);
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);
    const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw) : (() => { throw new Error(`Unsupported zip method ${method}`); })();
    out.set(name, data.toString('utf8'));

    pos += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  tempOutDir = mkdtempSync(join(tmpdir(), 'mosaid-rehearsal-vat-'));
}, 240_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
  if (tempOutDir) rmSync(tempOutDir, { recursive: true, force: true });
});

describe('Gate #7 — Simulated-Month VAT Recount (March 2026)', () => {
  it('verifies all synthetic scenario ICEs satisfy Moroccan mod-97 checksum', () => {
    const scenario = buildRehearsalScenario();
    expect(isValidMod97Ice(scenario.company.ice)).toBe(true);
    for (const c of scenario.customers) {
      if (c.ice !== null) expect(isValidMod97Ice(c.ice)).toBe(true);
    }
    for (const s of scenario.suppliers) {
      expect(isValidMod97Ice(s.ice)).toBe(true);
    }
    expect(isValidMod97Ice('000000000000000')).toBe(false);
    expect(isValidMod97Ice('009999999000083')).toBe(false);
  });

  it('enforces unconditional live-host, synthetic-company, empty-books, and fail-fast preflight guards', async () => {
    const prodIp = ['2', '31', '160', '130'].join('.');

    // Production hosts are ALWAYS refused — with OR without allowRehearsalCompany!
    for (const allowRehearsalCompany of [false, true]) {
      await expect(validateRehearsalTarget('https://mosaid.ma', { allowRehearsalCompany })).rejects.toThrow();
      await expect(validateRehearsalTarget('https://app.mosaid.ma', { allowRehearsalCompany })).rejects.toThrow();
      await expect(validateRehearsalTarget(`http://${prodIp}`, { allowRehearsalCompany })).rejects.toThrow();
      await expect(validateRehearsalTarget('http://[::ffff:21f:a082]', { allowRehearsalCompany })).rejects.toThrow();
      // DNS alias resolving to the production IP must also be refused even with allowRehearsalCompany.
      await expect(
        validateRehearsalTarget('https://alias.example.invalid', {
          allowRehearsalCompany,
          addresses: async () => [{ address: prodIp }],
        }),
      ).rejects.toThrow();
    }

    // Loopback hosts allowed by default; non-loopback staging hostnames require allowRehearsalCompany + clean DNS.
    await expect(validateRehearsalTarget('http://127.0.0.1:4395')).resolves.toBe('http://127.0.0.1:4395');
    await expect(validateRehearsalTarget('http://localhost:3000')).resolves.toBe('http://localhost:3000');
    await expect(
      validateRehearsalTarget('https://staging.example.invalid', {
        addresses: async () => [{ address: '198.51.100.20' }],
      }),
    ).rejects.toThrow();
    await expect(
      validateRehearsalTarget('https://rehearsal.example.invalid', {
        allowRehearsalCompany: true,
        addresses: async () => [{ address: '198.51.100.20' }],
      }),
    ).resolves.toBe('https://rehearsal.example.invalid');
    await expect(
      validateRehearsalTarget('http://198.51.100.10:3000', { allowRehearsalCompany: true }),
    ).rejects.toThrow();

    // Synthetic company guard: accepts Atelier Répétition SARL with synthetic mod-97 ICE 00999999...,
    // rejects real-world Moroccan names containing "test" (Géotest, Labotest, Batitest) and non-synthetic ICEs.
    expect(() =>
      verifySyntheticRehearsalCompany({
        id: '00000000-0000-0000-0000-000000000001',
        name: 'Atelier Répétition SARL',
        ice: '009999999000012',
      }),
    ).not.toThrow();
    for (const realName of ['Géotest SARL', 'Labotest SARL', 'Batitest SARL', 'Menuiserie Réelle SARL']) {
      expect(() =>
        verifySyntheticRehearsalCompany({
          id: '00000000-0000-0000-0000-000000000002',
          name: realName,
          ice: '009999999000012',
        }),
      ).toThrow(/non-synthetic/i);
    }
    expect(() =>
      verifySyntheticRehearsalCompany({
        id: '00000000-0000-0000-0000-000000000003',
        name: 'Atelier Répétition SARL',
        ice: '001234567000043', // not synthetic 00999999 prefix
      }),
    ).toThrow(/non-synthetic/i);

    // Fail-fast check: calling executeRehearsalMonth without cash-expense hook makes ZERO API calls (0 writes).
    const calledOps: string[] = [];
    const spyClient: RehearsalApiClient = {
      async op<T = Record<string, unknown>>(name: string): Promise<T> {
        calledOps.push(name);
        throw new Error(`Unexpected op call: ${name}`);
      },
    };
    await expect(executeRehearsalMonth(spyClient, buildRehearsalScenario())).rejects.toThrow(/Missing cash expense hook/i);
    expect(calledOps).toEqual([]);

    // Non-empty books guard: refuses company with existing posted invoices before executing any write.
    const readOnlyOps: string[] = [];
    const nonEmptyClient: RehearsalApiClient = {
      async op<T = Record<string, unknown>>(name: string): Promise<T> {
        readOnlyOps.push(name);
        if (name === 'me.company') {
          return { id: '00000000-0000-0000-0000-000000000001', name: 'Atelier Répétition SARL', pricesIncludeVat: false, costBasis: 'ht' } as T;
        }
        if (name === 'company.legal_get') {
          return { ice: '009999999000012', legalName: 'Atelier Répétition SARL' } as T;
        }
        if (name === 'invoices.list') {
          return { rows: [{ id: 'existing-inv' }], total: 1 } as T;
        }
        if (name === 'bills.list') {
          return { rows: [], total: 0 } as T;
        }
        throw new Error(`Unexpected write op called on non-empty company: ${name}`);
      },
    };
    await expect(
      executeRehearsalMonth(nonEmptyClient, buildRehearsalScenario(), {
        preseededCashExpense: { expenseId: randomUUID(), categoryId: randomUUID() },
      }),
    ).rejects.toThrow(/non-empty company/i);
    expect(readOnlyOps).toEqual(['me.company', 'company.legal_get', 'invoices.list', 'bills.list']);
  });

  it('reconciles full simulated March 2026 month to 0 centimes delta across vat.summary, ledger.vat_return, and generates valid live-formula XLSX', async () => {
    const scenario = buildRehearsalScenario();
    const c = await seedInvoicing(t, scenario.company.name, { live: true, oldRates: false });
    await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
    await t.asAdmin((q) =>
      q(
        `UPDATE company_legal_details
            SET legal_name = $2, legal_form = $3, capital_text = $4, ice = $5, tax_id = $6,
                trade_register = $7, trade_register_city = $8, professional_tax = $9,
                cnss_number = $10, address = $11, city = $12
          WHERE company_id = $1`,
        [
          c.co.companyId,
          scenario.company.name,
          scenario.company.legalForm,
          scenario.company.capitalText,
          scenario.company.ice,
          scenario.company.taxId,
          scenario.company.tradeRegister,
          scenario.company.tradeRegisterCity,
          scenario.company.professionalTax,
          scenario.company.cnssNumber,
          scenario.company.address,
          scenario.company.city,
        ],
      ),
    );

    const client: RehearsalApiClient = {
      async op<T = Record<string, unknown>>(name: string, role: RehearsalRole, payload: object = {}): Promise<T> {
        const res = await app.inject({
          method: 'POST',
          url: `/v1/op/${name}`,
          headers: bearer(tok(c, role)),
          payload,
        });
        const body = res.json() as { data?: T; code?: string };
        if (res.statusCode !== 200) {
          throw new Error(`${name} (${role}) -> ${res.statusCode} ${JSON.stringify(body)}`);
        }
        return body.data as T;
      },
    };

    const result = await executeRehearsalMonth(client, scenario, {
      async prepareCashExpense({ categoryName, ledgerAccountCode, totalCentimes, client: api }) {
        const [cat] = await t.asAdmin((q) =>
          q<{ id: string }>(
            `INSERT INTO expense_categories (company_id, name, icon) VALUES ($1, $2, 'icons/box.svg') RETURNING id::text AS id`,
            [c.co.companyId, categoryName],
          ),
        );
        const accounts = await api.op<{ id: string; code: string }[]>('ledger.accounts', 'owner');
        const acc = accounts.find((a) => a.code === ledgerAccountCode);
        if (!acc) throw new Error(`Ledger account ${ledgerAccountCode} not found`);
        await api.op('ledger.rule_save', 'owner', {
          key: 'expense_default',
          scopeType: 'expense_category',
          scopeId: cat!.id,
          accountId: acc.id,
          vatDeductible: true,
        });
        const [exp] = await t.asUser(c.as('driver'), (q) =>
          q<{ id: string }>(
            `SELECT app.propose_expense($1, 'test/rehearsal-exp.jpg', NULL, $2::jsonb)::text AS id`,
            [randomUUID(), JSON.stringify({ total_centimes: totalCentimes })],
          ),
        );
        return { expenseId: exp!.id, categoryId: cat!.id };
      },
      async preparePayroll(sc) {
        await t.asAdmin((q) =>
          q(
            `SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable Test', '2026-01-15T09:00:00Z', 'Validation test')
               FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`,
          ),
        );
        await t.asUser({ companyId: c.co.companyId, userId: c.co.userIds.owner, deviceId: c.co.deviceId }, (q) =>
          q('SELECT app.set_payroll_enabled(true)'),
        );
        const employeeIds: string[] = [];
        for (const emp of sc.payroll.employees) {
          const [row] = await t.asAdmin((q) =>
            q<{ id: string }>(
              `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state, hired_on, trade, id_number)
               VALUES ($1, $2, 'p/f.jpg', 0, 'permanent', $3, 'immatricule', '2020-01-01', $4, $5) RETURNING id::text AS id`,
              [c.co.companyId, emp.displayName, emp.cnssNumber, emp.trade, emp.cin],
            ),
          );
          employeeIds.push(row!.id);
          await t.asUser({ companyId: c.co.companyId, userId: c.co.userIds.owner, deviceId: c.co.deviceId }, async (q) => {
            await q(
              `SELECT app.employee_pay_terms_set_once($1, $2, '2026-01-01', 'mois', $3, 'manual', '2020-01-01', false, 'cdi')`,
              [randomUUID(), row!.id, emp.monthlyBaseCentimes],
            );
            await q(
              `SELECT app.employee_pay_facts_set_once($1, $2, '2026-01-01', 1, 'marie', '10 rue Test, Casablanca', 'virement')`,
              [randomUUID(), row!.id],
            );
          });
        }
        await payrollNoEarlierPay(
          t,
          { companyId: c.co.companyId, userId: c.co.userIds.owner, deviceId: c.co.deviceId },
          sc.payroll.year,
        );
        return { employeeIds };
      },
    });

    // 1. Zero centimes difference on EVERY SINGLE VAT metric (collected by rate, deductible by rate, lost cash-cap VAT, net due, debit view, settled view, opening exclusions).
    expect(result.comparison.mismatches).toEqual([]);
    expect(result.comparison.exactMatch).toBe(true);
    for (const row of result.comparison.rows) {
      expect(row.diffCentimes, `${row.key}: expected ${row.expectedCentimes}, actual ${row.actualCentimes}`).toBe(0);
    }

    // 2. Assert exact hand-checked centime totals for March 2026 (encaissement + CGI Art. 106).
    // Collected (encaissement):
    //   INV-1 full transfer:  197 400 (20%) + 3 000 (10%) + 0 (0%) = 200 400
    //   INV-2 partial 110400:  12 900 (20%) + 3 000 (10%)          =  15 900
    //   INV-3 cash + AV-1:     16 800 - 8 400 (20%)                =   8 400
    //   INV-4 chq clr + AV-2:  33 600 - 8 400 (20%)                =  25 200
    //   INV-5 chq portfolio:   0 | INV-6 chq bounced: 0 | Draft: 0 | Opening: 0
    //   Total Collected = 243 900 (20%) + 6 000 (10%) = 249 900 c (2 499.00 DH)
    expect(result.expected.ledgerVatReturn.collectedByRate[2000]?.vatCentimes).toBe(243_900);
    expect(result.expected.ledgerVatReturn.collectedByRate[1000]?.vatCentimes).toBe(6_000);
    expect(result.expected.ledgerVatReturn.collectedByRate[0]?.vatCentimes).toBe(0);
    expect(result.expected.ledgerVatReturn.collectedTotalCentimes).toBe(249_900);

    // Deductible (encaissement + CGI Art. 106 5 000 DH/day cash cap):
    //   BILL-1 full transfer (20%): 112 000
    //   BILL-2 partial 50% (10%):     5 000
    //   BILL-3 unpaid:                    0
    //   BILL-4 cash 600k (20%):      83 333 deductible + 16 667 lost
    //   EXP-1 cash 36k (20%):         6 000
    //   Opening supplier:                 0
    //   Total Deductible = 201 333 (20%) + 5 000 (10%) = 206 333 c (2 063.33 DH)
    //   Lost Cash-Cap VAT = 16 667 c (166.67 DH)
    //   Net Due = 43 567 c (435.67 DH), Credit = 0 c
    expect(result.expected.ledgerVatReturn.deductibleByRate[2000]?.vatCentimes).toBe(201_333);
    expect(result.expected.ledgerVatReturn.deductibleByRate[1000]?.vatCentimes).toBe(5_000);
    expect(result.expected.ledgerVatReturn.deductibleTotalCentimes).toBe(206_333);
    expect(result.expected.ledgerVatReturn.lostCashCapCentimes).toBe(16_667);
    expect(result.expected.ledgerVatReturn.dueCentimes).toBe(43_567);
    expect(result.expected.ledgerVatReturn.creditCentimes).toBe(0);

    // 3. Verify opening items settled are excluded from VAT but tracked in openingSettled.
    expect(result.expected.cashSummarySettled.openingSettled).toEqual({
      collected: { count: 1, totalCentimes: 180_000 },
      deductible: { count: 1, totalCentimes: 140_000 },
    });

    // 4. Verify ledger integrity checks (zero blocking differences).
    expect(result.ledgerChecksBlockingDiffs).toEqual([]);

    // 5. Verify stock balances, CMUP update from PO receipt, internal transfer, scrap, and credit-note stock return vs commercial allowance.
    expect(result.stock).toEqual({
      panWh1Qty: 24, // 50 open + 20 PO - 10 transfer - 25 INV1 - 3 INV2 - 2 INV3 - 4 INV4 + 1 AV1 (stock return) + 0 AV2 (no return) - 3 INV6
      panWh2Qty: 10,
      quiWh1Qty: 95, // 100 open - 2 scrap - 3 INV2
      quiDamagedQty: 2,
      expWh1Qty: 9, // 10 open - 1 INV1
      panCmupCentimes: 25_857, // round((50*25000 + 20*28000)/70) = round(1810000/70) = 25857
    });

    // 6. Verify March 2026 payroll run posted cleanly alongside sales/purchases/stock/VAT.
    expect(result.payroll).toMatchObject({
      status: 'valide',
      number: 'PAIE-2026-0001',
      payslipCount: 2,
    });

    // 7. Write JSON, Markdown, and XLSX reports and verify valid ZIP/XLSX structure with live Excel formulas.
    const files = await writeRehearsalReports(tempOutDir, result);
    const jsonReport = JSON.parse(readFileSync(files.jsonPath, 'utf8')) as { comparison: { exactMatch: boolean } };
    expect(jsonReport.comparison.exactMatch).toBe(true);
    const mdReport = readFileSync(files.mdPath, 'utf8');
    expect(mdReport).toContain('EXACT MATCH');
    expect(mdReport).toContain('009999999000012');

    const xlsxBytes = readFileSync(files.xlsxPath);
    expect(xlsxBytes.readUInt32LE(0)).toBe(0x04034b50); // Valid ZIP magic bytes
    const entries = readZipEntries(xlsxBytes);

    expect(entries.has('[Content_Types].xml')).toBe(true);
    expect(entries.has('xl/workbook.xml')).toBe(true);
    expect(entries.has('xl/styles.xml')).toBe(true);
    expect(entries.has('xl/worksheets/sheet1.xml')).toBe(true);
    expect(entries.has('xl/worksheets/sheet2.xml')).toBe(true);
    expect(entries.has('xl/worksheets/sheet3.xml')).toBe(true);
    expect(entries.has('xl/worksheets/sheet4.xml')).toBe(true);

    const workbookXml = entries.get('xl/workbook.xml')!;
    expect(workbookXml).toContain('fullCalcOnLoad="1"');
    for (const sheetName of ['Synthese_TVA', 'Ventes_TTC_TVA', 'Achats_Depenses_TVA', 'Encaissements_Decaissements']) {
      expect(workbookXml).toContain(`name="${sheetName}"`);
    }

    const sheet1 = entries.get('xl/worksheets/sheet1.xml')!;
    const sheet2 = entries.get('xl/worksheets/sheet2.xml')!;
    const sheet3 = entries.get('xl/worksheets/sheet3.xml')!;
    const sheet4 = entries.get('xl/worksheets/sheet4.xml')!;

    // Verify live Excel formulas across all 4 sheets + exact cached totals + signature block.
    expect(sheet1).toContain('<f>SUM(');
    expect(sheet1).toContain('<f>SUMIFS(Encaissements_Decaissements!');
    expect(sheet1).toContain('<f>ROUND(D');
    expect(sheet1).toContain('<f>IF(E');
    expect(sheet1).toContain('VALIDE - 0,00 DH ECART');
    expect(sheet1).toContain('Pilote / Fondateur (Ali)');
    expect(sheet1).toContain('Expert-Comptable / Réviseur');
    expect(sheet1).toContain('<v>2499</v>'); // Collected VAT 2 499.00 DH
    expect(sheet1).toContain('<v>2063.33</v>'); // Deductible VAT 2 063.33 DH
    expect(sheet1).toContain('<v>166.67</v>'); // Lost cash-cap VAT 166.67 DH
    expect(sheet1).toContain('<v>435.67</v>'); // Net VAT due 435.67 DH

    expect(sheet2).toContain('<f>ROUND(G');
    expect(sheet2).toContain('<f>SUMIF(N2:N');

    expect(sheet3).toContain('<f>ROUND(G');
    expect(sheet3).toContain('<f>SUMIF(L2:L');

    expect(sheet4).toContain('<f>SUM(L2:L');
    expect(sheet4).toContain('<f>SUM(N2:N');
    expect(sheet4).toContain('<f>SUM(O2:O');
  }, 120_000);
});
