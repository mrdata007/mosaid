import { expect, test } from 'vitest';
// An example written in an Arabic sentence is typed left to right: without its own isolate, a sign moves behind the
// number ("10+") and a date with its time, or a law number, paints back to front.
const files = import.meta.glob('../ar/**/*.json', { eager: true, import: 'default' });

/** A signed number, a number in hyphenated parts, or a date followed by its time; not inside a Latin code (DV-2026-0211). */
const turns = /(?<![A-Za-z\d-])(?:[+−-]\d|\d+(?:-\d+)+|\d\d\/\d\d\/\d{4} \d\d:\d\d)/;

const strings = (value: unknown, key: string): [string, string][] =>
  typeof value === 'string' ? [[key, value]] : Object.entries(value as object).flatMap(([k, v]) => strings(v, `${key}.${k}`));

test('a number that would paint turned around in Arabic stands in a left-to-right isolate', () => {
  const bad = Object.entries(files)
    .flatMap(([file, value]) => strings(value, file))
    .filter(([, s]) => /[\u0600-\u06ff]/.test(s) && turns.test(s.replace(/\u2066[^\u2069]*\u2069/g, '¤')));
  expect(bad).toEqual([]);
});
