// GOLDEN CHAIN 3 (cross-module, end to end on the real API + test database): building site, manufacturing order
// and payroll on one Marchés company (payroll on by plan, 0972).
//   1. store A (the default warehouse) materials consumed by a manufacturing order (runs.*, usages.*)
//   2. the same store A materials transferred to a building site store and used on the site (site_requests.to_transfer,
//      site_stock.use)
//   3. shared-device pointage (the site phone, a shop session) for a monthly employee with half days and two gérants
//      (one inside the CNSS, one outside); signed by the site chief, validated by the owner
//   4. the site dashboard (projects.sheet, the owner's Bilan) must show exact labour + material cost
//      (the validated site roll call contributes to labour)
//   5. payroll of the pointage month (legal rows signed in the test DB with app.admin_verify_legal_parameter, fictitious):
//      attendance flows into the run (full days, half days), the gérant's pay goes to 61715, the one outside the CNSS has
//      no CNSS line; posting writes one balanced OD entry
//   6. payslip PDFs (POST /v1/payroll/payslips/:id/pdf): streamed, never stored (SPEC GAP P2-17, by design 0976)
//   7. the occasional worker paid with the 30 % withholding (payroll.occasional_*) (SPEC GAP: not on the roll call)
//   8. salary transfer file (CSV), duplicate export -> 409 transfer_exists, a payment beyond what is due -> blocked,
//      a cash wage payment after the file was exported -> refused (P1-12, 1171)
//   9. payroll ledger: Dr 61711 / 61715 / 61741, Cr 4432 / 4441 / 44525 (4443 none: nobody in the CIMR), exact centimes;
//      every entry balanced, the trial balance 0.
// After every step: documents (status / number), stock per store, ledger (every new entry balanced, trial balance 0).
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

const MASTER: MasterKey = { id: 'test-chain-03', key: Buffer.alloc(32, 3) };
// Valid Moroccan RIBs (mod 97), invented (same fictitious values as api/test/payroll-c8.test.ts / payroll-pay-profile).
const RIB_COMPANY = '011780000012345678901296';
const RIB_MONTHLY = '007780000123456789012396';
const RIB_GERANT_IN = '022780000987654321098786';
const RIB_GERANT_OUT = '230780000098765432109852';

// Day rates on the employee cards (what a day on the site costs; the P1-3 fix: validated days x day rate).
const RATE_MONTHLY = 25_000;
const RATE_GERANT = 40_000;
const BASE = 500_000; // 5 000 DH a month for all three: CNSS 4,48 % = 22 400, AMO 2,26 % = 11 300, IR 0 (annual 60 000)

let t: TestDb;
let C: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let dir = '';
let today = '';
let days: string[] = []; // three pointage days of one month, Monday-Saturday, within the 7-day window
let payYear = 0;
let payMonth = 0;

let shopUser = ''; // the workshop tablet (manufacturing)
let phone = ''; // the site phone (pointage), a shared device
let siteId = '';
let siteStore = '';
let mo = '';
let bankId = '';
let registerId = '';
let empMonthly = '';
let empGerantIn = '';
let empGerantOut = '';
let runId = '';
let ledgerMark = 0;

type Slip = {
  id: string;
  employeeId: string;
  number: string;
  status: string;
  daysDeclared: number;
  grossCentimes: number;
  irCentimes: number;
  netToPayCentimes: number;
  employerTotalCentimes: number;
  totals: Record<string, number>;
  fileId: string | null;
  lines: { rubric: string; kind: string; gainCentimes: number; deductionCentimes: number; employerCentimes: number }[];
};
let slips: Slip[] = [];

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

/** Stock on hand (base qty, 3 decimals as text) of one item in one store. */
const stockQty = async (itemId: string, locId: string) =>
  (await admin<{ q: string }>('SELECT coalesce(sum(qty_base), 0)::numeric(14,3)::text AS q FROM stock_levels WHERE item_id = $1 AND location_id = $2', [itemId, locId]))[0]!.q;

type LedgerStep = { entries: { id: string; source_type: string; dr: number; cr: number }[]; byAccount: Record<string, { dr: number; cr: number }> };
/**
 * The entries posted since the last call: each balanced (sum debit = sum credit), the company trial balance 0, and the
 * new lines totalled by account code.
 */
