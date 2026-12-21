// T6 "Tarifs de gros" (plan 2026-11-19 §3 T6, D6, Q7): the rules of ONE price list, the option
// priceListId (another company's list, or an unknown one -> 404 not_found before any line). The only
// target that changes what is there: sending the list again to change prices is the point.
//   Code article*  items.list (exact code, any case); unknown -> not_found_ref.
//   Unité          a unit code (units.list); empty or the item's base unit = the base unit (stored null,
//                  as app.save_price_list_rule does); a unit that is not one of the item's packagings
//                  goes to the op, which answers the form's code (no_conversion).
//   Quantité min.  default 0, 3 decimals at most.
//   Prix fixe / Remise %  money / percent (12,5 -> 1250 bp); both or neither -> the op's invalid_event.
//   Valable du/au  plain days; from after to -> the op's invalid_date.
// Upsert: a live rule of the list with the same article + unit + minimum + period is "the same rule":
//   same price      -> existing() = that rule: "exists", untouched;
//   another price   -> "updated" (outcome): price_list_rules.delete of the old rule + price_list_rules.save
//                      of the new one (same position), in the line's savepoint: the old rule stays for the
//                      document lines that name it (0089: a rule is never removed), the list now gives the
//                      new price;
//   none            -> price_list_rules.save.
// Key (D6): the list, the rule's identity, the price AND the rule it replaces (none / its id). A
// replacement makes a new rule id, so A -> B -> A -> B never meets an old key; the same file twice is
// "exists" then "already_imported": 0 changes either way.
// File: the same article + unit + minimum + period twice -> duplicate_in_file.
import { createHash } from 'node:crypto';
import { cellText, fold, normalizeNumberText, parseDate, parseMoney, PRICE_RULES_IMPORT_META, z, type ImportCell } from '@erp/contract';
import { ApiError } from '../../errors.js';
import type { ImportIssue, ImportTarget, LookupContext, ParsedLine } from './types.js';

export interface PriceRuleRecord {
  itemId: string;
  /** null = the item's base unit. */
  unitId: string | null;
  minQty: number;
  fixedPriceCentimes: number | null;
  discountBp: number | null;
  validFrom: string | null;
  validTo: string | null;
  /** The live rule with the same identity (its price may differ), or null. */
  same: { id: string; position: number; samePrice: boolean } | null;
}

interface LiveRule {
  id: string;
  itemId: string | null;
  unitId: string | null;
  minQty: string;
  fixedPriceCentimes: number | null;
  discountBp: number | null;
  validFrom: string | null;
  validTo: string | null;
  position: number;
}

export interface PriceRuleLookups {
  priceListId: string;
  items: ReadonlyMap<string, { id: string; baseUnitId: string }>;
  units: ReadonlyMap<string, { id: string; code: string }[]>;
  /** The list's live rules (none when the caller may not read the list, no sale_prices.view: every line then goes to the op, which refuses it). */
  rules: readonly LiveRule[];
}

export const PriceRulesImportOptions = z.strictObject({ priceListId: z.uuid() });
export type PriceRulesImportOptions = z.infer<typeof PriceRulesImportOptions>;

const meta = PRICE_RULES_IMPORT_META;
const label = (key: string): string => meta.fields.find((f) => f.key === key)?.labelFr ?? key;
const text = (v: ImportCell | undefined): string | null => cellText(v ?? null);
const refused = (code: string, params?: ImportIssue['params']): ParsedLine<PriceRuleRecord> => ({ ok: false, issues: [params ? { code, params } : { code }] });
const codeKey = (s: string): string => s.trim().toUpperCase();

/**
 * A decimal typed in a cell: a number cell, or text with one ',' or '.' as the decimal mark (no thousands
 * separators: "1.000" would be ambiguous). At most `decimals` decimals; null when it is not one.
 */
export function parseDecimal(v: ImportCell, decimals: number): number | null {
  if (v === null || typeof v === 'boolean') return null;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null;
    const scaled = v * 10 ** decimals;
    return Math.abs(scaled - Math.round(scaled)) > 1e-6 ? null : Math.round(scaled) / 10 ** decimals;
  }
  const s = normalizeNumberText(v).replace(/[\s  %]/g, '');
  const m = /^(-?\d+)(?:[.,](\d+))?$/.exec(s);
  if (!m || (m[2] ?? '').length > decimals) return null;
  return Number(`${m[1]}.${m[2] ?? '0'}`);
}

const sameDay = (a: string | null, b: string | null): boolean => (a ?? null) === (b ?? null);

