// The WhatsApp inbox (migration 1612): the messages exchanged on Mosaid's own number.
//   GET  /admin/v1/whatsapp/unread                       exploitation   how many conversations wait (the menu badge)
//   GET  /admin/v1/whatsapp/conversations?filter=&page=   exploitation   the last message first, 50 a page
//   GET  /admin/v1/whatsapp/conversations/:id?before=     exploitation   the contact and 50 messages
//   GET  /admin/v1/whatsapp/messages/:id/file             exploitation   a photo, a PDF or a voice note
//   POST /admin/v1/whatsapp/conversations/:id/read        exploitation   { upTo }
//   POST /admin/v1/whatsapp/conversations/:id/reply       exploitation   { clientEventId, answersId, text }
//   POST /admin/v1/whatsapp/conversations/:id/bot         exploitation   { clientEventId, paused }
//   POST /admin/v1/whatsapp/conversations/:id/delete      admin          { clientEventId, reason }
// This program has no network and no WhatsApp access: an answer is QUEUED here and sent by the customer API. Every role
// and rule (24 h, one answer per clientEventId) is checked by the database; the journal holds ids, never a text.
import {
  ADMIN_COOKIE,
  AdminWaBotAnswer,
  AdminWaBotBody,
  AdminWaDeleteAnswer,
  AdminWaDeleteBody,
  AdminWaListAnswer,
  AdminWaListQuery,
  AdminWaReadBody,
  AdminWaReplyAnswer,
  AdminWaReplyBody,
  AdminWaThreadAnswer,
  AdminWaThreadQuery,
  AdminWaUnreadAnswer,
  type z,
} from '@erp/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sha256hex } from '../auth/session.js';
import type { DbPool } from '../db.js';
import { cookieValue } from '../http.js';
import type { AdminConfig } from './config.js';
import { AdminError, staffCall } from './tx.js';

export interface AdminWhatsAppDeps {
  pool: DbPool;
  config: AdminConfig;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The stored type (told by the first bytes, never by the sender) -> the extension of the name we make up. */
const EXTENSIONS: Readonly<Record<string, string>> = Object.freeze({
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/amr': 'amr',
});

function parse<S extends z.ZodType>(schema: S, v: unknown): z.output<S> {
  const r = schema.safeParse(v ?? {});
  if (!r.success) throw new AdminError(400, 'invalid_input');
  return r.data;
}

function tokenHashOf(req: FastifyRequest): string {
  const token = cookieValue(req, ADMIN_COOKIE);
  if (!token) throw new AdminError(401, 'no_session');
  return sha256hex(token);
}

function idOf(req: FastifyRequest<{ Params: { id: string } }>): string {
  if (!UUID_RE.test(req.params.id)) throw new AdminError(404, 'not_found');
  return req.params.id;
}

export function registerAdminWhatsAppRoutes(app: FastifyInstance, deps: AdminWhatsAppDeps): void {
  const { pool, config } = deps;
  const limit = { config: { rateLimit: { max: config.ipMax, timeWindow: 60_000 } } };

  /** One staff.* function that answers one jsonb. */
  const json = async (th: string, call: string, params: unknown[]): Promise<unknown> => {
    const rows = await staffCall(pool, th, (c) => c.query<{ r: unknown }>(`SELECT ${call} AS r`, [th, ...params]));
    return rows[0]?.r;
  };

  app.get('/admin/v1/whatsapp/unread', limit, async (req) => {
    return AdminWaUnreadAnswer.parse({ unread: Number((await json(tokenHashOf(req), 'staff.wa_unread($1)', [])) ?? 0) });
  });

  app.get('/admin/v1/whatsapp/conversations', limit, async (req) => {
    const th = tokenHashOf(req);
    const q = parse(AdminWaListQuery, req.query);
    return AdminWaListAnswer.parse(await json(th, 'staff.wa_list($1, $2, $3)', [q.filter, q.page]));
  });

  app.get<{ Params: { id: string } }>('/admin/v1/whatsapp/conversations/:id', limit, async (req) => {
    const th = tokenHashOf(req);
    const q = parse(AdminWaThreadQuery, req.query);
    return AdminWaThreadAnswer.parse(await json(th, 'staff.wa_thread($1, $2, $3)', [idOf(req), q.before ?? null]));
  });

  // The page fetches it (the guard header is needed) and shows it from a blob: URL; opened directly it is a download.
  app.get<{ Params: { id: string } }>('/admin/v1/whatsapp/messages/:id/file', limit, async (req, reply) => {
    const th = tokenHashOf(req);
    const rows = await staffCall(pool, th, (c) => c.query<{ mime: string; data: Uint8Array }>('SELECT mime, data FROM staff.wa_media($1, $2)', [th, idOf(req)]));
    const f = rows[0];
    const ext = f ? EXTENSIONS[f.mime] : undefined;
    if (!f || ext === undefined) throw new AdminError(404, 'not_found');
    return reply
      .header('content-type', f.mime)
      .header('content-disposition', `attachment; filename="whatsapp-${req.params.id.slice(0, 8).toLowerCase()}.${ext}"`)
      .header('x-content-type-options', 'nosniff')
      .send(Buffer.from(f.data));
  });

  app.post<{ Params: { id: string } }>('/admin/v1/whatsapp/conversations/:id/read', limit, async (req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminWaReadBody, req.body);
    await json(th, 'staff.wa_mark_read($1, $2, $3::timestamptz)', [idOf(req), b.upTo]);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/admin/v1/whatsapp/conversations/:id/reply', limit, async (req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminWaReplyBody, req.body);
    return AdminWaReplyAnswer.parse({ data: await json(th, 'staff.wa_reply_once($1, $2, $3, $4, $5)', [b.clientEventId, idOf(req), b.answersId, b.text]) });
  });

  app.post<{ Params: { id: string } }>('/admin/v1/whatsapp/conversations/:id/bot', limit, async (req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminWaBotBody, req.body);
    return AdminWaBotAnswer.parse({ data: await json(th, 'staff.wa_set_bot_once($1, $2, $3, $4)', [b.clientEventId, idOf(req), b.paused]) });
  });

  app.post<{ Params: { id: string } }>('/admin/v1/whatsapp/conversations/:id/delete', limit, async (req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminWaDeleteBody, req.body);
    return AdminWaDeleteAnswer.parse({ data: await json(th, 'staff.wa_delete_once($1, $2, $3, $4)', [b.clientEventId, idOf(req), b.reason]) });
  });
}
