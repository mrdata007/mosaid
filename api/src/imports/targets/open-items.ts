// T4 "Factures impayées d'ouverture" (plan 2026-11-19 §3 T4, D5, D6; Ali Q3: an OPENING BALANCE, REVIEW
// STOP: money). One target per side, same rules:
//   customer_open_items -> customer_open_items.add (sales.post, PIN)
//   supplier_open_items -> supplier_open_items.add (purchases.post, PIN)
// Never app.post_invoice: openings stay outside our numbering, the VAT summary and the sales / purchase
// analysis (0199; api/test/opening-items.test.ts proves it op by op).
//
// All or nothing (meta.partial false): the engine runs the whole file in ONE transaction and any
// refused line undoes it. Options typed on the screen: date de reprise* (cutoverDate) and total
// attendu* (expectedTotalCentimes).
//   Partner   by ICE first (15 digits; not found -> introuvable, never a fallback on the name), else the
//             exact name (accents / case folded); none -> not_found_ref, several -> ambiguous_match.
//   Date      ≤ the date de reprise (invalid_date); ≤ today and the rest: the op's own codes.
//   Échéance  optional; before the date -> the op's own code (invalid_date / invalid_event, as 0042).
//   Montant   parseMoney (refuses "1,234"); ≤ 0 -> invalid_amount (the database's code).
//   Supplier  the reference is stored "<n°> — <fournisseur>": two suppliers may print the same number
//             and the database's opening reference is unique per company; supplierRef = the column
//             "N° facture fournisseur", else the n°.
// File: the same stored reference twice -> duplicate_in_file; the sum of the lines must equal the
// typed total, else totals_mismatch (on the first line: the run stays refused). With all or nothing,
// the stored sum is then the file's sum: each line's op stores exactly its amount or the file is undone.
// Key (D6): the line's content (side, reference, partner, amount, dates) hashed — the same file again ->
// already_imported; the same reference with another amount -> the op's duplicate_document (the
// database's unique index is the second lock), so a changed line is never silently skipped. The op's
// clientEventId is derived from the company and the key (a retried request is the same event).
// existing(): none (no read exposes opening references; one typed by hand -> duplicate_document).
import { createHash } from 'node:crypto';
import {
  cellText,
  CUSTOMER_OPEN_ITEMS_IMPORT_META,
  fold,
  normalizeIce,
  parseDate,
  parseMoney,
  SUPPLIER_OPEN_ITEMS_IMPORT_META,
  z,
  type ImportCell,
  type ImportRefEntity,
  type ImportTargetMeta,
} from '@erp/contract';
import type { FieldCells, ImportIssue, ImportTarget, LookupContext, ParsedLine } from './types.js';

type Side = 'customer' | 'supplier';

export interface OpenItemRecord {
  partnerId: string;
  /** The reference stored (opening_ref): the n°, or "<n°> — <fournisseur>" on the supplier side. */
  reference: string;
  amountCentimes: number;
  date: string;
  dueDate: string | null;
  supplierRef: string | null;
}

interface Partner {
  id: string;
  name: string;
}

export interface OpenItemLookups {
  companyId: string;
  byIce: ReadonlyMap<string, readonly Partner[]>;
  byName: ReadonlyMap<string, readonly Partner[]>;
}

const IsoDay = z.iso.date();
export const OpenItemsImportOptions = z.strictObject({
  /** Date de reprise: no line dated after it. */
  cutoverDate: IsoDay,
  /** Total attendu, typed by the user, centimes: must equal the file's sum. */
  expectedTotalCentimes: z.number().int().min(1).max(1_000_000_000_000_000),
});
export type OpenItemsImportOptions = z.infer<typeof OpenItemsImportOptions>;

const PAGE = 80;
const REFERENCE_MAX = 200;
/** The supplier's n° keeps room for " — <name>" (the stored reference is ≤ 200). */
const SUPPLIER_NO_MAX = 100;
const SEP = ' — ';

/** A uuid made from a hash (version 5 layout), so a line's clientEventId is the same on every retry. */
export function uuidFromHash(text: string): string {
  const h = createHash('sha256').update(text).digest('hex').slice(0, 32).split('');
  h[12] = '5';
  h[16] = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  const s = h.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}`;
}

/** "12 500,00" from centimes (message parameters only; never a value the server stores). */
export function madText(centimes: number): string {
  const neg = centimes < 0;
  const abs = Math.abs(centimes);
  const units = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${neg ? '-' : ''}${units},${String(abs % 100).padStart(2, '0')}`;
}

const text = (v: ImportCell | undefined): string | null => cellText(v ?? null);

