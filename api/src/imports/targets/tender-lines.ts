// T7 "Bordereau des prix" (plan 2026-11-19 §3 T7; construction pack: CONSTRUCTION_PACK_IMPORT_TARGETS,
// the routes refuse it with pack_off while the pack is off). The price lines of ONE tender (option
// tenderId, + lotId), through tender_lines.import (tenders.manage) reused as is. All or nothing (the
// engine runs the whole file in one transaction; any refused line undoes it), ≤ 500 lines.
// Columns as the paste box (web/src/apps/marches/logic.ts parsePasted): N° prix, Désignation*, Unité,
// Quantité, Prix unitaire HT, TVA %; a line with a designation and no unit / quantity / price is a
// section. TVA %: "20", "20 %", 20, or a percent-formatted cell (0.2) -> 2000 bp; the rate must be one
// of the company's active rates (the op's invalid_rate).
//
// Options: another company's tender or an unknown one -> 404 not_found before any line (tenders.get);
// another company's lot -> every line not_found (the op), nothing written.
//
// The engine runs one target step list per line, so each line is one tender_lines.import call of one
// line (the op appends in file order; the same savepoint / transaction rules as a single call), then
// tenders.get to name the tender as the line's record (import_refs entity tender_lines points at the
// tender). Key (D6): tender + lot + the line's content, hashed: the same bordereau sent again to the
// same tender -> every line already_imported, nothing appended. Two identical lines in one file are
// refused (duplicate_in_file): an identical line would otherwise share its key.
// LIMIT (reported to the lead): the plan's key is ONE key per file (tender:<id>|sha256(lines)) and ONE
// call; the engine has no whole-file step yet, so a second, different bordereau that repeats a line of
// an earlier one shows that line as already_imported at the check (visible, but not refused).
import { createHash } from 'node:crypto';
import { cellText, parseMoney, TENDER_LINES_IMPORT_META, z, type ImportCell } from '@erp/contract';
import { ApiError } from '../../errors.js';
import type { ImportIssue, ImportTarget, LookupContext, ParsedLine } from './types.js';
import { parseDecimal } from './price-rules.js';

export interface TenderLineRecord {
  kind: 'section' | 'prix';
  priceNo: string | null;
  designation: string;
  unit: string | null;
  quantity: number | null;
  unitPriceCentimes: number | null;
  vatRateBp: number | null;
}

export interface TenderLineLookups {
  tenderId: string;
  lotId: string | null;
}

export const TenderLinesImportOptions = z.strictObject({ tenderId: z.uuid(), lotId: z.uuid().nullable().default(null) });
export type TenderLinesImportOptions = z.infer<typeof TenderLinesImportOptions>;

const meta = TENDER_LINES_IMPORT_META;
const label = (key: string): string => meta.fields.find((f) => f.key === key)?.labelFr ?? key;
const text = (v: ImportCell | undefined): string | null => cellText(v ?? null);
const refused = (code: string, params?: ImportIssue['params']): ParsedLine<TenderLineRecord> => ({ ok: false, issues: [params ? { code, params } : { code }] });

/** A VAT rate cell -> basis points: "20", "20 %", "5,5", 20, or a percent cell 0.2 (Excel stores 20 % as 0.2). */
export function parseRateBp(v: ImportCell): number | null {
  if (typeof v === 'number' && v > 0 && v < 1) return Math.round(v * 10000);
  const pct = parseDecimal(v, 2);
  if (pct === null || pct < 0 || pct > 100) return null;
  return Math.round(pct * 100);
}

/** The fields tender_lines.import takes for one line (absent keys = not sent, as the paste box). */
export function importFields(r: TenderLineRecord): Record<string, unknown> {
  return {
    kind: r.kind,
    designation: r.designation,
    ...(r.priceNo !== null ? { priceNo: r.priceNo } : {}),
    ...(r.unit !== null ? { unit: r.unit } : {}),
    ...(r.quantity !== null ? { quantity: r.quantity } : {}),
    ...(r.unitPriceCentimes !== null ? { unitPriceCentimes: r.unitPriceCentimes } : {}),
    ...(r.vatRateBp !== null ? { vatRateBp: r.vatRateBp } : {}),
  };
}