export const priceRulesTarget: ImportTarget<PriceRuleRecord, PriceRuleLookups, PriceRulesImportOptions> = {
  meta,
  entity: 'price_rule',
  options: PriceRulesImportOptions,

  async lookups(ctx: LookupContext, options): Promise<PriceRuleLookups> {
    let rules: LiveRule[] = [];
    if (ctx.permissions.has('sale_prices.view')) {
      const list = await ctx.read<{ id: string; rules: LiveRule[] } | null>('price_lists.get', { id: options.priceListId });
      if (!list) throw new ApiError(404, 'not_found');
      rules = list.rules;
    }
    const items = new Map<string, { id: string; baseUnitId: string }>();
    for (const i of await ctx.read<{ id: string; code: string; baseUnitId: string }[]>('items.list', {})) items.set(codeKey(i.code), { id: i.id, baseUnitId: i.baseUnitId });
    const units = new Map<string, { id: string; code: string }[]>();
    for (const u of await ctx.read<{ id: string; code: string }[]>('units.list', {})) {
      const k = fold(u.code);
      units.set(k, [...(units.get(k) ?? []), { id: u.id, code: u.code }]);
    }
    return { priceListId: options.priceListId, items, units, rules };
  },

  parseRow(cells, l) {
    const code = text(cells.itemCode);
    if (code === null) return refused('required_missing', { field: label('itemCode') });
    const item = l.items.get(codeKey(code));
    if (!item) return refused('not_found_ref', { field: label('itemCode'), value: code });

    let unitId: string | null = null;
    const unitText = text(cells.unit);
    if (unitText !== null) {
      const all = l.units.get(fold(unitText)) ?? [];
      const exact = all.find((u) => u.code === unitText);
      const lower = unitText.trim().toLowerCase();
      const ci = exact ? [exact] : all.filter((u) => u.code.trim().toLowerCase() === lower);
      const match = exact ?? (ci.length === 1 ? ci[0] : all.length === 1 ? all[0] : null);
      if (!match && all.length > 1) return refused('ambiguous_match', { count: all.length });
      const id = match?.id;
      if (!id) return refused('not_found_ref', { field: label('unit'), value: unitText, hint: 'créez cette unité dans Mosaid (ou importez d’abord les articles avec « Créer les unités manquantes »)' });
      unitId = id === item.baseUnitId ? null : id;
    }

    let minQty = 0;
    if (text(cells.minQty) !== null) {
      const q = parseDecimal(cells.minQty ?? null, 3);
      if (q === null) return refused('invalid_value', { field: label('minQty'), value: text(cells.minQty) });
      minQty = q;
    }

    let fixedPriceCentimes: number | null = null;
    if (text(cells.fixedPrice) !== null) {
      const m = parseMoney(cells.fixedPrice ?? null);
      if (!m.ok) return refused('invalid_value', { field: label('fixedPrice'), value: text(cells.fixedPrice), reason: m.reason });
      fixedPriceCentimes = m.centimes;
    }
    let discountBp: number | null = null;
    if (text(cells.discount) !== null) {
      const d = parseDecimal(cells.discount ?? null, 2);
      if (d === null) return refused('invalid_value', { field: label('discount'), value: text(cells.discount) });
      discountBp = Math.round(d * 100);
    }

    const dates: Record<'validFrom' | 'validTo', string | null> = { validFrom: null, validTo: null };
    for (const k of ['validFrom', 'validTo'] as const) {
      if (text(cells[k]) === null) continue;
      const d = parseDate(cells[k] ?? null);
      if (!d.ok) return refused('invalid_value', { field: label(k), value: text(cells[k]) });
      dates[k] = d.date;
    }

    const live = l.rules.find(
      (r) =>
        r.itemId === item.id &&
        (r.unitId === item.baseUnitId ? null : r.unitId) === unitId &&
        Number(r.minQty) === minQty &&
        sameDay(r.validFrom, dates.validFrom) &&
        sameDay(r.validTo, dates.validTo),
    );
    const same = live
      ? { id: live.id, position: live.position, samePrice: live.fixedPriceCentimes === fixedPriceCentimes && live.discountBp === discountBp }
      : null;
    const record: PriceRuleRecord = { itemId: item.id, unitId, minQty, fixedPriceCentimes, discountBp, ...dates, same };
    const keyText = [l.priceListId, item.id, unitId ?? '', minQty, dates.validFrom ?? '', dates.validTo ?? '', fixedPriceCentimes ?? '', discountBp ?? '', same?.id ?? 'new'].join('|');
    return { ok: true, record, key: `pr:${createHash('sha256').update(keyText).digest('hex')}` };
  },

  fileChecks(lines) {
    const out: { line: number; issue: ImportIssue }[] = [];
    const first = new Map<string, number>();
    for (const l of lines) {
      const r = l.record;
      const id = [r.itemId, r.unitId ?? '', r.minQty, r.validFrom ?? '', r.validTo ?? ''].join('|');
      const seen = first.get(id);
      if (seen === undefined) first.set(id, l.line);
      else out.push({ line: l.line, issue: { code: 'duplicate_in_file', params: { field: label('itemCode'), firstLine: seen } } });
    }
    return out;
  },

  existing(r) {
    return r.same?.samePrice ? r.same.id : null;
  },

  /** A rule of the list whose price changes: the line ends "updated" (the test shows will_update). */
  outcome(r) {
    return r.same ? 'updated' : 'created';
  },

  steps(r, l) {
    const save = {
      op: 'price_list_rules.save',
      input: {
        priceListId: l.priceListId,
        itemId: r.itemId,
        unitId: r.unitId,
        minQty: r.minQty,
        fixedPriceCentimes: r.fixedPriceCentimes,
        discountBp: r.discountBp,
        validFrom: r.validFrom,
        validTo: r.validTo,
        ...(r.same ? { position: r.same.position } : {}),
      },
    };
    return r.same ? [{ op: 'price_list_rules.delete', input: { id: r.same.id } }, save] : [save];
  },

  recordId(outputs) {
    const id = (outputs[outputs.length - 1] as { id?: unknown } | undefined)?.id;
    return typeof id === 'string' ? id : null;
  },
};
