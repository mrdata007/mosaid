// Release-bar API flow tests: BUILDING SITES, POINTAGE, MARCHÉS & SERVICES TIMESHEETS
// Covers the monthly attendance privacy regression (#94) and open workflow issues:
//   - #109 [S3]: attendance.list must reflect corrected present/halfDay/headCount after attendance.day_correct
//   - #94  [S1]: attendance.month / without_cnss must enforce site privacy wall and hide CIN/CNSS without employees.view
//   - #103 [S2]: contracts.dossier must keep released retenue de garantie in outstandingCentimes until paid
//   - #113 [S2]: construction pack off (pack_off) must block chatter/drive on public_contract and decompte
//   - #112 [S2]: timesheets.list must not leak hidden chantier timesheets to built-in production role
// Synthetic Moroccan test values only.
import { randomUUID } from 'node:crypto';
import { isConstructionPackCall } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedContractsCo, type ContractsCo } from '../../db/test/fixtures/contracts.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let C: ContractsCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let today = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_conn, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (role: Role): string => {
  const k = `${C.co.companyId}.${role}`;
  contexts.set(k, { userId: C.co.userIds[role], companyId: C.co.companyId, deviceId: C.co.deviceId, isShop: false });
  return k;
};
const tokUser = (userId: string): string => {
  const k = `${C.co.companyId}.u.${userId}`;
  contexts.set(k, { userId, companyId: C.co.companyId, deviceId: C.co.deviceId, isShop: false });
  return k;
};

async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

