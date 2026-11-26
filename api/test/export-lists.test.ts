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
