import {
  ProcurementAllocation,
  ProcurementBid,
  ProcurementCosts,
  ProcurementCps,
  ProcurementPriorQuery,
  ProcurementPriors,
  ProcurementPvInput,
  ProcurementUpload,
  PvPublication,
  z,
} from '@erp/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Session } from '../executor.js';
import type { DbConn } from '../db.js';
import { ApiError } from '../errors.js';
import { enterAsCaller, inTransaction, type ExecDeps } from '../executor.js';
import { sessionToken } from '../http.js';
import { compute, type ProcurementConnection } from './client.js';

type Cookies = Parameters<typeof sessionToken>[1];
const maxFile = 12 * 1024 * 1024;
// These start new Marchés work. Historical tender reads keep their own read/export entitlements.
const permissions = {
  'tenders.ingest_pv': 'tenders.manage',
  'tenders.procurement_priors': 'tenders.view',
  'tenders.auto_cost_cps': 'costs.view',
  'tenders.optimize_bid': 'costs.view',
} as const;
type ProcurementOp = keyof typeof permissions;

function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const value = schema.safeParse(input);
  if (!value.success) throw new ApiError(400, 'invalid_input');
  return value.data;
}

export function registerProcurement(app: FastifyInstance, deps: ExecDeps, cookies: Cookies, service?: ProcurementConnection) {
  function asCaller<T>(
    req: FastifyRequest,
    op: ProcurementOp,
    work: (conn: DbConn, session: Session) => Promise<T>,
  ) {
    const token = sessionToken(req, cookies);
    if (!token) throw new ApiError(401, 'no_session');
    return inTransaction(deps.pool, async (conn) => {
      const { session } = await enterAsCaller(
        conn,
        deps,
        token,
        { name: op, stepUp: false, shop: false },
        {},
        { requireFullPlan: true },
      );
      const permission = permissions[op];
      await conn.query("SELECT app.require_permission('tenders.view'), app.require_permission($1)", [permission]);
      if (permission === 'costs.view') {
        const rows = await conn.query<{ allowed: boolean }>('SELECT app.can_see_stock_value() AS allowed');
        if (!rows[0]?.allowed) throw new ApiError(403, 'forbidden_role');
      }
      return work(conn, session);
    });
  }
  const caller = (req: FastifyRequest, op: ProcurementOp) => asCaller(req, op, async (_, s) => s);
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('Cache-Control', 'no-store').header('Cross-Origin-Resource-Policy', 'same-origin');
    return payload;
  });
  app.addHook('onRequest', async (req) => {
    if (!sessionToken(req, cookies)) throw new ApiError(401, 'no_session');
  });
  // As on file imports, resolve the session after the IP rate limit and before Fastify reads the body.
  // The handler checks it again under the caller's role after the upload.
  app.addHook('preParsing', async (req, _reply, payload) => {
    if (req.method === 'POST') {
      const token = sessionToken(req, cookies);
      const session = token ? await inTransaction(deps.pool, (conn) => deps.sessions(conn, token)) : null;
      if (!session) throw new ApiError(401, 'no_session');
    }
    return payload;
  });
  app.addContentTypeParser(
    ['application/pdf', 'text/html', 'application/octet-stream', 'application/msword',
     'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    { parseAs: 'buffer', bodyLimit: maxFile },
    (_req, body, done) => done(null, body),
  );
  const options = { bodyLimit: 34 * 1024 * 1024, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };
  async function ingest(req: FastifyRequest, input: z.output<typeof ProcurementPvInput>) {
    const { clientEventId, ...document } = input;
    const who = await caller(req, 'tenders.ingest_pv');
    const publication = await compute(service, who, '/api/v1/pmmp/ingest-pv', PvPublication, document);
    const saved = await asCaller(req, 'tenders.ingest_pv', async (conn, session) => {
      if (session.companyId !== who.companyId || session.userId !== who.userId) throw new ApiError(403, 'forbidden_role');
      const rows = await conn.query<{ receipt: { id: string; persistence: string } }>(
        'SELECT app.procurement_record_pv($1,$2::jsonb) AS receipt',
        [clientEventId, JSON.stringify(publication)],
      );
      return rows[0]!.receipt;
    });
    return { ...saved, publication };
  }
  app.post('/api/v1/pmmp/ingest-pv', options, (req) => ingest(req, parse(ProcurementPvInput, req.body)));
  app.post('/tenders/ingest-pv-file', { ...options, bodyLimit: maxFile }, async (req) => {
    const { noticeId, ...meta } = parse(ProcurementUpload, req.query);
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new ApiError(400, 'invalid_input');
    const notice = noticeId
      ? await asCaller(req, 'tenders.ingest_pv', async (conn) => {
          const rows = await conn.query<{
            consultation_url: string;
            estimate: string | null;
            category: 'TRAVAUX' | 'SERVICES' | 'FOURNITURES' | null;
            valid: boolean;
          }>(
            `
        SELECT n.official_url AS consultation_url,
          ((CASE WHEN l.id IS NOT NULL THEN l.estimate_centimes ELSE n.estimate_centimes END)::numeric / 100)::text AS estimate,
          upper(coalesce(l.nature,n.nature)::text) AS category,
          (l.id IS NOT NULL OR ($2=1 AND NOT EXISTS (SELECT FROM public.tender_notice_lots x WHERE x.notice_id=n.id))) AS valid
        FROM public.tender_notices n LEFT JOIN public.tender_notice_lots l ON l.notice_id=n.id AND l.lot_no=$2 WHERE n.id=$1`,
            [noticeId, Number(meta.lot)],
          );
          if (!rows[0]?.valid) throw new ApiError(400, 'invalid_input');
          return rows[0];
        })
      : null;
    return ingest(
      req,
      parse(ProcurementPvInput, {
        ...(notice?.category && { category: notice.category }),
        ...(notice?.estimate && { estimate: notice.estimate, basis: 'TTC' }),
        ...meta,
        ...(notice && { consultation_url: notice.consultation_url }),
        pv: { file_base64: req.body.toString('base64') },
      }),
    );
  });
  app.get('/api/v1/pmmp/priors', options, async (req) => {
    const who = await caller(req, 'tenders.procurement_priors');
    const query = parse(ProcurementPriorQuery, req.query);
    return compute(service, who, '/api/v1/pmmp/priors?' + new URLSearchParams(query).toString(), ProcurementPriors);
  });
  app.post('/api/v1/tenders/auto-cost-cps', options, async (req) => {
    const who = await caller(req, 'tenders.auto_cost_cps');
    return compute(service, who, '/api/v1/tenders/auto-cost-cps', ProcurementCosts, parse(ProcurementCps, req.body));
  });
  app.post('/api/v1/tenders/optimize-bid', options, async (req) => {
    const who = await caller(req, 'tenders.optimize_bid');
    const result = await compute(
      service,
      who,
      '/api/v1/tenders/optimize-bid',
      ProcurementAllocation,
      parse(ProcurementBid, req.body),
    );
    const summary = result.allocation?.submission_summary;
    if (summary && result.allocation) {
      const lines = result.allocation.lines;
      const match = await asCaller(req, 'tenders.optimize_bid', async (conn) =>
        conn.query<{ ok: boolean }>(
          `
        WITH lines AS (SELECT (tva_rate*100)::int rate, round(quantity*unit_price_ht*100)::bigint cents
          FROM jsonb_to_recordset($1::jsonb) x(quantity numeric,unit_price_ht numeric,tva_rate numeric)),
        native AS (SELECT rate,sum(cents)::bigint ht,app.bpde_vat_centimes(sum(cents)::bigint,rate) vat FROM lines GROUP BY rate),
        submitted AS (SELECT (tva_rate*100)::int rate, base_ht*100 ht, tva*100 vat FROM jsonb_to_recordset($2::jsonb) x(tva_rate numeric,base_ht numeric,tva numeric))
        SELECT NOT EXISTS (SELECT FROM native FULL JOIN submitted USING(rate) WHERE native.ht IS DISTINCT FROM submitted.ht OR native.vat IS DISTINCT FROM submitted.vat) AS ok`,
          [JSON.stringify(lines), JSON.stringify(summary.by_rate)],
        ),
      );
      if (!match[0]?.ok) throw new ApiError(502, 'procurement_invalid_response');
    }
    return result;
  });
}
