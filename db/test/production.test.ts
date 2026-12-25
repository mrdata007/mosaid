// Task 6: production memory — runs, step events (device + server time), material usage
// proposed then confirmed (confirming posts stock), AI proposal log, abnormal flag, closing.
// Tests run in order and share state. Hand-computed numbers are in the test names.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  seedCatalog,
  seedCompany,
  seedProduction,
  type SeededCatalog,
  type SeededCompany,
  type SeededProduction,
} from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { acceptPendingSteps } from './fixtures/steps.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let cA: SeededCatalog;
let pA: SeededProduction;
let pB: SeededProduction;

// Runs created along the way.
let R1: string;
let R2: string;
let firstEventId: string;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  cA = await seedCatalog(t, A.companyId);
  await seedCatalog(t, B.companyId);
  pA = await seedProduction(t, A.companyId);
  pB = await seedProduction(t, B.companyId);
});

afterAll(async () => {
  await t.db.close();
});

type RoleName = keyof SeededCompany['userIds'];
function ctx(company: SeededCompany, role: RoleName): UserCtx {
  return { userId: company.userIds[role], companyId: company.companyId, deviceId: company.deviceId };
}
const office = (): UserCtx => ctx(A, 'office');
const owner = (): UserCtx => ctx(A, 'owner');
const worker = (): UserCtx => ctx(A, 'worker');

async function createRun(c: UserCtx, product: string, qty: string): Promise<string> {
  const rows = await t.asUser(c, (q) => q<{ id: string }>('SELECT app.create_production_run($1, $2::numeric)::text AS id', [product, qty]));
  return rows[0]!.id;
}

async function event(
  c: UserCtx,
  run: string,
  step: string,
  employee: string,
  kind: 'start' | 'finish',
  deviceAt: string,
  clientEventId: string = crypto.randomUUID(),
): Promise<string> {
  const rows = await t.asUser(c, (q) =>
    q<{ id: string }>('SELECT app.record_step_event($1, $2, $3, $4, $5::app.step_event_kind, $6::timestamptz)::text AS id', [
      clientEventId,
      run,
      step,
      employee,
      kind,
      deviceAt,
    ]),
  );
  return rows[0]!.id;
}

interface MinutesRow {
  step_id: string;
  employee_id: string;
  minutes: number;
  labour_centimes: number;
}
async function minutes(c: UserCtx, run: string): Promise<MinutesRow[]> {
  const rows = await t.asUser(c, (q) =>
    q<{ step_id: string; employee_id: string; minutes: string; labour_centimes: string }>(
      `SELECT step_id::text, employee_id::text, minutes::text, labour_centimes::text
         FROM app.run_step_minutes($1) ORDER BY step_id, employee_id`,
      [run],
    ),
  );
  return rows.map((r) => ({ ...r, minutes: Number(r.minutes), labour_centimes: Number(r.labour_centimes) }));
}

interface ProposeArgs {
  run: string;
  item: string;
  unit: string;
  qty: string;
  direction?: 'used' | 'returned';
  source?: 'tap_count' | 'ai_photo';
  employee?: string;
  photo?: string | null;
  aiProposal?: string | null;
  clientEventId?: string;
}
async function propose(c: UserCtx, a: ProposeArgs): Promise<string> {
  const rows = await t.asUser(c, (q) =>
    q<{ id: string }>(
      `SELECT app.propose_material_usage($1, $2, $3, $4, $5::numeric, $6::app.usage_direction, $7::app.usage_source, $8, $9, $10)::text AS id`,
      [
        a.clientEventId ?? crypto.randomUUID(),
        a.run,
        a.item,
        a.unit,
        a.qty,
        a.direction ?? 'used',
        a.source ?? 'tap_count',
        a.employee ?? pA.e1,
        a.photo ?? null,
        a.aiProposal ?? null,
      ],
    ),
  );
  return rows[0]!.id;
}

async function confirm(c: UserCtx, usage: string, qty: string | null = null): Promise<string> {
  const rows = await t.asUser(c, (q) => q<{ s: string }>('SELECT app.confirm_material_usage($1, $2::numeric)::text AS s', [usage, qty]));
  return rows[0]!.s;
}

async function reject(c: UserCtx, usage: string): Promise<void> {
  await t.asUser(c, (q) => q('SELECT app.reject_material_usage($1)', [usage]));
}

interface UsageRow {
  status: string;
  proposed_qty_base: string;
  qty_base: string | null;
  check_reason: string | null;
  stock_movement_id: string | null;
}
async function usage(id: string): Promise<UsageRow> {
  const rows = await t.asAdmin((q) =>
    q<UsageRow>(
      `SELECT status::text, proposed_qty_base::text, qty_base::text, check_reason, stock_movement_id::text
         FROM material_usages WHERE id = $1`,
      [id],
    ),
  );
  return rows[0]!;
}

async function movement(id: string): Promise<{ type: string; qty: string; value: number; source_type: string; source_id: string }> {
  const rows = await t.asAdmin((q) =>
    q<{ type: string; qty: string; value: string; source_type: string; source_id: string }>(
      `SELECT movement_type::text AS type, qty_base::text AS qty, value_centimes::text AS value, source_type, source_id::text
         FROM stock_movements WHERE id = $1`,
      [id],
    ),
  );
  const r = rows[0]!;
  return { ...r, value: Number(r.value) };
}

async function level(item: string, location: string): Promise<string | undefined> {
  const rows = await t.asAdmin((q) =>
    q<{ qty: string }>('SELECT qty_base::text AS qty FROM stock_levels WHERE item_id = $1 AND location_id = $2 AND batch_id IS NULL', [
      item,
      location,
    ]),
  );
  return rows[0]?.qty;
}

