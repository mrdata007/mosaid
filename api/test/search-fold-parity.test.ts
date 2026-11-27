// W3-C review: the web's copy of the search rules (contract/src/search-fold.ts, used by the fixture servers and the
// test transport) and the database's (0721 app.search_fold / app.search_words / app.phone_digits) give the same
// answer over the same table: every character from U+0020 to U+024F (Basic Latin, Latin-1, Latin Extended-A and B),
// Arabic letters and digits, and mixed phrases; phone numbers written every way.
import { phoneDigits, searchFold, searchWords } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.db.close();
});

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => String.fromCodePoint(from + i));
const CHARS = [...range(0x20, 0x7e), ...range(0xa0, 0x24f), ...range(0x621, 0x64a), ...range(0x660, 0x669), '’', '‘', '«', '»', '€', '×'];
const PHRASES = [
  'Établissements Œuvre & Fils',
  'Tige filetée M8 — boîte de 200',
  'ŁÓDŹ Šibenik Ğazi Śląsk Őrs Ĳsselmeer Þórr ŉ',
  "l’Atelier d‘Art",
  'مسمار ملولب 10 مم',
  '  deux   espaces  ',
  'Straße ÆØÅ',
];

async function sql<T>(text: string, params: unknown[]): Promise<T[]> {
  return t.asAdmin((q) => q<T>(text, params));
}

describe('search_fold parity (contract <-> 0721)', () => {
  it('every character of the table folds the same way', async () => {
    const rows = await sql<{ c: string; f: string }>(`SELECT c, app.search_fold(c) AS f FROM unnest($1::text[]) AS c`, [CHARS]);
    expect(rows).toHaveLength(CHARS.length);
    const diff = rows.filter((r) => r.f !== searchFold(r.c)).map((r) => `${r.c} U+${r.c.codePointAt(0)!.toString(16)}: sql ${r.f} / ts ${searchFold(r.c)}`);
    expect(diff).toEqual([]);
  });

  it('Latin-1 and Latin Extended-A letters with a mark all lose it (none left as typed)', async () => {
    const marked = range(0xc0, 0x17f).filter((c) => c.normalize('NFD').length > 1 && /[A-Za-z]/.test(c.normalize('NFD')[0]!));
    expect(marked.length).toBeGreaterThan(150);
    for (const c of marked) expect(searchFold(c), c).toMatch(/^[a-z]+$/);
    for (const c of ['Đ', 'Ł', 'Ø', 'Ħ', 'Ŧ', 'ı', 'ß', 'Œ', 'Æ', 'Þ']) expect(searchFold(c), c).toMatch(/^[a-z]+$/);
  });

  it('phrases fold and split in words the same way', async () => {
    const rows = await sql<{ p: string; f: string; w: string[] }>(`SELECT p, app.search_fold(p) AS f, app.search_words(p) AS w FROM unnest($1::text[]) AS p`, [PHRASES]);
    for (const r of rows) {
      expect(r.f, r.p).toBe(searchFold(r.p));
      expect([...r.w].sort(), r.p).toEqual([...searchWords(r.p)].sort());
    }
    expect(searchFold('ŁÓDŹ Šibenik Ğazi Śląsk Őrs')).toBe('lodz sibenik gazi slask ors');
  });
});

describe('phone_digits parity (contract <-> 0721)', () => {
  const PHONES: [string, string][] = [
    ['+212600000088', '600000088'],
    ['+212 (0)6 00 00 00 88', '600000088'],
    ['+212 0600000088', '600000088'],
    ['00212 6 00-00-00-88', '600000088'],
    ['0600000088', '600000088'],
    ['06.00.00.00.88', '600000088'],
    ['212 522 11 22 33', '522112233'],
    ['0522 11 22 33', '522112233'],
    ['', ''],
  ];
  it('the national part, whatever the writing, in SQL and in TypeScript', async () => {
    const rows = await sql<{ p: string; d: string }>(`SELECT p, app.phone_digits(p) AS d FROM unnest($1::text[]) AS p`, [PHONES.map(([p]) => p)]);
    for (const [p, want] of PHONES) {
      expect(phoneDigits(p), p).toBe(want);
      expect(rows.find((r) => r.p === p)!.d, p).toBe(want);
    }
  });
});
