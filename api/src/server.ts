// The HTTP server. buildServer() never listens: main.ts does, tests use server.inject().
// Every error leaves as a small JSON { code } — never a stack, SQL text or database message.
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import type { Writable } from 'node:stream';
import type { Config } from './config.js';
import type { DbPool } from './db.js';
import { ApiError, mapDbError } from './errors.js';
import { runOp, type SessionResolver } from './executor.js';
import type { RegistryEntry } from './op-registry.js';
import { REGISTRY } from './registry/index.js';

export interface ServerDeps {
  db: DbPool;
  config: Config;
  /** How a bearer token becomes a session. Default: none valid (Task 3 brings the real one). */
  sessions?: SessionResolver;
  /** The public operations. Default: REGISTRY. Tests pass a copy with probe ops. */
  registry?: ReadonlyMap<string, RegistryEntry>;
  /** Clock for step-up checks. Default: the system clock. */
  now?: () => Date;
  /** Where log lines go (tests capture them). Default: stdout. */
  logStream?: Writable;
}

const noSessions: SessionResolver = async () => null;

/** `Authorization: Bearer <token>` -> token, else null. */
export function bearerToken(header: unknown): string | null {
  if (typeof header !== 'string') return null;
  const m = /^Bearer ([A-Za-z0-9._~+/=-]{1,256})$/.exec(header);
  return m?.[1] ?? null;
}

export function sendError(reply: FastifyReply, err: unknown): FastifyReply | null {
  const mapped = mapDbError(err);
  if (!mapped) return null;
  return reply.code(mapped.status).send({ code: mapped.code });
}

export function buildServer(deps: ServerDeps): FastifyInstance {
  const { config } = deps;
  const registry = deps.registry ?? REGISTRY;
  const sessions = deps.sessions ?? noSessions;
  const now = deps.now ?? (() => new Date());

  const app = Fastify({
    logger: {
      level: config.logLevel,
      ...(deps.logStream ? { stream: deps.logStream } : {}),
      // Bodies are never logged by Fastify; headers that carry a session are masked anyway.
      redact: ['req.headers.authorization', 'req.headers.cookie'],
    },
    trustProxy: config.trustProxy,
    bodyLimit: 64 * 1024,
  });

  app.setNotFoundHandler(async (_req, reply) => reply.code(404).send({ code: 'not_found' }));

  app.setErrorHandler(async (err: unknown, req, reply) => {
    if (err instanceof ApiError) return reply.code(err.status).send({ code: err.code });
    const e = err as { statusCode?: number; code?: string };
    const status = typeof e.statusCode === 'number' ? e.statusCode : 500;
    if (status === 429) return reply.code(429).send({ code: 'rate_limited' });
    if (status === 413) return reply.code(413).send({ code: 'too_large' });
    if (status >= 400 && status < 500) return reply.code(400).send({ code: 'invalid_input' });
    const mapped = mapDbError(err);
    if (mapped) return reply.code(mapped.status).send({ code: mapped.code });
    // Log only the kind of error and the request id; the message may carry SQL or user input.
    req.log.error({ errCode: typeof e.code === 'string' ? e.code : 'unknown' }, 'internal_error');
    return reply.code(500).send({ code: 'internal', requestId: req.id });
  });

  app.get('/healthz', async () => {
    const conn = await deps.db.connect();
    try {
      const rows = await conn.query<{ migration: string }>(
        `SELECT version || '_' || name AS migration FROM public.schema_migrations ORDER BY version DESC LIMIT 1`,
      );
      return { ok: true, migrations: rows[0]?.migration ?? null };
    } finally {
      conn.release();
    }
  });

  app.post<{ Params: { name: string } }>('/v1/op/:name', async (req, reply) => {
    // The name is only a key into a Map: never SQL, never a property lookup on a plain object.
    const entry = registry.get(req.params.name);
    if (!entry) return reply.code(404).send({ code: 'unknown_op' });
    const token = bearerToken(req.headers.authorization);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const input = entry.op.input.safeParse(req.body ?? {});
    if (!input.success) return reply.code(400).send({ code: 'invalid_input' });
    const data = await runOp({ pool: deps.db, sessions, now }, entry, token, input.data);
    return { data };
  });

  return app;
}
