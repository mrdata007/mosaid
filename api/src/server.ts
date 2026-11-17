// The HTTP server. buildServer() never listens: main.ts does, tests use server.inject().
// Every error leaves as a small JSON { code } — never a stack, SQL text or database message.
import Fastify, { type FastifyInstance } from 'fastify';
import type { Writable } from 'node:stream';
import type { Config } from './config.js';
import type { DbPool } from './db.js';

export interface ServerDeps {
  db: DbPool;
  config: Config;
  /** Where log lines go (tests capture them). Default: stdout. */
  logStream?: Writable;
}

export function buildServer(deps: ServerDeps): FastifyInstance {
  const { config } = deps;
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
    const e = err as { statusCode?: number; code?: string; validation?: unknown };
    const status = typeof e.statusCode === 'number' ? e.statusCode : 500;
    if (status === 429) return reply.code(429).send({ code: 'rate_limited' });
    if (status === 413) return reply.code(413).send({ code: 'too_large' });
    if (status >= 400 && status < 500) return reply.code(400).send({ code: 'invalid_input' });
    // Log only the kind of error and the request id; the message may carry SQL or user input.
    req.log.error({ errCode: e.code ?? 'unknown' }, 'internal_error');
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

  return app;
}
