// Finance agent V1 database tests (spec §12, §13; migrations 0706-0710; audit B1-B4, SHOULD 1-7,
// builder fixes #1-#7; accountant-side answers).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedPartners, type SeededCatalog, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let cat: SeededCatalog;
let customer: string;
let supplier: string;

const ctx = (role: keyof SeededCompany['userIds']): UserCtx => ({
  userId: A.userIds[role],
  companyId: A.companyId,
  deviceId: A.deviceId,
});

async function asAuth<R>(fn: (q: <T>(sql: string, params?: unknown[]) => Promise<T[]>) => Promise<R>): Promise<R> {
  return t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return fn(q);
  });
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atlas Négoce Test');
  cat = await seedCatalog(t, A.companyId);
  ({ customer, supplier } = await seedPartners(t, A));
  // Mark A as a seeded test company and add to staff rollout list for tests
  await t.asAdmin(async (q) => {
    await q(`INSERT INTO app.test_companies (company_id, origin) VALUES ($1, 'seed')`, [A.companyId]);
    await q(`SELECT app.admin_set_finance_rollout($1, true, false, 'db test')`, [A.companyId]);
  });
}, 120_000);

afterAll(async () => {
  await t.db.close();
});

describe('0706-0710 Finance agent V1 — core guards, rollout & _ai_worst_case pin', () => {
  it('pins every task branch of app._ai_worst_case (spec §6 & audit)', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ task: string; cost: string }>(`
        SELECT 'tender_read' AS task, app._ai_worst_case('tender_read', 'claude-sonnet-5-5')::text AS cost
        UNION ALL SELECT 'inbox_read', app._ai_worst_case('inbox_read', 'claude-opus-5-5')::text
        UNION ALL SELECT 'voice_chat', app._ai_worst_case('voice_chat', 'gemini-3.8-live')::text
        UNION ALL SELECT 'tender_go', app._ai_worst_case('tender_go', 'claude-sonnet-5-5')::text
      `),
    );
    const byTask = Object.fromEntries(rows.map((r) => [r.task, Number(r.cost)]));
    // tender_read (400k in / 16k out) must be strictly larger than ELSE (20k in / 4k out)
    expect(byTask.tender_read).toBeGreaterThan(byTask.tender_go! * 5);
    expect(byTask.inbox_read).toBeGreaterThan(byTask.tender_go!);
    expect(byTask.voice_chat).toBe(211_500);
    expect(byTask.tender_go).toBeGreaterThan(0);
  });

  it('finance.tz_ok() confirms Africa/Casablanca is UTC+0 on 2026-12-01', async () => {
    const ok = await asAuth((q) => q<{ ok: boolean }>('SELECT finance.tz_ok() AS ok'));
    expect(ok[0]?.ok).toBe(true);
  });

  it('no direct app_user table grant on any finance_* table (B3)', async () => {
    for (const tbl of ['finance_agent_settings', 'finance_agent_runs', 'finance_letters', 'finance_alerts', 'finance_mutes', 'finance_rule_permissions']) {
      await expect(t.asUser(ctx('owner'), (q) => q(`SELECT * FROM public.${tbl}`))).rejects.toThrow(/permission denied/);
    }
  });

  it('server flag off/test/on + test_companies.origin (seed vs clone/unknown) gate', async () => {
    // Flag off: status available=false, enable refused finance_agent_off, count=0, latest=null
    const stOff = await t.asUser(ctx('owner'), (q) => q<{ v: { available: boolean; enabled: boolean } }>(`SELECT app.finance_agent_status('off') AS v`));
    expect(stOff[0]?.v).toMatchObject({ available: false, enabled: false });
    await expect(
      t.asUser(ctx('owner'), (q) => q(`SELECT app.set_company_finance_agent(true, '2026-11-27', 'off', false)`)),
    ).rejects.toThrow('finance_agent_off');

    // Non-owner always gets forbidden_role even when flag is off
    await expect(
      t.asUser(ctx('office'), (q) => q(`SELECT app.set_company_finance_agent(true, '2026-11-27', 'off', false)`)),
    ).rejects.toThrow('forbidden_role');

    // Real company refused under FINANCE_AGENT=test
    const real = await seedCompany(t, 'Real Co');
    await expect(
      t.asUser({ userId: real.userIds.owner, companyId: real.companyId, deviceId: real.deviceId }, (q) =>
        q(`SELECT app.set_company_finance_agent(true, '2026-11-27', 'test', false)`),
      ),
    ).rejects.toThrow('finance_agent_off');

    // Clone company refused whenever a model flag is on (SHOULD 3)
    const cloneCo = await seedCompany(t, 'Clone Co');
    await t.asAdmin((q) => q(`INSERT INTO app.test_companies (company_id, origin) VALUES ($1, 'clone')`, [cloneCo.companyId]));
    await expect(
      t.asAdmin((q) => q(`SELECT app.admin_set_finance_rollout($1, true, true, 'bad')`, [cloneCo.companyId])),
    ).rejects.toThrow('forbidden_role');
    await t.asAdmin((q) => q(`SELECT app.admin_set_finance_rollout($1, true, false, 'v1 template ok')`, [cloneCo.companyId]));
    await expect(
      t.asUser({ userId: cloneCo.userIds.owner, companyId: cloneCo.companyId, deviceId: cloneCo.deviceId }, (q) =>
        q(`SELECT app.set_company_finance_agent(true, '2026-11-27', 'test', true)`),
      ),
    ).rejects.toThrow('finance_agent_off');

    // Seeded company A on rollout list succeeds under mode='test'
    await t.asUser(ctx('owner'), (q) => q(`SELECT app.set_company_finance_agent(true, '2026-11-27', 'test', false)`));
    const stOn = await t.asUser(ctx('owner'), (q) => q<{ v: { available: boolean; enabled: boolean } }>(`SELECT app.finance_agent_status('test') AS v`));
    expect(stOn[0]?.v).toMatchObject({ available: true, enabled: true });
  });
});

