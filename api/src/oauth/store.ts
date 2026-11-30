// Database calls of the authorization server and of the MCP endpoint. Every one runs as app_auth
// (SET LOCAL ROLE app_auth) and calls only the auth.* functions of 0098; only hashes travel.
// Token shapes: 'mcp_at_' / 'mcp_rt_' + 32 bytes base64url (random at linking; an HMAC of the presented
// refresh token at each refresh, see rotatedPair). A phone / browser session token
// (43 characters, no prefix) never has this shape, and the reverse holds, so neither works on the
// other's routes (dbSessions refuses anything but 43 characters).
import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { DbConn, DbPool } from '../db.js';
import { inAiTransaction } from '../executor.js';
import { sha256hex } from '../auth/session.js';
import type { Vendor } from './clients.js';

export const ACCESS_PREFIX = 'mcp_at_';
export const REFRESH_PREFIX = 'mcp_rt_';
export const ACCESS_RE = /^mcp_at_[A-Za-z0-9_-]{43}$/;
export const REFRESH_RE = /^mcp_rt_[A-Za-z0-9_-]{43}$/;
/** PKCE verifier (RFC 7636 §4.1). */
export const VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;
/** S256 challenge: base64url of a SHA-256 (43 characters). */
export const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;

export const SCOPES = ['mosaid.read', 'mosaid.draft'] as const;
export type Scope = (typeof SCOPES)[number];

export const opaque = (): string => randomBytes(32).toString('base64url');
export const newAccessToken = (): string => ACCESS_PREFIX + opaque();
export const newRefreshToken = (): string => REFRESH_PREFIX + opaque();
export const s256 = (verifier: string): string => createHash('sha256').update(verifier, 'ascii').digest('base64url');

/**
 * Issue #157 (0904): the pair a refresh token rotates into, derived from it with a server key (HMAC-SHA256,
 * one label per token kind), so a retry of the same refresh token (lost answer, two parallel calls)
 * presents the same two hashes and auth.oauth_refresh answers the pair already issued instead of minting
 * a second chain. Same shapes as the random tokens (prefix + 43 base64url characters). Without the key
 * nobody can compute the child of a stolen token: a late replay still reaches the database and kills the
 * connection.
 */
export function rotatedPair(key: string, refreshToken: string): { access: string; refresh: string } {
  const mac = (label: string) => createHmac('sha256', key).update(`mosaid/oauth-refresh-rotation/v1\0${label}\0${refreshToken}`, 'utf8').digest('base64url');
  return { access: ACCESS_PREFIX + mac('access'), refresh: REFRESH_PREFIX + mac('refresh') };
}

export function authTx<T>(pool: DbPool, fn: (conn: DbConn) => Promise<T>): Promise<T> {
  return inAiTransaction(pool, async (conn) => {
    await conn.query('SET LOCAL ROLE app_auth');
    return fn(conn);
  });
}

export interface StoredClient {
  registration: 'dcr' | 'cimd';
  vendor: Vendor;
  clientName: string;
  redirectUris: string[];
  refreshedAt: Date;
}

export async function getClient(pool: DbPool, clientId: string): Promise<StoredClient | null> {
  const rows = await authTx(pool, (c) =>
    c.query<{ registration: 'dcr' | 'cimd'; vendor: Vendor; client_name: string; redirect_uris: string[]; refreshed_at: Date | string }>(
      'SELECT registration, vendor, client_name, redirect_uris, refreshed_at FROM auth.oauth_client($1)',
      [clientId],
    ),
  );
  const r = rows[0];
  if (!r) return null;
  return { registration: r.registration, vendor: r.vendor, clientName: r.client_name, redirectUris: r.redirect_uris, refreshedAt: new Date(r.refreshed_at) };
}

export async function saveClient(pool: DbPool, clientId: string, registration: 'dcr' | 'cimd', vendor: Vendor, name: string, redirectUris: string[]): Promise<boolean> {
  const rows = await authTx(pool, (c) =>
    c.query<{ ok: boolean }>('SELECT auth.oauth_save_client($1, $2, $3, $4, $5::text[]) AS ok', [clientId, registration, vendor, name, redirectUris]),
  );
  return rows[0]?.ok === true;
}

