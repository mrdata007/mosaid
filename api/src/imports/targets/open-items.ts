// T4 "Factures impayées d'ouverture" (plan 2026-11-19 §3 T4, D5, D6; Ali Q3: an OPENING BALANCE, REVIEW
// STOP: money). One target per side, same rules:
//   customer_open_items -> customer_open_items.add (sales.post, PIN), then invoices.get (sales.view, which
//                          sales.post requires) to read back what was stored
//   supplier_open_items -> supplier_open_items.add (purchases.post, PIN), then bills.get (purchases.view)
// Never app.post_invoice: openings stay outside our numbering, the VAT summary and the sales / purchase
// analysis (0199; api/test/opening-items.test.ts proves it op by op).
//
// Customer openings post the checked valid rows in one transaction. Supplier openings retain their
// all-or-nothing rule. Both require a cutover date and a control total. The engine verifies the
// total of accepted, newly written amounts inside that transaction using the read-back for each row.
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
  normalizeNumberText,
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

export function openingTotalNote(total: number | null | undefined, expected: number) {
  return total === expected ? [] : [{
    code: 'totals_mismatch', params: total == null ? null : { fileTotal: madText(total), expected: madText(expected) },
  }];
}

// Only the opening importer rounds Excel precision. A single three-digit group in text can
// mean thousands. Preserve that refusal. Round unambiguous decimals half-up in integer centimes.
function openingAmount(cell: ImportCell) {
  const ordinary = parseMoney(cell);
  if (ordinary.ok || (typeof cell !== 'number' && typeof cell !== 'string')) return ordinary;
  const m = /^(-?)(\d+)[.,](\d{3,})$/.exec(normalizeNumberText(String(cell)).trim());
  if (!m) return ordinary;
  const units = m[2]!;
  const fraction = m[3]!;
  if (typeof cell === 'string' && units.length <= 3 && fraction.length === 3) return ordinary;
  const cents = BigInt(units) * 100n + BigInt(fraction.slice(0, 2)) + (fraction[2]! >= '5' ? 1n : 0n);
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) return { ok: false as const, reason: 'too_large' };
  return { ok: true as const, centimes: Number(cents) * (m[1] ? -1 : 1) };
}

const text = (v: ImportCell | undefined): string | null => cellText(v ?? null);

/**
 * What each line's second step read back (stored amount), by record object, for verification in the same
 * transaction. A WeakMap: nothing outlives the request's records.
 */
const storedAmounts = new WeakMap<OpenItemRecord, number>();
/** The line's content as typed (the original n°, not the stored reference): the replay key and the clientEventId come from it. */
function contentOf(side: Side, r: OpenItemRecord): string {
  return [side, r.number, r.partnerId, r.amountCentimes, r.date, r.dueDate ?? '', r.supplierRef ?? ''].join('\u0000');
}
const keyOf = (side: Side, r: OpenItemRecord): string => `oi:${createHash('sha256').update(contentOf(side, r)).digest('hex')}`;

export function openItemsTarget(side: Side, meta: ImportTargetMeta): ImportTarget<OpenItemRecord, OpenItemLookups, OpenItemsImportOptions> {
  const label = (key: string): string => meta.fields.find((f) => f.key === key)?.labelFr ?? key;
  const refused = (code: string, params?: ImportIssue['params']): ParsedLine<OpenItemRecord> => ({ ok: false, issues: [params ? { code, params } : { code }] });
  const entity: ImportRefEntity = side === 'customer' ? 'customer_invoice' : 'supplier_bill';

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
    const fullName = fold(name);
    const parent = side === 'customer' ? fullName.replace(/,\s*adresse de facturation$/u, '').trimEnd() : fullName;
    const found = l.byName.get(fullName) ?? l.byName.get(parent) ?? [];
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
        if (d.date < date.date) return refused('due_before_invoice');
        dueDate = d.date;
      }

      const amountCell = cells.amount ?? null;
      if (text(amountCell) === null) return refused('required_missing', { field: label('amount') });
      const amount = openingAmount(amountCell);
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
      };
      return { ok: true, record, key: keyOf(side, record) };
    },

    prepare(lines) {
      // suppliers sharing a n° in this file (exact, as the database's unique opening reference compares)
      const owners = new Map<string, Set<string>>();
      if (side === 'supplier') {
        for (const l of lines) owners.set(l.record.number, (owners.get(l.record.number) ?? new Set()).add(l.record.partnerId));
      }
      return lines.map((l): ImportLine<OpenItemRecord> => {
        const shared = (owners.get(l.record.number)?.size ?? 0) > 1;
        const room = REFERENCE_MAX - l.record.number.length - SEP.length;
        const reference = shared ? `${l.record.number}${SEP}${l.record.partnerName.slice(0, room)}`.trim() : l.record.number;
        const record: OpenItemRecord = { ...l.record, reference };
        // the key stays the line's own (from the n° as typed): a rename never makes an imported line new
        return { line: l.line, record, key: l.key };
      });
    },

    fileChecks(lines) {
      const out: { line: number; issue: ImportIssue }[] = [];
      const first = new Map<string, number>();
      for (const l of lines) {
        const seen = first.get(l.record.reference);
        if (seen === undefined) first.set(l.record.reference, l.line);
        else out.push({ line: l.line, issue: { code: 'duplicate_in_file', params: { field: label('reference'), firstLine: seen } } });
      }
      return out;
    },

    existing: () => null,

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
      // A missing or discrepant read-back prevents the transaction from committing.
      if (record) storedAmounts.set(record, typeof stored === 'number' ? stored : Number.NaN);
      return typeof id === 'string' ? id : null;
    },

    expectedTotal: (options) => options.expectedTotalCentimes,
    verifiedAmount: (record) => storedAmounts.get(record) === record.amountCentimes ? record.amountCentimes : null,
  };
}

export const customerOpenItemsTarget = openItemsTarget('customer', CUSTOMER_OPEN_ITEMS_IMPORT_META);
export const supplierOpenItemsTarget = openItemsTarget('supplier', SUPPLIER_OPEN_ITEMS_IMPORT_META);
