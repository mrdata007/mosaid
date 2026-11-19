// Golden tables = Ali's check sheets (gates G1 / G1-FR). SPEECH_TABLE_WRITE=1 rewrites them from the code,
// never touching a row marked "confirmé" (Ali's words stay; the normal run then shows the mismatch).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ALL_CLIP_IDS, amountToSpeech, daysToSpeech, integerToSpeech, type SpeechLang } from '../../src/index.js';

type Kind = 'amount' | 'integer' | 'days';
const HEADER = 'kind;value;digits;words;clips;statut';
const BOM = '﻿';
const file = (lang: SpeechLang) => fileURLToPath(new URL(`./numbers-${lang}.csv`, import.meta.url));

const range = (a: number, b: number, step = 1) => Array.from({ length: Math.floor((b - a) / step) + 1 }, (_, i) => a + i * step);
const INTEGERS = [...new Set([
  ...range(0, 30), ...range(40, 100, 10), ...range(99, 120), ...range(200, 900, 100), 101, 110,
  ...range(1000, 1012), ...range(2000, 2011), 3000, 10_000, 11_000, 12_400, ...range(100_000, 100_005),
  182_000, 999_999, 1_000_000, 1_001_000, 1_000_050, 2_000_000, 2_000_050, 3_500_000, 10_000_000, 999_999_999,
])];
const AMOUNTS_DH = [450, 1250, 12_400, 182_000, 3_500_000, 75, 2800, 45_000, 650_000, 8600, 18_000, 1, 2, 5, 10, 11, 100, 1000, 1_000_000];
const AMOUNTS_CENTIMES = [0, 1, 50, 100, 150, 205, 9950, ...AMOUNTS_DH.map((d) => d * 100)];
const DAYS = [...range(1, 12), 30, 31, 60, 90];

const fn = { amount: amountToSpeech, integer: integerToSpeech, days: daysToSpeech } as const;
const group = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const digits = (kind: Kind, v: number) =>
  kind === 'amount' ? `${group(Math.floor(v / 100))}${v % 100 ? ',' + String(v % 100).padStart(2, '0') : ''} DH`
    : kind === 'days' ? `${v} j` : group(v);

const rowsFor = (): [Kind, number][] => [
  ...AMOUNTS_CENTIMES.map((v) => ['amount', v] as [Kind, number]),
  ...INTEGERS.map((v) => ['integer', v] as [Kind, number]),
  ...DAYS.map((v) => ['days', v] as [Kind, number]),
];

function read(lang: SpeechLang) {
  return readFileSync(file(lang), 'utf8').replace(BOM, '').split(/\r?\n/).slice(1).filter(Boolean)
    .map((l) => { const [kind, value, d, words, clips, statut] = l.split(';'); return { kind: kind as Kind, value: Number(value), d, words: words!, clips: clips!, statut: statut! }; });
}

if (process.env.SPEECH_TABLE_WRITE === '1') {
  for (const lang of ['ary', 'fr'] as const) {
    const old = existsSync(file(lang)) ? read(lang) : [];
    const lines = rowsFor().map(([kind, v]) => {
      const kept = old.find((r) => r.kind === kind && r.value === v && r.statut === 'confirmé');
      if (kept) return [kind, v, kept.d, kept.words, kept.clips, kept.statut].join(';');
      const s = fn[kind](v, lang)!;
      return [kind, v, digits(kind, v), s.text, s.clips.join(' '), 'à vérifier'].join(';');
    });
    writeFileSync(file(lang), BOM + [HEADER, ...lines].join('\r\n') + '\r\n', 'utf8');
  }
}

describe('golden number tables', () => {
  for (const lang of ['ary', 'fr'] as const) {
    it(`${lang}: code says exactly what the table says`, () => {
      const rows = read(lang);
      expect(rows.length).toBeGreaterThan(150);
      for (const r of rows) {
        const s = fn[r.kind](r.value, lang);
        expect(s, `${r.kind} ${r.value}`).not.toBeNull();
        expect(s!.text, `${r.kind} ${r.value}`).toBe(r.words);
        expect(s!.clips.join(' '), `${r.kind} ${r.value}`).toBe(r.clips);
      }
    });
    it(`${lang}: every clip used is in the pack list`, () => {
      const all = new Set(ALL_CLIP_IDS[lang]);
      for (const r of read(lang)) for (const c of r.clips.split(' ')) expect(all.has(c), c).toBe(true);
    });
  }
  it('pack sizes', () => {
    expect(ALL_CLIP_IDS.ary.length).toBeGreaterThanOrEqual(220);
    expect(ALL_CLIP_IDS.ary.length).toBeLessThanOrEqual(260);
    expect(ALL_CLIP_IDS.fr.length).toBeGreaterThanOrEqual(100);
    expect(ALL_CLIP_IDS.fr.length).toBeLessThanOrEqual(130);
  });
});
