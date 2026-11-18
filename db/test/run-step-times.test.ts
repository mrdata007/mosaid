// 0050: app.run_step_times = the minutes of app.run_step_minutes (live while open, frozen once
// closed), without labour, for every member; another company's run -> no rows.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { acceptPendingSteps } from './fixtures/steps.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import type { Role } from '../src/seed.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let run = '';
const as = (c: InvoicingCo, r: Role): UserCtx => ({ userId: c.co.userIds[r], companyId: c.co.companyId, deviceId: c.co.deviceId });
const at = (m: number) => new Date(Date.UTC(2026, 2, 10, 7, 0, 0) + m * 60_000).toISOString();

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier T');
  B = await seedInvoicing(t, 'Atelier U');
  run = (await t.asUser(as(L, 'owner'), (q) => q<{ id: string }>('SELECT app.create_production_run($1, 1)::text AS id', [L.prod.product])))[0]!.id;
  for (const [step, emp, from, to] of [
    [L.prod.s1, L.prod.e1, 0, 90],
    [L.prod.s2, L.prod.e2, 0, 30],
  ] as const) {
    for (const [kind, m] of [
      ['start', from],
      ['finish', to],
    ] as const) {
      await t.asUser(as(L, 'worker'), (q) =>
        q('SELECT app.record_step_event($1, $2, $3, $4, $5::app.step_event_kind, $6::timestamptz)', [crypto.randomUUID(), run, step, emp, kind, at(m)]),
      );
    }
  }
  await acceptPendingSteps(t, as(L, 'office'), run);
});
afterAll(async () => {
  await t.db.close();
});

const times = (who: UserCtx) =>
  t.asUser(who, (q) => q<{ s: string; e: string; m: string }>('SELECT step_id::text AS s, employee_id::text AS e, minutes::text AS m FROM app.run_step_times($1)', [run]));
const minutes = () =>
  t.asUser(as(L, 'owner'), (q) => q<{ s: string; e: string; m: string }>('SELECT step_id::text AS s, employee_id::text AS e, minutes::text AS m FROM app.run_step_minutes($1)', [run]));

describe('app.run_step_times', () => {
  it('worker (no costs.view) gets the same minutes as run_step_minutes, open and after close; no labour column', async () => {
    await expect(t.asUser(as(L, 'worker'), (q) => q('SELECT * FROM app.run_step_minutes($1)', [run]))).rejects.toThrow(/forbidden_role/);
    expect(await times(as(L, 'worker'))).toEqual(await minutes());
    expect((await times(as(L, 'worker'))).map((r) => Number(r.m)).sort()).toEqual([30, 90]);
    await t.asUser(as(L, 'owner'), (q) => q('SELECT app.close_production_run($1)', [run]));
    expect(await times(as(L, 'worker'))).toEqual(await minutes());
    const cols = await t.asUser(as(L, 'worker'), (q) => q<Record<string, unknown>>('SELECT * FROM app.run_step_times($1)', [run]));
    expect(Object.keys(cols[0]!).sort()).toEqual(['employee_id', 'minutes', 'step_id']);
  });

  it('another company: no rows', async () => {
    expect(await times(as(B, 'owner'))).toEqual([]);
  });
});
