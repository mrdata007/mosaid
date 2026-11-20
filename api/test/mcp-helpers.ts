// Helpers for the AI connector tests (MCP plan M1): a cookie-jar browser on the web app's origin, the
// OAuth dance as Claude / ChatGPT do it (DCR or CIMD, PKCE S256, consent with the PIN, token), and
// JSON-RPC calls on /mcp in both protocol eras, as MCP Inspector sends them. No external network.
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { McpConfig } from '../src/config.js';

export const ORIGIN = 'https://app.test.ma';
export const CLAUDE_CB = 'https://claude.ai/api/mcp/auth_callback';
export const CHATGPT_CB = 'https://chatgpt.com/connector_platform_oauth_redirect';
export const MCP_HOST = 'mcp.test.ma';

export const MCP: McpConfig = {
  issuer: `https://${MCP_HOST}`,
  resource: `https://${MCP_HOST}/mcp`,
  consentUrl: `${ORIGIN}/connecteurs/autoriser`,
  redirectUris: [CLAUDE_CB, CHATGPT_CB, 'https://chatgpt.com/connector/oauth/{id}'],
  cimdHosts: ['claude.ai', 'chatgpt.com'],
  devLoopback: false,
  callsPerMinute: 10_000,
  callsPerDay: 100_000,
  companyCallsPerDay: 100_000,
  draftsPerMinute: 10_000,
  draftsPerDay: 100_000,
  companyDraftsPerMinute: 10_000,
  companyDraftsPerDay: 100_000,
  registerIpMax: 10_000,
};

export const verifier = () => randomBytes(48).toString('base64url');
export const challengeOf = (v: string) => createHash('sha256').update(v, 'ascii').digest('base64url');

interface Res {
  status: number;
  body: Record<string, unknown>;
  headers: Record<string, unknown>;
}

/** A JSON body, or the last `data:` message of an SSE body (the 2025-era transport answers with SSE). */
const json = (raw: string): Record<string, unknown> => {
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    const data = raw
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim());
    try {
      return data.length > 0 ? (JSON.parse(data[data.length - 1]!) as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
};

/** A browser on the web app's origin: keeps the cookies the API sets, sends X-Mosaid-Web + Origin. */
export class Browser {
  jar = new Map<string, string>();
  constructor(readonly app: () => FastifyInstance) {}
  async post(url: string, payload: object = {}, o: { header?: boolean; origin?: string | null; bearer?: string } = {}): Promise<Res> {
    const headers: Record<string, string> = {};
    if (o.header !== false) headers['x-mosaid-web'] = '1';
    const origin = o.origin === undefined ? ORIGIN : o.origin;
    if (origin !== null) headers.origin = origin;
    if (o.bearer) headers.authorization = `Bearer ${o.bearer}`;
    if (this.jar.size > 0) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await this.app().inject({ method: 'POST', url, headers, payload });
    const set = res.headers['set-cookie'];
    for (const raw of set === undefined ? [] : Array.isArray(set) ? set : [set]) {
      const first = String(raw).split(';')[0]!;
      const i = first.indexOf('=');
      if (/Max-Age=0\b/i.test(String(raw))) this.jar.delete(first.slice(0, i));
      else this.jar.set(first.slice(0, i), first.slice(i + 1));
    }
    return { status: res.statusCode, body: json(res.body), headers: res.headers };
  }
}

export async function form(app: FastifyInstance, url: string, fields: Record<string, string>): Promise<Res> {
  const res = await app.inject({
    method: 'POST',
    url,
    headers: { 'content-type': 'application/x-www-form-urlencoded', host: MCP_HOST },
    payload: new URLSearchParams(fields).toString(),
  });
  return { status: res.statusCode, body: json(res.body), headers: res.headers };
}

export async function registerClient(app: FastifyInstance, redirectUris: string[] = [CLAUDE_CB], name = 'Claude'): Promise<Res> {
  const res = await app.inject({
    method: 'POST',
    url: '/oauth/register',
    headers: { host: MCP_HOST },
    payload: { redirect_uris: redirectUris, client_name: name, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] },
  });
  return { status: res.statusCode, body: json(res.body), headers: res.headers };
}

export interface AuthorizeParams {
  client_id: string;
  redirect_uri?: string;
  response_type?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  resource?: string;
  state?: string;
  scope?: string;
}

/** GET /oauth/authorize; returns the status and the Location (parsed). */
export async function authorize(app: FastifyInstance, p: AuthorizeParams): Promise<{ status: number; location: URL | null; body: Record<string, unknown> }> {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries({ response_type: 'code', code_challenge_method: 'S256', resource: MCP.resource, state: 'st-1', ...p })) {
    if (v !== undefined) q.set(k, v);
  }
  const res = await app.inject({ method: 'GET', url: `/oauth/authorize?${q.toString()}`, headers: { host: MCP_HOST } });
  const loc = res.headers.location;
  return { status: res.statusCode, location: typeof loc === 'string' ? new URL(loc) : null, body: json(res.body) };
}