async function ledgerStep(): Promise<LedgerStep> {
  const entries = await admin<{ id: string; seq: string; source_type: string; dr: string; cr: string }>(
    `SELECT e.id::text, e.seq::text, e.source_type, coalesce(sum(l.debit_centimes), 0)::text AS dr, coalesce(sum(l.credit_centimes), 0)::text AS cr
       FROM ledger_entries e LEFT JOIN ledger_lines l ON l.entry_id = e.id
      WHERE e.company_id = $1 AND e.seq > $2 GROUP BY e.id, e.seq, e.source_type ORDER BY e.seq`,
    [C.co.companyId, ledgerMark],
  );
  for (const e of entries) {
    expect(Number(e.dr), `entry ${e.source_type} ${e.id} balanced`).toBe(Number(e.cr));
    expect(Number(e.dr), `entry ${e.source_type} ${e.id} not empty`).toBeGreaterThan(0);
  }
  const lines = await admin<{ code: string; dr: string; cr: string }>(
    `SELECT a.code, sum(l.debit_centimes)::text AS dr, sum(l.credit_centimes)::text AS cr
       FROM ledger_lines l JOIN ledger_entries e ON e.id = l.entry_id JOIN ledger_accounts a ON a.id = l.account_id
      WHERE e.company_id = $1 AND e.seq > $2 GROUP BY a.code ORDER BY a.code`,
    [C.co.companyId, ledgerMark],
  );
  const trial = await admin<{ dr: string; cr: string }>(
    `SELECT coalesce(sum(debit_centimes), 0)::text AS dr, coalesce(sum(credit_centimes), 0)::text AS cr FROM ledger_lines WHERE company_id = $1`,
    [C.co.companyId],
  );
  expect(Number(trial[0]!.dr), 'company trial balance is 0').toBe(Number(trial[0]!.cr));
  if (entries.length) ledgerMark = Math.max(ledgerMark, ...entries.map((e) => Number(e.seq)));
  const byAccount: LedgerStep['byAccount'] = {};
  for (const l of lines) byAccount[l.code] = { dr: Number(l.dr), cr: Number(l.cr) };
  return { entries: entries.map((e) => ({ id: e.id, source_type: e.source_type, dr: Number(e.dr), cr: Number(e.cr) })), byAccount };
}

/** Three Monday-Saturday days of ONE month within [today - 7, today] (attendance.sheet_save's window). */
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

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Atlas BTP et Menuiserie (chaîne 3, fictive)');
  today = (await admin<{ d: string }>('SELECT app.today()::text AS d'))[0]!.d;
  days = pickDays(today);
  payYear = Number(days[0]!.slice(0, 4));
  payMonth = Number(days[0]!.slice(5, 7));
  // Legal parameters of 2026 and 2027 signed (fictitious accountant, fictitious letter), as an admin of the platform does.
  await admin(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif chaîne 3', '2026-11-30T09:00:00Z', 'Lettre fictive')
                 FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from IN ('2026-01-01', '2027-01-01')`);
  await admin(`UPDATE company_legal_details SET city = 'Settat' WHERE company_id = $1`, [C.co.companyId]);
  const owner = C.as('owner');
  shopUser = (await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_shop_account('Tablette atelier', $1)::text AS id`, [C.co.roleIds.worker])))[0]!.id;
  const phoneRole = (await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_role('Tél chantier')::text AS id`)))[0]!.id;
  await t.asUser(owner, (q) => q(`SELECT app.set_role_permissions($1, '{attendance.draft}')`, [phoneRole]));
  await t.asAdmin(async (q) => {
    await q('UPDATE company_roles SET draft_only = true WHERE id = $1', [phoneRole]);
    phone = (await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Tél chantier Settat', true) RETURNING id::text AS id`))[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [C.co.companyId, phone, phoneRole]);
  });
  dir = mkdtempSync(join(tmpdir(), 'erp-chain-03-'));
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

