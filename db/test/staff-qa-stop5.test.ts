// REVIEW STOP 5 proof tests (independent reviewer): 0209 onboarding. Invented data only.
// A test named "FINDING ..." asserts the SAFE behaviour and FAILS today: it proves a bug.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
const hex = (n: number) => randomBytes(n).toString('hex');
const pwHash = () => `argon2id$19456$2$1$${hex(16)}$${hex(32)}`;
const REASON = 'bon de commande signé, propriétaire rappelé';
let phoneSeq = 62_000_000;
const phone = () => `+2126${String(phoneSeq++).padStart(8, '0')}`;

const asStaff = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_staff');
    return fn(q);
  });
const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return String((e as Error).message);
  }
};

let adm = '';
beforeAll(async () => {
  t = await createTestDb();
  const r = await t.db.query<{ id: string }>('SELECT staff.create_staff($1, $2, $3, $4, $5) AS id', ['q5@mosaid.test', 'Q5', 'admin', `scrypt$1024$8$1$${hex(32)}`, hex(16)]);
  await t.db.query('UPDATE staff.staff_users SET pw_temporary = false WHERE id = $1', [r[0]!.id]);
  adm = createHash('sha256').update(randomBytes(32)).digest('hex');
  await asStaff(async (q) => {
    await q('SELECT state FROM staff.begin_login($1, $2)', ['q5@mosaid.test', '10.0.0.9']);
    return q('SELECT * FROM staff.finish_login($1, true, $2, $3)', ['q5@mosaid.test', adm, '10.0.0.9']);
  });
});
afterAll(async () => {
  await t.db.close();
});

const create = (o: { name?: string; reason?: string; hash?: string; owner?: object; admin?: object } = {}) =>
  asStaff((q) =>
    q<{ r: Record<string, unknown> }>('SELECT staff.create_company_once($1, $2, $3, $4, $5, $6, 7, NULL, $7) AS r', [
      adm,
      randomUUID(),
      o.name ?? 'Atelier Proof',
      JSON.stringify(o.owner ?? { name: 'Karim Proprio', phone: phone() }),
      JSON.stringify(o.admin ?? { name: 'Sara Employée', phone: phone() }),
      o.hash ?? pwHash(),
      o.reason ?? REASON,
    ]),
  ).then((r) => r[0]!.r);

describe('the hash and the phones leave no trace outside auth.credentials', () => {
  it('after a create, a replay and a new sheet: the hash text is in no table but auth.credentials; the owner phone is in no staff table', async () => {
    const hash = pwHash();
    const ownerPhone = phone();
    const ev = randomUUID();
    const args = (h: string) => [adm, ev, 'Atelier Balayage', JSON.stringify({ name: 'Karim Proprio', phone: ownerPhone }), JSON.stringify({ name: 'Sara Employée', phone: phone() }), h, 7, null, REASON];
    const adminPhone = phone();
    const a = [adm, ev, 'Atelier Balayage', JSON.stringify({ name: 'Karim Proprio', phone: ownerPhone }), JSON.stringify({ name: 'Sara Employée', phone: adminPhone }), hash, 7, null, REASON];
    const r1 = (await asStaff((q) => q<{ r: Record<string, unknown> }>('SELECT staff.create_company_once($1,$2,$3,$4,$5,$6,$7,$8,$9) AS r', a)))[0]!.r;
    const hash2 = pwHash();
    const r2 = (await asStaff((q) => q<{ r: Record<string, unknown> }>('SELECT staff.create_company_once($1,$2,$3,$4,$5,$6,$7,$8,$9) AS r', [...a.slice(0, 5), hash2, ...a.slice(6)])))[0]!.r;
    void args;
    expect(r2.replay).toBe(true);
    expect(JSON.stringify(r2)).not.toContain(adminPhone);
    // a new sheet for the owner seat
    const hash3 = pwHash();
    await asStaff((q) => q('SELECT staff.issue_sheet_once($1,$2,$3,$4,$5,7,$6)', [adm, randomUUID(), r1.companyId, r1.ownerUserId, hash3, REASON]));
    const tables = await t.db.query<{ s: string; n: string }>(
      `SELECT schemaname AS s, tablename AS n FROM pg_tables WHERE schemaname IN ('staff','public','auth','app') ORDER BY 1, 2`,
    );
    const leaks: string[] = [];
    for (const x of tables) {
      const full = `${x.s}.${x.n}`;
      for (const [label, needle] of [['hash1', hash], ['hash2', hash2], ['hash3', hash3]] as const) {
        const c = await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${full} z WHERE z::text LIKE $1`, [`%${needle}%`]);
        if (c[0]!.n > 0 && !(full === 'auth.credentials' && label !== 'hash2')) leaks.push(`${label} in ${full}`);
      }
      if (x.s === 'staff') {
        const c = await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${full} z WHERE z::text LIKE $1 OR z::text LIKE $2`, [`%${ownerPhone}%`, `%${adminPhone}%`]);
        if (c[0]!.n > 0) leaks.push(`phone in ${full}`);
      }
    }
    expect(leaks).toEqual([]);
    // hash2 (the retry's) was never used
  });
});

