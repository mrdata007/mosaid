// Calculateur de devis (architecture 2026-12-05 v2, 2.3): from formulas to the stored quantities of a whole
// calculation. One fixed order per line:
//   1. formula (or typed number) -> NET quantity, rounded to 3 decimals (half away from zero);
//   2. x (1 + waste %);
//   3. a step (bar of 6 m, sheet, pot of 5 L): rounded UP to a multiple of the step (after waste, never inside the
//      formula); without a step: rounded to 3 decimals;
//   4. the result is the GROSS quantity (what is bought). Money is never computed here (D3).
// Zero = inactive line (grey, "non utilisé", left out of the quote). Negative, division by zero, unknown name,
// missing input, syntax error, result >= 10^11 = "à corriger" with a code. Never a silent zero.
// Published totals: a line publishes its net (default) or gross quantity under a name; other lines read the SUM of
// every line publishing that name. Dependencies are sorted; a loop is refused with the two line names.
// The API runs this over the whole stored document on save (the official quantities); the SQL re-checks the bounds
// and recomputes the gross quantity with the same rule (app._calc_gross) and refuses a mismatch.
import { formatDec, parseDec, roundDiv, roundTo, ceilDiv, type Dec } from './decimal.js';
import { evalTree, FormulaError, formulaNames, parseFormula, type FormulaErrorCode, type Node } from './formula.js';

/** Quantities are stored as numeric(14,3): anything at or above 10^11 is refused. */
export const QTY_LIMIT: Dec = 10n ** 11n * 1_000_000n;

export const LINE_ERROR_CODES = ['negative', 'missing_qty', 'missing_input', 'loop', 'upstream', 'name_clash'] as const;
export type CalcLineErrorCode = FormulaErrorCode | (typeof LINE_ERROR_CODES)[number];

export interface EngineVariable {
  key: string;
  /** null = not answered yet. */
  value: string | null;
}

export interface EngineLine {
  id: string;
  label: string;
  /** 'percent' lines have no quantity. */
  kind: string;
  qtyTyped: string | null;
  qtyFormula: string | null;
  /** The line's own named numbers (null / '' = not answered). */
  inputs: Readonly<Record<string, string | null>>;
  /** Snapshot of the reference row's values (ref.xxx). */
  refValues: Readonly<Record<string, string>>;
  wasteBp: number;
  /** Text decimal > 0, 3 decimals at most; null = no step. */
  step: string | null;
  publishes: string | null;
  publishesBasis: 'net' | 'gross';
}

export interface EngineDoc {
  variables: readonly EngineVariable[];
  lines: readonly EngineLine[];
}

export type LineState = 'active' | 'inactive' | 'error' | 'none';

export interface LineResult {
  state: LineState;
  /** "12.345"; null when the line has no quantity (percent) or an error. */
  qtyNet: string | null;
  qty: string | null;
  error: CalcLineErrorCode | null;
  detail: string | null;
}

/** Gross quantity from a net one (both 3 decimals), waste in bp (0..10000), step 3 decimals or null. */
export function grossQty(net: Dec, wasteBp: number, step: Dec | null): Dec {
  // net in thousandths x (10000 + waste) = units of 10^-7 (exact).
  const netMilli = roundDiv(net, 1000n);
  const x = netMilli * BigInt(10000 + wasteBp);
  if (step === null) return roundDiv(x, 10000n) * 1000n;
  const stepMilli = roundDiv(step, 1000n);
  return ceilDiv(x, stepMilli * 10000n) * stepMilli * 1000n;
}

/** Parses a step text: > 0, at most 3 decimals, below 10^6; else null. */
export function parseStep(text: string | null): Dec | null | 'bad' {
  if (text === null || text.trim() === '') return null;
  if (!/^[0-9]{1,6}(\.[0-9]{1,3})?$/.test(text.trim())) return 'bad';
  const v = parseDec(text)!;
  return v > 0n ? v : 'bad';
}

const err = (error: CalcLineErrorCode, detail: string | null = null): LineResult => ({ state: 'error', qtyNet: null, qty: null, error, detail });

