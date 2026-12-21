import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';

let db: TestDb;

async function asAuth<T extends object>(text: string, params: unknown[] = []): Promise<T[]> {
  await db.db.exec('BEGIN');
  try {
    await db.db.exec('SET LOCAL ROLE app_auth');
    const rows = await db.db.query<T>(text, params);
    await db.db.exec('COMMIT');
    return rows;
  } catch (e) {
    await db.db.exec('ROLLBACK');
    throw e;
  }
}

beforeAll(async () => {
  db = await createTestDb();
}, 120_000);

afterAll(async () => {
  await db?.db.close();
});

const randHash = () => randomBytes(32).toString('hex');
const SEALED = Buffer.from('a'.repeat(256)).toString('base64');

describe('1590: optional ICE at public self-signup', () => {
  it('accepts NULL/empty ICE, routes to pending, and creates the company on verify', async () => {
    const tokenHash = randHash();
    const [sub] = await asAuth<{ outcome: string; reason: string | null; signup_id: string | null }>(
      `SELECT outcome, reason, signup_id::text
         FROM auth.submit_self_signup_plan($1, $2, 'negoce', 'Casablanca', 'Test Owner', $3, $4, 'fr', true, $5, $6, 20, 200, NULL, NULL, NULL, NULL, 'pro')`,
      [
        'Atlas Sans ICE',
        null,
        'noice@example.test',
        '+212611223344',
        tokenHash,
        'https://mosaid.ma/inscription/#v=' + 'a'.repeat(32),
      ],
    );
    expect(sub?.outcome).toBe('pending');
    expect(sub?.signup_id).toBeTruthy();

    // Stored with ice IS NULL and status = 'pending' (not 'to_review').
    const [row] = await db.asAdmin((q) =>
      q<{ ice: string | null; status: string }>(
        'SELECT ice, status FROM auth.self_signups WHERE id = $1',
        [sub!.signup_id],
      ),
    );
    expect(row).toEqual({ ice: null, status: 'pending' });

    // A second signup with NULL ICE and DIFFERENT email/phone must NOT collide on ice_taken.
    const [sub2] = await asAuth<{ outcome: string; reason: string | null }>(
      `SELECT outcome, reason
         FROM auth.submit_self_signup_plan($1, $2, 'services', 'Rabat', 'Other Owner', $3, $4, 'fr', true, $5, $6, 20, 200, NULL, NULL, NULL, NULL, 'pro')`,
      [
        'Second Sans ICE',
        '',
        'noice2@example.test',
        '+212611223355',
        randHash(),
        'https://mosaid.ma/inscription/#v=' + 'b'.repeat(32),
      ],
    );
    expect(sub2?.outcome).toBe('pending');

    // Verify first NULL-ICE signup succeeds and creates company.
    const [ver] = await asAuth<{ outcome: string; company_id: string | null }>(
      `SELECT outcome, company_id::text
         FROM auth.verify_self_signup($1, $2, $3, 7, 20)`,
      [tokenHash, randHash(), SEALED],
    );
    expect(ver?.outcome).toBe('verified');
    expect(ver?.company_id).toBeTruthy();
  });

  it('still rejects malformed non-empty ICE and routes bad mod-97 ICE to to_review', async () => {
    await expect(
      asAuth(
        `SELECT * FROM auth.submit_self_signup_plan('Bad ICE', '12345', 'negoce', 'Casablanca', 'Bad', 'bad@example.test', '+212611223366', 'fr', true, $1, $2, 20, 200, NULL, NULL, NULL, NULL, 'pro')`,
        [randHash(), 'https://mosaid.ma/inscription/#v=' + 'c'.repeat(32)],
      ),
    ).rejects.toThrow('invalid_input');

    const [badMod] = await asAuth<{ outcome: string; signup_id: string }>(
      `SELECT outcome, signup_id::text
         FROM auth.submit_self_signup_plan('Bad Mod97', '003189472000054', 'negoce', 'Casablanca', 'Mod', 'mod@example.test', '+212611223377', 'fr', true, $1, $2, 20, 200, NULL, NULL, NULL, NULL, 'pro')`,
      [randHash(), 'https://mosaid.ma/inscription/#v=' + 'd'.repeat(32)],
    );
    expect(badMod?.outcome).toBe('pending');
    const [row] = await db.asAdmin((q) =>
      q<{ status: string }>('SELECT status FROM auth.self_signups WHERE id = $1', [badMod!.signup_id]),
    );
    expect(row?.status).toBe('to_review');
  });
});
