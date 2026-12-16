import { prepareSiteRequest } from './site-request.js';
import { prepareInboxBill } from './inbox-bill.js';
import { prepareReceipt } from './receipt.js';
import { paymentTool } from './payment.js';
import { parsePurchaseRequest } from '../../purchase-request.js';
import { preparePurchase } from './purchase.js';
import { siteRequestsDraft, siteRequestsGet, purchaseOrdersGet, AgentPreview, customersList, invoicesGet, invoicesMissingChecks, invoicesMissingMentions, meCompany, mePermissions, z, type OpDef, type OpOutput } from '@erp/contract';
import { defineTool, deriveOpEventId, opsNeedPin, type ToolContext as Context, type CommitContext, type ReadToolDef, type WriteToolDef } from '../../types.js';
import { isAiChannel } from '../../../ai/channel.js';
import type { BatchTx } from '../../../executor.js';
import { fingerprint } from '../../../mcp/audit.js';
import { REGISTRY } from '../../../registry/index.js';
import { erpSales, permitsSalesOp, type SalesTool } from './catalogue.js';
import { prepareLines } from './lines.js';
import { prepareRecord } from './records.js';
import { ToolStop, type Command, type Lang, type Prepared, type ReadOp } from './shared.js';

type WriteTool = { [K in SalesTool]: 'write' extends keyof typeof erpSales[K] ? K : never }[SalesTool];
type ReadTool = Exclude<SalesTool, WriteTool>;
type Input<K extends SalesTool> = z.output<(typeof erpSales)[K]['input']>;

export interface SalesRuntime {
  read<T>(ctx: Context, work: (tx: Pick<BatchTx,'run'>) => Promise<T>): Promise<T>;
}

function reader(tool: SalesTool, tx: Pick<BatchTx,'run'>, signal: AbortSignal, snapshot?: string[]): ReadOp {
  return async <T extends OpDef>(op: T, input: z.input<T['input']>): Promise<OpOutput<T>> => {
    signal.throwIfAborted();
    const entry = REGISTRY.get(op.name);
    if (!entry || entry.op !== op || !permitsSalesOp(tool, 'propose', entry)) throw new ToolStop('op_not_allowed');
    const result = op.output.parse(await tx.run(entry, input));
    // Bind the complete document for mutations whose payload contains only an ID.
    if (op.name === 'inbox.get' || op.name === 'quotes.get' || op.name === 'invoices.get' || op.name === 'orders.get')
      snapshot?.push(fingerprint(op.name, result));
    return result as OpOutput<T>;
  };
}

async function prepare<K extends WriteTool>(tool: K, input: unknown, read: ReadOp, lang: Lang, now: Date): Promise<Prepared> {
  const command = {kind: tool, input: erpSales[tool].input.parse(input)} as Command<WriteTool>;
  if (command.kind === 'createQuote' || command.kind === 'draftInvoice') return prepareLines(read, lang, command);
  if (command.kind === 'draftInboxBill') return prepareInboxBill(read, lang, command.input.itemId);
  if (command.kind === 'draftReceipt') return prepareReceipt(read, lang, command.input, now);
  if (command.kind === 'draftSiteRequest') return prepareSiteRequest(read, lang, command.input);
  if (command.kind === 'draftPurchaseOrder') {
    const parsed = parsePurchaseRequest(command.input.request);
    if (!parsed) throw new ToolStop('invalid_input');
    return preparePurchase(read, lang, { supplierId: command.input.supplierId, lines: parsed.lines });
  }
  return prepareRecord(read, lang, command);
}

