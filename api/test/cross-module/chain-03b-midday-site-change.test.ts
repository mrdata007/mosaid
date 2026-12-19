// CHAIN 3b (cross-module probe, test only): an employee changes site (chantier) during ONE day, pointage -> site cost
// -> payroll. Same fixtures and helpers as chain-03 (seedInvoicing, app.today(), pickDays, PIN ages, signed legal rows).
//   One monthly employee (pay basis 'mois', card day rate 250 DH) and one daily-rate employee (pay basis 'jour',
//   300 DH a day) work the morning (4 h, 'demi', 240 minutes) on site A and the afternoon (4 h, 'demi', 240 minutes) on
//   site B, the same day. Both sheets are saved by the site chief, signed, and validated by the owner.
// Expected (and asserted):
//   1. hours / day fractions are readable PER SITE (attendance.list per sheet, attendance.month per project);
//   2. the person is not counted twice for the day (one month row, one payroll row, one payslip; a third half day or a
//      full day on top is refused: 409 worker_busy);
//   3. the time that flows to payroll is the time worked: 0,5 + 0,5 = 1 day, 240 + 240 = 480 minutes (never 4 h,
//      12 h or 2 days); payroll days and amounts follow;
//   4. the labour cost per site adds up to one person-day: for the day-rate employee exactly his payroll gross for
//      that day; for the monthly employee exactly one card day rate (his pay is a fixed monthly salary).
// Invented company, people, RIBs and amounts only.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../../db/src/seed.js';
import { createTestDb, payrollNoEarlierPay, type TestDb } from '../../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../../src/db.js';
import type { Session, SessionResolver } from '../../src/executor.js';
import type { MasterKey } from '../../src/files/crypto.js';
import { buildServer } from '../../src/server.js';
import { bearer, poolFor, testConfig } from '../helpers.js';

const MASTER: MasterKey = { id: 'test-chain-03b', key: Buffer.alloc(32, 4) };
// Valid Moroccan RIBs (mod 97), invented (same fictitious values as chain-03).
const RIB_MONTHLY = '007780000123456789012396';
const RIB_DAILY = '022780000987654321098786';

const RATE_MONTHLY_CARD = 25_000; // what a day of the monthly employee costs a site (card day rate)
const RATE_DAILY = 30_000; // the daily-rate employee's pay: 300 DH a day (card and pay terms)
const BASE = 500_000; // 5 000 DH a month for the monthly employee
const HALF = 240; // 4 h in minutes

let t: TestDb;
let C: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let dir = '';
let today = '';
let day = ''; // the day of the site change
let payYear = 0;
let payMonth = 0;
let siteA = '';
let siteB = '';
let siteC = '';
let sheetA = '';
let sheetB = '';
let empMonthly = '';
let empDaily = '';
let runId = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'> & { pinAgeMinutes: number }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  const { pinAgeMinutes, ...session } = c;
  return { ...session, pinVerifiedAt: c.isShop ? null : new Date(Date.now() - pinAgeMinutes * 60_000) };
};
const tokUser = (userId: string, shop = false, pinAgeMinutes = 0): string => {
  const k = `${C.co.companyId}.${userId}.${shop}.${pinAgeMinutes}`;
  contexts.set(k, { userId, companyId: C.co.companyId, deviceId: C.co.deviceId, isShop: shop, pinAgeMinutes });
  return k;
};
const tok = (role: Role): string => tokUser(C.co.userIds[role]);

async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string; detail?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const admin = <R extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R>(sql, params));

/** Three Monday-Saturday days of ONE month within [today - 7, today] (attendance.sheet_save's window); same as chain-03. */
function pickDays(todayIso: string): string[] {
  const base = new Date(`${todayIso}T12:00:00Z`);
  const byMonth = new Map<string, string[]>();
  for (let i = 7; i >= 0; i--) {
    const d = new Date(base.getTime() - i * 86_400_000);
    if (d.getUTCDay() === 0) continue;
    const iso = d.toISOString().slice(0, 10);
    const m = iso.slice(0, 7);
    byMonth.set(m, [...(byMonth.get(m) ?? []), iso]);
  }
  const best = [...byMonth.values()].sort((a, b) => b.length - a.length)[0]!;
  return best.slice(0, 3);
}

type Row = { employeeId: string; state: 'present' | 'demi' | 'absent'; minutes: number | null };
const half = (employeeId: string): Row => ({ employeeId, state: 'demi', minutes: HALF });
const save = (projectId: string, days: Row[]) =>
  op('attendance.sheet_save', tok('chef_chantier'), { clientEventId: randomUUID(), projectId, workDate: day, days });

