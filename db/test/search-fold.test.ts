// 0721 GA-05 / GA-06 (W3-C): accent-free, case-free search helpers used by the list and picker reads.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Grossiste Atlas');
});

afterAll(async () => {
  await t.db.close();
});

const one = async <T>(sql: string, params: unknown[] = []): Promise<T> =>
  (await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) => q<{ v: T }>(sql, params)))[0]!.v;

describe('app.search_fold (0721)', () => {
  it('folds French accents and capitals, keeps Arabic as typed', async () => {
    expect(await one<string>(`SELECT app.search_fold($1) AS v`, ['Tige filetée M8 — ÉTABLISSEMENTS Fès Œuvre'])).toBe('tige filetee m8 — etablissements fes oeuvre');
    expect(await one<string>(`SELECT app.search_fold($1) AS v`, ['Ça coûte l’œil'])).toBe("ca coute l'oeil");
    expect(await one<string>(`SELECT app.search_fold($1) AS v`, ['مسمار ملولب'])).toBe('مسمار ملولب');
    expect(await one<string>(`SELECT app.search_fold(NULL) AS v`)).toBe('');
  });

  it('folds Latin Extended-A too (Š Ł Ğ Ś Ő Ĳ)', async () => {
    expect(await one<string>(`SELECT app.search_fold($1) AS v`, ['ŁÓDŹ Šibenik Ğazi Śląsk Őrs Ĳssel'])).toBe('lodz sibenik gazi slask ors ijssel');
  });

  it('the stored search columns follow the row (0722)', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ code: string; name: string }>(
        `SELECT search_code AS code, search_name AS name FROM items WHERE company_id = $1 ORDER BY code LIMIT 1`,
        [A.companyId],
      ),
    );
    if (rows.length) expect(rows[0]!.code).toBe(rows[0]!.code.toLowerCase());
    const c = await t.asAdmin(async (q) => {
      await q(`INSERT INTO customers (company_id, name, photo_path, created_by, city, phone, ice, legal_name)
               VALUES ($1, 'Établissements Ébène', 'placeholder:web', $2, 'Fès', '+212 (0)6 11 22 33 44', '990000000000001', 'Ébène SARL')`, [A.companyId, A.userIds.owner]);
      await q(`UPDATE customers SET city = 'Meknès' WHERE company_id = $1 AND name = 'Établissements Ébène'`, [A.companyId]);
      return q<{ s: string; p: string }>(`SELECT search_text AS s, phone_key AS p FROM customers WHERE company_id = $1 AND name = 'Établissements Ébène'`, [A.companyId]);
    });
    expect(c).toEqual([{ s: 'etablissements ebene ebene sarl meknes 990000000000001', p: '611223344' }]);
  });

  it('is IMMUTABLE and executable by app_user (an index may use it later)', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ name: string; vol: string; ok: boolean }>(
        `SELECT p.proname AS name, p.provolatile::text AS vol, has_function_privilege('app_user', p.oid, 'EXECUTE') AS ok
           FROM pg_proc p WHERE p.pronamespace = 'app'::regnamespace AND p.proname IN ('search_fold', 'search_match', 'phone_digits')
          ORDER BY p.proname`,
      ),
    );
    expect(rows).toEqual([
      { name: 'phone_digits', vol: 'i', ok: true },
      { name: 'search_fold', vol: 'i', ok: true },
      { name: 'search_match', vol: 'i', ok: true },
    ]);
  });
});

describe('app.search_match (0721)', () => {
  it('every typed word, accents and case ignored, in any order', async () => {
    const m = (hay: string | null, needle: string) => one<boolean>(`SELECT app.search_match($1, $2) AS v`, [hay, needle]);
    expect(await m('Tige filetée M8', 'Tige filetee')).toBe(true);
    expect(await m('Tige filetée M8', 'm8 TIGE')).toBe(true);
    expect(await m('Établissements Atlas', 'Etablissements')).toBe(true);
    expect(await m('Établissements Atlas', 'etab fes')).toBe(false);
    expect(await m('Établissements Atlas', '   ')).toBe(true);
    expect(await m(null, 'atlas')).toBe(false);
    // LIKE characters typed are plain characters
    expect(await m('Remise 10%', '10%')).toBe(true);
    expect(await m('Remise 100', '1_0')).toBe(false);
  });
});

describe('app.phone_digits (0721)', () => {
  it('keeps the national part of a Moroccan number, whatever the writing', async () => {
    const p = (s: string | null) => one<string>(`SELECT app.phone_digits($1) AS v`, [s]);
    expect(await p('+212600000088')).toBe('600000088');
    expect(await p('00212 600 000 088')).toBe('600000088');
    expect(await p('06-00-00-00-88')).toBe('600000088');
    // 212 / 00212 first, then the leading zeros: "+212 (0)6..." and "+212 0600..." too (review PR #71)
    expect(await p('+212 (0)6 00 00 00 88')).toBe('600000088');
    expect(await p('+212 0600000088')).toBe('600000088');
    expect(await p(null)).toBe('');
  });
});
