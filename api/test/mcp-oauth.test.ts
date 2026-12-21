// MCP plan M1, the acceptance list of §5 "M1" (plus the protocol path, as MCP Inspector drives it):
//   metadata + 401 challenge; /oauth/authorize refusals; codes (single use, 60 s, PKCE, client,
//   redirect, replay); refresh (rotation, a retry within 30 s = the same pair, replay kills the family); approval (web session cookie, fresh
//   PIN, connectors.link, company switch, shop account, CSRF guard); tokens never cross routes;
//   a connection dies at the next call after each of its seven causes; stepUp ops -> pin_required;
//   READ ONLY transactions; audit row per call, no audit no answer; rate limits.
// PGlite by default; Postgres 16 with TEST_DATABASE_URL. No external network (CIMD is a fake fetcher).
import { createHash, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isPayrollOp } from '@erp/contract';
import { seedCompany, seedPartners, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { purgeOauth } from '../src/cli/purge-oauth.js';
import { makePinHasher } from '../src/auth/pin.js';
import type { McpConfig } from '../src/config.js';
import type { DbPool } from '../src/db.js';
import { runOp } from '../src/executor.js';
import { connectorSessions } from '../src/mcp/session.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { countingHasher, ownerPhone, PEPPER, post, type Phone } from './auth-helpers.js';
import { poolFor, testConfig } from './helpers.js';
import {
  authorize,
  Browser,
  challengeOf,
  CHATGPT_CB,
  CLAUDE_CB,
  form,
  initializeParams,
  legacy,
  link,
  MCP,
  MCP_HOST,
  mcpPost,
  modern,
  ORIGIN,
  registerClient,
  toolText,
  verifier,
} from './mcp-helpers.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pool: DbPool;
let app: FastifyInstance;
let skewMs = 0;
const logs: string[] = [];
const cimdDocs = new Map<string, unknown>();
const cimdAsked: string[] = [];
const pins = countingHasher(makePinHasher(PEPPER, { cost: 1024 }));

function makeApp(mcp: McpConfig | null = MCP, over: Parameters<typeof buildServer>[0] extends infer D ? Partial<D> : never = {}): FastifyInstance {
  return buildServer({
    db: pool,
    config: testConfig({ logLevel: 'info', pinPepper: PEPPER, mcp }),
    pins,
    now: () => new Date(Date.now() + skewMs),
    logStream: new Writable({
      write(chunk, _e, cb) {
        logs.push(String(chunk));
        cb();
      },
    }),
    cimdFetch: async (url) => {
      cimdAsked.push(url.href);
      return cimdDocs.get(url.href) ?? null;
    },
    ...over,
  });
}

let ownerA: Phone;
let ownerB: Phone;
const OWNER_PIN = '483920';
const VENTES_PIN = '591736';

/** A browser enrolled for `userId` by its owner, signed in. choose = the person has no PIN yet. */
async function signedIn(owner: Phone, userId: string, pin: string, choose: boolean): Promise<Browser> {
  const r = await post(app, '/v1/auth/enrolments', { forUserId: userId, isShop: false, label: 'PC bureau' }, owner.token);
  if (r.status !== 200) throw new Error(`enrolments ${r.status}`);
  const b = new Browser(() => app);
  expect((await b.post('/v1/web/enrol', { code: String(r.body.code) })).status).toBe(200);
  if (choose) expect((await b.post('/v1/web/pin', { pin })).status).toBe(200);
  expect((await b.post('/v1/web/login', { pin })).status).toBe(200);
  return b;
}

const op = async (name: string, token: string, payload: object = {}) => post(app, `/v1/op/${name}`, payload, token);
const setConnectors = async (owner: Phone, on: boolean, vendors: string[] = ['claude', 'chatgpt']) => {
  await post(app, '/v1/auth/step-up', { pin: OWNER_PIN }, owner.token);
  const r = await op('company.set_ai_connectors', owner.token!, on ? { allowed: true, vendors, consentVersion: 'cgu-ia-v1' } : { allowed: false });
  expect(r.status).toBe(200);
};
const grantLink = (roleId: string) =>
  t.asAdmin((q) => q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'connectors.link') ON CONFLICT DO NOTHING`, [A.companyId, roleId]));
const dropLink = (roleId: string) => t.asAdmin((q) => q(`DELETE FROM role_permissions WHERE role_id = $1 AND permission_code = 'connectors.link'`, [roleId]));

const call = (token: string, name: string, args: Record<string, unknown> = {}) => modern(app, token, 'tools/call', { name, arguments: args });
/** #157: the tokens a refresh token rotated into (by kind). */
const childrenOf = async (refresh: string) => {
  const rows = await t.asAdmin((q) =>
    q<{ kind: string; n: number }>(
      `SELECT c.kind, count(*)::int AS n FROM auth.connector_tokens c JOIN auth.connector_tokens p ON c.parent_id = p.id WHERE p.token_hash = $1 GROUP BY c.kind`,
      [sha(refresh)],
    ),
  );
  return { access: rows.find((r) => r.kind === 'access')?.n ?? 0, refresh: rows.find((r) => r.kind === 'refresh')?.n ?? 0 };
};
/** #157: live (unrevoked) tokens of the connection that owns `token`. */
const liveTokens = async (token: string) =>
  (
    await t.asAdmin((q) =>
      q<{ n: number }>(
        `SELECT count(*)::int AS n FROM auth.connector_tokens x WHERE x.revoked_at IS NULL AND x.device_id = (SELECT y.device_id FROM auth.connector_tokens y WHERE y.token_hash = $1)`,
        [sha(token)],
      ),
    )
  )[0]!.n;

let ownerBrowser: Browser;
let ventesBrowser: Browser;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  await seedPartners(t, A);
  pool = poolFor(t, 4);
  app = makeApp();
  await app.ready();
  ownerA = await ownerPhone(t, app, A.companyId, A.userIds.owner, OWNER_PIN);
  ownerB = await ownerPhone(t, app, B.companyId, B.userIds.owner, OWNER_PIN);
  ownerBrowser = await signedIn(ownerA, A.userIds.owner, OWNER_PIN, false);
  ventesBrowser = await signedIn(ownerA, A.userIds.ventes, VENTES_PIN, true);
  await setConnectors(ownerA, true);
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

// ---------------------------------------------------------------------------------------------
describe('discovery', () => {
  it('Protected Resource Metadata and Authorization Server Metadata carry the fields of §2', async () => {
    for (const url of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource']) {
      const r = await app.inject({ method: 'GET', url, headers: { host: MCP_HOST } });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toEqual({
        resource: 'https://mcp.test.ma/mcp',
        authorization_servers: ['https://mcp.test.ma'],
        scopes_supported: ['mosaid.read', 'mosaid.draft'],
        bearer_methods_supported: ['header'],
        resource_name: 'Mosaid',
      });
    }
    const as = (await app.inject({ method: 'GET', url: '/.well-known/oauth-authorization-server', headers: { host: MCP_HOST } })).json() as Record<string, unknown>;
    expect(as).toMatchObject({
      issuer: 'https://mcp.test.ma',
      authorization_endpoint: 'https://mcp.test.ma/oauth/authorize',
      token_endpoint: 'https://mcp.test.ma/oauth/token',
      registration_endpoint: 'https://mcp.test.ma/oauth/register',
      revocation_endpoint: 'https://mcp.test.ma/oauth/revoke',
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      response_types_supported: ['code'],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    });
  });

  it('/mcp without a token -> 401 + WWW-Authenticate Bearer resource_metadata="…", scope="mosaid.read"', async () => {
    for (const body of [{ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }]) {
      const r = await mcpPost(app, null, body);
      expect(r.status).toBe(401);
      const h = String(r.headers['www-authenticate']);
      expect(h).toMatch(/^Bearer /);
      expect(h).toContain('resource_metadata="https://mcp.test.ma/.well-known/oauth-protected-resource/mcp"');
      expect(h).toContain('scope="mosaid.read"');
    }
    const bad = await mcpPost(app, `mcp_at_${'x'.repeat(43)}`, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(bad.status).toBe(401);
    expect(String(bad.headers['www-authenticate'])).toContain('error="invalid_token"');
  });

  it('no MCP_PUBLIC_URL -> no /mcp, /oauth or /.well-known route at all', async () => {
    const off = makeApp(null);
    await off.ready();
    try {
      for (const [method, url] of [
        ['GET', '/.well-known/oauth-authorization-server'],
        ['GET', '/.well-known/oauth-protected-resource/mcp'],
        ['GET', '/oauth/authorize'],
        ['POST', '/oauth/token'],
        ['POST', '/oauth/register'],
        ['POST', '/mcp'],
        ['POST', '/v1/connectors/approve'],
      ] as const) {
        expect([url, (await off.inject({ method, url })).statusCode]).toEqual([url, 404]);
      }
    } finally {
      await off.close();
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe('/oauth/authorize and registration refusals', () => {
  let client = '';
  beforeAll(async () => {
    const r = await registerClient(app, [CLAUDE_CB]);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ redirect_uris: [CLAUDE_CB], token_endpoint_auth_method: 'none', client_name: 'Claude' });
    client = String(r.body.client_id);
    expect(client).toMatch(/^mcpc_[A-Za-z0-9_-]{43}$/);
  });

  it('DCR: a redirect URI off the list (or mixed vendors, or not public) -> 400, nothing stored', async () => {
    for (const uris of [
      ['https://evil.example/cb'],
      ['https://claude.ai/api/mcp/auth_callback/'],
      ['http://localhost:6274/oauth/callback'],
      ['https://chatgpt.com/connector/oauth/a/b'],
      [CLAUDE_CB, CHATGPT_CB],
      [],
    ]) {
      const r = await registerClient(app, uris);
      expect([uris, r.status, r.body.error]).toEqual([uris, 400, 'invalid_redirect_uri']);
    }
    const conf = await app.inject({
      method: 'POST',
      url: '/oauth/register',
      headers: { host: MCP_HOST },
      payload: { redirect_uris: [CLAUDE_CB], token_endpoint_auth_method: 'client_secret_basic' },
    });
    expect(conf.statusCode).toBe(400);
    const ok = await registerClient(app, ['https://chatgpt.com/connector/oauth/abc_123-X'], 'ChatGPT');
    expect(ok.status).toBe(201);
  });

  it('unknown client, redirect URI not exactly registered -> 400 (never a redirect)', async () => {
    const v = verifier();
    const base = { code_challenge: challengeOf(v) };
    expect(await authorize(app, { ...base, client_id: 'mcpc_unknown', redirect_uri: CLAUDE_CB })).toMatchObject({ status: 400, location: null, body: { error: 'invalid_client' } });
    for (const redirect_uri of [`${CLAUDE_CB}/`, `${CLAUDE_CB}?x=1`, CHATGPT_CB, 'https://evil.example/cb', '']) {
      expect([redirect_uri, await authorize(app, { ...base, client_id: client, redirect_uri })]).toMatchObject([redirect_uri, { status: 400, location: null }]);
    }
  });

  it('no PKCE, plain PKCE, bad challenge, wrong resource, bad response_type, unknown scope -> back to the client with error, state and iss', async () => {
    const good = { client_id: client, redirect_uri: CLAUDE_CB, code_challenge: challengeOf(verifier()) };
    const cases: [Record<string, string | undefined>, string][] = [
      [{ code_challenge: undefined }, 'invalid_request'],
      [{ code_challenge_method: 'plain' }, 'invalid_request'],
      [{ code_challenge_method: undefined }, 'invalid_request'],
      [{ code_challenge: 'short' }, 'invalid_request'],
      [{ resource: 'https://mcp.test.ma/mcp/' }, 'invalid_target'],
      [{ resource: 'https://other.example/mcp' }, 'invalid_target'],
      [{ resource: undefined }, 'invalid_target'],
      [{ response_type: 'token' }, 'unsupported_response_type'],
      [{ scope: 'mosaid.read admin' }, 'invalid_scope'],
    ];
    for (const [over, error] of cases) {
      const q: Record<string, string> = {};
      for (const [k, v] of Object.entries({ response_type: 'code', code_challenge_method: 'S256', resource: MCP.resource, state: 'st-1', ...good, ...over })) {
        if (v !== undefined) q[k] = v;
      }
      const r = await app.inject({ method: 'GET', url: `/oauth/authorize?${new URLSearchParams(q).toString()}`, headers: { host: MCP_HOST } });
      expect([over, r.statusCode]).toEqual([over, 302]);
      const loc = new URL(String(r.headers.location));
      expect([over, loc.origin + loc.pathname, loc.searchParams.get('error'), loc.searchParams.get('state'), loc.searchParams.get('iss')]).toEqual([
        over,
        CLAUDE_CB,
        error,
        'st-1',
        'https://mcp.test.ma',
      ]);
    }
    // A repeated parameter -> 400.
    const dup = await app.inject({ method: 'GET', url: `/oauth/authorize?client_id=${client}&client_id=${client}`, headers: { host: MCP_HOST } });
    expect(dup.statusCode).toBe(400);
  });

  it('a good request -> 302 to the consent page with an opaque handle (only its hash is stored)', async () => {
    const r = await authorize(app, { client_id: client, redirect_uri: CLAUDE_CB, code_challenge: challengeOf(verifier()) });
    expect(r.status).toBe(302);
    expect(r.location!.origin + r.location!.pathname).toBe('https://app.test.ma/connecteurs/autoriser');
    const req = r.location!.searchParams.get('req')!;
    expect(req).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const rows = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM auth.oauth_requests WHERE req_hash = $1', [sha(req)]));
    expect(rows[0]!.n).toBe(1);
  });

  it('CIMD: fetched only from an allowed host, document checked (client_id, redirect URIs, vendor of the host)', async () => {
    const good = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
    cimdDocs.set(good, { client_id: good, client_name: 'Claude', redirect_uris: [CLAUDE_CB], token_endpoint_auth_method: 'none' });
    const v = verifier();
    const ok = await authorize(app, { client_id: good, redirect_uri: CLAUDE_CB, code_challenge: challengeOf(v) });
    expect(ok.status).toBe(302);
    expect(cimdAsked).toContain(good);

    const asked = cimdAsked.length;
    for (const id of ['https://evil.example/client.json', 'https://claude.ai.evil.example/c.json', 'http://claude.ai/c.json', 'https://claude.ai:8443/c.json', 'https://claude.ai/c.json#x']) {
      expect([id, (await authorize(app, { client_id: id, redirect_uri: CLAUDE_CB, code_challenge: challengeOf(v) })).status]).toEqual([id, 400]);
    }
    expect(cimdAsked.length).toBe(asked); // never fetched

    const bad = [
      ['https://claude.ai/c1.json', { client_id: 'https://claude.ai/other.json', redirect_uris: [CLAUDE_CB] }],
      ['https://claude.ai/c2.json', { client_id: 'https://claude.ai/c2.json', redirect_uris: ['https://evil.example/cb'] }],
      ['https://claude.ai/c3.json', { client_id: 'https://claude.ai/c3.json', redirect_uris: [CHATGPT_CB] }],
      ['https://chatgpt.com/c4.json', { client_id: 'https://chatgpt.com/c4.json', redirect_uris: [CHATGPT_CB], token_endpoint_auth_method: 'client_secret_post' }],
      // F2: private_key_jwt alone (no `none` offered) stays refused; so does a supported list without `none`
      ['https://chatgpt.com/c5.json', { client_id: 'https://chatgpt.com/c5.json', redirect_uris: [CHATGPT_CB], token_endpoint_auth_method: 'private_key_jwt' }],
      ['https://chatgpt.com/c6.json', { client_id: 'https://chatgpt.com/c6.json', redirect_uris: [CHATGPT_CB], token_endpoint_auth_methods_supported: ['private_key_jwt'] }],
      ['https://chatgpt.com/c7.json', { client_id: 'https://chatgpt.com/c7.json', redirect_uris: [CHATGPT_CB], token_endpoint_auth_methods_supported: 'none' }],
      // F2: ChatGPT's own document on another host, or with a foreign redirect, is still refused
      ['https://claude.ai/c8.json', { client_id: 'https://claude.ai/c8.json', redirect_uris: [CHATGPT_CB], token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'] }],
      ['https://chatgpt.com/c9.json', { client_id: 'https://chatgpt.com/c9.json', redirect_uris: ['https://evil.example/cb'], token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'] }],
    ] as const;
    for (const [id, doc] of bad) {
      cimdDocs.set(id, doc);
      const redirect_uri = doc.redirect_uris[0]!;
      expect([id, (await authorize(app, { client_id: id, redirect_uri, code_challenge: challengeOf(v) })).status]).toEqual([id, 400]);
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe('approval: web session + fresh PIN + connectors.link + company switch', () => {
  let client = '';
  const newRequest = async () => {
    const r = await authorize(app, { client_id: client, redirect_uri: CLAUDE_CB, code_challenge: challengeOf(verifier()) });
    return r.location!.searchParams.get('req')!;
  };
  beforeAll(async () => {
    client = String((await registerClient(app)).body.client_id);
  });

  it('owner: the consent request shows the assistant, company, person; PIN again; then the redirect with code, state, iss', async () => {
    const req = await newRequest();
    const shown = await ownerBrowser.post('/v1/connectors/request', { req });
    expect(shown.status).toBe(200);
    expect(shown.body).toMatchObject({ assistant: 'Claude', vendor: 'claude', clientNameUnverified: 'Claude', companyName: 'Atelier A', roleName: 'owner', scopes: ['mosaid.read'], draftsAllowed: false });
    // Stale PIN (61 minutes, past the 60-minute window) -> pin_required.
    expect((await ownerBrowser.post('/v1/auth/step-up', { pin: OWNER_PIN })).status).toBe(200);
    skewMs = 61 * 60_000;
    try {
      expect(await ownerBrowser.post('/v1/connectors/approve', { req, drafts: false })).toMatchObject({ status: 401, body: { code: 'pin_required' } });
    } finally {
      skewMs = 0;
    }
    // Drafts ticked while the company's drafts switch is off -> drafts_off.
    expect(await ownerBrowser.post('/v1/connectors/approve', { req, drafts: true })).toMatchObject({ status: 409, body: { code: 'drafts_off' } });
    const ok = await ownerBrowser.post('/v1/connectors/approve', { req, drafts: false });
    expect(ok.status).toBe(200);
    const back = new URL(String(ok.body.redirectTo));
    expect(back.origin + back.pathname).toBe(CLAUDE_CB);
    expect(back.searchParams.get('code')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(back.searchParams.get('state')).toBe('st-1');
    expect(back.searchParams.get('iss')).toBe('https://mcp.test.ma');
    // The request is used: a second approval -> 404.
    expect(await ownerBrowser.post('/v1/connectors/approve', { req, drafts: false })).toMatchObject({ status: 404, body: { code: 'not_found' } });
  });

  it('a Bearer session (phone app / assistant) cannot approve; the CSRF guard holds on the routes', async () => {
    const req = await newRequest();
    await post(app, '/v1/auth/step-up', { pin: OWNER_PIN }, ownerA.token);
    expect(await post(app, '/v1/connectors/approve', { req, drafts: false }, ownerA.token)).toEqual({ status: 401, body: { code: 'no_session' } });
    expect(await post(app, '/v1/connectors/request', { req }, ownerA.token)).toEqual({ status: 401, body: { code: 'no_session' } });
    await ownerBrowser.post('/v1/auth/step-up', { pin: OWNER_PIN });
    expect(await ownerBrowser.post('/v1/connectors/approve', { req, drafts: false }, { header: false })).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
    expect(await ownerBrowser.post('/v1/connectors/approve', { req, drafts: false }, { origin: 'https://evil.example' })).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
    expect(await ownerBrowser.post('/v1/connectors/approve', { req, drafts: false }, { origin: null })).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
    // Not signed in at all.
    expect(await new Browser(() => app).post('/v1/connectors/approve', { req, drafts: false })).toMatchObject({ status: 401, body: { code: 'no_session' } });
  });

  it('ventes without connectors.link -> 403; with it (ticked by the CEO) -> ok', async () => {
    const req = await newRequest();
    expect(await ventesBrowser.post('/v1/connectors/request', { req })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    await ventesBrowser.post('/v1/auth/step-up', { pin: VENTES_PIN });
    expect(await ventesBrowser.post('/v1/connectors/approve', { req, drafts: false })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    await grantLink(A.roleIds.ventes);
    try {
      expect((await ventesBrowser.post('/v1/connectors/request', { req })).body).toMatchObject({ roleName: 'Ventes' });
      expect((await ventesBrowser.post('/v1/connectors/approve', { req, drafts: false })).status).toBe(200);
    } finally {
      await dropLink(A.roleIds.ventes);
    }
  });

  it('company switch off, or the vendor not ticked -> 409 connectors_off', async () => {
    const req = await newRequest();
    await setConnectors(ownerA, false);
    try {
      expect(await ownerBrowser.post('/v1/connectors/request', { req })).toMatchObject({ status: 409, body: { code: 'connectors_off' } });
      await setConnectors(ownerA, true, ['chatgpt']);
      expect(await ownerBrowser.post('/v1/connectors/request', { req })).toMatchObject({ status: 409, body: { code: 'connectors_off' } });
    } finally {
      await setConnectors(ownerA, true);
    }
    expect((await ownerBrowser.post('/v1/connectors/request', { req })).status).toBe(200);
  });

  it('a shop account (shop device) and a connector device cannot approve (database)', async () => {
    const req = await newRequest();
    let shopUser = '';
    let shopDevice = '';
    await t.asAdmin(async (q) => {
      shopUser = (await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('shop', true) RETURNING id::text AS id`))[0]!.id;
      // A shop account sits on a draft-only role, which can only hold shop-safe codes (never connectors.link).
      await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, shopUser, A.roleIds.worker]);
      shopDevice = (await q<{ id: string }>(`INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by) VALUES ($1, 's', $2, $2) RETURNING id::text AS id`, [A.companyId, shopUser]))[0]!.id;
      await q(`INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, $2, true)`, [shopDevice, sha(randomUUID())]);
    });
    const connectorDevice = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by, kind) VALUES ($1, 'c', $2, $2, 'connector') RETURNING id::text AS id`, [
          A.companyId,
          A.userIds.owner,
        ]),
      )
    )[0]!.id;
    try {
      for (const who of [
        { userId: shopUser, companyId: A.companyId, deviceId: shopDevice },
        { userId: A.userIds.owner, companyId: A.companyId, deviceId: connectorDevice },
      ]) {
        await expect(t.asUser(who, (q) => q('SELECT * FROM app.connector_approve($1, false, $2)', [sha(req), sha('c')]))).rejects.toThrow(/forbidden_role/);
        await expect(t.asUser(who, (q) => q('SELECT * FROM app.connector_request($1)', [sha(req)]))).rejects.toThrow(/forbidden_role/);
      }
    } finally {
      await t.asAdmin((q) => q('UPDATE memberships SET active = false WHERE user_id = $1', [shopUser]));
    }
    // Deny: any signed-in member on his browser; the assistant gets access_denied.
    const denied = await ventesBrowser.post('/v1/connectors/deny', { req });
    expect(denied.status).toBe(200);
    const back = new URL(String(denied.body.redirectTo));
    expect([back.searchParams.get('error'), back.searchParams.get('state'), back.searchParams.get('iss')]).toEqual(['access_denied', 'st-1', 'https://mcp.test.ma']);
  });
});

// ---------------------------------------------------------------------------------------------
describe('codes and tokens', () => {
  /** Approve a fresh request; returns the code, the verifier and the client. */
  async function approved(clientId?: string, cb: string = CLAUDE_CB) {
    const client = clientId ?? String((await registerClient(app)).body.client_id);
    const v = verifier();
    const r = await authorize(app, { client_id: client, redirect_uri: cb, code_challenge: challengeOf(v) });
    const req = r.location!.searchParams.get('req')!;
    await ownerBrowser.post('/v1/auth/step-up', { pin: OWNER_PIN });
    const ok = await ownerBrowser.post('/v1/connectors/approve', { req, drafts: false });
    expect(ok.status).toBe(200);
    return { client, v, code: new URL(String(ok.body.redirectTo)).searchParams.get('code')! };
  }
  const swap = (x: { client: string; v: string; code: string }, over: Record<string, string> = {}) =>
    form(app, '/oauth/token', { grant_type: 'authorization_code', code: x.code, redirect_uri: CLAUDE_CB, client_id: x.client, code_verifier: x.v, resource: MCP.resource, ...over });

  it('the code works once (form-encoded, no-store); a replay -> invalid_grant AND kills the connection it made', async () => {
    const x = await approved();
    const r = await swap(x);
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.body).toMatchObject({ token_type: 'Bearer', expires_in: expect.any(Number), scope: 'mosaid.read' });
    expect(Number(r.body.expires_in)).toBeGreaterThan(1700);
    expect(Number(r.body.expires_in)).toBeLessThanOrEqual(1800);
    const access = String(r.body.access_token);
    expect(access).toMatch(/^mcp_at_[A-Za-z0-9_-]{43}$/);
    expect(String(r.body.refresh_token)).toMatch(/^mcp_rt_[A-Za-z0-9_-]{43}$/);
    expect((await call(access, 'mosaid_contexte')).status).toBe(200);
    expect(await swap(x)).toMatchObject({ status: 400, body: { error: 'invalid_grant' } });
    expect((await call(access, 'mosaid_contexte')).status).toBe(401);
    const ev = await t.asAdmin((q) => q<{ event: string }>(`SELECT event FROM ai_tool_calls WHERE company_id = $1 AND event = 'replay'`, [A.companyId]));
    expect(ev.length).toBeGreaterThan(0);
  });

  it("F2: ChatGPT's real client document (private_key_jwt preferred, `none` also supported) links as a public client: code -> token -> refresh", async () => {
    const id = 'https://chatgpt.com/oauth/client.json';
    cimdDocs.set(id, {
      client_id: id,
      client_uri: 'https://chatgpt.com/',
      redirect_uris: [CHATGPT_CB],
      token_endpoint_auth_method: 'private_key_jwt',
      token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
      grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:jwt-bearer'],
      response_types: ['code'],
      client_name: 'ChatGPT',
      token_endpoint_auth_signing_alg: 'RS256',
      jwks_uri: 'https://chatgpt.com/oauth/jwks.json',
    });
    const x = await approved(id, CHATGPT_CB);
    const r = await swap(x, { redirect_uri: CHATGPT_CB });
    expect(r.status).toBe(200);
    expect(String(r.body.access_token)).toMatch(/^mcp_at_[A-Za-z0-9_-]{43}$/);
    expect((await call(String(r.body.access_token), 'mosaid_contexte')).status).toBe(200);
    const rt = await form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: String(r.body.refresh_token), client_id: id, resource: MCP.resource });
    expect(rt.status).toBe(200);
    // The consent screen names the vendor from the redirect host, not from the document.
    const stored = await t.asAdmin((q) => q<{ vendor: string }>(`SELECT vendor FROM auth.oauth_clients WHERE client_id = $1`, [id]));
    expect(stored[0]?.vendor).toBe('chatgpt');
  });

  it('F2: a client that sends a signed assertion, a secret or a Basic header is refused at the token endpoint (we offer only `none`); the code is not spent', async () => {
    const id = 'https://chatgpt.com/oauth/client.json';
    const attempts: Record<string, string>[] = [
      { client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: 'eyJhbGciOiJSUzI1NiJ9.eyJpc3MiOiJmb3JnZWQifQ.AAAA' },
      { client_assertion: 'eyJhbGciOiJub25lIn0.eyJpc3MiOiJmb3JnZWQifQ.' },
      { client_secret: 'guess' },
    ];
    for (const extra of attempts) {
      const x = await approved(id, CHATGPT_CB);
      const r = await swap(x, { redirect_uri: CHATGPT_CB, ...extra });
      expect([Object.keys(extra).join(','), r.status, r.body.error]).toEqual([Object.keys(extra).join(','), 401, 'invalid_client']);
      // refused before anything is checked: the code still works afterwards (a forger cannot burn it)
      expect((await swap(x, { redirect_uri: CHATGPT_CB })).status).toBe(200);
    }
    const x = await approved(id, CHATGPT_CB);
    const basic = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded', host: MCP_HOST, authorization: `Basic ${Buffer.from(`${id}:x`).toString('base64')}` },
      payload: new URLSearchParams({ grant_type: 'authorization_code', code: x.code, redirect_uri: CHATGPT_CB, client_id: id, code_verifier: x.v, resource: MCP.resource }).toString(),
    });
    expect(basic.statusCode).toBe(401);
  });

  it('wrong verifier, wrong client, wrong redirect, wrong resource, expired (60 s) -> invalid_grant, and the code is burnt', async () => {
    const other = String((await registerClient(app)).body.client_id);
    const cases: [string, Record<string, string>][] = [
      ['verifier', { code_verifier: verifier() }],
      ['client', { client_id: other }],
      ['redirect', { redirect_uri: CHATGPT_CB }],
      ['resource', { resource: 'https://mcp.test.ma/other' }],
    ];
    for (const [what, over] of cases) {
      const x = await approved();
      const r = await swap(x, over);
      expect([what, r.status, r.body.error]).toEqual([what, 400, what === 'resource' ? 'invalid_target' : 'invalid_grant']);
      if (what !== 'resource') expect([what, (await swap(x)).body.error]).toEqual([what, 'invalid_grant']);
    }
    const x = await approved();
    await t.asAdmin((q) => q(`UPDATE auth.oauth_codes SET expires_at = now() - interval '1 second' WHERE code_hash = $1`, [sha(x.code)]));
    expect((await swap(x)).body.error).toBe('invalid_grant');
    // Unknown client -> 401 invalid_client; unknown grant -> unsupported_grant_type; JSON body -> invalid_request.
    expect((await swap(await approved(), { client_id: 'mcpc_nope' })).status).toBe(401);
    expect((await form(app, '/oauth/token', { grant_type: 'password', client_id: other })).body.error).toBe('unsupported_grant_type');
    const asJson = await app.inject({ method: 'POST', url: '/oauth/token', headers: { host: MCP_HOST }, payload: { grant_type: 'authorization_code' } });
    expect(asJson.statusCode).toBe(400);
  });

  // #157 (0904): this test used to pin the 0098 grace (a replay within 30 s got a SECOND pair and only
  // the first pair was revoked), the very behaviour that let two token chains live in parallel. A retry
  // within 30 s now answers the same pair (one chain); after 30 s it still kills the connection.
  it('refresh: rotation; a retry within 30 s answers the SAME pair (one chain, nothing revoked); after 30 s it kills the connection', async () => {
    const l = await link(app, ownerBrowser, { pin: OWNER_PIN });
    const r1 = await form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: l.refresh, client_id: l.clientId, resource: MCP.resource });
    expect(r1.status).toBe(200);
    const a1 = String(r1.body.access_token);
    expect(r1.body.refresh_token).not.toBe(l.refresh);
    expect(r1.body.refresh_token).toMatch(/^mcp_rt_[A-Za-z0-9_-]{43}$/);
    expect(a1).toMatch(/^mcp_at_[A-Za-z0-9_-]{43}$/);
    expect((await call(a1, 'mosaid_contexte')).status).toBe(200);
    // Lost answer: the same refresh token again within the grace -> the same pair, still valid.
    const r2 = await form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: l.refresh, client_id: l.clientId });
    expect(r2.status).toBe(200);
    expect([r2.body.access_token, r2.body.refresh_token]).toEqual([a1, r1.body.refresh_token]);
    expect(Number(r2.body.expires_in)).toBeLessThanOrEqual(Number(r1.body.expires_in));
    expect((await call(a1, 'mosaid_contexte')).status).toBe(200);
    expect(await childrenOf(l.refresh)).toEqual({ access: 1, refresh: 1 });
    // Wrong client -> invalid_grant (nothing rotated).
    expect((await form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: String(r1.body.refresh_token), client_id: String((await registerClient(app)).body.client_id) })).body).toEqual({
      error: 'invalid_grant',
    });
    // After the grace: replay -> invalid_grant and the whole connection dies.
    await t.asAdmin((q) => q(`UPDATE auth.connector_tokens SET rotated_at = now() - interval '31 seconds' WHERE token_hash = $1`, [sha(l.refresh)]));
    const r3 = await form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: l.refresh, client_id: l.clientId });
    expect(r3).toMatchObject({ status: 400, body: { error: 'invalid_grant' } });
    expect((await call(a1, 'mosaid_contexte')).status).toBe(401);
    expect((await form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: String(r1.body.refresh_token), client_id: l.clientId })).body.error).toBe('invalid_grant');
  });

  it('#157: R0 -> R1 -> R2, then R0 again within 30 s -> invalid_grant and the whole family dies (no second chain)', async () => {
    const l = await link(app, ownerBrowser, { pin: OWNER_PIN });
    const refresh = (rt: string) => form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: rt, client_id: l.clientId });
    const r1 = await refresh(l.refresh);
    expect(r1.status).toBe(200);
    const r2 = await refresh(String(r1.body.refresh_token));
    expect(r2.status).toBe(200);
    const a2 = String(r2.body.access_token);
    expect((await call(a2, 'mosaid_contexte')).status).toBe(200);
    const r3 = await refresh(l.refresh);
    expect(r3).toMatchObject({ status: 400, body: { error: 'invalid_grant' } });
    expect((await call(a2, 'mosaid_contexte')).status).toBe(401);
    expect((await call(String(r1.body.access_token), 'mosaid_contexte')).status).toBe(401);
    expect((await refresh(String(r2.body.refresh_token))).body.error).toBe('invalid_grant');
    expect(await liveTokens(l.access)).toBe(0);
    const dev = await t.asAdmin((q) =>
      q<{ revoked: boolean }>(
        `SELECT d.revoked_at IS NOT NULL AS revoked FROM enrolled_devices d JOIN auth.connector_tokens x ON x.device_id = d.id WHERE x.token_hash = $1`,
        [sha(l.access)],
      ),
    );
    expect(dev[0]?.revoked).toBe(true);
  });

  it('#157: two parallel refreshes with the same token -> one chain only (the same pair), and that chain goes on', async () => {
    const l = await link(app, ownerBrowser, { pin: OWNER_PIN });
    const refresh = (rt: string) => form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: rt, client_id: l.clientId });
    const both = await Promise.all([refresh(l.refresh), refresh(l.refresh)]);
    const ok = both.filter((r) => r.status === 200);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    for (const r of both.filter((x) => x.status !== 200)) expect(r.body.error).toBe('invalid_grant');
    expect(new Set(ok.map((r) => `${String(r.body.access_token)} ${String(r.body.refresh_token)}`)).size).toBe(1);
    expect(await childrenOf(l.refresh)).toEqual({ access: 1, refresh: 1 });
    // Normal refresh still works on the one chain.
    const next = await refresh(String(ok[0]!.body.refresh_token));
    expect(next.status).toBe(200);
    expect((await call(String(next.body.access_token), 'mosaid_contexte')).status).toBe(200);
  });

  it('#157: a second DISTINCT use of a rotated token within 30 s (other new hashes) is a replay: the family dies', async () => {
    const l = await link(app, ownerBrowser, { pin: OWNER_PIN });
    const r1 = await form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: l.refresh, client_id: l.clientId });
    expect(r1.status).toBe(200);
    const hex = () => sha(randomUUID());
    const rows = await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_auth');
      return q('SELECT * FROM auth.oauth_refresh($1, $2, NULL, $3, $4)', [sha(l.refresh), l.clientId, hex(), hex()]);
    });
    expect(rows).toEqual([]);
    expect((await call(String(r1.body.access_token), 'mosaid_contexte')).status).toBe(401);
    expect((await form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: String(r1.body.refresh_token), client_id: l.clientId })).body.error).toBe('invalid_grant');
  });

  it('revoke (RFC 7009): an access token alone; a refresh token ends the connection; unknown -> 200', async () => {
    const l = await link(app, ownerBrowser, { pin: OWNER_PIN });
    expect((await form(app, '/oauth/revoke', { token: l.access, client_id: l.clientId })).status).toBe(200);
    expect((await call(l.access, 'mosaid_contexte')).status).toBe(401);
    const r = await form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: l.refresh, client_id: l.clientId });
    expect(r.status).toBe(200);
    expect((await form(app, '/oauth/revoke', { token: l.refresh, client_id: l.clientId })).status).toBe(200);
    expect((await call(String(r.body.access_token), 'mosaid_contexte')).status).toBe(401);
    expect((await form(app, '/oauth/revoke', { token: `mcp_rt_${'a'.repeat(43)}` })).status).toBe(200);
  });

  it('tokens never cross routes: connector token on /v1/op -> 401; session token on /mcp -> 401; cookies on /mcp ignored', async () => {
    const l = await link(app, ownerBrowser, { pin: OWNER_PIN });
    expect(await op('me.permissions', l.access)).toEqual({ status: 401, body: { code: 'no_session' } });
    expect((await post(app, '/v1/auth/step-up', { pin: OWNER_PIN }, l.access)).status).toBe(401);
    const s = await mcpPost(app, ownerA.token!, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(s.status).toBe(401);
    // The browser's own cookies (and its headers) do not open /mcp.
    const cookie = [...ownerBrowser.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const viaCookie = await mcpPost(app, null, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { cookie, 'x-mosaid-web': '1', origin: ORIGIN });
    expect([401, 403]).toContain(viaCookie.status);
    // With a connector token, a cookie of another person changes nothing: the answer is the connector's.
    const both = await call(l.access, 'mosaid_contexte');
    const withCookie = await mcpPost(app, l.access, { jsonrpc: '2.0', id: 9, method: 'tools/list' }, { cookie });
    expect([both.status, withCookie.status]).toEqual([200, 200]);
    // Nothing secret in the logs.
    const all = logs.join('\n');
    for (const s2 of [l.access, l.refresh, l.verifier, ownerA.token!]) expect(all).not.toContain(s2);
  });

  it('devices.list shows the connection (kind connector, not shop); the browser is kind web', async () => {
    const l = await link(app, ownerBrowser, { pin: OWNER_PIN });
    const devices = (await op('devices.list', ownerA.token!)).body.data as { id: string; kind: string; label: string; isShop: boolean }[];
    const ctxRow = await t.asAdmin((q) => q<{ device_id: string }>('SELECT device_id::text AS device_id FROM auth.connector_tokens WHERE token_hash = $1', [sha(l.access)]));
    const row = devices.find((d) => d.id === ctxRow[0]!.device_id)!;
    expect(row).toMatchObject({ kind: 'connector', isShop: false, label: expect.stringMatching(/^Claude — /) });
    expect(devices.some((d) => d.kind === 'web')).toBe(true);
    expect(devices.some((d) => d.kind === 'phone')).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
describe('a connection dies at the next call after each cause', () => {
  // ventes holds connectors.link here, so the owner can change everything around her.
  beforeAll(async () => {
    await grantLink(A.roleIds.ventes);
  });
  afterAll(async () => {
    await dropLink(A.roleIds.ventes);
  });
  const deviceOf = async (access: string) =>
    (await t.asAdmin((q) => q<{ d: string }>('SELECT device_id::text AS d FROM auth.connector_tokens WHERE token_hash = $1', [sha(access)])))[0]!.d;
  const alive = async (access: string) => (await call(access, 'mosaid_contexte')).status;
  const refreshDead = async (l: { refresh: string; clientId: string }) =>
    (await form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: l.refresh, client_id: l.clientId })).body.error;

  const causes: [string, (deviceId: string) => Promise<void>, () => Promise<void>][] = [
    [
      'devices.revoke',
      async (d) => {
        await post(app, '/v1/auth/step-up', { pin: OWNER_PIN }, ownerA.token);
        expect((await op('devices.revoke', ownerA.token!, { deviceId: d })).status).toBe(200);
      },
      async () => {},
    ],
    [
      'person deactivated',
      () => t.asAdmin((q) => q('UPDATE memberships SET active = false WHERE company_id = $1 AND user_id = $2', [A.companyId, A.userIds.ventes])).then(() => undefined),
      () => t.asAdmin((q) => q('UPDATE memberships SET active = true WHERE company_id = $1 AND user_id = $2', [A.companyId, A.userIds.ventes])).then(() => undefined),
    ],
    [
      'PIN locked',
      () => t.asAdmin((q) => q('UPDATE auth.credentials SET locked_at = now() WHERE user_id = $1', [A.userIds.ventes])).then(() => undefined),
      () => t.asAdmin((q) => q('UPDATE auth.credentials SET locked_at = NULL, failed_count = 0 WHERE user_id = $1', [A.userIds.ventes])).then(() => undefined),
    ],
    ['role loses connectors.link', () => dropLink(A.roleIds.ventes).then(() => undefined), () => grantLink(A.roleIds.ventes).then(() => undefined)],
    ['company switch off', () => setConnectors(ownerA, false), () => setConnectors(ownerA, true)],
    ['vendor unticked', () => setConnectors(ownerA, true, ['chatgpt']), () => setConnectors(ownerA, true)],
    [
      '90 days',
      (d) => t.asAdmin((q) => q(`UPDATE auth.connectors SET expires_at = now() - interval '1 second' WHERE device_id = $1`, [d])).then(() => undefined),
      async () => {},
    ],
  ];

  for (const [name, kill, restore] of causes) {
    it(name, async () => {
      const l = await link(app, ventesBrowser, { pin: VENTES_PIN });
      expect(await alive(l.access)).toBe(200);
      await kill(await deviceOf(l.access));
      try {
        expect(await alive(l.access)).toBe(401);
        expect(await refreshDead(l)).toBe('invalid_grant');
      } finally {
        await restore();
      }
    });
  }

  it('"Mes connexions IA": the person cuts her own connection (no PIN); not someone else\'s', async () => {
    const l = await link(app, ventesBrowser, { pin: VENTES_PIN });
    const d = await deviceOf(l.access);
    const mine = (await ventesBrowser.post('/v1/op/ai_connections.mine', {})).body.data as { deviceId: string }[];
    expect(mine.map((m) => m.deviceId)).toContain(d);
    const lo = await link(app, ownerBrowser, { pin: OWNER_PIN });
    expect(await ventesBrowser.post('/v1/op/ai_connections.revoke_mine', { deviceId: await deviceOf(lo.access) })).toMatchObject({ status: 404 });
    expect((await ventesBrowser.post('/v1/op/ai_connections.revoke_mine', { deviceId: d })).status).toBe(200);
    expect(await alive(l.access)).toBe(401);
    expect(await alive(lo.access)).toBe(200);
  });
});

// ---------------------------------------------------------------------------------------------
describe('the connector session in runOp: five locks', () => {
  let access = '';
  beforeAll(async () => {
    access = (await link(app, ownerBrowser, { pin: OWNER_PIN })).access;
  });

  it('every stepUp op of the registry -> pin_required (pinVerifiedAt is always null), owner included; payroll -> forbidden_role first', async () => {
    const deps = { pool, sessions: connectorSessions(MCP, { readOnly: false }), now: () => new Date() };
    let n = 0;
    const payroll: string[] = [];
    for (const e of REGISTRY.values()) {
      if (!e.op.stepUp) continue;
      n++;
      // C2: a payroll op meets the AI / connector wall before the PIN is even looked at (stricter, intended).
      if (isPayrollOp(e.op.name)) {
        payroll.push(e.op.name);
        // The database wall raises forbidden_role (P0001; the HTTP layer answers 403), never pin_required.
        await expect(runOp(deps, e, access, {}), e.op.name).rejects.toMatchObject({ code: 'P0001', message: 'forbidden_role' });
        continue;
      }
      await expect(runOp(deps, e, access, {}), e.op.name).rejects.toMatchObject({ status: 401, code: 'pin_required' });
    }
    expect(n).toBeGreaterThan(30);
    // The payroll branch must not pass silently: today payroll.rib_set is a payroll step-up op.
    expect(payroll.length).toBeGreaterThan(0);
  });

  it('non-connector-safe ops are refused by the database itself, owner included (tool map bypassed)', async () => {
    const deps = { pool, sessions: connectorSessions(MCP, { readOnly: false }), now: () => new Date() };
    const cases: [string, unknown][] = [
      ['company.set_lock_confirmed_orders', { on: true }],
      ['company.set_prices_include_vat', { on: true }],
      ['units.save', { code: `u-${randomUUID().slice(0, 6)}` }],
      ['customers.create', { name: 'X', legal: {} }],
      ['devices.list', {}],
      ['people.list', {}],
      ['roles.list', {}],
      ['ai_tool_calls.list', { limit: 5, before: null }],
      ['ai_connections.list', {}],
    ];
    for (const [name, input] of cases) {
      const e = REGISTRY.get(name)!;
      const parsed = e.op.input.parse(input);
      // The database raises forbidden_role (P0001), mapped to 403 by the server.
      await expect(runOp(deps, e, access, parsed), name).rejects.toThrow(/^forbidden_role$/);
    }
    // A connector-safe read works and sees the owner's company.
    const me = (await runOp(deps, REGISTRY.get('me.company')!, access, {})) as { name: string; isOwner: boolean };
    expect(me).toMatchObject({ name: 'Atelier A', isOwner: false });
  });

  it('read scope = READ ONLY transaction: a write op that WOULD pass (quotes.create, sales.manage is connector-safe) is refused by PostgreSQL', async () => {
    const e = REGISTRY.get('quotes.create')!;
    const cust = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text AS id FROM customers WHERE company_id = $1 LIMIT 1`, [A.companyId])))[0]!.id;
    const input = e.op.input.parse({ customerId: cust, lines: [{ description: 'x', qty: 1, unitPriceCentimes: 100, vatRateBp: 2000 }] });
    const before = (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM quotes')))[0]!.n;
    const ro = { pool, sessions: connectorSessions(MCP, { readOnly: true }), now: () => new Date() };
    // 25006 read_only_sql_transaction, mapped like the plan gate's.
    await expect(runOp(ro, e, access, input)).rejects.toMatchObject({ code: '25006' });
    expect((await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM quotes')))[0]!.n).toBe(before);
    // The same op without READ ONLY passes the database's permission lock (proof that only lock 3 stopped it).
    const rw = { pool, sessions: connectorSessions(MCP, { readOnly: false }), now: () => new Date() };
    await expect(runOp(rw, e, access, input)).resolves.toBeTruthy();
  });

  it('plan gate: a blocked company -> account_blocked through the tool; read-only -> reads still work', async () => {
    const setEnd = (d: number) => t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + $2::int WHERE id = $1`, [A.companyId, d]));
    await setEnd(-5);
    try {
      expect(toolText(await call(access, 'rechercher', { type: 'clients', texte: 'Client' })).isError).toBe(false);
      await setEnd(-31);
      const r = toolText(await call(access, 'rechercher', { type: 'clients', texte: 'Client' }));
      expect(r).toMatchObject({ isError: true, text: expect.stringContaining('bloqué') });
    } finally {
      await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'active' WHERE id = $1`, [A.companyId]));
    }
  });

  it('another company never shows: B owner links, sees only B', async () => {
    await setConnectors(ownerB, true);
    const bb = await signedIn(ownerB, B.userIds.owner, OWNER_PIN, false);
    const lb = await link(app, bb, { pin: OWNER_PIN });
    const r = toolText(await call(lb.access, 'rechercher', { type: 'clients', texte: 'Client 1' }));
    expect(r.text).toContain('Aucun résultat');
    expect((r.structured as { total: number }).total).toBe(0);
    expect(toolText(await call(lb.access, 'mosaid_contexte')).text).toContain('Atelier B');
  });
});