describe('0708 VAT section, deadlines, Non calculé triggers, and weekly letter', () => {
  it('computes VAT target period and filing deadline (monthly & quarterly, default last day vs custom day 20)', async () => {
    // Monthly default: on 2026-11-25, October's deadline is 2026-11-30 -> still shows October (closed)
    const m1 = await t.asAdmin((q) =>
      q<{ year: number; period_no: number; deadline: string; is_closed: boolean }>(
        `SELECT year, period_no, deadline::text, is_closed FROM app._finance_vat_target_period(DATE '2026-11-25', 'monthly', NULL)`,
      ),
    );
    expect(m1[0]).toEqual({ year: 2026, period_no: 10, deadline: '2026-11-30', is_closed: true });

    // Monthly custom reminder day 20: on 2026-11-25 (> Nov 20) switches to running November
    const m2 = await t.asAdmin((q) =>
      q<{ year: number; period_no: number; deadline: string; is_closed: boolean }>(
        `SELECT year, period_no, deadline::text, is_closed FROM app._finance_vat_target_period(DATE '2026-11-25', 'monthly', 20::smallint)`,
      ),
    );
    expect(m2[0]).toEqual({ year: 2026, period_no: 11, deadline: '2026-12-20', is_closed: false });

    // Quarterly default: on 2026-10-15 -> Q3 (deadline 2026-10-31); on 2026-11-05 -> Q4 (running, deadline 2027-01-31)
    const q1 = await t.asAdmin((q) =>
      q<{ year: number; period_no: number; deadline: string; is_closed: boolean }>(
        `SELECT year, period_no, deadline::text, is_closed FROM app._finance_vat_target_period(DATE '2026-10-15', 'quarterly', NULL)`,
      ),
    );
    expect(q1[0]).toEqual({ year: 2026, period_no: 3, deadline: '2026-10-31', is_closed: true });

    const q2 = await t.asAdmin((q) =>
      q<{ year: number; period_no: number; deadline: string; is_closed: boolean }>(
        `SELECT year, period_no, deadline::text, is_closed FROM app._finance_vat_target_period(DATE '2026-11-05', 'quarterly', NULL)`,
      ),
    );
    expect(q2[0]).toEqual({ year: 2026, period_no: 4, deadline: '2027-01-31', is_closed: false });
  });

  it('triggers every Non calculé rule and matches vat_settled_summary_range / vat_summary_range once clean', async () => {
    const co = await seedCompany(t, 'VAT Test Co');
    const cCtx: UserCtx = { userId: co.userIds.owner, companyId: co.companyId, deviceId: co.deviceId };
    await t.asAdmin(async (q) => {
      await q(`UPDATE public.companies SET cost_basis = 'ht' WHERE id = $1`, [co.companyId]);
      await q(`INSERT INTO app.test_companies (company_id, origin) VALUES ($1, 'seed')`, [co.companyId]);
      await q(`SELECT app.admin_set_finance_rollout($1, true, false, 'vat test')`, [co.companyId]);
    });
    await t.asUser(cCtx, (q) => q(`SELECT app.set_company_finance_agent(true, '2026-11-27', 'test', false)`));

    const computeVat = async (asOf: string) => {
      const rows = await t.asAdmin(async (q) => {
        await q(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true), set_config('app.device_id', '', true)`, [
          co.companyId,
          co.userIds.owner,
        ]);
        return q<{ v: Record<string, unknown> }>(
          `SELECT finance._compute_vat_section($1, $2::date, s) AS v FROM public.finance_agent_settings s WHERE s.company_id = $1`,
          [co.companyId, asOf],
        );
      });
      return rows[0]!.v;
    };

    // 1. vat_confirmed_at NULL -> vat_not_confirmed
    expect(await computeVat('2026-11-15')).toMatchObject({ computed: false, reason: 'vat_not_confirmed' });

    // Confirm regime = encaissement, monthly
    await t.asUser(cCtx, (q) => q(`SELECT app.finance_agent_settings_save(1::smallint, 'encaissement', 'monthly', true, NULL)`));

    // Clean company -> computed = true via vat_settled_summary_range
    const cleanEnc = await computeVat('2026-11-15');
    expect(cleanEnc).toMatchObject({
      computed: true,
      source: 'vat_settled_summary_range',
      collectedCentimes: 0,
      deductibleCentimes: 0,
      deadline: '2026-11-30',
    });

    // Switch to debit -> computed via vat_summary_range
    await t.asUser(cCtx, (q) => q(`SELECT app.finance_agent_settings_save(1::smallint, 'debit', 'monthly', true, NULL)`));
    expect(await computeVat('2026-11-15')).toMatchObject({ computed: true, source: 'vat_summary_range' });

    // 2. prorata < 10000 without live ledger -> prorata_without_ledger
    await t.asAdmin((q) => q(`UPDATE public.ledger_settings SET vat_prorata_bp = 8000 WHERE company_id = $1`, [co.companyId]));
    expect(await computeVat('2026-11-15')).toMatchObject({ computed: false, reason: 'prorata_without_ledger' });
    await t.asAdmin((q) => q(`UPDATE public.ledger_settings SET vat_prorata_bp = 10000 WHERE company_id = $1`, [co.companyId]));

    // 3. Pending proposed bill in period -> pending_documents with pendingCount = 1
    await t.asAdmin((q) =>
      q(
        `INSERT INTO public.supplier_invoices (company_id, kind, status, invoice_date, total_centimes, vat_centimes, photo_path, proposed_by)
         VALUES ($1, 'invoice', 'proposed', DATE '2026-10-10', 12000, 2000, 'file:test', $2)`,
        [co.companyId, co.userIds.owner],
      ),
    );
    expect(await computeVat('2026-11-15')).toMatchObject({ computed: false, reason: 'pending_documents', pendingCount: 1 });
    await t.asAdmin((q) => q(`DELETE FROM public.supplier_invoices WHERE company_id = $1`, [co.companyId]));

    // 4. Pending cheque in period -> pending_instruments
    const ptn = await seedPartners(t, co);
    await t.asUser(cCtx, (q) =>
      q(
        `SELECT app.record_customer_payment($1, 'cheque', 50000, DATE '2026-10-12', '{"number":"CHQ-1","bank_name":"BMCE","drawer_name":"Client"}'::jsonb, NULL, '[]'::jsonb, NULL, NULL)`,
        [ptn.customer],
      ),
    );
    expect(await computeVat('2026-11-15')).toMatchObject({ computed: false, reason: 'pending_instruments' });
  });

  it('produces weekly letter, enforces generate_now 1/day, and pauses when owner loses rights (SHOULD 4 & 5)', async () => {
    const res = await asAuth((q) => q<{ r: Record<string, unknown> }>(`SELECT finance.run_letter($1) AS r`, [A.companyId]));
    expect(res[0]?.r).toMatchObject({ status: 'ok' });

    // Owner reads latest letter; non-owner gets NULL and not_found on .get
    const latest = await t.asUser(ctx('owner'), (q) => q<{ v: { id: string; notEnoughData: boolean } }>(`SELECT app.finance_letters_latest('test') AS v`));
    expect(latest[0]?.v?.id).toBeTruthy();
    expect(latest[0]?.v?.notEnoughData).toBe(true); // new company < 4 weeks

    const nonOwnerLatest = await t.asUser(ctx('office'), (q) => q<{ v: unknown }>(`SELECT app.finance_letters_latest('test') AS v`));
    expect(nonOwnerLatest[0]?.v).toBeNull();
    await expect(
      t.asUser(ctx('office'), (q) => q(`SELECT app.finance_letter_get('test', $1::uuid)`, [latest[0]!.v.id])),
    ).rejects.toThrow('not_found');

    // Audit log for finance_letters must NOT contain raw 'sections' or 'cashFlow'
    const audit = await t.asUser(ctx('owner'), (q) =>
      q<{ new_row: Record<string, unknown> }>(`SELECT new_row FROM public.audit_log WHERE table_name = 'finance_letters' AND row_id = $1`, [
        latest[0]!.v.id,
      ]),
    );
    expect(audit.length).toBeGreaterThan(0);
    expect(audit[0]!.new_row).not.toHaveProperty('sections');
    expect(audit[0]!.new_row).toMatchObject({ actor: 'agent', acting_for: A.userIds.owner });

    // generate_now succeeds once per day, then raises quota_exceeded
    const gen1 = await t.asUser(ctx('owner'), (q) => q<{ id: string }>(`SELECT app.finance_letter_generate_now('test')::text AS id`));
    expect(gen1[0]?.id).toBeTruthy();
    await expect(
      t.asUser(ctx('owner'), (q) => q(`SELECT app.finance_letter_generate_now('test')`)),
    ).rejects.toThrow('quota_exceeded');

    // Plan read-only -> scheduled worker pauses agent
    await t.asAdmin((q) =>
      q(`UPDATE public.companies SET plan_state = 'trial', trial_ends_on = app.today() - 5 WHERE id = $1`, [A.companyId]),
    );
    const pausedRes = await asAuth((q) => q<{ r: Record<string, unknown> }>(`SELECT finance.run_letter($1, DATE '2026-10-18') AS r`, [A.companyId]));
    expect(pausedRes[0]?.r).toMatchObject({ status: 'paused' });
    const stPaused = await t.asUser(ctx('owner'), (q) => q<{ v: { paused: boolean; pausedReason: string } }>(`SELECT app.finance_agent_status('test') AS v`));
    expect(stPaused[0]?.v).toMatchObject({ paused: true, pausedReason: 'plan_read_only' });
    // Restore plan to active & re-enable
    await t.asAdmin((q) => q(`UPDATE public.companies SET plan_state = 'active', trial_ends_on = NULL WHERE id = $1`, [A.companyId]));
    await t.asUser(ctx('owner'), (q) => q(`SELECT app.set_company_finance_agent(true, '2026-11-27', 'test', false)`));
  });
});

describe('0709 Nightly alert rules A1-A6, exclusions, dedupe, cap 10, mutes, per-row permissions & self-decision', () => {
  it('fires A3_cash_limit (non-live test company, silent on off), A3_cash_count, A4_stock (ttc vs ht, non-value reader), A5, A6_cash_sale, respects enabled_at/imports/openings/cap 10/mutes', async () => {
    const co = await seedCompany(t, 'Alerts Test Co');
    const cCat = await seedCatalog(t, co.companyId);
    const cPtn = await seedPartners(t, co);
    const oCtx: UserCtx = { userId: co.userIds.owner, companyId: co.companyId, deviceId: co.deviceId };
    const wCtx: UserCtx = { userId: co.userIds.admin, companyId: co.companyId, deviceId: co.deviceId };

    await t.asAdmin(async (q) => {
      await q(`UPDATE public.companies SET cost_basis = 'ht' WHERE id = $1`, [co.companyId]);
      await q(`INSERT INTO app.test_companies (company_id, origin) VALUES ($1, 'seed')`, [co.companyId]);
      await q(`SELECT app.admin_set_finance_rollout($1, true, false, 'alerts test')`, [co.companyId]);
    });

    // Enable agent BEFORE creating test subjects (set enabled_at to 2 days ago so yesterday's subjects fire)
    await t.asUser(oCtx, (q) => q(`SELECT app.set_company_finance_agent(true, '2026-11-27', 'test', false)`));
    await t.asAdmin((q) =>
      q(`UPDATE public.finance_agent_settings SET enabled_at = now() - interval '2 days' WHERE company_id = $1`, [co.companyId]),
    );

    const dayRow = await t.asAdmin((q) => q<{ d: string }>(`SELECT (app.today() - 1)::text AS d`));
    const yday = dayRow[0]!.d;

    // 1. Seed stock & cash register
    const regId = (
      await t.asUser(oCtx, (q) => q<{ id: string }>(`SELECT app.create_cash_register('Caisse principale', NULL)::text AS id`))
    )[0]!.id;
    await t.asUser(oCtx, (q) => q(`SELECT app.post_cash_movement($1, 'opening', 5000000, $2::date, 'init')`, [regId, yday]));
    await t.asUser(oCtx, (q) =>
      q(
        `SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 100, 10000000, 'test', NULL, NULL, ($3::date + time '09:00') AT TIME ZONE 'Africa/Casablanca')`,
        [cCat.wood, cCat.warehouse, yday],
      ),
    );

    // 2. A3_cash_count: count adjustment of -300 DH (30 000 centimes >= 200 DH) created on yday
    await t.asUser(wCtx, (q) => q(`SELECT app.count_cash($1, 4970000)`, [regId]));
    await t.asAdmin(async (q) => {
      await q(`ALTER TABLE public.cash_movements DISABLE TRIGGER cash_movements_immutable`);
      await q(
        `UPDATE public.cash_movements SET created_at = ($2::date + time '12:00') AT TIME ZONE 'Africa/Casablanca', occurred_on = $2::date
          WHERE company_id = $1 AND kind = 'count_adjustment'`,
        [co.companyId, yday],
      );
      await q(`ALTER TABLE public.cash_movements ENABLE TRIGGER cash_movements_immutable`);
    });

    // 3. A3_cash_limit: cash supplier payment of 6 000 DH (> 5 000 DH/day limit) on yday
    await t.asUser(wCtx, (q) =>
      q(`SELECT app.record_supplier_payment($1, 'cash', 600000, $2::date, '{}'::jsonb, $3, '[]'::jsonb, NULL, NULL)`, [
        cPtn.supplier,
        yday,
        regId,
      ]),
    );

    // 4. A6_cash_sale: customer cash payment of 25 000 DH (>= 20 000 DH CGI art. 193) on yday
    const a6PayId = (
      await t.asUser(oCtx, (q) =>
        q<{ id: string }>(
          `SELECT app.record_customer_payment($1, 'cash', 2500000, $2::date, '{}'::jsonb, $3, '[]'::jsonb, NULL, NULL)::text AS id`,
          [cPtn.customer, yday, regId],
        ),
      )
    )[0]!.id;

    // 5. A5_customer: unallocated payment 10 days old (fires), plus an advance payment marked 'acompte' (excluded)
    const oldDay = (await t.asAdmin((q) => q<{ d: string }>(`SELECT (app.today() - 10)::text AS d`)))[0]!.d;
    const a5PayId = (
      await t.asUser(oCtx, (q) =>
        q<{ id: string }>(
          `SELECT app.record_customer_payment($1, 'transfer', 150000, $2::date, '{}'::jsonb, NULL, '[]'::jsonb, NULL, NULL)::text AS id`,
          [cPtn.customer, oldDay],
        ),
      )
    )[0]!.id;
    const advPayId = (
      await t.asUser(oCtx, (q) =>
        q<{ id: string }>(
          `SELECT app.record_customer_payment($1, 'transfer', 180000, $2::date, '{}'::jsonb, NULL, '[]'::jsonb, NULL, NULL)::text AS id`,
          [cPtn.customer, oldDay],
        ),
      )
    )[0]!.id;

    // Move payment created_at to yday noon (after enabled_at) and mark advPayId note as 'Acompte commande 12'
    await t.asAdmin(async (q) => {
      await q(`ALTER TABLE public.payments DISABLE TRIGGER payments_immutable`);
      await q(
        `UPDATE public.payments SET created_at = ($2::date + time '12:00') AT TIME ZONE 'Africa/Casablanca' WHERE company_id = $1`,
        [co.companyId, yday],
      );
      await q(`UPDATE public.payments SET note = 'Acompte commande 12' WHERE company_id = $1 AND id = $2`, [co.companyId, advPayId]);
      await q(`ALTER TABLE public.payments ENABLE TRIGGER payments_immutable`);
    });

    // 6. A4_stock: negative adjustment of -5 units (5% <= 10%, value = 5000 DH >= 1000 DH -> VALUE-ONLY trigger!)
    await t.asUser(oCtx, (q) =>
      q(
        `SELECT app.post_stock_movement($1, $2, NULL, 'adjustment', -5, NULL, 'manual', NULL, NULL, ($3::date + time '12:00') AT TIME ZONE 'Africa/Casablanca')`,
        [cCat.wood, cCat.warehouse, yday],
      ),
    );
    await t.asAdmin(async (q) => {
      await q(`ALTER TABLE public.stock_movements DISABLE TRIGGER USER`);
      await q(
        `UPDATE public.stock_movements SET created_at = ($2::date + time '12:00') AT TIME ZONE 'Africa/Casablanca',
           occurred_at = ($2::date + time '12:00') AT TIME ZONE 'Africa/Casablanca'
          WHERE company_id = $1 AND movement_type = 'adjustment'`,
        [co.companyId, yday],
      );
      await q(`ALTER TABLE public.stock_movements ENABLE TRIGGER USER`);
    });

    // Run nightly alerts for yday
    const runRes = await asAuth((q) => q<{ r: Record<string, unknown> }>(`SELECT finance.run_alerts($1, $2::date) AS r`, [co.companyId, yday]));
    expect(runRes[0]?.r).toMatchObject({ status: 'ok' });

    // Owner sees A3_cash_count, A3_cash_limit, A4_stock, A5_customer (NOT advPayId), A5_supplier, A6_cash_sale
    const ownerAlerts = await t.asUser(oCtx, (q) =>
      q<{ v: { rows: { id: string; rule: string; links: { id: string }[]; amountCentimes: number | null }[] } }>(
        `SELECT app.finance_alerts_list('test', NULL, NULL, 50, 0) AS v`,
      ),
    );
    const rules = ownerAlerts[0]!.v.rows.map((r) => r.rule);
    expect(rules).toEqual(expect.arrayContaining(['A3_cash_count', 'A3_cash_limit', 'A4_stock', 'A5_customer', 'A5_supplier', 'A6_cash_sale']));
    const a5Rows = ownerAlerts[0]!.v.rows.filter((r) => r.rule === 'A5_customer');
    expect(a5Rows.some((r) => r.links.some((l) => l.id === a5PayId))).toBe(true);
    expect(a5Rows.some((r) => r.links.some((l) => l.id === advPayId))).toBe(false);
    expect(ownerAlerts[0]!.v.rows.some((r) => r.rule === 'A6_cash_sale' && r.links.some((l) => l.id === a6PayId))).toBe(true);

    // Builder fix #1: admin lacks costs.view + stock_value.view -> MUST NOT see value-only A4_stock alert at all!
    const a4Alert = ownerAlerts[0]!.v.rows.find((r) => r.rule === 'A4_stock')!;
    expect(a4Alert.amountCentimes).toBe(500000);
    const adminAlerts = await t.asUser(wCtx, (q) =>
      q<{ v: { rows: { id: string; rule: string }[] } }>(`SELECT app.finance_alerts_list('test', 'A4_stock', NULL, 50, 0) AS v`),
    );
    expect(adminAlerts[0]!.v.rows).toHaveLength(0);
    await expect(
      t.asUser(wCtx, (q) => q(`SELECT app.finance_alert_get('test', $1::uuid)`, [a4Alert.id])),
    ).rejects.toThrow('not_found');

    // Self-decision: admin created the A3_cash_count adjustment -> cannot mark normal (self_decision)
    const a3Count = ownerAlerts[0]!.v.rows.find((r) => r.rule === 'A3_cash_count')!;
    // Also inject an anonymous clone actor UUID into subject_actors (builder fix #7)
    await t.asAdmin((q) =>
      q(`UPDATE public.finance_alerts SET subject_actors = array_append(subject_actors, $2::uuid) WHERE id = $1`, [a3Count.id, randomUUID()]),
    );
    await expect(
      t.asUser(wCtx, (q) => q(`SELECT app.finance_alert_decide_once($1, $2, 'normal', 'checked', 'test')`, [randomUUID(), a3Count.id])),
    ).rejects.toThrow('self_decision');

    // Owner on own A6_cash_sale: reason_required without note, succeeds WITH note!
    const a6Alert = ownerAlerts[0]!.v.rows.find((r) => r.rule === 'A6_cash_sale')!;
    await expect(
      t.asUser(oCtx, (q) => q(`SELECT app.finance_alert_decide_once($1, $2, 'normal', NULL, 'test')`, [randomUUID(), a6Alert.id])),
    ).rejects.toThrow('reason_required');
    await t.asUser(oCtx, (q) =>
      q(`SELECT app.finance_alert_decide_once($1, $2, 'normal', 'Exception agricole justifiée', 'test')`, [randomUUID(), a6Alert.id]),
    );

    // Audit log for finance_alerts NEVER contains 'facts'
    const aAudit = await t.asUser(oCtx, (q) =>
      q<{ new_row: Record<string, unknown> }>(`SELECT new_row FROM public.audit_log WHERE table_name = 'finance_alerts' AND row_id = $1`, [a6Alert.id]),
    );
    expect(aAudit.length).toBeGreaterThan(0);
    for (const row of aAudit) {
      expect(row.new_row).not.toHaveProperty('facts');
    }

    // Mutes: mute A3_cash_limit for supplier, verify visible in finance_agent_status, then lift (builder fix #6)
    const muteId = (
      await t.asUser(oCtx, (q) =>
        q<{ id: string }>(
          `SELECT app.finance_alert_mute_once($1, 'A3_cash_limit', $2, NULL, 'Fournisseur habituel vérifié', 'test')::text AS id`,
          [randomUUID(), cPtn.supplier],
        ),
      )
    )[0]!.id;
    const stMuted = await t.asUser(oCtx, (q) => q<{ v: { mutes: { id: string; rule: string }[] } }>(`SELECT app.finance_agent_status('test') AS v`));
    expect(stMuted[0]!.v.mutes.some((m) => m.id === muteId && m.rule === 'A3_cash_limit')).toBe(true);
    await t.asUser(oCtx, (q) => q(`SELECT app.finance_alert_unmute_once($1, $2, 'test')`, [randomUUID(), muteId]));
    const stUnmuted = await t.asUser(oCtx, (q) => q<{ v: { mutes: unknown[] } }>(`SELECT app.finance_agent_status('test') AS v`));
    expect(stUnmuted[0]!.v.mutes).toHaveLength(0);

    // Cap 10 per rule per night + overflow
    for (let i = 0; i < 12; i++) {
      await t.asAdmin((q) =>
        q(
          `SELECT finance._record_alert($1, $2::date, 'A5_customer', $3, 'payment', ARRAY[$4::uuid], ARRAY[$5::uuid], NULL, NULL, NULL, NULL, '{"unallocated_centimes":1000}'::jsonb, 'info')`,
          [co.companyId, '2026-11-20', `cap-key-${i}`, a5PayId, co.userIds.owner],
        ),
      );
    }
    const capCheck = await t.asAdmin((q) =>
      q<{ c: number; extra: number }>(
        `SELECT (SELECT count(*)::int FROM public.finance_alerts WHERE company_id = $1 AND rule = 'A5_customer' AND detected_day = DATE '2026-11-20') AS c,
                (SELECT extra_count FROM public.finance_alert_overflow WHERE company_id = $1 AND rule = 'A5_customer' AND detected_day = DATE '2026-11-20') AS extra`,
        [co.companyId],
      ),
    );
    expect(capCheck[0]).toEqual({ c: 10, extra: 2 });

    // Re-open on facts_hash change: a6Alert was marked 'normal' above; recording with updated facts re-opens it
    const reopenRes = await t.asAdmin((q) =>
      q<{ r: string }>(
        `SELECT finance._record_alert($1, $2::date, 'A6_cash_sale', 'pay:' || $3::text, 'payment', ARRAY[$3::uuid], ARRAY[$4::uuid], NULL, NULL, NULL, NULL, '{"amount_centimes":2600000,"penalty_centimes":156000}'::jsonb, 'high') AS r`,
        [co.companyId, yday, a6PayId, co.userIds.owner],
      ),
    );
    expect(reopenRes[0]!.r).toBe('reopened');

    // Builder fix #2: when vat_cash_limit_mode = 'off', A3_cash_limit MUST NOT fire
    const offCo = await seedCompany(t, 'Cash Limit Off Co');
    const offPtn = await seedPartners(t, offCo);
    const offCtx: UserCtx = { userId: offCo.userIds.owner, companyId: offCo.companyId, deviceId: offCo.deviceId };
    await t.asAdmin(async (q) => {
      await q(`UPDATE public.companies SET cost_basis = 'ttc' WHERE id = $1`, [offCo.companyId]);
      await q(`UPDATE public.ledger_settings SET cash_deduction_mode = 'off' WHERE company_id = $1`, [offCo.companyId]);
      await q(`INSERT INTO app.test_companies (company_id, origin) VALUES ($1, 'seed')`, [offCo.companyId]);
      await q(`SELECT app.admin_set_finance_rollout($1, true, false, 'off test')`, [offCo.companyId]);
    });
    await t.asUser(offCtx, (q) => q(`SELECT app.set_company_finance_agent(true, '2026-11-27', 'test', false)`));
    await t.asAdmin((q) =>
      q(`UPDATE public.finance_agent_settings SET enabled_at = now() - interval '2 days' WHERE company_id = $1`, [offCo.companyId]),
    );
    const offCat = await seedCatalog(t, offCo.companyId);
    const offReg = (await t.asUser(offCtx, (q) => q<{ id: string }>(`SELECT app.create_cash_register('Caisse', NULL)::text AS id`)))[0]!.id;
    await t.asUser(offCtx, (q) => q(`SELECT app.post_cash_movement($1, 'opening', 2000000, $2::date, 'init')`, [offReg, yday]));
    await t.asUser(offCtx, (q) =>
      q(`SELECT app.record_supplier_payment($1, 'cash', 700000, $2::date, '{}'::jsonb, $3, '[]'::jsonb, NULL, NULL)`, [
        offPtn.supplier,
        yday,
        offReg,
      ]),
    );
    // Also on cost_basis = 'ttc': -5% loss of 5000 DH MUST NOT fire A4_stock (qty-only rule)
    await t.asUser(offCtx, (q) =>
      q(
        `SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 100, 10000000, 'test', NULL, NULL, ($3::date + time '09:00') AT TIME ZONE 'Africa/Casablanca')`,
        [offCat.wood, offCat.warehouse, yday],
      ),
    );
    await t.asUser(offCtx, (q) =>
      q(
        `SELECT app.post_stock_movement($1, $2, NULL, 'adjustment', -5, NULL, 'manual', NULL, NULL, ($3::date + time '12:00') AT TIME ZONE 'Africa/Casablanca')`,
        [offCat.wood, offCat.warehouse, yday],
      ),
    );
    await t.asAdmin(async (q) => {
      await q(`ALTER TABLE public.payments DISABLE TRIGGER USER`);
      await q(
        `UPDATE public.payments SET created_at = ($2::date + time '12:00') AT TIME ZONE 'Africa/Casablanca' WHERE company_id = $1`,
        [offCo.companyId, yday],
      );
      await q(`ALTER TABLE public.payments ENABLE TRIGGER USER`);
      await q(`ALTER TABLE public.stock_movements DISABLE TRIGGER USER`);
      await q(
        `UPDATE public.stock_movements SET created_at = ($2::date + time '12:00') AT TIME ZONE 'Africa/Casablanca',
           occurred_at = ($2::date + time '12:00') AT TIME ZONE 'Africa/Casablanca'
          WHERE company_id = $1 AND movement_type = 'adjustment'`,
        [offCo.companyId, yday],
      );
      await q(`ALTER TABLE public.stock_movements ENABLE TRIGGER USER`);
    });
    await asAuth((q) => q(`SELECT finance.run_alerts($1, $2::date)`, [offCo.companyId, yday]));
    const offAlerts = await t.asUser(offCtx, (q) =>
      q<{ v: { rows: { rule: string }[] } }>(`SELECT app.finance_alerts_list('test', NULL, NULL, 50, 0) AS v`),
    );
    expect(offAlerts[0]!.v.rows.map((r) => r.rule)).not.toContain('A3_cash_limit');
    expect(offAlerts[0]!.v.rows.map((r) => r.rule)).not.toContain('A4_stock');
  });

  it('hides site-store A4 alerts from a site chief without access (hidden_stock_locations + not_found)', async () => {
    const co = await seedCompany(t, 'Site Privacy Co');
    const cCat = await seedCatalog(t, co.companyId);
    const oCtx: UserCtx = { userId: co.userIds.owner, companyId: co.companyId, deviceId: co.deviceId };
    const chefCtx: UserCtx = { userId: co.userIds.chef_chantier, companyId: co.companyId, deviceId: co.deviceId };

    await t.asAdmin(async (q) => {
      await q(`INSERT INTO app.test_companies (company_id, origin) VALUES ($1, 'seed')`, [co.companyId]);
      await q(`SELECT app.admin_set_finance_rollout($1, true, false, 'site test')`, [co.companyId]);
      // Grant chef_chantier stock.correct + stock.view_movements so ONLY site-store privacy blocks him
      await q(
        `INSERT INTO public.role_permissions (company_id, role_id, permission_code)
         VALUES ($1, $2, 'stock.view_movements'), ($1, $2, 'stock.correct') ON CONFLICT DO NOTHING`,
        [co.companyId, co.roleIds.chef_chantier],
      );
    });
    await t.asUser(oCtx, (q) => q(`SELECT app.set_company_finance_agent(true, '2026-11-27', 'test', false)`));

    // Create a site (chantier) that chef_chantier is NOT a member of, with its site store
    const siteProjId = (
      await t.asUser(oCtx, (q) =>
        q<{ id: string }>(
          `SELECT app.create_chantier_once($1, NULL, 'Chantier Secret', NULL, '{}'::jsonb, 'suivi', ARRAY['Gros œuvre'])::text AS id`,
          [randomUUID()],
        ),
      )
    )[0]!.id;
    const siteLoc = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`SELECT id::text AS id FROM public.locations WHERE company_id = $1 AND project_id = $2 AND kind = 'site'`, [
          co.companyId,
          siteProjId,
        ]),
      )
    )[0]!.id;

    // Seed stock on that site store and insert an A4 alert (qty_triggered = true) on it
    const moveId = (
      await t.asUser(oCtx, (q) =>
        q<{ id: string }>(`SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 50, 50000, 'test', NULL)::text AS id`, [cCat.wood, siteLoc]),
      )
    )[0]!.id;
    await t.asAdmin((q) =>
      q(
        `SELECT finance._record_alert($1, app.today(), 'A4_stock', 'site-secret-1', 'stock_movement', ARRAY[$2::uuid], ARRAY[$3::uuid], $4::uuid, $5::uuid, NULL, $6::uuid,
         '{"month":"2026-11","loss_qty_base":20,"on_hand_before_base":50,"pct_loss":40,"unit_code":"pce","qty_triggered":true,"val_triggered":false,"trigger_mode":"qty"}'::jsonb, 'high')`,
        [co.companyId, moveId, co.userIds.owner, siteLoc, siteProjId, cCat.wood],
      ),
    );

    const ownerList = await t.asUser(oCtx, (q) =>
      q<{ v: { rows: { id: string }[] } }>(`SELECT app.finance_alerts_list('test', 'A4_stock', NULL, 10, 0) AS v`),
    );
    expect(ownerList[0]!.v.rows).toHaveLength(1);
    const alertId = ownerList[0]!.v.rows[0]!.id;

    // Chef cannot see it in list, count, or get (answers not_found!)
    const chefList = await t.asUser(chefCtx, (q) =>
      q<{ v: { rows: unknown[] } }>(`SELECT app.finance_alerts_list('test', 'A4_stock', NULL, 10, 0) AS v`),
    );
    expect(chefList[0]!.v.rows).toHaveLength(0);
    await expect(t.asUser(chefCtx, (q) => q(`SELECT app.finance_alert_get('test', $1::uuid)`, [alertId]))).rejects.toThrow('not_found');
  });
});
