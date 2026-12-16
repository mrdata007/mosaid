import { expect, it } from 'vitest';
import { prepareCrmReminder } from '../src/agent/tools/erp/crm-reminder.js';
import type { ReadOp } from '../src/agent/tools/erp/shared.js';

const now = new Date('2026-12-15T23:30:00Z');
const input = { opportunityId: 'card', request: 'Rappelle-moi de suivre cette opportunité le 2026-12-16' };
const card = { id: 'card', name: 'Cuisine', state: 'open', archived: false, email: 'hidden@example.test' };
const kind = { id: 'kind', key: 'reminder', active: true, name: 'Rappel' };
function read(patch: Record<string, unknown> = {}): ReadOp {
  const rows: Record<string, unknown> = {
    'me.permissions': ['crm.view', 'chatter.post'], 'opportunities.get': card, 'activity_types.list': [kind], ...patch,
  };
  return (async op => {
    if (!(op.name in rows)) throw Error('unexpected operation');
    return rows[op.name];
  }) as ReadOp;
}

it('prepares a personal reminder without contact details or a client-selected assignee', async () => {
  const result = await prepareCrmReminder(read(), 'fr', input, now);
  expect(result.payload).toEqual({ opportunityId: 'card', activityTypeId: 'kind', dueDate: '2026-12-16' });
  expect(result.preview.diff.map(d => d.after)).toEqual(['Cuisine', 'Rappel', '2026-12-16']);
  expect(JSON.stringify(result)).not.toContain(card.email);
});
it.each([
  { 'me.permissions': ['crm.view'] }, { 'me.permissions': ['chatter.post'] },
  { 'opportunities.get': null }, { 'opportunities.get': { ...card, id: 'other' } },
  { 'opportunities.get': { ...card, archived: true } }, { 'opportunities.get': { ...card, state: 'won' } },
  { 'opportunities.get': { ...card, name: 'Projet٢' } }, { 'activity_types.list': [kind, kind] },
  { 'activity_types.list': [{ ...kind, active: false }] }, { 'activity_types.list': [{ ...kind, key: 'call' }] },
])('refuses inaccessible or unsafe reminders (%#)', async patch => {
  await expect(prepareCrmReminder(read(patch), 'ar', input, now)).rejects.toThrow();
});
