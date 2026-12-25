// 0728-0730 (W3-A5, GA-01 phase 2): API + export tests for the controlled TTC -> HT switch,
// stored justification report, /v1/export/list on switch lines (dry run & stored), and project
// markers / "Passage en hors taxe" cost line through projects.list, projects.get, projects.cost_lines.
import { randomUUID } from 'node:crypto';
import { readSheet } from 'read-excel-file/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedPartners, type Role, type SeededCatalog, type SeededCompany, type SeededPartners } from '../../db/src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { seedInvoicing } from '../../db/test/fixtures/invoicing.js';
import { makePasswordHasher } from '../src/auth/password.js';
import { catalog, copyBusinessRows, deleteBusinessRows, deletionTables, prepareCopy, withoutBusinessTriggers } from '../src/cli/company-copy-data.js';
import { copyTables } from '../src/cli/company-copy-policy.js';
import { runIssueCredentials } from '../src/cli/issue-credentials.js';
import type { DbPool } from '../src/db.js';
import { newDataKey, wrapKey } from '../src/files/crypto.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { useSeedCostBasis as useSeedBasisForSwitch } from '../../db/src/seed.js';

// The TTC -> HT switch needs an outside-VAT (ttc) company to start from; seeds are ht since S4 (#85).
useSeedBasisForSwitch('ttc');

let t: TestDb;
let A: SeededCompany;
let L: SeededCompany;
let catA: SeededCatalog;
let pA: SeededPartners;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let pClosed = '';
let pOpen = '';
let today = '';

const now = () => new Date();
const ctx = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId });

async function postOp(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}

