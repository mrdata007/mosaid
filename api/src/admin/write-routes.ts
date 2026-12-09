// Company writes (plan §5, slice A5, migration 0207): plan (trial extension, active, suspend / lift),
// construction pack, sector, AI switch, AI budget, storage quota.
// D1-bis: no step-up, EXCEPT the staff PIN (1494) for suspending a company and for the payment account; every body carries a clientEventId (replay-safe) and a reason (10-500
// characters, written to the journal). The rules are checked here first (admin/core, shared with the
// server CLIs) and again by the database: staff._require (session, role: exploitation; to or from
// 'locked', or leaving 'active' = admin, QA STOP 2 F2) -> _event_begin -> the existing app.admin_* function -> _audit -> _event_done,
// in one transaction. A refusal for the role is recorded (staffCall -> staff.note_refused).
import {
  ADMIN_COOKIE,
  AdminAddAiDocPackBody,
  AdminAddSectorBody,
  AdminAiBudgetBody,
  AdminAiSwitchBody,
  AdminSetPackBody,
  AdminSetPlanBody,
  AdminSetPlanTierBody,
  AdminStorageQuotaBody,
  AdminPaymentAccountBody,
  AdminWriteAnswer,
  type z,
} from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sha256hex } from '../auth/session.js';
import type { DbPool } from '../db.js';
import { cookieValue } from '../http.js';
import type { AdminConfig } from './config.js';
import { checkBudget, checkDocSwitch } from './core/ai-switch.js';
import { checkPlanChange } from './core/plan.js';
import { guardPin, requireStaffPin } from './pin-gate.js';
import { AdminError, staffCall } from './tx.js';

export interface AdminWriteDeps {
  pool: DbPool;
  config: AdminConfig;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parse<S extends z.ZodType>(schema: S, v: unknown): z.output<S> {
  const r = schema.safeParse(v ?? {});
  if (!r.success) throw new AdminError(400, 'invalid_input');
  return r.data;
}

/** A shared rule (admin/core) refused the value: 400 invalid_input, before the database. */
function rule(check: () => void): void {
  try {
    check();
  } catch {
    throw new AdminError(400, 'invalid_input');
  }
}

function tokenHashOf(req: FastifyRequest): string {
  const token = cookieValue(req, ADMIN_COOKIE);
  if (!token) throw new AdminError(401, 'no_session');
  return sha256hex(token);
}

function companyId(req: FastifyRequest<{ Params: { id: string } }>): string {
  if (!UUID_RE.test(req.params.id)) throw new AdminError(404, 'not_found');
  return req.params.id;
}

export function registerAdminWriteRoutes(app: FastifyInstance, deps: AdminWriteDeps): void {
  const { pool, config } = deps;
  const writeLimit = { rateLimit: { max: config.ipMax, timeWindow: 60_000 } };

  /** One staff.*_once call: (token hash, event, company, ...args, reason) -> { data }. */
  const run = async (th: string, fn: string, args: unknown[]) => {
    const params = [th, ...args];
    const marks = params.map((_v, i) => `$${i + 1}`).join(', ');
    const rows = await staffCall(pool, th, (c) => c.query<{ r: Record<string, unknown> }>(`SELECT staff.${fn}(${marks}) AS r`, params));
    return AdminWriteAnswer.parse({ data: rows[0]?.r ?? {} });
  };

  type Req = FastifyRequest<{ Params: { id: string } }>;

  // Suspending a company (state 'locked') is a high-stakes action: role admin, then the staff PIN (migration 1494,
  // staff.set_plan_pinned asks both inside the database). Every other plan move runs as before.
  app.post<{ Params: { id: string } }>('/admin/v1/companies/:id/plan', { config: writeLimit }, async (req: Req, reply: FastifyReply) => {
    const th = tokenHashOf(req);
    const b = parse(AdminSetPlanBody, req.body);
    const id = companyId(req);
    rule(() => checkPlanChange({ state: b.state, trialDays: b.trialDays }));
    return guardPin(pool, th, reply, () => run(th, 'set_plan_pinned', [b.clientEventId, id, b.state, b.trialDays, b.reason]));
  });

  app.post<{ Params: { id: string } }>('/admin/v1/companies/:id/pack', { config: writeLimit }, async (req: Req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminSetPackBody, req.body);
    const id = companyId(req);
    return run(th, 'set_construction_pack_once', [b.clientEventId, id, b.on, b.reason]);
  });

  app.post<{ Params: { id: string } }>('/admin/v1/companies/:id/sector', { config: writeLimit }, async (req: Req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminAddSectorBody, req.body);
    const id = companyId(req);
    return run(th, 'add_sector_once', [b.clientEventId, id, b.sector, b.reason]);
  });

  app.post<{ Params: { id: string } }>('/admin/v1/companies/:id/ai-switch', { config: writeLimit }, async (req: Req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminAiSwitchBody, req.body);
    const id = companyId(req);
    rule(() => checkDocSwitch({ docType: b.docType, enabled: b.enabled, model: b.model, packVersion: b.packVersion, docSector: b.docSector }));
    // 0697: the real-company flag goes to the database, which applies the tender agent's test-company rule
    return run(th, 'set_ai_switch_once', [b.clientEventId, id, b.docType, b.enabled, b.model, b.packVersion, b.docSector, b.reason, b.realCompany]);
  });

  app.post<{ Params: { id: string } }>('/admin/v1/companies/:id/ai-budget', { config: writeLimit }, async (req: Req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminAiBudgetBody, req.body);
    const id = companyId(req);
    rule(() => checkBudget(b.limitMicroUsd));
    return run(th, 'set_ai_budget_once', [b.clientEventId, id, b.limitMicroUsd, b.reason]);
  });

  app.post<{ Params: { id: string } }>('/admin/v1/companies/:id/storage-quota', { config: writeLimit }, async (req: Req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminStorageQuotaBody, req.body);
    const id = companyId(req);
    return run(th, 'set_storage_quota_once', [b.clientEventId, id, b.quotaBytes, b.reason]);
  });

  // Mosaid's own payment account, the same for every client. Only platform admins can change it.
  // High-privilege: where every client pays Mosaid. Role admin, then the staff PIN (checked before the handler).
  app.post('/admin/v1/payment-account', { config: writeLimit, preHandler: requireStaffPin(pool, { minRole: 'admin' }) }, async (req: FastifyRequest) => {
    const b = parse(AdminPaymentAccountBody, req.body);
    return run(tokenHashOf(req), 'set_payment_account_once', [b.clientEventId, b.rib, b.holder, b.bank, b.reason]);
  });

  // plans
  app.post<{ Params: { id: string } }>('/admin/v1/companies/:id/plan-tier', { config: writeLimit }, async (req: Req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminSetPlanTierBody, req.body);
    const id = companyId(req);
    return run(th, 'set_plan_tier_once', [b.clientEventId, id, b.tier, b.reason]);
  });

  app.post<{ Params: { id: string } }>('/admin/v1/companies/:id/ai-doc-pack', { config: writeLimit }, async (req: Req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminAddAiDocPackBody, req.body);
    const id = companyId(req);
    return run(th, 'add_ai_doc_pack_once', [b.clientEventId, id, b.packs, b.reason]);
  });
}
