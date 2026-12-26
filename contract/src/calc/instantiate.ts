// Calculateur de devis (3.1): starting a calculation COPIES the template into normal rows (later template edits never
// change it). The API builds the rows here (ids from the clientEventId, so a replay is the same request), evaluates the
// quantities with the same engine as calc.save, and app.calc_create writes them through the one patch writer.
// No money is ever set here: a line's cost comes from the company's own rate / item, read by the database (D6).
import { applyPatch, quantitiesOf, type FormulaDoc } from './patch.js';
import { DEFAULT_COST_CATEGORY, type CalcTemplateV1 } from './template.js';

export type CalcLang = 'fr' | 'ar';

/** What app.calc_template_for_create answers. */
export interface TemplateForCreate {
  key: string;
  version: number;
  body: CalcTemplateV1;
  /** "libraryKey/code" -> the shipped row's id and values. */
  rows: Record<string, { id: string; values: Record<string, string> }>;
}

export interface QuoteCopySource {
  customerId: string;
  lines: { description: string; qty: string; unit: string | null; itemId: string | null }[];
}

export interface CreateRows {
  meta: Record<string, unknown>;
  patch: Record<string, unknown>;
  quantities: ReturnType<typeof quantitiesOf>;
}

const empty = (): FormulaDoc => ({ revision: 1, frozen: false, variables: [], sections: [], groups: [], lines: [] });

function finish(meta: Record<string, unknown>, patch: Record<string, unknown>, refs: Record<string, Record<string, string>>): CreateRows {
  const doc = applyPatch(empty(), patch as never, (id) => refs[id] ?? {});
  return { meta, patch, quantities: quantitiesOf(doc) };
}

/** Rows of a calculation made from a template. `newId(n)` must be stable for a given request. */
export function instantiateTemplate(
  t: TemplateForCreate,
  opts: { title?: string | undefined; customerId: string | null; origin: string; lang: CalcLang },
  newId: (n: number) => string,
): CreateRows {
  const b = t.body;
  const L = (x: { fr: string; ar: string }) => x[opts.lang];
  let n = 0;
  const id = () => newId(n++);
  const groupIds = new Map<string, string>();
  const groups = b.groups.map((g, i) => {
    const gid = id();
    groupIds.set(g.key, gid);
    return { id: gid, position: i + 1, title: L(g.title) };
  });
  const sections: Record<string, unknown>[] = [];
  const lines: Record<string, unknown>[] = [];
  const refs: Record<string, Record<string, string>> = {};
  b.sections.forEach((s, si) => {
    const sid = id();
    const mode = s.mode ?? 'lines';
    sections.push({
      id: sid,
      groupId: s.group ? groupIds.get(s.group) ?? null : null,
      position: si + 1,
      title: L(s.title),
      mode,
      priceNo: s.priceNo ?? null,
      unit: s.unit ?? null,
      qty: mode === 'per_unit' ? s.qty ?? '0' : s.qty ?? null,
      ...(s.customerMode ? { customerMode: s.customerMode } : {}),
      ...(s.customerUnit ? { customerUnit: s.customerUnit } : {}),
      ...(s.customerQtyFrom ? { customerQtyFrom: s.customerQtyFrom } : {}),
    });
    s.lines.forEach((l, li) => {
      const row = l.library && l.libraryRow ? t.rows[`${l.library}/${l.libraryRow}`] : undefined;
      if (row) refs[row.id] = row.values;
      lines.push({
        id: id(),
        sectionId: sid,
        position: li + 1,
        kind: l.kind,
        costCategory: l.costCategory ?? (l.kind === 'percent' ? 'overhead' : DEFAULT_COST_CATEGORY[l.kind]),
        label: L(l.label),
        unit: l.unit ?? null,
        itemId: null,
        libraryRowId: row?.id ?? null,
        rateId: null,
        ...(l.rate ? { rateKey: l.rate } : {}),
        inputs: Object.fromEntries((l.inputs ?? []).map((x) => [x.key, x.default ?? null])),
        inputLabels: Object.fromEntries((l.inputs ?? []).map((x) => [x.key, { fr: x.label.fr, ar: x.label.ar, unit: x.unit ?? null }])),
        qtyTyped: l.kind === 'percent' || l.formula ? null : l.qty ?? null,
        qtyFormula: l.kind === 'percent' ? null : l.formula ?? null,
        wasteBp: l.wasteBp ?? 0,
        step: l.step ?? null,
        publishes: l.publishes ?? null,
        publishesBasis: l.publishesBasis ?? 'net',
        percentBase: l.kind === 'percent' ? l.percentBase ?? { scope: 'section', categories: [] } : null,
        ...(l.costBasis ? { costBasis: l.costBasis } : {}),
        qtyOrigin: l.formula ? 'formula' : 'template',
      });
    });
  });
  const meta = {
    templateKey: t.key,
    templateVersion: t.version,
    title: opts.title ?? L(b.name),
    customerId: opts.customerId,
    origin: opts.origin,
    picture: b.picture,
    keyUnit: b.keyUnit ?? null,
    rateKeys: b.rates.map((r) => r.key),
    ...(b.customer ? { customerMode: 'one_line', customerLabel: L(b.customer.label), customerUnit: b.customer.unit, customerQtyFrom: b.customer.qtyFrom ?? null } : {}),
  };
  const patch = {
    variables: b.variables.map((v) => ({ key: v.key, value: v.default ?? null, labelFr: v.label.fr, labelAr: v.label.ar, unit: v.unit ?? null })),
    groups: { upsert: groups, remove: [] },
    sections: { upsert: sections, remove: [] },
    lines: { upsert: lines, remove: [] },
  };
  return finish(meta, patch, refs);
}

/** « Calculer cette offre »: a manual quote's lines as free lines (labels, quantities, units; never a price). */
export function instantiateQuoteCopy(
  src: QuoteCopySource,
  opts: { title?: string | undefined; lang: CalcLang },
  newId: (n: number) => string,
): CreateRows {
  const sid = newId(0);
  const lines = src.lines.map((l, i) => ({
    id: newId(i + 1),
    sectionId: sid,
    position: i + 1,
    kind: 'other',
    costCategory: 'other',
    label: l.description.slice(0, 300),
    unit: l.unit,
    itemId: l.itemId,
    libraryRowId: null,
    rateId: null,
    inputs: {},
    qtyTyped: l.qty.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''),
    qtyFormula: null,
    wasteBp: 0,
    step: null,
    publishes: null,
    publishesBasis: 'net',
    percentBase: null,
    qtyOrigin: 'quote_copy',
  }));
  const meta = {
    templateKey: 'libre',
    templateVersion: 1,
    title: opts.title ?? (opts.lang === 'ar' ? 'عرض أثمان' : 'Devis'),
    customerId: src.customerId,
    origin: 'quote_copy',
    picture: 'libre',
    keyUnit: null,
    rateKeys: [],
  };
  const patch = {
    sections: { upsert: [{ id: sid, groupId: null, position: 1, title: opts.lang === 'ar' ? 'سطور العرض' : 'Lignes du devis', mode: 'lines', priceNo: null, unit: null, qty: null }], remove: [] },
    lines: { upsert: lines, remove: [] },
  };
  return finish(meta, patch, {});
}
