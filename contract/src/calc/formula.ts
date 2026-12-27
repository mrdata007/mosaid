// Calculateur de devis (architecture 2026-12-05 v2, D3 / D4 / 2.3): the tiny quantity formula language.
// A formula only ever produces a QUANTITY. It cannot name a price, a cost, a margin or a total: the only names it
// knows are the line's inputs, the calculation's variables, the reference values of the row picked on the line
// (ref.xxx) and the published quantity totals. No text, no comparison, no loop, no call to anything else.
// Grammar (precedence: unary minus > * / > + -):
//   expr    := term (('+' | '-') term)*
//   term    := unary (('*' | '/') unary)*
//   unary   := '-' unary | primary
//   primary := number | name | func '(' expr (',' expr)* ')' | '(' expr ')'
// Functions: min(a,b), max(a,b), arrondi(x,pas), arrondi_sup(x,pas), arrondi_inf(x,pas), si_positif(x).
// Exact decimals (decimal.ts, 6 decimals inside), never a float. Hard limits: 200 characters, 60 tokens, depth 8.
// The same code runs for the live preview (web) and the official value (API, on save).
import { ceilStep, div, floorStep, mul, parseDec, roundStep, SCALE, type Dec } from './decimal.js';

export const FORMULA_MAX_CHARS = 200;
export const FORMULA_MAX_TOKENS = 60;
export const FORMULA_MAX_DEPTH = 8;
/** |intermediate| at or above this -> too_big (keeps every bigint small). */
const INTERMEDIATE_LIMIT = 10n ** 15n * SCALE;

export const FORMULA_ERROR_CODES = [
  'too_long',
  'too_many_tokens',
  'too_deep',
  'syntax',
  'unknown_name',
  'unknown_function',
  'bad_arity',
  'div_zero',
  'too_big',
  'bad_step',
] as const;
export type FormulaErrorCode = (typeof FORMULA_ERROR_CODES)[number];

export class FormulaError extends Error {
  constructor(readonly code: FormulaErrorCode, readonly detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
  }
}

export const FORMULA_FUNCTIONS = ['min', 'max', 'arrondi', 'arrondi_sup', 'arrondi_inf', 'si_positif'] as const;
type Fn = (typeof FORMULA_FUNCTIONS)[number];
const ARITY: Record<Fn, number> = { min: 2, max: 2, arrondi: 2, arrondi_sup: 2, arrondi_inf: 2, si_positif: 1 };

type Tok =
  | { t: 'num'; v: Dec; s: string }
  | { t: 'name'; v: string }
  | { t: 'op'; v: '+' | '-' | '*' | '/' }
  | { t: '('; v: '(' }
  | { t: ')'; v: ')' }
  | { t: ','; v: ',' };

export type Node =
  | { k: 'num'; v: Dec }
  | { k: 'name'; v: string }
  | { k: 'neg'; a: Node }
  | { k: 'bin'; op: '+' | '-' | '*' | '/'; a: Node; b: Node }
  | { k: 'call'; fn: Fn; args: Node[] };

/** A name: `longueur`, `poids_total`, or a reference value `ref.kg_m`. Lower case ASCII only. */
const NAME_RE = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?/;

function tokenize(src: string): Tok[] {
  if (src.length > FORMULA_MAX_CHARS) throw new FormulaError('too_long');
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === ' ' || c === '\t') {
      i++;
      continue;
    }
    if (out.length >= FORMULA_MAX_TOKENS) throw new FormulaError('too_many_tokens');
    if (c >= '0' && c <= '9') {
      const m = /^[0-9]+(\.[0-9]+)?/.exec(src.slice(i))!;
      const v = parseDec(m[0]);
      if (v === null) throw new FormulaError('too_big');
      out.push({ t: 'num', v, s: m[0] });
      i += m[0].length;
      continue;
    }
    const nm = NAME_RE.exec(src.slice(i));
    if (nm) {
      out.push({ t: 'name', v: nm[0] });
      i += nm[0].length;
      continue;
    }
    if (c === '+' || c === '-' || c === '*' || c === '/') out.push({ t: 'op', v: c });
    else if (c === '(') out.push({ t: '(', v: '(' });
    else if (c === ')') out.push({ t: ')', v: ')' });
    else if (c === ',') out.push({ t: ',', v: ',' });
    else throw new FormulaError('syntax', `caractère « ${c} »`);
    i++;
  }
  return out;
}

