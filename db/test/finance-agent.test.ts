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
  it('computes VAT target period and legal filing deadline (monthly & quarterly; S-2 reminder_day never shifts period or legal deadline)', async () => {
    // Monthly default: on 2026-11-25, October's legal deadline is 2026-11-30 -> still shows October (closed)
    const m1 = await t.asAdmin((q) =>
      q<{ year: number; period_no: number; deadline: string; reminder_date: string | null; is_closed: boolean }>(
        `SELECT year, period_no, deadline::text, reminder_date::text, is_closed FROM app._finance_vat_target_period(DATE '2026-11-25', 'monthly', NULL)`,
      ),
    );
    expect(m1[0]).toEqual({ year: 2026, period_no: 10, deadline: '2026-11-30', reminder_date: null, is_closed: true });

    // S-2: internal reminder day 20 NEVER shifts the period switch or legal deadline:
    // on 2026-11-25 (> Nov 20, <= Nov 30), STILL shows October with legal deadline 2026-11-30 and separate reminder_date 2026-11-20!
    const m2 = await t.asAdmin((q) =>
      q<{ year: number; period_no: number; deadline: string; reminder_date: string | null; is_closed: boolean }>(
        `SELECT year, period_no, deadline::text, reminder_date::text, is_closed FROM app._finance_vat_target_period(DATE '2026-11-25', 'monthly', 20::smallint)`,
      ),
    );
    expect(m2[0]).toEqual({ year: 2026, period_no: 10, deadline: '2026-11-30', reminder_date: '2026-11-20', is_closed: true });

    // Quarterly default: on 2026-10-15 -> Q3 (legal deadline 2026-10-31); on 2026-11-05 -> Q4 (running, legal deadline 2027-01-31)
    const q1 = await t.asAdmin((q) =>
      q<{ year: number; period_no: number; deadline: string; reminder_date: string | null; is_closed: boolean }>(
        `SELECT year, period_no, deadline::text, reminder_date::text, is_closed FROM app._finance_vat_target_period(DATE '2026-10-15', 'quarterly', 15::smallint)`,
      ),
    );
    expect(q1[0]).toEqual({ year: 2026, period_no: 3, deadline: '2026-10-31', reminder_date: '2026-10-15', is_closed: true });

    const q2 = await t.asAdmin((q) =>
      q<{ year: number; period_no: number; deadline: string; reminder_date: string | null; is_closed: boolean }>(
        `SELECT year, period_no, deadline::text, reminder_date::text, is_closed FROM app._finance_vat_target_period(DATE '2026-11-05', 'quarterly', NULL)`,
      ),
    );
    expect(q2[0]).toEqual({ year: 2026, period_no: 4, deadline: '2027-01-31', reminder_date: null, is_closed: false });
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

    // NIT-3: settings_save refused when server mode is off
    await expect(
      t.asUser(cCtx, (q) => q(`SELECT app.finance_agent_settings_save(1::smallint, 'encaissement', 'monthly', true, 20::smallint, 'off')`)),
    ).rejects.toThrow('finance_agent_off');

    // Confirm regime = encaissement, monthly, reminder day 20
    await t.asUser(cCtx, (q) => q(`SELECT app.finance_agent_settings_save(1::smallint, 'encaissement', 'monthly', true, 20::smallint, 'test')`));

    // Clean company -> computed = true via vat_settled_summary_range with legal deadline + separate reminderDate
    const cleanEnc = await computeVat('2026-11-15');
    expect(cleanEnc).toMatchObject({
      computed: true,
      source: 'vat_settled_summary_range',
      collectedCentimes: 0,
      deductibleCentimes: 0,
      deadline: '2026-11-30',
      reminderDate: '2026-11-20',
    });

    // Switch to debit -> computed via vat_summary_range
    await t.asUser(cCtx, (q) => q(`SELECT app.finance_agent_settings_save(1::smallint, 'debit', 'monthly', true, NULL, 'test')`));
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
    // Restore plan to active: NIT-7 _as_owner MUST NOT auto-unpause until owner explicitly re-enables!
    await t.asAdmin((q) => q(`UPDATE public.companies SET plan_state = 'active', trial_ends_on = NULL WHERE id = $1`, [A.companyId]));
    const stillPaused = await asAuth((q) => q<{ r: Record<string, unknown> }>(`SELECT finance.run_letter($1, DATE '2026-10-18') AS r`, [A.companyId]));
    expect(stillPaused[0]?.r).toMatchObject({ status: 'paused' });
    // NIT-2: turning OFF makes finance_letter_get return not_found
    await t.asUser(ctx('owner'), (q) => q(`SELECT app.set_company_finance_agent(false, NULL, 'test', false)`));
    await expect(
      t.asUser(ctx('owner'), (q) => q(`SELECT app.finance_letter_get('test', $1::uuid)`, [latest[0]!.v.id])),
    ).rejects.toThrow('not_found');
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
        `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 100, 10000000, 'test', NULL, NULL, ($3::date + time '09:00') AT TIME ZONE 'Africa/Casablanca')`,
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
      q(`SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'cash', 600000, $2::date, '{}'::jsonb, $3, '[]'::jsonb)`, [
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

    // Move payment & cash_movement created_at to yday noon (after enabled_at) and mark advPayId note as 'Acompte commande 12'
    await t.asAdmin(async (q) => {
      await q(`ALTER TABLE public.payments DISABLE TRIGGER payments_immutable`);
      await q(
        `UPDATE public.payments SET created_at = ($2::date + time '12:00') AT TIME ZONE 'Africa/Casablanca' WHERE company_id = $1`,
        [co.companyId, yday],
      );
      await q(`UPDATE public.payments SET note = 'Acompte commande 12' WHERE company_id = $1 AND id = $2`, [co.companyId, advPayId]);
      await q(`ALTER TABLE public.payments ENABLE TRIGGER payments_immutable`);
      await q(`ALTER TABLE public.cash_movements DISABLE TRIGGER cash_movements_immutable`);
      await q(
        `UPDATE public.cash_movements SET created_at = ($2::date + time '12:00') AT TIME ZONE 'Africa/Casablanca'
          WHERE company_id = $1 AND kind = 'payment_out'`,
        [co.companyId, yday],
      );
      await q(`ALTER TABLE public.cash_movements ENABLE TRIGGER cash_movements_immutable`);
    });

    // 6. A4_stock: negative adjustment of -5 units (5% <= 10%, value = 5000 DH >= 1000 DH -> VALUE-ONLY trigger!)
    await t.asUser(oCtx, (q) =>
      q(
        `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'adjustment', -5, NULL, 'manual', NULL, NULL, ($3::date + time '12:00') AT TIME ZONE 'Africa/Casablanca')`,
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

    // Owner sees A3_cash_nodoc, A3_cash_count, A3_cash_limit, A4_stock, A5_customer (NOT advPayId), A5_supplier, A6_cash_sale
    const ownerAlerts = await t.asUser(oCtx, (q) =>
      q<{ v: { rows: { id: string; rule: string; severity: string; status: string; links: { id: string }[]; amountCentimes: number | null; metrics: Record<string, unknown>; canMute: boolean }[] } }>(
        `SELECT app.finance_alerts_list('test', NULL, NULL, 50, 0) AS v`,
      ),
    );
    const rules = ownerAlerts[0]!.v.rows.map((r) => r.rule);
    expect(rules).toEqual(
      expect.arrayContaining(['A3_cash_nodoc', 'A3_cash_count', 'A3_cash_limit', 'A4_stock', 'A5_customer', 'A5_supplier', 'A6_cash_sale']),
    );
    // B-1 exact amounts: one 6 000 DH cash payment -> paid 6 000 (600_000), excess 1 000 (100_000), NO month alert
    const a3Limits = ownerAlerts[0]!.v.rows.filter((r) => r.rule === 'A3_cash_limit');
    expect(a3Limits).toHaveLength(1);
    expect(a3Limits[0]!.amountCentimes).toBe(600_000);
    expect(a3Limits[0]!.metrics).toMatchObject({ excessCentimes: 100_000, periodKind: 'day', cashDeductionMode: 'excess' });

    const a5Rows = ownerAlerts[0]!.v.rows.filter((r) => r.rule === 'A5_customer');
    expect(a5Rows.some((r) => r.links.some((l) => l.id === a5PayId))).toBe(true);
    expect(a5Rows.some((r) => r.links.some((l) => l.id === advPayId))).toBe(false);
    expect(ownerAlerts[0]!.v.rows.some((r) => r.rule === 'A6_cash_sale' && r.links.some((l) => l.id === a6PayId))).toBe(true);

    // S-7: "Vu" allowed from nouveau (keeps decided_by NULL), then once decided 'normal' calling 'vu' raises invalid_transition
    const a5Alert = a5Rows.find((r) => r.links.some((l) => l.id === a5PayId))!;
    await t.asUser(oCtx, (q) => q(`SELECT app.finance_alert_decide_once($1, $2, 'vu', NULL, 'test')`, [randomUUID(), a5Alert.id]));
    const afterVu = await t.asUser(oCtx, (q) => q<{ v: { status: string; decidedBy: string | null } }>(`SELECT app.finance_alert_get('test', $1::uuid) AS v`, [a5Alert.id]));
    expect(afterVu[0]!.v).toMatchObject({ status: 'vu', decidedBy: null });
    await t.asUser(oCtx, (q) => q(`SELECT app.finance_alert_decide_once($1, $2, 'normal', 'Client réglé', 'test')`, [randomUUID(), a5Alert.id]));
    await expect(
      t.asUser(oCtx, (q) => q(`SELECT app.finance_alert_decide_once($1, $2, 'vu', NULL, 'test')`, [randomUUID(), a5Alert.id])),
    ).rejects.toThrow('invalid_transition');

    // B-2: A5_customer marked 'normal' on Monday (yday) MUST remain 'normal' after Tuesday's run_alerts!
    const nextDay = (await t.asAdmin((q) => q<{ d: string }>(`SELECT ($1::date + 1)::text AS d`, [yday])))[0]!.d;
    await asAuth((q) => q(`SELECT finance.run_alerts($1, $2::date)`, [co.companyId, nextDay]));
    const a5Tue = await t.asUser(oCtx, (q) =>
      q<{ v: { status: string; decidedBy: string | null } }>(`SELECT app.finance_alert_get('test', $1::uuid) AS v`, [a5Alert.id]),
    );
    expect(a5Tue[0]!.v.status).toBe('normal');
    expect(a5Tue[0]!.v.decidedBy).toBe(co.userIds.owner);

    // S-1: non-owner admin (holds cash.manage & payments.record) CANNOT mute A3_cash_limit or A6_cash_sale (owner only!),
    // while admin CAN mute A2_bill (holds purchases.manage) and ventes CAN mute A1_sale (holds sales.manage) but NOT A2_bill!
    await expect(
      t.asUser(wCtx, (q) => q(`SELECT app.finance_alert_mute_once($1, 'A3_cash_limit', $2, NULL, 'try', 'test')`, [randomUUID(), cPtn.supplier])),
    ).rejects.toThrow('forbidden_role');
    await expect(
      t.asUser(wCtx, (q) => q(`SELECT app.finance_alert_mute_once($1, 'A6_cash_sale', $2, NULL, 'try', 'test')`, [randomUUID(), cPtn.supplier])),
    ).rejects.toThrow('forbidden_role');
    const adminA2Mute = (
      await t.asUser(wCtx, (q) => q<{ id: string }>(`SELECT app.finance_alert_mute_once($1, 'A2_bill', $2, NULL, 'ok', 'test')::text AS id`, [randomUUID(), cPtn.supplier]))
    )[0]!.id;
    await t.asUser(oCtx, (q) => q(`SELECT app.finance_alert_unmute_once($1, $2, 'test')`, [randomUUID(), adminA2Mute]));
    const ventesCtx: UserCtx = { userId: co.userIds.ventes, companyId: co.companyId, deviceId: co.deviceId };
    const ventesA1Mute = (
      await t.asUser(ventesCtx, (q) => q<{ id: string }>(`SELECT app.finance_alert_mute_once($1, 'A1_sale', NULL, $2, 'promo', 'test')::text AS id`, [randomUUID(), cCat.wood]))
    )[0]!.id;
    await t.asUser(oCtx, (q) => q(`SELECT app.finance_alert_unmute_once($1, $2, 'test')`, [randomUUID(), ventesA1Mute]));
    await expect(
      t.asUser(ventesCtx, (q) => q(`SELECT app.finance_alert_mute_once($1, 'A2_bill', $2, NULL, 'nope', 'test')`, [randomUUID(), cPtn.supplier])),
    ).rejects.toThrow('forbidden_role');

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

    // Cap 10 per rule per night + overflow, AND B-2: reopened rows NEVER count toward the nightly cap!
    // First create an alert on 2026-11-18 and reopen it on 2026-11-20
    await t.asAdmin((q) =>
      q(
        `SELECT finance._record_alert($1, DATE '2026-11-18', 'A5_customer', 'reopen-pre', 'payment', ARRAY[$2::uuid], ARRAY[$3::uuid], NULL, NULL, NULL, NULL, '{"unallocated_centimes":1000}'::jsonb, 'info')`,
        [co.companyId, a5PayId, co.userIds.owner],
      ),
    );
    const preReopen = await t.asAdmin((q) =>
      q<{ r: string }>(
        `SELECT finance._record_alert($1, DATE '2026-11-20', 'A5_customer', 'reopen-pre', 'payment', ARRAY[$2::uuid], ARRAY[$3::uuid], NULL, NULL, NULL, NULL, '{"unallocated_centimes":1500}'::jsonb, 'info') AS r`,
        [co.companyId, a5PayId, co.userIds.owner],
      ),
    );
    expect(preReopen[0]!.r).toBe('reopened');
    // Now add 12 NEW alerts on 2026-11-20: ALL 10 new alerts fit (the reopened row did NOT consume a slot!), and exactly 2 overflow!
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
        `SELECT (SELECT count(*)::int FROM public.finance_alerts WHERE company_id = $1 AND rule = 'A5_customer' AND first_detected_day = DATE '2026-11-20') AS c,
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
      q(`SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'cash', 700000, $2::date, '{}'::jsonb, $3, '[]'::jsonb)`, [
        offPtn.supplier,
        yday,
        offReg,
      ]),
    );
    // Also on cost_basis = 'ttc': -5% loss of 5000 DH MUST NOT fire A4_stock (qty-only rule)
    await t.asUser(offCtx, (q) =>
      q(
        `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 100, 10000000, 'test', NULL, NULL, ($3::date + time '09:00') AT TIME ZONE 'Africa/Casablanca')`,
        [offCat.wood, offCat.warehouse, yday],
      ),
    );
    await t.asUser(offCtx, (q) =>
      q(
        `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'adjustment', -5, NULL, 'manual', NULL, NULL, ($3::date + time '12:00') AT TIME ZONE 'Africa/Casablanca')`,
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
        q<{ id: string }>(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 50, 50000, 'test', NULL)::text AS id`, [cCat.wood, siteLoc]),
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

    // S-8: A4 severity & overflow must not leak val_triggered to non-value readers
    const whMove = (
      await t.asUser(oCtx, (q) =>
        q<{ id: string }>(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 50, 50000, 'test', NULL)::text AS id`, [cCat.wood, cCat.warehouse]),
      )
    )[0]!.id;
    await t.asAdmin((q) =>
      q(
        `SELECT finance._record_alert($1, app.today(), 'A4_stock', 'a4-both-15pct', 'stock_movement', ARRAY[$2::uuid], ARRAY[$3::uuid], $4::uuid, NULL, NULL, $5::uuid,
         '{"month":"2026-11","loss_qty_base":15,"on_hand_before_base":100,"pct_loss":15,"unit_code":"pce","loss_value_centimes":200000,"qty_triggered":true,"val_triggered":true,"trigger_mode":"both"}'::jsonb, 'high')`,
        [co.companyId, whMove, co.userIds.owner, cCat.warehouse, cCat.wood],
      ),
    );
    const ownerBoth = await t.asUser(oCtx, (q) =>
      q<{ v: { rows: { id: string; severity: string; amountCentimes: number | null }[] } }>(`SELECT app.finance_alerts_list('test', 'A4_stock', NULL, 10, 0) AS v`),
    );
    const bothRow = ownerBoth[0]!.v.rows.find((r) => r.amountCentimes === 200_000)!;
    expect(bothRow.severity).toBe('high');
    // Non-value reader (chef has stock.view_movements + stock.correct, no costs.view/stock_value.view) sees warning, NOT high!
    const chefBoth = await t.asUser(chefCtx, (q) =>
      q<{ v: { severity: string; amountCentimes: number | null } }>(`SELECT app.finance_alert_get('test', $1::uuid) AS v`, [bothRow.id]),
    );
    expect(chefBoth[0]!.v).toMatchObject({ severity: 'warning', amountCentimes: null });

    // Value-only A4 overflow (12 value-only alerts on today -> 2 overflow): visible to owner, hidden from non-value reader
    for (let i = 0; i < 12; i++) {
      await t.asAdmin((q) =>
        q(
          `SELECT finance._record_alert($1, app.today(), 'A4_stock', $2, 'stock_movement', ARRAY[$3::uuid], ARRAY[$4::uuid], $5::uuid, NULL, NULL, $6::uuid,
           '{"month":"2026-11","loss_qty_base":1,"on_hand_before_base":100,"pct_loss":1,"unit_code":"pce","loss_value_centimes":200000,"qty_triggered":false,"val_triggered":true,"trigger_mode":"value"}'::jsonb, 'high')`,
          [co.companyId, `a4-valonly-${i}`, whMove, co.userIds.owner, cCat.warehouse, cCat.wood],
        ),
      );
    }
    const ownerOv = await t.asUser(oCtx, (q) =>
      q<{ v: { overflow: { rule: string; extraCount: number }[] } }>(`SELECT app.finance_alerts_list('test', 'A4_stock', NULL, 20, 0) AS v`),
    );
    expect(ownerOv[0]!.v.overflow.some((o) => o.rule === 'A4_stock' && o.extraCount >= 2)).toBe(true);
    const chefOv = await t.asUser(chefCtx, (q) =>
      q<{ v: { overflow: { rule: string; extraCount: number }[] } }>(`SELECT app.finance_alerts_list('test', 'A4_stock', NULL, 20, 0) AS v`),
    );
    expect(chefOv[0]!.v.overflow).toHaveLength(0);

    // NIT-2: turning OFF makes finance_alert_get return not_found
    await t.asUser(oCtx, (q) => q(`SELECT app.set_company_finance_agent(false, NULL, 'test', false)`));
    await expect(t.asUser(oCtx, (q) => q(`SELECT app.finance_alert_get('test', $1::uuid)`, [bothRow.id]))).rejects.toThrow('not_found');
  });

  it('B-1 & S-4: exact A3 cash limit amounts (26k month = no month alert; 56k month = 6k excess; backdated cash evaluated against paid_on)', async () => {
    const co = await seedCompany(t, 'Cash Limits Math Co');
    const ptn = await seedPartners(t, co);
    const oCtx: UserCtx = { userId: co.userIds.owner, companyId: co.companyId, deviceId: co.deviceId };
    await t.asAdmin(async (q) => {
      await q(`UPDATE public.companies SET cost_basis = 'ht' WHERE id = $1`, [co.companyId]);
      await q(`INSERT INTO app.test_companies (company_id, origin) VALUES ($1, 'seed')`, [co.companyId]);
      await q(`SELECT app.admin_set_finance_rollout($1, true, false, 'b1 test')`, [co.companyId]);
    });
    await t.asUser(oCtx, (q) => q(`SELECT app.set_company_finance_agent(true, '2026-11-27', 'test', false)`));
    await t.asAdmin((q) => q(`UPDATE public.finance_agent_settings SET enabled_at = timestamptz '2026-09-01 00:00:00+00' WHERE company_id = $1`, [co.companyId]));
    const reg = (await t.asUser(oCtx, (q) => q<{ id: string }>(`SELECT app.create_cash_register('Caisse', NULL)::text AS id`)))[0]!.id;
    await t.asUser(oCtx, (q) => q(`SELECT app.post_cash_movement($1, 'opening', 20000000, DATE '2026-09-01', 'init')`, [reg]));

    // Month 2026-10: 26 000 DH total across 5 days (6 000 on Oct 10 + four days of 5 000 on Oct 11..14), entered on Oct 14
    const days26k: [string, number][] = [
      ['2026-10-10', 600_000],
      ['2026-10-11', 500_000],
      ['2026-10-12', 500_000],
      ['2026-10-13', 500_000],
      ['2026-10-14', 500_000],
    ];
    for (const [d, amt] of days26k) {
      await t.asUser(oCtx, (q) =>
        q(`SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'cash', $2::bigint, $3::date, '{}'::jsonb, $4, '[]'::jsonb)`, [ptn.supplier, amt, d, reg]),
      );
    }
    await t.asAdmin(async (q) => {
      await q(`ALTER TABLE public.payments DISABLE TRIGGER USER`);
      await q(`UPDATE public.payments SET created_at = timestamptz '2026-10-14 12:00:00+00' WHERE company_id = $1`, [co.companyId]);
      await q(`ALTER TABLE public.payments ENABLE TRIGGER USER`);
    });
    await asAuth((q) => q(`SELECT finance.run_alerts($1, DATE '2026-10-14')`, [co.companyId]));
    const list26k = await t.asUser(oCtx, (q) =>
      q<{ v: { rows: { amountCentimes: number; metrics: Record<string, unknown> }[] } }>(`SELECT app.finance_alerts_list('test', 'A3_cash_limit', NULL, 20, 0) AS v`),
    );
    // B-1 + S-4: ONLY the Oct 10 backdated day fires (paid 6 000, excess 1 000); ZERO month alert for 26 000 DH!
    expect(list26k[0]!.v.rows).toHaveLength(1);
    expect(list26k[0]!.v.rows[0]!.amountCentimes).toBe(600_000);
    expect(list26k[0]!.v.rows[0]!.metrics).toMatchObject({ excessCentimes: 100_000, periodKind: 'day', occurredOn: '2026-10-10' });

    // Now add 30 000 DH more (6 days x 5 000 DH on Oct 15..20 -> month total = 56 000 DH, excess = 6 000 DH), entered on Oct 20
    const extraPayIds: string[] = [];
    for (const d of ['2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18', '2026-10-19', '2026-10-20']) {
      const pid = (
        await t.asUser(oCtx, (q) =>
          q<{ id: string }>(`SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'cash', 500000, $2::date, '{}'::jsonb, $3, '[]'::jsonb)::text AS id`, [ptn.supplier, d, reg]),
        )
      )[0]!.id;
      extraPayIds.push(pid);
    }
    await t.asAdmin(async (q) => {
      await q(`ALTER TABLE public.payments DISABLE TRIGGER USER`);
      await q(`UPDATE public.payments SET created_at = timestamptz '2026-10-20 12:00:00+00' WHERE company_id = $1 AND id = ANY($2::uuid[])`, [co.companyId, extraPayIds]);
      await q(`ALTER TABLE public.payments ENABLE TRIGGER USER`);
    });
    await asAuth((q) => q(`SELECT finance.run_alerts($1, DATE '2026-10-20')`, [co.companyId]));
    const list56k = await t.asUser(oCtx, (q) =>
      q<{ v: { rows: { amountCentimes: number; metrics: Record<string, unknown> }[] } }>(`SELECT app.finance_alerts_list('test', 'A3_cash_limit', NULL, 20, 0) AS v`),
    );
    const monthRow = list56k[0]!.v.rows.find((r) => r.metrics.periodKind === 'month');
    expect(monthRow).toBeTruthy();
    expect(monthRow!.amountCentimes).toBe(5_600_000);
    expect(monthRow!.metrics).toMatchObject({ excessCentimes: 600_000, periodKind: 'month' });
  });

  it('1620: cash paid under a documented exception does not count towards the limit, in the alerts and in the letter; the rest still does', async () => {
    const co = await seedCompany(t, 'Documented Cash Co');
    const ptn = await seedPartners(t, co);
    const oCtx: UserCtx = { userId: co.userIds.owner, companyId: co.companyId, deviceId: co.deviceId };
    const owner = <T>(sql: string, p: unknown[] = []) => t.asUser(oCtx, (q) => q<T>(sql, p));
    await t.asAdmin(async (q) => {
      await q(`UPDATE public.companies SET cost_basis = 'ht' WHERE id = $1`, [co.companyId]);
      await q(`INSERT INTO app.test_companies (company_id, origin) VALUES ($1, 'seed')`, [co.companyId]);
      await q(`SELECT app.admin_set_finance_rollout($1, true, false, '1620 test')`, [co.companyId]);
    });
    await owner(`SELECT app.set_company_finance_agent(true, '2026-11-27', 'test', false)`);
    await owner(`SELECT app.finance_agent_settings_save(1::smallint, 'encaissement', 'monthly', true, 20::smallint, 'test')`);
    await t.asAdmin((q) => q(`UPDATE public.finance_agent_settings SET enabled_at = timestamptz '2026-09-01 00:00:00+00' WHERE company_id = $1`, [co.companyId]));
    const reg = (await owner<{ id: string }>(`SELECT app.create_cash_register('Caisse', NULL)::text AS id`))[0]!.id;
    await owner(`SELECT app.post_cash_movement($1, 'opening', 20000000, DATE '2026-09-01', 'init')`, [reg]);
    const bill = (await owner<{ id: string }>(`SELECT app.propose_supplier_invoice($1, 'scan/f.jpg', NULL, $2::jsonb, '[{"description":"Olives","line_total_centimes":3000000,"vat_centimes":0,"vat_rate_bp":0}]', 'invoice')::text AS id`,
      [randomUUID(), JSON.stringify({ supplier_id: ptn.supplier, supplier_ref: 'O1', invoice_date: '2026-10-01', total_centimes: 3_000_000, vat_centimes: 0 })]))[0]!.id;
    await owner('SELECT app.confirm_supplier_invoice($1)', [bill]);
    const pay = async (amount: number, on: string, documented: boolean) => {
      await owner(`SELECT app.record_supplier_payment_once($1, $2, 'cash', $3::bigint, $4::date, '{}', $5, $6::jsonb)`, [randomUUID(), ptn.supplier, amount, on, reg,
        JSON.stringify([{ document_id: bill, amount_centimes: amount, ...(documented ? { fiscal: { cash_exception: 'RAW_AGRI', exception_reference: 'PV-7' } } : {}) }])]);
      await t.asAdmin(async (q) => {
        await q(`ALTER TABLE public.payments DISABLE TRIGGER USER`);
        await q(`UPDATE public.payments SET created_at = ($2::date + time '12:00') AT TIME ZONE 'Africa/Casablanca' WHERE company_id = $1 AND paid_on = $2::date`, [co.companyId, on]);
        await q(`ALTER TABLE public.payments ENABLE TRIGGER USER`);
      });
      await asAuth((q) => q(`SELECT finance.run_alerts($1, $2::date)`, [co.companyId, on]));
      return (await owner<{ v: { rows: { amountCentimes: number; metrics: Record<string, unknown> }[] } }>(`SELECT app.finance_alerts_list('test', 'A3_cash_limit', NULL, 20, 0) AS v`))[0]!.v.rows;
    };
    const letter = async () => (await t.asAdmin(async (q) => {
      await q(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true), set_config('app.device_id', '', true)`, [co.companyId, co.userIds.owner]);
      return q<{ v: Record<string, unknown> }>(`SELECT finance._compute_vat_section($1, '2026-11-15', s) AS v FROM public.finance_agent_settings s WHERE s.company_id = $1`, [co.companyId]);
    }))[0]!.v;
    expect(await pay(900_000, '2026-10-10', true)).toEqual([]);
    expect(await pay(400_000, '2026-10-10', false)).toEqual([]); // 9 000 DH documented + 4 000: within the limit
    expect(await letter()).toMatchObject({ computed: true });
    const rows = await pay(600_000, '2026-10-12', false);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.metrics).toMatchObject({ excessCentimes: 100_000, periodKind: 'day', occurredOn: '2026-10-12' });
    expect(await letter()).toMatchObject({ computed: false, reason: 'cash_limit_without_ledger' });

    // The documented settlement is undone ten days later and made again without the exception: that night sees the 13 000 DH.
    const [a] = await t.asAdmin((q) => q<{ id: string; payment: string }>(`SELECT a.id::text, a.payment_id::text AS payment FROM public.payment_allocations a WHERE a.company_id = $1 AND a.fiscal_evidence ->> 'cash_counted' = 'false'`, [co.companyId]));
    await owner(`SELECT app.release_allocation_once($1, 'out', $2)`, [randomUUID(), a!.id]);
    await owner(`SELECT app.allocate_payment_once($1, 'out', $2, $3, 400000)`, [randomUUID(), a!.payment, bill]);
    await t.asAdmin(async (q) => {
      await q(`ALTER TABLE public.payment_allocations DISABLE TRIGGER USER`);
      await q(`UPDATE public.payment_allocations SET released_at = '2026-10-20 12:00+00' WHERE id = $1`, [a!.id]);
      await q(`ALTER TABLE public.payment_allocations ENABLE TRIGGER USER`);
    });
    await asAuth((q) => q(`SELECT finance.run_alerts($1, '2026-10-20')`, [co.companyId]));
    const after = (await owner<{ v: { rows: { metrics: Record<string, unknown> }[] } }>(`SELECT app.finance_alerts_list('test', 'A3_cash_limit', NULL, 20, 0) AS v`))[0]!.v.rows;
    expect(after.map((r) => r.metrics)).toContainEqual(expect.objectContaining({ excessCentimes: 800_000, periodKind: 'day', occurredOn: '2026-10-10' }));
  });

  it('S-3, S-5, S-6, S-9, S-10: A1 cheap items, A2_bill, cross-day A2_expense, hidden project, A5_supplier vs open bills, A6 exception, missed nights catch-up', async () => {
    const co = await seedCompany(t, 'Full Rules Co');
    const cCat = await seedCatalog(t, co.companyId);
    const ptn = await seedPartners(t, co);
    const oCtx: UserCtx = { userId: co.userIds.owner, companyId: co.companyId, deviceId: co.deviceId };
    const chefCtx: UserCtx = { userId: co.userIds.chef_chantier, companyId: co.companyId, deviceId: co.deviceId };

    await t.asAdmin(async (q) => {
      await q(`UPDATE public.companies SET cost_basis = 'ht' WHERE id = $1`, [co.companyId]);
      await q(`INSERT INTO app.test_companies (company_id, origin) VALUES ($1, 'seed')`, [co.companyId]);
      await q(`SELECT app.admin_set_finance_rollout($1, true, false, 'full rules')`, [co.companyId]);
      await q(
        `INSERT INTO public.role_permissions (company_id, role_id, permission_code)
         VALUES ($1, $2, 'sales.view'), ($1, $2, 'sale_prices.view') ON CONFLICT DO NOTHING`,
        [co.companyId, co.roleIds.chef_chantier],
      );
    });
    await t.asUser(oCtx, (q) => q(`SELECT app.set_company_finance_agent(true, '2026-11-27', 'test', false)`));
    // Set enabled_at 10 days ago to test S-3 missed nights (capped at 7)
    await t.asAdmin((q) => q(`UPDATE public.finance_agent_settings SET enabled_at = now() - interval '10 days' WHERE company_id = $1`, [co.companyId]));

    // S-3: missed nights catch-up returns exactly 7 missed nights in ascending order
    const missed = await asAuth((q) => q<{ company_id: string; period_key: string }>(`SELECT company_id::text, period_key FROM finance.next_runs('alerts', 'test', 50)`));
    const coMissed = missed.filter((r) => r.company_id === co.companyId);
    expect(coMissed).toHaveLength(7);
    expect(coMissed[0]!.period_key < coMissed[6]!.period_key).toBe(true);

    const dayRow = await t.asAdmin((q) => q<{ d: string; prev: string }>(`SELECT (app.today() - 1)::text AS d, (app.today() - 3)::text AS prev`));
    const yday = dayRow[0]!.d;
    const prevDay = dayRow[0]!.prev;

    // Secret project that chef_chantier CANNOT see
    const secretProj = (
      await t.asUser(oCtx, (q) =>
        q<{ id: string }>(`SELECT app.create_chantier_once($1, NULL, 'Projet Privé', NULL, '{}'::jsonb, 'suivi', ARRAY['Gros œuvre'])::text AS id`, [randomUUID()]),
      )
    )[0]!.id;

    // 1. S-6 A1_purchase (cheap item: median 200 centimes = 2 DH; new bill 1000 units at 280 centimes = +40%, unit diff 0.80 DH < 1 DH, line diff +800 DH!)
    //    AND A2_bill (duplicate normalized ref 'FAC-0042' vs 'fac 42')
    const baseUnit = (await t.asAdmin((q) => q<{ u: string }>(`SELECT base_unit_id::text AS u FROM public.items WHERE id = $1`, [cCat.wood])))[0]!.u;
    await t.asAdmin(async (q) => {
      await q(`ALTER TABLE public.supplier_invoice_lines DISABLE TRIGGER USER`);
      for (let i = 1; i <= 3; i++) {
        const bId = (
          await q<{ id: string }>(
            `INSERT INTO public.supplier_invoices (company_id, kind, number, year, status, supplier_id, supplier_ref, invoice_date, total_centimes, vat_centimes, photo_path, proposed_by, proposed_at, decided_by, decided_at)
             VALUES ($1, 'invoice', $5, 2026, 'confirmed', $2, $3, $4::date - ($5::int + 5), 24000, 4000, 'file:h', $6, now() - interval '20 days', $6, now() - interval '20 days') RETURNING id::text AS id`,
            [co.companyId, ptn.supplier, i === 1 ? 'FAC-0042' : `HIST-${i}`, yday, i, co.userIds.owner],
          )
        )[0]!.id;
        await q(
          `INSERT INTO public.supplier_invoice_lines (company_id, supplier_invoice_id, position, item_id, description, unit_id, qty, line_total_centimes, vat_centimes, vat_rate_bp)
           VALUES ($1, $2, 1, $3, 'Bois', $4, 100, 24000, 4000, 2000)`,
          [co.companyId, bId, cCat.wood, baseUnit],
        );
      }
      // New bill confirmed on yday: ref 'fac 42' (matches 'FAC-0042'!) + cheap item line 1000 x 2.80 DH HT (+40%, +800 DH diff)
      const newBill = (
        await q<{ id: string }>(
          `INSERT INTO public.supplier_invoices (company_id, kind, number, year, status, supplier_id, supplier_ref, invoice_date, total_centimes, vat_centimes, photo_path, proposed_by, proposed_at, decided_by, decided_at)
           VALUES ($1, 'invoice', 4, 2026, 'confirmed', $2, 'fac 42', $3::date, 336000, 56000, 'file:n', $4, ($3::date + time '11:00') AT TIME ZONE 'Africa/Casablanca', $4, ($3::date + time '12:00') AT TIME ZONE 'Africa/Casablanca') RETURNING id::text AS id`,
          [co.companyId, ptn.supplier, yday, co.userIds.owner],
        )
      )[0]!.id;
      await q(
        `INSERT INTO public.supplier_invoice_lines (company_id, supplier_invoice_id, position, item_id, description, unit_id, qty, line_total_centimes, vat_centimes, vat_rate_bp)
         VALUES ($1, $2, 1, $3, 'Bois', $4, 1000, 336000, 56000, 2000)`,
        [co.companyId, newBill, cCat.wood, baseUnit],
      );
      await q(`ALTER TABLE public.supplier_invoice_lines ENABLE TRIGGER USER`);
    });

    // 2. S-6 A1_sale cheap item (median 200 centimes, new invoice 1000 units at 120 centimes = -40%, -800 DH diff) on HIDDEN project!
    let hiddenSaleInvId = '';
    await t.asAdmin(async (q) => {
      await q(`ALTER TABLE public.invoice_lines DISABLE TRIGGER USER`);
      for (let i = 1; i <= 3; i++) {
        const invId = (
          await q<{ id: string }>(
            `INSERT INTO public.invoices (company_id, kind, number, year, display_number, status, customer_id, invoice_date, prices_include_vat, ht_centimes, vat_centimes, ttc_centimes, seller_legal, buyer_legal, created_by, created_at, posted_by, posted_at)
             VALUES ($1, 'invoice', $2::int, 2026, 'FA-2026-000' || ($2::int)::text, 'posted', $3, $4::date - ($2::int + 5), false, 20000, 4000, 24000, '{}'::jsonb, '{}'::jsonb, $5, now() - interval '20 days', $5, now() - interval '20 days') RETURNING id::text AS id`,
            [co.companyId, i, ptn.customer, yday, co.userIds.owner],
          )
        )[0]!.id;
        await q(
          `INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base, unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes)
           VALUES ($1, $2, 1, $3, 'Bois', $4, 100, 100, 200, 2000, 20000, 4000, 24000)`,
          [co.companyId, invId, cCat.wood, baseUnit],
        );
      }
      hiddenSaleInvId = (
        await q<{ id: string }>(
          `INSERT INTO public.invoices (company_id, kind, number, year, display_number, status, customer_id, project_id, invoice_date, prices_include_vat, ht_centimes, vat_centimes, ttc_centimes, seller_legal, buyer_legal, created_by, created_at, posted_by, posted_at)
           VALUES ($1, 'invoice', 4, 2026, 'FA-2026-0004', 'posted', $2, $3, $4::date, false, 120000, 24000, 144000, '{}'::jsonb, '{}'::jsonb, $5, ($4::date + time '11:00') AT TIME ZONE 'Africa/Casablanca', $5, ($4::date + time '12:00') AT TIME ZONE 'Africa/Casablanca') RETURNING id::text AS id`,
          [co.companyId, ptn.customer, secretProj, yday, co.userIds.owner],
        )
      )[0]!.id;
      await q(
        `INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base, unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes)
         VALUES ($1, $2, 1, $3, 'Bois', $4, 1000, 1000, 120, 2000, 120000, 24000, 144000)`,
        [co.companyId, hiddenSaleInvId, cCat.wood, baseUnit],
      );
      await q(`ALTER TABLE public.invoice_lines ENABLE TRIGGER USER`);
    });

    // 3. S-5 A2_expense cross-day duplicate where NEWER expense UUID < OLDER expense UUID!
    await t.asAdmin(async (q) => {
      await q(
        `INSERT INTO public.expenses (id, company_id, client_event_id, number, year, status, photo_path, expense_date, total_centimes, vat_centimes, vat_rate_bp, paid_from, proposed_by, proposed_at, decided_by, decided_at)
         VALUES ('ffffffff-ffff-4fff-8fff-fffffffffff1', $1, $2, 1, 2026, 'confirmed', 'file:e1', $3::date, 25000, 0, 0, 'bank', $4, ($3::date + time '10:00') AT TIME ZONE 'Africa/Casablanca', $4, ($3::date + time '10:05') AT TIME ZONE 'Africa/Casablanca')`,
        [co.companyId, randomUUID(), prevDay, co.userIds.owner],
      );
      await q(
        `INSERT INTO public.expenses (id, company_id, client_event_id, number, year, status, photo_path, expense_date, total_centimes, vat_centimes, vat_rate_bp, paid_from, proposed_by, proposed_at, decided_by, decided_at)
         VALUES ('00000000-0000-4000-8000-000000000001', $1, $2, 2, 2026, 'confirmed', 'file:e2', $3::date, 25000, 0, 0, 'bank', $4, ($5::date + time '10:00') AT TIME ZONE 'Africa/Casablanca', $4, ($5::date + time '12:00') AT TIME ZONE 'Africa/Casablanca')`,
        [co.companyId, randomUUID(), prevDay, co.userIds.owner, yday],
      );
    });

    // 4. S-10 A5_supplier: open bills total = 336_000 + 3*24_000 = 408_000.
    //    Payment of 200_000 (<= 408_000) MUST NOT fire A5_supplier; payment of 600_000 (> 408_000) MUST fire A5_supplier!
    const smallSupPay = (
      await t.asUser(oCtx, (q) =>
        q<{ id: string }>(`SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'transfer', 200000, $2::date, '{}'::jsonb, NULL, '[]'::jsonb)::text AS id`, [ptn.supplier, yday]),
      )
    )[0]!.id;
    const bigSupPay = (
      await t.asUser(oCtx, (q) =>
        q<{ id: string }>(`SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'transfer', 600000, $2::date, '{}'::jsonb, NULL, '[]'::jsonb)::text AS id`, [ptn.supplier, yday]),
      )
    )[0]!.id;

    // 5. S-9 A6_cash_sale exception path (acceptance #5): 25 000 DH cash customer payment with RETURNED_CHECK fiscal_evidence -> NO alert!
    const reg = (await t.asUser(oCtx, (q) => q<{ id: string }>(`SELECT app.create_cash_register('Caisse', NULL)::text AS id`)))[0]!.id;
    const exemptPay = (
      await t.asUser(oCtx, (q) =>
        q<{ id: string }>(`SELECT app.record_customer_payment($1, 'cash', 2500000, $2::date, '{}'::jsonb, $3, '[]'::jsonb, NULL, NULL)::text AS id`, [ptn.customer, yday, reg]),
      )
    )[0]!.id;
    await t.asAdmin(async (q) => {
      await q(`ALTER TABLE public.payments DISABLE TRIGGER USER`);
      await q(`UPDATE public.payments SET created_at = ($2::date + time '12:00') AT TIME ZONE 'Africa/Casablanca' WHERE company_id = $1`, [co.companyId, yday]);
      await q(`ALTER TABLE public.payments ENABLE TRIGGER USER`);
      await q(
        `INSERT INTO public.payment_allocations (company_id, direction, payment_id, invoice_id, amount_centimes, created_by, fiscal_evidence)
         VALUES ($1, 'in', $2, $3, 144000, $4, '{"cash_exception":"RETURNED_CHECK","exception_reference":"IMP-2026-1"}'::jsonb)`,
        [co.companyId, exemptPay, hiddenSaleInvId, co.userIds.owner],
      );
    });

    await asAuth((q) => q(`SELECT finance.run_alerts($1, $2::date)`, [co.companyId, yday]));
    const all = await t.asUser(oCtx, (q) =>
      q<{ v: { rows: { id: string; rule: string; links: { id: string }[]; metrics: Record<string, unknown> }[] } }>(
        `SELECT app.finance_alerts_list('test', NULL, NULL, 50, 0) AS v`,
      ),
    );
    const gotRules = all[0]!.v.rows.map((r) => r.rule);
    expect(gotRules).toEqual(expect.arrayContaining(['A1_purchase', 'A1_sale', 'A2_bill', 'A2_expense', 'A5_supplier']));
    // A6 exception path -> NO A6_cash_sale alert!
    expect(gotRules).not.toContain('A6_cash_sale');

    // S-10: only bigSupPay fired A5_supplier (NOT smallSupPay), with openBillsCentimes=408_000 & excessCentimes=192_000
    const a5s = all[0]!.v.rows.filter((r) => r.rule === 'A5_supplier');
    expect(a5s.some((r) => r.links.some((l) => l.id === bigSupPay))).toBe(true);
    expect(a5s.some((r) => r.links.some((l) => l.id === smallSupPay))).toBe(false);
    expect(a5s.find((r) => r.links.some((l) => l.id === bigSupPay))!.metrics).toMatchObject({
      openBillsCentimes: 408_000,
      excessCentimes: 192_000,
    });

    // S-9 hidden project: chef_chantier has sales.view + sale_prices.view, but CANNOT see A1_sale on secretProj!
    const a1Sale = all[0]!.v.rows.find((r) => r.rule === 'A1_sale')!;
    const chefSales = await t.asUser(chefCtx, (q) =>
      q<{ v: { rows: unknown[] } }>(`SELECT app.finance_alerts_list('test', 'A1_sale', NULL, 20, 0) AS v`),
    );
    expect(chefSales[0]!.v.rows).toHaveLength(0);
    await expect(t.asUser(chefCtx, (q) => q(`SELECT app.finance_alert_get('test', $1::uuid)`, [a1Sale.id]))).rejects.toThrow('not_found');
  });
});
