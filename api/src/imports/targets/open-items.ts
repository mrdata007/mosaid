// T4 "Factures impayées d'ouverture" (plan 2026-11-19 §3 T4, D5, D6; Ali Q3: an OPENING BALANCE, REVIEW
// STOP: money). One target per side, same rules:
//   customer_open_items -> customer_open_items.add (sales.post, PIN), then invoices.get (sales.view, which
//                          sales.post requires) to read back what was stored
//   supplier_open_items -> supplier_open_items.add (purchases.post, PIN), then bills.get (purchases.view)
// Never app.post_invoice: openings stay outside our numbering, the VAT summary and the sales / purchase
// analysis (0199; api/test/opening-items.test.ts proves it op by op).
//
// All or nothing (meta.partial false): the engine runs the whole file in ONE transaction and any
// refused line undoes it. Options typed on the screen: date de reprise* (cutoverDate) and total
// attendu* (expectedTotalCentimes).
//   Partner   partners.index (partners.view): by ICE first (15 digits; not found -> introuvable, never a
//             fallback on the name), else the exact name (accents / case folded); none -> not_found_ref,
//             several -> ambiguous_match.
//   Date      ≤ the date de reprise (invalid_date); ≤ today and the rest: the op's own codes.
//   Échéance  optional; before the date -> the op's own code (invalid_date / invalid_event, as 0042).
//   Montant   parseMoney (refuses "1,234"); ≤ 0 -> invalid_amount (the database's code).
//   Supplier  prepare(): when two suppliers share a n° in the file, each of their references is stored
//             "<n°> — <fournisseur>" (the database's opening reference is unique per company); otherwise
//             the n° as is. supplierRef = the column "N° facture fournisseur", else the n°.
// Totals (D5): fileChecks refuses a file whose sum differs from the typed total (totals_mismatch, at
// the test). afterRun, inside the run's transaction, checks again: every line's stored amount (read
// back by the line's second step) = its file amount, the stored sum = the file's sum = the typed total;
// otherwise totals_mismatch and the whole file is rolled back.
// Key (D6): the line's content AS TYPED (side, the ORIGINAL n°, partner, amount, dates, supplierRef)
// hashed — never the stored reference, which prepare() may rename because of OTHER lines of the file:
// a line imported by an earlier file stays already_imported whatever the file around it (QA F1: a
// re-sent line next to a new same-n° supplier was renamed, got a new key and was booked twice).
// Why not the n° alone: the same n° re-sent with another amount must not be skipped as already_imported
// (the stored sum would then silently differ from the file); with the content key it reaches the op,
// which refuses it (duplicate_document) and blocks the file. The op's clientEventId is derived from the
// company and the same content.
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
import type { FieldCells, ImportIssue, ImportLine, ImportTarget, LookupContext, ParsedLine } from './types.js';

type Side = 'customer' | 'supplier';

