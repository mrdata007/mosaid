// /mcp: Streamable HTTP (MCP spec 2026-07-28, basic/transports/streamable-http) through the pinned SDK
// (@modelcontextprotocol/server 2.4.0 createMcpHandler + @modelcontextprotocol/node 2.1.2 toNodeHandler).
// Stateless: a fresh server per request. Both eras: 2026-07-28 (per-request _meta envelope,
// server/discover, MCP-Protocol-Version / Mcp-Method / Mcp-Name headers checked against the body by
// the SDK: -32020 / 400) and the 2025-era initialize handshake (legacy: 'stateless'; GET / DELETE ->
// 405). JSON answers only (no SSE stream to keep open).
// Order, before the SDK sees anything: Origin (present and not allowed -> 403), Host (the public host
// only), then the Bearer token (Authorization header ONLY, never a cookie): no / bad token -> 401 with
// WWW-Authenticate: Bearer resource_metadata="…", scope="mosaid.read" (RFC 9728 / RFC 6750).
import { toNodeHandler } from '@modelcontextprotocol/node';
import { bearerAuthChallengeResponse, createMcpHandler, OAuthError, OAuthErrorCode, verifyBearerToken, type AuthInfo } from '@modelcontextprotocol/server';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { aiChannel } from '../ai/channel.js';
import type { McpConfig } from '../config.js';
import type { DbPool } from '../db.js';
import type { RegistryEntry } from '../op-registry.js';
import { CHALLENGE_SCOPES, resourceMetadataUrl } from '../oauth/metadata.js';
import { INTERNAL_REGISTRY } from '../registry/index.js';
import { connectorVerifier } from './session.js';
import { buildMcpServer, DRAFT_TOOL_OPS, MCP_INTERNAL_OPS, type ToolDeps } from './tools.js';

export interface McpRouteDeps {
  pool: DbPool;
  mcp: McpConfig;
  now: () => Date;
  registry: ReadonlyMap<string, RegistryEntry>;
  ipMax: number;
  audit?: ToolDeps['audit'];
}

const BODY_MAX = 64 * 1024;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

const hostnameOf = (hostHeader: string | undefined): string | null => {
  if (!hostHeader) return null;
  try {
    return new URL(`http://${hostHeader}`).hostname;
  } catch {
    return null;
  }
};

async function sendWeb(reply: FastifyReply, res: Response): Promise<FastifyReply> {
  reply.code(res.status);
  res.headers.forEach((v, k) => {
    if (k !== 'content-length') reply.header(k, v);
  });
  return reply.send(await res.text());
}

/** The scopes a draft tool asks for in its 403 challenge (M3). */
export const DRAFT_CHALLENGE_SCOPES = ['mosaid.read', 'mosaid.draft'];

const isDraftCall = (m: unknown): boolean => {
  if (m === null || typeof m !== 'object' || Array.isArray(m)) return false;
  const o = m as { method?: unknown; params?: unknown };
  const name = o.params !== null && typeof o.params === 'object' ? (o.params as { name?: unknown }).name : undefined;
  return o.method === 'tools/call' && typeof name === 'string' && Object.prototype.hasOwnProperty.call(DRAFT_TOOL_OPS, name);
};

/** A JSON-RPC message, or a (2025-era) batch, that calls a draft tool. */
export const callsDraftTool = (body: unknown): boolean => (Array.isArray(body) ? body.some(isDraftCall) : isDraftCall(body));

const forbidden = (reply: FastifyReply, message: string) =>
  reply.code(403).header('content-type', 'application/json').send({ jsonrpc: '2.0', error: { code: -32000, message }, id: null });

export function registerMcpRoute(app: FastifyInstance, deps: McpRouteDeps): void {
  const { mcp } = deps;
  const publicHost = new URL(mcp.issuer).hostname;
  // The public ops plus the few internal ones only the read tools use (0224: connectors.produced_items).
  const registry = new Map(deps.registry);
  for (const name of MCP_INTERNAL_OPS) {
    const e = INTERNAL_REGISTRY.get(name);
    if (!e) throw new Error(`mcp_internal_op_missing:${name}`);
    registry.set(name, e);
  }
  const toolDeps: ToolDeps = { pool: deps.pool, mcp, now: deps.now, registry, ...(deps.audit ? { audit: deps.audit } : {}) };
  const handler = createMcpHandler(() => buildMcpServer(toolDeps), { legacy: 'stateless', responseMode: 'json', maxRequestBodySize: BODY_MAX });
  const node = toNodeHandler(handler, { maxRequestBodySize: BODY_MAX });
  const metadataUrl = resourceMetadataUrl(mcp);
  const verifyOpts = {
    verifier: connectorVerifier(deps.pool, mcp),
    requiredScopes: CHALLENGE_SCOPES,
    resourceMetadataUrl: metadataUrl,
    expectedResource: new URL(mcp.resource),
  };

  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/mcp',
    config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } },
    handler: aiChannel(async (req: FastifyRequest, reply: FastifyReply) => {
      const origin = req.headers.origin;
      if (origin !== undefined) {
        const h = (() => {
          try {
            return new URL(origin).hostname;
          } catch {
            return null;
          }
        })();
        if (!(mcp.devLoopback && h !== null && LOOPBACK.has(h))) return forbidden(reply, 'Forbidden origin');
      }
      const host = hostnameOf(req.headers.host);
      if (host !== publicHost && !(mcp.devLoopback && host !== null && LOOPBACK.has(host))) return forbidden(reply, 'Forbidden host');

      let auth: AuthInfo;
      try {
        auth = await verifyBearerToken(req.headers.authorization, verifyOpts);
      } catch (err) {
        return sendWeb(reply, bearerAuthChallengeResponse(err, { requiredScopes: CHALLENGE_SCOPES, resourceMetadataUrl: metadataUrl }));
      }
      // M3: a draft tool with a token that lacks mosaid.draft (a read-only link, or "Brouillons autorisés"
      // off) -> 403 insufficient_scope before the SDK (RFC 6750 §3.1; MCP authorization "scope challenge"):
      // the assistant sends the person back to the consent screen. tools/list stays the same for everyone.
      if (req.method === 'POST' && callsDraftTool(req.body) && !auth.scopes.includes('mosaid.draft')) {
        return sendWeb(
          reply,
          bearerAuthChallengeResponse(new OAuthError(OAuthErrorCode.InsufficientScope, 'Draft tools need the mosaid.draft scope'), {
            requiredScopes: DRAFT_CHALLENGE_SCOPES,
            resourceMetadataUrl: metadataUrl,
          }),
        );
      }
      reply.hijack();
      // The client's IP rides with the token: the AI log keys its one 'rate_limited' row per minute on both.
      (req.raw as typeof req.raw & { auth?: AuthInfo }).auth = { ...auth, extra: { ...(auth.extra ?? {}), ip: req.ip } };
      await node(req.raw, reply.raw, req.body);
      return reply;
    }),
  });
}
