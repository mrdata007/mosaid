// The authorization server (MCP plan §3.1, option A: small, inside api/). Registered only when
// MCP_PUBLIC_URL is set. Authorization code + PKCE S256 only, public clients only, allow-listed
// redirect URIs only (clients.ts). These routes NEVER read cookies: the person signs in on the web
// app's consent page (consent.ts) with the existing enrolled browser + PIN.
//   GET  /.well-known/oauth-protected-resource[/mcp]   RFC 9728
//   GET  /.well-known/oauth-authorization-server       RFC 8414
//   GET  /oauth/authorize    checks, stores the request 10 min, 302 to the consent page (?req=)
//   POST /oauth/token        authorization_code (PKCE) | refresh_token (rotation); form-encoded
//   POST /oauth/register     DCR (RFC 7591), redirect URIs on the list only
//   POST /oauth/revoke       RFC 7009
// Errors: before the client and its redirect URI are known good -> 400 JSON (never a redirect to an
// unchecked URI); after -> 302 back with error, state and iss (RFC 9207).
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { McpConfig } from '../config.js';
import type { DbPool } from '../db.js';
import { checkCimdDocument, cimdUrl, clientName, redirectAllowed, vendorOfRedirects, type CimdFetcher } from './clients.js';
import { authorizationServerMetadata, protectedResourceMetadata } from './metadata.js';
import {
  beginRequest,
  CHALLENGE_RE,
  exchangeCode,
  getClient,
  opaque,
  REFRESH_RE,
  refreshTokens,
  revokeToken,
  saveClient,
  SCOPES,
  VERIFIER_RE,
  type Issued,
  type StoredClient,
} from './store.js';

export interface OAuthDeps {
  pool: DbPool;
  mcp: McpConfig;
  cimdFetch: CimdFetcher;
  ipMax: number;
  /** Server key of the refresh rotation (#157: a retried refresh token gets the same pair). Never logged. */
  rotationKey: string;
}

const CIMD_CACHE_MS = 60 * 60 * 1000;
const DUP = Symbol('duplicate');

type Params = Record<string, string> & { [DUP]?: true };

/** One string per name, or undefined. A repeated or non-string parameter -> null (refused). */
function singleParams(raw: unknown): Params | null {
  if (typeof raw !== 'object' || raw === null) return {};
  const out: Params = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'string') return null;
    out[k] = v;
  }
  if ((raw as Params)[DUP]) return null;
  return out;
}

const noStore = (reply: FastifyReply) => reply.header('cache-control', 'no-store').header('pragma', 'no-cache');

const oauthError = (reply: FastifyReply, status: number, error: string, description?: string) =>
  noStore(reply).code(status).send(description ? { error, error_description: description } : { error });

/** The client behind client_id: stored (DCR or a fresh CIMD), else a CIMD fetched now from an allowed host. */
async function resolveClient(deps: OAuthDeps, clientId: string): Promise<StoredClient | null> {
  if (clientId.length < 1 || clientId.length > 300) return null;
  const stored = await getClient(deps.pool, clientId);
  const url = cimdUrl(deps.mcp, clientId);
  if (stored && (stored.registration === 'dcr' || Date.now() - stored.refreshedAt.getTime() < CIMD_CACHE_MS)) return stored;
  if (!url) return stored?.registration === 'dcr' ? stored : null;
  const doc = checkCimdDocument(deps.mcp, url, await deps.cimdFetch(url));
  if (!doc) return null;
  if (!(await saveClient(deps.pool, clientId, 'cimd', doc.vendor, doc.name, doc.redirectUris))) return null;
  return { registration: 'cimd', vendor: doc.vendor, clientName: doc.name, redirectUris: doc.redirectUris, refreshedAt: new Date() };
}

/** A requested scope string -> the scopes (default read); null = unknown scope. */
function parseScopes(raw: string | undefined): string[] | null {
  if (raw === undefined || raw.trim() === '') return ['mosaid.read'];
  const parts = [...new Set(raw.trim().split(/\s+/))];
  if (parts.some((p) => !(SCOPES as readonly string[]).includes(p))) return null;
  return parts.includes('mosaid.read') ? parts : ['mosaid.read', ...parts];
}

