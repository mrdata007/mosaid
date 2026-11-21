// 0160 (MCP plan M3): auth.connector_begin_draft, the draft tools' begin.
//   - the claim: the first call claims (state go, a pending audit row with draft_key); the identical
//     call while it runs -> busy; once it ended ok (created_id) -> replay with the first created_id;
//     a failed end releases the claim (the identical call claims again); a claim left pending more
//     than 2 minutes is closed 'abandoned' and claimed again;
//   - the event id: the same for the same (connection, tool, fingerprint), across tokens; another
//     fingerprint, tool or connection -> another id; a valid RFC 9562 UUID;
//   - the scope (company "Brouillons autorisés" off, or a read link) -> insufficient_scope, logged;
//   - draft limits per minute / day on top of the general ones; refused calls never count;
//   - ai_tool_calls stays append-only (draft_key frozen; ok needs created_id); grants: app_auth only.
//   - 0223: the company draft cap (every connection); app.create_quote_once (no second quote on retry).
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type SeededCompany } from '../src/seed.js';
import type { Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const RESOURCE = 'https://mcp.test.ma/mcp';
const TOOL = 'creer_devis_brouillon';
const BIG = 1_000_000;

const asAuth = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return fn(q);
  });

interface Conn {
  device: string;
  access: string;
}

/** A live connection of the owner (scopes as given) and one access token (its hash is returned). */
async function connection(scopes: string[]): Promise<Conn> {
  return t.asAdmin(async (q) => {
    const clientId = `mcpc_${randomBytes(8).toString('hex')}`;
    await q(`INSERT INTO auth.oauth_clients (client_id, registration, vendor, client_name, redirect_uris) VALUES ($1, 'dcr', 'claude', 'Claude', ARRAY['https://claude.ai/api/mcp/auth_callback'])`, [clientId]);
    const req = await q<{ id: string }>(
      `INSERT INTO auth.oauth_requests (req_hash, client_id, redirect_uri, code_challenge, scopes, resource, expires_at)
       VALUES ($1, $2, 'https://claude.ai/api/mcp/auth_callback', $3, $4::text[], $5, now() + interval '10 minutes') RETURNING id::text AS id`,
      [sha(randomUUID()), clientId, 'a'.repeat(43), scopes, RESOURCE],
    );
    const code = await q<{ id: string }>(
      `INSERT INTO auth.oauth_codes (code_hash, request_id, client_id, redirect_uri, code_challenge, resource, scopes, company_id, user_id, expires_at, used_at)
       VALUES ($1, $2, $3, 'https://claude.ai/api/mcp/auth_callback', $4, $5, $6::text[], $7, $8, now() + interval '60 seconds', now()) RETURNING id::text AS id`,
      [sha(randomUUID()), req[0]!.id, clientId, 'a'.repeat(43), RESOURCE, scopes, A.companyId, A.userIds.owner],
    );
    const dev = await q<{ id: string }>(
      `INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by, kind) VALUES ($1, 'Claude — owner', $2, $2, 'connector') RETURNING id::text AS id`,
      [A.companyId, A.userIds.owner],
    );
    await q(
      `INSERT INTO auth.connectors (device_id, company_id, user_id, client_id, vendor, scopes, resource, code_id, expires_at)
       VALUES ($1, $2, $3, $4, 'claude', $5::text[], $6, $7, now() + interval '90 days')`,
      [dev[0]!.id, A.companyId, A.userIds.owner, clientId, scopes, RESOURCE, code[0]!.id],
    );
    const access = sha(randomUUID());
    await q(`INSERT INTO auth.connector_tokens (device_id, kind, token_hash, expires_at) VALUES ($1, 'access', $2, now() + interval '30 minutes')`, [dev[0]!.id, access]);
    return { device: dev[0]!.id, access };
  });
}

