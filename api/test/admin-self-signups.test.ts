// 1480: HTTP tests for the admin self-sign-up routes (list lecture; block/approve/reject exploitation):
// no session -> 401, role rules as in the db functions, happy paths, refused cases, replay, no seal key.
import { generateKeyPairSync, randomUUID, createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import { poolFor } from './helpers.js';
import { adminApp, call, login, newStaff, type AdminApp } from './admin-helpers.js';

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const REASON = 'ICE document checked by phone';

let t: TestDb;
let pool: DbPool;
let A: AdminApp; // with activation seal
let N: AdminApp; // without activation seal
let lect = '';
let expl = '';
let explNoSeal = '';
let seq = 0;

/** A sign-up row inserted directly: 'pending', or 'to_review' (verified or not). */
async function row(status: 'pending' | 'to_review', verified = false): Promise<string> {
  seq += 1;
  const id = randomUUID();
  await t.db.query(
    `INSERT INTO auth.self_signups (id, company_name, ice, trade, city, owner_name, owner_email, owner_phone, token_hash, expires_at, status, verified_at)
     VALUES ($1, $2, $3, 'btp', 'Rabat', $4, $5, $6, $7, now() + interval '1 day', $8, $9)`,
    [
      id,
      `Route Test ${seq} SARL`,
      `00${String(seq).padStart(13, '7')}`.slice(0, 15),
      `Owner ${seq}`,
      `owner.${seq}@route-test.ma`,
      `+2126${String(30000000 + seq)}`,
      createHash('sha256').update(randomBytes(16)).digest('hex'),
      status,
      verified ? new Date().toISOString() : null,
    ],
  );
  return id;
}
const post = (app: AdminApp, id: string, action: string, cookie?: string, body: object = { clientEventId: randomUUID(), reason: REASON }) =>
  call(app.app, 'POST', `/admin/v1/self-signups/${id}/${action}`, { ...(cookie ? { cookie } : {}), body });

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t, 4);
  A = await adminApp(pool, { activationSeal: keys.publicKey });
  N = await adminApp(pool);
  const l = await newStaff(t, 'ss_lect', 'lecture', { temporary: false });
  const e = await newStaff(t, 'ss_expl', 'exploitation', { temporary: false });
  lect = await login(A.app, t, l);
  expl = await login(A.app, t, e);
  explNoSeal = await login(N.app, t, await newStaff(t, 'ss_expl2', 'exploitation', { temporary: false }));
});
afterAll(async () => {
  await A.app.close();
  await N.app.close();
  await pool.end();
  await t.db.close();
});

describe('GET /admin/v1/self-signups', () => {
  it('401 without a session', async () => {
    const r = await call(A.app, 'GET', '/admin/v1/self-signups');
    expect(r.status).toBe(401);
  });

  it('lecture and exploitation can list, filtered by status; bad filter is 400', async () => {
    const id = await row('pending');
    for (const c of [lect, expl]) {
      const r = await call(A.app, 'GET', '/admin/v1/self-signups?status=pending', { cookie: c });
      expect(r.status).toBe(200);
      const rows = r.body.rows as { id: string; status: string; ownerEmail: string }[];
      expect(rows.some((x) => x.id === id && x.status === 'pending')).toBe(true);
      expect(Number(r.body.total)).toBeGreaterThanOrEqual(1);
    }
    expect((await call(A.app, 'GET', '/admin/v1/self-signups?status=nope', { cookie: lect })).status).toBe(400);
  });

  it('empty list answers total 0', async () => {
    const r = await call(A.app, 'GET', '/admin/v1/self-signups?status=expired', { cookie: lect });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ total: 0, rows: [] });
  });

  it('1590: returns ice: null cleanly for a signup submitted without ICE', async () => {
    seq += 1;
    const id = randomUUID();
    await t.db.query(
      `INSERT INTO auth.self_signups (id, company_name, ice, trade, city, owner_name, owner_email, owner_phone, token_hash, expires_at, status)
       VALUES ($1, $2, NULL, 'services', 'Rabat', $3, $4, $5, $6, now() + interval '1 day', 'pending')`,
      [
        id,
        `No ICE ${seq} SARL`,
        `Owner ${seq}`,
        `noice.${seq}@route-test.ma`,
        `+2126${String(30000000 + seq)}`,
        createHash('sha256').update(randomBytes(16)).digest('hex'),
      ],
    );
    const r = await call(A.app, 'GET', '/admin/v1/self-signups?status=pending', { cookie: lect });
    expect(r.status).toBe(200);
    const rows = r.body.rows as { id: string; ice: string | null }[];
    expect(rows.find((x) => x.id === id)).toMatchObject({ id, ice: null });
  });
});

