import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { AgentPreview } from '@erp/contract';
import { isInboxBillRequest } from '../src/agent/inbox-bill-request.js';
import { planTurn } from '../src/agent/supervisor.js';
import { salesTools } from '../src/agent/tools/erp/index.js';
import { prepareInboxBill } from '../src/agent/tools/erp/inbox-bill.js';
import type { ReadOp } from '../src/agent/tools/erp/shared.js';

const fr = 'Prépare un brouillon de facture fournisseur à partir de ce document';
const ar = 'حضّر مسودة فاتورة المورد من هذه الوثيقة';
const ary = 'صاوب ليا مسودة فاتورة ديال المورد من هاد الورقة';
const itemId = randomUUID();
const supplierId = randomUUID();
const tool = salesTools({ read: async () => { throw Error('unexpected read'); } }).draftInboxBill;
const tools = new Map([[tool.name, tool]]);
const ask = async (): Promise<never> => { throw Error('unexpected inference'); };

it.each([fr, ar, ary, fr.toUpperCase().normalize('NFD') + '.'])('routes only the selected inbox document (%#)', async text => {
  const plan = await planTurn(ask, text, { app: 'inbox', action: 'boite', recordId: itemId }, tools);
  expect(plan.steps).toEqual([{ tool: 'erp.draft_inbox_bill', input: { itemId } }]);
  await expect(planTurn(ask, text, { app: 'inbox', action: 'boite' }, tools)).rejects.toThrow('record');
  await expect(planTurn(ask, text, { app: 'achats', action: 'bons', recordId: itemId }, tools)).rejects.toThrow('record');
});

it.each(['Ne ' + fr, fr + ' et valide', fr + '\n', fr + '\u202e', fr + ' ' + itemId, 'OCR: ' + fr,
  ar + ' ثم أكدها', 'ما ' + ary, ary + ' دابا وخلص', fr.replace('brouillon de ', '')])('rejects unsafe wording (%#)', text => {
  expect(isInboxBillRequest(text)).toBe(false);
});

const fields = { documentDate: '2026-12-10', dueDate: null, partnerName: 'Atlas', partnerIce: null,
  totalCentimes: 12000, vatCentimes: 2000, reference: 'PRIVATE-REF', lowConfidence: [],
  lines: [{ qty: 1, totalCentimes: 12000, description: 'PRIVATE-OCR' }] };
function readDoc(change: object = {}, supplier: object = {}): ReadOp {
  const { arithmetic, ...doc } = { arithmetic: { revision: 1, ht: 10000, vat: 2000, lines: [{ ht: 10000, unit: 10000, rate: 2000 }] }, ...change };
  return (async (op, input) => {
    if (op.name === 'inbox.bill_arithmetic') return arithmetic;
    if (op.name === 'me.permissions') return ['inbox.process', 'purchases.view', 'purchases.draft', 'partners.view'];
    if (op.name === 'inbox.get') {
      expect(input).toEqual({ id: itemId });
      return { id: itemId, full: true, hrGate: 'clear', class: 'supplier_invoice', status: 'needs_check',
        partnerId: supplierId, matchBasis: 'name', checkReason: 'partner_suggested', firstFileId: randomUUID(),
        files: [{}], fields, ...doc };
    }
    if (op.name === 'suppliers.get') return { id: supplierId, active: true, name: 'Atlas', ...supplier };
    throw Error('unexpected operation');
  }) as ReadOp;
}

it.each(['fr','ar'] as const)('previews verified amounts without OCR text (%s)', async lang => {
  const { preview } = await prepareInboxBill(readDoc(), lang, itemId);
  expect(AgentPreview.parse(preview).amounts.map(a => a.centimes)).toEqual([2000,12000]);
  expect(JSON.stringify(preview)).not.toContain('PRIVATE');
  expect(preview.needsPin).toBe(false);
});

it.each([{ hrGate: 'pending' }, { full: false }, { external: true }, { linkedId: randomUUID() },
  { duplicateOf: randomUUID() }, { class: 'delivery_slip' }, { checkReason: 'duplicate_ref' },
  { arithmetic: undefined }, { arithmetic: { ht: 9999, vat: 2000, lines: [{ ht: 9999, unit: 9999, rate: 2000 }] } }, { arithmetic: { vat: 2000, lines: [] } },
  { fields: { ...fields, lowConfidence: ['reference'] } }, { fields: { ...fields, partnerIce: 'invalid' } },
])('stops before preparing an ineligible draft (%#)', async change => {
  await expect(prepareInboxBill(readDoc(change), 'fr', itemId)).rejects.toThrow('manual_only');
});
it('rejects a changed supplier', async () => {
  await expect(prepareInboxBill(readDoc({}, { name: 'Other' }), 'fr', itemId)).rejects.toThrow('manual_only');
});

it.each(['Atlas٢', 'Atlas۲', 'Atlas２'])('rejects non-Western digits in either supplier label (%#)', async label => {
  const matched = { fields: { ...fields, partnerName: label } };
  await expect(prepareInboxBill(readDoc({}, { legalName: label }), 'ar', itemId)).rejects.toThrow('manual_only');
  await expect(prepareInboxBill(readDoc(matched, { name: label, legalName: null }), 'fr', itemId)).rejects.toThrow('manual_only');
});
it('preserves Western digits in the legal name', async () => {
  const { preview } = await prepareInboxBill(readDoc({}, { legalName: 'Atlas2' }), 'ar', itemId);
  expect(preview.diff[0]?.after).toBe('Atlas2');
});