describe('the wall: app_staff reaches the credential functions only through the staff wrappers', () => {
  it('no direct EXECUTE on app.admin_* / app._issue_credentials / auth._pw_hash_ok; the PUBLIC default is gone', async () => {
    const rows = await t.db.query<{ fn: string; staff: boolean; usr: boolean }>(
      `SELECT p.oid::regprocedure::text AS fn, has_function_privilege('app_staff', p.oid, 'EXECUTE') AS staff, has_function_privilege('app_user', p.oid, 'EXECUTE') AS usr
         FROM pg_proc p WHERE (p.pronamespace = 'app'::regnamespace AND (p.proname LIKE 'admin\\_%' OR p.proname IN ('_issue_credentials','_seat_activated','issue_credentials')))
            OR (p.pronamespace = 'auth'::regnamespace AND p.proname IN ('_pw_hash_ok'))`,
    );
    expect(rows.length).toBeGreaterThan(3);
    for (const r of rows) expect({ fn: r.fn, staff: r.staff }).toEqual({ fn: r.fn, staff: false });
    for (const r of rows.filter((x) => x.fn.includes('admin_'))) expect({ fn: r.fn, usr: r.usr }).toEqual({ fn: r.fn, usr: false });
  });
});

describe('a person who belongs to two companies', () => {
  it('the database refuses with other_company (an unmapped code in api/src/admin/tx.ts: see the API finding)', async () => {
    const a = await create();
    const b = await create();
    // the admin seat of company A also becomes a member of company B (invented: any import / merge could do it)
    const role = await t.db.query<{ id: string }>('SELECT id::text AS id FROM public.company_roles WHERE company_id = $1 AND NOT is_owner LIMIT 1', [b.companyId]);
    await t.db.query('INSERT INTO public.memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [b.companyId, a.adminUserId, role[0]!.id]);
    const msg = await codeOf(asStaff((q) => q('SELECT staff.issue_sheet_once($1,$2,$3,$4,$5,7,$6)', [adm, randomUUID(), a.companyId, a.adminUserId, pwHash(), REASON])));
    expect(msg).toBe('other_company');
  });
});

describe('names and reasons made only of invisible characters', () => {
  it('FINDING: a company name of one zero-width space is refused (it is stored today: an invisible company)', async () => {
    const msg = await codeOf(create({ name: '​' }));
    expect(msg).not.toBe('ok');
  });
  it('FINDING: a person name made of right-to-left override marks is refused (name spoofing in an Arabic / French back office)', async () => {
    const msg = await codeOf(create({ owner: { name: '‮‮‮', phone: phone() } }));
    expect(msg).not.toBe('ok');
  });
  it('FINDING: a reason of ten left-to-right marks (U+200E) is refused (it passes the 10-character rule today)', async () => {
    const msg = await codeOf(create({ reason: '‎'.repeat(10) }));
    expect(msg).not.toBe('ok');
  });
});