describe('POST block / reject', () => {
  it('401 without a session', async () => {
    const id = await row('pending');
    expect((await post(A, id, 'block')).status).toBe(401);
    expect((await post(A, id, 'reject')).status).toBe(401);
  });

  it('lecture is refused (403) and nothing changes', async () => {
    const id = await row('pending');
    for (const a of ['block', 'reject', 'approve']) {
      const r = await post(A, id, a, lect);
      expect(r.status).toBe(403);
    }
    const s = await t.db.query<{ status: string }>('SELECT status FROM auth.self_signups WHERE id = $1', [id]);
    expect(s[0]!.status).toBe('pending');
  });

  it('exploitation blocks: happy path, same event replays, bad input / unknown id refused', async () => {
    const id = await row('pending');
    const ev = randomUUID();
    const r1 = await post(A, id, 'block', expl, { clientEventId: ev, reason: REASON });
    expect(r1.status).toBe(200);
    expect(r1.body).toMatchObject({ data: { status: 'blocked' } });
    const r2 = await post(A, id, 'block', expl, { clientEventId: ev, reason: REASON });
    expect(r2.status).toBe(200);
    expect(r2.body).toMatchObject({ data: { status: 'blocked', replay: true } });
    // a second, different event on a blocked row is refused
    expect((await post(A, id, 'block', expl)).status).toBeGreaterThanOrEqual(400);
    expect((await post(A, id, 'block', expl, { reason: REASON })).status).toBe(400);
    expect((await post(A, 'not-a-uuid', 'block', expl)).status).toBe(404);
    expect((await post(A, randomUUID(), 'block', expl)).status).toBeGreaterThanOrEqual(400);
  });

  it('exploitation rejects a to_review sign-up; a verified (company-less) refusal leaves no company', async () => {
    const id = await row('to_review', true);
    const r = await post(A, id, 'reject', expl);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ data: { status: 'rejected' } });
    const s = await t.db.query<{ status: string; company_id: string | null }>('SELECT status, company_id::text FROM auth.self_signups WHERE id = $1', [id]);
    expect(s[0]).toEqual({ status: 'rejected', company_id: null });
    // already rejected: refused
    expect((await post(A, id, 'reject', expl)).status).toBeGreaterThanOrEqual(400);
  });
});

describe('POST approve', () => {
  it('401 without a session', async () => {
    const id = await row('to_review', true);
    expect((await post(A, id, 'approve')).status).toBe(401);
  });

  it('without a seal key: 409 mail_unavailable, nothing changes', async () => {
    const id = await row('to_review', true);
    const r = await post(N, id, 'approve', explNoSeal);
    expect(r.status).toBe(409);
    const s = await t.db.query<{ status: string; company_id: string | null }>('SELECT status, company_id::text FROM auth.self_signups WHERE id = $1', [id]);
    expect(s[0]).toEqual({ status: 'to_review', company_id: null });
  });

  it('happy path: creates the company and queues the activation mail; replay answers the same', async () => {
    const id = await row('to_review', true);
    const ev = randomUUID();
    const r = await post(A, id, 'approve', expl, { clientEventId: ev, reason: REASON });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ data: { status: 'verified' } });
    const s = await t.db.query<{ status: string; company_id: string | null }>('SELECT status, company_id::text FROM auth.self_signups WHERE id = $1', [id]);
    expect(s[0]!.status).toBe('verified');
    expect(s[0]!.company_id).toBeTruthy();
    const out = await t.db.query<{ n: number }>('SELECT count(*)::int AS n FROM auth.activation_outbox');
    expect(out[0]!.n).toBeGreaterThanOrEqual(1);
    // replay with the same event id: the answer is replayed, no second company
    const again = await post(A, id, 'approve', expl, { clientEventId: ev, reason: REASON });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ data: { status: 'verified', replay: true } });
  });

  it('#523: a second decision with a new event answers 409 invalid_state; a known ICE answers 409 already_exists', async () => {
    const id = await row('to_review', true);
    expect((await post(A, id, 'approve', expl)).status).toBe(200);
    for (const action of ['approve', 'reject', 'block']) {
      expect(await post(A, id, action, expl)).toMatchObject({ status: 409, body: { code: 'invalid_state' } });
    }
    const twin = await row('to_review', true);
    await t.db.query('UPDATE auth.self_signups SET owner_email = (SELECT owner_email FROM auth.self_signups WHERE id = $2) WHERE id = $1', [twin, id]);
    expect(await post(A, twin, 'approve', expl)).toMatchObject({ status: 409, body: { code: 'already_exists' } });
  });

  it('refused: unverified to_review, pending, unknown id, bad id', async () => {
    const unverified = await row('to_review', false);
    expect((await post(A, unverified, 'approve', expl)).status).toBeGreaterThanOrEqual(400);
    const pending = await row('pending');
    expect((await post(A, pending, 'approve', expl)).status).toBeGreaterThanOrEqual(400);
    expect((await post(A, randomUUID(), 'approve', expl)).status).toBeGreaterThanOrEqual(400);
    expect((await post(A, 'nope', 'approve', expl)).status).toBe(404);
    const s = await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM auth.self_signups WHERE id = ANY($1::uuid[]) AND company_id IS NULL`, [[unverified, pending]]);
    expect(s[0]!.n).toBe(2);
  });
});
