// Tiny checker for pack rules such as "previous_total + period_total == cumulative_total".
// Hand-written tokenizer + parser + evaluator. No eval, no Function.

export type CheckResult = 'pass' | 'fail' | 'missing';

type Token =
  | { t: 'num'; v: number }
  | { t: 'id'; v: string }
  | { t: 'op'; v: '+' | '-' | '*' | '/' | '(' | ')' | '==' };

export type Node =
  | { k: 'num'; v: number }
  | { k: 'id'; v: string }
  | { k: 'neg'; a: Node }
  | { k: 'bin'; op: '+' | '-' | '*' | '/'; a: Node; b: Node };

export interface Parsed {
  left: Node;
  right: Node;
  ids: string[];
}

export class ExprError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExprError';
  }
}

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === ' ') {
      i++;
    } else if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < src.length && /[0-9.]/.test(src[j]!)) j++;
      const text = src.slice(i, j);
      if (!/^(\d+(\.\d+)?|\.\d+)$/.test(text)) throw new ExprError(`bad number "${text}"`);
      out.push({ t: 'num', v: Number(text) });
      i = j;
    } else if (/[a-z_]/.test(c)) {
      let j = i;
      while (j < src.length && /[a-z0-9_]/.test(src[j]!)) j++;
      out.push({ t: 'id', v: src.slice(i, j) });
      i = j;
    } else if (c === '=' && src[i + 1] === '=') {
      out.push({ t: 'op', v: '==' });
      i += 2;
    } else if ('+-*/()'.includes(c)) {
      out.push({ t: 'op', v: c as '+' });
      i++;
    } else {
      throw new ExprError(`unexpected "${c}"`);
    }
  }
  return out;
}

export function parseExpr(src: string): Parsed {
  const toks = tokenize(src);
  let p = 0;
  const ids: string[] = [];
  const peek = () => toks[p];
  const isOp = (v: string) => {
    const t = peek();
    return t !== undefined && t.t === 'op' && t.v === v;
  };

  function sum(): Node {
    let a = term();
    while (isOp('+') || isOp('-')) {
      const op = (toks[p++] as { v: '+' | '-' }).v;
      a = { k: 'bin', op, a, b: term() };
    }
    return a;
  }
  function term(): Node {
    let a = unary();
    while (isOp('*') || isOp('/')) {
      const op = (toks[p++] as { v: '*' | '/' }).v;
      a = { k: 'bin', op, a, b: unary() };
    }
    return a;
  }
  function unary(): Node {
    if (isOp('-')) {
      p++;
      return { k: 'neg', a: unary() };
    }
    return atom();
  }
  function atom(): Node {
    const t = toks[p++];
    if (t === undefined) throw new ExprError('expression ends too early');
    if (t.t === 'num') return { k: 'num', v: t.v };
    if (t.t === 'id') {
      ids.push(t.v);
      return { k: 'id', v: t.v };
    }
    if (t.v === '(') {
      const n = sum();
      if (!isOp(')')) throw new ExprError('missing ")"');
      p++;
      return n;
    }
    throw new ExprError(`unexpected "${t.v}"`);
  }

  const left = sum();
  if (!isOp('==')) throw new ExprError('expected "=="');
  p++;
  const right = sum();
  if (p < toks.length) throw new ExprError('unexpected text after the expression');
  return { left, right, ids };
}

function evalNode(n: Node, values: Record<string, number | null | undefined>): number | null {
  switch (n.k) {
    case 'num':
      return n.v;
    case 'id': {
      const v = values[n.v];
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    }
    case 'neg': {
      const a = evalNode(n.a, values);
      return a === null ? null : -a;
    }
    case 'bin': {
      const a = evalNode(n.a, values);
      const b = evalNode(n.b, values);
      if (a === null || b === null) return null;
      if (n.op === '+') return a + b;
      if (n.op === '-') return a - b;
      if (n.op === '*') return a * b;
      return a / b;
    }
  }
}

/** Integers compare exactly. Decimals: within 0.5 (half a centime). */
export function evalCheck(expr: string, values: Record<string, number | null | undefined>): CheckResult {
  const { left, right } = parseExpr(expr);
  const a = evalNode(left, values);
  const b = evalNode(right, values);
  if (a === null || b === null) return 'missing';
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 'fail';
  if (Number.isInteger(a) && Number.isInteger(b)) return a === b ? 'pass' : 'fail';
  return Math.abs(a - b) <= 0.5 ? 'pass' : 'fail';
}