/** Evaluates every line of the document. Results by line id. */
export function evaluateDoc(doc: EngineDoc): Map<string, LineResult> {
  const out = new Map<string, LineResult>();
  const vars = new Map<string, Dec | null>();
  for (const v of doc.variables) vars.set(v.key, v.value === null || v.value.trim() === '' ? null : parseDec(v.value));

  // Published names -> their publishers; a published name may not shadow a variable.
  const publishers = new Map<string, EngineLine[]>();
  for (const l of doc.lines) {
    if (!l.publishes || l.kind === 'percent') continue;
    const list = publishers.get(l.publishes) ?? [];
    list.push(l);
    publishers.set(l.publishes, list);
  }

  const trees = new Map<string, Node | FormulaError>();
  for (const l of doc.lines) {
    if (l.kind === 'percent' || l.qtyFormula === null || l.qtyFormula.trim() === '') continue;
    try {
      trees.set(l.id, parseFormula(l.qtyFormula));
    } catch (e) {
      if (!(e instanceof FormulaError)) throw e;
      trees.set(l.id, e);
    }
  }

  // Which published names a line reads (only names not resolved by its inputs or the variables).
  const reads = (l: EngineLine): string[] => {
    const t = trees.get(l.id);
    if (!t || t instanceof FormulaError) return [];
    return formulaNames(t).filter((n) => !n.startsWith('ref.') && !Object.hasOwn(l.inputs, n) && !vars.has(n) && publishers.has(n));
  };

  // Depth-first evaluation with loop detection (white / grey / black).
  const mark = new Map<string, 'grey' | 'black'>();
  const byId = new Map(doc.lines.map((l) => [l.id, l]));
  const totals = new Map<string, Dec | 'error'>();

  function total(name: string, from: EngineLine, stack: EngineLine[]): Dec | 'error' | { loop: string } {
    const known = totals.get(name);
    if (known !== undefined) return known;
    let sum = 0n;
    for (const p of publishers.get(name) ?? []) {
      const r = visit(p, [...stack, from]);
      if (typeof r === 'object') return r;
      const res = out.get(p.id)!;
      if (res.state === 'error') return 'error';
      const q = p.publishesBasis === 'gross' ? res.qty : res.qtyNet;
      sum += q === null ? 0n : parseDec(q)!;
    }
    totals.set(name, sum);
    return sum;
  }

  /** Returns undefined when done, or { loop } naming the two lines of a cycle. */
  function visit(l: EngineLine, stack: EngineLine[]): undefined | { loop: string } {
    if (mark.get(l.id) === 'black') return undefined;
    if (mark.get(l.id) === 'grey') {
      const prev = stack[stack.length - 1] ?? l;
      return { loop: `${prev.label} ↔ ${l.label}` };
    }
    mark.set(l.id, 'grey');
    const res = compute(l, stack);
    if (typeof res === 'object' && 'loop' in res) {
      mark.delete(l.id);
      return res;
    }
    out.set(l.id, res);
    mark.set(l.id, 'black');
    return undefined;
  }

  function compute(l: EngineLine, stack: EngineLine[]): LineResult | { loop: string } {
    if (l.kind === 'percent') return { state: 'none', qtyNet: null, qty: null, error: null, detail: null };
    if (l.publishes && vars.has(l.publishes)) return err('name_clash', l.publishes);
    const step = parseStep(l.step);
    if (step === 'bad') return err('bad_step');
    if (!Number.isInteger(l.wasteBp) || l.wasteBp < 0 || l.wasteBp > 10000) return err('syntax', 'perte');
    let value: Dec;
    const tree = trees.get(l.id);
    if (tree === undefined) {
      if (l.qtyTyped === null || l.qtyTyped.trim() === '') return err('missing_qty');
      const v = parseDec(l.qtyTyped);
      if (v === null) return err('syntax', l.qtyTyped);
      value = v;
    } else if (tree instanceof FormulaError) {
      return err(tree.code, tree.detail ?? null);
    } else {
      // Published totals first (sorted dependencies).
      const totalsHere = new Map<string, Dec>();
      for (const name of reads(l)) {
        const t = total(name, l, [...stack, l]);
        if (typeof t === 'object') return t;
        if (t === 'error') return err('upstream', name);
        totalsHere.set(name, t);
      }
      let missing = null as string | null;
      try {
        value = evalTree(tree, (name) => {
          if (name.startsWith('ref.')) {
            const r = Object.hasOwn(l.refValues, name.slice(4)) ? l.refValues[name.slice(4)] : undefined;
            const v = r === undefined ? null : parseDec(r);
            if (v === null) missing = name;
            return v ?? undefined;
          }
          if (Object.hasOwn(l.inputs, name)) {
            const raw = l.inputs[name];
            const v = raw === null || raw === undefined || raw.trim() === '' ? null : parseDec(raw);
            if (v === null) missing = name;
            return v ?? undefined;
          }
          if (vars.has(name)) {
            const v = vars.get(name)!;
            if (v === null) missing = name;
            return v ?? undefined;
          }
          return totalsHere.get(name);
        });
      } catch (e) {
        if (!(e instanceof FormulaError)) throw e;
        if (e.code === 'unknown_name' && missing !== null) return err('missing_input', missing);
        return err(e.code, e.detail ?? null);
      }
    }
    const net = roundTo(value, 3);
    if (net < 0n) return err('negative');
    if (net >= QTY_LIMIT) return err('too_big');
    if (net === 0n) return { state: 'inactive', qtyNet: '0.000', qty: '0.000', error: null, detail: null };
    const gross = grossQty(net, l.wasteBp, step);
    if (gross >= QTY_LIMIT) return err('too_big');
    return { state: 'active', qtyNet: formatDec(net, 3), qty: formatDec(gross, 3), error: null, detail: null };
  }

  for (const l of doc.lines) {
    const r = visit(l, []);
    if (r) {
      // Every line still unresolved on this path is in (or behind) the loop.
      for (const x of doc.lines) if (!out.has(x.id) && mark.get(x.id) !== 'black') mark.delete(x.id);
      out.set(l.id, err('loop', r.loop));
      mark.set(l.id, 'black');
    }
  }
  // Lines that could not be resolved because of a loop elsewhere.
  for (const l of doc.lines) if (!out.has(l.id)) out.set(l.id, err('loop', byId.get(l.id)!.label));
  return out;
}