describe('chain 3: site + manufacturing order + pointage -> site costing -> payroll -> payslips -> bank file -> ledger', () => {
  it('step 0: Marchés plan, payroll on by plan, ledger live from 2026-01-01, 20 WOOD in store A at 10 000 c', async () => {
    const owner = tok('owner');
    expect(await admin<{ plan_tier: string }>('SELECT plan_tier FROM companies WHERE id = $1', [C.co.companyId])).toEqual([{ plan_tier: 'marches' }]);
    // Payroll is on by plan: no app.set_payroll_enabled call anywhere in this file.
    expect((await op('payroll.rubrics_list', tok('rh'))).status).toBe(200);
    // Opening stock first (an 'opening' movement is refused once the ledger is live: invalid_movement), then the ledger.
    await t.asUser(C.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 20, 200000, 'test', NULL)`, [C.cat.wood, C.cat.warehouse]));
    expect(await stockQty(C.cat.wood, C.cat.warehouse)).toBe('20.000');
    await data('ledger.activate', owner, { clientEventId: randomUUID(), booksStart: '2026-01-01', recoversVat: true });
    ledgerMark = 0;
    await ledgerStep();
    // Money set up for the pay: the salary bank account (RIB sealed) and a cash box funded from the bank.
    bankId = (await data<{ id: string }>('bank_accounts.add', owner, {
      clientEventId: randomUUID(), label: 'Compte paie', bankName: 'Banque fictive', rib: RIB_COMPANY,
    })).id;
    registerId = (await data<{ id: string }>('cash.create_register', owner, { clientEventId: randomUUID(), name: 'Caisse chantier' })).id;
    await data('cash.move', owner, { clientEventId: randomUUID(), registerId, kind: 'from_bank', amountCentimes: 300_000, occurredOn: today });
    const cash = await ledgerStep();
    expect(cash.entries).toHaveLength(1);
    expect(cash.byAccount['5161']).toEqual({ dr: 300_000, cr: 0 });
    expect(cash.byAccount['5141']).toEqual({ dr: 0, cr: 300_000 });
  });

  it('step 1: manufacturing order consumes 4 WOOD of store A; 2 chairs out at 40 000 material + 8 000 labour', async () => {
    const prod = tok('production');
    const shop = tokUser(shopUser, true);
    mo = (await data<{ id: string }>('runs.create', prod, { clientEventId: randomUUID(), productId: C.prod.product, quantity: 2, locationId: C.cat.warehouse })).id;
    const t0 = Date.parse(`${today}T07:00:00Z`) - 86_400_000;
    const iso = (mins: number) => new Date(t0 + mins * 60_000).toISOString();
    await data('steps.record', shop, { clientEventId: randomUUID(), runId: mo, stepId: C.prod.s1, employeeId: C.prod.e1, kind: 'start', deviceAt: iso(0) });
    await data('steps.done', shop, { clientEventId: randomUUID(), runId: mo, stepId: C.prod.s1, employeeId: C.prod.e1, deviceAt: iso(60) });
    await data('steps.record', shop, { clientEventId: randomUUID(), runId: mo, stepId: C.prod.s2, employeeId: C.prod.e2, kind: 'start', deviceAt: iso(60) });
    await data('steps.done', shop, { clientEventId: randomUUID(), runId: mo, stepId: C.prod.s2, employeeId: C.prod.e2, deviceAt: iso(90) });
    for (const ev of await admin<{ id: string }>(`SELECT id::text AS id FROM step_events WHERE run_id = $1 AND needs_check ORDER BY device_at, id`, [mo])) {
      await data('steps.decide', prod, { eventId: ev.id, accept: true });
    }
    const usage = (await data<{ id: string }>('usages.propose', shop, {
      clientEventId: randomUUID(), runId: mo, itemId: C.cat.wood, unitId: C.cat.piece, qty: 4, direction: 'used', employeeId: C.prod.e1, locationId: C.cat.warehouse,
    })).id;
    expect(await data('usages.confirm', prod, { usageId: usage })).toEqual({ status: 'confirmed' });
    expect(await stockQty(C.cat.wood, C.cat.warehouse)).toBe('16.000');
    await data('runs.close', prod, { runId: mo, outputQty: 2 });
    expect(await stockQty(C.chair, C.cat.warehouse)).toBe('2.000');
    const run = await data<{ status: string; outputQty: string; minutes: number; labourCentimes: number; outputValueCentimes: number; usages: { qtyBase: string; valueCentimes: number }[] }>(
      'runs.get', tok('owner'), { runId: mo });
    expect(run).toMatchObject({ status: 'closed', outputQty: '2.000', minutes: 90, labourCentimes: 8000, outputValueCentimes: 48_000 });
    expect(run.usages.map((u) => [u.qtyBase, u.valueCentimes])).toEqual([['4.000', -40_000]]);
    expect(await admin('SELECT status::text AS status, project_id FROM production_runs WHERE id = $1', [mo])).toEqual([{ status: 'closed', project_id: null }]);
    await ledgerStep();
  });

  it('step 2: 5 WOOD from store A to the site store, 3 used on the site (30 000 c of materials on the site)', async () => {
    const owner = tok('owner');
    siteId = (await data<{ id: string }>('chantiers.create', owner, { clientEventId: randomUUID(), name: 'École Settat (fictive)', siteMode: 'suivi', lots: [] })).id;
    siteStore = (await data<{ siteLocationId: string }>('chantiers.get', owner, { projectId: siteId })).siteLocationId;
    await data('chantiers.set_members', owner, {
      projectId: siteId,
      members: [{ userId: C.co.userIds.chef_chantier, role: 'chef' }, { userId: phone, role: 'lecture' }],
    });
    const request = (await data<{ id: string }>('site_requests.draft', owner, {
      clientEventId: randomUUID(), projectId: siteId, lines: [{ itemId: C.cat.wood, qty: 5, unitId: C.cat.piece }],
    })).id;
    await data('site_requests.to_transfer', owner, {
      clientEventId: randomUUID(), requestId: request, fromLocationId: C.cat.warehouse, lines: [{ itemId: C.cat.wood, qtyBase: 5 }],
    });
    expect([await stockQty(C.cat.wood, C.cat.warehouse), await stockQty(C.cat.wood, siteStore)]).toEqual(['11.000', '5.000']);
    await data('site_stock.use', owner, { clientEventId: randomUUID(), projectId: siteId, itemId: C.cat.wood, qtyBase: 3 });
    expect([await stockQty(C.cat.wood, C.cat.warehouse), await stockQty(C.cat.wood, siteStore)]).toEqual(['11.000', '2.000']);
    const sheet = await data<{ actual: { materialsCentimes: number } }>('projects.sheet', owner, { projectId: siteId });
    expect(sheet.actual.materialsCentimes).toBe(30_000);
    expect((await admin<{ status: string }>('SELECT status::text AS status FROM site_requests WHERE id = $1', [request]))[0]).toBeDefined();
    await ledgerStep();
  });

  it('step 2b: chantier financial costs assign the exact used-stock cost to a lot', async () => {
    const owner = tok('owner');
    const { id: lotId } = await data<{ id: string }>('project_lots.save', owner, { projectId: siteId, name: 'Gros œuvre' });
    const [movement] = await admin<{ id: string }>(
      'SELECT id::text AS id FROM stock_movements WHERE project_id = $1 AND value_centimes = -30000', [siteId]);
    await data('chantiers.assign_lot', owner, { projectId: siteId, source: 'stock_movement', sourceId: movement!.id, lotId });
    expect(await data('chantiers.costs_by_lot', owner, { projectId: siteId })).toEqual({
      lots: [{ lotId, name: 'Gros œuvre', plannedAmountCentimes: null, actualCentimes: 30_000 }],
      unassignedCentimes: 0, totalCentimes: 30_000,
    });
    expect((await op('chantiers.costs_by_lot', tok('chef_chantier'), { projectId: siteId })).status).toBe(403);
  });

  it('step 3: shared-device pointage (site phone) for a monthly employee with half days and two gérants; signed, validated', async () => {
    const mk = async (name: string, cnss: string | null, rate: number) =>
      (await admin<{ id: string }>(
        `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, pay_basis, day_rate_centimes,
                                cnss_number, cnss_state, hired_on, trade)
         VALUES ($1, $2, 'p/f.jpg', 0, 'permanent', 'mois', $3, $4, $5, '2020-01-01', 'Chef d''équipe') RETURNING id::text AS id`,
        [C.co.companyId, name, rate, cnss, cnss ? 'immatricule' : 'a_immatriculer'],
      ))[0]!.id;
    empMonthly = await mk('Salarié mensuel fictif', 'TCH3001', RATE_MONTHLY);
    empGerantIn = await mk('Gérant fictif assujetti', 'TCH3002', RATE_GERANT);
    empGerantOut = await mk('Gérant fictif non assujetti', null, RATE_GERANT);
    const shop = tokUser(phone, true);
    const chief = tok('chef_chantier');
    const owner = tok('owner');
    // Day 1: all present. Day 2: monthly half day, gérant assujetti present. Day 3: monthly half day only.
    const plan: [string, { employeeId: string; state: 'present' | 'demi' }[]][] = [
      [days[0]!, [{ employeeId: empMonthly, state: 'present' }, { employeeId: empGerantIn, state: 'present' }, { employeeId: empGerantOut, state: 'present' }]],
      [days[1]!, [{ employeeId: empMonthly, state: 'demi' }, { employeeId: empGerantIn, state: 'present' }]],
      [days[2]!, [{ employeeId: empMonthly, state: 'demi' }]],
    ];
    const sheets: string[] = [];
    for (const [workDate, rows] of plan) {
      const { id } = await data<{ id: string }>('attendance.sheet_save', shop, { clientEventId: randomUUID(), projectId: siteId, workDate, days: rows });
      // The shared phone never signs (403); the site chief signs with his PIN, the owner validates.
      expect((await op('attendance.sheet_sign', shop, { clientEventId: randomUUID(), sheetId: id })).status).toBe(403);
      await data('attendance.sheet_sign', chief, { clientEventId: randomUUID(), sheetId: id });
      await data('attendance.sheet_validate', owner, { sheetId: id });
      sheets.push(id);
    }
    const st = await admin<{ status: string }>('SELECT status::text AS status FROM attendance_sheets WHERE id = ANY($1::uuid[]) ORDER BY work_date', [sheets]);
    expect(st.map((s) => s.status)).toEqual(['valide', 'valide', 'valide']);
    const list = await data<{ id: string; present: number; halfDay: number; headCount: number }[]>('attendance.list', owner, { projectId: siteId });
    expect(sheets.map((s) => list.find((r) => r.id === s)).map((r) => [r?.present, r?.halfDay, r?.headCount])).toEqual([[3, 0, 3], [1, 1, 2], [0, 1, 1]]);
    // Pointage posts nothing to the ledger.
    expect((await ledgerStep()).entries).toEqual([]);
  });

  it('step 3b: an identity paper is typed before filing and stays visible only to permitted humans', async () => {
    const owner = tok('owner');
    const [rh] = await admin<{ id: string }>("SELECT id FROM drive_folders WHERE company_id = $1 AND system_key = 'rh'", [C.co.companyId]);
    const { id: folderId } = await data<{ id: string }>('drive_folders.save', owner, {
      clientEventId: randomUUID(), parentId: rh!.id, name: "Pièces d'identité",
    });
    expect(await data('drive_folders.get', owner, { id: folderId })).toMatchObject({ identityTypeRequired: true });
    const fileId = randomUUID();
    await t.asUser(C.as('owner'), async (q) => {
      const [key] = await q<{ key_id: string }>('SELECT key_id FROM app.drive_upload_key(gen_random_uuid(), $1)', [`k1:${'A'.repeat(80)}`]);
      await q("SELECT app.register_file($1, 'drive', 'image/jpeg', 128, $2, 'aesgcm-v1', $3)",
        [fileId, fileId.replace(/-/g, '').padEnd(64, '0'), key!.key_id]);
    });
    const upload = { clientEventId: randomUUID(), folderId, fileId, name: 'Pièce fictive chaîne 3.jpg' };
    expect(await op('drive_documents.create', owner, upload)).toEqual({ status: 400, body: { code: 'identity_document_type_required' } });
    const { id } = await data<{ id: string }>('drive_documents.create', owner, { ...upload, docType: 'cin' });
    await data('workers.save', owner, { id: empMonthly, idDocumentId: id });
    expect(await data('drive_documents.get', owner, { id })).toMatchObject({ id, docType: 'cin' });
    expect(await t.asUser(C.as('owner'), async (q) => {
      await q("SELECT set_config('app.ai_channel', '1', true)");
      return q('SELECT app.drive_can_read($1) AS visible, app.drive_identity_type_required($2) AS hint', [id, folderId]);
    })).toEqual([{ visible: false, hint: false }]);
  });

  it('step 4a: the site dashboard shows the exact material cost (30 000 c)', async () => {
    const sheet = await data<{ actual: { materialsCentimes: number } }>('projects.sheet', tok('owner'), { projectId: siteId });
    expect(sheet.actual.materialsCentimes).toBe(30_000);
  });

  it('step 4b: the site dashboard shows the pointage labour (validated days x day rate) in labour and total cost', async () => {
    // Monthly: 1 + 2 x 0,5 = 2 days x 250 DH; gérant assujetti 2 days x 400 DH; gérant non assujetti 1 day x 400 DH.
    const labour = 2 * RATE_MONTHLY + 2 * RATE_GERANT + 1 * RATE_GERANT;
    expect(labour).toBe(170_000);
    const sheet = await data<{ actual: {
      labourCentimes: number;
      totalCostCentimes: number;
      stepLabourCentimes: number;
      attendanceLabourCentimes: number;
    } }>('projects.sheet', tok('owner'), { projectId: siteId });
    expect({ labour: sheet.actual.labourCentimes, total: sheet.actual.totalCostCentimes }).toEqual({ labour, total: 30_000 + labour });
    expect(sheet.actual).toMatchObject({ attendanceLabourCentimes: labour, stepLabourCentimes: 0 });
  });

  it('step 5: payroll of the pointage month: attendance flows into the run (days, half days); posted, PAIE number, 3 payslips', async () => {
    const rh = tok('rh');
    const owner = tok('owner');
    const terms = (employeeId: string, timeSource: 'attendance' | 'manual', extra: object = {}) => ({
      clientEventId: randomUUID(), employeeId, validFrom: '2026-01-01', payBasis: 'mois', amountCentimes: BASE, timeSource,
      seniorityStart: null, cimrMember: false, contractKind: 'cdi', ...extra,
    });
    await data('payroll.pay_terms_set', rh, terms(empMonthly, 'attendance'));
    // A gérant's terms are the owner's (C23): RH is refused.
    expect(await op('payroll.pay_terms_set', rh, terms(empGerantIn, 'manual', { payProfile: 'gerant', cnssSubject: true })))
      .toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    await data('payroll.pay_terms_set', owner, terms(empGerantIn, 'manual', { payProfile: 'gerant', cnssSubject: true }));
    await data('payroll.pay_terms_set', owner, terms(empGerantOut, 'manual', { payProfile: 'gerant', cnssSubject: false }));
    for (const [e, rib] of [[empMonthly, RIB_MONTHLY], [empGerantIn, RIB_GERANT_IN], [empGerantOut, RIB_GERANT_OUT]] as const) {
      await data('payroll.pay_facts_set', owner, {
        clientEventId: randomUUID(), employeeId: e, validFrom: '2026-01-01', dependents: 0, maritalStatus: 'marie', address: null, payMethod: 'virement',
      });
      await data('payroll.rib_set', owner, { clientEventId: randomUUID(), employeeId: e, rib });
    }
    // 1178 guard (lead, #305): this fixture starts its payroll after January; its staff had no earlier pay this year.
    await payrollNoEarlierPay(t, C.as('owner'), payYear);
    runId = (await data<{ id: string }>('payroll.run_open', rh, { clientEventId: randomUUID(), year: payYear, month: payMonth })).id;
    const computed = await data<{ included: number; excluded: number; blocking: number }>('payroll.run_compute', rh, { runId });
    expect(computed.blocking).toBe(0);
    type Person = { employeeId: string; excludedReason: string | null; inputs: Record<string, unknown> | null; source: Record<string, unknown> | null; warnings: { code: string; blocking: boolean }[] };
    const got = await data<{ status: string; people: Person[] }>('payroll.run_get', rh, { runId });
    expect(got.status).toBe('brouillon');
    const person = (id: string) => got.people.find((p) => p.employeeId === id)!;
    // The roll call read by the run for the monthly employee: 1 full day, 2 half days, from validated sheets only.
    expect(person(empMonthly).source?.time).toMatchObject({ kind: 'attendance', rows: 3, full_days: 1, half_days: 2, overtime_minutes: 0 });
    expect(person(empMonthly).inputs).toMatchObject({ pay_basis: 'mois', base_monthly_centimes: BASE });
    expect(person(empMonthly).warnings.filter((w) => w.blocking)).toEqual([]);
    expect(person(empGerantIn).source?.time).toMatchObject({ kind: 'manual' });
    expect((person(empGerantIn).source?.profile as { terms: Record<string, unknown> }).terms).toMatchObject({ pay_profile: 'gerant', cnss_subject: true });
    expect((person(empGerantOut).source?.profile as { terms: Record<string, unknown> }).terms).toMatchObject({ pay_profile: 'gerant', cnss_subject: false });
    // The production employees E1 / E2 (no pay terms, no attendance) are listed out of the run.
    expect(got.people.filter((p) => p.excludedReason === null).map((p) => p.employeeId).sort()).toEqual([empMonthly, empGerantIn, empGerantOut].sort());

    await data('payroll.run_check', owner, { clientEventId: randomUUID(), runId });
    expect((await ledgerStep()).entries).toEqual([]);
    await data('payroll.run_post', owner, { clientEventId: randomUUID(), runId });
    const posted = await data<{ status: string; number: string; ledgerEntryId: string | null }>('payroll.run_get', rh, { runId });
    expect(posted).toMatchObject({ status: 'valide', number: `PAIE-${payYear}-0001` });
    expect(posted.ledgerEntryId).not.toBeNull();
    slips = await data<Slip[]>('payroll.payslips_list', rh, { runId });
    expect(slips).toHaveLength(3);
    expect(slips.map((s) => s.number).sort()).toEqual([`BP-${payYear}-0001`, `BP-${payYear}-0002`, `BP-${payYear}-0003`]);
    const slip = (id: string) => slips.find((s) => s.employeeId === id)!;
    // Monthly staff: the base, 26 declared days (the half days are not an unpaid absence), CNSS 22 400, AMO 11 300.
    for (const e of [empMonthly, empGerantIn]) {
      expect(slip(e)).toMatchObject({ status: 'valide', daysDeclared: 26, grossCentimes: BASE, irCentimes: 0, netToPayCentimes: 466_300 });
      expect(slip(e).lines.find((l) => l.rubric === 'cnss')).toMatchObject({ deductionCentimes: 22_400 });
      expect(slip(e).lines.find((l) => l.rubric === 'amo')).toMatchObject({ deductionCentimes: 11_300 });
    }
    // The gérant outside the CNSS: no CNSS / AMO / AF / TFP line with an amount, net = gross (IR 0).
    expect(slip(empGerantOut)).toMatchObject({ status: 'valide', grossCentimes: BASE, irCentimes: 0, netToPayCentimes: BASE, employerTotalCentimes: 0 });
    expect(slip(empGerantOut).totals.cnss_subject).toBe(0);
    expect(slip(empGerantOut).lines.filter((l) => ['cnss', 'amo', 'cnss_employer', 'allocations_familiales', 'amo_employer', 'tfp'].includes(l.rubric)
      && (l.deductionCentimes !== 0 || l.employerCentimes !== 0))).toEqual([]);

    // The run's entry: exact by account, from the payslip lines.
    const step = await ledgerStep();
    expect(step.entries.map((e) => [e.id, e.source_type])).toEqual([[posted.ledgerEntryId, 'pay_run']]);
    const sum = (f: (s: Slip) => number, who: Slip[] = slips) => who.reduce((a, s) => a + f(s), 0);
    const gerants = slips.filter((s) => s.employeeId !== empMonthly);
    const employer = sum((s) => s.lines.filter((l) => l.kind === 'employer').reduce((a, l) => a + l.employerCentimes, 0));
    const employeeSocial = sum((s) => s.lines.filter((l) => l.kind === 'deduction' && ['cnss', 'amo'].includes(l.rubric)).reduce((a, l) => a + l.deductionCentimes, 0));
    expect(employeeSocial).toBe(2 * (22_400 + 11_300));
    expect(employer).toBe(sum((s) => s.employerTotalCentimes));
    expect(employer).toBeGreaterThan(0);
    expect(step.byAccount).toEqual({
      '61711': { dr: BASE, cr: 0 },
      '61715': { dr: sum((s) => s.grossCentimes, gerants), cr: 0 },
      '61741': { dr: employer, cr: 0 },
      '4432': { dr: 0, cr: sum((s) => s.netToPayCentimes) },
      '4441': { dr: 0, cr: employeeSocial + employer },
      ...(sum((s) => s.irCentimes) > 0 ? { '44525': { dr: 0, cr: sum((s) => s.irCentimes) } } : {}),
    });
    expect(sum((s) => s.netToPayCentimes)).toBe(466_300 + 466_300 + BASE);
    expect(step.byAccount['4443']).toBeUndefined(); // nobody in the CIMR
  });

  // SPEC GAP: payslip PDFs are never stored (WIRING_AUDIT P2-17, by design 0976; api/src/pdf/payslip-route.ts:3-4):
  // the PDF is streamed back in the answer; no Drive / files row, payslips.file_id stays null.
  const printSlip = (s: Slip) =>
    app.inject({ method: 'POST', url: `/v1/payroll/payslips/${s.id}/pdf`, headers: bearer(tok('rh')), payload: { paidOn: today } });
  const fileRows = async () => (await admin<{ n: number }>('SELECT count(*)::int AS n FROM files WHERE company_id = $1', [C.co.companyId]))[0]!.n;

  it('step 6a: payslip PDFs of the CNSS-subject people are generated and NOT stored (no file row, fileId null)', async () => {
    const before = await fileRows();
    for (const s of slips.filter((x) => x.employeeId !== empGerantOut)) {
      const res = await printSlip(s);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const body = res.json() as { fileName: string; pdfBase64: string };
      expect(body.fileName).toBe(`Bulletin de paie - ${s.number}.pdf`);
      expect(Buffer.from(body.pdfBase64, 'base64').subarray(0, 5).toString('ascii')).toBe('%PDF-');
    }
    expect(await fileRows()).toBe(before);
    const again = await data<Slip[]>('payroll.payslips_list', tok('rh'), { runId });
    expect(again.map((s) => s.fileId)).toEqual([null, null, null]);
    expect((await ledgerStep()).entries).toEqual([]);
  });

  // AUDIT P1-17 (chains 2026-12-02), FIXED by db/migrations/1173_payslip_gerant_outside_cnss.sql: a gérant outside the
  // CNSS (cnss_subject = false, 1010) was refused his payslip PDF (payslip_incomplete 'employee_cnss', 0976:39,164).
  // Since 1173 the employee CNSS number is mandatory only on a payslip that carries CNSS (read from the frozen payslip),
  // and the PDF prints "N° CNSS : non assujetti (gérant)".
  it('step 6b: the payslip PDF of the gérant outside the CNSS is generated (no CNSS number to print), not stored', async () => {
    const before = await fileRows();
    const res = await printSlip(slips.find((x) => x.employeeId === empGerantOut)!);
    expect(await fileRows()).toBe(before);
    expect([res.statusCode, res.statusCode === 200 ? 'ok' : res.body]).toEqual([200, 'ok']);
  });

  // SPEC GAP: an occasional worker (30 % withholding, art. 58-II-C) is a payee (name, CIN), not an employee: he cannot
  // be on the roll call, and an occasional payment has no site / project field, so it never reaches the site cost
  // either. Closest real step: the occasional payment, confirmed (PIN) with its ledger entry.
  it('step 7: occasional worker paid 2 500 DH gross: 30 % withheld (28 % from 2027), Dr 61351 / Cr 44525 / Cr 5141', async () => {
    const rh = tok('rh');
    // the rate follows the payment date: 30 % until 2026, 28 % from 2027 (loi de finances 2027, migration 1586)
    const rateBp = today < '2027-01-01' ? 3000 : 2800;
    const held = (250_000 * rateBp) / 10_000;
    const payee = (await data<{ id: string }>('payroll.occasional_payee_save', rh, {
      clientEventId: randomUUID(), payeeId: null, fullName: 'Maçon occasionnel fictif', cin: 'ZT 654321', address: '3 rue fictive, Settat',
    })).id;
    const pay = (await data<{ id: string }>('payroll.occasional_create', rh, {
      clientEventId: randomUUID(), payeeId: payee, paidOn: today, grossCentimes: 250_000, description: 'Coffrage fictif, école Settat', method: 'virement',
    })).id;
    const draft = await data<Record<string, unknown>>('payroll.occasional_get', rh, { paymentId: pay });
    expect(draft).toMatchObject({ status: 'brouillon', grossCentimes: 250_000, rateBp, withholdingCentimes: held, netCentimes: 250_000 - held });
    await data('payroll.occasional_confirm', tok('owner'), { clientEventId: randomUUID(), paymentId: pay });
    const done = await data<Record<string, unknown>>('payroll.occasional_get', rh, { paymentId: pay });
    expect(done).toMatchObject({ status: 'valide', number: `OCC-${today.slice(0, 4)}-0001` });
    const step = await ledgerStep();
    expect(step.entries.map((e) => [e.source_type, e.dr])).toEqual([['occasional_payment', 250_000]]);
    expect(step.byAccount).toEqual({ '61351': { dr: 250_000, cr: 0 }, '44525': { dr: 0, cr: held }, '5141': { dr: 0, cr: 250_000 - held } });
  });

  it('step 8: salary transfer file (CSV): 3 beneficiaries, total = net to pay; a batch is recorded, nothing posted', async () => {
    const res = await app.inject({
      method: 'POST', url: `/v1/payroll/runs/${runId}/transfer-file`, headers: bearer(tok('rh')),
      payload: { format: 'csv', bankAccountId: bankId, executionDate: today,
        csv: { separator: ';', dateFormat: 'YYYY-MM-DD', amountFormat: 'centimes', includeHeader: true, columns: ['payslip_number', 'employee_name', 'rib', 'amount'] } },
    });
    expect(res.statusCode, res.body).toBe(200);
    const total = slips.reduce((a, s) => a + s.netToPayCentimes, 0);
    const lines = res.body.split(/\r?\n/).filter(Boolean);
    expect(lines).toHaveLength(4);
    for (const s of slips) expect(res.body).toContain(s.number);
    for (const rib of [RIB_MONTHLY, RIB_GERANT_IN, RIB_GERANT_OUT]) expect(res.body).toContain(rib);
    const batches = await data<{ beneficiaryCount: number; totalCentimes: number; format: string }[]>('payroll.transfer_batches_list', tok('rh'), { runId });
    expect(batches.map((b) => [b.format, b.beneficiaryCount, b.totalCentimes])).toEqual([['csv', 3, total]]);
    expect((await ledgerStep()).entries).toEqual([]);
  });

  it('step 9: a second export of the same run is refused: 409 transfer_exists with the last batch total', async () => {
    const res = await app.inject({
      method: 'POST', url: `/v1/payroll/runs/${runId}/transfer-file`, headers: bearer(tok('rh')),
      payload: { format: 'csv', bankAccountId: bankId, executionDate: today },
    });
    expect(res.statusCode).toBe(409);
    const body = res.json() as { code: string; lastBatchDate?: string; lastBatchTotalCentimes?: number };
    expect(body.code).toBe('transfer_exists');
    expect(body.lastBatchTotalCentimes).toBe(slips.reduce((a, s) => a + s.netToPayCentimes, 0));
    expect(await data<unknown[]>('payroll.transfer_batches_list', tok('rh'), { runId })).toHaveLength(1);
    expect((await ledgerStep()).entries).toEqual([]);
  });

  it('step 9a: confirming a reissue without a new PIN leaves the transfer batch unchanged', async () => {
    const res = await app.inject({
      method: 'POST', url: `/v1/payroll/runs/${runId}/transfer-file`, headers: bearer(tok('rh')),
      payload: { format: 'csv', bankAccountId: bankId, executionDate: today, confirmReissue: true },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ code: 'pin_required' });
    expect(res.headers['content-disposition']).toBeUndefined();
    expect(await data<unknown[]>('payroll.transfer_batches_list', tok('rh'), { runId })).toHaveLength(1);
    expect((await ledgerStep()).entries).toEqual([]);
  });

  it('step 10: a wage payment beyond what is due is blocked (400 over_allocated); nothing paid, nothing posted', async () => {
    const owner = tok('owner');
    const summary = await data<{ totals: { wages: { dueCentimes: number; paidCentimes: number; remainingCentimes: number } } }>('payroll.run_payments_list', owner, { runId });
    const total = slips.reduce((a, s) => a + s.netToPayCentimes, 0);
    expect(summary.totals.wages).toEqual({ dueCentimes: total, paidCentimes: 0, remainingCentimes: total });
    const over = await op('payroll.run_pay', owner, {
      clientEventId: randomUUID(), runId, kind: 'wages', method: 'virement', paidOn: today, amountCentimes: total + 1,
      bankAccountId: bankId, cashRegisterId: null, reference: 'VIR-TROP', note: null,
    });
    // over_* codes are business-rule refusals answered 400 by design (api/src/errors.ts:169).
    expect(over).toMatchObject({ status: 400, body: { code: 'over_allocated' } });
    expect((await data<{ payments: unknown[] }>('payroll.run_payments_list', owner, { runId })).payments).toEqual([]);
    expect((await ledgerStep()).entries).toEqual([]);
  });

  it('step 10a: an expired PIN blocks wage payment before allocation checks', async () => {
    const owner = tokUser(C.co.userIds.owner, false, 61);
    const total = slips.reduce((a, s) => a + s.netToPayCentimes, 0);
    const over = await op('payroll.run_pay', owner, {
      clientEventId: randomUUID(), runId, kind: 'wages', method: 'virement', paidOn: today, amountCentimes: total + 1,
      bankAccountId: bankId, cashRegisterId: null, reference: null, note: null,
    });
    expect(over).toEqual({ status: 401, body: { code: 'pin_required' } });
    expect((await data<{ payments: unknown[] }>('payroll.run_payments_list', owner, { runId })).payments).toEqual([]);
    expect((await ledgerStep()).entries).toEqual([]);
  });

  // P1-12 (fixed by 1171): the wages in the exported, not voided bank file go through the bank only; a cash payment for
  // the people in it is refused (409 wages_in_transfer_file) until the owner voids the file.
  it('step 11: after the transfer file was exported, a cash wage payment is refused (no double pay)', async () => {
    const owner = tok('owner');
    const cash = await op('payroll.run_pay', owner, {
      clientEventId: randomUUID(), runId, kind: 'wages', method: 'especes', paidOn: today, amountCentimes: 100_000,
      bankAccountId: null, cashRegisterId: registerId, reference: null, note: 'Paie en espèces après export',
    });
    const after = await data<{ totals: { wages: { paidCentimes: number } }; payments: unknown[] }>('payroll.run_payments_list', owner, { runId });
    const step = await ledgerStep(); // whatever happened stays balanced
    expect({ status: cash.status, paid: after.totals.wages.paidCentimes, payments: after.payments.length, entries: step.entries.length })
      .toEqual({ status: 409, paid: 0, payments: 0, entries: 0 });
  });

  it('step 12: payroll ledger at the end: the run entry exact, every entry balanced, trial balance 0', async () => {
    ledgerMark = 0;
    const all = await ledgerStep(); // re-checks every entry of the company
    expect(all.entries.length).toBeGreaterThan(0);
    const run = await admin<{ code: string; dr: string; cr: string }>(
      `SELECT a.code, sum(l.debit_centimes)::text AS dr, sum(l.credit_centimes)::text AS cr
         FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
        WHERE l.entry_id = (SELECT ledger_entry_id FROM pay_runs WHERE id = $1) GROUP BY a.code ORDER BY a.code`, [runId]);
    const total = slips.reduce((a, s) => a + s.netToPayCentimes, 0);
    const employer = slips.reduce((a, s) => a + s.employerTotalCentimes, 0);
    expect(run.map((r) => [r.code, Number(r.dr), Number(r.cr)])).toEqual([
      ['4432', 0, total],
      ['4441', 0, 2 * (22_400 + 11_300) + employer],
      ['61711', BASE, 0],
      ['61715', 2 * BASE, 0],
      ['61741', employer, 0],
    ]);
  });
});