function writeTool<K extends 'draftSiteRequest' | 'draftPurchaseOrder' | 'draftInboxBill' | 'draftReceipt' | 'acceptQuote' | 'createSupplier' | 'createCustomer' | 'createQuote' | 'draftInvoice'>(kind: K, runtime: SalesRuntime) {
  const spec = erpSales[kind];
  const name = 'erp.' + kind.replace(/[A-Z]/g, c => '_' + c.toLowerCase());
  const ops = Object.freeze([...spec.reads, spec.write]);
  const requiredPermission = kind === 'draftSiteRequest' ? 'site_requests.draft' : kind === 'draftInboxBill' ? 'purchases.draft' : kind === 'draftReceipt' || kind === 'draftPurchaseOrder' ? 'purchases.manage' : kind === 'createSupplier' || kind === 'createCustomer' ? 'partners.edit' : 'sales.manage';
  const needsPin = opsNeedPin(ops);
  if (needsPin) throw new ToolStop('op_not_allowed');
  const definition: Omit<WriteToolDef<(typeof erpSales)[K]['input']>, 'needsPin'> = {
    requiredPermission,
    name, agent: 'accounting_clerk' as const, kind: 'write' as const, input: spec.input, ops,
    async propose(ctx: Context, input: Input<K>) {
      return runtime.read(ctx, async tx => {
        const snapshot: string[] = [];
        const {preview, payload} = await prepare(kind, input, reader(kind, tx, ctx.signal, snapshot), ctx.lang, ctx.now());
        return {preview:AgentPreview.parse({...preview, needsPin}), sourceDigest: fingerprint(name, {snapshot, payload})};
      });
    },
    async commit(ctx: CommitContext, input: Input<K>, clientEventId: string) {
      if (ctx.aiChannel !== false || isAiChannel()) throw new ToolStop('approval_required');
      ctx.signal.throwIfAborted();
      z.uuid().parse(clientEventId);
      const binding = ctx.approved;
      if (!binding || !z.uuid().safeParse(binding.actionId).success ||
          binding.tool !== name || binding.clientEventId !== clientEventId ||
          fingerprint(name, binding.stored.logicalInput) !== fingerprint(name, input))
        throw new ToolStop('approval_required');
      const {tx, stored, preview} = binding;
      const event = deriveOpEventId(clientEventId, 0);
      if (binding.eventIdFor(0) !== event) throw new ToolStop('approval_required');
      const entry = REGISTRY.get(spec.write);
      if (!entry || !permitsSalesOp(kind, 'commit', entry)) throw new ToolStop('op_not_allowed');
      const snapshot: string[] = [];
      let current: Prepared;
      try {
        current = await prepare(kind, stored.logicalInput, reader(kind, tx, ctx.signal, snapshot), stored.lang, ctx.now());
      } catch (e) {
        if (e instanceof ToolStop) throw new ToolStop('stale_proposal');
        throw e;
      }
      if (fingerprint(name, {snapshot, payload:current.payload}) !== stored.sourceDigest ||
          current.requiredPermission !== requiredPermission ||
          fingerprint(name, {...current.preview, needsPin}) !== fingerprint(name, preview)) throw new ToolStop('stale_proposal');
      ctx.signal.throwIfAborted();
      const answer = await tx.run(entry, {...current.payload, clientEventId:event});
      if (kind === 'acceptQuote') {
        const {orderId} = z.object({orderId:z.uuid()}).parse(answer);
        return {resultRefs:[{type:'sales_order',id:orderId}]};
      }
      const result = z.object({id:z.uuid()}).parse(answer);
      if (kind === 'draftSiteRequest') {
        // A draft only checks item existence. Validate the selected code,
        // active state, unit and visible labels again after the write, still
        // inside the approval savepoint, so a concurrent edit rolls it back.
        try {
          const checked = await prepare(kind, stored.logicalInput, reader(kind, tx, ctx.signal), stored.lang, ctx.now());
          if (fingerprint(name, checked) !== fingerprint(name, current)) throw new ToolStop('stale_proposal');
        } catch (error) {
          if (error instanceof ToolStop) throw new ToolStop('stale_proposal');
          throw error;
        }
        const expected = siteRequestsDraft.input.parse({ ...current.payload, clientEventId: event });
        const saved = await reader(kind, tx, ctx.signal)(siteRequestsGet, { requestId: result.id });
        const line = saved?.lines[0];
        const wanted = expected.lines[0]!;
        if (!saved || saved.id !== result.id || saved.projectId !== expected.projectId || saved.status !== 'demande' ||
            saved.transferIds.length || saved.neededOn !== null || saved.lineCount !== 1 || saved.lines.length !== 1 ||
            !line || line.itemId !== wanted.itemId || line.unitId !== wanted.unitId || Number(line.qty) !== wanted.qty)
          throw new ToolStop('stale_proposal');
        return { resultRefs: [{ type: 'site_request', id: result.id }] };
      }
      if (kind === 'draftPurchaseOrder') {
        const args = erpSales.draftPurchaseOrder.input.parse(stored.logicalInput);
        const parsed = parsePurchaseRequest(args.request);
        const order = await reader(kind, tx, ctx.signal)(purchaseOrdersGet, { purchaseOrderId: result.id });
        const [ht, vat, total] = current.preview.amounts;
        if (!order || order.id !== result.id || order.supplierId !== args.supplierId ||
            order.status !== 'draft' || order.number !== null || order.pricesIncludeVat !== parsed?.lines[0]?.pricesIncludeVat ||
            order.htCentimes !== ht?.centimes || order.vatCentimes !== vat?.centimes || order.totalCentimes !== total?.centimes)
          throw new ToolStop('stale_proposal');
        return {resultRefs:[{type:'purchase_order',id:result.id}]};
      }
      return {resultRefs:[{type:kind === 'draftInboxBill' ? 'supplier_invoice' : kind === 'draftReceipt' ? 'receipt' : kind === 'createSupplier' ? 'supplier' : kind === 'createCustomer' ? 'customer' : kind === 'createQuote' ? 'quote' : 'invoice',id:result.id}]};
    },
  };
  return defineTool(definition);
}

