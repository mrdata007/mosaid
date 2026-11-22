import { createHash } from 'node:crypto';
import { PricingMarket, PricingRequest, PvUpload } from '@erp/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DbConn } from '../db.js';
import { ApiError, mapDbError } from '../errors.js';
import { enterAsCaller, inTransaction, type ExecDeps } from '../executor.js';
import { sessionToken, type WebCookies } from '../http.js';
import { consultationKey } from '../notices/pv.js';
import { estimateCentimes } from './amounts.js';
import { getCalibratedTenderPriors } from './priors.js';
import { MarchesError, readPv, worker } from './worker.js';

const maxBytes = 20 * 1024 * 1024;
const gates = { pv: 'tender_notices.ingest_pv', priors: 'tender_notices.list', cost: 'tenders.auto_cost_cps' } as const;
type Mode = keyof typeof gates;

async function catalog(conn: DbConn) {
  // Caller/RLS applies to the live CMUP view, unit conversions and confirmed purchase descriptions.
  // No price from an invoice enters the cost model. The database returns exact numeric strings.
  const rows = await conn.query(
    `SELECT i.id, i.name, u.code AS "baseUnit", cm.cmup_centimes::text AS cmup,
       coalesce((SELECT jsonb_object_agg(cu.code,cv.factor_to_base::text)
         FROM public.item_unit_conversions cv JOIN public.units cu ON cu.id=cv.unit_id
         WHERE cv.item_id=i.id),'{}'::jsonb) AS conversions,
       coalesce((SELECT jsonb_agg(d.description) FROM (
         SELECT DISTINCT l.description FROM public.supplier_invoice_lines l
         JOIN public.supplier_invoices si ON si.id=l.supplier_invoice_id
         WHERE l.item_id=i.id AND si.status='confirmed' AND si.kind='invoice' AND nullif(btrim(l.description),'') IS NOT NULL
         ORDER BY l.description) d),'[]'::jsonb) AS aliases
     FROM public.items i JOIN public.units u ON i.base_unit_id=u.id
     LEFT JOIN public.item_cmup cm ON cm.item_id=i.id WHERE i.active ORDER BY i.id`,
  );
  const [company] = await conn.query<{ basis: string; companyId: string }>(
    'SELECT app.company_cost_basis() AS basis, app.current_company_id() AS "companyId"',
  );
  const model = process.env.MARCHES_VECTOR_MODEL_ID;
  let storedVectors: Record<string, string> | undefined;
  if (model) {
    const [index] = await conn.query<{ ready: boolean }>(
      "SELECT to_regclass('app.marches_catalog_vectors') IS NOT NULL AS ready",
    );
    if (!index?.ready || !process.env.MARCHES_EMBEDDING_MODEL) throw new MarchesError(503, 'vector_index_unavailable');
    // Optional deployment view over a pgvector index, scoped to the live catalog and encoder.
    const vectors = await conn.query<{ designation: string; embedding: string }>(
      `SELECT v.designation, v.embedding::text AS embedding FROM app.marches_catalog_vectors v
       JOIN public.items i ON i.id=v.item_id AND i.company_id=v.company_id
       WHERE v.company_id=app.current_company_id() AND v.model_id=$1 AND i.active`,
      [model],
    );
    storedVectors = Object.fromEntries(vectors.map((v) => [v.designation, v.embedding]));
  }
  return { catalog: rows, basis: company!.basis, companyId: company!.companyId, storedVectors };
}

