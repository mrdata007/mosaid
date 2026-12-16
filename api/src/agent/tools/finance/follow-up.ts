import { AgentPreview, moneyReceivableCheck, moneyReceivables, z } from '@erp/contract';
import { isAiChannel } from '../../../ai/channel.js';
import { fingerprint } from '../../../mcp/audit.js';
import { defineTool, type Preview } from '../../types.js';
import { ToolStop, type Lang, type ReadOp } from '../erp/shared.js';
import { approval, reader, type FinanceRuntime } from './runtime.js';

const name = 'finance.draft_follow_up';
const input = z.strictObject({ invoiceId: z.uuid(), after: moneyReceivables.input.shape.after.optional() });
const ops = Object.freeze([moneyReceivables.name, moneyReceivableCheck.name]);

async function prepare(read: ReadOp, selection: z.output<typeof input>, lang: Lang) {
  const page = await read(moneyReceivables, { after: selection.after ?? null });
  const row = page.rows.find(r => r.invoiceId === selection.invoiceId);
  if (!row || row.action !== 'allowed' || !row.dueDate || row.pause || (row.promiseOn && row.promiseOn >= page.today)) {
    throw new ToolStop('follow_up_unavailable');
  }
  const check = await read(moneyReceivableCheck, { invoiceId: row.invoiceId, revision: row.revision });
  if (!check.valid) throw new ToolStop('stale_proposal');
  const cents = BigInt(row.openCentimes);
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) throw new ToolStop('invalid_amount');
  const amount = String(cents / 100n) + ',' + String(cents % 100n).padStart(2, '0');
  const ar = lang === 'ar';
  const text = ar
    ? `مرحبًا، حسب سجلاتنا، بقي مبلغ ${amount} درهم مستحقًا منذ ${row.dueDate}. هل يمكنكم تأكيد تاريخ الأداء؟ شكرًا لكم.`
    : `Bonjour, sauf erreur de notre part, il reste ${amount} DH à régler depuis le ${row.dueDate}. Pourriez-vous confirmer la date du règlement ? Merci.`;
  const title = ar ? 'مسودة تذكير بالأداء' : 'Brouillon de relance';
  const preview: Preview = {
    title, summary: [ar ? 'لن يتم إرسال أي رسالة أو تسجيل أي اتصال.' : 'Aucun envoi ni contact enregistré.'],
    diff: [{ field: 'message', label: ar ? 'الرسالة' : 'Message', before: null, after: text }],
    amounts: [{ label: ar ? 'المبلغ المتبقي' : 'Reste à régler', centimes: Number(cents), currency: 'MAD' }],
    records: [{ type: 'follow_up_draft', id: null, label: (row.customer + ' · ' + row.reference).slice(0, 120),
      route: '/a/finance/creances', change: 'create' }],
    needsPin: false, reversible: true,
  };
  return { preview: AgentPreview.parse(preview), sourceDigest: fingerprint(name, { today: page.today, row }) };
}

export function followUpTool(runtime: FinanceRuntime) {
  return defineTool({
    kind: 'write', name, agent: 'treasury_forecast', input, ops, requiredPermission: 'collection.send',
    async propose(ctx, raw) {
      ctx.signal.throwIfAborted();
      if (ctx.aiChannel || isAiChannel()) throw new ToolStop('manual_only');
      const selection = input.parse(raw);
      return runtime.read(ctx, tx => prepare(reader(tx, ops, ctx.signal), selection, ctx.lang));
    },
    async commit(ctx, raw, clientEventId) {
      const { tx, stored, preview, actionId } = approval(ctx, name, input.parse(raw), clientEventId);
      let current;
      try {
        current = await prepare(reader(tx, ops, ctx.signal), input.parse(stored.logicalInput), stored.lang);
      } catch (e) {
        if (e instanceof ToolStop) throw new ToolStop('stale_proposal');
        throw e;
      }
      if (stored.sourceDigest !== current.sourceDigest || fingerprint(name, preview) !== fingerprint(name, current.preview)) {
        throw new ToolStop('stale_proposal');
      }
      // The approved action's immutable preview IS the draft. The approval store
      // persists it once. Never call record_contact, log_share or a delivery op.
      return { resultRefs: [{ type: 'agent_action', id: actionId }, { type: 'invoice', id: raw.invoiceId }] };
    },
  });
}