/** redirect_uri + the given parameters (+ iss), keeping any query the URI already has. */
export function withParams(uri: string, params: Record<string, string | null | undefined>): string {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined) u.searchParams.append(k, v);
  return u.toString();
}

function tokenAnswer(reply: FastifyReply, t: Issued) {
  return noStore(reply).send({
    access_token: t.accessToken,
    token_type: 'Bearer',
    expires_in: t.expiresIn,
    refresh_token: t.refreshToken,
    scope: t.scopes.join(' '),
  });
}

/** True when the request carries client credentials of any kind (assertion, secret, Basic header). */
function sendsClientAuth(req: FastifyRequest, b: Params): boolean {
  return b.client_assertion !== undefined || b.client_assertion_type !== undefined || b.client_secret !== undefined || req.headers.authorization !== undefined;
}

export function registerOAuthRoutes(app: FastifyInstance, deps: OAuthDeps): void {
  const { mcp } = deps;
  const perIp = { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } };
  const registerPerIp = { rateLimit: { max: mcp.registerIpMax, timeWindow: 60_000 } };

  // Form bodies for /oauth/token and /oauth/revoke (this scope only). A repeated name is marked and refused.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 8192 }, (_req, body, done) => {
    const out: Params = {};
    for (const [k, v] of new URLSearchParams(String(body))) {
      if (Object.prototype.hasOwnProperty.call(out, k)) out[DUP] = true;
      out[k] = v;
    }
    done(null, out);
  });

  const prm = protectedResourceMetadata(mcp);
  app.get('/.well-known/oauth-protected-resource/mcp', { config: perIp }, async () => prm);
  app.get('/.well-known/oauth-protected-resource', { config: perIp }, async () => prm);
  const asm = authorizationServerMetadata(mcp);
  app.get('/.well-known/oauth-authorization-server', { config: perIp }, async () => asm);

  app.get('/oauth/authorize', { config: perIp }, async (req: FastifyRequest, reply: FastifyReply) => {
    const q = singleParams(req.query);
    if (!q) return oauthError(reply, 400, 'invalid_request', 'repeated parameter');
    const clientId = q.client_id ?? '';
    const client = await resolveClient(deps, clientId);
    if (!client) return oauthError(reply, 400, 'invalid_client');
    const redirectUri = q.redirect_uri ?? '';
    if (!client.redirectUris.includes(redirectUri) || !redirectAllowed(mcp, redirectUri)) return oauthError(reply, 400, 'invalid_request', 'redirect_uri');
    if (client.vendor === 'inspector' && !mcp.devLoopback) return oauthError(reply, 400, 'invalid_client');

    const state = q.state ?? null;
    const back = (error: string) => noStore(reply).redirect(withParams(redirectUri, { error, state, iss: mcp.issuer }), 302);
    if (state !== null && state.length > 500) return back('invalid_request');
    if (q.response_type !== 'code') return back('unsupported_response_type');
    if (q.code_challenge_method !== 'S256' || !CHALLENGE_RE.test(q.code_challenge ?? '')) return back('invalid_request');
    if (q.resource !== mcp.resource) return back('invalid_target');
    const scopes = parseScopes(q.scope);
    if (!scopes) return back('invalid_scope');

    const handle = opaque();
    const ok = await beginRequest(deps.pool, {
      reqHandle: handle,
      clientId,
      redirectUri,
      challenge: q.code_challenge!,
      state,
      scopes,
      resource: mcp.resource,
    });
    if (!ok) return oauthError(reply, 400, 'invalid_request');
    return noStore(reply).redirect(withParams(mcp.consentUrl, { req: handle }), 302);
  });

  app.post('/oauth/token', { config: perIp }, async (req: FastifyRequest, reply: FastifyReply) => {
    const b = singleParams(req.body);
    if (!b || !(req.headers['content-type'] ?? '').startsWith('application/x-www-form-urlencoded')) return oauthError(reply, 400, 'invalid_request');
    // Every client here is public (PKCE): our metadata offers only `none`. A client that sends a secret
    // or a signed assertion (e.g. a ChatGPT private_key_jwt) is outside that list: refused, never trusted.
    if (sendsClientAuth(req, b)) return oauthError(reply, 401, 'invalid_client', 'client authentication method not supported');
    const clientId = b.client_id ?? '';
    const resource = b.resource ?? null;
    if (resource !== null && resource !== mcp.resource) return oauthError(reply, 400, 'invalid_target');
    if (clientId === '' || !(await getClient(deps.pool, clientId))) return oauthError(reply, 401, 'invalid_client');

    if (b.grant_type === 'authorization_code') {
      const code = b.code ?? '';
      const verifier = b.code_verifier ?? '';
      if (!/^[A-Za-z0-9_-]{43}$/.test(code) || !VERIFIER_RE.test(verifier) || !b.redirect_uri) return oauthError(reply, 400, 'invalid_grant');
      const t = await exchangeCode(deps.pool, { code, clientId, redirectUri: b.redirect_uri, verifier, resource });
      if (!t) return oauthError(reply, 400, 'invalid_grant');
      return tokenAnswer(reply, t);
    }
    if (b.grant_type === 'refresh_token') {
      const rt = b.refresh_token ?? '';
      if (!REFRESH_RE.test(rt)) return oauthError(reply, 400, 'invalid_grant');
      const t = await refreshTokens(deps.pool, { refreshToken: rt, clientId, resource }, deps.rotationKey);
      if (!t) return oauthError(reply, 400, 'invalid_grant');
      return tokenAnswer(reply, t);
    }
    return oauthError(reply, 400, 'unsupported_grant_type');
  });

  app.post('/oauth/register', { config: registerPerIp }, async (req: FastifyRequest, reply: FastifyReply) => {
    const b = req.body as Record<string, unknown> | undefined;
    if (typeof b !== 'object' || b === null || Array.isArray(b)) return oauthError(reply, 400, 'invalid_client_metadata');
    const vendor = vendorOfRedirects(mcp, b.redirect_uris);
    if (!vendor) return oauthError(reply, 400, 'invalid_redirect_uri');
    if (b.token_endpoint_auth_method !== undefined && b.token_endpoint_auth_method !== 'none') return oauthError(reply, 400, 'invalid_client_metadata');
    const grants = b.grant_types === undefined ? ['authorization_code', 'refresh_token'] : b.grant_types;
    if (!Array.isArray(grants) || grants.some((g) => g !== 'authorization_code' && g !== 'refresh_token')) return oauthError(reply, 400, 'invalid_client_metadata');
    const responses = b.response_types === undefined ? ['code'] : b.response_types;
    if (!Array.isArray(responses) || responses.some((r) => r !== 'code')) return oauthError(reply, 400, 'invalid_client_metadata');
    const name = clientName(b.client_name, vendor);
    const redirectUris = b.redirect_uris as string[];
    const clientId = `mcpc_${opaque()}`;
    if (!(await saveClient(deps.pool, clientId, 'dcr', vendor, name, redirectUris))) return oauthError(reply, 400, 'invalid_client_metadata');
    return noStore(reply).code(201).send({
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name,
      redirect_uris: redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    });
  });

  app.post('/oauth/revoke', { config: perIp }, async (req: FastifyRequest, reply: FastifyReply) => {
    const b = singleParams(req.body);
    if (!b) return oauthError(reply, 400, 'invalid_request');
    const token = b.token ?? '';
    if (/^mcp_(at|rt)_[A-Za-z0-9_-]{43}$/.test(token)) await revokeToken(deps.pool, token, b.client_id ?? null);
    // RFC 7009 §2.2: unknown or already revoked tokens answer 200 too.
    return noStore(reply).code(200).send({});
  });
}