export function registerMarchesRoutes(app: FastifyInstance, deps: ExecDeps & { cookies: WebCookies; uploadIpMax: number }) {
  const config = { rateLimit: { max: deps.uploadIpMax, timeWindow: 60_000 } };
  async function asCaller<T>(req: FastifyRequest, mode: Mode, use: (conn: DbConn) => Promise<T>) {
    const token = sessionToken(req, deps.cookies);
    if (!token) throw new ApiError(401, 'no_session');
    return inTransaction(deps.pool, async (conn) => {
      await enterAsCaller(conn, deps, token, { name: gates[mode], shop: false, stepUp: false }, undefined, {
        requireFullPlan: mode !== 'priors',
      });
      await conn.query('SELECT app.require_permission($1)', [mode === 'priors' ? 'tenders.view' : 'tenders.manage']);
      if (mode === 'cost') {
        await conn.query("SELECT app.require_permission('costs.view')");
        const [r] = await conn.query<{ allowed: boolean }>('SELECT app.can_see_stock_value() AS allowed');
        if (!r?.allowed) throw new ApiError(403, 'forbidden_role');
      }
      return use(conn);
    });
  }
  app.addContentTypeParser(
    ['application/pdf', 'text/html', 'application/octet-stream'],
    { parseAs: 'buffer', bodyLimit: maxBytes },
    (_req, bytes, done) => done(null, bytes),
  );
  app.addHook('onSend', async (_req, reply, body) => {
    reply.header('Cache-Control', 'no-store');
    return body;
  });
  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    const known = err instanceof MarchesError || err instanceof ApiError ? err : mapDbError(err);
    if (known) return reply.code(known.status).send({ code: known.code });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ code: 'invalid_request' });
    return reply.code(500).send({ code: 'internal' });
  });
  for (const prefix of ['/v1', '/api/v1']) {
    app.post(
      prefix + '/pmmp/ingest-pv',
      {
        config,
        bodyLimit: maxBytes,
        onRequest: async (req) => {
          await asCaller(req, 'pv', async () => undefined);
        },
      },
      async (req) => {
        const { html, ...metadata } =
          req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)
            ? (req.body as Record<string, unknown>)
            : {};
        const query = req.query as Record<string, unknown>;
        if (Object.keys(metadata).some((k) => k in query)) throw new MarchesError(400, 'duplicate_metadata');
        const input = PvUpload.safeParse({ ...metadata, ...query });
        const raw = Buffer.isBuffer(req.body) ? req.body : typeof html === 'string' ? Buffer.from(html) : null;
        if (!input.success || !raw?.length) throw new MarchesError(400, 'invalid_input');
        const m = input.data,
          key = consultationKey(m);
        const parsed = await readPv(raw, {
          ...key,
          category: m.category,
          region: m.regionCode,
          buyer: m.buyerName,
          openingDate: m.openingDate,
          estimateHt: m.estimateHt,
          vatRateBp: m.vatRateBp,
          amountBasis: m.amountBasis,
          awardMethod: m.awardMethod,
        });
        return asCaller(req, 'pv', async (conn) => {
          const [r] = await conn.query<{ id: string }>('SELECT app.save_tender_pv($1,$2,$3)::text AS id', [
            JSON.stringify(parsed.meta),
            raw,
            JSON.stringify(parsed.lots),
          ]);
          const priors = await getCalibratedTenderPriors(
            conn,
            parsed.meta.category,
            key.org,
            parsed.meta.region,
            BigInt(parsed.lots[0]!.estimateHtCentimes),
          );
          return { archiveId: r!.id, sha256: createHash('sha256').update(raw).digest('hex'), ...parsed, priors };
        });
      },
    );
    app.get(prefix + '/pmmp/priors', { config }, async (req) => {
      const input = PricingMarket.strict().safeParse(req.query);
      if (!input.success) throw new MarchesError(400, 'invalid_input');
      const m = input.data;
      return asCaller(req, 'priors', (conn) =>
        getCalibratedTenderPriors(conn, m.category, m.orgAcronyme, m.regionCode, readEstimate(m.estimateHt)),
      );
    });
    app.post(
      prefix + '/tenders/auto-cost-cps',
      {
        config,
        bodyLimit: maxBytes,
        onRequest: async (req) => {
          await asCaller(req, 'cost', async () => undefined);
        },
      },
      async (req) => {
        const input = PricingRequest.safeParse(req.query);
        if (!input.success || !Buffer.isBuffer(req.body) || req.body.subarray(0, 5).toString() !== '%PDF-') {
          throw new MarchesError(400, 'invalid_input');
        }
        const m = input.data,
          estimate = readEstimate(m.estimateHt);
        const market = await asCaller(req, 'cost', async (conn) => ({
          ...(await catalog(conn)),
          priors: await getCalibratedTenderPriors(conn, m.category, m.orgAcronyme, m.regionCode, estimate),
        }));
        return worker({
          operation: 'cost',
          file: req.body.toString('base64'),
          spec: { ...m, estimateHtCentimes: estimate.toString() },
          ...market,
        });
      },
    );
  }
}

function readEstimate(text: string) {
  try {
    return estimateCentimes(text);
  } catch {
    throw new MarchesError(400, 'invalid_estimate_ht');
  }
}