async function postExport(token: string, payload: object) {
  return app.inject({ method: 'POST', url: '/v1/export/list', headers: bearer(token), payload });
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Switch API A');
  L = await seedCompany(t, 'Switch API Ledger');
  catA = await seedCatalog(t, A.companyId);
  pA = await seedPartners(t, A);
  today = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;

  await t.asAdmin(async (q) => {
    for (const [bp, name] of [
      [2000, 'TVA 20 %'],
      [1000, 'TVA 10 %'],
      [0, 'Exonéré'],
    ] as const) {
      await q(`INSERT INTO vat_rates (company_id, rate_bp, label, active) VALUES ($1, $2, $3, true) ON CONFLICT DO NOTHING`, [A.companyId, bp, name]);
    }
    // Company L has ledger ever activated (paused)
    await q(
      `INSERT INTO ledger_activations (company_id, books_start, recovers_vat, result, by) VALUES ($1, '2026-01-01', true, '{}'::jsonb, $2)`,
      [L.companyId, L.userIds.owner],
    );
  });

  // Mixed stock on A: 100 WOOD @ 120000 TTC (20000 VAT, 20%) + 50 WOOD @ 50000 TTC (0 VAT, exempt), issue 90 -> 60 on hand
  const postMove = (item: string, type: string, qty: number, value: number | null, vat: number, projectId: string | null, at: string) =>
    t.asUser(ctx(A, 'office'), (q) =>
      q(
        `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, $3::app.movement_type, $4::numeric, $5::bigint, 'test', NULL, $6::uuid, $7::timestamptz, $8::bigint)`,
        [item, catA.warehouse, type, qty, value, projectId, at, vat],
      ),
    );
  await postMove(catA.wood, 'receipt', 100, 120000, 20000, null, `${today}T08:00:00Z`);
  await postMove(catA.wood, 'receipt', 50, 50000, 0, null, `${today}T09:00:00Z`);
  await postMove(catA.wood, 'issue_production', 90, null, 0, null, `${today}T09:30:00Z`);
  // 20 SCREW @ 22000 TTC (2000 VAT, 10%)
  await postMove(catA.screw, 'receipt', 20, 22000, 2000, null, `${today}T08:30:00Z`);

  // Extra items for Blocker 3 + round-2 fix #2 coverage:
  // EST-1 has a 20% purchase rate (sent PO) -> estimated; UNC-1 has ONLY a sale VAT rate (no purchase history) -> uncovered.
  const [estItem] = await t.asAdmin((q) =>
    q<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'EST-1', 'Stock estimé', 'test/e.jpg', $2) RETURNING id::text AS id`,
      [A.companyId, catA.piece],
    ),
  );
  const [uncItem] = await t.asAdmin((q) =>
    q<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'UNC-1', 'Stock sans taux', 'test/u.jpg', $2) RETURNING id::text AS id`,
      [A.companyId, catA.piece],
    ),
  );
  const estPo = (
    await t.asUser(ctx(A, 'admin'), (q) =>
      q<{ id: string }>('SELECT app.create_purchase_order($1, $2::jsonb)::text AS id', [
        pA.supplier,
        JSON.stringify([{ item_id: estItem!.id, unit_id: catA.piece, qty: 1, line_total_centimes: 12000, vat_centimes: 2000 }]),
      ]),
    )
  )[0]!.id;
  await t.asUser(ctx(A, 'admin'), (q) => q('SELECT app.send_purchase_order($1)', [estPo]));
  await t.asUser(ctx(A, 'owner'), (q) =>
    q('SELECT app.save_item($1::jsonb)', [JSON.stringify({ id: uncItem!.id, sale_price_centimes: 2000, sale_vat_rate_bp: 2000 })]),
  );
  await postMove(estItem!.id, 'opening', 10, 12000, 0, null, `${today}T08:40:00Z`);
  await postMove(uncItem!.id, 'opening', 5, 5000, 0, null, `${today}T08:45:00Z`);

  // One closed project and one open project before the switch (pOpen has BOTH materials + non-stock bill -> split lines)
  pClosed = (await t.asUser(ctx(A, 'office'), (q) => q<{ id: string }>(`SELECT app.create_project('Chantier Clos', 'test/p1.jpg')::text AS id`)))[0]!.id;
  await t.asUser(ctx(A, 'office'), (q) => q('SELECT app.accept_project($1, 50000, 8000)', [pClosed]));
  await t.asUser(ctx(A, 'owner'), (q) => q('SELECT app.close_project($1)', [pClosed]));

  pOpen = (await t.asUser(ctx(A, 'office'), (q) => q<{ id: string }>(`SELECT app.create_project('Chantier Ouvert', 'test/p2.jpg')::text AS id`)))[0]!.id;
  await t.asUser(ctx(A, 'office'), (q) => q('SELECT app.accept_project($1, 50000, 8000)', [pOpen]));
  await postMove(catA.screw, 'issue_production', 5, null, 0, pOpen, `${today}T09:45:00Z`);
  const billId = (
    await t.asUser(ctx(A, 'admin'), (q) =>
      q<{ id: string }>(
        `SELECT app.propose_supplier_invoice($1, 'test/b.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice'::app.payable_kind)::text AS id`,
        [
          randomUUID(),
          JSON.stringify({ supplier_id: pA.supplier, supplier_ref: 'F-API-1', invoice_date: today, total_centimes: 12000, vat_centimes: 2000 }),
          JSON.stringify([{ description: 'Transport', line_total_centimes: 12000, vat_centimes: 2000, project_id: pOpen }]),
        ],
      ),
    )
  )[0]!.id;
  await t.asUser(ctx(A, 'admin'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [billId]));

  pool = poolFor(t, 4);
  const sessions = fakeSessions({
    owner: { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId, pinVerifiedAt: now() },
    stale: { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId, pinVerifiedAt: null },
    admin: { userId: A.userIds.admin, companyId: A.companyId, deviceId: A.deviceId, pinVerifiedAt: now() },
    office: { userId: A.userIds.office, companyId: A.companyId, deviceId: A.deviceId, pinVerifiedAt: now() },
    ledgerOwner: { userId: L.userIds.owner, companyId: L.companyId, deviceId: L.deviceId, pinVerifiedAt: now() },
  });
  app = buildServer({ db: pool, config: testConfig({ logLevel: 'silent' }), sessions: mirrorSessions(sessions) });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('0728-0730 API: TTC -> HT switch, report, export, and project markers', () => {
  it('preview is owner-only, dry-run exports CSV/XLSX, and switch_get is null before switching', async () => {
    expect(await postOp('company.cost_basis_switch_preview', 'admin', { vatRecovered: 'yes' })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await postOp('company.cost_basis_switch_get', 'office')).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await postOp('company.cost_basis_switch_get', 'owner')).toEqual({ status: 200, body: { data: null } });

    const pre = await postOp('company.cost_basis_switch_preview', 'owner', { vatRecovered: 'no' });
    expect(pre.status).toBe(200);
    // SCREW had 20 @ 22000 (vat 2000), issued 5 to pOpen -> 15 on hand (vat 1500); WOOD vat 2000; EST-1 estimated vat 2000; UNC-1 uncovered 5000.
    // Total stock delta = -(2000 + 1500 + 2000) = -5500; pOpen delta = -(500 materials + 2000 bill) = -2500.
    expect(pre.body.data).toMatchObject({
      dryRun: true,
      switchId: null,
      vatAlreadyRecovered: 'no',
      needsAccountantVatStamp: true,
      itemsRevalued: 3,
      deltaCentimes: -5500,
      estimatedValueCentimes: 12000,
      estimatedVatCentimes: 2000,
      estimatedLineCount: 1,
      uncoveredItemsCount: 1,
      uncoveredValueCentimes: 5000,
      projectsRestated: 1,
      projectDeltaCentimes: -2500,
    });

    // Dry-run export via /v1/export/list includes Réel, Estimé, and Non couvert
    const csvRes = await postExport('owner', {
      op: 'company.cost_basis_switch_lines',
      format: 'csv',
      lang: 'fr',
      query: { dryRun: true, vatRecovered: 'no' },
    });
    expect(csvRes.statusCode, csvRes.body.slice(0, 200)).toBe(200);
    const csvLines = csvRes.body.trimEnd().split('\r\n');
    expect(csvLines).toHaveLength(6); // header + 5 lines (wood x2, screw, est, unc)
    expect(csvLines[0]).toContain('TVA retirée');
    expect(csvRes.body).toContain('Estimé');
    expect(csvRes.body).toContain('Non couvert');

    // Ledger-live company refused with 409 ledger_live_basis
    expect(await postOp('company.cost_basis_switch_preview', 'ledgerOwner', { vatRecovered: 'yes' })).toEqual({
      status: 409,
      body: { code: 'ledger_live_basis' },
    });
    expect(await postOp('company.switch_cost_basis', 'ledgerOwner', { clientEventId: randomUUID(), vatRecovered: 'yes' })).toEqual({
      status: 409,
      body: { code: 'ledger_live_basis' },
    });
  });

  it('switch_cost_basis requires owner + PIN, is replay-safe, stores report + XLSX export, and updates project markers / cost lines', async () => {
    const ev = randomUUID();
    expect(await postOp('company.switch_cost_basis', 'stale', { clientEventId: ev, vatRecovered: 'no' })).toEqual({
      status: 401,
      body: { code: 'pin_required' },
    });
    expect(await postOp('company.switch_cost_basis', 'admin', { clientEventId: ev, vatRecovered: 'no' })).toEqual({
      status: 403,
      body: { code: 'forbidden_role' },
    });

    const sw = await postOp('company.switch_cost_basis', 'owner', { clientEventId: ev, vatRecovered: 'no' });
    expect(sw.status).toBe(200);
    const switchId = (sw.body.data as { id: string }).id;
    // Replay returns same id; different answer -> 400 invalid_event; new event -> 409 already_decided
    expect(await postOp('company.switch_cost_basis', 'owner', { clientEventId: ev, vatRecovered: 'no' })).toEqual({
      status: 200,
      body: { data: { id: switchId } },
    });
    expect(await postOp('company.switch_cost_basis', 'owner', { clientEventId: ev, vatRecovered: 'yes' })).toEqual({
      status: 400,
      body: { code: 'invalid_event' },
    });
    expect(await postOp('company.switch_cost_basis', 'owner', { clientEventId: randomUUID(), vatRecovered: 'no' })).toEqual({
      status: 409,
      body: { code: 'already_decided' },
    });

    // me.company now shows ht; switch_get returns stored report with accountant stamp flag
    const co = await postOp('me.company', 'owner');
    expect(co.status).toBe(200);
    expect((co.body.data as { costBasis: string }).costBasis).toBe('ht');

    const stored = await postOp('company.cost_basis_switch_get', 'owner');
    expect(stored.status).toBe(200);
    expect(stored.body.data).toMatchObject({
      dryRun: false,
      switchId,
      vatAlreadyRecovered: 'no',
      needsAccountantVatStamp: true,
      deltaCentimes: -5500,
      estimatedValueCentimes: 12000,
      estimatedVatCentimes: 2000,
      uncoveredItemsCount: 1,
      uncoveredValueCentimes: 5000,
      projectsRestated: 1,
      projectDeltaCentimes: -2500,
    });

    // Export stored lines as XLSX (AR) — verifies تقديري & غير مشمول labels too
    const xlsxRes = await postExport('owner', {
      op: 'company.cost_basis_switch_lines',
      format: 'xlsx',
      lang: 'ar',
      query: {},
    });
    expect(xlsxRes.statusCode).toBe(200);
    const sheet = await readSheet(xlsxRes.rawPayload);
    expect(sheet.length).toBeGreaterThanOrEqual(6);
    const flatCells = sheet.flat().map((c) => String(c ?? ''));
    expect(flatCells).toContain('تقديري');
    expect(flatCells).toContain('غير مشمول');

    // Create a post-switch project
    const pAfter = (await t.asUser(ctx(A, 'office'), (q) => q<{ id: string }>(`SELECT app.create_project('Chantier Après', 'test/p3.jpg')::text AS id`)))[0]!.id;

    // projects.list & projects.get return exact markers
    const listRes = await postOp('projects.list', 'owner', {});
    expect(listRes.status).toBe(200);
    const rows = (listRes.body.data as { rows: { id: string; costBasisMarker: string | null; costBasisSwitchDate: string | null }[] }).rows;
    const byId = new Map(rows.map((r) => [r.id, { m: r.costBasisMarker, d: r.costBasisSwitchDate }]));
    expect(byId.get(pClosed)).toEqual({ m: 'ttc_before_switch', d: today });
    expect(byId.get(pOpen)).toEqual({ m: 'restated_at_switch', d: today });
    expect(byId.get(pAfter)).toEqual({ m: null, d: null });

    const getOpen = await postOp('projects.get', 'owner', { projectId: pOpen });
    expect(getOpen.status).toBe(200);
    expect(getOpen.body.data).toMatchObject({ costBasisMarker: 'restated_at_switch', costBasisSwitchDate: today });

    // projects.cost_lines splits 'cost_basis_switch' into kind 'materials' (-500) and kind 'other' (-2000), matching otherByKind
    const linesRes = await postOp('projects.cost_lines', 'owner', { projectId: pOpen });
    expect(linesRes.status).toBe(200);
    expect(linesRes.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: 'cost_basis_switch', kind: 'materials', label: 'Passage en hors taxe', amountCentimes: -500 }),
        expect.objectContaining({ source: 'cost_basis_switch', kind: 'other', label: 'Passage en hors taxe', amountCentimes: -2000 }),
      ]),
    );
    const sheetRes = await postOp('projects.sheet', 'owner', { projectId: pOpen });
    expect(sheetRes.status).toBe(200);
    expect(sheetRes.body.data).toMatchObject({
      actual: {
        materialsCentimes: 5000,
        otherCentimes: 10000,
        otherByKind: { other: 10000 },
      },
    });

    // Export projects.list includes the bilingual costBasis column
    const projCsv = await postExport('owner', {
      op: 'projects.list',
      format: 'csv',
      lang: 'fr',
      query: {},
      columns: ['name', 'costBasis'],
    });
    expect(projCsv.statusCode, projCsv.body.slice(0, 200)).toBe(200);
    expect(projCsv.body).toContain('Valorisé TTC (avant le ');
    expect(projCsv.body).toContain('Passé en hors taxe le ');
  });

  it('company copy classifies and clones all three switch tables with remapped last_movement_seq (Blocker 1)', async () => {
    const tables = await catalog(t.db);
    expect(copyTables).toContain('cost_basis_switches');
    expect(copyTables).toContain('cost_basis_switch_lines');
    expect(copyTables).toContain('cost_basis_switch_project_adjustments');

    const target = randomUUID();
    await t.db.exec('BEGIN');
    try {
      await prepareCopy(t.db, A.companyId, target);
      const keyId = randomUUID();
      const wrapped = wrapKey({ id: 'test', key: newDataKey() }, target, keyId, newDataKey());
      await t.db.query('INSERT INTO copy_key(id,wrapped) VALUES ($1,$2)', [keyId, wrapped]);
      const written = ['companies', ...copyTables, 'ai_budgets', 'mail_settings', 'company_file_keys', 'face_placeholders'];
      const copied = await withoutBusinessTriggers(t.db, written, () =>
        copyBusinessRows(t.db, tables, A.companyId, target, 'Switch API Copy (copie test)'),
      );
      expect(copied.rows['cost_basis_switches']).toBe(1);
      expect(copied.rows['cost_basis_switch_lines']).toBe(5);
      expect(copied.rows['cost_basis_switch_project_adjustments']).toBe(1);

      const [check] = await t.db.query<{
        pre_basis: string;
        reval_basis: string;
        remapped: boolean;
        actor_ok: boolean;
      }>(
        `SELECT app._cost_basis_at_movement($1, m_rc.seq, m_rc.created_at)::text AS pre_basis,
                app._cost_basis_at_movement($1, m_rv.seq, m_rv.created_at)::text AS reval_basis,
                sw.id <> orig.id AS remapped,
                EXISTS (SELECT 1 FROM app.company_record_actors a WHERE a.company_id = sw.company_id AND a.user_id = sw.switched_by) AS actor_ok
           FROM public.cost_basis_switches sw
           CROSS JOIN public.cost_basis_switches orig
           JOIN public.stock_movements m_rc ON m_rc.company_id = sw.company_id AND m_rc.movement_type = 'receipt'
           JOIN public.stock_movements m_rv ON m_rv.company_id = sw.company_id AND m_rv.movement_type = 'revaluation'
          WHERE sw.company_id = $1 AND orig.company_id = $2
          LIMIT 1`,
        [target, A.companyId],
      );
      expect(check).toEqual({ pre_basis: 'ttc', reval_basis: 'ht', remapped: true, actor_ok: true });

      const del = deletionTables(tables);
      await withoutBusinessTriggers(t.db, ['companies', ...del], () => deleteBusinessRows(t.db, del, target));
      expect(await t.db.query('SELECT 1 FROM public.companies WHERE id = $1', [target])).toEqual([]);
    } finally {
      await t.db.exec('ROLLBACK');
    }

    // End-to-end mirror of clone-company.test.ts (minus POSIX directory fsync):
    // clone a switched company, provision a test owner, and confirm a supplier bill on a pre-switch receipt -> 0 diff (no double VAT subtraction)
    const switched = await seedInvoicing(t, 'Synthetic switched SQL');
    const sid = switched.co.companyId;
    const rc = (
      await t.asUser(switched.as('admin'), (q) =>
        q<{ id: string }>(`SELECT app.draft_receipt($1, $2, 'test/r.jpg', NULL, $3::jsonb, NULL)::text AS id`, [
          randomUUID(),
          switched.p.supplier,
          JSON.stringify([{ item_id: switched.cat.wood, unit_id: switched.cat.piece, qty: 10 }]),
        ]),
      )
    )[0]!.id;
    await t.asUser(switched.as('admin'), (q) =>
      q(`SELECT app.update_receipt_draft($1, $2::jsonb, $3::jsonb)`, [
        rc,
        JSON.stringify({ receipt_date: today }),
        JSON.stringify([{ item_id: switched.cat.wood, unit_id: switched.cat.piece, qty: 10, line_total_centimes: 12000, vat_centimes: 2000 }]),
      ]),
    );
    await t.asUser(switched.as('admin'), (q) => q('SELECT app.post_receipt($1)', [rc]));
    const proj = (
      await t.asUser(switched.as('office'), (q) => q<{ id: string }>(`SELECT app.create_project('Chantier switch', 'test/p.jpg')::text AS id`))
    )[0]!.id;
    await t.asUser(switched.as('office'), (q) => q('SELECT app.accept_project($1, 20000, 3000)', [proj]));
    await t.asUser(switched.as('office'), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'issue_production', 2, NULL, 'test', NULL, $3::uuid)`, [
        switched.cat.wood,
        switched.cat.warehouse,
        proj,
      ]),
    );
    await t.asUser(switched.as('owner'), (q) => q(`SELECT app.switch_cost_basis_to_ht_once($1::uuid, 'yes')`, [randomUUID()]));

    const cid = randomUUID();
    await t.db.exec('BEGIN');
    try {
      await prepareCopy(t.db, sid, cid);
      const keyId = randomUUID();
      const wrapped = wrapKey({ id: 'test', key: newDataKey() }, cid, keyId, newDataKey());
      await t.db.query('INSERT INTO copy_key(id,wrapped) VALUES ($1,$2)', [keyId, wrapped]);
      const written = ['companies', ...copyTables, 'ai_budgets', 'mail_settings', 'company_file_keys', 'face_placeholders'];
      const copied = await withoutBusinessTriggers(t.db, written, async () => {
        const res = await copyBusinessRows(t.db, tables, sid, cid, 'Synthetic switched SQL (copie test)');
        await t.db.query('SELECT app._vat_2026_test_company_rates($1)', [cid]);
        return res;
      });
      expect(copied.rows['cost_basis_switches']).toBe(1);
      expect(copied.rows['cost_basis_switch_lines']).toBe(1);
      expect(copied.rows['cost_basis_switch_project_adjustments']).toBe(1);
      await t.db.exec('COMMIT');
    } catch (e) {
      await t.db.exec('ROLLBACK');
      throw e;
    }

    try {
      const cli = {
        openDb: async () => ({ ...t.db, close: async () => {} }),
        hasher: async () => makePasswordHasher(testConfig().pinPepper),
        appUrl: 'https://fixture.example',
        out: () => undefined,
      };
      expect(await runIssueCredentials(['--company', cid, '--new-test-owner', 'Switch tester', '--confirm'], cli)).toBe(0);
      const [cloneOwnerRow] = await t.db.query<{ user_id: string }>('SELECT user_id FROM memberships WHERE company_id=$1', [cid]);
      const [cloneRl] = await t.db.query<{ id: string; item_id: string; unit_id: string; supplier_id: string }>(
        `SELECT rl.id::text, rl.item_id::text, rl.unit_id::text, r.supplier_id::text
           FROM receipt_lines rl JOIN receipts r ON r.id = rl.receipt_id
          WHERE rl.company_id = $1 LIMIT 1`,
        [cid],
      );
      const cloneCtx: UserCtx = { companyId: cid, userId: cloneOwnerRow!.user_id };
      const billId = (
        await t.asUser(cloneCtx, (q) =>
          q<{ id: string }>(
            `SELECT app.propose_supplier_invoice($1, 'test/b.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice'::app.payable_kind)::text AS id`,
            [
              randomUUID(),
              JSON.stringify({ supplier_id: cloneRl!.supplier_id, supplier_ref: 'F-CLONE-1', invoice_date: today, total_centimes: 12000, vat_centimes: 2000 }),
              JSON.stringify([{ item_id: cloneRl!.item_id, unit_id: cloneRl!.unit_id, qty: 10, line_total_centimes: 12000, vat_centimes: 2000, receipt_line_id: cloneRl!.id }]),
            ],
          ),
        )
      )[0]!.id;
      await t.asUser(cloneCtx, (q) => q('SELECT app.confirm_supplier_invoice($1)', [billId]));
      const [diff] = await t.db.query<{ diff: string }>('SELECT price_diff_centimes::text AS diff FROM supplier_invoice_lines WHERE supplier_invoice_id = $1', [billId]);
      expect(diff!.diff).toBe('0');
      const [cloneVal] = await t.db.query<{ v: string }>('SELECT total_value_centimes::text AS v FROM item_costs WHERE company_id = $1 AND item_id = $2', [cid, cloneRl!.item_id]);
      expect(cloneVal!.v).toBe('8000');
      const rep = await t.asUser(cloneCtx, (q) => q<{ r: { deltaCentimes: number } }>('SELECT app.cost_basis_switch_latest() AS r'));
      expect(rep[0]!.r.deltaCentimes).toBe(-1600);
    } finally {
      await t.db.exec('BEGIN');
      try {
        const del = deletionTables(tables);
        await withoutBusinessTriggers(t.db, ['companies', ...del], () => deleteBusinessRows(t.db, del, cid));
        await t.db.exec('COMMIT');
      } catch (e) {
        await t.db.exec('ROLLBACK');
        throw e;
      }
    }
  });
});
