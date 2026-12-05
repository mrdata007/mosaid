// Calculateur de devis, architecture 8.3 test 1: the formula language and the quantity engine.
// Shared vectors (calc-formula-vectors.json) + hostile strings + a seeded fuzz (never a crash, never a float, fast)
// + zero = inactive, negative = error, waste then step (bars, pots), net vs gross published totals, loops.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CALC_SHAPE_FORMULAS,
  evaluateDoc,
  evaluateFormula,
  formatDec,
  FormulaError,
  FORMULA_ERROR_CODES,
  grossQty,
  parseDec,
  parseFormula,
  type EngineLine,
} from '../src/index.js';

const V = JSON.parse(readFileSync(new URL('./calc-formula-vectors.json', import.meta.url), 'utf8')) as {
  env: Record<string, string>;
  ok: [string, string][];
  errors: [string, string][];
};
const lookup = (n: string) => (Object.hasOwn(V.env, n) ? parseDec(V.env[n]!)! : undefined);
const codeOf = (src: string): string => {
  try {
    evaluateFormula(src, lookup);
    return 'ok';
  } catch (e) {
    if (e instanceof FormulaError) return e.code;
    throw e;
  }
};

describe('formula vectors (shared with the web preview)', () => {
  for (const [src, want] of V.ok) it(`${src} = ${want}`, () => expect(formatDec(evaluateFormula(src, lookup), 6)).toBe(want));
  for (const [src, code] of V.errors) it(`${JSON.stringify(src)} -> ${code}`, () => expect(codeOf(src)).toBe(code));
});

describe('hostile input: always a typed error, never a crash', () => {
  it('too long, too many tokens, too deep', () => {
    expect(codeOf('1+'.repeat(150) + '1')).toBe('too_long');
    expect(codeOf(Array.from({ length: 40 }, () => '1').join('+'))).toBe('too_many_tokens');
    expect(codeOf('-'.repeat(9) + '1')).toBe('too_deep');
    expect(codeOf('min(min(min(min(min(min(min(min(1,1),1),1),1),1),1),1),1)')).toBe('ok');
    expect(codeOf('min(min(min(min(min(min(min(min(min(1,1),1),1),1),1),1),1),1),1)')).toBe('too_deep');
  });
  it('SQL, JS and unicode tricks', () => {
    for (const s of ["1; SELECT pg_sleep(10)", "__proto__", "process.exit(1)", "1e309", "0x10", "١ + ٢", "1\n+1", "a.b.c", "x = 1", "1 % 2", "`1`", "1 || 1", "\u0000"]) {
      const c = codeOf(s);
      expect([s, (FORMULA_ERROR_CODES as readonly string[]).includes(c)]).toEqual([s, true]);
    }
  });
  it('a name can never be a price: only the given lookup answers, the prototype chain is never read', () => {
    expect(codeOf('valueof')).toBe('unknown_name');
    expect(codeOf('__proto__')).toBe('unknown_name');
    expect(codeOf('ref.constructor')).toBe('unknown_name');
  });
  it('the three common shapes parse', () => {
    for (const f of CALC_SHAPE_FORMULAS) expect(() => parseFormula(f)).not.toThrow();
  });
});