const content = (r: TenderLineRecord): string =>
  [r.kind, r.priceNo ?? '', r.designation, r.unit ?? '', r.quantity ?? '', r.unitPriceCentimes ?? '', r.vatRateBp ?? ''].join('\u0000');

export const tenderLinesTarget: ImportTarget<TenderLineRecord, TenderLineLookups, TenderLinesImportOptions> = {
  meta,
  entity: 'tender_lines',
  options: TenderLinesImportOptions,

  async lookups(ctx: LookupContext, options): Promise<TenderLineLookups> {
    // without tenders.view the tender cannot be read: every line goes to the op, which refuses it
    if (ctx.permissions.has('tenders.view')) {
      const t = await ctx.read<{ id: string } | null>('tenders.get', { tenderId: options.tenderId });
      if (!t) throw new ApiError(404, 'not_found');
    }
    return { tenderId: options.tenderId, lotId: options.lotId };
  },

  parseRow(cells, l) {
    const designation = text(cells.designation);
    if (designation === null) return refused('required_missing', { field: label('designation') });
    const priceNo = text(cells.priceNo);
    const unit = text(cells.unit);
    const qtyText = text(cells.quantity);
    const priceText = text(cells.unitPrice);
    if (unit === null && qtyText === null && priceText === null) {
      const record: TenderLineRecord = { kind: 'section', priceNo, designation, unit: null, quantity: null, unitPriceCentimes: null, vatRateBp: null };
      return { ok: true, record, key: keyOf(l, record) };
    }
    let quantity: number | null = null;
    if (qtyText !== null) {
      quantity = parseDecimal(cells.quantity ?? null, 3);
      if (quantity === null || quantity <= 0) return refused('invalid_value', { field: label('quantity'), value: qtyText });
    }
    let unitPriceCentimes: number | null = null;
    if (priceText !== null) {
      const m = parseMoney(cells.unitPrice ?? null);
      if (!m.ok) return refused('invalid_value', { field: label('unitPrice'), value: priceText, reason: m.reason });
      if (m.centimes < 0) return refused('invalid_amount');
      unitPriceCentimes = m.centimes;
    }
    let vatRateBp: number | null = null;
    const rateText = text(cells.vatRate);
    if (rateText !== null) {
      vatRateBp = parseRateBp(cells.vatRate ?? null);
      if (vatRateBp === null) return refused('invalid_value', { field: label('vatRate'), value: rateText });
    }
    const record: TenderLineRecord = { kind: 'prix', priceNo, designation, unit, quantity, unitPriceCentimes, vatRateBp };
    return { ok: true, record, key: keyOf(l, record) };
  },

  fileChecks(lines) {
    const out: { line: number; issue: ImportIssue }[] = [];
    const first = new Map<string, number>();
    for (const l of lines) {
      const seen = first.get(l.key);
      if (seen === undefined) first.set(l.key, l.line);
      else out.push({ line: l.line, issue: { code: 'duplicate_in_file', params: { field: label('designation'), firstLine: seen } } });
    }
    return out;
  },

  existing() {
    return null;
  },

  steps(r, l) {
    return [
      { op: 'tender_lines.import', input: { tenderId: l.tenderId, lotId: l.lotId, lines: [importFields(r)] } },
      { op: 'tenders.get', input: { tenderId: l.tenderId } },
    ];
  },

  recordId(outputs) {
    const id = (outputs[1] as { id?: unknown } | null | undefined)?.id;
    return typeof id === 'string' ? id : null;
  },
};

function keyOf(l: TenderLineLookups, r: TenderLineRecord): string {
  return `tl:${createHash('sha256').update(`${l.tenderId}\u0000${l.lotId ?? ''}\u0000${content(r)}`).digest('hex')}`;
}
