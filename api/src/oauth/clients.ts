// Who may be a client of the authorization server (MCP plan §3.1): only Claude and ChatGPT, by their
// redirect URIs (config MCP_REDIRECT_URIS), plus MCP Inspector on loopback in dev (MCP_DEV_LOOPBACK).
// Client ID Metadata Documents (CIMD) are fetched only from the hosts of MCP_CIMD_HOSTS: https, no
// port, no redirect followed, 5 s, 16 kB, JSON only, cached one hour in auth.oauth_clients. No open
// fetch anywhere (no SSRF). DCR is accepted only when every redirect URI is on the list.
import type { McpConfig } from '../config.js';

export type Vendor = 'claude' | 'chatgpt' | 'inspector';

const ID_SEGMENT = /^[A-Za-z0-9_-]{1,128}$/;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** True when `uri` is allowed by the configured list (exact, or prefix + one safe segment). */
export function redirectAllowed(mcp: McpConfig, uri: string): boolean {
  if (typeof uri !== 'string' || uri.length > 500) return false;
  for (const r of mcp.redirectUris) {
    if (r.endsWith('{id}')) {
      const base = r.slice(0, -4);
      if (uri.startsWith(base) && ID_SEGMENT.test(uri.slice(base.length))) return true;
    } else if (uri === r) {
      return true;
    }
  }
  return mcp.devLoopback && loopbackRedirect(uri);
}

/** MCP Inspector's callback: http on a loopback host, any port, a path, no query / fragment / user. */
function loopbackRedirect(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  return u.protocol === 'http:' && LOOPBACK.has(u.hostname) && u.search === '' && u.hash === '' && u.username === '' && u.password === '' && u.href === uri;
}

/** The assistant a redirect URI belongs to (by host), or null. */
export function vendorOfRedirect(uri: string): Vendor | null {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return null;
  }
  if (u.protocol === 'https:' && u.hostname === 'claude.ai') return 'claude';
  if (u.protocol === 'https:' && u.hostname === 'chatgpt.com') return 'chatgpt';
  if (u.protocol === 'http:' && LOOPBACK.has(u.hostname)) return 'inspector';
  return null;
}

/** One vendor for every redirect URI, all allowed; else null. */
export function vendorOfRedirects(mcp: McpConfig, uris: unknown): Vendor | null {
  if (!Array.isArray(uris) || uris.length < 1 || uris.length > 10) return null;
  let v: Vendor | null = null;
  for (const u of uris) {
    if (typeof u !== 'string' || !redirectAllowed(mcp, u)) return null;
    const w = vendorOfRedirect(u);
    if (!w || (v && v !== w)) return null;
    v = w;
  }
  return v;
}

/** A client_id that is a CIMD URL on an allowed host (https, default port, no user / query / fragment). */
export function cimdUrl(mcp: McpConfig, clientId: string): URL | null {
  if (!clientId.startsWith('https://') || clientId.length > 300) return null;
  let u: URL;
  try {
    u = new URL(clientId);
  } catch {
    return null;
  }
  if (u.href !== clientId || u.port !== '' || u.username !== '' || u.password !== '' || u.search !== '' || u.hash !== '') return null;
  if (!mcp.cimdHosts.includes(u.hostname)) return null;
  if (u.pathname === '/' || u.pathname === '') return null;
  return u;
}

/** Fetches a CIMD document: returns the parsed JSON, or null on any problem. Injected in tests. */
export type CimdFetcher = (url: URL) => Promise<unknown>;

const CIMD_MAX_BYTES = 16 * 1024;

export const httpCimdFetcher: CimdFetcher = async (url) => {
  try {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000), headers: { accept: 'application/json' } });
    if (res.status !== 200 || !res.body) return null;
    const type = res.headers.get('content-type') ?? '';
    if (!/^application\/([a-z0-9.+-]*\+)?json\b/i.test(type)) return null;
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > CIMD_MAX_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    return null;
  }
};

export interface ClientDoc {
  name: string;
  redirectUris: string[];
  vendor: Vendor;
}

/**
 * True when the document can act as a public client (auth method `none`, PKCE). Our authorization
 * server metadata offers only `none` (metadata.ts), so the client picks from the overlap of the two
 * lists. ChatGPT's document says `token_endpoint_auth_method: private_key_jwt` (a preference, kept
 * during a transition) plus `token_endpoint_auth_methods_supported: ["none","private_key_jwt"]`; OpenAI's
 * auth guide says it picks from the overlap and that a server should reject methods outside it
 * (https://developers.openai.com/apps-sdk/build/auth). So `none` in the supported list is enough, and
 * the token endpoint then refuses any client assertion or secret (oauth/routes.ts), so a forged
 * private_key_jwt assertion never authenticates anything. A document that lists the supported methods
 * without `none`, or names only another method, stays refused.
 */
function offersPublicClient(d: Record<string, unknown>): boolean {
  const supported = d.token_endpoint_auth_methods_supported;
  if (supported !== undefined) return Array.isArray(supported) && supported.includes('none');
  return d.token_endpoint_auth_method === undefined || d.token_endpoint_auth_method === 'none';
}

/**
 * Checks a CIMD document for `clientId`: client_id equal to the URL, a name, redirect URIs all on the
 * list and of the vendor of the document's host, a client that can be public (auth method none, see
 * offersPublicClient). null = refused.
 */
export function checkCimdDocument(mcp: McpConfig, url: URL, doc: unknown): ClientDoc | null {
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) return null;
  const d = doc as Record<string, unknown>;
  if (d.client_id !== url.href) return null;
  if (!offersPublicClient(d)) return null;
  const vendor = vendorOfRedirects(mcp, d.redirect_uris);
  const hostVendor: Vendor | null = url.hostname === 'claude.ai' ? 'claude' : url.hostname === 'chatgpt.com' ? 'chatgpt' : null;
  if (!vendor || (hostVendor && vendor !== hostVendor)) return null;
  return { name: clientName(d.client_name, vendor), redirectUris: d.redirect_uris as string[], vendor };
}

/** A short printable client name (never longer than 100), defaulting to the vendor's. */
export function clientName(raw: unknown, vendor: Vendor): string {
  const fallback = vendor === 'claude' ? 'Claude' : vendor === 'chatgpt' ? 'ChatGPT' : 'MCP Inspector';
  if (typeof raw !== 'string') return fallback;
  const clean = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 100);
  return clean === '' ? fallback : clean;
}
