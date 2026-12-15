import { customersList, invoicesGet, invoicesMissingChecks, invoicesMissingMentions, meCompany, mePermissions, z, type OpDef, type OpOutput } from '@erp/contract';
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
type Context = { token: string; threadId: string; lang: Lang; signal: AbortSignal; aiChannel: boolean };
type Ref = { type: string; id: string };
type Input<K extends SalesTool> = z.output<(typeof erpSales)[K]['input']>;

// Only the runtime can supply this binding. It must lock and consume the approved
// action in the SAME caller transaction as work, or replay its recorded result.
// There is deliberately no adapter from a browser or model payload.
export interface SalesRuntime {
  read<T>(ctx: Context, work: (tx: Pick<BatchTx,'run'>) => Promise<T>): Promise<T>;
  withApproval(ctx: Context, tool: string, clientEventId: string, work: (tx: BatchTx, approved: {
    tool: string; input: unknown; clientEventId: string; preview: unknown;
    lang: Lang; requiredPermission: string; ops: readonly string[]; sourceDigest: string;
  }) => Promise<{resultRefs: Ref[]}>): Promise<{resultRefs: readonly Ref[]}>;
}

function reader(tool: SalesTool, tx: Pick<BatchTx,'run'>, signal: AbortSignal, snapshot?: string[]): ReadOp {
  return async <T extends OpDef>(op: T, input: z.input<T['input']>): Promise<OpOutput<T>> => {
    signal.throwIfAborted();
    const entry = REGISTRY.get(op.name);
    if (!entry || entry.op !== op || !permitsSalesOp(tool, 'propose', entry)) throw new ToolStop('op_not_allowed');
    const result = op.output.parse(await tx.run(entry, input));
    // Bind the complete document for mutations whose payload contains only an ID.
    if (op.name === 'quotes.get' || op.name === 'invoices.get' || op.name === 'orders.get')
      snapshot?.push(fingerprint(op.name, result));
    return result as OpOutput<T>;
  };
}

async function prepare<K extends WriteTool>(tool: K, input: unknown, read: ReadOp, lang: Lang): Promise<Prepared> {
  const command = {kind: tool, input: erpSales[tool].input.parse(input)} as Command<WriteTool>;
  if (command.kind === 'createQuote' || command.kind === 'draftInvoice') return prepareLines(read, lang, command);
  return prepareRecord(read, lang, command);
}

function writeTool<K extends WriteTool>(kind: K, runtime: SalesRuntime) {
  const spec = erpSales[kind];
  const name = 'erp.' + kind.replace(/[A-Z]/g, c => '_' + c.toLowerCase());
  const ops = [...spec.reads, spec.write];
  return {
    name, agent: 'accounting_clerk' as const, kind: 'write' as const, input: spec.input, ops,
    async propose(ctx: Context, input: Input<K>) {
      return runtime.read(ctx, async tx => {
        const snapshot: string[] = [];
        const {preview, requiredPermission, payload} = await prepare(kind, input, reader(kind, tx, ctx.signal, snapshot), ctx.lang);
        return {preview, requiredPermission, sourceDigest: fingerprint(name, {snapshot, payload})};
      });
    },
    async commit(ctx: Context, input: Input<K>, clientEventId: string) {
      if (ctx.aiChannel !== false || isAiChannel()) throw new ToolStop('approval_required');
      ctx.signal.throwIfAborted();
      z.uuid().parse(clientEventId);
      return runtime.withApproval(ctx, name, clientEventId, async (tx, approved) => {
        if (approved.tool !== name || approved.clientEventId !== clientEventId ||
            fingerprint(name, approved.ops) !== fingerprint(name, ops) ||
            fingerprint(name, approved.input) !== fingerprint(name, input)) throw new ToolStop('approval_required');
        const entry = REGISTRY.get(spec.write);
        if (!entry || !permitsSalesOp(kind, 'commit', entry)) throw new ToolStop('op_not_allowed');
        const snapshot: string[] = [];
        let current: Prepared;
        try {
          current = await prepare(kind, approved.input, reader(kind, tx, ctx.signal, snapshot), approved.lang);
        } catch (e) {
          if (e instanceof ToolStop) throw new ToolStop('stale_proposal');
          throw e;
        }
        if (fingerprint(name, {snapshot, payload:current.payload}) !== approved.sourceDigest ||
            current.requiredPermission !== approved.requiredPermission ||
            fingerprint(name, current.preview) !== fingerprint(name, approved.preview)) throw new ToolStop('stale_proposal');
        ctx.signal.throwIfAborted();
        const payload = kind === 'createQuote' || kind === 'draftInvoice'
          ? {...current.payload, clientEventId} : current.payload;
        const result = await tx.run(entry, payload);
        const refs = current.preview.records.map(record => {
          const id = record.id ?? (kind === 'acceptQuote'
            ? z.object({orderId:z.uuid()}).parse(result).orderId
            : z.object({id:z.uuid()}).parse(result).id);
          return {type:record.type, id};
        });
        return {resultRefs:refs};
      });
    },
  };
}

function readTool<K extends ReadTool>(kind: K, runtime: SalesRuntime) {
  const spec = erpSales[kind];
  return {
    name: kind === 'resolveCustomer' ? 'erp.resolve_customer' : 'erp.inspect_invoice',
    agent: 'accounting_clerk' as const, kind:'read' as const, input: spec.input, ops:spec.reads,
    async read(ctx: Context, raw: Input<K>) {
      return runtime.read(ctx, async tx => {
        const run = reader(kind, tx, ctx.signal);
        if (kind === 'resolveCustomer') {
          const {name} = erpSales.resolveCustomer.input.parse(raw);
          const {rows,total} = await run(customersList, {search:{field:'name',text:name},limit:2});
          if (total > 1) throw new ToolStop('ambiguous_customer');
          const customer = rows[0];
          if (!customer?.active || customer.name.normalize().toLowerCase() !== name.normalize().toLowerCase())
            throw new ToolStop('customer_not_found');
          return {resultRefs:[{type:'customer',id:customer.id}],route:'/a/ventes/clients/'+customer.id};
        }
        const {invoiceId} = erpSales.inspectInvoice.input.parse(raw);
        const invoice = await run(invoicesGet,{invoiceId});
        if (!invoice || invoice.kind !== 'invoice' || invoice.status !== 'draft') throw new ToolStop('invalid_transition');
        if (!(await run(mePermissions,{})).includes('sales.post')) throw new ToolStop('denied');
        if (!(await run(meCompany,{})).invoicingLive) throw new ToolStop('not_live');
        if ((await run(invoicesMissingMentions,{invoiceId})).missing.length) throw new ToolStop('missing_mentions');
        const checks = await run(invoicesMissingChecks,{invoiceId});
        return {resultRefs:[{type:'invoice',id:invoiceId}],route:'/a/comptabilite/factures/'+invoiceId,
          handoff:checks.companyLegal || checks.customer || checks.firstInvoice ? 'approval' : 'invoice_post'};
      });
    },
  };
}

export const salesTools = (runtime: SalesRuntime) => ({
  resolveCustomer:readTool('resolveCustomer', runtime),
  createCustomer:writeTool('createCustomer', runtime),
  createQuote:writeTool('createQuote', runtime),
  acceptQuote:writeTool('acceptQuote', runtime),
  draftInvoice:writeTool('draftInvoice', runtime),
  inspectInvoice:readTool('inspectInvoice', runtime),
  cancelQuote:writeTool('cancelQuote', runtime),
  cancelDraft:writeTool('cancelDraft', runtime),
});
