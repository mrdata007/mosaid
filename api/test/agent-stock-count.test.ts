import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { isStockCountRequest } from '../src/agent/stock-count-request.js';
import { prepareStockCount } from '../src/agent/tools/erp/stock-count.js';
import type { ReadOp } from '../src/agent/tools/erp/shared.js';

const fr = 'Prépare un brouillon d’inventaire complet du dépôt par défaut';
it.each([fr, fr.normalize('NFD'), 'Crée une fiche d’inventaire complet en brouillon pour le dépôt par défaut.',
  'جهز مسودة جرد كامل للمخزن الافتراضي', 'دير ليا مسودة جرد كامل ديال الديبو الافتراضي',
])('accepts only explicit full draft wording (%#)', message => {
  expect(isStockCountRequest(message)).toBe(true);
});
it.each([fr + ' puis valide', 'Annule ' + fr, fr + '\n', fr + '\u202e', fr.replace('complet', 'partiel'),
  fr.replace('par défaut', 'Nord'), fr.replace('brouillon d’', ''), 'Document: ' + fr, 'صحح المخزون',
  'صاوب ليا مسودة جرد كامل ديال المخزن الافتراضي و صادق عليه',
])('refuses changed scope or posting (%#)', message => {
  expect(isStockCountRequest(message)).toBe(false);
});

const location = { id: randomUUID(), kind: 'warehouse', name: 'Central', active: true, isDefault: true };
function read(locations: object[], drafts = { total: 0, rows: [] as object[] }, rights = ['stock.post','stock.view_movements']): ReadOp {
  return (async op => {
    if (op.name === 'me.permissions') return rights;
    if (op.name === 'locations.list') return locations;
    if (op.name === 'stock_counts.list') return drafts;
    throw Error('unexpected op');
  }) as ReadOp;
}
it.each([[], [location, location], [{ ...location, active: false }], [{ ...location, kind: 'site' }],
  [{ ...location, name: 'A\u202eB' }], [{ ...location, isDefault: false }]])('rejects unsafe depots (%#)', async (...locations) => {
  await expect(prepareStockCount(read(locations), 'fr')).rejects.toThrow('invalid_transition');
});
it('requires both permissions and a complete draft list with no conflicting count', async () => {
  await expect(prepareStockCount(read([location], undefined, ['stock.post']), 'fr')).rejects.toThrow('denied');
  await expect(prepareStockCount(read([location], { total: 1, rows: [] }), 'fr')).rejects.toThrow('invalid_transition');
  await expect(prepareStockCount(read([location], { total: 1, rows: [{ locationId: location.id }] }), 'fr')).rejects.toThrow('invalid_transition');
});

it.each(['Dépôt ٢', 'Dépôt ۲', 'Dépôt ２', 'Dépôt\u2028Nord'])('rejects unsafe warehouse names (%#)', async name => {
  await expect(prepareStockCount(read([{ ...location, name }]), 'ar')).rejects.toThrow('invalid_transition');
});
it('preserves a Western digit in the depot name', async () => {
  const result = await prepareStockCount(read([{ ...location, name: 'Dépôt 2' }]), 'fr');
  expect(result.preview.diff[0]?.after).toBe('Dépôt 2');
});
