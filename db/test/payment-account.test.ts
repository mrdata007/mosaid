// 1351: the platform payment account (one bank account, the same for every client). The table refuses a
// bad RIB key (the SQL rule agrees with contract/src/rib.ts), and no app role can read or write it directly.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.db.close();
});

const ok = async (rib: string) => (await t.asAdmin((q) => q<{ v: boolean }>(`SELECT app._rib_key_ok($1) AS v`, [rib])))[0]!.v;

describe('app._rib_key_ok', () => {
  it('accepts the published Moroccan example and refuses wrong keys, digits, lengths', async () => {
    expect(await ok('011519000001205000534921')).toBe(true);
    expect(await ok('011519000001205000534922')).toBe(false);
    expect(await ok('011519000001205001534921')).toBe(false);
    expect(await ok('11519000001205000534921')).toBe(false);
    expect(await ok('01151900000120500053492x')).toBe(false);
  });

  it('agrees with the formula 97 - ((first 22 digits * 100) mod 97) for many numbers', async () => {
    for (let i = 0; i < 60; i++) {
      const body = String(1_000_000_000_000_000_000_000n + BigInt(i) * 104_729_777_001n).slice(0, 22);
      const key = String(97n - ((BigInt(body) * 100n) % 97n)).padStart(2, '0');
      expect(await ok(body + key), body).toBe(true);
    }
  });
});

describe('app.platform_payment_account', () => {
  it('starts with the default holder and no RIB; the table refuses a bad key; the default holder is RISMA Technologies SASU', async () => {
    const rows = await t.asAdmin((q) => q<{ rib: string | null; account_holder: string }>(`SELECT rib, account_holder FROM app.platform_payment_account`));
    expect(rows).toEqual([{ rib: null, account_holder: 'RISMA Technologies SASU' }]);
    await expect(t.asAdmin((q) => q(`UPDATE app.platform_payment_account SET rib = '011519000001205000534922'`))).rejects.toThrow();
    await t.asAdmin((q) => q(`UPDATE app.platform_payment_account SET rib = '011519000001205000534921'`));
    await t.asAdmin((q) => q(`UPDATE app.platform_payment_account SET rib = NULL`));
  });

  it('no app role can touch the table; the old per-company table and functions are gone', async () => {
    const r = await t.asAdmin((q) =>
      q<{ who: string; sel: boolean; ins: boolean; upd: boolean }>(
        `SELECT w.who, has_table_privilege(w.who, 'app.platform_payment_account', 'SELECT') AS sel,
                has_table_privilege(w.who, 'app.platform_payment_account', 'INSERT') AS ins,
                has_table_privilege(w.who, 'app.platform_payment_account', 'UPDATE') AS upd
           FROM (VALUES ('app_user'), ('app_auth'), ('app_staff'), ('app_mailer')) w(who)`,
      ),
    );
    expect(r.filter((x) => x.sel || x.ins || x.upd)).toEqual([]);
    const gone = await t.asAdmin((q) =>
      q<{ n: number }>(
        `SELECT (SELECT count(*) FROM pg_class WHERE relname = 'subscription_transfer_settings')
              + (SELECT count(*) FROM pg_proc WHERE proname IN ('subscription_transfer_rib', 'set_subscription_rib_once')) AS n`,
      ),
    );
    expect(Number(gone[0]!.n)).toBe(0);
  });
});
