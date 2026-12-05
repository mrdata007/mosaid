// Create a company, give an access sheet, convert a demo request (plan §5 / §7, slice A8, migration 0209).
//   POST /admin/v1/companies                     admin   { clientEventId, reason, companyName, owner, admin }
//   POST /admin/v1/companies/:id/sheet           admin   { clientEventId, reason, userId }
//   POST /admin/v1/demo-requests/:id/convert     admin   { clientEventId, reason, companyName, owner, admin }
// admin: null (1360) = one person: the owner sets Mosaid up himself, ONE seat (owner role), his sheet at once.
//   GET  /admin/v1/owners-not-activated?days=    lecture owners who never activated their seat (phone masked)
// The three writes exist only when the program holds PIN_PEPPER (port !== null); otherwise they answer 404
// and GET /session says onboarding: false (the screens hide their buttons).
// The answer carries the access sheet ONCE. A replay answers sheet: null ("déjà créé — réimprimer une
// fiche"). Neither the password nor its hash is ever logged: bodies are not logged (server.ts redaction),
// the answer is not logged, the database keeps the hash only in auth.credentials (0209 header).
// Owner seat: the screen tells staff to call the owner back on his known number first; the reason says so.
// 1380: with `activation: { to }` (a demo request, the program holding the Brevo settings) NO sheet is made: the seat
// sleeps and the person gets an e-mailed activation LINK instead (activation.ts, activation-routes.ts). The answer says
// whether the mail left (sent / not_sent) and never carries the token; "non envoyé" is cured by "Renvoyer le lien".
import {
  ADMIN_COOKIE,
  AdminConvertDemoBody,
  AdminCreateCompanyAnswer,
  AdminCreateCompanyBody,
  AdminIssueSheetAnswer,
  AdminIssueSheetBody,
  AdminSleepingOwnersAnswer,
  AdminSleepingOwnersQuery,
  type z,
} from '@erp/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sha256hex } from '../auth/session.js';
import { companyAlertText, isTestCompanyName, type LeadAlert } from '../lead-alert.js';
import type { DbPool } from '../db.js';
import { cookieValue } from '../http.js';
import type { AdminConfig } from './config.js';
import type { AccessSheetOut, OnboardingPort } from './onboarding-port.js';
import { AdminError, staffCall } from './tx.js';
import { deliverLink, maskEmail, mintToken } from './activation.js';
import type { ActivationMailer } from './activation-mail.js';

export interface AdminOnboardingDeps {
  pool: DbPool;
  config: AdminConfig;
  /** null = no PIN_PEPPER: the three writes are not registered (404). */
  port: OnboardingPort | null;
  /** Phone alert for a NEW company (not a replay, not a test-named one). Absent = none. */
  alert?: LeadAlert;
  /** 1380: the activation e-mail sender; null = no provider (the link mode answers 409 mail_unavailable). */
  activationMailer?: ActivationMailer | null;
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

function idParam(req: FastifyRequest<{ Params: { id: string } }>): string {
  if (!UUID_RE.test(req.params.id)) throw new AdminError(404, 'not_found');
  return req.params.id.toLowerCase();
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());

export function registerAdminOnboardingRoutes(app: FastifyInstance, deps: AdminOnboardingDeps): void {
  const { pool, config, port, alert } = deps;
  const mailer = deps.activationMailer ?? null;
  const readLimit = { rateLimit: { max: config.ipMax, timeWindow: 60_000 } };
  // A sheet is a credential: the same per-IP budget as login, the phone reveal and the export.
  const sheetLimit = { rateLimit: { max: config.loginIpMax, timeWindow: 60_000 } };
  const withUrl = (s: AccessSheetOut | null) => (s === null ? null : { appUrl: config.appUrl, ...s });

  app.get('/admin/v1/owners-not-activated', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const q = parse(AdminSleepingOwnersQuery, req.query);
    const rows = await staffCall(pool, th, (c) =>
      c.query<Record<string, unknown>>(
        `SELECT company_id::text AS company_id, company_name, owner_user_id::text AS owner_user_id, owner_name, owner_phone_masked, member_since
           FROM staff.owners_not_activated($1, $2)`,
        [th, q.days],
      ),
    );
    return AdminSleepingOwnersAnswer.parse({
      rows: rows.map((r) => ({
        companyId: r.company_id,
        companyName: r.company_name,
        ownerUserId: r.owner_user_id,
        ownerName: r.owner_name,
        ownerPhoneMasked: r.owner_phone_masked ?? null,
        memberSince: iso(r.member_since),
      })),
    });
  });

