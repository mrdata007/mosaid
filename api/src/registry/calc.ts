// Calculateur de devis (1400-1407). Every rule is in the database functions (rights, money, freeze, revision lock).
// Two ops prepare their parameters on the server, inside the caller's transaction:
//   calc.save   reads the stored quantity document (app.calc_formula_doc, no money), applies the patch and evaluates
//               EVERY formula of the result with the contract's evaluator: those are the official quantities. The SQL
//               re-checks them (typed lines, waste then step, bounds) and refuses a mismatch.
//   calc.create reads the template (or a manual quote's lines) and builds the rows with ids derived from the
//               clientEventId, so a replay sends the very same request (app._event_begin).
// No money ever comes from the client in calc.save or calc.create.
import { createHash } from 'node:crypto';
import {
  applyPatch,
  calcAbandon,
  calcApplyRates,
  calcAskPrice,
  calcAttach,
  calcAttachments,
  calcCompare,
  calcCostsSet,
  calcCreate,
  calcDetachFile,
  calcDetachQuote,
  calcForQuote,
  calcGet,
  calcHome,
  calcItems,
  calcLibrariesList,
  calcLibrariesRows,
  calcList,
  calcPriceBase,
  calcPriceBaseUseLine,
  calcPriceBaseUseRate,
  calcOwnHints,
  calcPriceSet,
  calcPurchasePrices,
  calcQuotePreview,
  calcRatesAmounts,
  calcRatesList,
  calcRatesSave,
  calcRefreshCosts,
  calcRevise,
  calcSave,
  calcSettingsGet,
  calcSettingsSave,
  calcTemplatesList,
  calcToQuote,
  calcUnvaluedItems,
  calcUpdateQuote,
  calcVersions,
  calcWhatif,
  calcWhatifVersion,
  instantiateQuoteCopy,
  instantiateTemplate,
  quantitiesOf,
  type FormulaDoc,
  type QuoteCopySource,
  type TemplateForCreate,
} from '@erp/contract';
import { ApiError } from '../errors.js';
import { registerOp, type RegistryEntry } from '../op-registry.js';
import { idOf, ok } from '../rows.js';

const use = { permission: 'calc.use' } as const;
const price = { permission: 'calc.price' } as const;
const priceAndSales = { allOf: ['calc.price', 'sales.manage'] } as const;
const priceAndPurchases = { allOf: ['calc.price', 'purchase_prices.view'] } as const;

/** A jsonb answer (one column) as the op's output. */
const one = (col: string) => (rows: Record<string, unknown>[]) => rows[0]?.[col] as never;
const revisionOf = (rows: Record<string, unknown>[]) => ({ revision: Number(rows[0]?.revision) });

/** A stable uuid for the n-th row of a request (same clientEventId -> same ids -> a replay is the same request). */
export function stableId(event: string, n: number): string {
  const h = createHash('sha256').update('calc:' + event + ':' + String(n)).digest('hex');
  const v = (parseInt(h[16]!, 16) & 0x3) | 0x8;
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-4' + h.slice(13, 16) + '-' + v.toString(16) + h.slice(17, 20) + '-' + h.slice(20, 32);
}

