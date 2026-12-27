import { z } from '@erp/contract';
import type { ToolDef } from './types.js';
import { ToolStop } from './tools/erp/shared.js';

// Closed commands only. Record IDs come from the selected page, never model output.
export function specialistPlan(message: string, page: { app: string; action: string; recordId?: string } | undefined,
  tools: ReadonlyMap<string, ToolDef<any>>) {
  if (message.length > 200 || /[\p{C}\p{Zl}\p{Zp}]/u.test(message)) return;
  const text = message.normalize('NFC').trim().replace(/[.!]$/u, '');
  const selected = (app: string, action: string) => {
    if (page?.app !== app || page.action !== action || !page.recordId || !z.uuid().safeParse(page.recordId).success)
      throw new ToolStop('record');
    return page.recordId;
  };
  function route(name: string, input: Record<string, unknown>, kind: 'read' | 'write' = 'read') {
    const tool = tools.get(name);
    const agent = name.startsWith('document.') ? 'document' as const : 'treasury_forecast' as const;
    if (!tool || tool.name !== name || tool.agent !== agent || tool.kind !== kind)
      throw new ToolStop('op_not_allowed');
    return { agent, steps: [{ tool: name, input }] };
  }
  if (/^(?:lis les montants de ce document|اقرأ مبالغ هذه الوثيقة|قرا المبالغ ديال هاد الوثيقة)$/iu.test(text))
    return route('document.read_extraction', { itemId: selected('inbox', 'boite') });
  if (/^(?:vérifie les calculs de cette facture|تحقق من حسابات هذه الفاتورة|راجع الحساب ديال هاد الفاتورة)$/iu.test(text))
    return route('document.verify_invoice', { itemId: selected('inbox', 'boite') });
  const draft = /^(?:prépare un brouillon pour ce document non lu avec le fournisseur |حضّر مسودة لهذا المستند غير المقروء مع المورد |حضّ?ر مسودة لهذه الوثيقة غير المقروءة مع المورّ?د |صاوب مسودة لهاد الوثيقة اللي ما تقراتش مع المورد )([\p{L}][\p{L}\p{M} 0-9&'-]{0,99})$/iu.exec(text);
  if (draft) return route('document.draft_supplier_bill',
    { itemId: selected('inbox', 'boite'), supplierName: draft[1]!.trim() }, 'write');
  if (/^(?:prépare un brouillon de relance pour cette facture|حضّر مسودة تذكير لهذه الفاتورة|صاوب مسودة تذكير لهاد الفاتورة)$/iu.test(text))
    return route('finance.draft_follow_up', { invoiceId: selected('comptabilite', 'factures') }, 'write');
  if (/^(?:montre mes créances|عرض المستحقات|وريني المستحقات)$/iu.test(text))
    return route('finance.receivables', { after: null });
  if (/^(?:montre le résumé financier de la semaine|عرض الملخص المالي الأسبوعي)$/iu.test(text))
    return route('finance.weekly', {});
  if (/^(?:montre les prévisions de trésorerie|عرض توقعات الخزينة)$/iu.test(text))
    return route('finance.cash_forecast', {});
  if (/^(?:montre la trésorerie sur 13 semaines|عرض الخزينة لمدة 13 أسبوعا)$/iu.test(text))
    return route('finance.thirteen_weeks', {});
}