type MonthRow = {
  employeeId: string; fullDays: number; halfDays: number; workedMinutes: number; overtimeMinutes: number;
  sites: { projectId: string; fullDays: number; halfDays: number }[]; payBasis: string | null; grossCentimes: number | null;
};
const month = (projectId: string | null) =>
  data<MonthRow[]>('attendance.month', tok('owner'), { year: payYear, month: payMonth, projectId });
type SiteSheet = { actual: { labourCentimes: number; attendanceLabourCentimes: number; stepLabourCentimes: number; totalCostCentimes: number } };
const siteCost = async (projectId: string) => (await data<SiteSheet>('projects.sheet', tok('owner'), { projectId })).actual;

type Slip = { employeeId: string; status: string; daysDeclared: number; grossCentimes: number; netToPayCentimes: number };

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Atlas BTP deux chantiers (chaîne 3b, fictive)');
  today = (await admin<{ d: string }>('SELECT app.today()::text AS d'))[0]!.d;
  day = pickDays(today)[0]!;
  payYear = Number(day.slice(0, 4));
  payMonth = Number(day.slice(5, 7));
  await admin(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif chaîne 3b', '2026-11-30T09:00:00Z', 'Lettre fictive')
                 FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`);
  await admin(`UPDATE company_legal_details SET city = 'Settat' WHERE company_id = $1`, [C.co.companyId]);
  dir = mkdtempSync(join(tmpdir(), 'erp-chain-03b-'));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir, filesMasterKey: MASTER }), sessions });
  await app.ready();
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('chain 3b: one employee, two sites, one day (morning A, afternoon B) -> site cost -> payroll', () => {
  it('step 0: three sites with the same chief, two employees (monthly, daily rate) with pay terms on attendance', async () => {
    const owner = tok('owner');
    await data('ledger.activate', owner, { clientEventId: randomUUID(), booksStart: '2026-01-01', recoversVat: true });
    const site = async (name: string) => {
      const { id } = await data<{ id: string }>('chantiers.create', owner, { clientEventId: randomUUID(), name, siteMode: 'suivi', lots: [] });
      await data('chantiers.set_members', owner, { projectId: id, members: [{ userId: C.co.userIds.chef_chantier, role: 'chef' }] });
      return id;
    };
    siteA = await site('Chantier A matin (fictif)');
    siteB = await site('Chantier B après-midi (fictif)');
    siteC = await site('Chantier C (fictif)');
    const mk = async (name: string, cnss: string, basis: 'mois' | 'jour', rate: number) =>
      (await admin<{ id: string }>(
        `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, pay_basis, day_rate_centimes,
                                cnss_number, cnss_state, hired_on, trade)
         VALUES ($1, $2, 'p/f.jpg', 0, $3, $4, $5, $6, 'immatricule', '2020-01-01', 'Maçon') RETURNING id::text AS id`,
        [C.co.companyId, name, basis === 'mois' ? 'permanent' : 'journalier', basis, rate, cnss],
      ))[0]!.id;
    empMonthly = await mk('Salarié mensuel deux chantiers (fictif)', 'TCH3B01', 'mois', RATE_MONTHLY_CARD);
    empDaily = await mk('Journalier deux chantiers (fictif)', 'TCH3B02', 'jour', RATE_DAILY);
    const rh = tok('rh');
    for (const [e, basis, amount, rib] of [[empMonthly, 'mois', BASE, RIB_MONTHLY], [empDaily, 'jour', RATE_DAILY, RIB_DAILY]] as const) {
      await data('payroll.pay_terms_set', rh, {
        clientEventId: randomUUID(), employeeId: e, validFrom: '2026-01-01', payBasis: basis, amountCentimes: amount, timeSource: 'attendance',
        seniorityStart: null, cimrMember: false, contractKind: 'cdi',
      });
      await data('payroll.pay_facts_set', owner, {
        clientEventId: randomUUID(), employeeId: e, validFrom: '2026-01-01', dependents: 0, maritalStatus: 'marie', address: null, payMethod: 'virement',
      });
      await data('payroll.rib_set', owner, { clientEventId: randomUUID(), employeeId: e, rib });
    }
  });

  it('step 1 (guard): a full day on A leaves no room for B the same day (409 worker_busy); A corrected to a half day, B then accepted', async () => {
    // The chief first marks both 'present' on A (a mistake), then tries to record the afternoon on B.
    const first = await save(siteA, [{ employeeId: empMonthly, state: 'present', minutes: 480 }, { employeeId: empDaily, state: 'present', minutes: 480 }]);
    expect(first.status).toBe(200);
    sheetA = (first.body.data as { id: string }).id;
    expect(await save(siteB, [half(empMonthly), half(empDaily)])).toMatchObject({ status: 409, body: { code: 'worker_busy' } });
    // The A draft is re-saved as the morning only (half day, 4 h); now B takes the afternoon.
    const again = await save(siteA, [half(empMonthly), half(empDaily)]);
    expect(again.status).toBe(200);
    expect((again.body.data as { id: string }).id).toBe(sheetA);
    const b = await save(siteB, [half(empMonthly), half(empDaily)]);
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    sheetB = (b.body.data as { id: string }).id;
    expect(sheetB).not.toBe(sheetA);
  });

  it('step 2 (no double count): a third half day on site C the same day is refused (409 worker_busy), no C sheet', async () => {
    expect(await save(siteC, [half(empDaily)])).toMatchObject({ status: 409, body: { code: 'worker_busy' } });
    expect(await save(siteC, [half(empMonthly)])).toMatchObject({ status: 409, body: { code: 'worker_busy' } });
    expect(await admin('SELECT id FROM attendance_sheets WHERE project_id = $1', [siteC])).toEqual([]);
  });

  it('step 3: both sheets signed by the chief and validated by the owner', async () => {
    for (const id of [sheetA, sheetB]) {
      await data('attendance.sheet_sign', tok('chef_chantier'), { clientEventId: randomUUID(), sheetId: id });
      await data('attendance.sheet_validate', tok('owner'), { sheetId: id });
    }
    const st = await admin<{ project_id: string; status: string; head_count: number }>(
      'SELECT project_id::text, status::text AS status, head_count FROM attendance_sheets WHERE id = ANY($1::uuid[]) ORDER BY project_id = $2 DESC',
      [[sheetA, sheetB], siteA]);
    expect(st).toEqual([
      { project_id: siteA, status: 'valide', head_count: 2 },
      { project_id: siteB, status: 'valide', head_count: 2 },
    ]);
  });

  it('step 4 (per site): each sheet shows the two people as half days; the month per site gives 0,5 day and 240 minutes each', async () => {
    for (const [projectId, sheet] of [[siteA, sheetA], [siteB, sheetB]] as const) {
      const list = await data<{ id: string; present: number; halfDay: number; headCount: number }[]>('attendance.list', tok('owner'), { projectId });
      const row = list.find((r) => r.id === sheet);
      expect([row?.present, row?.halfDay, row?.headCount], `sheet of ${projectId === siteA ? 'A' : 'B'}`).toEqual([0, 2, 2]);
      const m = await month(projectId);
      for (const e of [empMonthly, empDaily]) {
        expect(m.filter((r) => r.employeeId === e).map((r) => [r.fullDays, r.halfDays, r.workedMinutes, r.overtimeMinutes]),
          `${e === empMonthly ? 'monthly' : 'daily'} on ${projectId === siteA ? 'A' : 'B'}`).toEqual([[0, 1, HALF, 0]]);
      }
      // The day-rate gross on one site: 0,5 x 300 DH; the monthly employee has no day gross (pay basis 'mois').
      expect(m.find((r) => r.employeeId === empDaily)?.grossCentimes).toBe(RATE_DAILY / 2);
      expect(m.find((r) => r.employeeId === empMonthly)?.grossCentimes).toBeNull();
    }
  });

  it('step 5 (not twice, total = time worked): the company month has ONE row per person: 2 half days = 1 day, 480 minutes, two sites', async () => {
    const m = await month(null);
    expect(m.map((r) => r.employeeId).sort()).toEqual([empMonthly, empDaily].sort());
    for (const e of [empMonthly, empDaily]) {
      const r = m.find((x) => x.employeeId === e)!;
      expect({ full: r.fullDays, half: r.halfDays, days: r.fullDays + r.halfDays / 2, minutes: r.workedMinutes, overtime: r.overtimeMinutes })
        .toEqual({ full: 0, half: 2, days: 1, minutes: 2 * HALF, overtime: 0 });
      expect(r.sites.map((s) => [s.projectId, s.fullDays, s.halfDays]).sort()).toEqual([[siteA, 0, 1], [siteB, 0, 1]].sort());
    }
    // Day rate: 1 day x 300 DH, not 0,5 and not 2 days.
    expect(m.find((r) => r.employeeId === empDaily)?.grossCentimes).toBe(RATE_DAILY);
  });

  it('step 6 (site cost per site): A and B each carry half a day of each person; together exactly one person-day each', async () => {
    const a = await siteCost(siteA);
    const b = await siteCost(siteB);
    const perSite = RATE_MONTHLY_CARD / 2 + RATE_DAILY / 2; // 12 500 + 15 000
    expect({ a: a.attendanceLabourCentimes, b: b.attendanceLabourCentimes }).toEqual({ a: perSite, b: perSite });
    expect(a.attendanceLabourCentimes + b.attendanceLabourCentimes).toBe(RATE_MONTHLY_CARD + RATE_DAILY);
    expect(a).toMatchObject({ labourCentimes: perSite, stepLabourCentimes: 0, totalCostCentimes: perSite });
    expect(b).toMatchObject({ labourCentimes: perSite, stepLabourCentimes: 0, totalCostCentimes: perSite });
    expect((await siteCost(siteC)).attendanceLabourCentimes).toBe(0);
  });

  it('step 7 (payroll): one row per person; the run reads 0 full + 2 half days = 1 day; amounts and declared days follow', async () => {
    const rh = tok('rh');
    const owner = tok('owner');
    await payrollNoEarlierPay(t, C.as('owner'), payYear);
    runId = (await data<{ id: string }>('payroll.run_open', rh, { clientEventId: randomUUID(), year: payYear, month: payMonth })).id;
    const computed = await data<{ included: number; excluded: number; blocking: number }>('payroll.run_compute', rh, { runId });
    type Person = { employeeId: string; excludedReason: string | null; inputs: Record<string, unknown> | null; source: Record<string, unknown> | null; warnings: { code: string; blocking: boolean }[] };
    const got = await data<{ status: string; people: Person[] }>('payroll.run_get', rh, { runId });
    const inRun = got.people.filter((p) => p.excludedReason === null);
    expect({ blocking: computed.blocking, people: inRun.map((p) => p.employeeId).sort(), blockingWarnings: inRun.flatMap((p) => p.warnings.filter((w) => w.blocking)) })
      .toEqual({ blocking: 0, people: [empMonthly, empDaily].sort(), blockingWarnings: [] });
    const person = (id: string) => got.people.find((p) => p.employeeId === id)!;
    for (const e of [empMonthly, empDaily]) {
      expect(person(e).source?.time, e === empMonthly ? 'monthly' : 'daily').toMatchObject({ kind: 'attendance', rows: 2, full_days: 0, half_days: 2, overtime_minutes: 0 });
    }
    expect(person(empDaily).inputs).toMatchObject({ pay_basis: 'jour', full_days: 0, half_days: 2 });
    expect(person(empMonthly).inputs).toMatchObject({ pay_basis: 'mois', base_monthly_centimes: BASE });

    await data('payroll.run_check', owner, { clientEventId: randomUUID(), runId });
    await data('payroll.run_post', owner, { clientEventId: randomUUID(), runId });
    const slips = await data<Slip[]>('payroll.payslips_list', rh, { runId });
    expect(slips.map((s) => s.employeeId).sort()).toEqual([empMonthly, empDaily].sort());
    const slip = (id: string) => slips.find((s) => s.employeeId === id)!;
    // Day-rate employee: 1 day declared, gross = 1 x 300 DH (not 150, not 600).
    expect({ days: slip(empDaily).daysDeclared, gross: slip(empDaily).grossCentimes }).toEqual({ days: 1, gross: RATE_DAILY });
    // Monthly employee: the two half days are not an unpaid absence: 26 days, the full base.
    expect({ days: slip(empMonthly).daysDeclared, gross: slip(empMonthly).grossCentimes }).toEqual({ days: 26, gross: BASE });
  });

  it('step 8 (site cost = payroll for the person-day): the day-rate employee\'s A + B labour equals his payroll gross', async () => {
    const a = await siteCost(siteA);
    const b = await siteCost(siteB);
    const slips = await data<Slip[]>('payroll.payslips_list', tok('rh'), { runId });
    const dailyGross = slips.find((s) => s.employeeId === empDaily)!.grossCentimes;
    // Site labour minus the monthly employee's half card day on each site = the day-rate employee's share per site.
    const dailyA = a.attendanceLabourCentimes - RATE_MONTHLY_CARD / 2;
    const dailyB = b.attendanceLabourCentimes - RATE_MONTHLY_CARD / 2;
    expect({ dailyA, dailyB, sum: dailyA + dailyB }).toEqual({ dailyA: RATE_DAILY / 2, dailyB: RATE_DAILY / 2, sum: dailyGross });
  });
});