async function newToken(c: Conn): Promise<Conn> {
  const access = sha(randomUUID());
  await t.asAdmin((q) => q(`INSERT INTO auth.connector_tokens (device_id, kind, token_hash, expires_at) VALUES ($1, 'access', $2, now() + interval '30 minutes')`, [c.device, access]));
  return { device: c.device, access };
}

interface Begin {
  call_id: string | null;
  state: string;
  event_id: string | null;
  created_id: string | null;
}

const begin = async (c: Conn, fp: string, o: { tool?: string; perMin?: number; perDay?: number; draftsMin?: number; draftsDay?: number; companyDraftsMin?: number; companyDraftsDay?: number } = {}): Promise<Begin | undefined> =>
  (
    await asAuth((q) =>
      q<Begin>(
        `SELECT call_id::text AS call_id, state, event_id::text AS event_id, created_id::text AS created_id
           FROM auth.connector_begin_draft($1, $2, '{quotes.create,quotes.get}'::text[], $3, '{}', '127.0.0.1', $4, $5, $6, $7, $8, $9, $10)`,
        [c.access, o.tool ?? TOOL, fp, o.perMin ?? BIG, o.perDay ?? BIG, BIG, o.draftsMin ?? BIG, o.draftsDay ?? BIG, o.companyDraftsMin ?? BIG, o.companyDraftsDay ?? BIG],
      ),
    )
  )[0];

const end = async (c: Conn, callId: string, result: string, createdId: string | null) =>
  (
    await asAuth((q) =>
      q<{ ok: boolean }>(`SELECT auth.connector_end_call($1, $2::bigint, $3, '{quotes.create}'::text[], 1, 10, 5, $4::uuid) AS ok`, [c.access, callId, result, createdId]),
    )
  )[0]!.ok;

const shift = (device: string, interval: string) =>
  t.asAdmin(async (q) => {
    await q(`ALTER TABLE ai_tool_calls DISABLE TRIGGER ai_tool_calls_guard`);
    await q(`UPDATE ai_tool_calls SET at = at - $2::interval WHERE device_id = $1`, [device, interval]);
    await q(`ALTER TABLE ai_tool_calls ENABLE TRIGGER ai_tool_calls_guard`);
  });

const fp = () => sha(randomUUID());

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  await t.asAdmin(async (q) => {
    await q(`INSERT INTO auth.credentials (user_id, pin_hash, pin_salt, pin_set_at) VALUES ($1, 'h', 's', now())
             ON CONFLICT (user_id) DO UPDATE SET pin_hash = 'h', pin_salt = 's', locked_at = NULL`, [A.userIds.owner]);
    await q(`UPDATE companies SET ai_connectors_allowed = true, ai_drafts_allowed = true, ai_vendors = '{claude}' WHERE id = $1`, [A.companyId]);
  });
});

afterAll(async () => {
  await t.db.close();
});

