// Fixture paths and an XLSX maker: the same fake data as the CSV fixtures, written as Odoo's XLSX
// export does (dates as date cells, amounts as number cells). All companies and ICEs are fake.
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import type { Files } from '../src/plan.js';
import { tableFromCsv } from '../src/table.js';
import { parseDate, parseMoney } from '../src/values.js';

export const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));
export const TODAY = '2026-11-17';

export const CSV_FILES: Required<Files> = {
  customers: join(FIXTURES, 'clients.csv'),
  suppliers: join(FIXTURES, 'fournisseurs.csv'),
  products: join(FIXTURES, 'articles.csv'),
  customer_invoices: join(FIXTURES, 'factures_clients.csv'),
  supplier_bills: join(FIXTURES, 'factures_fournisseurs.csv'),
};

/** Expected amounts due loaded from the fixtures, in centimes (worked out by hand). */
export const EXPECTED = {
  // 12 000,00 + 2 400,50 + 150 000,00 + 100,00 (due date before invoice date: due on the invoice date) + 1 234,56
  customerResidual: 1_200_000 + 240_050 + 15_000_000 + 10_000 + 123_456,
  // 8 400,00 + 530,40 + 999,99
  supplierResidual: 840_000 + 53_040 + 99_999,
};

const DATE_HEADERS = new Set(['Date de facturation', "Date d'échéance", 'invoice_date', 'invoice_date_due']);
const MONEY_HEADERS = new Set(['Total', 'Montant dû', 'Prix de vente', 'amount_total_signed', 'amount_residual_signed']);

/** Writes each CSV fixture as an .xlsx in a temp folder with typed cells. Returns the paths. */
export async function makeXlsxFixtures(): Promise<Required<Files>> {
  const dir = await mkdtemp(join(tmpdir(), 'odoo-import-xlsx-'));
  const out = {} as Required<Files>;
  for (const [entity, csv] of Object.entries(CSV_FILES) as [keyof Files, string][]) {
    const t = tableFromCsv(csv, await readFile(csv, 'utf8'));
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Feuil1');
    ws.addRow(t.headers);
    for (const r of t.rows) {
      ws.addRow(
        r.map((c, j) => {
          const h = t.headers[j] as string;
          if (c === null) return null;
          if (DATE_HEADERS.has(h)) {
            const d = parseDate(c);
            if (d.ok) {
              const [y, m, day] = d.date.split('-').map(Number) as [number, number, number];
              return new Date(Date.UTC(y, m - 1, day));
            }
          }
          if (MONEY_HEADERS.has(h)) {
            const m = parseMoney(c);
            if (m.ok) return m.centimes / 100;
          }
          return c;
        }),
      );
    }
    const path = join(dir, `${entity}.xlsx`);
    await wb.xlsx.writeFile(path);
    out[entity] = path;
  }
  return out;
}
