import { expect, it } from 'vitest';
import { REGISTRY } from '../src/registry/index.js';
import { lists } from '../src/export/lists/index.js';

it('covers every registered ListQuery with distinct bilingual column definitions', () => {
  const ops = [...REGISTRY.values()].filter(
    (e) =>
      'shape' in e.op.input && 'offset' in (e.op.input.shape as object) && 'groupBy' in (e.op.input.shape as object),
  );
  expect(ops.length).toBeGreaterThanOrEqual(31);
  for (const { op } of ops) {
    const cols = lists.get(op.name);
    expect(cols?.length, op.name).toBeGreaterThan(0);
    expect(new Set(cols!.map((c) => c.id)).size).toBe(cols!.length);
    for (const c of cols!) {
      expect(c.fr).toBeTruthy();
      expect(c.ar).toBeTruthy();
    }
  }
});

it('the executor’s internal export page covers exactly the lists with column definitions', async () => {
  const { EXPORT_PAGED_OPS } = await import('../src/executor.js');
  expect([...EXPORT_PAGED_OPS].sort()).toEqual([...lists.keys()].sort());
});

it('stock.items damaged = all minus usable, exact to the thousandth', async () => {
  const { damaged } = await import('../src/export/lists/values.js');
  expect(damaged({ qtyBase: '12.500', usableQtyBase: '10.125' })).toBe('2.375');
  expect(damaged({ qtyBase: '0.001', usableQtyBase: '0' })).toBe('0.001');
  expect(damaged({ qtyBase: '99999999999.999', usableQtyBase: '0.001' })).toBe('99999999999.998');
  expect(damaged({ qtyBase: '-1.5', usableQtyBase: '-2' })).toBe('0.500');
  expect(damaged({ qtyBase: '3', usableQtyBase: '3' })).toBe('0.000');
});

it('W2-C / BTP-006: stock.items "En stock" is the usable stock (the scrap place left out), as the screens', () => {
  const cols = lists.get('stock.items')!;
  const row = { qtyBase: '55.000', usableQtyBase: '53.000' };
  for (const c of cols.filter((x) => x.fr === 'En stock')) expect(c.get(row as never, 'fr')).toBe('53.000');
  expect(cols.filter((x) => x.fr === 'En stock')).toHaveLength(2);
});