describe('the claim', () => {
  it('go -> busy while running -> ok -> replay with the first created_id; repeats write their own audit rows', async () => {
    const c = await connection(['mosaid.read', 'mosaid.draft']);
    const f = fp();
    const first = await begin(c, f);
    expect(first).toMatchObject({ state: 'go', created_id: null });
    expect(first!.call_id).not.toBeNull();
    expect(await begin(c, f)).toMatchObject({ state: 'busy', event_id: null });
    const made = randomUUID();
    expect(await end(c, first!.call_id!, 'ok', made)).toBe(true);
    const again = await begin(c, f);
    expect(again).toMatchObject({ state: 'replay', created_id: made, event_id: first!.event_id });
    expect(await end(c, again!.call_id!, 'ok', made)).toBe(true);
    expect(await begin(c, f)).toMatchObject({ state: 'replay', created_id: made });
    const rows = await t.asAdmin((q) =>
      q<{ result: string; draft_key: string | null; created_id: string | null }>(
        `SELECT result, draft_key, created_id::text AS created_id FROM ai_tool_calls WHERE device_id = $1 ORDER BY id`,
        [c.device],
      ),
    );
    expect(rows.map((r) => [r.result, r.draft_key === f])).toEqual([
      ['ok', true],
      ['draft_busy', false],
      ['ok', false],
      ['pending', false],
    ]);
  });

  it('a failed end releases the claim: the identical call claims again', async () => {
    const c = await connection(['mosaid.read', 'mosaid.draft']);
    const f = fp();
    const first = await begin(c, f);
    expect(await end(c, first!.call_id!, 'forbidden_role', null)).toBe(true);
    const second = await begin(c, f);
    expect(second).toMatchObject({ state: 'go', created_id: null, event_id: first!.event_id });
  });

  it('a claim pending for more than 2 minutes is closed as abandoned and claimed again; its late end then fails', async () => {
    const c = await connection(['mosaid.read', 'mosaid.draft']);
    const f = fp();
    const first = await begin(c, f);
    await shift(c.device, '3 minutes');
    const second = await begin(c, f);
    expect(second).toMatchObject({ state: 'go' });
    const r = await t.asAdmin((q) => q<{ result: string }>(`SELECT result FROM ai_tool_calls WHERE id = $1`, [first!.call_id]));
    expect(r[0]!.result).toBe('abandoned');
    expect(await end(c, first!.call_id!, 'ok', randomUUID())).toBe(false);
  });

  it('the database refuses two live claims for the same (connection, tool, fingerprint), and ok without created_id', async () => {
    const c = await connection(['mosaid.read', 'mosaid.draft']);
    const f = fp();
    await begin(c, f);
    await expect(
      t.asAdmin((q) =>
        q(
          `INSERT INTO ai_tool_calls (company_id, user_id, device_id, event, tool, result, draft_key) VALUES ($1, $2, $3, 'tool_call', $4, 'pending', $5)`,
          [A.companyId, A.userIds.owner, c.device, TOOL, f],
        ),
      ),
    ).rejects.toThrow(/duplicate key|unique/i);
    const other = await begin(c, fp());
    await expect(end(c, other!.call_id!, 'ok', null)).rejects.toThrow(/check constraint/i);
  });

  it('draft_key is frozen and rows stay append-only', async () => {
    const c = await connection(['mosaid.read', 'mosaid.draft']);
    const b = await begin(c, fp());
    await expect(t.asAdmin((q) => q(`UPDATE ai_tool_calls SET draft_key = $2 WHERE id = $1`, [b!.call_id, fp()]))).rejects.toThrow(/immutable_row/);
    await expect(t.asAdmin((q) => q(`DELETE FROM ai_tool_calls WHERE id = $1`, [b!.call_id]))).rejects.toThrow(/immutable_row/);
  });
});

