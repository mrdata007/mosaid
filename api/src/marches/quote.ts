import { TenderCostInput } from '@erp/contract';
import type { z } from 'zod';
import { createHash } from 'node:crypto';
import { ImportFileError, parseUpload } from '../imports/parse.js';
import { estimateCentimes } from './amounts.js';
import { MarchesError } from './worker.js';

type Cost = z.infer<typeof TenderCostInput>;
export function costRows(rows: Cost[], source: 'inline' | 'supplier_quote', sha256?: string) {
  return rows.map((row) => {
    let amount;
    try {
      amount = estimateCentimes(row.unitCostHt).toString();
    } catch {
      throw new MarchesError(400, 'invalid_ht_unit_cost');
    }
    return { lotNo: row.lotNo, priceNo: row.priceNo, unit: row.unit, unitCostHtCentimes: amount, source, sha256 };
  });
}

export async function supplierQuote(bytes: Buffer) {
  let sheet;
  try {
    sheet = await parseUpload(bytes, { maxRows: 2000, headerRow: 1 });
  } catch (err) {
    if (err instanceof ImportFileError) throw new MarchesError(400, err.code);
    throw err;
  }
  const headers = sheet.headers.map((s) =>
    s
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, ''),
  );
  const positions = [
    ['lot', 'lotno'],
    ['nprix', 'noprix', 'priceno', 'numeroprix'],
    ['unite', 'unit'],
    ['coutunitaireht', 'unitcostht'],
  ].map((aliases) => {
    const matches = headers.flatMap((h, i) => (aliases.includes(h) ? [i] : []));
    if (matches.length !== 1) throw new MarchesError(400, 'quote_headers');
    return matches[0]!;
  });
  const rows = sheet.rows
    .filter((r) => r.some((v) => v !== null && v !== ''))
    .map((row) => {
      const [lot, price, unit, amount] = positions.map((i) => row[i]);
      const parsed = TenderCostInput.safeParse({
        lotNo: Number(lot),
        priceNo: String(price ?? ''),
        unit: unit ?? '',
        unitCostHt: String(amount ?? ''),
      });
      if (!parsed.success) throw new MarchesError(400, 'invalid_quote_row');
      return parsed.data;
    });
  if (!rows.length) throw new MarchesError(400, 'empty_quote');
  return costRows(rows, 'supplier_quote', createHash('sha256').update(bytes).digest('hex'));
}
