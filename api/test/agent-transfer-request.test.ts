import { expect, it } from 'vitest';
import { parseTransferRequest } from '../src/agent/transfer-request.js';
import { opsNeedPin } from '../src/agent/types.js';
import { erpSales } from '../src/agent/tools/erp/catalogue.js';

const fr = 'Prépare un brouillon de transfert de 3 unités de base de cet article du dépôt "Central" au dépôt "Nord"';
const ar = 'حضّر مسودة تحويل 3 وحدات أساسية من هذا الصنف من المستودع "Central" إلى المستودع "Nord"';
const ary = 'صاوب ليا مسودة تحويل 3 وحدات أساسية من هاد المادة من المخزن "Central" للمخزن "Nord"';

it.each([fr, ar, ary, fr.normalize('NFD') + '.', fr.replace('Prépare un brouillon de transfert de', 'Propose de transférer')])(
  'names both warehouses and the exact base quantity (%#)', message => {
    expect(parseTransferRequest(message)).toEqual({ from: 'Central', to: 'Nord', qtyBase: 3 });
  });
it.each([fr + ' et valide', 'Ne ' + fr, 'OCR: ' + fr, fr + '\n', fr + '\u202e',
  fr.replace('Nord','CENTRAL'), fr.replace('Nord',' Nord'), fr.replace('3','0'), fr.replace('3','3.5'),
  fr.replace('3','٣'), fr.replace('de base ',''), fr.replace('cet article','S1'),
  ar.replace('حضّر مسودة تحويل','انقل'), ary.replace('صاوب ليا مسودة تحويل','حول'),
])('refuses non-draft requests or ambiguous quantities and locations (%#)', message => {
  expect(parseTransferRequest(message)).toBeNull();
});
it('permits only draft creation and never the PIN operations', () => {
  expect(erpSales.draftTransfer.write).toBe('ai_drafts.transfer_create');
  expect(opsNeedPin([erpSales.draftTransfer.write])).toBe(false);
  for (const op of ['stock.transfer','stock.transfer_batch','ai_drafts.accept_transfer'])
    expect(opsNeedPin([op])).toBe(true);
});