describe('the event id', () => {
  it('same (connection, tool, fingerprint) -> same uuid across tokens; anything else -> another; version 8, RFC variant', async () => {
    const c = await connection(['mosaid.read', 'mosaid.draft']);
    const f = fp();
    const a = (await begin(c, f))!.event_id!;
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    // Another token of the same connection (rotation): busy (the claim is running) but same id on replay.
    const c2 = await newToken(c);
    const first = await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text AS id FROM ai_tool_calls WHERE device_id = $1 AND draft_key = $2`, [c.device, f]));
    expect(await end(c, first[0]!.id, 'ok', randomUUID())).toBe(true);
    expect((await begin(c2, f))!.event_id).toBe(a);
    expect((await begin(c, fp()))!.event_id).not.toBe(a);
    expect((await begin(c, f, { tool: 'creer_demande_chantier' }))!.event_id).not.toBe(a);
    const other = await connection(['mosaid.read', 'mosaid.draft']);
    expect((await begin(other, f))!.event_id).not.toBe(a);
  });

  it('an unknown tool or a bad fingerprint -> invalid_input; an unknown token -> no row', async () => {
    const c = await connection(['mosaid.read', 'mosaid.draft']);
    await expect(begin(c, fp(), { tool: 'rechercher' })).rejects.toThrow(/invalid_input/);
    await expect(begin(c, 'not-a-hash')).rejects.toThrow(/invalid_input/);
    expect(await begin({ device: c.device, access: sha('nope') }, fp())).toBeUndefined();
  });
});

describe('scope', () => {
  it('a read link, or the company switch off -> insufficient_scope (logged, finished); no claim', async () => {
    const read = await connection(['mosaid.read']);
    expect(await begin(read, fp())).toMatchObject({ state: 'insufficient_scope', event_id: null });
    const c = await connection(['mosaid.read', 'mosaid.draft']);
    await t.asAdmin((q) => q(`UPDATE companies SET ai_drafts_allowed = false WHERE id = $1`, [A.companyId]));
    try {
      expect(await begin(c, fp())).toMatchObject({ state: 'insufficient_scope' });
    } finally {
      await t.asAdmin((q) => q(`UPDATE companies SET ai_drafts_allowed = true WHERE id = $1`, [A.companyId]));
    }
    expect(await begin(c, fp())).toMatchObject({ state: 'go' });
    const rows = await t.asAdmin((q) =>
      q<{ result: string; finished: boolean; draft_key: string | null }>(
        `SELECT result, finished_at IS NOT NULL AS finished, draft_key FROM ai_tool_calls WHERE device_id = $1 ORDER BY id`,
        [read.device],
      ),
    );
    expect(rows).toEqual([{ result: 'insufficient_scope', finished: true, draft_key: null }]);
  });
});

describe('limits', () => {
  it('draft limits per minute and per day trip (refused rows never count) and recover', async () => {
    const c = await connection(['mosaid.read', 'mosaid.draft']);
    expect((await begin(c, fp(), { draftsMin: 2 }))!.state).toBe('go');
    expect((await begin(c, fp(), { draftsMin: 2 }))!.state).toBe('go');
    expect((await begin(c, fp(), { draftsMin: 2 }))!.state).toBe('drafts_limited');
    expect((await begin(c, fp(), { draftsMin: 2 }))!.state).toBe('drafts_limited');
    const refused = await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM ai_tool_calls WHERE device_id = $1 AND result = 'rate_limited'`, [c.device]));
    expect(refused[0]!.n).toBe(1);
    await shift(c.device, '2 minutes');
    expect((await begin(c, fp(), { draftsMin: 2 }))!.state).toBe('go');
    // Per day: the 3 counted calls (2 shifted + 1) -> a 3/day cap refuses the next.
    expect((await begin(c, fp(), { draftsDay: 3 }))!.state).toBe('drafts_limited');
  });

  it('the general limits apply too (a read call counts toward them, not toward the draft limits)', async () => {
    const c = await connection(['mosaid.read', 'mosaid.draft']);
    await asAuth((q) =>
      q(`SELECT * FROM auth.connector_begin_call($1, 'mosaid_contexte', '{me.company}'::text[], $2, '{}', '127.0.0.1', $3, $3, $3)`, [c.access, fp(), BIG]),
    );
    expect((await begin(c, fp(), { perMin: 1 }))!.state).toBe('rate_limited');
    expect((await begin(c, fp(), { perMin: 2, draftsMin: 1 }))!.state).toBe('go');
  });

  it('0223: the company draft cap counts every connection of the company, per minute and per day, and recovers', async () => {
    // Start clean: every earlier row of the company moved out of the day.
    await t.asAdmin(async (q) => {
      await q(`ALTER TABLE ai_tool_calls DISABLE TRIGGER ai_tool_calls_guard`);
      await q(`UPDATE ai_tool_calls SET at = at - interval '2 days' WHERE company_id = $1`, [A.companyId]);
      await q(`ALTER TABLE ai_tool_calls ENABLE TRIGGER ai_tool_calls_guard`);
    });
    const c1 = await connection(['mosaid.read', 'mosaid.draft']);
    const c2 = await connection(['mosaid.read', 'mosaid.draft']);
    expect((await begin(c1, fp(), { companyDraftsMin: 2 }))!.state).toBe('go');
    expect((await begin(c2, fp(), { companyDraftsMin: 2 }))!.state).toBe('go');
    // Each connection is under its own limit; the company is not.
    expect((await begin(c1, fp(), { companyDraftsMin: 2, draftsMin: 10 }))!.state).toBe('drafts_limited');
    expect((await begin(c2, fp(), { companyDraftsMin: 2, draftsMin: 10 }))!.state).toBe('drafts_limited');
    await shift(c1.device, '2 minutes');
    await shift(c2.device, '2 minutes');
    expect((await begin(c2, fp(), { companyDraftsMin: 2 }))!.state).toBe('go');
    // Per day: 3 counted calls today -> a 3/day company cap refuses the next, on either connection.
    expect((await begin(c1, fp(), { companyDraftsDay: 3 }))!.state).toBe('drafts_limited');
  });
});