async function usageMovements(): Promise<number> {
  const rows = await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM stock_movements WHERE source_type = 'material_usage'`));
  return rows[0]!.n;
}

async function runRow(id: string): Promise<{ status: string; needs_check: boolean; is_abnormal: boolean; abnormal_reason: string | null }> {
  const rows = await t.asAdmin((q) =>
    q<{ status: string; needs_check: boolean; is_abnormal: boolean; abnormal_reason: string | null }>(
      'SELECT status::text, needs_check, is_abnormal, abnormal_reason FROM production_runs WHERE id = $1',
      [id],
    ),
  );
  return rows[0]!;
}

describe('production runs', () => {
  it('create_production_run(P, 2) twice -> numbers 1, 2 in the current Casablanca year; worker -> forbidden_role', async () => {
    R1 = await createRun(office(), pA.product, '2');
    R2 = await createRun(owner(), pA.product, '2');
    const rows = await t.asAdmin((q) =>
      q<{ number: number; year: number; status: string; this_year: number }>(
        `SELECT number, year, status::text,
                extract(year FROM now() AT TIME ZONE 'Africa/Casablanca')::int AS this_year
           FROM production_runs WHERE id = ANY ($1::uuid[]) ORDER BY number`,
        [[R1, R2]],
      ),
    );
    expect(rows.map((r) => r.number)).toEqual([1, 2]);
    expect(rows.every((r) => r.year === r.this_year && r.status === 'open')).toBe(true);
    await expect(createRun(worker(), pA.product, '2')).rejects.toThrow('forbidden_role');
    await expect(createRun(office(), pA.product, '0')).rejects.toThrow('invalid_event');
  });
});

describe('step events', () => {
  it('worker: start S1 by E1 08:00, finish 09:00 -> run_step_minutes 60, labour 6000', async () => {
    firstEventId = await event(worker(), R1, pA.s1, pA.e1, 'start', '2026-03-02T08:00:00+01:00');
    await event(worker(), R1, pA.s1, pA.e1, 'finish', '2026-03-02T09:00:00+01:00');
    // Fixed March dates reach the server months late -> past_event, not counted until accepted.
    expect(await minutes(owner(), R1)).toEqual([]);
    expect(await acceptPendingSteps(t, office(), R1)).toBe(2);
    expect(await minutes(owner(), R1)).toEqual([{ step_id: pA.s1, employee_id: pA.e1, minutes: 60, labour_centimes: 6000 }]);
  });

  it('labour is cost data: run_step_minutes as office or worker -> forbidden_role', async () => {
    await expect(minutes(office(), R1)).rejects.toThrow('forbidden_role');
    await expect(minutes(worker(), R1)).rejects.toThrow('forbidden_role');
  });

  it('the same client_event_id sent twice -> same id, one row', async () => {
    const cid = crypto.randomUUID();
    const a = await event(worker(), R2, pA.s2, pA.e2, 'start', '2026-03-02T10:00:00+01:00', cid);
    const b = await event(worker(), R2, pA.s2, pA.e2, 'start', '2026-03-02T10:00:00+01:00', cid);
    expect(b).toBe(a);
    const rows = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM step_events WHERE client_event_id = $1', [cid]));
    expect(rows[0]!.n).toBe(1);
    await event(worker(), R2, pA.s2, pA.e2, 'finish', '2026-03-02T10:30:00+01:00');
  });

  it('overlap: E1 on run A 08:00-10:00 and run B 09:00-11:00 -> A 90 min, B 90 min (labour 9000 each)', async () => {
    const ra = await createRun(office(), pA.product, '1');
    const rb = await createRun(office(), pA.product, '1');
    await event(worker(), ra, pA.s1, pA.e1, 'start', '2026-03-03T08:00:00+01:00');
    await event(worker(), rb, pA.s2, pA.e1, 'start', '2026-03-03T09:00:00+01:00');
    await event(worker(), ra, pA.s1, pA.e1, 'finish', '2026-03-03T10:00:00+01:00');
    await event(worker(), rb, pA.s2, pA.e1, 'finish', '2026-03-03T11:00:00+01:00');
    await acceptPendingSteps(t, office());
    expect(await minutes(owner(), ra)).toEqual([{ step_id: pA.s1, employee_id: pA.e1, minutes: 90, labour_centimes: 9000 }]);
    expect(await minutes(owner(), rb)).toEqual([{ step_id: pA.s2, employee_id: pA.e1, minutes: 90, labour_centimes: 9000 }]);
  });

  it("finish with no start -> stored, needs_check, 'no_open_start'; minutes unchanged", async () => {
    const before = await minutes(owner(), R1);
    const id = await event(worker(), R1, pA.s2, pA.e2, 'finish', '2026-03-04T10:00:00+01:00');
    const rows = await t.asAdmin((q) =>
      q<{ needs_check: boolean; check_reason: string }>('SELECT needs_check, check_reason FROM step_events WHERE id = $1', [id]),
    );
    expect(rows[0]).toEqual({ needs_check: true, check_reason: 'no_open_start' });
    expect(await minutes(owner(), R1)).toEqual(before);
  });

  it("a second start while one is open -> stored, needs_check, 'already_started'", async () => {
    const r = await createRun(office(), pA.product, '1');
    await event(worker(), r, pA.s1, pA.e2, 'start', '2026-03-06T08:00:00+01:00');
    const id = await event(worker(), r, pA.s1, pA.e2, 'start', '2026-03-06T08:10:00+01:00');
    await event(worker(), r, pA.s1, pA.e2, 'finish', '2026-03-06T09:00:00+01:00');
    await acceptPendingSteps(t, office(), r);
    const rows = await t.asAdmin((q) => q<{ check_reason: string }>('SELECT check_reason FROM step_events WHERE id = $1', [id]));
    expect(rows[0]!.check_reason).toBe('already_started');
    // The interval runs from the first start: 60 min at 4000/h = 4000.
    expect(await minutes(owner(), r)).toEqual([{ step_id: pA.s1, employee_id: pA.e2, minutes: 60, labour_centimes: 4000 }]);
  });

  it('start 16:00, auto_pause_open_steps(18:00) -> 1; interval 120 min; run needs_check; worker -> forbidden_role', async () => {
    await event(worker(), R2, pA.s1, pA.e2, 'start', '2026-03-05T16:00:00+01:00');
    await expect(
      t.asUser(worker(), (q) => q(`SELECT app.auto_pause_open_steps('2026-03-05T18:00:00+01:00')`)),
    ).rejects.toThrow('forbidden_role');
    const n = await t.asUser(office(), (q) =>
      q<{ n: number }>(`SELECT app.auto_pause_open_steps('2026-03-05T18:00:00+01:00') AS n`),
    );
    expect(n[0]!.n).toBe(1);
    await acceptPendingSteps(t, office(), R2);
    const s1 = (await minutes(owner(), R2)).find((r) => r.step_id === pA.s1);
    expect(s1).toEqual({ step_id: pA.s1, employee_id: pA.e2, minutes: 120, labour_centimes: 8000 });
    expect((await runRow(R2)).needs_check).toBe(true);
    // Nothing left open -> a second call pauses nothing.
    const again = await t.asUser(office(), (q) => q<{ n: number }>(`SELECT app.auto_pause_open_steps('2026-03-05T18:00:00+01:00') AS n`));
    expect(again[0]!.n).toBe(0);
  });

  it('an event stores device_id from the session, device_at as sent, server_at set by the server', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ device_id: string; device_at: string; has_server_at: boolean; hourly_cost_centimes: string }>(
        `SELECT device_id::text, to_char(device_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI') AS device_at,
                server_at IS NOT NULL AS has_server_at, hourly_cost_centimes::text
           FROM step_events WHERE id = $1`,
        [firstEventId],
      ),
    );
    expect(rows[0]).toEqual({ device_id: A.deviceId, device_at: '2026-03-02T07:00', has_server_at: true, hourly_cost_centimes: '6000' });
  });

  it("device clock more than 5 min ahead of the server -> 'clock_ahead'; 2 min ahead -> no flag", async () => {
    const r = await createRun(office(), pA.product, '1');
    const ahead = await event(worker(), r, pA.s1, pA.e1, 'start', new Date(Date.now() + 10 * 60_000).toISOString());
    const close = await event(worker(), r, pA.s2, pA.e2, 'start', new Date(Date.now() + 2 * 60_000).toISOString());
    const rows = await t.asAdmin((q) =>
      q<{ id: string; needs_check: boolean; check_reason: string | null }>(
        'SELECT id::text, needs_check, check_reason FROM step_events WHERE id = ANY ($1::uuid[])',
        [[ahead, close]],
      ),
    );
    const byId = Object.fromEntries(rows.map((x) => [x.id, x]));
    expect(byId[ahead]).toMatchObject({ needs_check: true, check_reason: 'clock_ahead' });
    expect(byId[close]).toMatchObject({ needs_check: false, check_reason: null });
    // Both starts stay open, so this run cannot be closed.
    await expect(t.asUser(office(), (q) => q('SELECT app.close_production_run($1)', [r]))).rejects.toThrow('run_not_closable');
  });

  it("E1's cost changed to 9000 after the event -> labour still 6000", async () => {
    await t.asUser(office(), (q) => q('SELECT app.set_employee_hourly_cost($1, 9000)', [pA.e1]));
    expect(await minutes(owner(), R1)).toEqual([{ step_id: pA.s1, employee_id: pA.e1, minutes: 60, labour_centimes: 6000 }]);
  });

  it('checker writes nothing: record_step_event -> forbidden_role', async () => {
    await expect(event(ctx(A, 'checker'), R1, pA.s1, pA.e1, 'start', '2026-03-09T08:00:00+01:00')).rejects.toThrow('forbidden_role');
  });
});

describe('material usage', () => {
  it('stock WOOD 40 / 460000; worker proposes used WOOD 4 -> proposed, no movement; office confirms -> -4 / -46000, level 36', async () => {
    await t.asUser(office(), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10, 100000, 'test', NULL)`, [cA.wood, cA.warehouse]),
    );
    await t.asUser(office(), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 30, 360000, 'test', NULL)`, [cA.wood, cA.warehouse]),
    );
    const u = await propose(worker(), { run: R1, item: cA.wood, unit: cA.piece, qty: '4' });
    expect(await usage(u)).toMatchObject({ status: 'proposed', proposed_qty_base: '4.000', qty_base: null, stock_movement_id: null });
    expect(await usageMovements()).toBe(0);

    expect(await confirm(office(), u)).toBe('confirmed');
    const row = await usage(u);
    expect(row).toMatchObject({ status: 'confirmed', qty_base: '4.000' });
    expect(row.stock_movement_id).not.toBeNull();
    expect(await movement(row.stock_movement_id!)).toEqual({
      type: 'issue_production',
      qty: '-4.000',
      value: -46000,
      source_type: 'material_usage',
      source_id: u,
    });
    expect(await level(cA.wood, cA.warehouse)).toBe('36.000');
  });

  it('worker calling confirm -> forbidden_role, level unchanged; office confirms 5 on a line proposed at 4 -> movement -5', async () => {
    const u = await propose(worker(), { run: R1, item: cA.wood, unit: cA.piece, qty: '4' });
    await expect(confirm(worker(), u)).rejects.toThrow('forbidden_role');
    await expect(reject(worker(), u)).rejects.toThrow('forbidden_role');
    expect(await level(cA.wood, cA.warehouse)).toBe('36.000');

    expect(await confirm(office(), u, '5')).toBe('confirmed');
    const row = await usage(u);
    expect(row).toMatchObject({ qty_base: '5.000', proposed_qty_base: '4.000' });
    expect((await movement(row.stock_movement_id!)).qty).toBe('-5.000');
    expect(await level(cA.wood, cA.warehouse)).toBe('31.000');
  });

  it('the same client_event_id proposed twice -> one row', async () => {
    const cid = crypto.randomUUID();
    const a = await propose(worker(), { run: R1, item: cA.screw, unit: cA.piece, qty: '1', clientEventId: cid });
    const b = await propose(worker(), { run: R1, item: cA.screw, unit: cA.piece, qty: '1', clientEventId: cid });
    expect(b).toBe(a);
    await reject(office(), a);
  });

  it('propose SCREW 2 box -> proposed_qty_base 200.000', async () => {
    const u = await propose(worker(), { run: R1, item: cA.screw, unit: cA.box, qty: '2' });
    expect((await usage(u)).proposed_qty_base).toBe('200.000');
  });

  it("propose used WOOD 500, confirm -> needs_check / 'insufficient_stock', no movement", async () => {
    const before = await usageMovements();
    const u = await propose(worker(), { run: R1, item: cA.wood, unit: cA.piece, qty: '500' });
    expect(await confirm(office(), u)).toBe('needs_check');
    expect(await usage(u)).toMatchObject({ status: 'needs_check', check_reason: 'insufficient_stock', stock_movement_id: null });
    expect(await usageMovements()).toBe(before);
    expect(await level(cA.wood, cA.warehouse)).toBe('31.000');
  });

  it('returned WOOD 1, confirm -> return_production +1 at current CMUP 11500', async () => {
    // 40 / 460000 - 4 (46000) - 5 (57500) = 31 / 356500 -> CMUP 11500.
    const u = await propose(worker(), { run: R1, item: cA.wood, unit: cA.piece, qty: '1', direction: 'returned' });
    expect(await confirm(office(), u)).toBe('confirmed');
    const m = await movement((await usage(u)).stock_movement_id!);
    expect(m).toMatchObject({ type: 'return_production', qty: '1.000', value: 11500 });
    expect(await level(cA.wood, cA.warehouse)).toBe('32.000');
  });

  it('confirm twice -> already_decided; reject -> rejected, no movement; reject a decided line -> already_decided', async () => {
    const u = await propose(worker(), { run: R1, item: cA.wood, unit: cA.piece, qty: '1' });
    await confirm(office(), u);
    await expect(confirm(office(), u)).rejects.toThrow('already_decided');
    await expect(reject(office(), u)).rejects.toThrow('already_decided');

    const before = await usageMovements();
    const v = await propose(worker(), { run: R1, item: cA.wood, unit: cA.piece, qty: '1' });
    await reject(office(), v);
    expect(await usage(v)).toMatchObject({ status: 'rejected', stock_movement_id: null });
    expect(await usageMovements()).toBe(before);
    await expect(confirm(office(), v)).rejects.toThrow('already_decided');
  });

  it('ai_photo without photo_path (or without proposal) -> rejected; with a logged proposal, confirm marks it confirmed', async () => {
    await expect(propose(worker(), { run: R1, item: cA.wood, unit: cA.piece, qty: '1', source: 'ai_photo' })).rejects.toThrow(
      'invalid_event',
    );
    await expect(
      propose(worker(), { run: R1, item: cA.wood, unit: cA.piece, qty: '1', source: 'ai_photo', photo: 'photos/u1.jpg' }),
    ).rejects.toThrow('invalid_event');

    const logged = await t.asUser(worker(), (q) =>
      q<{ id: string }>(
        `SELECT app.log_ai_proposal('material_count', 'photos/u1.jpg', 'test-model', 1200, 80, 3500, '{"qty": 1}'::jsonb)::text AS id`,
      ),
    );
    const proposal = logged[0]!.id;
    const u = await propose(worker(), {
      run: R1,
      item: cA.wood,
      unit: cA.piece,
      qty: '1',
      source: 'ai_photo',
      photo: 'photos/u1.jpg',
      aiProposal: proposal,
    });
    expect(await confirm(office(), u)).toBe('confirmed');
    const p = await t.asAdmin((q) =>
      q<{ status: string; decided_by: string }>('SELECT status::text, decided_by::text FROM ai_proposals WHERE id = $1', [proposal]),
    );
    expect(p[0]).toEqual({ status: 'confirmed', decided_by: A.userIds.office });

    // AI log is owner-only.
    const seenBy = async (role: RoleName): Promise<number> =>
      (await t.asUser(ctx(A, role), (q) => q<{ n: number }>('SELECT count(*)::int AS n FROM ai_proposals')))[0]!.n;
    expect(await seenBy('owner')).toBe(1);
    expect(await seenBy('office')).toBe(0);
    expect(await seenBy('worker')).toBe(0);
    expect(await seenBy('checker')).toBe(0);
  });

  it('close_production_run with a proposed (or needs_check) usage -> run_not_closable; after deciding -> closed', async () => {
    await expect(t.asUser(office(), (q) => q('SELECT app.close_production_run($1)', [R1]))).rejects.toThrow('run_not_closable');
    const open = await t.asAdmin((q) =>
      q<{ id: string }>(`SELECT id::text FROM material_usages WHERE run_id = $1 AND status IN ('proposed', 'needs_check')`, [R1]),
    );
    expect(open.length).toBe(2); // SCREW 2 box (proposed) and WOOD 500 (needs_check)
    await reject(office(), open[0]!.id);
    await expect(t.asUser(office(), (q) => q('SELECT app.close_production_run($1)', [R1]))).rejects.toThrow('run_not_closable');
    await reject(office(), open[1]!.id);

    await expect(t.asUser(worker(), (q) => q('SELECT app.close_production_run($1)', [R1]))).rejects.toThrow('forbidden_role');
    await t.asUser(office(), (q) => q('SELECT app.close_production_run($1)', [R1]));
    expect((await runRow(R1)).status).toBe('closed');
    await expect(t.asUser(office(), (q) => q('SELECT app.close_production_run($1)', [R1]))).rejects.toThrow('run_not_closable');
  });

  it("drafts on a closed run are kept: event -> 'run_closed', ignored; usage -> needs_check 'run_closed', confirm posts nothing", async () => {
    const before = await minutes(owner(), R1);
    const id = await event(worker(), R1, pA.s1, pA.e1, 'start', '2026-03-10T08:00:00+01:00');
    const rows = await t.asAdmin((q) =>
      q<{ needs_check: boolean; check_reason: string }>('SELECT needs_check, check_reason FROM step_events WHERE id = $1', [id]),
    );
    expect(rows[0]).toEqual({ needs_check: true, check_reason: 'run_closed' });
    expect(await minutes(owner(), R1)).toEqual(before);

    const moves = await usageMovements();
    const u = await propose(worker(), { run: R1, item: cA.wood, unit: cA.piece, qty: '1' });
    expect(await usage(u)).toMatchObject({ status: 'needs_check', check_reason: 'run_closed' });
    expect(await confirm(office(), u)).toBe('needs_check');
    expect(await usageMovements()).toBe(moves);
    await reject(office(), u);
  });

  it('set_run_abnormal: office flags and clears; worker -> forbidden_role', async () => {
    await t.asUser(office(), (q) => q(`SELECT app.set_run_abnormal($1, true, 'machine en panne')`, [R1]));
    expect(await runRow(R1)).toMatchObject({ is_abnormal: true, abnormal_reason: 'machine en panne' });
    await t.asUser(office(), (q) => q('SELECT app.set_run_abnormal($1, false, NULL)', [R1]));
    expect(await runRow(R1)).toMatchObject({ is_abnormal: false, abnormal_reason: null });
    await expect(t.asUser(worker(), (q) => q(`SELECT app.set_run_abnormal($1, true, 'x')`, [R1]))).rejects.toThrow('forbidden_role');
  });
});

describe('employees and visibility', () => {
  it('list_employee_faces() as personal worker (0410: production.draft) and as office -> 2 rows, no cost column; worker select on employees -> 0 rows', async () => {
    const wFaces = await t.asUser(worker(), (q) => q<Record<string, unknown>>('SELECT * FROM app.list_employee_faces()'));
    expect(wFaces.length).toBe(2);
    expect(Object.keys(wFaces[0]!).sort()).toEqual(['display_name', 'face_photo_path', 'id']);
    const faces = await t.asUser(office(), (q) => q<Record<string, unknown>>('SELECT * FROM app.list_employee_faces()'));
    expect(faces.length).toBe(2);
    expect(Object.keys(faces[0]!).sort()).toEqual(['display_name', 'face_photo_path', 'id']);
    const rows = await t.asUser(worker(), (q) => q<{ n: number }>('SELECT count(*)::int AS n FROM employees'));
    expect(rows[0]!.n).toBe(0);
  });

  it('checker sees employees but selecting hourly_cost_centimes is denied; office reads and writes cost via employee_costs', async () => {
    const seen = await t.asUser(ctx(A, 'checker'), (q) => q<{ display_name: string }>('SELECT display_name FROM employees ORDER BY display_name'));
    expect(seen.map((r) => r.display_name)).toEqual(['E1', 'E2']);
    await expect(t.asUser(ctx(A, 'checker'), (q) => q('SELECT hourly_cost_centimes FROM employees'))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(office(), (q) => q('SELECT hourly_cost_centimes FROM employees'))).rejects.toThrow(/permission denied/);

    const costs = async (role: RoleName): Promise<string[]> =>
      (
        await t.asUser(ctx(A, role), (q) =>
          q<{ c: string }>('SELECT hourly_cost_centimes::text AS c FROM employee_costs ORDER BY hourly_cost_centimes'),
        )
      ).map((r) => r.c);
    expect(await costs('office')).toEqual(['4000', '9000']);
    expect(await costs('owner')).toEqual(['4000', '9000']);
    expect(await costs('checker')).toEqual([]);
    expect(await costs('worker')).toEqual([]);

    // Office creates an employee (payroll setup); checker cannot.
    await t.asUser(office(), async (q) => {
      const e3 = await q<{ id: string }>(
        `INSERT INTO employees (company_id, display_name, face_photo_path) VALUES ($1, 'E3', 'e3.jpg') RETURNING id::text AS id`,
        [A.companyId],
      );
      await q('SELECT app.set_employee_hourly_cost($1, 5000)', [e3[0]!.id]);
    });
    await expect(
      t.asUser(ctx(A, 'checker'), (q) =>
        q(`INSERT INTO employees (company_id, display_name, face_photo_path) VALUES ($1, 'E4', 'e4.jpg')`, [
          A.companyId,
        ]),
      ),
    ).rejects.toThrow(/row-level security/);
    await t.asUser(office(), (q) => q(`UPDATE employees SET active = false WHERE display_name = 'E3'`));
  });

  it('step_events hide the copied hourly cost from app_user', async () => {
    await expect(t.asUser(owner(), (q) => q('SELECT hourly_cost_centimes FROM step_events'))).rejects.toThrow(/permission denied/);
    const rows = await t.asUser(worker(), (q) => q<{ n: number }>('SELECT count(*)::int AS n FROM step_events'));
    expect(rows[0]!.n).toBeGreaterThan(0);
  });

  it('a product step cannot exist without a photo', async () => {
    await expect(
      t.asUser(office(), (q) =>
        q(`INSERT INTO product_steps (company_id, product_id, position, name) VALUES ($1, $2, 3, 'S3')`, [A.companyId, pA.product]),
      ),
    ).rejects.toThrow(/null value in column "photo_path"/);
  });
});

describe('cross-company', () => {
  it("B cannot touch A's production: every function -> not_found / nothing; B sees no A rows", async () => {
    const u = await propose(worker(), { run: R2, item: cA.wood, unit: cA.piece, qty: '1' });
    const bOffice = ctx(B, 'office');
    const bWorker = ctx(B, 'worker');

    await expect(confirm(bOffice, u)).rejects.toThrow('not_found');
    await expect(reject(bOffice, u)).rejects.toThrow('not_found');
    await expect(createRun(bOffice, pA.product, '1')).rejects.toThrow('not_found');
    await expect(event(bWorker, R2, pA.s1, pA.e1, 'start', '2026-03-11T08:00:00+01:00')).rejects.toThrow('not_found');
    await expect(propose(bWorker, { run: R2, item: cA.wood, unit: cA.piece, qty: '1', employee: pB.e1 })).rejects.toThrow('not_found');
    await expect(t.asUser(bOffice, (q) => q('SELECT app.close_production_run($1)', [R2]))).rejects.toThrow('not_found');
    await expect(t.asUser(bOffice, (q) => q(`SELECT app.set_run_abnormal($1, true, 'x')`, [R2]))).rejects.toThrow('not_found');
    expect(await minutes(ctx(B, 'owner'), R1)).toEqual([]);

    // B's own run cannot use A's step, employee or item.
    const rb = await createRun(bOffice, pB.product, '1');
    await expect(event(bWorker, rb, pA.s1, pB.e1, 'start', '2026-03-11T08:00:00+01:00')).rejects.toThrow('not_found');
    await expect(event(bWorker, rb, pB.s1, pA.e1, 'start', '2026-03-11T08:00:00+01:00')).rejects.toThrow('not_found');
    await expect(propose(bWorker, { run: rb, item: cA.wood, unit: cA.piece, qty: '1', employee: pB.e1 })).rejects.toThrow('not_found');

    // A's open start (clock test run) is not paused by B.
    const n = await t.asUser(bOffice, (q) => q<{ n: number }>(`SELECT app.auto_pause_open_steps(now()) AS n`));
    expect(n[0]!.n).toBe(0);

    const faces = await t.asUser(bOffice, (q) => q<{ display_name: string }>('SELECT display_name FROM app.list_employee_faces()'));
    expect(faces.map((f) => f.display_name).sort()).toEqual(['E1', 'E2']);
    const bFaceIds = await t.asUser(bOffice, (q) => q<{ id: string }>('SELECT id::text FROM app.list_employee_faces()'));
    expect(bFaceIds.map((f) => f.id).sort()).toEqual([pB.e1, pB.e2].sort());

    for (const sql of [
      'SELECT count(*)::int AS n FROM production_runs',
      'SELECT count(*)::int AS n FROM step_events',
      'SELECT count(*)::int AS n FROM material_usages',
      'SELECT count(*)::int AS n FROM employees',
      'SELECT count(*)::int AS n FROM employee_costs',
      'SELECT count(*)::int AS n FROM products',
      'SELECT count(*)::int AS n FROM product_steps',
      'SELECT count(*)::int AS n FROM ai_proposals',
    ]) {
      const rows = await t.asUser(ctx(B, 'owner'), (q) =>
        q<{ n: number }>(`${sql} WHERE company_id = $1`, [A.companyId]),
      );
      expect(rows[0]!.n, sql).toBe(0);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Review fixes (0011). Companies C and D on their own, so nothing here touches the A state above.
// ---------------------------------------------------------------------------------------------

describe('review fixes: late events and long intervals wait for the office', () => {
  let C: SeededCompany;
  let pC: SeededProduction;
  const cOffice = (): UserCtx => ctx(C, 'office');
  const cOwner = (): UserCtx => ctx(C, 'owner');
  const cWorker = (): UserCtx => ctx(C, 'worker');
  const HOUR = 3_600_000;
  const iso = (ms: number): string => new Date(ms).toISOString();

  beforeAll(async () => {
    C = await seedCompany(t, 'Atelier C');
    await seedCatalog(t, C.companyId);
    pC = await seedProduction(t, C.companyId);
  });

  async function reasonOf(id: string): Promise<{ needs_check: boolean; check_reason: string | null }> {
    const rows = await t.asAdmin((q) =>
      q<{ needs_check: boolean; check_reason: string | null }>('SELECT needs_check, check_reason FROM step_events WHERE id = $1', [id]),
    );
    return rows[0]!;
  }
  const decide = (c: UserCtx, id: string, accept: boolean): Promise<unknown> =>
    t.asUser(c, (q) => q('SELECT app.decide_step_event($1, $2)', [id, accept]));

  it('holds an earlier duplicate start out of the live sequence and preserves closability', async () => {
    const [worker] = await t.asAdmin(q => q<{ id: string }>(
      "INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes) VALUES ($1, 'Offline', 'test.jpg', 4000) RETURNING id", [C.companyId]));
    const r = await createRun(cOffice(), pC.product, '1');
    const now = Date.now() - 1000;
    await event(cWorker(), r, pC.s1, worker!.id, 'start', iso(now - HOUR));
    await event(cWorker(), r, pC.s1, worker!.id, 'finish', iso(now));
    const older = await event(cWorker(), r, pC.s1, worker!.id, 'start', iso(now - 2 * HOUR));
    expect(await reasonOf(older)).toEqual({ needs_check: true, check_reason: 'already_started' });
    expect(await minutes(cOwner(), r)).toMatchObject([{ minutes: 60 }]);
    await t.asUser(cOffice(), q => q('SELECT app.close_production_run($1)', [r]));
  });

  it('pairs a missing offline finish before a later start for office review', async () => {
    const [worker] = await t.asAdmin(q => q<{ id: string }>(
      "INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes) VALUES ($1, 'Offline', 'test.jpg', 4000) RETURNING id", [C.companyId]));
    const r = await createRun(cOffice(), pC.product, '1');
    const now = Date.now() - 4 * HOUR;
    await event(cWorker(), r, pC.s1, worker!.id, 'start', iso(now + 2 * HOUR));
    await event(cWorker(), r, pC.s1, worker!.id, 'finish', iso(now + 3 * HOUR));
    const early = await event(cWorker(), r, pC.s1, worker!.id, 'start', iso(now));
    await event(cWorker(), r, pC.s1, worker!.id, 'finish', iso(now + HOUR));
    expect(await reasonOf(early)).toEqual({ needs_check: true, check_reason: 'past_event' });
    await decide(cOffice(), early, true);
    expect(await minutes(cOwner(), r)).toMatchObject([{ minutes: 120 }]);
    await t.asUser(cOffice(), q => q('SELECT app.close_production_run($1)', [r]));
  });

  it.each([true, false])('sends a late 12:00 finish before the 17:00 finish to office review (accept = %s)', async accept => {
    const [worker] = await t.asAdmin(q => q<{ id: string }>(
      "INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes) VALUES ($1, 'Late finish', 'test.jpg', 4000) RETURNING id", [C.companyId]));
    const run = await createRun(cOffice(), pC.product, '1');
    // Also exercise a recent upload that the ordinary >12 h lateness rule would not flag.
    const eight = accept ? Date.parse('2026-03-10T08:00:00+01:00') : Date.now() - 9 * HOUR - 1000;
    const tap = (kind: 'start' | 'finish', hour: number, key = crypto.randomUUID()) =>
      event(cWorker(), run, pC.s1, worker!.id, kind, iso(eight + (hour - 8) * HOUR), key);
    await tap('start', 8);
    await tap('finish', 17);
    await acceptPendingSteps(t, cOffice(), run);
    expect(await minutes(cOwner(), run)).toMatchObject([{ minutes: 540 }]);

    const key = crypto.randomUUID();
    const late = await tap('finish', 12, key);
    expect(await reasonOf(late)).toEqual({ needs_check: true, check_reason: 'past_event' });
    expect(await tap('finish', 12, key)).toBe(late);
    const close = () => t.asUser(cOffice(), q => q('SELECT app.close_production_run($1)', [run]));
    await expect(close()).rejects.toThrow('run_not_closable');
    await decide(cOffice(), late, accept);
    await close();
    expect(await minutes(cOwner(), run)).toMatchObject([{ minutes: accept ? 240 : 540 }]);
  });

  it("probe: start 10 days ago, finish now -> 'past_event' + 'long_interval', not counted, run not closable", async () => {
    const r = await createRun(cOffice(), pC.product, '1');
    const now = Date.now() - 1000;
    const start = await event(cWorker(), r, pC.s1, pC.e2, 'start', iso(now - 10 * 24 * HOUR));
    const finish = await event(cWorker(), r, pC.s1, pC.e2, 'finish', iso(now));
    expect(await reasonOf(start)).toEqual({ needs_check: true, check_reason: 'past_event' });
    expect(await reasonOf(finish)).toEqual({ needs_check: true, check_reason: 'long_interval' });
    expect(await minutes(cOwner(), r)).toEqual([]);
    await expect(t.asUser(cOffice(), (q) => q('SELECT app.close_production_run($1)', [r]))).rejects.toThrow('run_not_closable');

    // Worker and checker cannot decide; office accepts the start only -> still not counted.
    await expect(decide(cWorker(), start, true)).rejects.toThrow('forbidden_role');
    await expect(decide(ctx(C, 'checker'), start, true)).rejects.toThrow('forbidden_role');
    await decide(cOffice(), start, true);
    expect(await reasonOf(start)).toEqual({ needs_check: false, check_reason: 'past_event' });
    expect(await minutes(cOwner(), r)).toEqual([]);
    await expect(decide(cOffice(), start, true)).rejects.toThrow('already_decided');

    // Accepting the finish too -> 10 days = 14400 min at 4000/h = 960000.
    await decide(cOwner(), finish, true);
    expect(await minutes(cOwner(), r)).toEqual([{ step_id: pC.s1, employee_id: pC.e2, minutes: 14400, labour_centimes: 960000 }]);
    await t.asUser(cOffice(), (q) => q('SELECT app.close_production_run($1)', [r]));
  });

  it("a short interval sent 13 h late -> both 'past_event'; rejecting the start keeps it out, run closable", async () => {
    const r = await createRun(cOffice(), pC.product, '1');
    const now = Date.now();
    const start = await event(cWorker(), r, pC.s1, pC.e1, 'start', iso(now - 14 * HOUR));
    const finish = await event(cWorker(), r, pC.s1, pC.e1, 'finish', iso(now - 13 * HOUR));
    expect((await reasonOf(start)).check_reason).toBe('past_event');
    expect((await reasonOf(finish)).check_reason).toBe('past_event');
    await decide(cOffice(), start, false);
    await decide(cOffice(), finish, true);
    expect(await minutes(cOwner(), r)).toEqual([]);
    await t.asUser(cOffice(), (q) => q('SELECT app.close_production_run($1)', [r]));
  });

  it('11 h sent on time -> no flag, counted at once (660 min at 6000/h = 66000)', async () => {
    const r = await createRun(cOffice(), pC.product, '1');
    const now = Date.now() - 1000;
    const s = await event(cWorker(), r, pC.s2, pC.e1, 'start', iso(now - 11 * HOUR));
    const f = await event(cWorker(), r, pC.s2, pC.e1, 'finish', iso(now));
    expect(await reasonOf(s)).toEqual({ needs_check: false, check_reason: null });
    expect(await reasonOf(f)).toEqual({ needs_check: false, check_reason: null });
    expect(await minutes(cOwner(), r)).toEqual([{ step_id: pC.s2, employee_id: pC.e1, minutes: 660, labour_centimes: 66000 }]);
  });

  it('auto_pause closing an interval longer than 12 h -> long_interval, not counted until accepted (780 min, 52000)', async () => {
    const r = await createRun(cOffice(), pC.product, '1');
    // Own employee (4000/h), so no overlap with the intervals above.
    const e3 = (
      await t.asAdmin((q) =>
        q<{ id: string }>(
          `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes) VALUES ($1, 'E3', 'e3.jpg', 4000) RETURNING id::text AS id`,
          [C.companyId],
        ),
      )
    )[0]!.id;
    const now = Date.now() - 1000;
    await event(cWorker(), r, pC.s1, e3, 'start', iso(now - 11 * HOUR));
    const n = await t.asUser(cOffice(), (q) =>
      q<{ n: number }>('SELECT app.auto_pause_open_steps($1::timestamptz) AS n', [iso(now + 2 * HOUR)]),
    );
    expect(n[0]!.n).toBe(1);
    const pause = await t.asAdmin((q) =>
      q<{ id: string; needs_check: boolean; check_reason: string | null }>(
        `SELECT id::text, needs_check, check_reason FROM step_events WHERE run_id = $1 AND kind = 'auto_pause'`,
        [r],
      ),
    );
    expect(pause[0]).toMatchObject({ needs_check: true, check_reason: 'long_interval' });
    expect(await minutes(cOwner(), r)).toEqual([]);
    await decide(cOffice(), pause[0]!.id, true);
    expect(await minutes(cOwner(), r)).toEqual([{ step_id: pC.s1, employee_id: e3, minutes: 780, labour_centimes: 52000 }]);
  });

  it('deciding an event that does not wait (no flag, no_open_start) -> invalid_event; other company -> not_found', async () => {
    const r = await createRun(cOffice(), pC.product, '1');
    const plain = await event(cWorker(), r, pC.s1, pC.e1, 'start', iso(Date.now() - 1000));
    const orphan = await event(cWorker(), r, pC.s2, pC.e1, 'finish', iso(Date.now() - 1000));
    expect((await reasonOf(orphan)).check_reason).toBe('no_open_start');
    await expect(decide(cOffice(), plain, true)).rejects.toThrow('invalid_event');
    await expect(decide(cOffice(), orphan, true)).rejects.toThrow('invalid_event');
    await expect(decide(ctx(A, 'office'), plain, true)).rejects.toThrow('not_found');
  });
});

describe('review fixes: safe usage drafts and AI log caps', () => {
  let D: SeededCompany;
  let cD: SeededCatalog;
  let pD: SeededProduction;
  let run: string;
  const dOffice = (): UserCtx => ctx(D, 'office');
  const dWorker = (): UserCtx => ctx(D, 'worker');

  beforeAll(async () => {
    D = await seedCompany(t, 'Atelier D');
    cD = await seedCatalog(t, D.companyId);
    pD = await seedProduction(t, D.companyId);
    run = await createRun(dOffice(), pD.product, '1');
  });

  async function proposeD(qty: string): Promise<string> {
    const rows = await t.asUser(dWorker(), (q) =>
      q<{ id: string }>(
        `SELECT app.propose_material_usage($1, $2, $3, $4, $5::numeric, 'used', 'tap_count', $6)::text AS id`,
        [crypto.randomUUID(), run, cD.wood, cD.piece, qty, pD.e1],
      ),
    );
    return rows[0]!.id;
  }

  it("qty 0.0004 (rounds to 0) and -5 -> stored as needs_check 'invalid_qty', no error, nothing posted", async () => {
    for (const qty of ['0.0004', '-5']) {
      const u = await proposeD(qty);
      expect(await usage(u), qty).toMatchObject({ status: 'needs_check', check_reason: 'invalid_qty', stock_movement_id: null });
      const sent = await t.asAdmin((q) => q<{ s: string }>('SELECT sent_qty::text AS s FROM material_usages WHERE id = $1', [u]));
      expect(sent[0]!.s).toBe(qty);
    }
    const moves = await t.asAdmin((q) =>
      q<{ n: number }>('SELECT count(*)::int AS n FROM stock_movements WHERE company_id = $1', [D.companyId]),
    );
    expect(moves[0]!.n).toBe(0);
  });

  it('confirming an invalid_qty line without a valid quantity -> invalid_quantity; the office may reject it', async () => {
    const u = await proposeD('0.0004');
    await expect(confirm(dOffice(), u)).rejects.toThrow('invalid_quantity');
    await expect(confirm(dOffice(), u, '0')).rejects.toThrow('invalid_quantity');
    await reject(dOffice(), u);
    expect((await usage(u)).status).toBe('rejected');
  });

  const logAi = (cost: string, payload: string): Promise<unknown> =>
    t.asUser(dWorker(), (q) =>
      q(`SELECT app.log_ai_proposal('material_count', 'p.jpg', 'test-model', 10, 10, $1::bigint, $2::jsonb)`, [cost, payload]),
    );

  it('log_ai_proposal: output over 64 KB or cost outside 0..10,000,000 -> invalid_event; the limits themselves pass', async () => {
    await expect(logAi('1', JSON.stringify({ text: 'a'.repeat(70_000) }))).rejects.toThrow('invalid_event');
    await expect(logAi('-1', '{}')).rejects.toThrow('invalid_event');
    await expect(logAi('10000001', '{}')).rejects.toThrow('invalid_event');
    await logAi('0', '{}');
    await logAi('10000000', JSON.stringify({ text: 'a'.repeat(60_000) }));
  });
});
