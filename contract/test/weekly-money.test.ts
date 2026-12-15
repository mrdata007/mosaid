import { describe, expect, it } from 'vitest';
import { ALL_OPS, moneySetWeeklyEmail, moneyWeekly, moneyWeeklyEmail, moneyWeeklyRows } from '../src/index.js';

const id = '7d1b2c3e-0000-4000-8000-000000000001';
const fact = { key: 'late', count: 1, centimes: '79995', revision: 'rev1' };
const brief = { state: 'ready', today: '2026-12-14', monday: '2026-12-14', facts: [fact] };
const request = { key: 'late', revision: fact.revision, cursor: null };
const row = { id, source: 'invoice', reference: 'A', party: 'Client', dueDate: '2026-10-29', status: 'posted', centimes: '59996' };
const page = { stale: false, nextCursor: null, rows: [row] };

describe('weekly money brief', () => {
  it('registers two non-shop operations and leaves scope to the server', () => {
    for (const op of [moneyWeekly, moneyWeeklyRows]) {
      expect(ALL_OPS.filter(o => o.name === op.name)).toEqual([op]);
      expect(op.shop).toBe(false);
    }
    expect(moneyWeekly.input.parse({})).toEqual({});
    expect(moneyWeekly.input.safeParse({ companyId: id }).success).toBe(false);
    expect(moneyWeeklyRows.input.parse(request)).toEqual(request);
    for (const extra of [{ companyId: id }, { key: 'all' }, { revision: '' }, { cursor: 'x'.repeat(257) }]) {
      expect(moneyWeeklyRows.input.safeParse({ ...request, ...extra }).success).toBe(false);
    }
  });

  it('only returns distinct nonempty facts when ready', () => {
    expect(moneyWeekly.output.parse(brief)).toEqual(brief);
    for (const state of ['off', 'learning', 'quiet']) {
      expect(moneyWeekly.output.safeParse({ ...brief, state, facts: [] }).success).toBe(true);
      expect(moneyWeekly.output.safeParse({ ...brief, state }).success).toBe(false);
    }
    for (const facts of [[], [fact, fact], [{ ...fact, count: 0 }]]) {
      expect(moneyWeekly.output.safeParse({ ...brief, facts }).success).toBe(false);
    }
  });

  it('preserves exact integer centimes in both responses', () => {
    const centimes = '9007199254740993';
    expect(moneyWeekly.output.parse({ ...brief, facts: [{ ...fact, centimes }] }).facts[0]?.centimes).toBe(centimes);
    expect(moneyWeeklyRows.output.parse({ ...page, rows: [{ ...row, centimes }] }).rows[0]?.centimes).toBe(centimes);
    for (const bad of [1, '0', '-1', '1.00', '1e3', '١']) {
      expect(moneyWeekly.output.safeParse({ ...brief, facts: [{ ...fact, centimes: bad }] }).success).toBe(false);
      expect(moneyWeeklyRows.output.safeParse({ ...page, rows: [{ ...row, centimes: bad }] }).success).toBe(false);
    }
  });

  it('bounds proof pages and rejects data or a cursor after a revision change', () => {
    expect(moneyWeeklyRows.output.safeParse({ ...page, rows: Array(50).fill(row), nextCursor: 'next' }).success).toBe(true);
    expect(moneyWeeklyRows.output.safeParse({ ...page, rows: Array(51).fill(row) }).success).toBe(false);
    const stale = { stale: true, nextCursor: null, rows: [] };
    expect(moneyWeeklyRows.output.parse(stale)).toEqual(stale);
    expect(moneyWeeklyRows.output.safeParse({ ...stale, rows: [row] }).success).toBe(false);
    expect(moneyWeeklyRows.output.safeParse({ ...stale, nextCursor: 'old' }).success).toBe(false);
  });
});

it('exposes only the owner’s preference and accepts explicit email consent without a target address', () => {
  for (const op of [moneyWeeklyEmail, moneySetWeeklyEmail]) {
    expect(ALL_OPS.filter(o => o.name === op.name)).toEqual([op]);
    expect(op.shop).toBe(false);
    for (const state of ['unavailable', 'unverified', 'on', 'off']) expect(op.output.parse({ state })).toEqual({ state });
    expect(op.output.safeParse({ state: 'on', email: 'a@example.test' }).success).toBe(false);
  }
  expect(moneyWeeklyEmail.input.parse({})).toEqual({});
  expect(moneyWeeklyEmail.input.safeParse({ available: true }).success).toBe(false);
  for (const enabled of [true, false]) expect(moneySetWeeklyEmail.input.parse({ enabled })).toEqual({ enabled });
  for (const input of [{}, { enabled: 1 }, { enabled: 'false' }, { enabled: true, companyId: id }, { enabled: true, email: 'a@example.test' }]) {
    expect(moneySetWeeklyEmail.input.safeParse(input).success).toBe(false);
  }
});