beforeAll(async () => {
  t = await createTestDb();
  C = await seedContractsCo(t, 'BTP Atlas Chantiers (test construction)');
  today = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('release-building-sites: attendance, contracts and timesheets', () => {
  // GitHub #109 [S3]: attendance.list shows stale present, halfDay, and headCount counts after attendance.day_correct
  describe('issue #109', () => {
    let observed: { present: number | undefined; halfDay: number | undefined; headCount: number | undefined };

    beforeAll(async () => {
      const owner = tok('owner');
      const empId = (
        await t.asUser(C.as('owner'), (q) =>
          q<{ id: string }>(`SELECT app.save_employee($1::jsonb)::text AS id`, [
            JSON.stringify({
              display_name: 'Ouvrier Correction',
              face_photo_path: `file:${randomUUID()}`,
              worker_kind: 'journalier',
              pay_basis: 'jour',
              day_rate_centimes: 15000,
            }),
          ]),
        )
      )[0]!.id;

      const { id: siteId } = await data<{ id: string }>('chantiers.create', owner, {
        clientEventId: randomUUID(),
        name: 'Chantier Correction 109',
        lots: [],
      });
      const { id: sheetId } = await data<{ id: string }>('attendance.sheet_save', owner, {
        clientEventId: randomUUID(),
        projectId: siteId,
        workDate: today,
        days: [{ employeeId: empId, state: 'present' }],
      });
      await data('attendance.sheet_sign', owner, { clientEventId: randomUUID(), sheetId });
      await data('attendance.sheet_validate', owner, { sheetId });

      const view = await data<{ days: { id: string }[] }>('attendance.sheet_get', owner, { projectId: siteId, workDate: today });
      const dayId = view.days[0]!.id;
      await data('attendance.day_correct', owner, {
        clientEventId: randomUUID(),
        dayId,
        state: 'absent',
        reason: 'Erreur pointage',
      });

      const corrected = await data<{ days: { employeeId: string; entry: string; state: string }[] }>('attendance.sheet_get', owner, {
        projectId: siteId,
        workDate: today,
      });
      expect(corrected.days).toContainEqual(expect.objectContaining({ employeeId: empId, entry: 'correction', state: 'absent' }));
      const listed = await data<{ id: string; present: number; halfDay: number; headCount: number }[]>('attendance.list', owner, { projectId: siteId });
      const row = listed.find((s) => s.id === sheetId);
      expect(row).toBeDefined();
      observed = { present: row?.present, halfDay: row?.halfDay, headCount: row?.headCount };
      expect([
        { present: 1, halfDay: 0, headCount: 1 },
        { present: 0, halfDay: 0, headCount: 0 },
      ]).toContainEqual(observed);
    });

    it('#109: attendance.list updates present and headCount after attendance.day_correct marks a worker absent', () => {
      expect(observed).toEqual({ present: 0, halfDay: 0, headCount: 0 });
    });

    it('#109: attendance.list tracks draft null headCount, present -> demi -> absent -> present chained corrections, and pure reversal', async () => {
      const owner = tok('owner');
      const empId = (
        await t.asUser(C.as('owner'), (q) =>
          q<{ id: string }>(`SELECT app.save_employee($1::jsonb)::text AS id`, [
            JSON.stringify({
              display_name: 'Ouvrier Transitions 109',
              face_photo_path: `file:${randomUUID()}`,
              worker_kind: 'journalier',
              pay_basis: 'jour',
              day_rate_centimes: 16000,
            }),
          ]),
        )
      )[0]!.id;

      const { id: siteId } = await data<{ id: string }>('chantiers.create', owner, {
        clientEventId: randomUUID(),
        name: 'Chantier Transitions 109',
        lots: [],
      });
      const { id: sheetId } = await data<{ id: string }>('attendance.sheet_save', owner, {
        clientEventId: randomUUID(),
        projectId: siteId,
        workDate: today,
        days: [{ employeeId: empId, state: 'present' }],
      });

      const listOne = async () => {
        const rows = await data<{ id: string; present: number; halfDay: number; headCount: number | null }[]>('attendance.list', owner, { projectId: siteId });
        const row = rows.find((s) => s.id === sheetId);
        expect(row).toBeDefined();
        return { present: row!.present, halfDay: row!.halfDay, headCount: row!.headCount };
      };
      const latestLiveDayId = async () => {
        const view = await data<{ days: { id: string; entry: string; reversed: boolean }[] }>('attendance.sheet_get', owner, { projectId: siteId, workDate: today });
        const live = view.days.find((d) => d.entry !== 'reversal' && !d.reversed);
        expect(live).toBeDefined();
        return live!.id;
      };

      // Unsigned draft keeps headCount null while showing draft present/halfDay counts
      expect(await listOne()).toEqual({ present: 1, halfDay: 0, headCount: null });

      await data('attendance.sheet_sign', owner, { clientEventId: randomUUID(), sheetId });
      await data('attendance.sheet_validate', owner, { sheetId });
      expect(await listOne()).toEqual({ present: 1, halfDay: 0, headCount: 1 });

      // present -> demi
      await data('attendance.day_correct', owner, { clientEventId: randomUUID(), dayId: await latestLiveDayId(), state: 'demi', reason: 'Demi-journée' });
      expect(await listOne()).toEqual({ present: 0, halfDay: 1, headCount: 1 });

      // chained correction: demi -> absent
      await data('attendance.day_correct', owner, { clientEventId: randomUUID(), dayId: await latestLiveDayId(), state: 'absent', reason: 'Absent finalement' });
      expect(await listOne()).toEqual({ present: 0, halfDay: 0, headCount: 0 });

      // chained correction: absent -> present
      await data('attendance.day_correct', owner, { clientEventId: randomUUID(), dayId: await latestLiveDayId(), state: 'present', reason: 'Présence confirmée' });
      expect(await listOne()).toEqual({ present: 1, halfDay: 0, headCount: 1 });

      // pure reversal (state: null -> removed without replacement)
      await data('attendance.day_correct', owner, { clientEventId: randomUUID(), dayId: await latestLiveDayId(), state: null, reason: 'Annulation ligne' });
      expect(await listOne()).toEqual({ present: 0, halfDay: 0, headCount: 0 });
    });
  });

  // GitHub #94 [S1]: Pointage attendance.month / without_cnss / export bypass site privacy wall and leak CIN/CNSS without employees.view
  it('#94: attendance.month and without_cnss enforce site privacy wall and hide CIN/CNSS when caller lacks employees.view and sites.view_all', async () => {
    const owner = tok('owner');
    const { id: siteVisible } = await data<{ id: string }>('chantiers.create', owner, { clientEventId: randomUUID(), name: 'Chantier Visible 94', lots: [] });
    const { id: siteSecret } = await data<{ id: string }>('chantiers.create', owner, { clientEventId: randomUUID(), name: 'Chantier Secret 94', lots: [] });

    // Custom role with ONLY attendance.approve + attendance.draft (bypassing requires via direct test grant to mirror #94 or using site-scoped approver)
    const roleId = (await t.asAdmin((q) => q<{ id: string }>(`INSERT INTO company_roles (company_id, name) VALUES ($1, 'Pointage Scoped 94') RETURNING id::text AS id`, [C.co.companyId])))[0]!.id;
    await t.asAdmin((q) =>
      q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'attendance.approve'), ($1, $2, 'attendance.draft'), ($1, $2, 'sites.view')`, [
        C.co.companyId,
        roleId,
      ]),
    );
    const scopedUser = (
      await t.asAdmin(async (q) => {
        const u = await q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Pointeur Scoped 94') RETURNING id::text AS id`);
        await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [C.co.companyId, u[0]!.id, roleId]);
        return u[0]!.id;
      })
    );
    await data('chantiers.set_members', owner, { projectId: siteVisible, members: [{ userId: scopedUser, role: 'chef' }] });

    const empSecret = (
      await t.asUser(C.as('owner'), (q) =>
        q<{ id: string }>(`SELECT app.save_employee($1::jsonb)::text AS id`, [
          JSON.stringify({
            display_name: 'Ouvrier Secret 94',
            face_photo_path: `file:${randomUUID()}`,
            worker_kind: 'journalier',
            pay_basis: 'jour',
            day_rate_centimes: 14000,
            id_number: 'XY998877',
          }),
        ]),
      )
    )[0]!.id;

    const { id: secretSheet } = await data<{ id: string }>('attendance.sheet_save', owner, {
      clientEventId: randomUUID(),
      projectId: siteSecret,
      workDate: today,
      days: [{ employeeId: empSecret, state: 'present' }],
    });
    await data('attendance.sheet_sign', owner, { clientEventId: randomUUID(), sheetId: secretSheet });
    await data('attendance.sheet_validate', owner, { sheetId: secretSheet });

    const year = Number(today.slice(0, 4));
    const month = Number(today.slice(5, 7));
    const monthRows = await data<{ employeeId: string; idNumber: string | null }[]>('attendance.month', tokUser(scopedUser), { year, month });
    const withoutCnss = await data<{ employeeId: string; idNumber: string | null }[]>('attendance.without_cnss', tokUser(scopedUser), { year, month });

    // Caller is NOT a member of siteSecret and lacks employees.view: must NOT see empSecret or CIN XY998877
    expect(monthRows.find((r) => r.employeeId === empSecret)).toBeUndefined();
    expect(withoutCnss.find((r) => r.employeeId === empSecret)).toBeUndefined();
    expect(JSON.stringify(monthRows)).not.toContain('XY998877');
  });

  // GitHub #103 [S2]: contracts.dossier loses released retenue de garantie from both retenueHeldCentimes and outstandingCentimes
  describe('issue #103', () => {
    let observed: number;

    beforeAll(async () => {
      const owner = tok('owner');
      const checker = tok('checker');
      const { id: K } = await data<{ id: string }>('contracts.create', owner, {
        clientEventId: randomUUID(),
        number: 'M-RET-103',
        object: 'Lot retenue garantie',
        nature: 'travaux',
        clientKind: 'public',
        customerId: C.p.customer,
        approvalNotifiedOn: '2026-01-05',
        executionDays: 90,
        lines: [{ kind: 'prix', priceNo: '1', designation: 'Gros oeuvre', unit: 'm3', quantity: 100, unitPriceCentimes: 10000, vatRateBp: 2000 }],
      });
      const { checkId: tc } = await data<{ checkId: string }>('contracts.request_terms_check', owner, { contractId: K });
      await data('checks.decide', checker, { checkId: tc, approve: true });
      const priceLineId = (await data<{ id: string; kind: string }[]>('contract_lines.list', owner, { contractId: K })).find((l) => l.kind === 'prix')!.id;

      // Décompte 1: 100 units -> 1 000 000 HT, 200 000 VAT, 1 200 000 TTC, retenue 7% cap = 84 000, net = 1 116 000
      const { id: D1 } = await data<{ id: string }>('decomptes.create', owner, { clientEventId: randomUUID(), contractId: K, periodTo: '2026-02-28' });
      await data('decomptes.save', owner, { decompteId: D1, lines: [{ priceLineId, qtyCumOurs: 100 }] });
      await data('decomptes.propose', owner, { decompteId: D1 });
      await data('decomptes.record_approved', owner, { decompteId: D1, approvedOn: '2026-03-01', buyerNetCumCentimes: 1_116_000 });
      const { checkId: dc } = await data<{ checkId: string }>('decomptes.request_check', owner, { decompteId: D1 });
      await data('checks.decide', checker, { checkId: dc, approve: true });
      const { invoiceId } = await data<{ invoiceId: string }>('decomptes.create_invoice', owner, {
        clientEventId: randomUUID(),
        decompteId: D1,
        invoiceDate: '2026-03-05',
      });
      const { checkId: ic } = await data<{ checkId: string }>('invoices.request_check', owner, { invoiceId });
      await data('checks.decide', checker, { checkId: ic, approve: true });
      await data('invoices.post', owner, { invoiceId });

      // Customer pays the net (1 116 000); 84 000 remains held as retenue de garantie
      await data('payments.record', owner, {
        clientEventId: randomUUID(),
        customerId: C.p.customer,
        method: 'transfer',
        amountCentimes: 1_116_000,
        paidOn: '2026-03-10',
        allocations: [{ documentId: invoiceId, amountCentimes: 1_116_000 }],
      });

      // Release the retenue de garantie (84 000) -> now due and unpaid!
      const holdbackId = (await data<{ rows: { id: string }[] }>('holdbacks.list', owner, { contractId: K, state: 'open' })).rows[0]!.id;
      await data('contracts.holdback_release', owner, { clientEventId: randomUUID(), holdbackId, releasedOn: '2026-03-15' });

      const dossier = await data<{ blocked: { retenueHeldCentimes: number }; billing: { outstandingCentimes: number } }>('contracts.dossier', owner, {
        contractId: K,
      });
      expect(dossier.blocked.retenueHeldCentimes).toBe(0);
      observed = dossier.billing.outstandingCentimes;
      expect([0, 84_000]).toContain(observed);
    });

    it('#103: contracts.dossier keeps released retenue de garantie in billing.outstandingCentimes until paid', () => {
      expect(observed).toBe(84_000);
    });
  });

  // GitHub #113: the HTTP input schema denies these record types before the pack classifier runs.
  describe('issue #113', () => {
    const operations = ['chatter.thread', 'drive.record_documents'] as const;
    const recordTypes = ['public_contract', 'decompte'] as const;
    const calls = recordTypes.flatMap((recordType) =>
      operations.map((operation) => ({ operation, recordType, recordId: randomUUID() })),
    );

    it('#113: HTTP denies public contract and décompte chatter and Drive reads with the construction pack off', async () => {
      const owner = tok('owner');
      await data('company.set_construction_pack', owner, { on: false });
      try {
        expect(await data('me.company', owner)).toMatchObject({ constructionPack: false });
        for (const { operation, recordType, recordId } of calls) {
          expect([
            { status: 400, body: { code: 'invalid_input' } },
            { status: 403, body: { code: 'pack_off' } },
          ], `${operation}:${recordType}`).toContainEqual(await op(operation, owner, { recordType, recordId }));
        }
      } finally {
        await data('company.set_construction_pack', owner, { on: true });
      }
    });

    describe('construction-pack policy', () => {
      const known = calls.map(({ operation, recordType }) => ({ operation, recordType, gated: false }));
      const expected = calls.map(({ operation, recordType }) => ({ operation, recordType, gated: true }));
      let observed: typeof expected;

      beforeAll(() => {
        observed = calls.map(({ operation, recordType, recordId }) => ({
          operation,
          recordType,
          gated: isConstructionPackCall(operation, { recordType, recordId }),
        }));
        expect([known, expected]).toContainEqual(observed);
      });

      it('#113: construction-pack policy classifies public contract and décompte chatter and Drive reads as gated', () => {
        expect(observed).toEqual(expected);
      });
    });
  });

  // GitHub #112 [S2]: timesheet_lines_select RLS omits app.can_see_project(), leaking hidden chantier timesheets to built-in production role
  describe('issue #112', () => {
    let visibleRow: { id: string; projectId: string } | undefined;

    beforeAll(async () => {
      const owner = tok('owner');
      const prodRole = tok('production');

      // Create a chantier where built-in production role is NOT a member (production lacks sites.view_all)
      const { id: hiddenSite } = await data<{ id: string }>('chantiers.create', owner, {
        clientEventId: randomUUID(),
        name: 'Chantier Privé Timesheet 112',
        lots: [],
      });
      const empId = C.prod.e1;

      // Owner logs a timesheet entry on the hidden chantier
      const { id: tsId } = await data<{ id: string }>('timesheets.log', owner, {
        clientEventId: randomUUID(),
        employeeId: empId,
        projectId: hiddenSite,
        workDate: today,
        minutes: 120,
        note: 'Confidentiel chantier',
      });

      // Production can see the project by name. Its detailed view remains private.
      expect(await data('projects.get', prodRole, { projectId: hiddenSite })).toMatchObject({
        id: hiddenSite,
        name: 'Chantier Privé Timesheet 112',
        allocatedMinutes: null,
        spentMinutes: 0,
        canSeeCosts: false,
      });
      expect(await t.asUser(C.as('production'), (q) =>
        q<{ visible: boolean }>('SELECT app.can_see_project($1) AS visible', [hiddenSite]),
      )).toEqual([{ visible: false }]);
      const tsPage = await data<{ rows: { id: string; projectId: string }[] }>('timesheets.list', prodRole, {});
      visibleRow = tsPage.rows.find((r) => r.id === tsId);
      if (visibleRow) expect(visibleRow).toMatchObject({ id: tsId, projectId: hiddenSite });
    });

    it('#112: timesheets.list hides unauthorized chantier timesheets from built-in production role', () => {
      expect(visibleRow).toBeUndefined();
    });
  });
});
