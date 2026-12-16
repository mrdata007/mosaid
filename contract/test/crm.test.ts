// CRM (0145): the contract side. Op names, enums-only list queries, bounded inputs.
import { describe, expect, it } from 'vitest';
import {
  ALL_OPS,
  API_ERROR_CODES,
  CRM_OPS,
  OpportunitiesQuery,
  opportunitiesAggregate,
  opportunitiesCreate,
  opportunitiesRemind,
  opportunitiesMarkLost,
  opportunitiesUpdate,
  crmStagesReorder,
  crmTagsSave,
  RecordType,
} from '../src/index.js';

const ID = '7d1b2c3e-0000-4000-8000-000000000001';

describe('crm contract', () => {
  it('19 ops, all in ALL_OPS, none for the shop phone, none step-up, names in the four families', () => {
    expect(CRM_OPS.length).toBe(19);
    expect(CRM_OPS).toContain(opportunitiesRemind);
    for (const o of CRM_OPS) {
      expect(ALL_OPS).toContain(o);
      expect([o.name, o.shop, o.stepUp]).toEqual([o.name, false, false]);
      expect(o.name).toMatch(/^(opportunities|crm_stages|crm_lost_reasons|crm_tags)\.[a-z_]+$/);
    }
    expect(new Set(ALL_OPS.map((o) => o.name)).size).toBe(ALL_OPS.length);
    expect(API_ERROR_CODES).toContain('customer_required');
    expect(RecordType.options).toContain('opportunity');
  });

  it('limits reminders to a card, date, reminder type and event key', () => {
    const input = { opportunityId: ID, activityTypeId: ID, dueDate: '2027-01-02', clientEventId: ID };
    expect(opportunitiesRemind.input.parse(input)).toEqual(input);
    for (const extra of [{ assignedUserId: ID }, { note: 'other' }, { summary: 'other' }, { companyId: ID }])
      expect(opportunitiesRemind.input.safeParse({ ...input, ...extra }).success).toBe(false);
  });

  it('list and aggregate queries: defaults, enums only', () => {
    expect(OpportunitiesQuery.parse({})).toMatchObject({ filters: [], sort: { field: 'position', dir: 'asc' }, tagId: null, stageId: null, groupKey: null });
    expect(OpportunitiesQuery.safeParse({ filters: ['hot'] }).success).toBe(false);
    expect(OpportunitiesQuery.safeParse({ groupBy: 'close_month', search: { field: 'contact', text: '0600' } }).success).toBe(true);
    expect(OpportunitiesQuery.safeParse({ sort: { field: 'probability', dir: 'asc' } }).success).toBe(false);
    expect(opportunitiesAggregate.input.parse({})).toEqual({ filters: [], search: null, tagId: null });
    expect(opportunitiesAggregate.input.safeParse({ groupBy: 'stage' }).success).toBe(false);
  });

  it('writes: stars 0..3, probability 0..10000, e-mail shape, sources fixed, reason required', () => {
    const base = { clientEventId: ID, name: 'Cuisine' };
    expect(opportunitiesCreate.input.parse(base)).toMatchObject({ stageId: null });
    expect(opportunitiesCreate.input.safeParse({ ...base, priority: 4 }).success).toBe(false);
    expect(opportunitiesCreate.input.safeParse({ ...base, probabilityBp: 10_001 }).success).toBe(false);
    expect(opportunitiesCreate.input.safeParse({ ...base, email: 'x' }).success).toBe(false);
    expect(opportunitiesCreate.input.safeParse({ ...base, email: '' }).success).toBe(true);
    expect(opportunitiesCreate.input.safeParse({ ...base, source: 'fax' }).success).toBe(false);
    expect(opportunitiesCreate.input.safeParse({ ...base, expectedRevenueCentimes: -1 }).success).toBe(false);
    expect(opportunitiesCreate.input.safeParse({ ...base, name: ' ' }).success).toBe(false);
    expect(opportunitiesUpdate.input.safeParse({ opportunityId: ID, fields: { state: 'won' } }).success).toBe(false);
    expect(opportunitiesMarkLost.input.safeParse({ opportunityId: ID }).success).toBe(false);
    expect(opportunitiesMarkLost.input.parse({ opportunityId: ID, lostReasonId: ID })).toMatchObject({ note: '' });
    expect(crmStagesReorder.input.safeParse({ stageIds: [] }).success).toBe(false);
    expect(crmTagsSave.input.safeParse({ name: 'X', color: 12 }).success).toBe(false);
  });
});
