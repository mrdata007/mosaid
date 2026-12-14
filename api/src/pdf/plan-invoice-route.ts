// 1455: POST /v1/plan/invoices/:id/pdf -> { fileName, pdfBase64, bytes }: the owner downloads the RISMA invoice of one of his
// subscription payments (the invoice made when staff recorded the payment, 1391 / 1392).
// The data is read AS THE CALLER through plan.invoice_print (guard 'owner' in the executor, and app.subscription_invoice
// checks the owner and the company again in the database: another company's payment, or a non-owner, gets nothing). The
// PDF is drawn by the admin's own renderer (admin/invoice-pdf.ts) from the stored figures, so it is the same bytes as the
// staff's copy; it is answered in the response and never stored. A read-only or blocked company may still download it (plan.invoice_print is in PLAN_BLOCKED_ALLOW).
import { PlanInvoicePdfAnswer, z, type OpOutput, type planInvoicePrint } from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import { invoiceFileName, renderInvoice, type InvoiceData } from '../admin/invoice-pdf.js';
import type { DbPool } from '../db.js';
import { runOp, verifyOpAccess, type SessionResolver } from '../executor.js';
import { sessionToken, type WebCookies } from '../http.js';
import { REGISTRY } from '../registry/index.js';

export interface PlanInvoicePdfDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
  cookies: WebCookies;
  ipMax: number;
}

export const PLAN_INVOICE_PDF_PATH = '/v1/plan/invoices/:id/pdf';
const Params = z.strictObject({ id: z.uuid() });

export function registerPlanInvoicePdfRoute(app: FastifyInstance, deps: PlanInvoicePdfDeps): void {
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now };
  const print = REGISTRY.get('plan.invoice_print');
  if (!print) throw new Error('plan.invoice_print missing');

  app.post(PLAN_INVOICE_PDF_PATH, { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } }, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const p = Params.safeParse(req.params);
    // 401 without a session, 403 forbidden_role for anyone but the owner (the database answers null to them too: two locks)
    await verifyOpAccess(exec, print, token);
    if (!p.success) return reply.code(400).send({ code: 'invalid_input' });
    const r = (await runOp(exec, print, token, { paymentId: p.data.id })) as OpOutput<typeof planInvoicePrint>;
    const inv: InvoiceData = {
      invoiceNumber: r.invoiceNumber,
      invoiceDate: r.invoiceDate,
      receivedOn: r.receivedOn,
      reference: r.reference,
      planLabel: r.planLabel,
      period: r.period,
      periodStart: r.periodStart,
      periodEnd: r.periodEnd,
      listHtCentimes: r.listHtCentimes,
      discountReason: r.discountReason,
      setupHtCentimes: r.setupHtCentimes,
      htCentimes: r.htCentimes,
      vatBp: r.vatBp,
      vatCentimes: r.vatCentimes,
      ttcCentimes: r.ttcCentimes,
      buyer: r.buyer,
      seller: r.seller,
    };
    const bytes = await renderInvoice(inv);
    void reply.header('Cache-Control', 'no-store');
    return PlanInvoicePdfAnswer.parse({ fileName: invoiceFileName(inv.invoiceNumber), pdfBase64: bytes.toString('base64'), bytes: bytes.length });
  });
}