export const CALC_ENTRIES: readonly RegistryEntry[] = [
  registerOp(calcHome, { sql: 'SELECT app.calc_home() AS v', params: () => [], guard: use, map: one('v') }),
  registerOp(calcList, {
    sql: 'SELECT app.calc_list($1, $2, $3) AS v',
    params: (i) => [i.status ?? null, i.allVersions, i.limit],
    guard: use,
    map: one('v'),
  }),
  registerOp(calcGet, { sql: 'SELECT app.calc_get($1) AS v', params: (i) => [i.id], guard: use, map: one('v') }),
  registerOp(calcForQuote, { sql: 'SELECT app.calc_for_quote($1) AS v', params: (i) => [i.quoteId], guard: use, map: one('v') }),
  registerOp(calcCreate, {
    sql: 'SELECT app.calc_create($1, $2::jsonb, $3::jsonb, $4::jsonb)::text AS id',
    async prepare(i, ctx) {
      const newId = (n: number) => stableId(i.clientEventId, n);
      let rows;
      if (i.fromQuoteId) {
        const r = await ctx.conn.query<{ v: QuoteCopySource }>('SELECT app.calc_quote_copy_source($1) AS v', [i.fromQuoteId]);
        rows = instantiateQuoteCopy(r[0]!.v, { title: i.title, lang: i.lang }, newId);
      } else {
        const r = await ctx.conn.query<{ v: TemplateForCreate }>('SELECT app.calc_template_for_create($1) AS v', [i.templateKey]);
        rows = instantiateTemplate(r[0]!.v, { title: i.title, customerId: i.customerId, origin: i.origin, lang: i.lang }, newId);
      }
      const meta = i.fromQuoteId ? rows.meta : { ...rows.meta, customerId: i.customerId, origin: i.origin };
      return [i.clientEventId, JSON.stringify(meta), JSON.stringify(rows.patch), JSON.stringify(rows.quantities)];
    },
    guard: use,
    map: idOf,
  }),
  registerOp(calcSave, {
    sql: 'SELECT app.calc_save($1, $2, $3::jsonb, $4::jsonb) AS revision',
    async prepare(i, ctx) {
      const d = await ctx.conn.query<{ d: FormulaDoc }>('SELECT app.calc_formula_doc($1) AS d', [i.id]);
      const doc = d[0]!.d;
      if (doc.frozen) throw new ApiError(409, 'calc_frozen');
      if (doc.revision !== i.revision) throw new ApiError(409, 'stale');
      // Reference values of rows newly picked on a line: read by the server, never taken from the client.
      const picked = [...new Set((i.patch.lines?.upsert ?? []).map((l) => l.libraryRowId).filter((x): x is string => x !== null))];
      const refs = picked.length
        ? (await ctx.conn.query<{ v: Record<string, Record<string, string>> }>('SELECT app.calc_library_values($1::uuid[]) AS v', [picked]))[0]!.v
        : {};
      const after = applyPatch(doc, i.patch, (rowId) => refs[rowId] ?? {});
      return [i.id, i.revision, JSON.stringify(i.patch), JSON.stringify(quantitiesOf(after))];
    },
    guard: use,
    map: revisionOf,
  }),
  registerOp(calcCostsSet, {
    sql: 'SELECT app.calc_costs_set($1, $2, $3::jsonb) AS revision',
    params: (i) => [i.id, i.revision, JSON.stringify(i.lines)],
    guard: price,
    map: revisionOf,
  }),
  registerOp(calcPriceSet, {
    sql: 'SELECT app.calc_price_set($1, $2, $3::jsonb) AS revision',
    params: (i) => {
      const { id, revision, ...rest } = i;
      return [id, revision, JSON.stringify(rest)];
    },
    guard: price,
    map: revisionOf,
  }),
  registerOp(calcApplyRates, {
    sql: 'SELECT app.calc_apply_rates($1, $2) AS revision',
    params: (i) => [i.id, i.revision],
    guard: price,
    map: revisionOf,
  }),
  registerOp(calcRefreshCosts, { sql: 'SELECT app.calc_refresh_costs($1) AS v', params: (i) => [i.id], guard: priceAndPurchases, map: one('v') }),
  registerOp(calcQuotePreview, { sql: 'SELECT app.calc_quote_preview($1) AS v', params: (i) => [i.id], guard: price, map: one('v') }),
  registerOp(calcToQuote, {
    sql: 'SELECT app.calc_to_quote($1, $2, $3, $4, $5, $6::date)::text AS quote_id',
    params: (i) => [i.clientEventId, i.id, i.revision, i.confirmLowMargin, i.replaceQuoteId, i.validUntil],
    guard: priceAndSales,
    map: (rows) => ({ quoteId: String(rows[0]?.quote_id) }),
  }),
  registerOp(calcUpdateQuote, {
    sql: 'SELECT app.calc_update_quote($1, $2, $3)::text AS quote_id',
    params: (i) => [i.id, i.revision, i.confirmLowMargin],
    guard: priceAndSales,
    map: (rows) => ({ quoteId: String(rows[0]?.quote_id) }),
  }),
  registerOp(calcDetachQuote, { sql: 'SELECT app.calc_detach_quote($1) AS done', params: (i) => [i.quoteId], guard: { permission: 'sales.manage' }, map: ok }),
  registerOp(calcRevise, { sql: 'SELECT app.calc_revise($1, $2, $3)::text AS id', params: (i) => [i.clientEventId, i.id, i.reason ?? null], guard: use, map: idOf }),
  registerOp(calcVersions, { sql: 'SELECT app.calc_versions($1) AS v', params: (i) => [i.id], guard: use, map: one('v') }),
  registerOp(calcCompare, { sql: 'SELECT app.calc_compare($1, $2) AS v', params: (i) => [i.a, i.b], guard: price, map: one('v') }),
  registerOp(calcWhatif, { sql: 'SELECT app.calc_whatif($1, $2::jsonb) AS v', params: (i) => [i.id, JSON.stringify(i.changes)], guard: price, map: one('v') }),
  registerOp(calcWhatifVersion, {
    sql: 'SELECT app.calc_whatif_version($1, $2, $3::jsonb, $4)::text AS id',
    params: (i) => [i.clientEventId, i.id, JSON.stringify(i.changes), i.reason ?? null],
    guard: price,
    map: idOf,
  }),
  // 1449: « À chiffrer » (the métreur's send to the owner): an activity, no figure; replay-safe in the database
  registerOp(calcAskPrice, {
    sql: 'SELECT app.calc_ask_price($1, $2, $3) AS v',
    params: (i) => [i.id, i.lang, i.clientEventId],
    guard: use,
    map: one('v'),
  }),
  registerOp(calcAbandon, { sql: 'SELECT app.calc_abandon($1, $2) AS done', params: (i) => [i.id, i.revision], guard: use, map: ok }),
  registerOp(calcItems, { sql: 'SELECT app.calc_items($1, $2) AS v', params: (i) => [i.search, i.limit], guard: use, map: one('v') }),
  registerOp(calcPurchasePrices, {
    sql: 'SELECT app.calc_purchase_prices($1, $2, $3, $4) AS v',
    params: (i) => [i.lineId, i.itemId, i.search, i.days],
    guard: priceAndPurchases,
    map: one('v'),
  }),
  registerOp(calcOwnHints, { sql: 'SELECT app.calc_own_hints($1) AS v', params: (i) => [i.id], guard: priceAndPurchases, map: one('v') }),
  registerOp(calcUnvaluedItems, { sql: 'SELECT app.calc_unvalued_items() AS v', params: () => [], guard: priceAndPurchases, map: one('v') }),
  registerOp(calcAttachments, { sql: 'SELECT app.calc_attachments($1) AS v', params: (i) => [i.id], guard: use, map: one('v') }),
  registerOp(calcAttach, {
    sql: 'SELECT app.calc_attach($1, $2, true) AS done',
    params: (i) => [i.id, i.documentId],
    guard: { allOf: ['calc.use', 'drive.upload'] },
    map: ok,
  }),
  registerOp(calcDetachFile, {
    sql: 'SELECT app.calc_attach($1, $2, false) AS done',
    params: (i) => [i.id, i.documentId],
    guard: { allOf: ['calc.use', 'drive.upload'] },
    map: ok,
  }),
  registerOp(calcTemplatesList, { sql: 'SELECT app.calc_templates_list() AS v', params: () => [], guard: use, map: one('v') }),
  registerOp(calcLibrariesList, { sql: 'SELECT app.calc_libraries_list() AS v', params: () => [], guard: use, map: one('v') }),
  registerOp(calcLibrariesRows, { sql: 'SELECT app.calc_libraries_rows($1, $2) AS v', params: (i) => [i.key, i.family], guard: use, map: one('v') }),
  registerOp(calcRatesList, { sql: 'SELECT app.calc_rates_list() AS v', params: () => [], guard: use, map: one('v') }),
  registerOp(calcRatesAmounts, { sql: 'SELECT app.calc_rates_amounts() AS v', params: () => [], guard: price, map: one('v') }),
  registerOp(calcRatesSave, {
    sql: 'SELECT app.calc_rates_save($1, $2, $3, $4, $5, $6)::text AS id',
    params: (i) => [i.key, i.kind, i.labelFr, i.labelAr, i.unit, i.amountCentimes],
    guard: price,
    map: idOf,
  }),
  registerOp(calcPriceBase, {
    sql: 'SELECT app.calc_price_base($1, $2::text[], $3) AS v',
    params: (i) => [i.search, i.rateKeys, i.includeEstimates],
    guard: price,
    map: one('v'),
  }),
  registerOp(calcPriceBaseUseRate, { sql: 'SELECT app.calc_price_base_use_rate($1)::text AS id', params: (i) => [i.key], guard: price, map: idOf }),
  registerOp(calcPriceBaseUseLine, {
    sql: 'SELECT app.calc_price_base_use_line($1, $2, $3, $4) AS revision',
    params: (i) => [i.id, i.revision, i.lineId, i.key],
    guard: price,
    map: revisionOf,
  }),
  registerOp(calcSettingsGet, { sql: 'SELECT app.calc_settings_get() AS v', params: () => [], guard: price, map: one('v') }),
  registerOp(calcSettingsSave, {
    sql: 'SELECT app.calc_settings_save($1::jsonb) AS done',
    params: (i) => [JSON.stringify(i)],
    guard: price,
    map: ok,
  }),
];
