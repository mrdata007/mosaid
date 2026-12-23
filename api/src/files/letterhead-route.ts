// 1605: POST /v1/company/letterhead?id=<uuid> (body = the picture) -> { fileId }: sets the company's letterhead.
// Lives in the /v1/files scope (raw body, session before any byte, size limit, sandbox headers). Order: the right
// (company.edit) -> the picture checked and cleaned -> stored as a catalogue file of the company -> set. The set is an
// internal op, so a file that was not checked here can never become the letterhead. Nothing is fetched from an address.
import { createHash } from 'node:crypto';
import { LETTERHEAD_PATH, LetterheadUploadQuery } from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import { ApiError } from '../errors.js';
import { inTransaction, runOp } from '../executor.js';
import { sessionToken } from '../http.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../registry/index.js';
import { letterheadImage } from './letterhead-image.js';
import type { FileDeps } from './routes.js';
import { publishThenRegister } from './store.js';

/** A letterhead is set once in a while and costs seconds of work: far fewer tries than for a photo. */
const UPLOADS_A_MINUTE = 10;

export function registerLetterheadRoute(app: FastifyInstance, deps: FileDeps): void {
  const right = REGISTRY.get('company.onboarding_get');
  const register = INTERNAL_REGISTRY.get('files.register');
  const set = INTERNAL_REGISTRY.get('documents.letterhead_set');
  if (!right || !register || !set) throw new Error('letterhead ops missing');
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now };

  app.post(LETTERHEAD_PATH, { config: { rateLimit: { max: Math.min(deps.uploadIpMax, UPLOADS_A_MINUTE), timeWindow: 60_000 } } }, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const q = LetterheadUploadQuery.safeParse(req.query ?? {});
    if (!q.success) return reply.code(400).send({ code: 'invalid_input' });
    await runOp(exec, right, token, {}); // company.edit, before the picture is opened
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new ApiError(400, 'invalid_file');
    const { mime, data } = await letterheadImage(req.body);
    const session = await inTransaction(deps.pool, (conn) => deps.sessions(conn, token));
    if (!session) throw new ApiError(401, 'no_session');
    const staged = await deps.files.stage(data);
    try {
      const sha256 = createHash('sha256').update(data).digest('hex');
      await publishThenRegister(deps.files, staged, session.companyId, q.data.id, async () =>
        (await runOp(exec, register, token, { id: q.data.id, kind: 'catalog', mime, bytes: data.length, sha256 })) as { id: string; companyId: string });
    } catch (e) {
      await staged.discard();
      throw e;
    }
    await runOp(exec, set, token, { fileId: q.data.id });
    return { fileId: q.data.id };
  });
}