function readTool<K extends ReadTool>(kind: K, runtime: SalesRuntime) {
  const spec = erpSales[kind];
  const definition: ReadToolDef<(typeof erpSales)[K]['input']> = {
    name: kind === 'resolveCustomer' ? 'erp.resolve_customer' : 'erp.inspect_invoice',
    agent: 'accounting_clerk' as const, kind:'read' as const, input: spec.input, ops:Object.freeze([...spec.reads]),
    async run(ctx: Context, raw: Input<K>) {
      return runtime.read(ctx, async tx => {
        const run = reader(kind, tx, ctx.signal);
        if (kind === 'resolveCustomer') {
          const {name} = erpSales.resolveCustomer.input.parse(raw);
          const {rows,total} = await run(customersList, {search:{field:'name',text:name},limit:2});
          if (total > 1) throw new ToolStop('ambiguous_customer');
          const customer = rows[0];
          if (!customer?.active || customer.name.normalize().toLowerCase() !== name.normalize().toLowerCase())
            throw new ToolStop('customer_not_found');
          return {resultRefs:[{type:'customer',id:customer.id}],rows:[{route:'/a/ventes/clients/'+customer.id,customerId:customer.id}]};
        }
        const {invoiceId} = erpSales.inspectInvoice.input.parse(raw);
        const invoice = await run(invoicesGet,{invoiceId});
        if (!invoice || invoice.kind !== 'invoice' || invoice.status !== 'draft') throw new ToolStop('invalid_transition');
        if (!(await run(mePermissions,{})).includes('sales.post')) throw new ToolStop('denied');
        if (!(await run(meCompany,{})).invoicingLive) throw new ToolStop('not_live');
        if ((await run(invoicesMissingMentions,{invoiceId})).missing.length) throw new ToolStop('missing_mentions');
        const checks = await run(invoicesMissingChecks,{invoiceId});
        return {resultRefs:[{type:'invoice',id:invoiceId}],rows:[{invoiceId,route:'/a/comptabilite/factures/'+invoiceId,
          handoff:checks.companyLegal || checks.customer || checks.firstInvoice ? 'approval' : 'invoice_post'}]};
      });
    },
  };
  return defineTool(definition);
}

export const salesTools = (runtime: SalesRuntime) => ({
  proposePayment:paymentTool(runtime),
  resolveCustomer:readTool('resolveCustomer', runtime),
  createSupplier:writeTool('createSupplier', runtime),
  createCustomer:writeTool('createCustomer', runtime),
  acceptQuote:writeTool('acceptQuote', runtime),
  createQuote:writeTool('createQuote', runtime),
  draftSiteRequest:writeTool('draftSiteRequest', runtime),
  draftPurchaseOrder:writeTool('draftPurchaseOrder', runtime),
  draftInboxBill:writeTool('draftInboxBill', runtime),
  draftReceipt:writeTool('draftReceipt', runtime),
  draftInvoice:writeTool('draftInvoice', runtime),
  inspectInvoice:readTool('inspectInvoice', runtime),
});
