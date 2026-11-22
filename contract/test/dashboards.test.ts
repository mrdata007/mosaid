import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { DashboardLayout, dashboardsCreate, dashboardsReorder, dashboardsSaveLayout } from '../src/index.js';

it('validates names in Unicode code points, fixed icons, personal inputs and exact slots', () => {
  const clientEventId = randomUUID();
  const create = (name: string, extra = {}) => dashboardsCreate.input.safeParse({ clientEventId, name, ...extra });
  expect(create(' لوحة ' ).data?.name).toBe('لوحة');
  expect(create('😀'.repeat(40)).success).toBe(true);
  for (const name of [' ', '😀'.repeat(41), '\0', '\ud800']) expect(create(name).success).toBe(false);
  expect(create('X', { companyId: randomUUID() }).success).toBe(false);
  expect(create('X', { icon: 'private' }).success).toBe(false);
  const id = randomUUID();
  expect(dashboardsReorder.input.safeParse({ clientEventId, ids: [id,id] }).success).toBe(false);
  const edit = (action: object) => dashboardsSaveLayout.input.safeParse({ clientEventId, id, version: 1, edits: [action] }).success;
  expect(edit({ op: 'add', tile: 'future', size: 's', after: null })).toBe(false);
  expect(edit({ op: 'resize', tile: 'cash', size: 'huge' })).toBe(false);
  expect(edit({ op: 'remove', tile: 'cash', amount: 100 })).toBe(false);
  const slots = Array.from({length: 24}, (_, i) => ({ tile: 'future' + i, size: 's' }));
  expect(DashboardLayout.safeParse(slots).success).toBe(true);
  expect(DashboardLayout.safeParse([...slots, {tile:'future25', size:'s'}]).success).toBe(false);
  expect(DashboardLayout.safeParse([slots[0],slots[0]]).success).toBe(false);
});
