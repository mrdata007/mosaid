import { expect, it } from 'vitest';
import { checkJournalDraft } from '../src/agent/tools/erp/journal.js';
import type { ReadOp } from '../src/agent/tools/erp/shared.js';

const now = new Date('2026-12-01T12:00:00Z');
const request = 'Prépare un brouillon d’écriture OD du 2026-11-30, débit 61254 125 DH, crédit 61251 125 DH';
const chart = ['61254','61251'].map(code => ({
  id: 'id-' + code, code, name: 'Fournitures', active: true, technical: false,
  isGroup: false, fromTemplate: true, partnerKind: null,
}));
const values: Record<string, unknown> = {
  'me.permissions': ['ledger.view','ledger.post_manual'],
  'ledger.settings': { live: true, paused: false, booksStart: '2026-01-01' },
  'ledger.accounts': chart,
  'ledger.rules': [],
  'ledger.journals': [{ code: 'OD' }],
  'ledger.periods': [{ startDate: '2026-11-01', endDate: '2026-11-30', status: 'open', yearStatus: 'open' }],
};
function fixture(overrides: Record<string, unknown> = {}): ReadOp {
  return (async op => {
    if (!(op.name in values)) throw Error('unexpected operation');
    return { ...values, ...overrides }[op.name];
  }) as ReadOp;
}

it('resolves the two seeded accounts without calling a posting operation', async () => {
  const { entry } = await checkJournalDraft(fixture(), request, now);
  expect(entry.lines).toEqual([{ accountId: 'id-61254', debit: 12500 }, { accountId: 'id-61251', credit: 12500 }]);
});
it.each([
  { 'me.permissions': ['ledger.view'] }, { 'ledger.settings': { live: false } },
  { 'ledger.settings': { live: true, booksStart: '2026-12-01' } },
  { 'ledger.settings': { live: true, booksStart: null } },
  { 'ledger.accounts': [...chart, chart[0]] }, { 'ledger.periods': [] }, { 'ledger.journals': [] },
  { 'ledger.rules': [{ key: 'cash', accountId: 'id-61251' }] },
])('rejects inaccessible or invalid ledgers (%#)', async patch => {
  await expect(checkJournalDraft(fixture(patch), request, now)).rejects.toThrow();
});
it.each([{ active: false }, { technical: true }, { isGroup: true }, { partnerKind: 'supplier' },
  { fromTemplate: false }, { name: 'Compte٢' }])('rejects an unsafe account (%#)', async patch => {
  const read = fixture({ 'ledger.accounts': [{ ...chart[0], ...patch }, chart[1]] });
  await expect(checkJournalDraft(read, request, now)).rejects.toThrow();
});
