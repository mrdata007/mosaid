import { z } from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import { enterAsCaller, inTransaction, type ExecDeps } from '../executor.js';
import { sessionToken, type WebCookies } from '../http.js';
import { ApiError } from '../errors.js';
import { readUblSource } from './source.js';
import { EinvoiceError } from './types.js';
import { checkVatRounding } from './ubl.js';

/** Export from the issued legal snapshots under the existing invoices.get entitlement. */
export function registerUbl(app: FastifyInstance, deps: ExecDeps, cookies: WebCookies) {
  app.get<{ Params: { id: string } }>(
    '/v1/invoices/:id/ubl',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const token = sessionToken(req, cookies);
      if (!token) throw new ApiError(401, 'no_session');
      if (!z.uuid().safeParse(req.params.id).success) throw new ApiError(400, 'invalid_input');
      const source = await inTransaction(deps.pool, async (conn) => {
        await enterAsCaller(
          conn,
          deps,
          token,
          { name: 'invoices.get', shop: false, stepUp: false },
          { invoiceId: req.params.id },
        );
        const mod = await conn.query<{ enabled: boolean }>(`SELECT app.company_module_enabled('ubl') AS enabled`);
        if (!mod[0]?.enabled) throw new ApiError(403, 'module_disabled');
        // 1569: the shared reader refuses deposit content (einvoice_deposit_unsupported) before building a source.
        return readUblSource((sql, params) => conn.query(sql, params), req.params.id);
      }).catch((error: unknown) => {
        if (error instanceof EinvoiceError) return error;
        throw error;
      });
      if (source instanceof EinvoiceError) return reply.code(422).send({ code: source.code });
      if (!source) throw new ApiError(404, 'not_found');
      try {
        const { validatedInvoiceToUbl } = await import('./validate.js');
        const xml = await validatedInvoiceToUbl(source);
        const vatWarnings = source.vatRounding !== 'rate' ? checkVatRounding(source) : [];
        if (vatWarnings.length > 0) {
          reply.header(
            'X-Vat-Rounding-Warning',
            vatWarnings.map((w) => `${w.vatRateBp}:${w.diffCentimes > 0 ? '+' : ''}${w.diffCentimes}`).join(','),
          );
        }
        return reply
          .header('Cross-Origin-Resource-Policy', 'same-origin')
          .header('X-Content-Type-Options', 'nosniff')
          .header('Cache-Control', 'no-store')
          .header('X-Clearance-Status', 'VALIDATED_LOCAL')
          .header('Content-Disposition', 'attachment; filename="' + req.params.id + '.xml"')
          .type('application/xml')
          .send(xml);
      } catch (error) {
        if (error instanceof EinvoiceError) return reply.code(422).send({ code: error.code });
        throw error;
      }
    },
  );
}