function openItemsTarget(side: Side, meta: ImportTargetMeta): ImportTarget<OpenItemRecord, OpenItemLookups, OpenItemsImportOptions> {
  const label = (key: string): string => meta.fields.find((f) => f.key === key)?.labelFr ?? key;
  const refused = (code: string, params?: ImportIssue['params']): ParsedLine<OpenItemRecord> => ({ ok: false, issues: [params ? { code, params } : { code }] });
  const entity: ImportRefEntity = side === 'customer' ? 'customer_invoice' : 'supplier_bill';
  const listOp = side === 'customer' ? 'customers.list' : 'suppliers.list';

  function partnerOf(cells: FieldCells, l: OpenItemLookups): Partner | ParsedLine<OpenItemRecord> {
    const iceCell = cells.ice ?? null;
    if (text(iceCell) !== null) {
      const n = normalizeIce(iceCell);
      if (n.ice === null) return refused('invalid_value', { field: label('ice'), value: text(iceCell) });
      const found = l.byIce.get(n.ice) ?? [];
      if (found.length === 0) return refused('not_found_ref', { field: label('ice') });
      if (found.length > 1) return refused('ambiguous_match', { count: found.length });
      return found[0]!;
    }
    const name = text(cells.partner);
    if (name === null) return refused('required_missing', { field: label('partner') });
    const found = l.byName.get(fold(name)) ?? [];
    if (found.length === 0) return refused('not_found_ref', { field: label('partner') });
    if (found.length > 1) return refused('ambiguous_match', { count: found.length });
    return found[0]!;
  }

  return {
    meta,
    entity,
    options: OpenItemsImportOptions,

    async lookups(ctx: LookupContext): Promise<OpenItemLookups> {
      const byIce = new Map<string, Partner[]>();
      const byName = new Map<string, Partner[]>();
      // without partners.view no partner is visible: every line is "introuvable", nothing is written
      if (ctx.permissions.has('partners.view')) {
        for (let offset = 0; ; offset += PAGE) {
          const page = await ctx.read<{ rows: { id: string; name: string; ice: string | null }[]; total: number }>(listOp, {
            offset,
            limit: PAGE,
            sort: { field: 'name', dir: 'asc' },
          });
          for (const r of page.rows) {
            const p = { id: r.id, name: r.name };
            if (r.ice) byIce.set(r.ice, [...(byIce.get(r.ice) ?? []), p]);
            const k = fold(cellText(r.name) ?? '');
            byName.set(k, [...(byName.get(k) ?? []), p]);
          }
          if (page.rows.length < PAGE || offset + PAGE >= page.total) break;
        }
      }
      return { companyId: ctx.companyId, byIce, byName };
    },

    parseRow(cells, l, options) {
      const no = text(cells.reference);
      if (no === null) return refused('required_missing', { field: label('reference') });
      if (no.length > (side === 'supplier' ? SUPPLIER_NO_MAX : REFERENCE_MAX)) return refused('invalid_value', { field: label('reference'), reason: 'trop long' });

      const partner = partnerOf(cells, l);
      if ('ok' in partner) return partner;

      const dateCell = cells.date ?? null;
      if (text(dateCell) === null) return refused('required_missing', { field: label('date') });
      const date = parseDate(dateCell);
      if (!date.ok) return refused('invalid_value', { field: label('date'), value: text(dateCell) });
      if (date.date > options.cutoverDate) return refused('invalid_date', { field: label('date') });

      let dueDate: string | null = null;
      const dueCell = cells.dueDate ?? null;
      if (text(dueCell) !== null) {
        const d = parseDate(dueCell);
        if (!d.ok) return refused('invalid_value', { field: label('dueDate'), value: text(dueCell) });
        dueDate = d.date;
      }

      const amountCell = cells.amount ?? null;
      if (text(amountCell) === null) return refused('required_missing', { field: label('amount') });
      const amount = parseMoney(amountCell);
      if (!amount.ok) return refused('invalid_value', { field: label('amount'), value: text(amountCell), reason: amount.reason });
      if (amount.centimes <= 0) return refused('invalid_amount');

      let reference = no;
      let supplierRef: string | null = null;
      if (side === 'supplier') {
        const room = REFERENCE_MAX - no.length - SEP.length;
        reference = `${no}${SEP}${partner.name.slice(0, room)}`.trim();
        supplierRef = text(cells.supplierRef) ?? no;
      }
      const record: OpenItemRecord = { partnerId: partner.id, reference, amountCentimes: amount.centimes, date: date.date, dueDate, supplierRef };
      const content = [side, reference, partner.id, amount.centimes, date.date, dueDate ?? '', supplierRef ?? ''].join('\u0000');
      return { ok: true, record, key: `oi:${createHash('sha256').update(content).digest('hex')}` };
    },

    fileChecks(lines, options) {
      const out: { line: number; issue: ImportIssue }[] = [];
      const first = new Map<string, number>();
      let sum = 0;
      for (const l of lines) {
        sum += l.record.amountCentimes;
        const seen = first.get(l.record.reference);
        if (seen === undefined) first.set(l.record.reference, l.line);
        else out.push({ line: l.line, issue: { code: 'duplicate_in_file', params: { field: label('reference'), firstLine: seen } } });
      }
      const head = lines[0];
      if (head && sum !== options.expectedTotalCentimes && !out.some((o) => o.line === head.line)) {
        out.push({ line: head.line, issue: { code: 'totals_mismatch', params: { fileTotal: madText(sum), expected: madText(options.expectedTotalCentimes) } } });
      }
      return out;
    },

    existing() {
      return null;
    },

    steps(r, l, _options) {
      const clientEventId = uuidFromHash(`${l.companyId}\u0000${entity}\u0000${r.reference}\u0000${r.partnerId}\u0000${r.amountCentimes}\u0000${r.date}\u0000${r.dueDate ?? ''}\u0000${r.supplierRef ?? ''}`);
      const common = { clientEventId, reference: r.reference, amountCentimes: r.amountCentimes, date: r.date, dueDate: r.dueDate };
      return side === 'customer'
        ? [{ op: 'customer_open_items.add', input: { ...common, customerId: r.partnerId } }]
        : [{ op: 'supplier_open_items.add', input: { ...common, supplierId: r.partnerId, supplierRef: r.supplierRef } }];
    },
  };
}

export const customerOpenItemsTarget = openItemsTarget('customer', CUSTOMER_OPEN_ITEMS_IMPORT_META);
export const supplierOpenItemsTarget = openItemsTarget('supplier', SUPPLIER_OPEN_ITEMS_IMPORT_META);