describe('0223 replay-safe quote', () => {
  it('app.create_quote_once: the same event and request = the same quote; another request on that event -> invalid_event; app_user may run it', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ app_user: boolean; definer: boolean; owner: string }>(`
        SELECT has_function_privilege('app_user', p.oid, 'EXECUTE') AS app_user, p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'app' AND p.proname = 'create_quote_once'`),
    );
    expect(rows).toEqual([{ app_user: true, definer: true, owner: 'app_owner' }]);
    const customer = (await seedPartners(t, A)).customer;
    const ev = randomUUID();
    const lines = JSON.stringify([{ description: 'Pose', qty: 1, unit_price_centimes: 10_000, vat_rate_bp: 2000 }]);
    const make = (l: string) => t.asUser({ userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId }, (q) => q<{ id: string }>(`SELECT app.create_quote_once($1, $2, $3::jsonb, NULL, NULL)::text AS id`, [ev, customer, l]));
    const a = (await make(lines))[0]!.id;
    const b = (await make(lines))[0]!.id;
    expect(b).toBe(a);
    const n = await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM quotes WHERE customer_id = $1`, [customer]));
    expect(n[0]!.n).toBe(1);
    const other = JSON.stringify([{ description: 'Autre', qty: 2, unit_price_centimes: 10_000, vat_rate_bp: 2000 }]);
    await expect(make(other)).rejects.toThrow(/invalid_event/);
    // No event: a plain create each time (the web, unchanged).
    const plain = () => t.asUser({ userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId }, (q) => q<{ id: string }>(`SELECT app.create_quote_once(NULL, $1, $2::jsonb, NULL, NULL)::text AS id`, [customer, lines]));
    expect((await plain())[0]!.id).not.toBe((await plain())[0]!.id);
  });
});

describe('grants', () => {
  it('begin_draft: app_auth only; the event id helper: nobody but its owner', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ sig: string; app_user: boolean; app_auth: boolean; definer: boolean; owner: string }>(`
        SELECT p.oid::regprocedure::text AS sig, has_function_privilege('app_user', p.oid, 'EXECUTE') AS app_user,
               has_function_privilege('app_auth', p.oid, 'EXECUTE') AS app_auth, p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'auth' AND p.proname IN ('connector_begin_draft', '_draft_event_id') ORDER BY p.oid::regprocedure::text COLLATE "C"`),
    );
    expect(rows.map((r) => [r.sig.split('(')[0], r.app_user, r.app_auth, r.owner])).toEqual([
      ['auth._draft_event_id', false, false, 'app_owner'],
      ['auth.connector_begin_draft', false, true, 'app_owner'],
    ]);
    expect(rows.find((r) => r.sig.startsWith('auth.connector_begin_draft'))!.definer).toBe(true);
    await expect(
      t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_user');
        return q(`SELECT * FROM auth.connector_begin_draft('x', $1, '{}', $2, '', null, 1, 1, 1, 1, 1, 1, 1)`, [TOOL, fp()]);
      }),
    ).rejects.toThrow(/permission denied/);
  });
});