// ---------------------------------------------------------------------------------------------
describe('security review fixes (M1)', () => {
  it('consent identity = the assistant of the redirect host; a DCR client_name is only a secondary, unverified label', async () => {
    const client = String((await registerClient(app, [CLAUDE_CB], 'Banque Populaire — sécurité')).body.client_id);
    const r = await authorize(app, { client_id: client, redirect_uri: CLAUDE_CB, code_challenge: challengeOf(verifier()) });
    const shown = await ownerBrowser.post('/v1/connectors/request', { req: r.location!.searchParams.get('req')! });
    expect(shown.body).toMatchObject({ assistant: 'Claude', vendor: 'claude', clientNameUnverified: 'Banque Populaire — sécurité' });
    expect(shown.body.clientName).toBeUndefined();
    const g = String((await registerClient(app, ['https://chatgpt.com/connector/oauth/abc'], 'Claude')).body.client_id);
    const r2 = await authorize(app, { client_id: g, redirect_uri: 'https://chatgpt.com/connector/oauth/abc', code_challenge: challengeOf(verifier()) });
    expect((await ownerBrowser.post('/v1/connectors/request', { req: r2.location!.searchParams.get('req')! })).body).toMatchObject({
      assistant: 'ChatGPT',
      vendor: 'chatgpt',
      clientNameUnverified: 'Claude',
    });
  });

  it('a request handle belongs to the first browser that opens it: another browser (even the same owner) -> 404', async () => {
    const client = String((await registerClient(app)).body.client_id);
    const r = await authorize(app, { client_id: client, redirect_uri: CLAUDE_CB, code_challenge: challengeOf(verifier()) });
    const req = r.location!.searchParams.get('req')!;
    expect((await ownerBrowser.post('/v1/connectors/request', { req })).status).toBe(200);
    await post(app, '/v1/auth/step-up', { pin: OWNER_PIN }, ownerA.token);
    const other = await signedIn(ownerA, A.userIds.owner, OWNER_PIN, false);
    expect(await other.post('/v1/connectors/request', { req })).toMatchObject({ status: 404, body: { code: 'not_found' } });
    await other.post('/v1/auth/step-up', { pin: OWNER_PIN });
    expect(await other.post('/v1/connectors/approve', { req, drafts: false })).toMatchObject({ status: 404, body: { code: 'not_found' } });
    expect(await other.post('/v1/connectors/deny', { req })).toMatchObject({ status: 404, body: { code: 'not_found' } });
    await ownerBrowser.post('/v1/auth/step-up', { pin: OWNER_PIN });
    expect((await ownerBrowser.post('/v1/connectors/approve', { req, drafts: false })).status).toBe(200);
  });

  it('"Brouillons autorisés" is re-read at every call: off mid-connection -> the draft scope disappears; on again -> back', async () => {
    const scopesOf = async (access: string) =>
      (await t.asAdmin((q) => q<{ scopes: string[] }>('SELECT scopes FROM auth.connector_context($1)', [sha(access)])))[0]?.scopes;
    const drafts = async (allowed: boolean) => {
      await post(app, '/v1/auth/step-up', { pin: OWNER_PIN }, ownerA.token);
      expect((await op('company.set_ai_drafts', ownerA.token!, { allowed })).status).toBe(200);
    };
    await drafts(true);
    try {
      const l = await link(app, ownerBrowser, { pin: OWNER_PIN, drafts: true });
      expect(l.scope).toBe('mosaid.read mosaid.draft');
      expect(await scopesOf(l.access)).toEqual(['mosaid.read', 'mosaid.draft']);
      await drafts(false);
      expect(await scopesOf(l.access)).toEqual(['mosaid.read']);
      // Reads go on; the refreshed token carries read only too.
      expect((await call(l.access, 'mosaid_contexte')).status).toBe(200);
      const r = await form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: l.refresh, client_id: l.clientId });
      expect(r.body.scope).toBe('mosaid.read');
      await drafts(true);
      expect(await scopesOf(String(r.body.access_token))).toEqual(['mosaid.read', 'mosaid.draft']);
    } finally {
      await drafts(false);
    }
  });

  it('purge-oauth: old requests / codes, dead tokens, unused DCR clients, stale CIMD rows go; live connections and rotated tokens stay', async () => {
    await expect(purgeOauth(t.db, 6)).rejects.toThrow('invalid_input');
    const live = await link(app, ownerBrowser, { pin: OWNER_PIN });
    const r1 = await form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: live.refresh, client_id: live.clientId });
    expect(r1.status).toBe(200);
    const unused = String((await registerClient(app)).body.client_id);
    const stale = String((await registerClient(app)).body.client_id);
    await authorize(app, { client_id: stale, redirect_uri: CLAUDE_CB, code_challenge: challengeOf(verifier()) });
    await t.asAdmin(async (q) => {
      await q(`UPDATE auth.oauth_clients SET created_at = now() - interval '40 days' WHERE client_id = ANY($1)`, [[unused, stale, live.clientId]]);
      await q(`UPDATE auth.oauth_requests SET expires_at = now() - interval '2 days' WHERE client_id = $1`, [stale]);
      await q(`UPDATE auth.connector_tokens SET expires_at = now() - interval '1 second' WHERE token_hash = $1`, [sha(live.access)]);
    });
    const n = await purgeOauth(t.db, 30);
    expect(n.requests).toBeGreaterThanOrEqual(1);
    expect(n.dcr_clients).toBeGreaterThanOrEqual(2);
    expect(n.tokens).toBeGreaterThanOrEqual(1);
    expect(Object.keys(n).sort()).toEqual(['cimd_clients', 'codes', 'dcr_clients', 'requests', 'tokens']);
    const left = await t.asAdmin((q) => q<{ client_id: string }>('SELECT client_id FROM auth.oauth_clients WHERE client_id = ANY($1)', [[unused, stale, live.clientId]]));
    expect(left.map((x) => x.client_id)).toEqual([live.clientId]);
    expect(await t.asAdmin((q) => q('SELECT 1 FROM auth.connector_tokens WHERE token_hash = $1', [sha(live.access)]))).toEqual([]);
    // The live connection still works; its rotated refresh token is kept, so a late replay still kills it.
    expect((await call(String(r1.body.access_token), 'mosaid_contexte')).status).toBe(200);
    await t.asAdmin((q) => q(`UPDATE auth.connector_tokens SET rotated_at = now() - interval '31 seconds' WHERE token_hash = $1`, [sha(live.refresh)]));
    await purgeOauth(t.db, 30);
    expect((await form(app, '/oauth/token', { grant_type: 'refresh_token', refresh_token: live.refresh, client_id: live.clientId })).body.error).toBe('invalid_grant');
    expect((await call(String(r1.body.access_token), 'mosaid_contexte')).status).toBe(401);
  });
});
