// The assistant's closed commands understand the words the screens use (web/src/i18n/GLOSSARY.md) and the older ones.
import { describe, expect, it } from 'vitest';
import { isInboxBillRequest } from '../src/agent/inbox-bill-request.js';
import { parsePaymentRequest } from '../src/agent/payment-request.js';
import { parsePurchaseRequest } from '../src/agent/purchase-request.js';
import { isFullReceiptDraftRequest } from '../src/agent/receipt-request.js';
import { specialistPlan } from '../src/agent/specialist-plan.js';
import { planTurn, type Ask } from '../src/agent/supervisor.js';
import { requestedSupplier } from '../src/agent/supplier-request.js';
import { parseTransferRequest } from '../src/agent/transfer-request.js';
import { salesTools } from '../src/agent/tools/erp/index.js';
import type { ToolDef } from '../src/agent/types.js';

const ID = '00000000-0000-4000-8000-000000000001';

/** Gets as far as the model: the command was understood. */
async function admitted(message: string, app: string, action: string) {
  const reached = new Error('model');
  const ask: Ask = async () => { throw reached; };
  const tools = new Map<string, ToolDef<any>>(Object.values(salesTools({} as never)).map((tool) => [tool.name, tool]));
  return planTurn(ask, message, { app, action, recordId: ID }, tools).then(() => false, (e) => e === reached);
}

describe('quote commands', () => {
  it.each(['عرض أثمان', 'عرض اثمان', 'عرض الأثمان', 'عرض سعر', 'عرض السعر', 'عرض ثمن'])('create with « %s »', async (words) => {
    expect(await admitted(`حضّر ${words} لأطلس فيه 2 كراسي`, 'ventes', 'devis')).toBe(true);
  });
  // the example the assistant panel itself shows (web i18n ar/assistant.json agent.example)
  it('the panel example', async () => {
    expect(await admitted('حضّر عرض أثمان لأطلس فيه 2 كراسي', 'ventes', 'devis')).toBe(true);
  });
  it.each(['أكد عرض الأثمان هذا', 'أكد هذا عرض الأثمان', 'أكد عرض السعر هذا', 'حول عرض الأثمان هذا إلى طلبية'])('confirm: %s', async (message) => {
    expect(await admitted(message, 'ventes', 'devis')).toBe(true);
  });
});

describe('price request and purchase order', () => {
  const terms = ' بثمن 10 درهم للوحدة دون ضريبة TVA 20%';
  it.each(['طلب أثمان', 'طلب اثمان', 'طلب الأثمان', 'مسودة طلب أثمان', 'طلب عرض أثمان', 'مسودة طلبية مورّد', 'طلب ثمن', 'طلب عرض سعر', 'مسودة طلب شراء'])('« %s »', (words) => {
    expect(parsePurchaseRequest(`حضّر ${words} لهذا المورد فيها 2 من S1${terms}`)?.lines).toHaveLength(1);
  });
  it('« مع الضريبة » is the price with VAT', () => {
    const parsed = parsePurchaseRequest('حضّر طلب أثمان لهذا المورد فيها 2 من S1 بثمن 10 درهم للوحدة مع الضريبة TVA 20%');
    expect(parsed?.lines[0]?.pricesIncludeVat).toBe(true);
  });
  it('a payment word is never part of a product name', () => {
    expect(parsePurchaseRequest(`حضّر طلب أثمان لهذا المورد فيها 2 من أداء${terms}`)).toBeNull();
    expect(requestedSupplier('أضف مورد باسم أطلس أداء')).toBeUndefined();
  });
});

describe('other commands in the screen words', () => {
  it('payment of the amount due', () => {
    for (const balance of ['رصيد', 'المبلغ المستحق على']) {
      expect(parsePaymentRequest(`اقترح أداء ${balance} هذه الفاتورة نقدا`), balance).toMatchObject({ method: 'cash', amountCentimes: 'balance' });
    }
  });
  it('goods receipt', () => {
    for (const words of ['مسودة استلام لجميع الكميات المتبقية من أمر الشراء هذا', 'مسودة وصل الاستلام لجميع الكميات المتبقية من سند الطلب هذا',
      'مسودة وصل استلام لكل الكميات المتبقية من طلبية المورّد هذه']) {
      expect(isFullReceiptDraftRequest(`حضّر ${words}`), words).toBe(true);
    }
  });
  it('transfer of a product', () => {
    for (const item of ['الصنف', 'المنتج']) {
      expect(parseTransferRequest(`اقترح نقل 2 وحدة أساسية من هذا ${item} من المستودع "أ" إلى المستودع "ب"`), item).toMatchObject({ qtyBase: 2 });
    }
  });
  it('a document is « مستند » or « وثيقة »', () => {
    expect(isInboxBillRequest('حضّر مسودة فاتورة المورد من هذه الوثيقة')).toBe(true);
    const tool = { name: 'document.draft_supplier_bill', agent: 'document', kind: 'write' };
    const tools = new Map([[tool.name, tool]]) as never;
    for (const words of ['لهذا المستند غير المقروء', 'لهذه الوثيقة غير المقروءة']) {
      expect(specialistPlan(`حضّر مسودة ${words} مع المورد أطلس`, { app: 'inbox', action: 'boite', recordId: ID }, tools)?.steps[0]?.input, words)
        .toEqual({ itemId: ID, supplierName: 'أطلس' });
    }
  });
});
