// The web app's consent page talks to these (MCP plan §3.1, steps 3-5). The person is signed in with
// the EXISTING browser login (device cookie + PIN): these routes take the session from the session
// COOKIE only (a Bearer header is refused: an assistant or a phone app cannot approve), so the CSRF
// guard (web-guard.ts: X-Mosaid-Web + Origin) applies to every one of them.
//   POST /v1/connectors/request  { req }          -> what the screen shows (connectors.link)
//   POST /v1/connectors/approve  { req, drafts }  -> fresh PIN (step-up), one-time code (60 s);
//                                                    answer { redirectTo } = redirect_uri?code&state&iss
//   POST /v1/connectors/deny     { req }          -> { redirectTo } with error=access_denied
// The database checks the rest (0098): connectors.link, personal device (phone / browser, never a
// shop phone or a connector), company switch on, vendor ticked, request live, drafts switch.
import { randomBytes } from 'node:crypto';
import { ConsentApproveBody, ConsentDenyBody, ConsentRequestBody, type z } from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sha256hex } from '../auth/session.js';
import type { McpConfig } from '../config.js';
import type { DbPool } from '../db.js';
import { ApiError } from '../errors.js';
import { runOp, type SessionResolver } from '../executor.js';
import { cookieValue, type WebCookies } from '../http.js';
import { INTERNAL_REGISTRY } from '../registry/index.js';
import { withParams } from './routes.js';

export interface ConsentDeps {
  pool: DbPool;
  mcp: McpConfig;
  sessions: SessionResolver;
  now: () => Date;
  cookies: WebCookies;
  ipMax: number;
}

function parse<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new ApiError(400, 'invalid_input');
  return r.data;
}

/** The browser's session cookie; a Bearer header (phone app, assistant) is never accepted here. */
function browserSession(req: FastifyRequest, cookies: WebCookies): string {
  if (req.headers.authorization !== undefined) throw new ApiError(401, 'no_session');
  const t = cookieValue(req, cookies.session);
  if (!t) throw new ApiError(401, 'no_session');
  return t;
}

const entry = (name: string) => {
  const e = INTERNAL_REGISTRY.get(name);
  if (!e) throw new Error(`${name} missing`);
  return e;
};

export function registerConsentRoutes(app: FastifyInstance, deps: ConsentDeps): void {
  const perIp = { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } };
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now };
  const getEntry = entry('connectors.request_get');
  const approveEntry = entry('connectors.approve');
  const denyEntry = entry('connectors.deny');
  const noStore = (reply: FastifyReply) => reply.header('cache-control', 'no-store');

  app.post('/v1/connectors/request', { config: perIp }, async (req, reply) => {
    const token = browserSession(req, deps.cookies);
    const b = parse(ConsentRequestBody, req.body);
    const data = await runOp(exec, getEntry, token, { requestHash: sha256hex(b.req) });
    return noStore(reply).send(data);
  });

  app.post('/v1/connectors/approve', { config: perIp }, async (req, reply) => {
    const token = browserSession(req, deps.cookies);
    const b = parse(ConsentApproveBody, req.body);
    const code = randomBytes(32).toString('base64url');
    const r = (await runOp(exec, approveEntry, token, { requestHash: sha256hex(b.req), drafts: b.drafts, codeHash: sha256hex(code) })) as {
      redirectUri: string;
      state: string | null;
    };
    return noStore(reply).send({ redirectTo: withParams(r.redirectUri, { code, state: r.state, iss: deps.mcp.issuer }) });
  });

  app.post('/v1/connectors/deny', { config: perIp }, async (req, reply) => {
    const token = browserSession(req, deps.cookies);
    const b = parse(ConsentDenyBody, req.body);
    const r = (await runOp(exec, denyEntry, token, { requestHash: sha256hex(b.req) })) as { redirectUri: string; state: string | null };
    return noStore(reply).send({ redirectTo: withParams(r.redirectUri, { error: 'access_denied', state: r.state, iss: deps.mcp.issuer }) });
  });
}