export interface Linked {
  clientId: string;
  access: string;
  refresh: string;
  scope: string;
  verifier: string;
}

/**
 * The whole linking as a person does it: the assistant registers (DCR) and opens /oauth/authorize, the
 * browser (signed in, PIN) reads the consent request, types the PIN again, approves; the assistant
 * swaps the code. `stepUp` makes the PIN fresh first.
 */
export async function link(
  app: FastifyInstance,
  b: Browser,
  o: { pin: string; drafts?: boolean; clientId?: string; redirectUri?: string } ,
): Promise<Linked> {
  const redirectUri = o.redirectUri ?? CLAUDE_CB;
  const clientId = o.clientId ?? String((await registerClient(app, [redirectUri])).body.client_id);
  const v = verifier();
  const a = await authorize(app, { client_id: clientId, redirect_uri: redirectUri, code_challenge: challengeOf(v) });
  if (a.status !== 302 || !a.location) throw new Error(`authorize ${a.status} ${JSON.stringify(a.body)}`);
  const req = a.location.searchParams.get('req')!;
  const shown = await b.post('/v1/connectors/request', { req });
  if (shown.status !== 200) throw new Error(`request ${shown.status} ${JSON.stringify(shown.body)}`);
  const up = await b.post('/v1/auth/step-up', { pin: o.pin });
  if (up.status !== 200) throw new Error(`step-up ${up.status}`);
  const ok = await b.post('/v1/connectors/approve', { req, drafts: o.drafts ?? false });
  if (ok.status !== 200) throw new Error(`approve ${ok.status} ${JSON.stringify(ok.body)}`);
  const back = new URL(String(ok.body.redirectTo));
  const code = back.searchParams.get('code')!;
  const t = await form(app, '/oauth/token', { grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId, code_verifier: v, resource: MCP.resource });
  if (t.status !== 200) throw new Error(`token ${t.status} ${JSON.stringify(t.body)}`);
  return { clientId, access: String(t.body.access_token), refresh: String(t.body.refresh_token), scope: String(t.body.scope), verifier: v };
}

// ---- JSON-RPC on /mcp ---------------------------------------------------------------------------

export const MODERN = '2026-07-28';
export const LEGACY = '2025-06-18';

export interface RpcRes {
  status: number;
  headers: Record<string, unknown>;
  body: Record<string, unknown>;
  raw: string;
}

let rpcId = 1;

export async function mcpPost(app: FastifyInstance, token: string | null, body: unknown, headers: Record<string, string> = {}): Promise<RpcRes> {
  const res = await app.inject({
    method: 'POST',
    url: '/mcp',
    headers: {
      host: MCP_HOST,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    payload: JSON.stringify(body),
  });
  return { status: res.statusCode, headers: res.headers, body: json(res.body), raw: res.body };
}

const modernMeta = () => ({
  'io.modelcontextprotocol/protocolVersion': MODERN,
  'io.modelcontextprotocol/clientInfo': { name: 'inspector-test', version: '1.0.0' },
  'io.modelcontextprotocol/clientCapabilities': {},
});

/** A 2026-07-28 request: the _meta envelope plus the MCP-Protocol-Version / Mcp-Method / Mcp-Name headers. */
export function modern(app: FastifyInstance, token: string | null, method: string, params: Record<string, unknown> = {}, extra: Record<string, string> = {}) {
  const headers: Record<string, string> = { 'mcp-protocol-version': MODERN, 'mcp-method': method, ...extra };
  if (method === 'tools/call' && typeof params.name === 'string' && extra['mcp-name'] === undefined) headers['mcp-name'] = params.name;
  return mcpPost(app, token, { jsonrpc: '2.0', id: rpcId++, method, params: { ...params, _meta: modernMeta() } }, headers);
}

/** A 2025-era request (stateless: initialize is not needed before each call, the version header is). */
export function legacy(app: FastifyInstance, token: string | null, method: string, params: Record<string, unknown> = {}) {
  const headers: Record<string, string> = method === 'initialize' ? {} : { 'mcp-protocol-version': LEGACY };
  return mcpPost(app, token, { jsonrpc: '2.0', id: rpcId++, method, params }, headers);
}

export const initializeParams = { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: 'inspector-test', version: '1.0.0' } };

/** The text of a tools/call result, and whether it is an error. */
export function toolText(r: RpcRes): { text: string; isError: boolean; structured: unknown } {
  const result = r.body.result as { content?: { type: string; text: string }[]; isError?: boolean; structuredContent?: unknown } | undefined;
  return { text: result?.content?.map((c) => c.text).join('\n') ?? '', isError: result?.isError === true, structured: result?.structuredContent };
}
