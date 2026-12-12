import { billsList, type OpOutput } from '@erp/contract';
import { expect, it } from 'vitest';
import { createClient } from '../../../api/client';
import { fixture, fixtureTransport } from '../../../api/transport';
import { loadSupplierOpenBills } from '../money';

it('loads all 125 open bills for the exact supplier across pages', async () => {
  const supplierId = '70000000-0000-4000-8000-000000000002';
  const rows: OpOutput<typeof billsList>['rows'] = Array.from({ length: 127 }, (_, n) => ({
    id: `70000000-0000-4000-8000-${String(n + 1).padStart(12, '0')}`,
    supplierId: n < 125 ? supplierId : n === 125 ? '70000000-0000-4000-8000-000000000003' : '70000000-0000-4000-8000-000000000004',
    supplierName: n < 125 ? 'Atelier' : n === 125 ? 'Atelier Sud' : 'Atelier Nord', supplierRef: String(n + 1),
    kind: 'invoice', status: 'confirmed', number: n + 1, year: 2026, invoiceDate: '2026-12-01', dueDate: null,
    totalCentimes: 100, vatCentimes: 0, withoutFile: false, openCentimes: 100, paymentState: null, overdueDays: null,
  }));
  const transport = fixtureTransport([fixture(billsList, input => {
    const matches = rows.filter(r => r.supplierId === input.supplierId);
    return { rows: matches.slice(input.offset, input.offset + input.limit), groups: [], totals: null, total: matches.length };
  })]);
  const docs = await loadSupplierOpenBills(createClient(transport), supplierId);
  expect(docs.map(d => d.id)).toEqual(rows.slice(0, 125).map(r => r.id));
  expect(transport.calls.map(c => c.input)).toMatchObject([{ supplierId, offset: 0 }, { supplierId, offset: 80 }]);
});