  if (port === null) return;

  // QA STOP 5 S5-1: the sheet password is hashed (argon2, costly) before the database call that checks the
  // session and role. A cheap session read first, so a bad cookie or a lecture / exploitation session is
  // refused without any hashing; the 0209 functions still check the same again (the rule stays in the database).
  // Thrown inside staffCall, so a wrong role is recorded (auth_events 'refused') as a database refusal is.
  const requireAdmin = async (th: string): Promise<void> => {
    await staffCall(pool, th, async (c) => {
      const rows = await c.query<{ role: string; must_change_password: boolean }>('SELECT role, must_change_password FROM staff.session($1)', [th]);
      const s = rows[0];
      if (!s) throw new AdminError(401, 'no_session');
      if (s.must_change_password) throw new AdminError(403, 'password_change_required');
      if (s.role !== 'admin') throw new AdminError(403, 'forbidden_role');
    });
  };

  const create = async (th: string, b: z.output<typeof AdminCreateCompanyBody>, demoRequestId?: string) => {
    await requireAdmin(th);
    // 1380: the link mode needs a demo request (its e-mail) and a mail provider
    if (b.activation && !demoRequestId) throw new AdminError(400, 'invalid_input');
    if (b.activation && !mailer?.live) throw new AdminError(409, 'mail_unavailable');
    const minted = b.activation ? mintToken() : null;
    const out = await staffCall(pool, th, (c) =>
      port.createCompany(c, {
        tokenHash: th,
        clientEventId: b.clientEventId,
        reason: b.reason,
        company: { name: b.companyName },
        owner: b.owner,
        admin: b.admin,
        outsideVat: b.outsideVat === true,
        ...(demoRequestId ? { demoRequestId } : {}),
        ...(b.activation && minted ? { activation: { tokenHash: minted.hash, to: b.activation.to } } : {}),
      }),
    );
    // a NEW company (not a replay: a replay answers neither a sheet nor a link recipient): one alert
    const isNew = out.replay !== true && (Boolean(out.sheet) || Boolean(out.activation));
    if (isNew && !isTestCompanyName(b.companyName)) alert?.(companyAlertText(b.companyName), { tags: 'tada' });
    // after the commit: the mail (a failure leaves "non envoyé", never an error here)
    let activation: { userId: string; status: 'sent' | 'not_sent'; expiresAt: string; sentAt: string | null; emailMasked: string } | null = null;
    if (out.activation && minted && mailer) {
      const d = await deliverLink({ pool, mailer, appUrl: config.appUrl }, out.activation, out.activation.company, minted.token);
      activation = {
        userId: out.activation.userId,
        status: d.sent ? 'sent' : 'not_sent',
        expiresAt: out.activation.expiresAt,
        sentAt: d.sent ? new Date().toISOString() : null,
        emailMasked: maskEmail(out.activation.email),
      };
    }
    const { activation: _recipient, replay: _replay, ...rest } = out;
    return AdminCreateCompanyAnswer.parse({
      data: { ...rest, sheet: withUrl(out.sheet), ...(b.activation ? { activation } : {}) },
    });
  };

  app.post('/admin/v1/companies', { config: sheetLimit }, async (req) => {
    const th = tokenHashOf(req);
    return create(th, parse(AdminCreateCompanyBody, req.body));
  });

  app.post<{ Params: { id: string } }>('/admin/v1/demo-requests/:id/convert', { config: sheetLimit }, async (req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminConvertDemoBody, req.body);
    return create(th, b, idParam(req));
  });

  app.post<{ Params: { id: string } }>('/admin/v1/companies/:id/sheet', { config: sheetLimit }, async (req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminIssueSheetBody, req.body);
    const companyId = idParam(req);
    await requireAdmin(th);
    const out = await staffCall(pool, th, (c) =>
      port.issueSheet(c, { tokenHash: th, clientEventId: b.clientEventId, reason: b.reason, companyId, userId: b.userId }),
    );
    return AdminIssueSheetAnswer.parse({ data: { companyId: out.companyId, userId: out.userId, sheet: withUrl(out.sheet) } });
  });
}
