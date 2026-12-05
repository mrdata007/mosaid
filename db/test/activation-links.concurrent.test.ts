// 1380: twenty browsers redeem the SAME activation link at the same moment: exactly one device is made. PGlite has one
// connection, so this runs only against a real Postgres 16 (CI's postgres16 job, or Docker:
//   TEST_DATABASE_URL=postgres://postgres:dev@localhost:54329/postgres npx vitest run test/activation-links.concurrent.test.ts).
// The link row's FOR UPDATE makes the redeems one after the other: the first wins (used_at), the other nineteen see it used
// ('dead'). Five parallel WRONG numbers on a second link count five tries (counted before compared) and kill it.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

const url = process.env.TEST_DATABASE_URL;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const pwHash = () => `argon2id$19456$2$1$${randomBytes(16).toString('hex')}$${randomBytes(32).toString('hex')}`;

describe.skipIf(!url)('auth.redeem_activation under twenty parallel callers (real Postgres)', () => {
  let t: TestDb;
  let A: SeededCompany;
  const conns: Db[] = [];
  let phoneSeq = 76_000_000;

  async function seat(): Promise<{ userId: string; phone: string; token: string }> {
    const phone = `+2126${String(phoneSeq++).padStart(8, '0')}`;
    const token = randomBytes(32).toString('base64url');
    const u = await t.asAdmin((q) => q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Personne Concurrente') RETURNING id::text AS id`));
    const userId = u[0]!.id;
    await t.asAdmin(async (q) => {
      await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, userId, A.roleIds.worker]);
      await q('INSERT INTO auth.credentials (user_id, phone_e164) VALUES ($1, $2)', [userId, phone]);
      const id = randomUUID();
      await q(
        `INSERT INTO auth.activation_links (id, chain_id, kind, token_hash, company_id, user_id, email, expires_at)
         VALUES ($1, $1, 'first', $2, $3, $4, $5, now() + interval '7 days')`,
        [id, sha(token), A.companyId, userId, `concurrent.${phoneSeq}@exemple.test`],
      );
    });
    return { userId, phone, token };
  }

  const redeem = async (c: Db, token: string, phone: string): Promise<string> => {
    await c.exec('BEGIN');
    try {
      await c.query('SET LOCAL ROLE app_auth');
      const r = await c.query<{ outcome: string }>('SELECT outcome FROM auth.redeem_activation($1, $2, $3, $4)', [sha(token), phone, sha(randomBytes(32).toString('hex')), pwHash()]);
      await c.exec('COMMIT');
      return r[0]!.outcome;
    } catch (e) {
      await c.exec('ROLLBACK');
      throw e;
    }
  };

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'Atelier Activation concurrence');
    for (let i = 0; i < 20; i++) conns.push(await openPg(t.url as string));
  }, 120_000);

  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  it('twenty redeems with the right number: one ok, nineteen dead, one device', async () => {
    const s = await seat();
    const outcomes = await Promise.all(conns.map((c) => redeem(c, s.token, s.phone)));
    expect(outcomes.filter((o) => o === 'ok')).toHaveLength(1);
    expect(outcomes.filter((o) => o === 'dead')).toHaveLength(19);
    const devices = await t.asAdmin((q) => q('SELECT 1 FROM public.enrolled_devices WHERE user_id = $1 AND revoked_at IS NULL', [s.userId]));
    expect(devices).toHaveLength(1);
  });

  it('five parallel wrong numbers count five tries and kill the link; the right number after is dead', async () => {
    const s = await seat();
    const wrong = `+2126${String(phoneSeq++).padStart(8, '0')}`;
    const outcomes = await Promise.all(conns.slice(0, 8).map((c) => redeem(c, s.token, wrong)));
    expect(outcomes.filter((o) => o === 'wrong_phone')).toHaveLength(4);
    expect(outcomes.filter((o) => o === 'dead')).toHaveLength(4);
    const row = await t.asAdmin((q) => q<{ wrong_tries: number; revoked_reason: string | null }>('SELECT wrong_tries, revoked_reason FROM auth.activation_links WHERE token_hash = $1', [sha(s.token)]));
    expect(row[0]).toEqual({ wrong_tries: 5, revoked_reason: 'tries' });
    expect(await redeem(conns[0]!, s.token, s.phone)).toBe('dead');
  });
});
