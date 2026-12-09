// Per-company module switches (migration 1494): BTP / chantiers, Marchés publics, Facturation électronique UBL 2.1,
// Paie / CNSS, Multi-dépôts. No row = ON: every existing company keeps everything.
//   GET  /admin/v1/companies/:id/modules  lecture       the five switches of one company
//   GET  /admin/v1/modules?search=&page=  lecture       every company x every module (50 a page)
//   POST /admin/v1/companies/:id/modules  exploitation  { clientEventId, reason, module, enabled }
//        turning a module OFF also needs the staff PIN (checked by the database function itself: 403 pin_required).
// Same steps as every staff write: session, role, replay-safe event, journal row with before / after.
import type { z } from '@erp/contract';
import { ADMIN_COOKIE } from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  AdminCompanyModulesAnswer,
  AdminModulesMatrixAnswer,
  AdminModulesQuery,
  AdminSetModuleAnswer,
  AdminSetModuleBody,
} from '../../../contract/src/admin-flags.js';
import { sha256hex } from '../auth/session.js';
import type { DbPool } from '../db.js';
import { cookieValue } from '../http.js';
import type { AdminConfig } from './config.js';
import { guardPin } from './pin-gate.js';
import { AdminError, staffCall } from './tx.js';

export interface AdminFlagsDeps {
  pool: DbPool;
  config: AdminConfig;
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

export function registerAdminFlagsRoutes(app: FastifyInstance, deps: AdminFlagsDeps): void {
  const { pool, config } = deps;
  const readLimit = { rateLimit: { max: config.ipMax, timeWindow: 60_000 } };
  const writeLimit = { rateLimit: { max: config.ipMax, timeWindow: 60_000 } };
  type Req = FastifyRequest<{ Params: { id: string } }>;
  const companyId = (req: Req): string => {
    if (!UUID_RE.test(req.params.id)) throw new AdminError(404, 'not_found');
    return req.params.id;
  };

  app.get<{ Params: { id: string } }>('/admin/v1/companies/:id/modules', { config: readLimit }, async (req: Req) => {
    const th = tokenHashOf(req);
    const id = companyId(req);
    const rows = await staffCall(pool, th, (c) => c.query<{ r: unknown }>('SELECT staff.company_modules_get($1, $2) AS r', [th, id]));
    return AdminCompanyModulesAnswer.parse(rows[0]?.r);
  });

  app.get('/admin/v1/modules', { config: readLimit }, async (req: FastifyRequest) => {
    const th = tokenHashOf(req);
    const q = parse(AdminModulesQuery, req.query);
    const rows = await staffCall(pool, th, (c) =>
      c.query<{ id: string; name: string; modules: unknown; total: unknown }>('SELECT id::text AS id, name, modules, total::int AS total FROM staff.company_modules_list($1, $2, $3)', [
        th,
        q.search ?? null,
        q.page,
      ]),
    );
    return AdminModulesMatrixAnswer.parse({ total: Number(rows[0]?.total ?? 0), rows: rows.map((r) => ({ id: r.id, name: r.name, modules: r.modules })) });
  });

  app.post<{ Params: { id: string } }>('/admin/v1/companies/:id/modules', { config: writeLimit }, async (req: Req, reply: FastifyReply) => {
    const th = tokenHashOf(req);
    const b = parse(AdminSetModuleBody, req.body);
    const id = companyId(req);
    const out = await guardPin(pool, th, reply, async () => {
      const rows = await staffCall(pool, th, (c) =>
        c.query<{ r: Record<string, unknown> }>('SELECT staff.set_company_module_once($1, $2, $3, $4, $5, $6) AS r', [th, b.clientEventId, id, b.module, b.enabled, b.reason]),
      );
      return AdminSetModuleAnswer.parse({ data: rows[0]?.r ?? {} });
    });
    return out;
  });
}