export interface OpenItemRecord {
  partnerId: string;
  partnerName: string;
  /** The n° as typed in the file. */
  number: string;
  /** The reference stored (opening_ref): the n°, or "<n°> — <fournisseur>" (prepare, supplier side). */
  reference: string;
  amountCentimes: number;
  date: string;
  dueDate: string | null;
  /** Supplier side: the supplier's own number (column, else the n°). */
  supplierRef: string | null;
  /** The whole file's sum and line count (the lines that parse; set by prepare). */
  fileSumCentimes: number;
  fileLines: number;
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

/**
 * What each line's second step read back (stored amount), by record object, for afterRun in the same
 * transaction. A WeakMap: nothing outlives the request's records.
 */
const storedAmounts = new WeakMap<OpenItemRecord, number>();
/**
 * The records that reached existing(), i.e. were not already imported (the engine answers a key found
 * in import_refs before existing()): each of them must have a stored amount by afterRun (fail closed).
 */
const attempted = new WeakSet<OpenItemRecord>();

/** The line's content as typed (the original n°, not the stored reference): the replay key and the clientEventId come from it. */
function contentOf(side: Side, r: OpenItemRecord): string {
  return [side, r.number, r.partnerId, r.amountCentimes, r.date, r.dueDate ?? '', r.supplierRef ?? ''].join('\u0000');
}
const keyOf = (side: Side, r: OpenItemRecord): string => `oi:${createHash('sha256').update(contentOf(side, r)).digest('hex')}`;

export function openItemsTarget(side: Side, meta: ImportTargetMeta): ImportTarget<OpenItemRecord, OpenItemLookups, OpenItemsImportOptions> {
  const label = (key: string): string => meta.fields.find((f) => f.key === key)?.labelFr ?? key;
  const refused = (code: string, params?: ImportIssue['params']): ParsedLine<OpenItemRecord> => ({ ok: false, issues: [params ? { code, params } : { code }] });
  const entity: ImportRefEntity = side === 'customer' ? 'customer_invoice' : 'supplier_bill';
  const mismatch = (fileSum: number, expected: number): ImportIssue => ({ code: 'totals_mismatch', params: { fileTotal: madText(fileSum), expected: madText(expected) } });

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
        const rows = await ctx.read<{ id: string; name: string; folded: string; ice: string | null }[]>('partners.index', {
          kind: side === 'customer' ? 'customers' : 'suppliers',
        });
        for (const r of rows) {
          const p = { id: r.id, name: r.name };
          if (r.ice) byIce.set(r.ice, [...(byIce.get(r.ice) ?? []), p]);
          byName.set(r.folded, [...(byName.get(r.folded) ?? []), p]);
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

      const record: OpenItemRecord = {
        partnerId: partner.id,
        partnerName: partner.name,
        number: no,
        reference: no,
        amountCentimes: amount.centimes,
        date: date.date,
        dueDate,
        supplierRef: side === 'supplier' ? (text(cells.supplierRef) ?? no) : null,
        fileSumCentimes: amount.centimes,
        fileLines: 1,
      };
      return { ok: true, record, key: keyOf(side, record) };
    },

    prepare(lines) {
      // suppliers sharing a n° in this file (exact, as the database's unique opening reference compares)
      const owners = new Map<string, Set<string>>();
      if (side === 'supplier') {
        for (const l of lines) owners.set(l.record.number, (owners.get(l.record.number) ?? new Set()).add(l.record.partnerId));
      }
      const fileSumCentimes = lines.reduce((s, l) => s + l.record.amountCentimes, 0);
      return lines.map((l): ImportLine<OpenItemRecord> => {
        const shared = (owners.get(l.record.number)?.size ?? 0) > 1;
        const room = REFERENCE_MAX - l.record.number.length - SEP.length;
        const reference = shared ? `${l.record.number}${SEP}${l.record.partnerName.slice(0, room)}`.trim() : l.record.number;
        const record: OpenItemRecord = { ...l.record, reference, fileSumCentimes, fileLines: lines.length };
        // the key stays the line's own (from the n° as typed): a rename never makes an imported line new
        return { line: l.line, record, key: l.key };
      });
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
        out.push({ line: head.line, issue: mismatch(sum, options.expectedTotalCentimes) });
      }
      return out;
    },

    existing(r) {
      attempted.add(r);
      return null;
    },

    steps(r, l) {
      const clientEventId = uuidFromHash(`${l.companyId}\u0000${entity}\u0000${contentOf(side, r)}`);
      const common = { clientEventId, reference: r.reference, amountCentimes: r.amountCentimes, date: r.date, dueDate: r.dueDate };
      return side === 'customer'
        ? [
            { op: 'customer_open_items.add', input: { ...common, customerId: r.partnerId } },
            { op: 'invoices.get', input: (prev: readonly unknown[]) => ({ invoiceId: (prev[0] as { id: string }).id }) },
          ]
        : [
            { op: 'supplier_open_items.add', input: { ...common, supplierId: r.partnerId, supplierRef: r.supplierRef } },
            { op: 'bills.get', input: (prev: readonly unknown[]) => ({ billId: (prev[0] as { id: string }).id }) },
          ];
    },

    recordId(outputs, record) {
      const id = (outputs[0] as { id?: unknown } | undefined)?.id;
      const back = outputs[1] as { ttcCentimes?: unknown; totalCentimes?: unknown } | null | undefined;
      const stored = side === 'customer' ? back?.ttcCentimes : back?.totalCentimes;
      // what the database holds for this line (afterRun compares it with the file); unreadable -> NaN: refused
      if (record) storedAmounts.set(record, typeof stored === 'number' ? stored : Number.NaN);
      return typeof id === 'string' ? id : null;
    },

    async afterRun(_ctx, lines, options) {
      const head = lines[0];
      if (!head) return null;
      const fileSum = head.record.fileSumCentimes;
      if (fileSum !== options.expectedTotalCentimes) return mismatch(fileSum, options.expectedTotalCentimes);
      let stored = 0;
      for (const l of lines) {
        // a line written now: what the database stored — none read back -> refused (fail closed); a line
        // imported by an earlier file (never reached existing()): its key holds its amount, so the
        // earlier import stored exactly this amount
        const s = storedAmounts.get(l.record) ?? (attempted.has(l.record) ? Number.NaN : l.record.amountCentimes);
        if (s !== l.record.amountCentimes) return mismatch(fileSum, options.expectedTotalCentimes);
        stored += s;
      }
      // the whole file in this transaction (the run; a test of ≤ 100 lines): the stored sum is the file's
      if (lines.length === head.record.fileLines && stored !== fileSum) return mismatch(fileSum, options.expectedTotalCentimes);
      return null;
    },
  };
}

export const customerOpenItemsTarget = openItemsTarget('customer', CUSTOMER_OPEN_ITEMS_IMPORT_META);
export const supplierOpenItemsTarget = openItemsTarget('supplier', SUPPLIER_OPEN_ITEMS_IMPORT_META);
