// Visual audit T1 (2026-12-18): a number never breaks inside itself or away from its unit on a narrow screen
// ("500 / 000 DH", "11 / j", "Exonéré (0 / %)"). The texts below carry no-break spaces (U+202F between thousands as in
// formatMoney, U+00A0 before a unit) instead of plain spaces; the trial sentence is short enough for one phone line.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (lang: 'fr' | 'ar', ns: string) => JSON.parse(readFileSync(join(process.cwd(), 'src/i18n', lang, `${ns}.json`), 'utf8')) as Record<string, unknown>;

const at = (obj: Record<string, unknown>, path: string): string => {
  const v = path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], obj);
  if (typeof v !== 'string') throw new Error(`${path} is not a text`);
  return v;
};

/** Plain (breakable) spaces inside a number group or between a number and its unit. */
function breakableNumberSpaces(text: string): string[] {
  const units = '(?:DH|درهم|%|j|jours?|M|ي|نصف|مليون|ملايين|½)(?![\\p{L}])';
  const re = new RegExp(`\\d (?=\\d{3}(?!\\d))|(?:\\d|\\}\\}) (?=${units})|½ (?=j)`, 'gu');
  return [...text.matchAll(re)].map((m) => text.slice(Math.max(0, m.index - 6), m.index + 6));
}

const KEYS: [ns: string, keys: string[]][] = [
  ['marches', ['analyse.band.b0', 'analyse.band.b1', 'analyse.band.b2', 'analyse.band.b3', 'analyse.band.b4']],
  ['pointage', ['month.siteDays', 'month.siteDaysHalf']],
  ['plan', ['trial.days_other']],
];

describe('numbers stay whole on a line (visual audit T1: C01, D14, A1)', () => {
  it('finds the breakable spaces it is meant to find', () => {
    expect(breakableNumberSpaces('moins de 500 000 DH')).toHaveLength(2);
    expect(breakableNumberSpaces('{{name}} : {{days}} j')).toHaveLength(1);
    expect(breakableNumberSpaces('moins de 500 000 DH')).toEqual([]);
  });

  for (const lang of ['fr', 'ar'] as const) {
    for (const [ns, keys] of KEYS) {
      for (const key of keys) {
        it(`${lang} ${ns}:${key} has no breakable space inside a number or before its unit`, () => {
          const json = read(lang, ns);
          // the band keys sit under the analysis section of the marches file
          const path = ns === 'marches' ? findPath(json, key) : key;
          expect(breakableNumberSpaces(at(json, path))).toEqual([]);
        });
      }
    }
  }

  it('the French trial sentence fits one phone line: no longer than the Arabic one is wide (A1)', () => {
    const fr = at(read('fr', 'plan'), 'trial.days_other').replace('{{count}}', '12');
    // "Essai gratuit : il vous reste 12 j…" was cut at 375 px after 34 characters with the offers link beside it
    expect(fr.length).toBeLessThanOrEqual(32);
  });
});

/** The dotted path of `key`'s last two parts anywhere in the file ("analyse.band.b0" -> "<section>.band.b0"). */
function findPath(obj: Record<string, unknown>, key: string): string {
  const tail = key.split('.').slice(-2);
  const walk = (o: unknown, path: string[]): string | null => {
    if (!o || typeof o !== 'object') return null;
    const rec = o as Record<string, unknown>;
    if (tail[0]! in rec && typeof (rec[tail[0]!] as Record<string, unknown>)[tail[1]!] === 'string') return [...path, ...tail].join('.');
    for (const [k, v] of Object.entries(rec)) {
      const found = walk(v, [...path, k]);
      if (found) return found;
    }
    return null;
  };
  const found = walk(obj, []);
  if (!found) throw new Error(`no ${key}`);
  return found;
}