export async function beginRequest(
  pool: DbPool,
  r: { reqHandle: string; clientId: string; redirectUri: string; challenge: string; state: string | null; scopes: string[]; resource: string },
): Promise<boolean> {
  const rows = await authTx(pool, (c) =>
    c.query<{ ok: boolean }>('SELECT auth.oauth_begin_request($1, $2, $3, $4, $5, $6::text[], $7) AS ok', [
      sha256hex(r.reqHandle),
      r.clientId,
      r.redirectUri,
      r.challenge,
      r.state,
      r.scopes,
      r.resource,
    ]),
  );
  return rows[0]?.ok === true;
}

export interface Issued {
  accessToken: string;
  refreshToken: string;
  scopes: string[];
  expiresIn: number;
}

const issuedFrom = (row: { scopes: string[]; access_expires_at: Date | string } | undefined, access: string, refresh: string, now: Date): Issued | null =>
  row
    ? {
        accessToken: access,
        refreshToken: refresh,
        scopes: row.scopes,
        expiresIn: Math.max(0, Math.floor((new Date(row.access_expires_at).getTime() - now.getTime()) / 1000)),
      }
    : null;

export async function exchangeCode(
  pool: DbPool,
  x: { code: string; clientId: string; redirectUri: string; verifier: string; resource: string | null },
): Promise<Issued | null> {
  const access = newAccessToken();
  const refresh = newRefreshToken();
  const rows = await authTx(pool, (c) =>
    c.query<{ scopes: string[]; access_expires_at: Date | string }>(
      'SELECT scopes, access_expires_at FROM auth.oauth_exchange_code($1, $2, $3, $4, $5, $6, $7)',
      [sha256hex(x.code), x.clientId, x.redirectUri, s256(x.verifier), x.resource, sha256hex(access), sha256hex(refresh)],
    ),
  );
  return issuedFrom(rows[0], access, refresh, new Date());
}

export async function refreshTokens(
  pool: DbPool,
  x: { refreshToken: string; clientId: string; resource: string | null },
  rotationKey: string,
): Promise<Issued | null> {
  const { access, refresh } = rotatedPair(rotationKey, x.refreshToken);
  const rows = await authTx(pool, (c) =>
    c.query<{ scopes: string[]; access_expires_at: Date | string }>(
      'SELECT scopes, access_expires_at FROM auth.oauth_refresh($1, $2, $3, $4, $5)',
      [sha256hex(x.refreshToken), x.clientId, x.resource, sha256hex(access), sha256hex(refresh)],
    ),
  );
  return issuedFrom(rows[0], access, refresh, new Date());
}

export async function revokeToken(pool: DbPool, token: string, clientId: string | null): Promise<void> {
  await authTx(pool, (c) => c.query('SELECT auth.oauth_revoke($1, $2)', [sha256hex(token), clientId]));
}

export interface ConnectorContext {
  userId: string;
  companyId: string;
  deviceId: string;
  clientId: string;
  vendor: Vendor;
  clientName: string;
  scopes: string[];
  resource: string;
  expiresAt: Date;
}

interface ContextRow {
  user_id: string;
  company_id: string;
  device_id: string;
  client_id: string;
  vendor: Vendor;
  client_name: string;
  scopes: string[];
  resource: string;
  expires_at: Date | string;
}

/** Inside a transaction already switched to app_auth: the connection behind an access token, or null. */
export async function connectorContext(conn: DbConn, accessToken: string): Promise<ConnectorContext | null> {
  if (!ACCESS_RE.test(accessToken)) return null;
  const rows = await conn.query<ContextRow>(
    `SELECT user_id::text AS user_id, company_id::text AS company_id, device_id::text AS device_id, client_id, vendor, client_name,
            scopes, resource, expires_at
       FROM auth.connector_context($1)`,
    [sha256hex(accessToken)],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    userId: r.user_id,
    companyId: r.company_id,
    deviceId: r.device_id,
    clientId: r.client_id,
    vendor: r.vendor,
    clientName: r.client_name,
    scopes: r.scopes,
    resource: r.resource,
    expiresAt: new Date(r.expires_at),
  };
}
