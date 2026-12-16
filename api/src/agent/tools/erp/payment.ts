import { AgentPreview, invoicesGet, isPlanReadOp, mePermissions, paymentsPropose, z } from '@erp/contract';
import { isAiChannel } from '../../../ai/channel.js';
import type { BatchTx } from '../../../executor.js';
import { fingerprint } from '../../../mcp/audit.js';
import { pinOp } from '../../../mcp/run.js';
import { REGISTRY } from '../../../registry/index.js';
import { defineTool, deriveOpEventId, opsNeedPin, type ToolContext } from '../../types.js';
import type { SalesRuntime } from './index.js';
import { ToolStop } from './shared.js';

const name = 'erp.propose_payment';
const requiredPermission = 'payments.propose';
const ops = Object.freeze([mePermissions.name, invoicesGet.name, paymentsPropose.name]);
const localDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Casablanca' });
const centimes = z.number().int().positive().max(1_000_000_000_000);

// The supervisor binds the current invoice. Customer, allocation and event ID
// always come from the server. The native confirmation chooses the destination.
export const paymentInput = z.strictObject({
  invoiceId: z.uuid(),
  method: z.enum(['cash', 'transfer']),
  amountCentimes: z.union([z.literal('balance'), centimes]),
  paidOn: z.union([z.literal('today'), z.iso.date()]),
});

function entry(op: typeof mePermissions | typeof invoicesGet | typeof paymentsPropose) {
  const registered = REGISTRY.get(op.name);
  if (!registered || registered.op !== op || pinOp(op.name, registered)
      || isPlanReadOp(op.name) !== (op !== paymentsPropose)) throw new ToolStop('op_not_allowed');
  return registered;
}

async function prepare(tx: Pick<BatchTx, 'run'>, ctx: ToolContext, raw: unknown) {
  ctx.signal.throwIfAborted();
  const input = paymentInput.parse(raw);
  const permissions = mePermissions.output.parse(await tx.run(entry(mePermissions), {}));
  if (![requiredPermission, 'sales.view', 'payments.view'].every(p => permissions.includes(p))) throw new ToolStop('denied');
  ctx.signal.throwIfAborted();
  const invoice = invoicesGet.output.parse(await tx.run(entry(invoicesGet), { invoiceId: input.invoiceId }));
  if (!invoice || invoice.id !== input.invoiceId) throw new ToolStop('not_found');
  const { customerId, customerName, displayNumber, openCentimes } = invoice;
  if (invoice.kind !== 'invoice' || invoice.status !== 'posted' || !displayNumber || !invoice.invoiceDate
      || !Number.isSafeInteger(openCentimes) || openCentimes === null || openCentimes <= 0) throw new ToolStop('invalid_transition');
  const amountCentimes = input.amountCentimes === 'balance' ? openCentimes : input.amountCentimes;
  if (!centimes.safeParse(amountCentimes).success || amountCentimes > openCentimes) throw new ToolStop('invalid_amount');
  const today = localDay.format(ctx.now());
  const paidOn = input.paidOn === 'today' ? today : input.paidOn;
  if (paidOn > today || paidOn < invoice.invoiceDate) throw new ToolStop('invalid_date');

  const payload = {
    customerId, method: input.method, paidOn, amountCentimes, instrument: {}, note: null,
    allocations: [{ documentId: invoice.id, amountCentimes }],
  };
  const t = (fr: string, ar: string) => ctx.lang === 'ar' ? ar : fr;
  const cash = input.method === 'cash';
  const preview = AgentPreview.parse({
    title: t('Proposer un encaissement client', 'اقتراح تحصيل من زبون'),
    summary: [customerName, t('Aucun paiement enregistré. Une personne doit confirmer la proposition dans Comptabilité.',
      'لن يُسجَّل أي دفع. يجب أن يؤكد شخص الاقتراح في المحاسبة.')],
    diff: [
      { field: 'invoice', label: t('Facture', 'الفاتورة'), before: null, after: displayNumber },
      { field: 'method', label: t('Mode de paiement', 'طريقة الدفع'), before: null,
        after: cash ? t('Espèces', 'نقداً') : t('Virement', 'تحويل بنكي') },
      { field: 'paidOn', label: t('Date du paiement', 'تاريخ الدفع'), before: null, after: paidOn },
    ],
    amounts: [
      { label: t('Solde actuel', 'الرصيد الحالي'), centimes: openCentimes, currency: 'MAD' },
      { label: t('Montant proposé', 'المبلغ المقترح'), centimes: amountCentimes, currency: 'MAD' },
    ],
    records: [{ type: 'payment_proposal', id: null, label: t('Paiement proposé', 'الدفع المقترح'),
      route: '/a/comptabilite/paiements-proposes', change: 'create' }],
    needsPin: false, reversible: false,
  });
  const sourceDigest = fingerprint(name, { input, payload, openCentimes, customerName, displayNumber, invoiceDate: invoice.invoiceDate });
  return { payload, preview, sourceDigest };
}

export function paymentTool(runtime: SalesRuntime) {
  if (opsNeedPin(ops)) throw new ToolStop('op_not_allowed');
  return defineTool<typeof paymentInput>({
    name, agent: 'accounting_clerk', kind: 'write', input: paymentInput, ops, requiredPermission,
    async propose(ctx, input) {
      return runtime.read(ctx, async tx => {
        const { preview, sourceDigest } = await prepare(tx, ctx, input);
        return { preview, sourceDigest };
      });
    },
    async commit(ctx, input, clientEventId) {
      const binding = ctx.approved;
      if (ctx.aiChannel !== false || isAiChannel() || !binding || !z.uuid().safeParse(binding.actionId).success
          || binding.tool !== name || binding.clientEventId !== clientEventId || !z.uuid().safeParse(clientEventId).success
          || fingerprint(name, binding.stored.logicalInput) !== fingerprint(name, input)) throw new ToolStop('approval_required');
      const event = deriveOpEventId(clientEventId, 0);
      if (binding.eventIdFor(0) !== event) throw new ToolStop('approval_required');
      const { tx, stored } = binding;
      const current = await prepare(tx, { ...ctx, lang: stored.lang }, stored.logicalInput).catch(error => {
        if (error instanceof ToolStop) throw new ToolStop('stale_proposal');
        throw error;
      });
      if (current.sourceDigest !== stored.sourceDigest || fingerprint(name, current.preview) !== fingerprint(name, binding.preview))
        throw new ToolStop('stale_proposal');
      ctx.signal.throwIfAborted();
      const result = await tx.run(entry(paymentsPropose), { ...current.payload, clientEventId: event });
      const { id } = paymentsPropose.output.parse(result);
      return { resultRefs: [{ type: 'payment_proposal', id }] };
    },
  });
}
