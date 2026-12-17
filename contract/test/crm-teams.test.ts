import { describe, expect, it } from 'vitest';
import { crmTeamsList, crmTeamsSave } from '../src/ops/crm-teams.js';
import { isPlanReadOp, requiredPlanForOp } from '../src/ops/plan.js';

const user = 'ac48ec60-b6f0-4884-9024-d0489089a0fb';
const other = '42fc1328-8c36-44df-b40e-ed346195ccb4';
const target = { id: null, revision: null };
const team = { name: 'Ventes TEST', active: true, leaderId: user, memberIds: [user, other] };
const create = { clientEventId: other, target, team };

describe('CRM sales team rosters', () => {
  it('uses the CRM plan and reserves the write gate for saving a team', () => {
    expect(requiredPlanForOp(crmTeamsList.name, {})).toBe('pro');
    expect(requiredPlanForOp(crmTeamsSave.name, create)).toBe('pro');
    expect(isPlanReadOp(crmTeamsList.name)).toBe(true);
    expect(isPlanReadOp(crmTeamsSave.name)).toBe(false);
  });

  it('allows a roster with a leader and an explicit revision on update', () => {
    expect(crmTeamsSave.input.parse(create)).toEqual(create);
    const update = { ...create, target: { id: other, revision: 3 }, team: { ...team, active: false } };
    expect(crmTeamsSave.input.parse(update)).toEqual(update);
    expect(crmTeamsSave.input.safeParse({ ...update, target: { id: other, revision: null } }).success).toBe(false);
  });

  it.each([
    { memberIds: [other] }, { memberIds: [] }, { memberIds: [user, user.toUpperCase()] },
    { name: '   ' }, { roleId: other }, { openCount: 12 },
  ])('rejects invalid or privileged fields %j', (change) => {
    expect(crmTeamsSave.input.safeParse({ ...create, team: { ...team, ...change } }).success).toBe(false);
  });

  it('keeps this roster separate from login and role data', () => {
    const member = { userId: user, displayName: 'TEST', eligible: true };
    expect(crmTeamsList.output.safeParse({ teams: [], members: [member] }).success).toBe(true);
    expect(crmTeamsList.output.safeParse({ teams: [], members: [{ ...member, phoneTail: '00' }] }).success).toBe(false);
  });
});
