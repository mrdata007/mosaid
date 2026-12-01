import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';

let db: TestDb;
const caller = { userId: crypto.randomUUID(), companyId: crypto.randomUUID() };
beforeAll(async () => { db = await createTestDb(); });
afterAll(async () => { await db?.db.close(); });

// Hand-written centimes and words. Union of both lists in §§7.1–7.2.
// Arabic, including the four reviewer choices, is a proposal pending B0 accountant sign-off.
const examples: [number | bigint, string, string][] = [
  [1, 'un centime', 'سنتيم واحد'],
  [2, 'deux centimes', 'سنتيمان'],
  [3, 'trois centimes', 'ثلاثة سنتيمات'],
  [40, 'quarante centimes', 'أربعون سنتيما'],
  [50, 'cinquante centimes', 'خمسون سنتيما'],
  [100, 'un dirham', 'درهم واحد'],
  [101, 'un dirham et un centime', 'درهم واحد وسنتيم واحد'],
  [200, 'deux dirhams', 'درهمان'],
  [300, 'trois dirhams', 'ثلاثة دراهم'],
  [1_100, 'onze dirhams', 'أحد عشر درهما'],
  [1_200, 'douze dirhams', 'اثنا عشر درهما'],
  [2_100, 'vingt et un dirhams', 'واحد وعشرون درهما'],
  [7_171, 'soixante et onze dirhams et soixante et onze centimes', 'واحد وسبعون درهما وواحد وسبعون سنتيما'],
  [8_000, 'quatre-vingts dirhams', 'ثمانون درهما'],
  [8_100, 'quatre-vingt-un dirhams', 'واحد وثمانون درهما'],
  [9_100, 'quatre-vingt-onze dirhams', 'واحد وتسعون درهما'],
  [10_000, 'cent dirhams', 'مائة درهم'],
  [10_100, 'cent un dirhams', 'مائة ودرهم واحد'],
  [20_000, 'deux cents dirhams', 'مائتا درهم'],
  [20_100, 'deux cent un dirhams', 'مائتان ودرهم واحد'],
  [100_000, 'mille dirhams', 'ألف درهم'],
  [123_456, 'mille deux cent trente-quatre dirhams et cinquante-six centimes', 'ألف ومائتان وأربعة وثلاثون درهما وستة وخمسون سنتيما'],
  [200_000, 'deux mille dirhams', 'ألفا درهم'],
  [200_200, 'deux mille deux dirhams', 'ألفان ودرهمان'],
  [300_000, 'trois mille dirhams', 'ثلاثة آلاف درهم'],
  [1_100_000, 'onze mille dirhams', 'أحد عشر ألف درهم'],
  [2_150_000, 'vingt et un mille cinq cents dirhams', 'واحد وعشرون ألفا وخمسمائة درهم'],
  [8_000_000, 'quatre-vingt mille dirhams', 'ثمانون ألف درهم'],
  [10_100_000, 'cent un mille dirhams', 'مائة ألف وألف درهم'],
  [10_200_000, 'cent deux mille dirhams', 'مائة ألف وألفا درهم'],
  [20_000_000, 'deux cent mille dirhams', 'مائتا ألف درهم'],
  [99_999_999, 'neuf cent quatre-vingt-dix-neuf mille neuf cent quatre-vingt-dix-neuf dirhams et quatre-vingt-dix-neuf centimes',
    'تسعمائة وتسعة وتسعون ألفا وتسعمائة وتسعة وتسعون درهما وتسعة وتسعون سنتيما'],
  [100_000_000, 'un million de dirhams', 'مليون درهم'],
  [100_000_100, 'un million un dirhams', 'مليون ودرهم واحد'],
  [123_456_789, 'un million deux cent trente-quatre mille cinq cent soixante-sept dirhams et quatre-vingt-neuf centimes',
    'مليون ومائتان وأربعة وثلاثون ألفا وخمسمائة وسبعة وستون درهما وتسعة وثمانون سنتيما'],
  [200_000_000, 'deux millions de dirhams', 'مليونا درهم'],
  [1_100_000_000, 'onze millions de dirhams', 'أحد عشر مليون درهم'],
  [100_000_000_000, 'un milliard de dirhams', 'مليار درهم'],
  [100_000_000_000_000n, 'mille milliards de dirhams', 'تريليون درهم'],
];