describe('fuzz: random formulas never crash, never give a float artefact, stay fast', () => {
  it('2000 seeded random strings', () => {
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const atoms = ['1', '0', '2.5', '0.1', 'longueur', 'nombre', 'zero', 'ref.kg_m', '(', ')', '+', '-', '*', '/', ',', 'min(', 'max(', 'arrondi(', 'arrondi_sup(', 'si_positif(', 'x', '9999999'];
    const started = Date.now();
    for (let i = 0; i < 2000; i++) {
      const n = 1 + Math.floor(rnd() * 25);
      let s = '';
      for (let j = 0; j < n; j++) s += atoms[Math.floor(rnd() * atoms.length)] + (rnd() < 0.3 ? ' ' : '');
      try {
        const v = evaluateFormula(s, lookup);
        expect(typeof v).toBe('bigint');
        expect(formatDec(v, 6)).toMatch(/^-?[0-9]+\.[0-9]{6}$/);
      } catch (e) {
        expect(e).toBeInstanceOf(FormulaError);
      }
    }
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

const line = (o: Partial<EngineLine> & { id: string }): EngineLine => ({
  label: o.id,
  kind: 'material',
  qtyTyped: null,
  qtyFormula: null,
  inputs: {},
  refValues: {},
  wasteBp: 0,
  step: null,
  publishes: null,
  publishesBasis: 'net',
  ...o,
});

describe('the quantity engine', () => {
  it('zero = inactive, negative = error, a missing input or quantity = error (never a silent zero)', () => {
    const r = evaluateDoc({
      variables: [{ key: 'surface', value: null }],
      lines: [
        line({ id: 'a', qtyTyped: '0' }),
        line({ id: 'b', qtyFormula: 'si_positif(1 - 3)' }),
        line({ id: 'c', qtyFormula: '1 - 3' }),
        line({ id: 'd', qtyFormula: 'surface * 2' }),
        line({ id: 'e' }),
        line({ id: 'f', qtyFormula: 'longueur', inputs: { longueur: null } }),
        line({ id: 'g', kind: 'percent' }),
      ],
    });
    expect(r.get('a')).toMatchObject({ state: 'inactive', qty: '0.000' });
    expect(r.get('b')).toMatchObject({ state: 'inactive' });
    expect(r.get('c')).toMatchObject({ state: 'error', error: 'negative' });
    expect(r.get('d')).toMatchObject({ state: 'error', error: 'missing_input', detail: 'surface' });
    expect(r.get('e')).toMatchObject({ state: 'error', error: 'missing_qty' });
    expect(r.get('f')).toMatchObject({ state: 'error', error: 'missing_input', detail: 'longueur' });
    expect(r.get('g')).toMatchObject({ state: 'none', qty: null });
  });

  it('net rounded to 3 decimals, then waste, then the step (bars of 12 m, pots of 5 L)', () => {
    // 7 bars of 1.715 m = 12.005 m net; + 5 % = 12.60525 -> bars of 12 m: 24 m.
    const r = evaluateDoc({ variables: [], lines: [line({ id: 'bar', qtyFormula: 'nombre * longueur', inputs: { nombre: '7', longueur: '1.715' }, wasteBp: 500, step: '12' })] });
    expect(r.get('bar')).toMatchObject({ qtyNet: '12.005', qty: '24.000' });
    // Paint 120 m2 x 2 coats / 10 m2/L = 24 L net, 10 % waste = 26.4 L -> pots of 5 L: 30 L (waste BEFORE the step).
    const p = evaluateDoc({ variables: [{ key: 'surface', value: '120' }], lines: [line({ id: 'p', qtyFormula: 'surface * 2 / ref.r', refValues: { r: '10' }, wasteBp: 1000, step: '5' })] });
    expect(p.get('p')).toMatchObject({ qtyNet: '24.000', qty: '30.000' });
    // Rounded up INSIDE the formula first would give 25 L x 1.1 = 27.5 -> 30 as well, but 24.001 shows the order:
    expect(formatDec(grossQty(parseDec('24.001')!, 1000, parseDec('5')!), 3)).toBe('30.000');
    expect(formatDec(grossQty(parseDec('22.7')!, 1000, parseDec('5')!), 3)).toBe('25.000');
    // No step: rounded to 3 decimals, half away from zero.
    expect(formatDec(grossQty(parseDec('1.001')!, 333, null), 3)).toBe('1.034');
    expect(formatDec(grossQty(parseDec('0.005')!, 0, null), 3)).toBe('0.005');
  });

  it('published totals: net by default, gross when the template says; dependents read the sum', () => {
    const r = evaluateDoc({
      variables: [],
      lines: [
        line({ id: 'ipe', qtyFormula: 'longueur * ref.kg_m * nombre', inputs: { longueur: '6', nombre: '4' }, refValues: { kg_m: '22.4' }, wasteBp: 500, publishes: 'poids_total' }),
        line({ id: 'hea', qtyTyped: '100', wasteBp: 1000, step: '50', publishes: 'poids_total' }),
        line({ id: 'achat', qtyTyped: '10', wasteBp: 1000, step: '50', publishes: 'poids_achat', publishesBasis: 'gross' }),
        line({ id: 'galva', kind: 'subcontract', qtyFormula: 'poids_total' }),
        line({ id: 'camion', kind: 'transport', qtyFormula: 'poids_achat / 1000' }),
      ],
    });
    expect(r.get('ipe')).toMatchObject({ qtyNet: '537.600', qty: '564.480' });
    expect(r.get('galva')).toMatchObject({ qty: '637.600' });
    expect(r.get('camion')).toMatchObject({ qty: '0.050' });
  });

  it('a loop between published totals is refused with the two line names; a dependent of an error is upstream', () => {
    const r = evaluateDoc({
      variables: [],
      lines: [
        line({ id: 'a', label: 'Ligne A', qtyFormula: 'tb + 1', publishes: 'ta' }),
        line({ id: 'b', label: 'Ligne B', qtyFormula: 'ta + 1', publishes: 'tb' }),
        line({ id: 'c', label: 'Ligne C', qtyFormula: '1 / 0', publishes: 'tc' }),
        line({ id: 'd', label: 'Ligne D', qtyFormula: 'tc * 2' }),
      ],
    });
    expect(r.get('a')!.state).toBe('error');
    expect(r.get('b')!.state).toBe('error');
    const codes = [r.get('a')!.error, r.get('b')!.error];
    expect(codes).toContain('loop');
    expect([r.get('a')!.detail, r.get('b')!.detail].join(' ')).toMatch(/Ligne A.*Ligne B|Ligne B.*Ligne A/);
    expect(r.get('d')).toMatchObject({ state: 'error', error: 'upstream', detail: 'tc' });
  });

  it('a published name may not shadow a variable; 10^11 and above is too big', () => {
    const r = evaluateDoc({
      variables: [{ key: 'surface', value: '10' }],
      lines: [line({ id: 'a', qtyTyped: '1', publishes: 'surface' }), line({ id: 'b', qtyTyped: '100000000000' }), line({ id: 'c', qtyTyped: '99999999999.999' })],
    });
    expect(r.get('a')).toMatchObject({ error: 'name_clash' });
    expect(r.get('b')).toMatchObject({ error: 'too_big' });
    expect(r.get('c')).toMatchObject({ state: 'active', qty: '99999999999.999' });
  });
});
