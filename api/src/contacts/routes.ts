// Connect Google (1635, docs/contact-sources.md). Browser session cookie only, like the AI connectors' consent page: the CSRF
// guard (web-guard.ts) applies, and a phone app token or an assistant is refused.
//   POST /v1/contact-sources/google/start       -> { redirectTo }: Google's page. A one-time state (10 minutes) is kept for this
//                                                  person and company; only its hash is stored, its secret (PKCE) sealed.
//   POST /v1/contact-sources/google/finish      { code, state } -> { ok }. The app's page /google/retour sends what Google gave
//                                                  back. Another person's or company's state, an old or used one: 409 stale.
//   POST /v1/contact-sources/google/disconnect  -> { ok }. The key leaves the database first, then is taken back at Google.
// The key never leaves the server and is never logged.
import { randomBytes } from 'node:crypto';
import { contactSourcesConnectBegin, contactSourcesConnectSave, contactSourcesConnectTake, contactSourcesDisconnect, GOOGLE_RETURN_PATH, GoogleFinishBody, type OpOutput } from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sha256hex } from '../auth/session.js';
import type { DbPool } from '../db.js';
import { ApiError } from '../errors.js';
import { inTransaction, runOp, type SessionResolver } from '../executor.js';
import type { MasterKey } from '../files/crypto.js';
import { cookieValue, type WebCookies } from '../http.js';
import { INTERNAL_REGISTRY } from '../registry/index.js';
import { GoogleError, type GoogleClient } from './google.js';
import { ownerOf, seal, unseal } from './seal.js';
import { revokeSealed } from './worker.js';

export interface ContactRoutesDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
  cookies: WebCookies;
  ipMax: number;
  google: GoogleClient | null;
  masterKey: MasterKey | null;
  /** The web app's own address (first of WEB_ORIGINS). */
  appOrigin: string | undefined;
}

const entry = (name: string) => {
  const e = INTERNAL_REGISTRY.get(name);
  if (!e) throw new Error(`${name} missing`);
  return e;
};

export function registerContactRoutes(app: FastifyInstance, deps: ContactRoutesDeps): void {
  const limited = { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } };
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now };
  const begin = entry(contactSourcesConnectBegin.name);
  const take = entry(contactSourcesConnectTake.name);
  const save = entry(contactSourcesConnectSave.name);
  const drop = entry(contactSourcesDisconnect.name);
  const noStore = (reply: FastifyReply) => reply.header('cache-control', 'no-store');

  const session = (req: FastifyRequest): string => {
    const t = req.headers.authorization === undefined ? cookieValue(req, deps.cookies.session) : null;
    if (!t) throw new ApiError(401, 'no_session');
    return t;
  };
  const server = () => {
    if (!deps.google || !deps.masterKey || !deps.appOrigin) throw new ApiError(503, 'google_unavailable');
    return { google: deps.google, masterKey: deps.masterKey, redirectUri: `${deps.appOrigin}${GOOGLE_RETURN_PATH}` };
  };
  const takeBack = (r: OpOutput<typeof contactSourcesDisconnect>, log: FastifyRequest['log']) =>
    r.revoke && deps.google && deps.masterKey ? revokeSealed({ pool: deps.pool, google: deps.google, masterKey: deps.masterKey, log }, r.companyId, r.userId, r.revoke) : Promise.resolve();

  app.post('/v1/contact-sources/google/start', limited, async (req, reply) => {
    const token = session(req);
    const { google, masterKey, redirectUri } = server();
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    await runOp(exec, begin, token, { stateHash: sha256hex(state), verifierSealed: seal(masterKey, 'google-verifier', sha256hex(state), verifier) });
    return noStore(reply).send({ redirectTo: google.authUrl({ state, verifier, redirectUri }) });
  });

  app.post('/v1/contact-sources/google/finish', limited, async (req, reply) => {
    const token = session(req);
    const { google, masterKey, redirectUri } = server();
    const b = GoogleFinishBody.safeParse(req.body ?? {});
    if (!b.success) throw new ApiError(400, 'invalid_input');
    const s = (await runOp(exec, take, token, { stateHash: sha256hex(b.data.state) })) as OpOutput<typeof contactSourcesConnectTake>;
    const verifier = unseal(masterKey, 'google-verifier', sha256hex(b.data.state), s.verifierSealed);
    const grant = await google.exchange({ code: b.data.code, verifier, redirectUri }).catch((e: unknown) => {
      req.log.warn({ code: e instanceof GoogleError ? e.message : 'failed' }, 'google_connect_failed');
      throw new ApiError(502, 'google_failed');
    });
    // from here Google counts MOSAID as connected: if we cannot keep the key, it is given back
    const sealed = seal(masterKey, 'google-refresh', ownerOf(s.companyId, s.userId), grant.refreshToken);
    const giveBack = async (e: unknown): Promise<never> => {
      const free = await inTransaction(deps.pool, async (c) => {
        await c.query('SET LOCAL ROLE app_auth');
        return c.query<{ v: boolean }>('SELECT auth.contact_account_free($1) AS v', [grant.email]);
      }).catch(() => []);
      // the same account is still connected somewhere: taking the key back would cut that one too
      if (free[0]?.v === true) await revokeSealed({ pool: deps.pool, google, masterKey, log: req.log }, s.companyId, s.userId, sealed);
      throw e;
    };
    // Google lets the person untick a right: without either of the two there is nothing to read
    if (!grant.hasContacts && !grant.hasOther) return giveBack(new ApiError(409, 'google_rights_missing'));
    const r = (await runOp(exec, save, token, {
      email: grant.email,
      tokenSealed: sealed,
      hasContacts: grant.hasContacts,
      hasOther: grant.hasOther,
    }).catch(giveBack)) as OpOutput<typeof contactSourcesConnectSave>;
    await takeBack(r, req.log);
    return noStore(reply).send({ ok: true });
  });

  app.post('/v1/contact-sources/google/disconnect', limited, async (req, reply) => {
    const token = session(req);
    const r = (await runOp(exec, drop, token, {})) as OpOutput<typeof contactSourcesDisconnect>;
    await takeBack(r, req.log);
    return noStore(reply).send({ ok: true });
  });
}
