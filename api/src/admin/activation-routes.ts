// The activation link on the admin side (1380), besides its creation (onboarding-routes.ts, `activation: { to }`):
//   POST /admin/v1/companies/:id/activation/resend  admin    { clientEventId, reason, userId, email? }
//        "Renvoyer le lien": the seat's live link is revoked, a new one is made (7 days, a corrected address if given) and
//        mailed. At most 5 a day per seat; refused for a seat that finished its set-up (409 already_activated) or whose
//        access sheet is still valid. A replay of the same clientEventId makes nothing and answers activation: null.
//   GET  /admin/v1/activation?companies=<id>,<id>   lecture  the latest link of each seat of those companies:
//        Envoyé / Ouvert / Activé / Expiré / Non envoyé / Fiche, from our own records (no tracking pixel), the address masked.
// The token never appears in an answer, a journal row or a log: it exists in the mail only. Needs the program's Brevo
// settings to send (409 mail_unavailable otherwise); the status read needs nothing.
import {
  ACTIVATION_DAYS,
  ADMIN_COOKIE,
  AdminActivationAnswer,
  AdminActivationQuery,
  AdminResendActivationAnswer,
  AdminResendActivationBody,
  type z,
} from '@erp/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sha256hex } from '../auth/session.js';
import type { DbPool } from '../db.js';
import { cookieValue } from '../http.js';
import type { AdminConfig } from './config.js';
import type { ActivationMailer } from './activation-mail.js';
import { deliverLink, maskEmail, mintToken } from './activation.js';
import { AdminError, staffCall } from './tx.js';

export interface AdminActivationDeps {
  pool: DbPool;
  config: AdminConfig;
  mailer: ActivationMailer | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));

export function registerAdminActivationRoutes(app: FastifyInstance, deps: AdminActivationDeps): void {
  const { pool, config, mailer } = deps;
  const readLimit = { rateLimit: { max: config.ipMax, timeWindow: 60_000 } };
  // a link is a credential: the same per-IP budget as login and the access sheet
  const sendLimit = { rateLimit: { max: config.loginIpMax, timeWindow: 60_000 } };

  app.get('/admin/v1/activation', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const q = parse(AdminActivationQuery, req.query);
    const rows =
      q.companies.length === 0
        ? []
        : await staffCall(pool, th, (c) =>
            c.query<Record<string, unknown>>('SELECT * FROM staff.activation_statuses($1, $2::uuid[])', [th, q.companies]),
          );
    return AdminActivationAnswer.parse({
      rows: rows.map((r) => ({
        companyId: r.company_id,
        userId: r.user_id,
        personName: r.person_name,
        isOwner: r.is_owner === true,
        kind: r.kind,
        status: r.status,
        createdAt: iso(r.created_at),
        sentAt: isoOrNull(r.sent_at),
        openedAt: isoOrNull(r.opened_at),
        usedAt: isoOrNull(r.used_at),
        expiresAt: iso(r.expires_at),
        sendFailed: r.send_failed === true,
        emailMasked: String(r.email_masked ?? ''),
        setupDone: r.setup_done === true,
        resendsToday: Number(r.resends_today ?? 0),
        canResend: r.seat_open === true,
      })),
    });
  });

  app.post<{ Params: { id: string } }>('/admin/v1/companies/:id/activation/resend', { config: sendLimit }, async (req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminResendActivationBody, req.body);
    if (!UUID_RE.test(req.params.id)) throw new AdminError(404, 'not_found');
    const companyId = req.params.id.toLowerCase();
    if (!mailer?.live) throw new AdminError(409, 'mail_unavailable');
    const minted = mintToken();
    const r = await staffCall(pool, th, async (c) => {
      const rows = await c.query<{ r: Record<string, unknown> }>('SELECT staff.resend_activation_once($1, $2, $3, $4, $5, $6, $7, $8) AS r', [
        th,
        b.clientEventId,
        companyId,
        b.userId,
        minted.hash,
        ACTIVATION_DAYS,
        b.email ?? null,
        b.reason,
      ]);
      return rows[0]?.r ?? {};
    });
    const act = r.activation as Record<string, unknown> | undefined;
    // a replay of the same click: nothing new was made, no token exists to mail
    if (!act) return AdminResendActivationAnswer.parse({ data: { companyId, userId: b.userId, activation: null } });
    const who = {
      linkId: String(act.linkId),
      userId: String(act.userId),
      email: String(act.email),
      name: String(act.name),
      company: String(act.company),
      lang: act.lang === 'ar' ? ('ar' as const) : ('fr' as const),
      expiresAt: iso(act.expiresAt),
    };
    const d = await deliverLink({ pool, mailer, appUrl: config.appUrl }, who, who.company, minted.token);
    return AdminResendActivationAnswer.parse({
      data: {
        companyId,
        userId: b.userId,
        activation: {
          status: d.sent ? 'sent' : 'not_sent',
          expiresAt: who.expiresAt,
          sentAt: d.sent ? new Date().toISOString() : null,
          emailMasked: maskEmail(who.email),
          sendFailed: !d.sent,
        },
      },
    });
  });
}