describe('cheque words, before PDF formatting', () => {
  it.each(examples)('%s centimes in French and proposed Arabic', async (centimes, fr, ar) => {
    const actual = await db.asUser(caller, (q) => q(
      `SELECT app.cheque_amount_in_words($1::bigint, 'fr') AS fr, app.cheque_amount_in_words($1::bigint, 'ar') AS ar,
              app.amount_in_words($1::bigint) AS tender, app.amount_in_words_ar($1::bigint) AS proposed`, [String(centimes)]));
    expect(actual).toEqual([{ fr, ar, tender: fr, proposed: ar }]);
  });

  it.each(['fr', 'ar'])('rejects nonpositive, missing and out-of-range cheque amounts in %s', async (lang) => {
    for (const amount of ['0', '-1', null, '100000000000000000']) {
      await expect(db.asUser(caller, (q) => q('SELECT app.cheque_amount_in_words($1::bigint, $2)', [amount, lang])))
        .rejects.toThrow('invalid_amount');
    }
  });

  it('retains the generic zero result, handles NULL in both generic functions and accepts the last centime', async () => {
    const rows = await db.asUser(caller, (q) => q(
      `SELECT app.amount_in_words(0) AS tender, app.amount_in_words_ar(0) AS proposed,
              app.amount_in_words(NULL) AS fr_null, app.amount_in_words_ar(NULL) AS ar_null,
              app.amount_in_words_ar(99999999999999999) LIKE '%تسعة وتسعون سنتيما' AS last_centime`));
    expect(rows).toEqual([{ tender: 'zéro dirham', proposed: 'صفر درهم', fr_null: null, ar_null: null, last_centime: true }]);
  });

  it.each<[number, string]>([
    [80_000, 'ثمانمائة درهم'],
    [200_100, 'ألفان ودرهم واحد'],
    [200_001, 'ألفا درهم وسنتيم واحد'],
    [10_200_000, 'مائة ألف وألفا درهم'],
    [10_150_000, 'مائة ألف وألف وخمسمائة درهم'],
    [1_100_050, 'أحد عشر ألف درهم وخمسون سنتيما'],
    [200_000_100, 'مليونان ودرهم واحد'],
    [200_000_000_000, 'مليارا درهم'],
  ])('spells %i centimes with the reviewed Arabic wording', async (centimes, expected) => {
    const rows = await db.asUser(caller, q => q<{ words: string }>(
      "SELECT app.cheque_amount_in_words($1::bigint, 'ar') AS words", [centimes],
    ));
    expect(rows).toEqual([{ words: expected }]);
  });

  it('rejects an unsupported or missing words language', async () => {
    for (const lang of ['en', null]) {
      await expect(db.asUser(caller, (q) => q('SELECT app.cheque_amount_in_words(100, $1)', [lang])))
        .rejects.toThrow('invalid_language');
    }
  });

  it('gives 10,000 distinct amounts complete, distinct words in each language', async () => {
    // Keep the first 10,000 unique inputs across seven magnitudes. Small centime values recur in the sample.
    const rows = await db.asUser(caller, (q) => q(`
      WITH candidates AS (
        SELECT i, 1 + ('x' || left(md5('cheque-B1-' || i::text), 14))::bit(56)::bigint
                     % (ARRAY[99,9999,999999,99999999,9999999999,99999999999999,99999999999999999]::bigint[])[1 + i % 7] AS c
        FROM generate_series(1, 15000) AS i
      ), amounts AS (
        SELECT c FROM candidates GROUP BY c ORDER BY min(i) LIMIT 10000
      ), words AS MATERIALIZED (
        SELECT app.cheque_amount_in_words(c, 'fr') AS fr, app.cheque_amount_in_words(c, 'ar') AS ar FROM amounts
      )
      SELECT count(*)::int AS total,
             count(DISTINCT fr)::int AS distinct_fr, count(DISTINCT ar)::int AS distinct_ar,
             count(*) FILTER (WHERE fr ~ '^[^[:space:][:digit:]]+( [^[:space:][:digit:]]+)*$'
                                AND ar ~ '^[ء-ي]+( [ء-ي]+)*$')::int AS spelled FROM words`));
    expect(rows).toEqual([{ total: 10_000, distinct_fr: 10_000, distinct_ar: 10_000, spelled: 10_000 }]);
  }, 120_000);
});

describe('Moroccan RIB helpers with invented digit strings', () => {
  it('requires exactly 24 ASCII digits, including leading zeroes', async () => {
    for (const invalid of [null, '', '0'.repeat(23), '0'.repeat(25), '0'.repeat(23) + 'X',
      '0'.repeat(23) + ' ', '0'.repeat(23) + '٠', '0'.repeat(24) + '\n']) {
      expect(await db.asUser(caller, (q) => q('SELECT app.rib_is_24_digits($1) AS valid', [invalid]))).toEqual([{ valid: false }]);
      await expect(db.asUser(caller, (q) => q('SELECT app.rib_key_ok($1)', [invalid]))).rejects.toThrow('invalid_rib');
    }
  });

  it('returns a warning flag for a bad key on a structurally valid RIB', async () => {
    // The first 22 digits times 100 have remainders 0, 3, 6 and 72 modulo 97.
    const keys: [string, string][] = [['0'.repeat(22), '97'], ['0'.repeat(21) + '1', '94'],
      ['0'.repeat(21) + '2', '91'], ['9'.repeat(22), '25']];
    for (const [prefix, key] of keys) {
      const rows = await db.asUser(caller, (q) => q(
        'SELECT app.rib_is_24_digits($1) AS shape, app.rib_key_ok($1) AS matches, app.rib_key_ok($2) AS warning',
        [prefix + key, prefix + '00']));
      expect(rows).toEqual([{ shape: true, matches: true, warning: false }]);
    }
  });
});
