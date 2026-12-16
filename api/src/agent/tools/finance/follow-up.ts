import { AgentPreview, moneyReceivableCheck, moneyReceivables, z } from '@erp/contract';
import { isAiChannel } from '../../../ai/channel.js';
import { fingerprint } from '../../../mcp/audit.js';
import { defineTool, type Preview } from '../../types.js';
import { ToolStop, type Lang, type ReadOp } from '../erp/shared.js';
import { approval, reader, type FinanceRuntime } from './runtime.js';
import { reminderText } from './reminder-text.js';

const name = 'finance.draft_follow_up';
const input = z.strictObject({
  invoiceId: z.uuid(), after: moneyReceivables.input.shape.after.optional(), channel: z.literal('email').optional(),
});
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
  const ar = lang === 'ar';
  const text = reminderText(cents, row.dueDate, lang);
  const title = ar ? 'مسودة تذكير بالأداء' : 'Brouillon de relance';
  const email = selection.channel === 'email';
  const route = email
    ? '/a/finance/creances?reminder=' + row.revision + (selection.after ? '&after=' + selection.after : '')
    : '/a/finance/creances';
  const preview: Preview = {
    title, summary: [!email ? (ar ? 'لن يتم إرسال أي رسالة أو تسجيل أي اتصال.' : 'Aucun envoi ni contact enregistré.') : ar
      ? 'هذه مسودة فقط. يراجع المالك البريد الإلكتروني في صفحة المستحقات ويؤكد الإرسال بنفسه.'
      : 'Brouillon uniquement. Le propriétaire vérifie l’e-mail dans les créances et confirme lui-même l’envoi.'],
    diff: [{ field: 'message', label: ar ? 'الرسالة' : 'Message', before: null, after: text }],
    amounts: [{ label: ar ? 'المبلغ المتبقي' : 'Reste à régler', centimes: Number(cents), currency: 'MAD' }],
    records: [{ type: 'follow_up_draft', id: null, label: email ? title : (row.customer + ' · ' + row.reference).slice(0, 120),
      route, change: 'create' }],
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
