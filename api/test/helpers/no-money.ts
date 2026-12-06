// "No money leaked" assertion that cannot fail by chance.
//
// A substring search for a number inside JSON.stringify(answer) is flaky: the answer also holds random
// UUIDs, and a UUID can contain "1090" or "8989". This helper walks the parsed answer instead.
//   - no KEY may match `keys` (cost, margin, ...);
//   - no number VALUE may equal a secret amount;
//   - no string VALUE may carry a secret amount as a whole number (not glued to other digits), after
//     UUIDs and long hex strings (ids, hashes) are taken out of it. Secret amounts given as strings
//     (for example '6 000,00') are looked for as that exact text;
//   - no string value or key may match `text`.
// A string that holds JSON (a tool answer) is parsed and walked too.
import { expect } from 'vitest';

export type NoMoneyRules = {
  /** Key names that must not exist anywhere in the answer, e.g. /cost|margin/i. */
  keys?: RegExp;
  /** Secret amounts. Numbers match number values and whole numbers inside text; strings match as exact text. */
  amounts?: Array<number | string>;
  /** Text that must not appear in any string value or key, e.g. /pl:/. */
  text?: RegExp;
  /** Shown in the failure message. */
  label?: string;
};

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const LONG_HEX = /\b[0-9a-f]{24,}\b/gi;

/** A string with its UUIDs and long hex ids removed, so their digits cannot count. */
export const withoutIds = (s: string): string => s.replace(UUID, ' ').replace(LONG_HEX, ' ');

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function hit(s: string, a: number | string): boolean {
  const clean = withoutIds(s);
  if (typeof a === 'string') return a.length > 0 && clean.includes(a);
  return new RegExp(`(?<!\\d)${esc(String(a))}(?!\\d)`).test(clean);
}

function walk(v: unknown, path: string, r: NoMoneyRules, bad: string[]): void {
  if (v === null || v === undefined) return;
  if (typeof v === 'number' || typeof v === 'bigint') {
    for (const a of r.amounts ?? []) if (String(v) === String(a)) bad.push(`${path} = ${String(v)} (amount ${a})`);
    return;
  }
  if (typeof v === 'string') {
    const t = v.trim();
    if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
      try {
        walk(JSON.parse(t), path, r, bad);
        return;
      } catch {
        /* plain text */
      }
    }
    for (const a of r.amounts ?? []) if (hit(v, a)) bad.push(`${path} = ${JSON.stringify(v.slice(0, 80))} (amount ${a})`);
    if (r.text && r.text.test(v)) bad.push(`${path} = ${JSON.stringify(v.slice(0, 80))} (text ${r.text})`);
    return;
  }
  if (Array.isArray(v)) {
    v.forEach((x, i) => walk(x, `${path}[${i}]`, r, bad));
    return;
  }
  if (typeof v === 'object') {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (r.keys && r.keys.test(k)) bad.push(`${path}.${k} (key ${r.keys})`);
      if (r.text && r.text.test(k)) bad.push(`${path}.${k} (key text ${r.text})`);
      walk(x, `${path}.${k}`, r, bad);
    }
  }
}

/** Assert that `answer` (an object, or a JSON / plain string) leaks no money by key, by value or by text. */
export function expectNoMoney(answer: unknown, rules: NoMoneyRules): void {
  let v = answer;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      /* plain text: walked as one string */
    }
  }
  const bad: string[] = [];
  walk(v, '$', rules, bad);
  expect(bad, `${rules.label ?? 'answer'} leaks money`).toEqual([]);
}