/** Parses a formula into its tree (throws FormulaError). */
export function parseFormula(src: string): Node {
  const toks = tokenize(src);
  if (toks.length === 0) throw new FormulaError('syntax', 'vide');
  let p = 0;
  const peek = () => toks[p];
  const enter = (depth: number) => {
    if (depth > FORMULA_MAX_DEPTH) throw new FormulaError('too_deep');
  };

  function expr(depth: number): Node {
    let a = term(depth);
    for (let t = peek(); t && t.t === 'op' && (t.v === '+' || t.v === '-'); t = peek()) {
      p++;
      a = { k: 'bin', op: t.v, a, b: term(depth) };
    }
    return a;
  }
  function term(depth: number): Node {
    let a = unary(depth);
    for (let t = peek(); t && t.t === 'op' && (t.v === '*' || t.v === '/'); t = peek()) {
      p++;
      a = { k: 'bin', op: t.v, a, b: unary(depth) };
    }
    return a;
  }
  function unary(depth: number): Node {
    const t = peek();
    if (t && t.t === 'op' && t.v === '-') {
      enter(depth + 1);
      p++;
      return { k: 'neg', a: unary(depth + 1) };
    }
    return primary(depth);
  }
  function primary(depth: number): Node {
    const t = peek();
    if (!t) throw new FormulaError('syntax', 'fin inattendue');
    if (t.t === 'num') {
      p++;
      return { k: 'num', v: t.v };
    }
    if (t.t === '(') {
      enter(depth + 1);
      p++;
      const inner = expr(depth + 1);
      if (peek()?.t !== ')') throw new FormulaError('syntax', 'parenthèse non fermée');
      p++;
      return inner;
    }
    if (t.t === 'name') {
      p++;
      if (peek()?.t === '(') {
        if (!(FORMULA_FUNCTIONS as readonly string[]).includes(t.v)) throw new FormulaError('unknown_function', t.v);
        const fn = t.v as Fn;
        enter(depth + 1);
        p++;
        const args: Node[] = [expr(depth + 1)];
        while (peek()?.t === ',') {
          p++;
          args.push(expr(depth + 1));
        }
        if (peek()?.t !== ')') throw new FormulaError('syntax', 'parenthèse non fermée');
        p++;
        if (args.length !== ARITY[fn]) throw new FormulaError('bad_arity', fn);
        return { k: 'call', fn, args };
      }
      return { k: 'name', v: t.v };
    }
    throw new FormulaError('syntax', `« ${t.v} » inattendu`);
  }

  const tree = expr(0);
  if (p !== toks.length) {
    const at = toks[p]!; // a number is named as typed, not by its scaled value
    throw new FormulaError('syntax', `« ${at.t === 'num' ? at.s : at.v} » inattendu`);
  }
  return tree;
}

/** Every name the formula reads (inputs, variables, ref.x, published totals), in order of first use. */
export function formulaNames(tree: Node): string[] {
  const out: string[] = [];
  const walk = (n: Node) => {
    if (n.k === 'name') {
      if (!out.includes(n.v)) out.push(n.v);
    } else if (n.k === 'neg') walk(n.a);
    else if (n.k === 'bin') {
      walk(n.a);
      walk(n.b);
    } else if (n.k === 'call') n.args.forEach(walk);
  };
  walk(tree);
  return out;
}

const bound = (v: Dec): Dec => {
  if (v >= INTERMEDIATE_LIMIT || v <= -INTERMEDIATE_LIMIT) throw new FormulaError('too_big');
  return v;
};

/** Evaluates a tree; `lookup` answers a name's value or undefined (-> unknown_name). */
export function evalTree(tree: Node, lookup: (name: string) => Dec | undefined): Dec {
  const ev = (n: Node): Dec => {
    switch (n.k) {
      case 'num':
        return n.v;
      case 'name': {
        const v = lookup(n.v);
        if (v === undefined) throw new FormulaError('unknown_name', n.v);
        return bound(v);
      }
      case 'neg':
        return -ev(n.a);
      case 'bin': {
        const a = ev(n.a);
        const b = ev(n.b);
        if (n.op === '+') return bound(a + b);
        if (n.op === '-') return bound(a - b);
        if (n.op === '*') return bound(mul(a, b));
        if (b === 0n) throw new FormulaError('div_zero');
        return bound(div(a, b));
      }
      case 'call': {
        const v = n.args.map(ev);
        const x = v[0]!;
        switch (n.fn) {
          case 'min':
            return x < v[1]! ? x : v[1]!;
          case 'max':
            return x > v[1]! ? x : v[1]!;
          case 'si_positif':
            return x > 0n ? x : 0n;
          default: {
            const step = v[1]!;
            if (step <= 0n) throw new FormulaError('bad_step', n.fn);
            if (n.fn === 'arrondi') return bound(roundStep(x, step));
            if (n.fn === 'arrondi_sup') return bound(ceilStep(x, step));
            return bound(floorStep(x, step));
          }
        }
      }
    }
  };
  return ev(tree);
}

/** Parse + evaluate in one call. */
export function evaluateFormula(src: string, lookup: (name: string) => Dec | undefined): Dec {
  return evalTree(parseFormula(src), lookup);
}
