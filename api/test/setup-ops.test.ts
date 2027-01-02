// Plan 4 Task 4: people and setup operations through the API, plus the delegated account admin.
//   - explicit cases (create a person, phone_taken, draft_only_role, items need a photo, steps order)
//   - shop probe: EVERY registry op as a shop-phone session -> only ops flagged `shop` succeed; the
//     rest get 403 forbidden_role from the API itself (0041), before any step-up check
//   - matrix: EVERY registry op for EVERY template role -> allowed / denied exactly as the entry's
//     declared guard says (the answer comes from the database; the API only adds the shop rule)
//   - plan gate (0060) over the whole registry: read-only -> every read op (the explicit list of
//     read-ops.ts, or a read-sounding name) runs without account_read_only (catches a "read" that
//     writes); devices.revoke and people.set_active with active=false (PLAN_READ_ONLY_WRITE_ALLOW)
//     work, re-activating is refused; every other write is refused, and
//     one write per module changes no row; blocked -> every op but PLAN_BLOCKED_ALLOW answers
//     account_blocked (devices.revoke included)
//   - round trip with real logins: an admin (users.manage) adds a person, enrols her phone, resets
//     her PIN, and is refused when touching the owner
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { PLAN_BLOCKED_ALLOW, PLAN_READ_ONLY_WRITE_ALLOW, planOnboardingWriteAllowed } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEMPLATE_ROLES } from '../../db/src/permissions.js';
import { ROLES, seedCatalog, seedCompany, seedPartners, seedProduction, type Role, type SeededCatalog, type SeededCompany, type SeededProduction } from '../../db/src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { wrapKey } from '../src/files/crypto.js';
import type { Guard } from '../src/op-registry.js';
import { PIN_OPS_FROZEN } from '@erp/contract';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { authApp, codeFor, enrolAndLogin, newSecret, ownerPhone, post, type AuthApp } from './auth-helpers.js';
import { bearer, poolFor, testConfig } from './helpers.js';
import { isRead } from './read-ops.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let cat: SeededCatalog;
let prod: SeededProduction;
let shopUser = '';
let run = '';
let customer = '';
let supplier = '';
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
// sage-task-1: Drive and bank accounts reuse the same wrapped company key.
const matrixMasterKey = { id: 'test-matrix', key: Buffer.alloc(32, 42) };

// token -> context. 'fresh' tokens had their PIN checked just now; 'stale' ones 10 minutes ago.
/** The PIN as a whole run of digits. A plain substring check failed by chance on "responseTime":8.591736... (#171). */
function containsPin(text: string, pin: string): boolean {
  return new RegExp(`(?<![0-9])${pin}(?![0-9])`).test(text);
}
const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_conn, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  if (NEVER_PIN.has(token)) return { ...c.ctx, pinVerifiedAt: null };
  return { ...c.ctx, pinVerifiedAt: c.ctx.isShop ? null : new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) };
};
/** PIN reduction sweeps: a personal session on which no PIN was ever typed (pin_verified_at null). */
const NEVER_PIN = new Set<string>();
const neverTok = (c: SeededCompany, role: Role): string => {
  const k = `${c.companyId}.${role}.never`;
  contexts.set(k, { ctx: { userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId, isShop: false }, fresh: false });
  NEVER_PIN.add(k);
  return k;
};
const tok = (c: SeededCompany, role: Role, fresh = true): string => {
  const k = `${c.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId, isShop: false }, fresh });
  return k;
};
const SHOP = 'shop-token';

const ownerCtx = (): UserCtx => ({ userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId });
const asOwner = async (sql: string, params: unknown[] = []): Promise<string> => {
  const rows = await t.asUser(ownerCtx(), (q) => q<{ id: string }>(sql, params));
  return rows[0]!.id;
};

let phoneSeq = 30_000_000;
const newPhone = () => `+2126${String(phoneSeq++).padStart(8, '0')}`;
const uniq = () => randomUUID().slice(0, 8);
/** A photo reference as POST /v1/files gives it (0041: the only form accepted). */
const fileRef = () => `file:${randomUUID()}`;

const errorLogs: string[] = [];
/** errCode the server logged for this request id (internal_error), or ?. */
const errCodeOf = (requestId: unknown): string => {
  for (const l of errorLogs) {
    const j = JSON.parse(l) as { reqId?: unknown; errCode?: string };
    if (j.reqId === requestId && j.errCode) return j.errCode;
  }
  return '?';
};
async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string; requestId?: string } };
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  cat = await seedCatalog(t, A.companyId);
  await seedCatalog(t, B.companyId);
  prod = await seedProduction(t, A.companyId);
  ({ customer, supplier } = await seedPartners(t, A));
  await seedProduction(t, B.companyId);
  await t.asAdmin(async (q) => {
    const u = await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('shop A', true) RETURNING id::text AS id`);
    shopUser = u[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, shopUser, A.roleIds.worker]);
  });
  contexts.set(SHOP, { ctx: { userId: shopUser, companyId: A.companyId, deviceId: A.deviceId, isShop: true }, fresh: false });
  await asOwner(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 100000, 1000000, 'test', NULL)::text AS id`, [cat.wood, cat.warehouse]);
  run = await asOwner('SELECT app.create_production_run($1, 1)::text AS id', [prod.product]);
  // Payroll C2: the payroll ops answer by their guard only while the company switch is on.
  await asOwner('SELECT app.set_payroll_enabled(true)::text AS id');
  // W5-2 (1190): cash forecast ops answer by their guard only while the company switch is on.
  await asOwner('SELECT app.set_cash_forecast(true)::text AS id');
  // 1628: and Messages.
  await asOwner('SELECT app.set_company_team_chat(true)::text AS id');
  pool = poolFor(t, 4);
  // Error lines only: a 500 then names its SQLSTATE (errCode) in the read-only test's message.
  app = buildServer({
    db: pool,
    config: testConfig({ logLevel: 'error', filesMasterKey: matrixMasterKey }),
    sessions,
    logStream: new Writable({ write(c, _e, cb) { errorLogs.push(String(c)); cb(); } }),
  });
  // plans: the 14-role matrix creates 30+ throwaway members on company A; raise the test-only cap
  // here (real 5/12/25 limits are tested in db/test/pricing-plans.test.ts and api/test/pricing-plans.test.ts).
  await t.asAdmin((q) => q(`UPDATE public.plan_tiers SET max_logins = 500 WHERE code = 'marches'`));
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

// ---------------------------------------------------------------------------------------------
// A valid body for every op (fixtures made as the owner, through the real functions).
// ---------------------------------------------------------------------------------------------

const member = (roleId = A.roleIds.worker) =>
  asOwner('SELECT app.create_member($1, $2, $3, $4)::text AS id', [`P ${uniq()}`, newPhone(), roleId, fileRef()]);
/** A person with one personal phone (as an enrolment would leave it; no PIN). */
const memberWithPhone = async (): Promise<{ userId: string; deviceId: string }> => {
  const userId = await member();
  const deviceId = await t.asAdmin(async (q) => {
    const d = await q<{ id: string }>(
      `INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by) VALUES ($1, 'p', $2, $3) RETURNING id::text AS id`,
      [A.companyId, userId, A.userIds.owner],
    );
    await q(`INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, encode(sha256(gen_random_uuid()::text::bytea), 'hex'), false)`, [d[0]!.id]);
    return d[0]!.id;
  });
  return { userId, deviceId };
};
const role = () => asOwner('SELECT app.create_role($1)::text AS id', [`R ${uniq()}`]);
const usage = () =>
  t
    .asUser({ userId: A.userIds.worker, companyId: A.companyId }, (q) =>
      q<{ id: string }>(`SELECT app.propose_material_usage($1, $2, $3, $4, 1, 'used', 'tap_count', $5)::text AS id`, [
        randomUUID(),
        run,
        cat.wood,
        cat.piece,
        prod.e1,
      ]),
    )
    .then((r) => r[0]!.id);

// Plan 4b S1: sales fixtures, made as the owner through the real functions.
const LINE = { description: 'Pose', qty: 1, unitPriceCentimes: 15000, vatRateBp: 2000 };
const DB_LINE = JSON.stringify([{ description: 'Pose', qty: 1, unit_price_centimes: 15000, vat_rate_bp: 2000 }]);
const draftQuote = () => asOwner('SELECT app.create_quote($1, $2::jsonb)::text AS id', [customer, DB_LINE]);
const sentQuote = async () => {
  const q = await draftQuote();
  await asOwner('SELECT app.send_quote($1)::text AS id', [q]);
  return q;
};
/** 1400: an empty calculation of the owner (no line), revision 1. */
const calcEstimate = () =>
  asOwner("SELECT app.calc_create(gen_random_uuid(), '{\"templateKey\": \"libre\", \"title\": \"Probe\"}'::jsonb, '{}'::jsonb, '[]'::jsonb)::text AS id");
const newCustomer = () => asOwner('SELECT app.create_customer($1, $2)::text AS id', [`Client ${uniq()}`, fileRef()]);
const draftInvoice = () => asOwner('SELECT app.create_invoice($1, $2::jsonb)::text AS id', [customer, DB_LINE]);

// Plan 4b S2: an order on the stocked item, delivery notes from it.
const WOOD_LINE = () => JSON.stringify([{ item_id: cat.wood, qty: 1, unit_price_centimes: 5000, vat_rate_bp: 2000 }]);
const order = () => asOwner('SELECT app.create_sales_order($1, $2::jsonb)::text AS id', [customer, WOOD_LINE()]);
const draftDn = async () =>
  asOwner('SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS id', [
    customer,
    JSON.stringify([{ item_id: cat.wood, qty: 1 }]),
    await order(),
    cat.warehouse,
  ]);
const postedDn = async () => {
  const d = await draftDn();
  await asOwner('SELECT app.post_delivery_note($1)::text AS id', [d]);
  return d;
};
// 0168: a posted note and its line; a draft bon de retour of 1 on it.
const dnForReturn = async () => {
  const dn = await postedDn();
  const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM delivery_note_lines WHERE delivery_note_id = $1', [dn])))[0]!.id;
  return { dn, line };
};
const draftBr = async () => {
  const { dn, line } = await dnForReturn();
  const id = await asOwner(`SELECT app.create_delivery_return($1, $2::jsonb, 'refus')::text AS id`, [dn, JSON.stringify([{ delivery_note_line_id: line, qty: 1 }])]);
  return { id, line };
};

// Plan 4b W12a: chatter on an item (every member may see it; writes need chatter.post).
const ITEM = () => ({ recordType: 'item', recordId: cat.wood });
const todoType = async () =>
  (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text AS id FROM activity_types WHERE company_id = $1 AND key = 'todo'`, [A.companyId])))[0]!.id;
const ownerNote = () => asOwner(`SELECT app.post_note('item', $1, 'probe', gen_random_uuid())::text AS id`, [cat.wood]);
const ownerActivity = async () =>
  asOwner(`SELECT app.plan_activity('item', $1, $2, 'probe', '', current_date, $3, gen_random_uuid())::text AS id`, [
    cat.wood,
    await todoType(),
    A.userIds.owner,
  ]);

// Drive (0064) fixtures. Files are inserted as the admin (the 100-files-a-day cap per person would stop
// this test long before the matrix ends); folders and documents go through the real functions.
let driveKeyId = '';
let driveFolderId = '';
let driveCategoryId = '';
const driveKey = async () => {
  if (!driveKeyId) {
    const candidateId = randomUUID();
    const wrapped = wrapKey(matrixMasterKey, A.companyId, candidateId, Buffer.alloc(32, 43));
    driveKeyId = await asOwner('SELECT key_id::text AS id FROM app.drive_upload_key($1, $2)', [candidateId, wrapped]);
  }
  return driveKeyId;
};
const driveFile = async (): Promise<string> => {
  const id = randomUUID();
  const key = await driveKey();
  await t.asAdmin((q) =>
    q(`INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by, enc, key_id) VALUES ($1, $2, 'drive', 'application/pdf', 100, $3, $4, 'aesgcm-v1', $5)`, [
      id,
      A.companyId,
      '0'.repeat(64),
      A.userIds.owner,
      key,
    ]),
  );
  return id;
};
const newDriveFolder = () => asOwner(`SELECT app.drive_save_folder_once(gen_random_uuid(), NULL, NULL, $1, '', 0)::text AS id`, [`Probe ${uniq()}`]);
const driveFolder = async () => (driveFolderId ||= await newDriveFolder());
const driveDoc = async () =>
  asOwner(`SELECT app.drive_create_document_once(gen_random_uuid(), $1, 'Probe', $2, NULL, NULL, NULL, NULL, NULL)::text AS id`, [
    await driveFolder(),
    await driveFile(),
  ]);
const driveTagCategory = async () => (driveCategoryId ||= await asOwner(`SELECT app.drive_save_tag_category(NULL, $1, NULL, 0)::text AS id`, [`Cat ${uniq()}`]));

// Chantiers (0079): one owner site; the chef template user is a 'lecture' member (he sees it, may draft
// a request on it, may not type a lot's progress), so every guard shows through the row rule.
let siteId = '';
const newSite = () =>
  asOwner(`SELECT app.create_chantier_once(gen_random_uuid(), NULL, $1, NULL, '{}'::jsonb, 'suivi', ARRAY['Gros œuvre'])::text AS id`, [`Chantier ${uniq()}`]);
const site = async () => {
  if (!siteId) {
    siteId = await newSite();
    await t.asUser(ownerCtx(), (q) =>
      q('SELECT app.set_chantier_members($1, $2::jsonb)', [siteId, JSON.stringify([{ user_id: A.userIds.chef_chantier, role: 'lecture' }])]),
    );
  }
  return siteId;
};
const siteRequest = async () =>
  asOwner(`SELECT app.draft_site_request_once(gen_random_uuid(), $1, NULL, '', '[{"text": "Ciment", "qty": 1}]'::jsonb)::text AS id`, [await site()]);
// Projets (0066) fixtures: one open project for reads and task / line writes; fresh projects, tasks and
// draft lines where a call changes their state (accept, close, cancel, reopen, drag, validate, delete).
// CRM (0145): a fresh card of the owner (salesperson and author) with the customer; the company's stages.
const crmCard = () =>
  asOwner(`SELECT app.opportunity_create_once(gen_random_uuid(), $1, NULL, jsonb_build_object('customer_id', $2::text))::text AS id`, [`Carte ${uniq()}`, customer]);
const crmStageIds = async () =>
  (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM crm_stages WHERE company_id = $1 ORDER BY position', [A.companyId]))).map((r) => r.id);
const crmReason = async () =>
  (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM crm_lost_reasons WHERE company_id = $1 AND active ORDER BY name LIMIT 1', [A.companyId])))[0]!.id;

let pjProjectId = '';
let pjTagId = '';
const newProject = () => asOwner(`SELECT app.create_project($1, 'test/p.jpg')::text AS id`, [`Projet ${uniq()}`]);
const pjProject = async () => (pjProjectId ||= await newProject());
const pjTag = async () => (pjTagId ||= await asOwner(`SELECT app.project_tag_save(NULL, $1, 1)::text AS id`, [`Tag ${uniq()}`]));
const acceptedProject = async () => {
  const p = await newProject();
  await asOwner(`SELECT app.accept_project($1, 1000)::text AS id`, [p]);
  return p;
};
const pjTask = async () => asOwner(`SELECT app.task_create_once(gen_random_uuid(), $1, 'Probe', NULL, '{}'::jsonb)::text AS id`, [await pjProject()]);
const pjStage = async (position: number) =>
  (
    await t.asAdmin((q) =>
      q<{ id: string }>('SELECT id::text AS id FROM project_task_stages WHERE project_id = $1 AND position = $2', [pjProjectId, position]),
    )
  )[0]!.id;
const pjLine = async () =>
  asOwner(`SELECT app.timesheet_log_once(gen_random_uuid(), $1, $2, NULL, '2026-03-03'::date, 30, 'probe')::text AS id`, [prod.e1, await pjProject()]);

// Pointage (0080): a fresh site with a draft sheet of today where a call changes its state (sign);
// unknown ids where the permission check is all that matters (validate, reject, correct, accept).
let attToday = '';
const attDay = async () => (attToday ||= (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d);
const attSheet = async () =>
  asOwner(`SELECT app.attendance_sheet_save_once(gen_random_uuid(), $1, $2::date, NULL, NULL, '[]'::jsonb)::text AS id`, [await newSite(), await attDay()]);
// Marchés publics (0068) fixtures: one open tender for reads and edits; fresh tenders, lines, papers,
// lots and guarantees where a call changes their state (cancel, go, delete, release, called).
let mpTenderId = '';
let mpLotNo = 0;
const newTender = (extra: object = {}) =>
  asOwner(`SELECT app.tender_create_once(gen_random_uuid(), $1::jsonb)::text AS id`, [
    JSON.stringify({ reference: `AO ${uniq()}`, buyer_name: 'Commune', object: 'Probe', nature: 'travaux', submission_deadline: '2030-12-01T10:00', ...extra }),
  ]);
const mpTender = async () => (mpTenderId ||= await newTender());
// Notices (0135): one shared notice, published as the importer's role (it cannot read it back).
let noticeIdProbe = '';
const noticeOf = async () => {
  if (noticeIdProbe) return noticeIdProbe;
  await t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_notice_importer');
    const run = (await q<{ id: string }>('SELECT app.notice_import_begin()::text AS id'))[0]!.id;
    await q('SELECT app.notice_import_publish($1, $2::jsonb)', [
      run,
      JSON.stringify([{ org: 'probe', ref: '424242', reference: 'AO probe', object: 'Probe', buyer_name: 'Commune probe', nature: 'travaux', submission_deadline_local: '2030-12-01T10:00' }]),
    ]);
    await q('SELECT app.notice_import_end($1, 1, 0, 0, NULL)', [run]);
  });
  noticeIdProbe = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text AS id FROM tender_notices WHERE portal_ref = '424242'`)))[0]!.id;
  return noticeIdProbe;
};
/** A saved search of A's owner (0182), made directly in the database (the owner's earlier ones are cleared first:
 *  at most 20 per person, and the sweeps make two per role). */
const recoAlert = async () => {
  await t.asAdmin((q) => q('DELETE FROM tender_reco_alerts WHERE company_id = $1 AND user_id = $2', [A.companyId, A.userIds.owner]));
  return asOwner(`SELECT app.reco_alert_save_once(gen_random_uuid(), NULL, $1::jsonb, NULL)::text AS id`, [JSON.stringify({ label: `Probe ${uniq()}`, natures: ['travaux'] })]);
};
const HISTORY_PROBE = { decidedOn: '2026-01-10', nature: 'travaux', buyerName: 'Commune', object: 'Probe', result: 'perdu' };
/** An old result of A (0181), made directly in the database. */
const historyEntry = () =>
  asOwner(`SELECT app.tender_history_save_once(gen_random_uuid(), NULL, $1::jsonb)::text AS id`, [
    JSON.stringify({ decided_on: '2026-01-10', nature: 'travaux', buyer_name: 'Commune', object: 'Probe', result: 'perdu' }),
  ]);
const mpLine = async () => asOwner(`SELECT app.tender_line_save($1, NULL, '{"designation": "Probe", "quantity": 1}'::jsonb)::text AS id`, [await mpTender()]);
const mpLot = async () =>
  asOwner(`SELECT app.tender_lot_save($1, NULL, $2::jsonb)::text AS id`, [await mpTender(), JSON.stringify({ lot_no: ++mpLotNo, object: 'Lot' })]);
const mpReq = async () =>
  asOwner(`SELECT app.tender_requirement_save($1, NULL, $2::jsonb)::text AS id`, [
    await mpTender(),
    JSON.stringify({ envelope: 'technique', label: `Probe ${uniq()}` }),
  ]);
const mpGuarantee = async (active = false) => {
  const tender = await newTender({ caution_centimes: 10000 });
  const g = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM guarantees WHERE tender_id = $1', [tender])))[0]!.id;
  if (active)
    await asOwner(`SELECT app.guarantee_save($1, '{"status": "active", "form": "depot", "issued_on": "2026-11-01"}'::jsonb)::text AS id`, [g]);
  return g;
};
const mpQual = () => asOwner(`SELECT app.company_qualification_save(NULL, '{"sector_code": "A"}'::jsonb)::text AS id`);
// Wholesale (0088 / 0089) fixtures: one barcode on wood, one price list (never the default), fresh lists,
// rules and customer prices where a call archives / deletes them.
let whCode = '';
let whListId = '';
const whBarcode = async () => {
  if (!whCode) {
    whCode = `PROBE-${uniq()}`;
    await asOwner('SELECT app.save_item($1::jsonb)::text AS id', [JSON.stringify({ id: cat.wood, barcodes: [{ code: whCode }] })]);
  }
  return whCode;
};
const newPriceList = () => asOwner('SELECT app.save_price_list($1::jsonb)::text AS id', [JSON.stringify({ name: `Liste ${uniq()}` })]);
const whList = async () => (whListId ||= await newPriceList());
const newRule = async () =>
  asOwner('SELECT app.save_price_list_rule($1::jsonb)::text AS id', [
    JSON.stringify({ price_list_id: await newPriceList(), item_id: cat.wood, fixed_price_centimes: 100 }),
  ]);
// Wholesale G5 (0167): a fresh draft deposit slip (cancel probes need a draft each time).
const newSlip = () => asOwner('SELECT app.save_bank_deposit($1::jsonb)::text AS id', ['{}']);
const newCustomerPrice = async () =>
  asOwner('SELECT app.save_customer_price($1::jsonb)::text AS id', [JSON.stringify({ customer_id: await newCustomer(), item_id: cat.wood, price_centimes: 100 })]);

// W5-2 (1190): fresh recurring item for update / archive probes.
const newCashRecurring = () =>
  asOwner(`SELECT app.cash_recurring_create($1, 'out', 100000, 'rent', 'monthly', 5, '2026-01-01'::date, NULL)::text AS id`, [`Loyer ${uniq()}`]);

const BODIES: Record<string, () => Promise<object>> = {
  'me.permissions': async () => ({}),
  'me.company': async () => ({}),
  'plan.status': async () => ({}),
  // plans
  'plan.summary': async () => ({}),
  'plan.legacy': async () => ({}),
  'plan.invoice_print': async () => ({ paymentId: randomUUID() }),
  'company.set_lock_confirmed_orders': async () => ({ on: false }),
  // on: matches seedCompany's prices_include_vat = true so the matrix sweep does not flip company A's mode
  'company.set_prices_include_vat': async () => ({ on: true }),
  // on: payroll stays on for company A, so the payroll ops below are judged by their guard (C2)
  'company.set_payroll_enabled': async () => ({ on: true }),
  // on: cash forecast stays on for company A, so W5-2 ops below are judged by their guard (1190)
  'company.set_cash_forecast': async () => ({ on: true }),
  // W5-7 Customer portal (1250-1255): owner switch (PIN) + portal.manage ops
  'company.set_customer_portal': async () => ({ on: true }),
  'portal.contacts_list': async () => ({ customerId: customer }),
  'portal.contacts_invite': async () => ({ customerId: customer, name: 'Contact Probe', email: `portal-${uniq()}@example.test`, language: 'fr' }),
  'portal.contacts_revoke': async () => ({ contactId: randomUUID() }),
  'portal.share_document': async () => ({ customerId: customer, driveDocumentId: randomUUID() }),
  'portal.unshare_document': async () => ({ shareId: randomUUID() }),
  'portal.shared_documents_list': async () => ({ customerId: customer }),
  'portal.events_list': async () => ({ customerId: customer }),
  'devices.list': async () => ({}),
  'devices.revoke': async () => {
    const u = await member();
    const d = await t.asAdmin((q) =>
      q<{ id: string }>(`INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by) VALUES ($1, 'p', $2, $3) RETURNING id::text AS id`, [
        A.companyId,
        u,
        A.userIds.owner,
      ]),
    );
    return { deviceId: d[0]!.id };
  },
  'people.list': async () => ({}),
  'people.create': async () => ({ displayName: 'Nouvelle', phone: newPhone(), roleId: A.roleIds.worker, facePhotoPath: fileRef() }),
  'people.create_shop': async () => ({ label: `Atelier ${uniq()}`, roleId: A.roleIds.worker }),
  'people.set_active': async () => ({ userId: await member(), active: false }),
  'people.set_role': async () => ({ userId: await member(), roleId: A.roleIds.rep }),
  'people.reset_pin': async () => memberWithPhone(),
  'people.unlock': async () => memberWithPhone(),
  // 0156
  'people.unlock_now': async () => ({ userId: await member() }),
  // 0210
  'people.unlock_password': async () => ({ userId: await member() }),
  'notices.mine': async () => ({}),
  'notices.owner_admins': async () => ({}),
  'notices.owner_not_activated': async () => ({}),
  'account.get': async () => ({}),
  'notices.read': async () => ({}),
  'recovery.get': async () => ({}),
  'recovery.set_email': async () => ({ email: `r-${uniq()}@example.test` }),
  'recovery.set_channel': async () => ({ channel: 'sms' }),
  // Admin ops (0106)
  'people.rename': async () => ({ userId: await member(), displayName: `N ${uniq()}` }),
  'people.set_face': async () => {
    const f = randomUUID();
    await asOwner(`SELECT app.register_file($1, 'face', 'image/jpeg', 10, $2)::text AS id`, [f, 'f'.repeat(64)]);
    return { userId: await member(), facePhotoPath: `file:${f}` };
  },
  'enrolments.list': async () => ({}),
  'enrolments.cancel': async () => ({
    enrolmentId: await asOwner(`SELECT app.create_enrolment($1, false, 'p', encode(sha256(gen_random_uuid()::text::bytea), 'hex'))::text AS id`, [
      await member(),
    ]),
  }),
  'company.legal_get': async () => ({}),
  'company.preview_legal': async () => ({ kind: 'sale', partnerId: null, invoiceId: null }),
  'company.set_legal_details': async () => ({ city: `Ville ${uniq()}` }),
  // 0728 (W3-A5)
  'company.cost_basis_switch_preview': async () => ({ vatRecovered: 'unknown' }),
  'company.switch_cost_basis': async () => ({ clientEventId: randomUUID(), vatRecovered: 'yes' }),
  'company.cost_basis_switch_get': async () => ({}),
  'company.cost_basis_switch_lines': async () => ({}),
  // 1086: owner transfer (unknown id -> not_found past the guard, zero side-effect on matrix/plan sweeps)
  'company.owner_transfer_get': async () => ({}),
  'company.owner_transfer_request': async () => ({ toUserId: randomUUID(), demoteRoleId: A.roleIds.admin }),
  'company.owner_transfer_confirm': async () => ({ transferId: randomUUID() }),
  'company.owner_transfer_cancel': async () => ({ transferId: randomUUID() }),
  'roles.list': async () => ({}),
  'roles.assignable': async () => ({}),
  'roles.create': async () => ({ name: `R ${uniq()}` }),
  'roles.rename': async () => ({ roleId: await role(), name: `R ${uniq()}` }),
  'roles.set_permissions': async () => ({ roleId: await role(), codes: ['production.draft'] }),
  'roles.set_active': async () => ({ roleId: await role(), active: false }),
  'employees.faces': async () => ({}),
  'employees.list': async () => ({}),
  'employees.save': async () => ({ displayName: 'E', facePhotoPath: fileRef() }),
  'employees.set_wage': async () => ({ employeeId: prod.e2, hourlyCostCentimes: 5000 }),
  'employees.missing_photo': async () => ({}),
  'units.list': async () => ({}),
  'units.save': async () => ({ code: `u-${uniq()}` }),
  'items.list': async () => ({}),
  'items.save': async () => ({ baseUnitId: cat.piece, photoPath: fileRef() }),
  'locations.list': async () => ({}),
  'locations.save': async () => ({ kind: 'vehicle', name: `V ${uniq()}` }),
  'products.list': async () => ({}),
  'products.save': async () => ({ name: 'Table', photoPath: fileRef() }),
  'products.save_steps': async () => ({
    productId: await asOwner(`SELECT app.save_product($1::jsonb)::text AS id`, [JSON.stringify({ name: 'X', photo_path: fileRef() })]),
    steps: [{ name: 'S', photoPath: fileRef() }],
  }),
  'products.save_with_steps': async () => ({ clientEventId: randomUUID(), product: { name: 'Table', photoPath: fileRef() }, steps: [{ name: 'S', photoPath: fileRef() }] }),
  'stock.post': async () => ({ itemId: cat.wood, locationId: cat.warehouse, type: 'receipt', qtyBase: 1, totalValueCentimes: 100 }),
  'runs.open': async () => ({}),
  'runs.create': async () => ({ clientEventId: randomUUID(), productId: prod.product, quantity: 1 }),
  'runs.split': async () => ({ clientEventId: randomUUID(), runId: await asOwner('SELECT app.create_production_run($1, 2)::text AS id', [prod.product]), expectedQuantity: 2, quantity: 1, reason: 'probe' }),
  'runs.close': async () => ({ runId: await asOwner('SELECT app.create_production_run($1, 1)::text AS id', [prod.product]) }),
  'runs.set_abnormal': async () => ({ runId: run, abnormal: false }),
  // W2-E (0680): a fresh run per call (a cancelled run stays cancelled)
  'runs.cancel': async () => ({ runId: await asOwner('SELECT app.create_production_run($1, 1)::text AS id', [prod.product]), reason: 'probe' }),
  'steps.record': async () => ({
    clientEventId: randomUUID(),
    runId: run,
    stepId: prod.s1,
    employeeId: prod.e1,
    kind: 'start',
    deviceAt: new Date().toISOString(),
  }),
  // 0150 (shop floor)
  'shopfloor.board': async () => ({}),
  'steps.done': async () => ({
    clientEventId: randomUUID(),
    runId: run,
    stepId: prod.s1,
    employeeId: prod.e1,
    deviceAt: new Date().toISOString(),
  }),
  'steps.decide': async () => {
    const id = await t
      .asUser({ userId: A.userIds.worker, companyId: A.companyId }, (q) =>
        q<{ id: string }>(`SELECT app.record_step_event($1, $2, $3, $4, 'start', now() - interval '13 hours')::text AS id`, [
          randomUUID(),
          run,
          prod.s2,
          prod.e2,
        ]),
      )
      .then((r) => r[0]!.id);
    return { eventId: id, accept: false };
  },
  'usages.to_confirm': async () => ({}),
  'usages.propose': async () => ({
    clientEventId: randomUUID(),
    runId: run,
    itemId: cat.wood,
    unitId: cat.piece,
    qty: 1,
    direction: 'used',
    employeeId: prod.e1,
  }),
  'usages.confirm': async () => ({ usageId: await usage() }),
  // W2-E (0681)
  'usages.lots': async () => ({ runId: run, itemId: cat.wood }),
  'usages.add': async () => ({ clientEventId: randomUUID(), runId: run, itemId: cat.wood, unitId: cat.piece, qty: 1, direction: 'returned', employeeId: prod.e1 }),
  'usages.reject': async () => ({ usageId: await usage() }),
  'customers.list': async () => ({}),
  'customers.get': async () => ({ customerId: customer }),
  'customers.create': async () => ({ name: `Client ${uniq()}`, photoPath: fileRef(), legal: { city: 'Casablanca' } }),
  'customers.update': async () => ({ customerId: await newCustomer(), fields: { phone: '0522000000' } }),
  'customers.request_check': async () => ({ customerId: customer }),
  'checks.waiting': async () => ({}),
  // L2 verification (2026-11-26)
  'checks.page': async () => ({}),
  'checks.count': async () => ({}),
  'checks.bulk_ids': async () => ({}),
  'checks.decide_many': async () => {
    const c = await newCustomer();
    const r = await t.asAdmin((q) => q<{ id: string; rev: number }>(`SELECT id::text AS id, subject_rev AS rev FROM text_checks WHERE subject_id = $1 AND status = 'waiting'`, [c]));
    return { clientEventId: randomUUID(), approve: true, items: [{ checkId: r[0]!.id, expectedRev: r[0]!.rev }] };
  },
  'checks.decide': async () => {
    const c = await newCustomer();
    const r = await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text AS id FROM text_checks WHERE subject_id = $1 AND status = 'waiting'`, [c]));
    return { checkId: r[0]!.id, approve: true };
  },
  'checks.decide_company_legal': async () => ({ checkId: randomUUID(), approve: true }),
  'vat.rates': async () => ({}),
  'vat.save_rate': async () => ({ rateBp: 1000, label: 'TVA 10 %', active: true, create: false }), // 0653: 14 % can no longer be saved active in 2026
  'quotes.list': async () => ({}),
  'quotes.get': async () => ({ quoteId: await draftQuote() }),
  'quotes.create': async () => ({ customerId: customer, lines: [LINE] }),
  'quotes.update': async () => ({ quoteId: await draftQuote(), lines: [LINE, LINE] }),
  'quotes.send': async () => ({ quoteId: await draftQuote() }),
  'quotes.accept': async () => ({ quoteId: await sentQuote() }),
  'quotes.refuse': async () => ({ quoteId: await sentQuote() }),
  'quotes.confirm': async () => ({ quoteId: await draftQuote() }),
  'quotes.cancel': async () => ({ quoteId: await draftQuote() }),
  'orders.list': async () => ({}),
  'orders.get': async () => ({ orderId: await order() }),
  'orders.cancel': async () => ({ orderId: await order() }),
  'orders.close': async () => ({ orderId: await order() }),
  'orders.lock': async () => ({ orderId: await order() }),
  'orders.unlock': async () => {
    const o = await order();
    await t.asAdmin((q) => q('UPDATE sales_orders SET locked = true WHERE id = $1', [o]));
    return { orderId: o };
  },
  'invoices.create': async () => ({ clientEventId: randomUUID(), customerId: customer, lines: [LINE] }),
  'invoices.create_deposit': async () => ({ clientEventId: randomUUID(), salesOrderId: await order(), mode: 'percent', percentBp: 1000, invoiceDate: null }),
  'invoices.request_check': async () => ({ invoiceId: await draftInvoice() }),
  'invoices.post': async () => ({ invoiceId: await draftInvoice() }),
  'invoices.update': async () => ({ invoiceId: await draftInvoice(), dueDate: '2027-01-31', lines: [LINE] }),
  'invoices.aggregate': async () => ({ rows: 'month', cols: 'status' }),
  'suppliers.get': async () => ({ supplierId: supplier }),
  'suppliers.create': async () => ({ name: `Fournisseur ${uniq()}`, legal: { city: 'Tanger' } }),
  'suppliers.update': async () => ({
    supplierId: await asOwner('SELECT app.create_supplier($1, $2)::text AS id', [`F ${uniq()}`, fileRef()]),
    fields: { phone: '0539000000' },
  }),
  'checks.get': async () => {
    const c = await newCustomer();
    const r = await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text AS id FROM text_checks WHERE subject_id = $1 AND status = 'waiting'`, [c]));
    return { checkId: r[0]!.id };
  },
  'accounting.dashboard': async () => ({}),
  'accounting.invoice_gaps': async () => ({ offset: 0 }),
  'deliveries.list': async () => ({ filters: ['to_invoice'] }),
  'deliveries.get': async () => ({ deliveryNoteId: await draftDn() }),
  'deliveries.create': async () => ({ clientEventId: randomUUID(), customerId: customer, lines: [{ itemId: cat.wood, qty: 1 }], locationId: cat.warehouse }),
  'deliveries.set_location': async () => ({ deliveryNoteId: await draftDn(), locationId: cat.warehouse }),
  'deliveries.post': async () => ({ clientEventId: randomUUID(), deliveryNoteId: await draftDn() }),
  'deliveries.set_allocation': async () => ({ clientEventId: randomUUID(), drafts: [{ id: randomUUID(), version: 0 }], allocate: false }),
  'deliveries.cancel': async () => ({ clientEventId: randomUUID(), deliveryNoteId: await draftDn(), reason: 'probe' }),
  'invoices.list': async () => ({ groupBy: 'status' }),
  'invoices.get': async () => ({ invoiceId: await draftInvoice() }),
  'invoices.missing_mentions': async () => ({ invoiceId: await draftInvoice() }),
  'invoices.missing_checks': async () => ({ invoiceId: await draftInvoice() }),
  'invoices.next_number': async () => ({ invoiceId: await draftInvoice() }),
  'invoices.create_from_deliveries': async () => ({ clientEventId: randomUUID(), deliveryNoteIds: [await postedDn()] }),
  'invoices.cancel_draft': async () => ({ invoiceId: await draftInvoice() }),
  'quotes.aggregate': async () => ({ rows: 'status', cols: 'month' }),
  'orders.aggregate': async () => ({ rows: 'customer' }),
  'quotes.calendar': async () => ({ dateFrom: '2020-01-01', dateTo: '2020-03-01' }),
  'orders.calendar': async () => ({ dateFrom: '2020-01-01', dateTo: '2020-03-01' }),
  'quotes.margin_analysis': async () => ({ rows: 'month' }),
  'chatter.summary': async () => ITEM(),
  'chatter.thread': async () => ({ ...ITEM(), limit: 5 }),
  'notes.post': async () => ({ ...ITEM(), body: 'note', clientEventId: randomUUID() }),
  'notes.delete': async () => ({ noteId: await ownerNote() }),
  'activities.for_record': async () => ITEM(),
  'activities.plan': async () => ({ ...ITEM(), activityTypeId: await todoType(), dueDate: '2030-01-01', assignedUserId: A.userIds.owner, clientEventId: randomUUID() }),
  'activities.done': async () => ({ activityId: await ownerActivity() }),
  'activities.cancel': async () => ({ activityId: await ownerActivity() }),
  'activities.reschedule': async () => ({ activityId: await ownerActivity(), dueDate: '2030-02-01' }),
  'money.director_access': async () => ({}),
  'money.finance_weekly': async () => ({}),
  'money.finance_weekly_rows': async () => ({ key: 'late', revision: '0'.repeat(64), cursor: null }),
  'activities.mine': async () => ({ groupBy: 'due_state' }),
  'activities.my_summary': async () => ({}),
  'activity_types.list': async () => ({}),
  'activity_types.save': async () => ({ key: `k_${uniq().replace(/[^a-z]/g, 'x')}`, name: 'Visite' }),
  'followers.list': async () => ITEM(),
  'followers.follow': async () => ITEM(),
  'followers.unfollow': async () => ITEM(),
  'followers.add': async () => ({ ...ITEM(), userId: A.userIds.owner }),
  'followers.remove': async () => ({ ...ITEM(), userId: A.userIds.owner }),
  'members.pick': async () => ({ q: null }),
  'payments.list': async () => ({ groupBy: 'method' }),
  'supplier_payments.list': async () => ({}),
  'payments.get': async () => ({ paymentId: randomUUID() }),
  'supplier_payments.get': async () => ({ paymentId: randomUUID() }),
  'fiscal.withholding_advice': async () => ({ direction: 'in', documentId: randomUUID(), paidOn: '2026-09-01' }),
  'payments.write_warning': async () => ({ clientEventId: randomUUID() }),
  'bills.list': async () => ({ filters: ['confirmed'] }),
  'bills.get': async () => ({ billId: randomUUID() }),
  'receivables.aging': async () => ({}),
  'payables.aging': async () => ({ asOf: '2026-01-31' }),
  'vat.summary': async () => ({ year: 2026, month: 1 }),
  'vat.recoverable_expenses': async () => ({ from: '2026-01-01', to: '2026-01-31' }),
  'cash.registers': async () => ({}),
  'cash.set_default_register': async () => ({ clientEventId: randomUUID(), registerId: randomUUID() }),
  'cash.create_register': async () => ({ clientEventId: randomUUID(), name: `Caisse ${uniq()}` }),
  'fiscal.set_company': async () => ({ id: A.companyId, kind: 'PRIVATE_ASSUJETTI', publicProcurement: true, turnoverCentimes: null, arfIssuedOn: null }),
  'fiscal.set_customer': async () => ({ id: customer, kind: 'PRIVATE_ASSUJETTI', publicProcurement: true, turnoverCentimes: null }),
  'fiscal.set_supplier': async () => ({ id: supplier, kind: 'PRIVATE_ASSUJETTI', arfIssuedOn: null }),
  'fiscal.set_sale_operation': async () => ({ id: randomUUID(), operation: 'GOODS' }),
  'fiscal.set_purchase_operation': async () => ({ id: randomUUID(), operation: 'GOODS' }),
  'payments.record': async () => ({ clientEventId: randomUUID(), customerId: customer, method: 'transfer', amountCentimes: 1000, paidOn: '2026-01-15' }),
  'supplier_payments.record': async () => ({ clientEventId: randomUUID(), supplierId: supplier, method: 'transfer', amountCentimes: 1000, paidOn: '2026-01-15' }),
  'credit_notes.create': async () => ({ clientEventId: randomUUID(), invoiceId: randomUUID(), lines: [{ invoiceLineId: randomUUID(), qty: 1 }] }),
  'bills.confirm': async () => ({ clientEventId: randomUUID(), billId: randomUUID() }),
  'credit_notes.post': async () => ({ clientEventId: randomUUID(), creditNoteId: randomUUID() }),
  'credit_notes.return_lots': async () => ({ invoiceId: randomUUID() }),
  'customer_open_items.add': async () => ({ clientEventId: randomUUID(), customerId: customer, reference: `OUV-${uniq()}`, amountCentimes: 1000, date: '2026-01-15' }),
  'supplier_open_items.add': async () => ({ clientEventId: randomUUID(), supplierId: supplier, reference: `OUVF-${uniq()}`, amountCentimes: 1000, date: '2026-01-15' }),
  'payments.set_status': async () => ({ clientEventId: randomUUID(), paymentId: randomUUID(), status: 'cleared', statusOn: '2026-01-15' }),
  // 1485: endorsed / protest / bounced then settled (unknown ids -> not_found past the guard).
  'payments.endorse': async () => ({ clientEventId: randomUUID(), paymentId: randomUUID(), supplierId: supplier, endorsedOn: '2026-01-15', allocations: [] }),
  'payments.return_endorsement': async () => ({ clientEventId: randomUUID(), paymentId: randomUUID(), returnedOn: '2026-01-15' }),
  // 1601: customer refunds (a customer with no credit -> refund_above_credit, an unknown refund -> not_found, past the guard).
  'customer_refunds.options': async () => ({ customerId: customer }),
  'customer_refunds.list': async () => ({}),
  'customer_refunds.record': async () => ({ clientEventId: randomUUID(), customerId: customer, method: 'transfer', amountCentimes: 1000, refundedOn: '2026-01-15' }),
  'customer_refunds.cancel': async () => ({ clientEventId: randomUUID(), refundId: randomUUID(), cancelledOn: '2026-01-15', reason: 'Erreur' }),
  'payments.protest': async () => ({ clientEventId: randomUUID(), paymentId: randomUUID(), protestOn: '2026-01-15', costCentimes: 0 }),
  'payments.settle_bounced': async () => ({ clientEventId: randomUUID(), paymentId: randomUUID(), settledByPaymentId: randomUUID() }),
  'supplier_payments.set_status': async () => ({ clientEventId: randomUUID(), paymentId: randomUUID(), status: 'bounced', statusOn: '2026-01-15' }),
  'bills.reject': async () => ({ billId: randomUUID() }),
  // 1300: proposed customer payments (unknown proposal -> not_found past the guard).
  'payments.propose': async () => ({ clientEventId: randomUUID(), customerId: customer, method: 'transfer', amountCentimes: 1000, paidOn: '2026-01-15' }),
  'payments.proposals': async () => ({}),
  'payments.proposal_get': async () => ({ proposalId: randomUUID() }),
  'payments.confirm_proposal': async () => ({ clientEventId: randomUUID(), proposalId: randomUUID() }),
  'payments.reject_proposal': async () => ({ proposalId: randomUUID() }),
  // 0242: expenses and cash ops (unknown ids -> not_found after the permission check).
  'expenses.list': async () => ({}),
  'expenses.get': async () => ({ id: randomUUID() }),
  'expenses.confirm': async () => ({ clientEventId: randomUUID(), expenseId: randomUUID() }),
  'expenses.reject': async () => ({ expenseId: randomUUID() }),
  'expenses.cancel': async () => ({ clientEventId: randomUUID(), expenseId: randomUUID(), reason: 'test' }),
  'expenses.categories': async () => ({}),
  'expenses.habit': async () => ({ expenseId: randomUUID() }),
  'expenses.create_category': async () => ({ name: `Categorie ${uniq()}` }),
  'cash.move': async () => ({ clientEventId: randomUUID(), registerId: randomUUID(), kind: 'from_bank', amountCentimes: 100, occurredOn: '2026-01-15' }),
  'cash.count': async () => ({ clientEventId: randomUUID(), registerId: randomUUID(), countedCentimes: 0 }),
  'cash.bank_balance_set': async () => ({ clientEventId: randomUUID(), asOf: '2026-01-15', amountCentimes: 100 }),
  // Ledger Task 14 (0230-0243): reads, and writes on unknown ids (not_found / invalid_event past the permission check).
  'ledger.od_drafts': async () => ({}),
  'ledger.accounts': async () => ({}),
  'ledger.journals': async () => ({}),
  'ledger.entries': async () => ({ from: '2026-01-01', to: '2026-01-31' }),
  'ledger.entry_get': async () => ({ id: randomUUID() }),
  'ledger.account_lines': async () => ({ accountId: randomUUID(), from: '2026-01-01', to: '2026-01-31' }),
  'ledger.bank_reconciliation': async () => ({}),
  'ledger.bank_lines': async () => ({}),
  'ledger.trial_balance': async () => ({ from: '2026-01-01', to: '2026-01-31' }),
  'ledger.partner_ledger': async () => ({ kind: 'customer', partnerId: randomUUID(), from: '2026-01-01', to: '2026-01-31' }),
  'ledger.balance_sheet': async () => ({ asOf: '2026-01-31' }),
  'ledger.cpc': async () => ({ from: '2026-01-01', to: '2026-01-31' }),
  'ledger.vat_return': async () => ({ year: 2026, period: 1 }),
  'ledger.vat_history': async () => ({}),
  'ledger.vat_review': async () => ({ year: 2026, period: 1, kind: 'monthly' }),
  'ledger.vat_deductions': async () => ({ year: 2026, period: 1 }),
  'ledger.vat_deductions_csv': async () => ({ year: 2026, period: 1 }),
  'ledger.vat_declare': async () => ({ clientEventId: randomUUID(), year: 2026, period: 1, kind: 'monthly', revision: 'a'.repeat(64) }),
  'ledger.opening_vat_set': async () => ({ clientEventId: randomUUID(), kind: 'invoice', documentId: randomUUID(), vatCentimes: 0, rateBp: 2000 }),
  'ledger.periods': async () => ({}),
  'ledger.checks': async () => ({}),
  'ledger.partner_checks': async () => ({ kind: 'customer' }),
  'ledger.close_checklist': async () => ({ fiscalYearId: randomUUID() }),
  'ledger.rules': async () => ({}),
  'ledger.settings': async () => ({}),
  'ledger.account_save': async () => ({ id: randomUUID(), fields: { name: 'Sonde' } }),
  'ledger.rule_save': async () => ({ key: 'customers', accountId: randomUUID() }),
  'ledger.settings_save': async () => ({ fields: { penaltyVatDue: true } }),
  'ledger.item_nature_set': async () => ({ clientEventId: randomUUID(), itemId: randomUUID(), nature: 'goods' }),
  'ledger.bill_line_account_set': async () => ({ clientEventId: randomUUID(), lineId: randomUUID(), accountId: randomUUID() }),
  'ledger.document_option_set': async () => ({ clientEventId: randomUUID(), targetType: 'invoice', targetId: randomUUID(), option: 'credit_note_reason', value: 'return' }),
  'ledger.vat_withholding_record': async () => ({ clientEventId: randomUUID(), invoiceId: randomUUID(), amountCentimes: 100, withheldOn: '2026-01-15', certificateRef: 'CERT-1' }),
  'ledger.vat_withholding_cancel': async () => ({ clientEventId: randomUUID(), id: randomUUID(), reason: 'test' }),
  'ledger.od_draft_create': async () => ({ clientEventId: randomUUID(), date: '2025-03-11', debitAccountId: randomUUID(), creditAccountId: randomUUID(), amountCentimes: 100 }),
  'ledger.post_manual': async () => ({
    clientEventId: randomUUID(),
    journal: 'OD',
    date: '2026-01-15',
    label: 'Sonde',
    lines: [
      { account: '6111', debit: 100 },
      { account: '5141', credit: 100 },
    ],
  }),
  'ledger.reverse': async () => ({ clientEventId: randomUUID(), entryId: randomUUID(), date: '2026-01-15', reason: 'test' }),
  'ledger.period_lock': async () => ({ clientEventId: randomUUID(), year: 2026, month: 1 }),
  'ledger.period_unlock': async () => ({ clientEventId: randomUUID(), year: 2026, month: 1, reason: 'test' }),
  'ledger.year_close': async () => ({ clientEventId: randomUUID(), fiscalYearId: randomUUID() }),
  'ledger.year_reopen': async () => ({ clientEventId: randomUUID(), fiscalYearId: randomUUID(), reason: 'test' }),
  'ledger.activate_check': async () => ({ booksStart: '2026-01-01', recoversVat: false }),
  'ledger.activate': async () => ({ clientEventId: randomUUID(), booksStart: '2026-01-01', recoversVat: false }),
  'ledger.pause': async () => ({}),
  'ledger.resume': async () => ({ clientEventId: randomUUID() }),
  'contracts.holdback_release': async () => ({ clientEventId: randomUUID(), holdbackId: randomUUID(), releasedOn: '2026-01-15' }),
  // Step A3 (0074 / 0075): unknown ids -> not_found after the permission check.
  'company.set_invoicing_live': async () => ({ on: false }),
  'company.ack_invoicing_notice': async () => ({}),
  // 0175: on -> no change (the pack stays on for the rest of the matrix)
  'company.set_construction_pack': async () => ({ on: true }),
  'company.set_invoice_number_format': async () => ({ format: '{kind_prefix}-{year}-{number:0000}' }),
  // 1162 (Gate 2): year 2099 with nextNumber 1 is a no-op (no counter row created, current year untouched).
  'company.set_invoice_start_number': async () => ({ year: 2099, nextNumber: 1 }),
  'company.invoice_numbering': async () => ({}),
  // 0727: the seeded company is on 'ttc' (db/src/seed.ts): the same basis again changes nothing (or basis_locked).
  'company.set_cost_basis': async () => ({ clientEventId: randomUUID(), basis: 'ttc' }),
  'payments.allocate': async () => ({ clientEventId: randomUUID(), paymentId: randomUUID(), documentId: randomUUID(), amountCentimes: 1 }),
  'supplier_payments.allocate': async () => ({ clientEventId: randomUUID(), paymentId: randomUUID(), documentId: randomUUID(), amountCentimes: 1 }),
  'payments.release_allocation': async () => ({ clientEventId: randomUUID(), allocationId: randomUUID() }),
  'supplier_payments.release_allocation': async () => ({ clientEventId: randomUUID(), allocationId: randomUUID() }),
  'bills.propose': async () => ({ clientEventId: randomUUID(), header: { supplierId: supplier, supplierRef: `P-${uniq()}` } }),
  'bills.update': async () => ({ billId: randomUUID(), header: { supplierRef: 'X' } }),
  'bills.attach_file': async () => ({ billId: randomUUID(), fileId: randomUUID() }),
  'bills.request_check': async () => ({ billId: randomUUID() }),
  'suppliers.list': async () => ({ groupBy: 'city' }),
  'purchase_orders.list': async () => ({ groupBy: 'status' }),
  'purchase_orders.get': async () => ({ purchaseOrderId: randomUUID() }),
  'purchase_orders.kpis': async () => ({}),
  'purchase_orders.aggregate': async () => ({ rows: 'item', cols: 'status', filters: ['to_receive'] }),
  'purchase_orders.calendar': async () => ({ dateFrom: '2020-01-01', dateTo: '2020-03-01', filters: ['mine'] }),
  'items.purchase_history': async () => ({ itemId: cat.wood }),
  'receipts.list': async () => ({ filters: ['needs_check'] }),
  // L3 stock (2026-11-26)
  'stock_counts.list': async () => ({}),
  'stock_counts.get': async () => ({ countId: randomUUID() }),
  'stock_counts.lines': async () => ({ countId: randomUUID() }),
  'stock_counts.area_options': async () => ({}),
  'stock.first_count_progress': async () => ({}),
  'stock_counts.start': async () => ({ clientEventId: randomUUID(), locationId: randomUUID() }),
  'stock_counts.save_lines': async () => ({ countId: randomUUID(), lines: [{ lineId: randomUUID(), countedQtyBase: 1 }] }),
  'stock_counts.refresh_line': async () => ({ countId: randomUUID(), lineId: randomUUID() }),
  'stock_counts.cancel': async () => ({ countId: randomUUID() }),
  'stock_counts.post': async () => ({ clientEventId: randomUUID(), countId: randomUUID() }),
  'items.set_stock_settings': async () => ({ itemId: randomUUID(), minQtyBase: null, tracksBatches: false }),
  'stock_lots.list': async () => ({}),
  'supplier_returns.list': async () => ({}),
  'supplier_returns.get': async () => ({ returnId: randomUUID() }),
  'supplier_returns.remaining': async () => ({ receiptId: randomUUID() }),
  'supplier_returns.credit_links': async () => ({ billId: randomUUID() }),
  'supplier_returns.create': async () => ({ clientEventId: randomUUID(), receiptId: randomUUID(), lines: [{ receiptLineId: randomUUID(), qtyBase: 1 }] }),
  'supplier_returns.update': async () => ({ returnId: randomUUID(), lines: [{ receiptLineId: randomUUID(), qtyBase: 1 }] }),
  'supplier_returns.post': async () => ({ clientEventId: randomUUID(), returnId: randomUUID() }),
  'supplier_returns.cancel': async () => ({ clientEventId: randomUUID(), returnId: randomUUID(), reason: 'probe' }),
  'supplier_returns.link_credit_note': async () => ({ billId: randomUUID(), links: [{ lineId: randomUUID(), supplierReturnLineId: null }] }),
  'receipts.get': async () => ({ receiptId: randomUUID() }),
  'purchase_orders.create': async () => ({
    clientEventId: randomUUID(),
    supplierId: supplier,
    lines: [{ itemId: cat.wood, unitId: cat.piece, qty: 1, lineTotalCentimes: 1000, vatCentimes: 0 }],
  }),
  'purchase_orders.update': async () => ({ clientEventId: randomUUID(), purchaseOrderId: randomUUID(), lines: [] }),
  'purchase_orders.send': async () => ({ clientEventId: randomUUID(), purchaseOrderId: randomUUID() }),
  'purchase_orders.cancel': async () => ({ clientEventId: randomUUID(), purchaseOrderId: randomUUID() }),
  'purchase_orders.close': async () => ({ purchaseOrderId: randomUUID() }),
  'purchase_orders.set_supplier_ref': async () => ({ purchaseOrderId: randomUUID(), supplierRef: 'REF-1' }),
  'purchase_orders.remaining': async () => ({ purchaseOrderId: randomUUID() }),
  'receipts.draft': async () => ({ clientEventId: randomUUID(), lines: [{ itemId: cat.wood, qty: 1 }] }),
  'receipts.update': async () => ({ clientEventId: randomUUID(), receiptId: randomUUID() }),
  'receipts.post': async () => ({ clientEventId: randomUUID(), receiptId: randomUUID() }),
  'receipts.set_allocation': async () => ({ clientEventId: randomUUID(), drafts: [{ id: randomUUID(), version: 0 }], allocate: false }),
  'receipts.cancel': async () => ({ clientEventId: randomUUID(), receiptId: randomUUID(), reason: 'probe' }),
  'stock.transfer': async () => ({ clientEventId: randomUUID(), itemId: cat.wood, fromLocationId: cat.warehouse, toLocationId: cat.vehicle, qtyBase: 1 }),
  'stock.transfer_batch': async () => ({ clientEventId: randomUUID(), fromLocationId: cat.warehouse, toLocationId: cat.vehicle, lines: [{ itemId: cat.wood, qtyBase: 1 }] }),
  'stock.scrap': async () => ({ clientEventId: randomUUID(), itemId: cat.wood, fromLocationId: cat.warehouse, qtyBase: 1, reason: 'probe' }),
  'stock.revalue': async () => ({ clientEventId: randomUUID(), itemId: randomUUID(), expectedTotalValueCentimes: 0, newTotalValueCentimes: 1, reason: 'probe' }),
  'stock.reverse': async () => ({ clientEventId: randomUUID(), movementId: randomUUID(), reason: 'probe' }),
  'stock.count': async () => ({ clientEventId: randomUUID(), itemId: cat.screw, locationId: cat.damaged, countedQtyBase: 0 }),
  'stock.on_hand': async () => ({ groupBy: 'location', filters: ['in_stock'] }),
  'stock.by_location': async () => ({ itemIds: [cat.wood] }),
  'stock.items': async () => ({ filters: ['below_min'], sort: { field: 'value', dir: 'desc' } }),
  'stock.reorder': async () => ({}),
  'stock.moves': async () => ({ groupBy: 'type', filters: ['corrections'] }),
  'stock.openings': async () => ({}),
  'transfers.list': async () => ({ groupBy: 'to_location' }),
  'transfers.get': async () => ({ transferId: randomUUID() }),
  'batches.list': async () => ({ filters: ['in_stock'] }),
  'batches.suggest': async () => ({ itemId: cat.wood, locationId: cat.warehouse, qtyBase: 1 }),
  'runs.list': async () => ({ groupBy: 'product' }),
  'runs.get': async () => ({ runId: randomUUID() }),
  'products.get': async () => ({ productId: randomUUID() }),
  'items.get': async () => ({ itemId: randomUUID() }),
  'usages.reverse': async () => {
    const u = await usage();
    await t.asUser(ownerCtx(), (q) => q('SELECT app.confirm_material_usage($1)', [u]));
    return { usageId: u, reason: 'probe' };
  },
  // Drive (0064): an owner folder without rules (every drive code holder writes there), a fresh owner
  // document per call. create / new_version use an owner file: for another role the database answers
  // invalid_event (a file is used by the person who uploaded it), which is past the guard.
  'drive_folders.list': async () => ({ includeArchived: true }),
  'drive_actions.list': async () => ({ folderId: await driveFolder(), config: false }),
  'drive_actions.save': async () => ({
    clientEventId: randomUUID(), folderId: await driveFolder(), label: `Classement ${uniq()}`, destinationId: await newDriveFolder(), tagId: null,
  }),
  'drive_actions.run': async () => ({
    clientEventId: randomUUID(), documentId: await driveDoc(), revision: 1,
    actionId: await asOwner(`SELECT app.drive_save_workspace_action_once(gen_random_uuid(), $1, NULL, 0, $2, $3, NULL, true)::text AS id`,
      [await driveFolder(), `Classement ${uniq()}`, await newDriveFolder()]),
  }),
  'drive_folders.get': async () => ({ id: await driveFolder() }),
  'drive_folders.roles': async () => ({}),
  'drive_folders.save': async () => ({ clientEventId: randomUUID(), name: `Dossier ${uniq()}`, parentId: await driveFolder() }),
  'drive_folders.move': async () => ({ id: await newDriveFolder(), parentId: await driveFolder() }),
  'drive_folders.archive': async () => ({ id: await newDriveFolder(), archived: true }),
  'drive_folders.set_access': async () => ({ folderId: await newDriveFolder(), rules: [{ roleId: A.roleIds.ventes, level: 'read' }] }),
  'drive_documents.list': async () => ({ groupBy: 'folder', filters: ['unlinked'], search: { field: 'name', text: 'probe' } }),
  'drive_documents.aggregate': async () => ({ trashed: false }),
  'drive_documents.get': async () => ({ id: await driveDoc() }),
  'drive_documents.create': async () => ({ clientEventId: randomUUID(), folderId: await driveFolder(), name: 'Probe', fileId: await driveFile() }),
  'drive_documents.new_version': async () => ({ clientEventId: randomUUID(), documentId: await driveDoc(), fileId: await driveFile() }),
  'drive_documents.rename': async () => ({ id: await driveDoc(), name: 'Renamed' }),
  'drive_documents.set_details': async () => ({ id: await driveDoc(), docType: 'attestation_fiscale', issuedOn: '2026-01-01', expiresOn: '2026-12-31' }),
  'drive_documents.move': async () => ({ id: await driveDoc(), folderId: await newDriveFolder() }),
  'drive_documents.set_tags': async () => ({ id: await driveDoc(), tagIds: [] }),
  'drive_documents.link': async () => ({ id: await driveDoc(), recordType: 'item', recordId: cat.wood }),
  'drive_documents.unlink': async () => ({ id: await driveDoc() }),
  'drive_documents.lock': async () => ({ id: await driveDoc(), locked: true }),
  'drive_documents.trash': async () => ({ id: await driveDoc() }),
  'drive_documents.restore': async () => ({ id: await driveDoc() }),
  'drive_documents.delete_permanently': async () => ({ id: await driveDoc(), confirmPermanent: true }),
  'drive_versions.list': async () => ({ documentId: await driveDoc() }),
  'drive_versions.restore': async () => {
    const d = await driveDoc();
    await asOwner('SELECT app.drive_new_version_once(gen_random_uuid(), $1, $2, NULL)::text AS id', [d, await driveFile()]);
    return { clientEventId: randomUUID(), documentId: d, versionNo: 1 };
  },
  'drive_tags.list': async () => ({}),
  'drive_tags.save': async () => ({ categoryId: await driveTagCategory(), name: `Tag ${uniq()}` }),
  'drive_tags.save_category': async () => ({ name: `Cat ${uniq()}` }),
  'drive_events.list': async () => ({ limit: 5 }),
  'drive.usage': async () => ({}),
  'drive.record_documents': async () => ITEM(),
  'drive.retention': async () => ({}),
  'drive.set_retention': async () => ({ binDays: 30 }),
  // Chantiers (0079)
  'chantiers.list': async () => ({ groupBy: 'city', filters: ['active'], search: { field: 'name', text: 'chantier' } }),
  'chantiers.aggregate': async () => ({ rows: 'status', filters: ['mine'] }),
  'chantiers.get': async () => ({ projectId: await site() }),
  'chantiers.create': async () => ({ clientEventId: randomUUID(), name: `Chantier ${uniq()}`, lots: ['GO'] }),
  'chantiers.update': async () => ({ projectId: await site(), fields: { city: 'Fès' } }),
  'chantiers.set_members': async () => ({ projectId: await newSite(), members: [] }),
  'chantiers.progress': async () => ({ projectId: await site() }),
  'chantiers.costs_by_lot': async () => ({ projectId: await site() }),
  'chantiers.assign_lot': async () => ({ projectId: await site(), source: 'stock_movement', sourceId: randomUUID(), lotId: null }),
  'project_lots.list': async () => ({ projectId: await site() }),
  'project_lots.save': async () => ({ projectId: await site(), name: `Lot ${uniq()}` }),
  'project_lots.set_progress': async () => {
    await site();
    const lot = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM project_lots WHERE project_id = $1 AND no = 1', [siteId])))[0]!.id;
    return { lotId: lot, progressBp: 5000 };
  },
  'site_requests.list': async () => ({ groupBy: 'status', filters: ['demande'], search: { field: 'text', text: 'ciment' } }),
  'site_requests.get': async () => ({ requestId: await siteRequest() }),
  'site_requests.draft': async () => ({ clientEventId: randomUUID(), projectId: await site(), lines: [{ text: 'Ciment', qty: 1 }] }),
  'site_requests.decide': async () => ({ requestId: await siteRequest(), decision: 'refuse', note: 'probe' }),
  'site_requests.to_purchase_order': async () => ({
    clientEventId: randomUUID(),
    requestId: await siteRequest(),
    supplierId: supplier,
    lines: [{ itemId: cat.wood, unitId: cat.piece, qty: 1, lineTotalCentimes: 1000, vatCentimes: 0 }],
  }),
  'site_requests.to_transfer': async () => ({
    clientEventId: randomUUID(),
    requestId: await siteRequest(),
    fromLocationId: cat.warehouse,
    lines: [{ itemId: cat.wood, qtyBase: 1 }],
  }),
  'site_stock.use': async () => ({ clientEventId: randomUUID(), projectId: await site(), itemId: cat.wood, qtyBase: 1 }),
  'site_stock.count': async () => ({ clientEventId: randomUUID(), projectId: await site(), itemId: cat.wood, countedQtyBase: 0 }),
  // 0104: a receipt id nobody has: past the guard -> not_found.
  'site_stock.cancel_direct_receipt': async () => ({ clientEventId: randomUUID(), receiptId: randomUUID(), reason: 'probe' }),
  // Projets (0066)
  'projects.list': async () => ({ filters: ['open', 'mine'], groupBy: 'status', search: { field: 'name', text: 'projet' }, tagId: await pjTag() }),
  'projects.aggregate': async () => ({}),
  'projects.get': async () => ({ projectId: await pjProject() }),
  'projects.create': async () => ({ clientEventId: randomUUID(), name: `Projet ${uniq()}`, customerId: customer, tagIds: [await pjTag()] }),
  'projects.update': async () => ({ projectId: await pjProject(), fields: { description: 'Probe', allocatedMinutes: 60 } }),
  'projects.collaborators': async () => ({ projectId: await pjProject(), q: null }),
  'projects.set_collaborator': async () => ({ projectId: randomUUID(), clientEventId: randomUUID(), userId: randomUUID(), revision: 0, assigned: true }),
  'projects.set_filing': async () => ({ projectId: randomUUID(), clientEventId: randomUUID(), action: 'archive', version: 0 }),
  'projects.set_health': async () => ({ projectId: await pjProject(), health: 'on_track' }),
  'projects.accept': async () => ({ projectId: await newProject(), salePriceCentimes: 120000, saleVatCentimes: 20000 }),
  'projects.close': async () => ({ projectId: await acceptedProject() }),
  'projects.cancel': async () => ({ projectId: await newProject(), reason: 'Probe' }),
  'projects.reopen': async () => {
    const p = await acceptedProject();
    await asOwner(`SELECT app.close_project($1)::text AS id`, [p]);
    return { projectId: p };
  },
  'projects.sheet': async () => ({ projectId: await pjProject() }),
  'projects.cost_lines': async () => ({ projectId: await pjProject() }),
  'projects.set_cost_kind': async () => ({ source: 'expense', id: randomUUID(), kind: 'transport' }),
  'projects.journal': async () => ({ projectId: await pjProject(), limit: 5 }),
  'project_tags.list': async () => ({}),
  'project_tags.save': async () => ({ name: `Tag ${uniq()}`, color: 2 }),
  'task_stages.list': async () => ({ projectId: await pjProject() }),
  'task_stages.save': async () => ({ projectId: await pjProject(), id: await pjStage(2), name: 'En cours' }),
  // The current order reversed: every call really moves the stages.
  'task_stages.reorder': async () => {
    const p = await pjProject();
    const ids = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM project_task_stages WHERE project_id = $1 ORDER BY position DESC', [p]))).map(
      (r) => r.id,
    );
    return { projectId: p, stageIds: ids };
  },
  'tasks.list': async () => ({ filters: ['open', 'late'], groupBy: 'stage', search: { field: 'title', text: 'probe' }, projectId: await pjProject() }),
  'tasks.aggregate': async () => ({ projectId: await pjProject() }),
  'tasks.calendar': async () => ({ from: '2026-01-01', to: '2026-03-31' }),
  'tasks.get': async () => ({ taskId: await pjTask() }),
  'tasks.create': async () => ({ clientEventId: randomUUID(), projectId: await pjProject(), title: 'Probe', deadline: '2026-12-01', assigneeIds: [prod.e1] }),
  'tasks.update': async () => ({ taskId: await pjTask(), fields: { priority: 1, plannedMinutes: 90 } }),
  'tasks.set_stage': async () => {
    const task = await pjTask();
    return { taskId: task, stageId: await pjStage(2) };
  },
  'tasks.set_state': async () => ({ taskId: await pjTask(), state: 'approved' }),
  'tasks.assign': async () => ({ taskId: await pjTask(), employeeIds: [prod.e1, prod.e2] }),
  'tasks.archive': async () => ({ taskId: await pjTask(), archived: true }),
  'timesheets.list': async () => ({ filters: ['draft', 'overlap'], groupBy: 'employee', search: { field: 'employee', text: 'e' } }),
  'timesheets.aggregate': async () => ({ from: '2026-01-01', to: '2026-12-31' }),
  'timesheets.log': async () => ({ clientEventId: randomUUID(), employeeId: prod.e1, projectId: await pjProject(), workDate: '2026-03-03', minutes: 45 }),
  'timesheets.update': async () => ({ lineId: await pjLine(), fields: { minutes: 50, note: 'Probe' } }),
  'timesheets.delete_draft': async () => ({ lineId: await pjLine() }),
  'timesheets.validate': async () => ({ lineIds: [await pjLine()] }),
  // Pointage (0080)
  'attendance.sheet_get': async () => ({ projectId: await site(), workDate: await attDay() }),
  'attendance.sheet_save': async () => ({ clientEventId: randomUUID(), projectId: await site(), workDate: await attDay(), days: [] }),
  'attendance.sheet_sign': async () => ({ clientEventId: randomUUID(), sheetId: await attSheet() }),
  'attendance.sheet_validate': async () => ({ sheetId: randomUUID() }),
  'attendance.sheet_reject': async () => ({ sheetId: randomUUID(), note: 'probe' }),
  'attendance.day_correct': async () => ({ clientEventId: randomUUID(), dayId: randomUUID(), state: null, reason: 'probe' }),
  'attendance.list': async () => ({ statuses: ['brouillon'] }),
  'attendance.my_sites': async () => ({}),
  'attendance.month': async () => ({ year: 2026, month: 3 }),
  'attendance.without_cnss': async () => ({ year: 2026, month: 3 }),
  'attendance.export': async () => ({ year: 2026, month: 3 }),
  'workers.propose': async () => ({ clientEventId: randomUUID(), projectId: await site(), displayName: 'Probe', facePhotoPath: fileRef(), idFileId: randomUUID() }),
  'workers.proposals': async () => ({ statuses: ['propose'] }),
  'workers.accept': async () => ({ proposalId: randomUUID(), idNumber: 'ZZ999999' }),
  'workers.reject': async () => ({ proposalId: randomUUID(), note: 'probe' }),
  'workers.delete_id_number': async () => ({ proposalId: randomUUID() }),
  'workers.list': async () => ({}),
  'workers.save': async () => ({ id: prod.e1, trade: 'Maçon' }),
  'workers.identity_check': async () => ({ checkId: randomUUID() }),
  // Marchés publics (0068)
  'tenders.list': async () => ({ filters: ['open', 'mine'], groupBy: 'stage', search: { field: 'reference', text: 'ao' } }),
  'tenders.aggregate': async () => ({}),
  'tenders.calendar': async () => ({ from: '2030-11-01', to: '2030-12-31' }),
  'tenders.get': async () => ({ tenderId: await mpTender() }),
  'tenders.create': async () => ({ clientEventId: randomUUID(), reference: `AO ${uniq()}`, buyerName: 'Commune', object: 'Probe', nature: 'travaux' }),
  'tenders.update': async () => ({ tenderId: await mpTender(), fields: { place: `Probe ${uniq()}` } }),
  'tenders.set_stage': async () => ({ tenderId: await mpTender(), stage: 'etude' }),
  'tenders.decide_go': async () => ({ tenderId: await newTender(), go: true }),
  'tenders.request_check': async () => ({ tenderId: await mpTender() }),
  'tenders.mark_submitted': async () => ({ clientEventId: randomUUID(), tenderId: await newTender() }),
  'tenders.mark_won': async () => ({ tenderId: await mpTender() }),
  'tenders.mark_lost': async () => ({ tenderId: await mpTender(), reason: 'Probe' }),
  'tenders.cancel': async () => ({ tenderId: await newTender(), reason: 'Probe' }),
  'tenders.set_buyer': async () => ({ tenderId: await newTender(), customerId: customer }),
  'tenders.bid_price_help': async () => ({ tenderId: await mpTender() }),
  'tender_history.add_public': async () => ({
    clientEventId: randomUUID(),
    decidedOn: '2026-01-10',
    nature: 'travaux',
    buyerName: 'Commune',
    object: `Probe ${uniq()}`,
    estimateCentimes: 100_000,
    winningAmountCentimes: 90_000,
  }),
  'company.bid_price_help_status': async () => ({}),
  'company.set_bid_price_help': async () => ({ on: false }),
  'public_buyers.set': async () => ({ customerId: customer, isPublicBuyer: true, buyerType: 'etat' }),
  'public_buyers.list': async () => ({}),
  'tender_lots.save': async () => ({ tenderId: await mpTender(), lotNo: ++mpLotNo, object: 'Lot' }),
  'tender_lots.delete': async () => ({ lotId: await mpLot() }),
  'tender_requirements.list': async () => ({ tenderId: await mpTender() }),
  'tender_requirements.save': async () => ({ tenderId: await mpTender(), fields: { envelope: 'technique', label: `Probe ${uniq()}` } }),
  'tender_requirements.delete': async () => ({ requirementId: await mpReq() }),
  'tender_requirements.attach': async () => ({ requirementId: await mpReq(), documentId: null }),
  'tender_requirements.apply_template': async () => ({ tenderId: await mpTender() }),
  'tender_templates.list': async () => ({ nature: 'travaux' }),
  'tender_templates.save': async () => ({ fields: { nature: 'services', envelope: 'technique', label: `Probe ${uniq()}` } }),
  'tender_lines.list': async () => ({ tenderId: await mpTender() }),
  'tender_lines.save': async () => ({ tenderId: await mpTender(), fields: { designation: 'Probe', quantity: 2 } }),
  'tender_lines.delete': async () => ({ lineId: await mpLine() }),
  'tender_lines.import': async () => ({ tenderId: await mpTender(), lines: [{ designation: 'Probe' }] }),
  'tender_lines.price_from_estimate': async () => ({ lineId: await mpLine(), marginBp: 1000 }),
  'guarantees.list': async () => ({ filters: ['to_set_up', 'active'], groupBy: 'status', search: { field: 'bank', text: 'b' } }),
  'guarantees.get': async () => ({ guaranteeId: await mpGuarantee() }),
  'guarantees.save': async () => ({ clientEventId: randomUUID(), guaranteeId: await mpGuarantee(), fields: { bank: 'Banque' } }),
  'guarantees.request_release': async () => ({ guaranteeId: await mpGuarantee(true) }),
  'guarantees.mark_released': async () => ({ guaranteeId: await mpGuarantee(true) }),
  'guarantees.mark_called': async () => ({ guaranteeId: await mpGuarantee(true), note: 'Probe' }),
  'guarantees.request_check': async () => ({ guaranteeId: await mpGuarantee(true) }),
  // MP3 contracts (0130-0134): unknown ids where the permission check is all that matters (a role
  // with the code gets 404 / a business answer); contracts.create makes a real contract.
  'contracts.list': async () => ({ filters: ['en_cours', 'public', 'late'], groupBy: 'status', search: { field: 'number', text: 'm' } }),
  'contracts.get': async () => ({ contractId: randomUUID() }),
  'contracts.dossier': async () => ({ contractId: randomUUID() }),
  'contracts.create_from_tender': async () => ({ clientEventId: randomUUID(), tenderId: randomUUID(), number: `M ${uniq()}`, approvalNotifiedOn: '2026-01-05', executionDays: 90 }),
  'contracts.create': async () => ({
    clientEventId: randomUUID(),
    number: `M ${uniq()}`,
    object: 'Probe',
    nature: 'travaux',
    clientKind: 'public',
    customerId: customer,
    approvalNotifiedOn: '2026-01-05',
    executionDays: 90,
    lines: [{ kind: 'prix', priceNo: '1', designation: 'Probe', unit: 'm3', quantity: 10, unitPriceCentimes: 5000, vatRateBp: 2000 }],
  }),
  'contracts.update': async () => ({ contractId: randomUUID(), fields: { object: 'Probe' } }),
  'contracts.update_terms': async () => ({ contractId: randomUUID(), terms: { paymentDays: 60 } }),
  'contracts.request_terms_check': async () => ({ contractId: randomUUID() }),
  'contracts.set_status': async () => ({ contractId: randomUUID(), status: 'resilie', note: 'Probe' }),
  'contract_term_sets.list': async () => ({}),
  'contract_term_sets.save': async () => ({ termSetId: randomUUID(), terms: { paymentDays: 60 } }),
  'contract_lines.list': async () => ({ contractId: randomUUID() }),
  'service_orders.list': async () => ({ contractId: randomUUID() }),
  'service_orders.save': async () => ({ clientEventId: randomUUID(), contractId: randomUUID(), fields: { kind: 'autre', notifiedOn: '2026-01-05' } }),
  'service_orders.delete': async () => ({ serviceOrderId: randomUUID() }),
  'amendments.list': async () => ({ contractId: randomUUID() }),
  'amendments.save': async () => ({ clientEventId: randomUUID(), contractId: randomUUID(), fields: { reason: 'Probe', amountChangeHtCentimes: 100 } }),
  'amendments.approve': async () => ({ amendmentId: randomUUID() }),
  'receptions.list': async () => ({ contractId: randomUUID() }),
  'receptions.save': async () => ({ clientEventId: randomUUID(), contractId: randomUUID(), kind: 'provisoire', fields: { receivedOn: '2026-06-01' } }),
  'contract_guarantees.save': async () => ({ clientEventId: randomUUID(), contractId: randomUUID(), kind: 'autre', fields: { amountCentimes: 100 } }),
  'attachements.list': async () => ({ contractId: randomUUID() }),
  'attachements.get': async () => ({ attachementId: randomUUID() }),
  'attachements.save': async () => ({ clientEventId: randomUUID(), contractId: randomUUID(), fields: { periodFrom: '2026-02-01', periodTo: '2026-02-28' } }),
  'attachements.file': async () => ({ attachementId: randomUUID() }),
  'attachements.accept': async () => ({ attachementId: randomUUID() }),
  'decomptes.list': async () => ({ filters: ['brouillon', 'public'], groupBy: 'contract', search: { field: 'contract', text: 'm' } }),
  'decomptes.get': async () => ({ decompteId: randomUUID() }),
  'decomptes.create': async () => ({ clientEventId: randomUUID(), contractId: randomUUID(), periodTo: '2026-02-28' }),
  'decomptes.save': async () => ({ decompteId: randomUUID(), fields: { penaltyDaysOurs: 0 } }),
  'decomptes.propose': async () => ({ decompteId: randomUUID() }),
  'decomptes.record_approved': async () => ({ decompteId: randomUUID(), approvedOn: '2026-03-10', buyerNetCumCentimes: 100 }),
  'decomptes.request_check': async () => ({ decompteId: randomUUID() }),
  'decomptes.create_invoice': async () => ({ clientEventId: randomUUID(), decompteId: randomUUID() }),
  'holdbacks.list': async () => ({ state: 'open' }),
  'public_payments.list': async () => ({ state: 'late' }),
  'payment_clocks.save': async () => ({ decompteId: randomUUID(), filedOn: '2026-03-01' }),
  'company_qualifications.list': async () => ({}),
  'company_qualifications.save': async () => ({ fields: { sectorCode: 'A', class: '3' } }),
  'company_qualifications.delete': async () => ({ qualificationId: await mpQual() }),
  'company_qualifications.request_check': async () => ({ qualificationId: await mpQual() }),
  'vault.expiring': async () => ({ withinDays: 30 }),
  // Notices (0135)
  'tender_notices.list': async () => ({ filters: ['travaux', 'not_followed'], search: { field: 'words', text: 'probe' } }),
  'tender_notices.get': async () => ({ noticeId: await noticeOf() }),
  'tender_notices.match_link': async () => ({
    portalUrl: 'https://www.marchespublics.gov.ma/index.php?page=entreprise.EntrepriseDetailsConsultation&refConsultation=424242&orgAcronyme=probe',
  }),
  'tender_notices.status': async () => ({}),
  'tenders.create_from_notice': async () => ({ clientEventId: randomUUID(), noticeId: await noticeOf() }),
  // Marchés recommendations (0180): the save always brings new content at the current rev (a real write).
  'marches_reco.profile_get': async () => ({}),
  'marches_reco.profile_save': async () => ({
    natures: ['travaux'],
    estimateMinCentimes: null,
    estimateMaxCentimes: null,
    cautionCeilingCentimes: null,
    minDays: 5,
    maxSameWeek: 2,
    weights: { mots: 1, qualification: 1, zone: 1, taille: 1, charge: 1, caution: 1, papiers: 1, historique: 1, retours: 1 },
    terms: [{ kind: 'domaine', label: `Probe ${uniq()}`, words: ['voirie'], regionCode: null }],
    expectedRev: (await t.asAdmin((q) => q<{ r: number }>('SELECT coalesce((SELECT rev FROM tender_reco_profiles WHERE company_id = $1), 0) AS r', [A.companyId])))[0]!.r,
  }),
  'marches_reco.list': async () => ({ scope: 'pour_vous', sort: 'recent', natures: ['travaux'] }),
  'marches_reco.get': async () => ({ noticeId: await noticeOf() }),
  // tender agent V1 (0697): the reading of a notice (null while marches_veille is off) and a report (refused not_found while off)
  'notice_ai.get': async () => ({ noticeId: await noticeOf() }),
  'notice_ai.report': async () => ({ noticeId: await noticeOf(), itemKey: 'trade:gros_oeuvre:-', reason: 'mauvais_metier' }),
  'marches_reco.mark': async () => ({ noticeId: await noticeOf(), mark: 'masque', reason: 'trop_loin' }),
  'marches_reco.unmark': async () => ({ noticeId: await noticeOf() }),
  'marches_reco.paper_alerts': async () => ({}),
  'marches_reco.capacity': async () => ({}),
  'marches_reco.digest': async () => ({}),
  'marches_reco.seen': async () => ({}),
  'marches_reco.similar': async () => ({ noticeId: await noticeOf() }),
  // Alertes (0182): personal; the owner's alert is another person's for every other role (404 not_found).
  'marches_reco.alerts_list': async () => ({}),
  'marches_reco.alert_save': async () => ({ clientEventId: randomUUID(), fields: { label: `Probe ${uniq()}`, words: ['voirie'] } }),
  'marches_reco.alert_delete': async () => ({ alertId: await recoAlert() }),
  'marches_reco.alert_open': async () => ({ alertId: await recoAlert() }),
  // Analyse (0181)
  'marches_reco.history_list': async () => ({ filters: ['perdu', 'travaux'], groupBy: 'result', search: { field: 'words', text: 'probe' } }),
  'marches_reco.history_save': async () => ({ clientEventId: randomUUID(), fields: HISTORY_PROBE }),
  'marches_reco.history_import': async () => ({ clientEventId: randomUUID(), rows: [HISTORY_PROBE] }),
  'marches_reco.history_delete': async () => ({ entryId: await historyEntry() }),
  'marches_reco.patterns': async () => ({}),
  'marches_reco.price_position': async () => ({}),
  'marches_reco.overview': async () => ({}),
  'marches_reco.market': async () => ({}),
  'marches_reco.contracts': async () => ({}),
  // Messages (1628): an unknown chat, the right is what matters; open and group_create make real ones
  'company.team_chat': async () => ({}),
  'company.set_team_chat': async () => ({ on: true }),
  'team_chat.state': async () => ({}),
  'team_chat.people': async () => ({}),
  'team_chat.list': async () => ({}),
  'team_chat.get': async () => ({ chatId: randomUUID() }),
  'team_chat.thread': async () => ({ chatId: randomUUID() }),
  // a new colleague each time: opening a chat that exists writes nothing, and works for a read-only company too
  'team_chat.open': async () => ({ userId: await member(A.roleIds.finance) }),
  'team_chat.group_create': async () => ({ title: `Groupe ${uniq()}`, userIds: [A.userIds.finance], clientEventId: randomUUID() }),
  'team_chat.group_rename': async () => ({ chatId: randomUUID(), title: 'Probe' }),
  'team_chat.group_add': async () => ({ chatId: randomUUID(), userIds: [A.userIds.finance] }),
  'team_chat.group_remove': async () => ({ chatId: randomUUID(), userId: A.userIds.finance }),
  'team_chat.send': async () => ({ chatId: randomUUID(), clientEventId: randomUUID(), body: 'Probe' }),
  'team_chat.delete': async () => ({ messageId: randomUUID() }),
  'team_chat.read': async () => ({ chatId: randomUUID(), seq: '1' }),
  'team_chat.monitor_list': async () => ({}),
  'team_chat.monitor_thread': async () => ({ chatId: randomUUID() }),
  'team_chat.monitor_log': async () => ({}),
  'team_chat.work': async () => ({}),
  'team_chat.work_people': async () => ITEM(),
  'team_chat.work_read': async () => ITEM(),
  'team_chat.push_key': async () => ({}),
  'team_chat.push_on': async () => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${uniq()}`, p256dh: `B${'A'.repeat(86)}`, auth: 'A'.repeat(22), lang: 'fr' }),
  // 1635: unknown contacts, the right is what matters
  'contact_sources.status': async () => ({}),
  'contact_sources.list': async () => ({ view: 'new' }),
  'contact_sources.import': async () => ({ rows: [{ name: 'Essai', company: '', phones: ['0661000001'], emails: [], city: '' }] }),
  'contact_sources.edit': async () => ({ id: crypto.randomUUID(), name: 'Essai', companyName: '', phone: '', email: '', city: '' }),
  'contact_sources.sort': async () => ({ ids: [crypto.randomUUID()], as: 'ignore' }),
  'contact_sources.refresh': async () => ({}),
  'assistant_alerts.get': async () => ({}),
  'assistant_alerts.today': async () => ({}),
  'assistant_alerts.set': async () => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${uniq()}`, p256dh: `B${'A'.repeat(86)}`, auth: 'A'.repeat(22), lang: 'fr', marches: false, business: false, hello: false }),
  // Marchés > Dossiers (1627): unknown folders, the right is what matters; save makes a real one
  'marche_folders.list': async () => ({ search: 'a' }),
  'marche_folders.clients': async () => ({}),
  'marche_folders.get': async () => ({ folderId: randomUUID() }),
  'marche_folders.expenses': async () => ({ folderId: randomUUID() }),
  'marche_folders.products': async () => ({ folderId: randomUUID() }),
  'marche_folders.invoices': async () => ({ folderId: randomUUID() }),
  'marche_folders.candidates': async () => ({ folderId: randomUUID(), kind: 'run' }),
  'marche_folders.save': async () => ({ clientEventId: randomUUID(), fields: { code: `D ${uniq()}`, title: 'Probe', customerId: customer } }),
  'marche_folders.set_status': async () => ({ folderId: randomUUID(), status: 'in_progress' }),
  'marche_folders.archive': async () => ({ folderId: randomUUID(), archived: true }),
  'marche_folders.add_expense': async () => ({ clientEventId: randomUUID(), folderId: randomUUID(), expenseDate: '2026-01-05', kind: 'other', description: 'Probe', totalCentimes: 100 }),
  'marche_folders.product_save': async () => ({ clientEventId: randomUUID(), folderId: randomUUID(), fields: { label: 'Probe', qty: 1, madeOn: '2026-01-05', status: 'finished' } }),
  'marche_folders.product_remove': async () => ({ folderId: randomUUID(), productId: randomUUID() }),
  'marche_folders.file': async () => ({ folderId: randomUUID(), kind: 'run', id: randomUUID(), on: true }),
  // Wholesale (0088 / 0089)
  'items.packaging': async () => ({ itemId: cat.screw }),
  // W3-C (0721)
  'items.pick': async () => ({ text: 'vis', limit: 5 }),
  'items.names': async () => ({ ids: [cat.screw] }),
  'packagings.list': async () => ({}),
  'barcodes.list': async () => ({}),
  'items.find_by_code': async () => ({ code: await whBarcode() }),
  'price_lists.list': async () => ({}),
  'price_lists.get': async () => ({ id: await whList() }),
  'price_lists.preview': async () => ({ id: await whList() }),
  'price_lists.save': async () => ({ name: `Liste ${uniq()}` }),
  'price_lists.archive': async () => ({ id: await newPriceList() }),
  'price_list_rules.save': async () => ({ priceListId: await newPriceList(), itemId: cat.wood, minQty: 1, fixedPriceCentimes: 90 }),
  'price_list_rules.delete': async () => ({ id: await newRule() }),
  'customer_prices.list': async () => ({ customerId: customer }),
  'customer_prices.save': async () => ({ customerId: await newCustomer(), itemId: cat.wood, priceCentimes: 100 }),
  'customer_prices.delete': async () => ({ id: await newCustomerPrice() }),
  'customers.set_price_list': async () => ({ customerId: await newCustomer(), priceListId: await whList() }),
  'prices.for_line': async () => ({ customerId: customer, lines: [{ itemId: cat.wood, qty: 1 }] }),
  'discount_limits.list': async () => ({}),
  'discount_limits.set': async () => ({ roleId: A.roleIds.rep, maxDiscountBp: 100 }),
  // Wholesale G5 (0167) + W4-7b (1185-1187)
  'money.tax_social': async () => ({}),
  'money.instrument_exposure': async () => ({}),
  'money.margins': async () => ({ scope: 'site', id: null, search: '' }),
  'instruments.list': async () => ({}),
  'instruments.rejection_reasons': async () => ({}),
  'instruments.totals': async () => ({}),
  'instruments.alerts': async () => ({}),
  'money.weekly': async () => ({}),
  'money.weekly_email': async () => ({}),
  'money.set_weekly_email': async () => ({ enabled: false }),
  'money.weekly_rows': async () => ({ key: 'late', revision: '0'.repeat(64), cursor: null }),
  'bank_deposits.list': async () => ({}),
  'bank_deposits.get': async () => ({ id: await newSlip() }),
  'bank_deposits.save': async () => ({ note: 'Probe' }),
  'bank_deposits.cancel': async () => ({ id: await newSlip() }),
  // Unknown slip -> not_found, past the permission check.
  'bank_deposits.done': async () => ({ clientEventId: randomUUID(), id: randomUUID(), depositedOn: '2026-01-15' }),
  'customers.statement': async () => ({ customerId: customer, from: '2026-01-01', to: '2026-01-31' }),
  'bills.late_list': async () => ({}),
  'instrument_books.accounts': async () => ({}),
  'instrument_books.create': async () => ({ clientEventId: randomUUID(), bankAccountId: randomUUID(), kind: 'cheque', firstNumber: '0001000', lastNumber: '0001002' }),
  'instrument_books.list': async () => ({}),
  'instrument_books.get': async () => ({ id: randomUUID() }),
  'issued.save': async () => ({ clientEventId: randomUUID(), bookId: randomUUID(), payeeName: 'Essai', amountCentimes: 100, place: 'Rabat', issueDate: '2026-01-01' }),
  'issued.get': async () => ({ id: randomUUID() }),
  'issued.list': async () => ({}),
  'issued.cancel': async () => ({ id: randomUUID(), reason: 'Annulation' }),
  'leaves.void': async () => ({ leafId: randomUUID(), state: 'spoiled', reason: 'Déchiré' }),
  'issued.document_reserved': async () => ({ documentId: randomUUID() }),
  'issued.non_supplier_categories': async () => ({}),
  'issued.duplicate_candidates': async () => ({ bookId: randomUUID() }),
  'issued.bank_line_candidates': async () => ({ id: randomUUID() }),
  'issued.link_bank_line': async () => ({ clientEventId: randomUUID(), paperId: randomUUID(), lineId: randomUUID() }),
  'issued.unlink_bank_line': async () => ({ clientEventId: randomUUID(), paperId: randomUUID(), reason: 'Erreur de ligne' }),
  'company.set_late_bill_days': async () => ({ firstDays: 60, secondDays: 120 }),
  // Bon de retour (0168)
  'delivery_returns.list': async () => ({ filters: ['posted'], groupBy: 'reason', search: { field: 'number', text: '1' } }),
  'delivery_returns.get': async () => ({ deliveryReturnId: (await draftBr()).id }),
  'delivery_returns.create': async () => {
    const { dn, line } = await dnForReturn();
    return { clientEventId: randomUUID(), deliveryNoteId: dn, reason: 'refus', lines: [{ deliveryNoteLineId: line, qty: 1 }] };
  },
  'delivery_returns.update': async () => {
    const { id, line } = await draftBr();
    return { deliveryReturnId: id, reason: 'erreur', lines: [{ deliveryNoteLineId: line, qty: 1, returnTo: 'damaged' }] };
  },
  'delivery_returns.post': async () => ({ clientEventId: randomUUID(), deliveryReturnId: (await draftBr()).id }),
  'delivery_returns.cancel': async () => ({ clientEventId: randomUUID(), deliveryReturnId: (await draftBr()).id }),
  // Wholesale G3 (0165)
  'customers.exposure': async () => ({ customerId: customer }),
  'customers.credit_check': async () => ({ customerId: customer, extraCentimes: 100 }),
  'customers.credit_colour': async () => ({ customerId: customer }),
  'customers.set_credit': async () => ({ clientEventId: randomUUID(), customerId: customer, creditLimitCentimes: null, maxOverdueDays: null }),
  'customers.credit_hold': async () => ({ customerId: customer }),
  'rep.credit_holds': async () => ({}),
  'customers.set_credit_hold': async () => ({ clientEventId: randomUUID(), customerId: customer, onHold: false, reason: 'Test' }),
  'company.set_credit_warn_pct': async () => ({ pct: 80 }),
  // Wholesale G4 (0166). Rep writes on an unknown customer / quote: not_found past the guard.
  'customers.set_salesperson': async () => ({ customerId: customer, userId: null }),
  'customers.set_visit': async () => ({ customerId: customer, zoneId: null, visitNote: null }),
  'delivery_zones.list': async () => ({}),
  'delivery_zones.save': async () => ({ name: `Zone ${uniq()}` }),
  'rep_scopes.list': async () => ({}),
  'rep_scopes.set': async () => ({ userId: A.userIds.rep, scope: 'own' }),
  'rep.customers': async () => ({}),
  'rep.quotes': async () => ({}),
  'rep.orders': async () => ({}),
  'rep.quote_get': async () => ({ quoteId: randomUUID() }),
  'rep.quote_create': async () => ({ clientEventId: randomUUID(), customerId: randomUUID(), lines: [] }),
  'rep.quote_update': async () => ({ clientEventId: randomUUID(), quoteId: randomUUID(), lines: [] }),
  'rep.quote_submit': async () => ({ clientEventId: randomUUID(), quoteId: randomUUID() }),
  // Voice (0110)
  'voice.status': async () => ({}),
  'company.set_voice': async () => ({ voice: 'badr' }),
  'voice.set_language': async () => ({ language: 'ary' }),
  // Installable web app / PWA (0790)
  'install_app.status': async () => ({}),
  'company.set_install_app': async () => ({ on: false }),
  // Parler à Said (0225)
  'voice_chat.status': async () => ({}),
  'company.enable_voice_chat': async () => ({ noticeVersion: '2026-11-21' }),
  'company.disable_voice_chat': async () => ({}),
  // Mosaid IA text chat (0850)
  'ai.credits_status': async () => ({}),
  'text_chat.status': async () => ({}),
  // 1130: the sign-in gate, one text (the draft CGU of 1132), Paramètres > Documents acceptés
  'terms.pending': async () => ({}),
  'terms.text': async () => ({ kind: 'cgu', version: 1, lang: 'fr' }),
  'terms.overview': async () => ({}),
  'company.enable_text_chat': async () => ({ noticeVersion: '2026-11-28' }),
  'company.disable_text_chat': async () => ({}),
  // AI connectors (0098)
  'ai_connectors.settings': async () => ({}),
  'company.set_ai_connectors': async () => ({ allowed: false }),
  'company.set_ai_drafts': async () => ({ allowed: false }),
  'ai_connections.list': async () => ({}),
  'ai_connections.mine': async () => ({}),
  // Unknown connection -> not_found, past the guard (any member but the shop phone).
  'ai_connections.revoke_mine': async () => ({ deviceId: randomUUID() }),
  'ai_tool_calls.list': async () => ({ limit: 5 }),
  // Boîte de réception (0115). Unknown item / page -> not_found, past the guard.
  'inbox.list': async () => ({}),
  'inbox.counts': async () => ({}),
  'inbox.get': async () => ({ id: randomUUID() }),
  'inbox.bill_arithmetic': async () => ({ id: randomUUID() }),
  'inbox.upload': async () => ({ clientEventId: randomUUID(), fileIds: [randomUUID()] }),
  'inbox.reclassify': async () => ({ id: randomUUID(), class: 'other' }),
  'inbox.create_draft': async () => ({ id: randomUUID() }),
  'inbox.retry': async () => ({ id: randomUUID() }),
  'inbox.reject': async () => ({ id: randomUUID() }),
  'inbox.bin': async () => ({ clientEventId: randomUUID(), id: randomUUID() }),
  'inbox.restore': async () => ({ clientEventId: randomUUID(), id: randomUUID() }),
  'inbox.bin_list': async () => ({}),
  // W5-5 (1220-1222): external triage, RH gatekeeper confirmation/release, public upload links & switch.
  'inbox.accept_external': async () => ({ id: randomUUID(), accept: true }),
  'inbox.confirm_not_hr': async () => ({ id: randomUUID() }),
  'inbox.release_from_rh': async () => ({ id: randomUUID() }),
  'inbox_public.status': async () => ({}),
  'company.set_inbox_public': async () => ({ on: false }),
  // Mosaid Capture (1579). Unknown item / file -> not_found / capture_off, past the guard.
  'capture.status': async () => ({}),
  'company.set_capture': async () => ({ on: false }),
  'capture.upload': async () => ({ clientEventId: randomUUID(), fileIds: [randomUUID()], mode: 'receipt' }),
  'capture.list': async () => ({}),
  'capture.get': async () => ({ id: randomUUID() }),
  'capture.approve': async () => ({ clientEventId: randomUUID(), id: randomUUID(), target: 'note', fields: { note_text: 'probe' } }),
  'capture.reject': async () => ({ id: randomUUID() }),
  'capture.accuracy': async () => ({}),
  // WhatsApp sender links (1581/1584): unknown phone on self-revoke -> not_found past the guard.
  'whatsapp.status': async () => ({}),
  'whatsapp.my_links': async () => ({}),
  'whatsapp.link_set': async () => ({ phoneE164: newPhone() }),
  'whatsapp.link_revoke': async () => ({ phoneE164: newPhone() }),
  'whatsapp.links_list': async () => ({}),
  'inbox_links.list': async () => ({}),
  'inbox_links.create': async () => ({ label: `Lien ${uniq()}` }),
  'inbox_links.rotate': async () => ({ id: randomUUID() }),
  'inbox_links.revoke': async () => ({ id: randomUUID() }),
  // Marchés AI (0140 / 0141): unknown proposal -> not_found past the guard.
  'ai_proposals.list': async () => ({ tenderId: await mpTender() }),
  'ai_proposals.get': async () => ({ id: randomUUID() }),
  'ai_proposals.accept_reading': async () => ({ clientEventId: randomUUID(), proposalId: randomUUID(), selection: {} }),
  'ai_proposals.reject': async () => ({ proposalId: randomUUID() }),
  // 1310: Mosaid IA drafts
  'ai_drafts.transfer_create': async () => ({ clientEventId: randomUUID(), fromLocationId: cat.warehouse, toLocationId: cat.vehicle, lines: [{ itemId: cat.wood, qtyBase: 1 }] }),
  'ai_drafts.partner_create': async () => ({ clientEventId: randomUUID(), partnerKind: 'customer', name: `Client IA ${uniq()}`, legal: { city: 'Rabat' } }),
  'ai_drafts.filing_propose': async () => ({ clientEventId: randomUUID(), documentId: await driveDoc(), tagIds: [], link: { recordType: 'item', recordId: cat.wood } }),
  'ai_drafts.get': async () => ({ id: randomUUID() }),
  'ai_drafts.list': async () => ({}),
  'ai_drafts.accept_transfer': async () => ({ clientEventId: randomUUID(), id: randomUUID() }),
  'ai_drafts.accept': async () => ({ id: randomUUID() }),
  'ai_drafts.reject': async () => ({ id: randomUUID() }),
  // 1535: Mosaid IA agent (off on every company by default: 409 ai_disabled past the guard)
  'agent.threads_list': async () => ({}),
  'agent.thread_get': async () => ({ id: randomUUID() }),
  'agent.action_get': async () => ({ id: randomUUID() }),
  'agent.action_decide': async () => ({ clientEventId: randomUUID(), id: randomUUID(), decision: 'approve' }),
  // 1400-1407 Calculateur de devis: an empty calculation made by the owner (revision 1); the money and quote ops answer
  // their business code (nothing to show, not_found) past the guard.
  'projects.budget_from_calc': async () => ({ id: randomUUID() }),
  'project_lots.seed_from_calc': async () => ({ id: randomUUID() }),
  'projects.calc_compare': async () => ({ id: randomUUID() }),
  'projects.calc_margins': async () => ({}),
  'purchase_orders.calc_plan': async () => ({ id: randomUUID() }),
  'purchase_orders.create_from_calc': async () => ({ id: randomUUID() }),
  'products.cost_for_calc': async () => ({ lineId: randomUUID(), productId: randomUUID() }),
  'products.apply_calc_cost': async () => ({ id: randomUUID(), revision: 1, lineId: randomUUID(), productId: randomUUID() }),
  'runs.create_from_calc': async () => ({ id: randomUUID() }),
  'tender_lines.to_calc': async () => ({ tenderId: randomUUID() }),
  'tender_lines.cost_from_calc': async () => ({ tenderId: randomUUID(), id: randomUUID(), revision: 1 }),
  'tender_lines.price_from_calc': async () => ({ lineId: randomUUID(), marginBp: 1000 }),
  'calc.home': async () => ({}),
  'calc.list': async () => ({}),
  'calc.get': async () => ({ id: await calcEstimate() }),
  'calc.for_quote': async () => ({ quoteId: await draftQuote() }),
  'calc.create': async () => ({ clientEventId: randomUUID(), templateKey: 'libre', title: 'Calcul probe' }),
  'calc.save': async () => ({ id: await calcEstimate(), revision: 1, patch: { title: 'Calcul probe 2' } }),
  'calc.costs_set': async () => ({ id: await calcEstimate(), revision: 1, lines: [{ lineId: randomUUID(), percentBp: 100 }] }),
  'calc.price_set': async () => ({ id: await calcEstimate(), revision: 1, rateBp: 1000 }),
  'calc.apply_rates': async () => ({ id: await calcEstimate(), revision: 1 }),
  'calc.refresh_costs': async () => ({ id: await calcEstimate() }),
  'calc.quote_preview': async () => ({ id: await calcEstimate() }),
  'calc.to_quote': async () => ({ clientEventId: randomUUID(), id: await calcEstimate(), revision: 1 }),
  'calc.update_quote': async () => ({ id: await calcEstimate(), revision: 1 }),
  'calc.detach_quote': async () => ({ quoteId: randomUUID() }),
  'calc.revise': async () => ({ clientEventId: randomUUID(), id: await calcEstimate() }),
  'calc.versions': async () => ({ id: await calcEstimate() }),
  'calc.compare': async () => { const id = await calcEstimate(); return { a: id, b: id }; },
  'calc.whatif': async () => ({ id: await calcEstimate(), changes: [{ category: 'material', pctBp: 1000 }] }),
  'calc.whatif_version': async () => ({ clientEventId: randomUUID(), id: await calcEstimate(), changes: [{ category: 'material', pctBp: 1000 }] }),
  'calc.abandon': async () => ({ id: await calcEstimate(), revision: 1 }),
  'calc.ask_price': async () => ({ clientEventId: randomUUID(), id: await calcEstimate(), lang: 'fr' }),
  'calc.items': async () => ({}),
  'calc.purchase_prices': async () => ({}),
  'calc.unvalued_items': async () => ({}),
  'calc.own_hints': async () => ({ id: await calcEstimate() }),
  'calc.price_base': async () => ({ search: 'ciment' }),
  'calc.price_base_use_rate': async () => ({ key: 'acier_profile_ipe' }),
  'calc.price_base_use_line': async () => ({ id: await calcEstimate(), revision: 1, lineId: randomUUID(), key: 'acier_profile_ipe' }),
  'calc.price_lists': async () => ({}),
  'calc.price_list_rows': async () => ({ listId: randomUUID() }),
  'calc.price_list_select': async () => ({ id: await calcEstimate(), listId: null }),
  'calc.price_list_use_line': async () => ({ id: await calcEstimate(), revision: 1, lineId: randomUUID(), rowId: randomUUID() }),
  // a fresh supplier each call: ensure only writes when the list does not exist yet (the read-only gate must see a write)
  'calc.price_list_ensure': async () => ({ supplier: `Probe ${randomUUID().slice(0, 8)}`, listDate: '2026-12-05' }),
  'calc.price_list_upsert_row': async () => ({ listId: randomUUID(), ref: null, designation: 'Probe', unit: null, unitCostCentimes: 100, vatRateBp: null, supplier: null, priceDate: null }),
  'calc.attachments': async () => ({ id: await calcEstimate() }),
  'calc.annex_map': async () => ({ id: await calcEstimate() }),
  'calc.attach': async () => ({ id: await calcEstimate(), documentId: randomUUID() }),
  'calc.detach_file': async () => ({ id: await calcEstimate(), documentId: randomUUID() }),
  'calc.stats': async () => ({}),
  'calc_templates.list': async () => ({}),
  'calc_libraries.list': async () => ({}),
  'calc_libraries.rows': async () => ({ key: 'steel_profiles' }),
  'calc_rates.list': async () => ({}),
  'calc_rates.amounts': async () => ({}),
  'calc_rates.save': async () => ({ key: 'probe_h', kind: 'labour', labelFr: 'Probe', labelAr: 'Probe', unit: 'h', amountCentimes: 10000 }),
  'calc_settings.get': async () => ({}),
  'calc_settings.save': async () => ({ defaultMode: 'margin', defaultRateBp: 1000, minMarginBp: 1000, minJobPriceCentimes: null, priceRounding: 0 }),
  // 1440-1442 Mosaid IA of the calculator (the run itself is POST /v1/ai/calc-run, probed in calc-ai.test.ts)
  'calc_ai.state': async () => ({}),
  'calc_ai.drafts': async () => ({}),
  'calc_ai.decide': async () => ({ id: randomUUID(), resultId: null, accepted: 0 }),
  'calc_ai.reject': async () => ({ id: randomUUID(), reason: null }),
  'calc_ai.old_prices': async () => ({ supplier: 'Probe', rows: [{ ref: null, designation: 'Probe' }] }),
  'calc_ai.accept_prices': async () => ({ id: randomUUID(), supplier: 'Probe', listDate: '2026-12-05', basis: 'ht', rows: [{ idx: 0, ref: null, designation: 'Probe', unit: null, unitCostCentimes: 100, vatRateBp: null }] }),
  'ai.budget': async () => ({}),
  'ai.usage_summary': async () => ({}),
  // CRM (0145). Writes on the owner's card: a role with crm.manage but not crm.view_all gets not_found
  // past the guard (the row rule), which the matrix counts as allowed by the guard.
  'opportunities.list': async () => ({ filters: ['open', 'mine'], groupBy: 'stage', search: { field: 'contact', text: 'probe' } }),
  'opportunities.aggregate': async () => ({ filters: ['overdue'] }),
  'opportunities.get': async () => ({ opportunityId: await crmCard() }),
  'opportunities.create': async () => ({ clientEventId: randomUUID(), name: 'Probe', contactName: 'Contact', expectedRevenueCentimes: 100_00, priority: 2 }),
  'opportunities.update': async () => ({ opportunityId: await crmCard(), fields: { probabilityBp: 5000, city: 'Fès' } }),
  'opportunities.set_stage': async () => ({ opportunityId: await crmCard(), stageId: (await crmStageIds())[1]!, afterId: null }),
  'opportunities.mark_won': async () => ({ opportunityId: await crmCard() }),
  'opportunities.mark_lost': async () => ({ opportunityId: await crmCard(), lostReasonId: await crmReason(), note: 'probe' }),
  'opportunities.reopen': async () => ({ opportunityId: await crmCard() }),
  'opportunities.archive': async () => ({ opportunityId: await crmCard(), archived: true }),
  'opportunities.create_quote': async () => ({ clientEventId: randomUUID(), opportunityId: await crmCard() }),
  // 1421 Calculateur phase 2d: the card's calculations and « Calculer »
  'opportunities.calcs': async () => ({ opportunityId: await crmCard() }),
  'opportunities.create_calc': async () => ({ clientEventId: randomUUID(), opportunityId: await crmCard() }),
  'contact_directory.list': async () => ({}),
  'contact_directory.save': async () => ({
    clientEventId: randomUUID(), target: { id: null, revision: null },
    entry: { details: { kind: 'tag', color: 4 }, name: `Contact ${uniq()}`, active: true },
  }),
  'contact_classification.get': async () => ({ kind: 'customer', id: customer }),
  'contact_classification.save': async () => ({
    clientEventId: randomUUID(), partner: { kind: 'customer', id: await newCustomer() }, revision: null,
    classification: { tagIds: [], titleId: null, industryId: null, countryId: null, regionId: null, bankId: null },
  }),
  'crm_stages.list': async () => ({}),
  'crm_stages.save': async () => ({ id: (await crmStageIds())[0]!, name: 'Nouveau' }),
  'crm_stages.reorder': async () => ({ stageIds: await crmStageIds() }),
  'crm_lost_reasons.list': async () => ({}),
  'crm_lost_reasons.save': async () => ({ name: `Motif ${uniq()}` }),
  'crm_teams.list': async () => ({}),
  'crm_teams.save': async () => ({
    clientEventId: randomUUID(), target: { id: null, revision: null },
    team: { name: `Équipe ${uniq()}`, active: true, leaderId: A.userIds.owner, memberIds: [A.userIds.owner] },
  }),
  'crm_tags.list': async () => ({}),
  'crm_tags.save': async () => ({ name: `Tag ${uniq()}`, color: 3 }),
  // Imports (0195): data.import. An unknown job -> not_found past the guard.
  'imports.targets': async () => ({}),
  'imports.list': async () => ({}),
  'imports.get': async () => ({ jobId: randomUUID() }),
  'imports.rows': async () => ({ jobId: randomUUID() }),
  'imports.set_mapping': async () => ({ jobId: randomUUID(), mapping: { name: 0 }, options: {} }),
  'imports.cancel': async () => ({ jobId: randomUUID() }),
  'partners.index': async () => ({ kind: 'customers' }),
  // Automatic e-mails (0201 / 0202): bodies every allowed role may send (a switch set to false needs no right).
  'customers.set_mail': async () => ({ customerId: await newCustomer(), email: null, language: 'fr', optedOut: false }),
  'customers.get_mail': async () => ({ customerId: customer }),
  'mail.settings_get': async () => ({}),
  'mail.settings_set': async () => ({ fields: { c1On: false } }),
  'mail.prefs_get': async () => ({}),
  'mail.prefs_set': async () => ({ fields: { marchesDigest: false } }),
  'mail.outbox_list': async () => ({ limit: 10 }),
  // sage-task-1
  'bank_accounts.list': async () => ({}),
  'bank_accounts.add': async () => ({
    clientEventId: randomUUID(), label: 'Compte fictif', bankName: 'Banque fictive', rib: '011780000012345678901296',
  }),
  'bank_accounts.edit': async () => ({
    clientEventId: randomUUID(), accountId: randomUUID(), label: 'Compte fictif', bankName: 'Banque fictive',
  }),
  'bank_accounts.deactivate': async () => ({ clientEventId: randomUUID(), accountId: randomUUID() }),
  'bank_accounts.set_default': async () => ({ clientEventId: randomUUID(), accountId: randomUUID() }),
  // Payroll C2 (0952-0954): company A has payroll on (beforeAll), invented figures only
  'payroll.settings_list': async () => ({}),
  'payroll.settings_set': async () => ({
    clientEventId: randomUUID(), validFrom: '2026-01-01', monthlyHours: null, hoursPerDay: null, absenceDivisorDays: null,
    irRounding: null, amoSolidarityOnly: false, cimrEmployeeBp: null, cimrEmployerBp: null, workAccidentBp: null, salaryBankAccountId: null,
  }),
  'payroll.rubrics_list': async () => ({}),
  'payroll.employee_profile': async () => ({ employeeId: prod.e1 }),
  'payroll.pay_terms_set': async () => ({
    clientEventId: randomUUID(), employeeId: prod.e1, validFrom: '2026-01-01', payBasis: 'mois', amountCentimes: 500000,
    timeSource: 'manual', seniorityStart: null, cimrMember: false, contractKind: 'cdi',
  }),
  'payroll.pay_facts_set': async () => ({
    clientEventId: randomUUID(), employeeId: prod.e1, validFrom: '2026-01-01', dependents: 1, maritalStatus: null, address: null, payMethod: 'virement',
  }),
  'payroll.rib_set': async () => ({ clientEventId: randomUUID(), employeeId: prod.e1, rib: '0117 8000 0012 3456 7890 1296' }),
  // Payroll C4 (0956-0958): an unknown run answers not_found to every role holding the right
  'payroll.runs_list': async () => ({}),
  'payroll.run_get': async () => ({ runId: randomUUID() }),
  'payroll.run_open': async () => ({ clientEventId: randomUUID(), year: 2026, month: 1 + Math.floor(Math.random() * 12) }),
  'payroll.run_fill': async () => ({ clientEventId: randomUUID(), runId: randomUUID(), employeeId: prod.e1, typed: {} }),
  'payroll.run_compute': async () => ({ runId: randomUUID() }),
  'payroll.run_check': async () => ({ clientEventId: randomUUID(), runId: randomUUID() }),
  'payroll.run_cancel': async () => ({ clientEventId: randomUUID(), runId: randomUUID() }),
  // Payroll C6 (0959-0961): an unknown run answers not_found
  'payroll.run_post': async () => ({ clientEventId: randomUUID(), runId: randomUUID() }),
  'payroll.run_reverse': async () => ({ clientEventId: randomUUID(), runId: randomUUID(), reason: 'Erreur fictive' }),
  'payroll.payslips_list': async () => ({ runId: randomUUID() }),
  // Payroll C7 (0976): an unknown payslip answers not_found
  'payroll.payslip_print': async () => ({ payslipId: randomUUID(), paidOn: null }),
  // Payroll C8 (1000-1003)
  'payroll.payment_sources': async () => ({}),
  'payroll.advances_list': async () => ({}),
  'payroll.advance_get': async () => ({ advanceId: randomUUID() }),
  'payroll.advance_give': async () => ({
    clientEventId: randomUUID(), employeeId: prod.e1, amountCentimes: 50000, givenOn: '2026-03-15',
    method: 'virement', bankAccountId: null, cashRegisterId: null, recoverMode: 'next', recoverCentimes: null, note: null,
  }),
  'payroll.run_payments_list': async () => ({ runId: randomUUID() }),
  'payroll.run_pay': async () => ({
    clientEventId: randomUUID(), runId: randomUUID(), kind: 'wages', method: 'virement', paidOn: '2026-03-31',
    amountCentimes: 100000, bankAccountId: null, cashRegisterId: null, reference: null, note: null,
  }),
  // 1641: an unknown payment answers not_found (owner only, PIN)
  'payroll.run_payment_cancel': async () => ({ clientEventId: randomUUID(), paymentId: randomUUID(), reason: 'Erreur fictive' }),
  'payroll.transfer_batches_list': async () => ({ runId: randomUUID() }),
  // 1171 (P1-12): an unknown file answers not_found (owner only, PIN)
  'payroll.transfer_batch_void': async () => ({ clientEventId: randomUUID(), batchId: randomUUID(), reason: 'Erreur fictive' }),
  // W4-4 (1030-1031): occasional outside workers; an unknown payee / payment answers not_found, a new payee gets a fresh CIN
  'payroll.occasional_payees_list': async () => ({}),
  'payroll.occasional_payee_save': async () => ({
    clientEventId: randomUUID(), payeeId: null, fullName: 'Prestataire fictif', cin: 'ZZ' + String(Math.floor(Math.random() * 1e6)).padStart(6, '0'),
    address: 'Adresse fictive, Casablanca',
  }),
  'payroll.occasional_payee_rib_set': async () => ({ clientEventId: randomUUID(), payeeId: randomUUID(), rib: '0117 8000 0012 3456 7890 1296' }),
  'payroll.occasional_rate': async () => ({ on: '2026-06-01' }),
  'payroll.occasional_list': async () => ({ year: 2026 }),
  'payroll.occasional_get': async () => ({ paymentId: randomUUID() }),
  'payroll.occasional_create': async () => ({
    clientEventId: randomUUID(), payeeId: randomUUID(), paidOn: '2026-06-01', grossCentimes: 100000, description: 'Travail fictif', method: 'virement',
  }),
  'payroll.occasional_discard': async () => ({ clientEventId: randomUUID(), paymentId: randomUUID() }),
  'payroll.occasional_confirm': async () => ({ clientEventId: randomUUID(), paymentId: randomUUID() }),
  'payroll.occasional_reverse': async () => ({ clientEventId: randomUUID(), paymentId: randomUUID(), reason: 'Erreur fictive' }),
  'payroll.occasional_year': async () => ({ year: 2026 }),
  // 1120: CNSS e-BDS (the import and the download record are internal ops, called by their routes only)
  'payroll.cnss_month': async () => ({ year: 2026, month: 11 }),
  // Payroll C11 (1110-1111): the annual salary declaration; an unknown remittance answers not_found
  'payroll.dts_communes': async () => ({}),
  'payroll.dts_declarant': async () => ({}),
  'payroll.dts_declarant_set': async () => ({ clientEventId: randomUUID(), communeCode: '000.00.00', fax: null, ownerLastName: null,
    ownerFirstName: null, ownerIdDocType: null, ownerIdNumber: null }),
  'payroll.dts_identities': async () => ({}),
  'payroll.dts_identity_set': async () => ({ clientEventId: randomUUID(), employeeId: prod.e1, lastName: 'FICTIF', firstName: 'PRENOM',
    idDocType: 'cin', taxId: null, pprNumber: null, employeeNumber: null }),
  'payroll.ir_remittances': async () => ({ year: 2026 }),
  'payroll.ir_remittance_add': async () => ({ clientEventId: randomUUID(), year: 2026, month: 1, paidOn: '2026-02-10', principalCentimes: 1000,
    penaltyCentimes: 0, majorationCentimes: 0, means: 'SIR', reference: null, receiptNumber: null }),
  'payroll.ir_remittance_cancel': async () => ({ clientEventId: randomUUID(), remittanceId: randomUUID() }),
  'payroll.dts_year': async () => ({ year: 2026 }),
  // 1177: the opening year to date of a mid-year start
  'payroll.opening_ytd_list': async () => ({ year: 2026 }),
  'payroll.opening_ytd_set': async () => ({ clientEventId: randomUUID(), employeeId: prod.e1, year: 2026, note: null, figures: {
    monthsPaid: 1, grossCentimes: 100, grossTaxableCentimes: 100, fraisProCentimes: 0, netTaxableCentimes: 100, irCentimes: 0, daysDeclared: 26,
    familyDeductedCentimes: 0, exempt: {}, cnssEmployeeCentimes: 0, amoEmployeeCentimes: 0, cimrEmployeeCentimes: 0, insuranceEmployeeCentimes: 0 } }),
  'payroll.opening_ytd_none': async () => ({ clientEventId: randomUUID(), employeeId: prod.e1, year: 2026, note: null }),
  'payroll.opening_ytd_none_all': async () => ({ clientEventId: randomUUID(), year: 2026, employeeIds: [prod.e1], note: null }),
  // sage-task-3
  'bank_statements.accountant': async () => ({ clientEventId: randomUUID(), lineId: randomUUID(), flag: true }),
  'bank_statements.window': async () => ({ clientEventId: randomUUID(), days: 7 }),
  'bank_statements.accounts': async () => ({}),
  'bank_statements.matches': async () => ({ lineId: randomUUID() }),
  'bank_statements.confirm': async () => ({ clientEventId: randomUUID(), lineId: randomUUID(),
    items: [{kind:'payment',id:randomUUID(),amount:'1',action:'clear'}] }),
  'bank_statements.undo': async () => ({ clientEventId: randomUUID(), matchId: randomUUID() }),
  'bank_statements.void': async () => ({ clientEventId: randomUUID(), statementId: randomUUID() }),
  'bank_statements.personal': async () => ({ clientEventId: randomUUID(), lineId: randomUUID() }),
  'bank_statements.list': async () => ({}),
  'bank_statements.lines': async () => ({ statementId: randomUUID() }),
  'bank_statements.proposals': async () => ({ lineId: randomUUID() }),
  'bank_statements.grid': async () => ({ clientEventId: randomUUID(), accountId: randomUUID(), start: '2026-01-01',
    end: '2026-01-31', opening: '0', closing: '0', rows: [] }),
  // Onboarding
  'onboarding.status': async () => ({}),
  'onboarding.set_later': async () => ({ key: 'team', later: false }),
  'onboarding.hide': async () => ({}),
  'onboarding.welcome_once': async () => ({}),
  'company.onboarding_get': async () => ({}),
  'company.set_onboarding': async () => ({ vatLabel: null }),
  'company.letterhead_get': async () => ({}),
  'company.letterhead_remove': async () => ({}),
  'company.industry_get': async () => ({}),
  'company.set_industry': async () => ({ industries: [] }),
  // Finance agent V1 (0706-0710)
  'finance_agent.status': async () => ({}),
  'company.enable_finance_agent': async () => ({ noticeVersion: '2026-11-27' }),
  'company.disable_finance_agent': async () => ({}),
  'finance_agent.settings_save': async () => ({ letterWeekday: 1, vatRegime: 'encaissement', vatPeriod: 'monthly', confirmVat: false }),
  'finance_agent.own_rules': async () => ({}),
  'supplier_invoices.aggregate': async () => ({ rows: 'supplier' }),
  'expenses.aggregate': async () => ({ rows: 'category' }),
  'finance_agent.own_rule_save': async () => ({ rule: 'B1_bill', limitCentimes: 1_000_000 }),
  'finance_letters.latest': async () => ({}),
  'finance_letters.list': async () => ({ limit: 10, offset: 0 }),
  'finance_letters.get': async () => ({ letterId: randomUUID() }),
  'finance_letters.mark_shared': async () => ({ letterId: randomUUID(), channel: 'copy' }),
  'finance_letters.generate_now': async () => ({}),
  'finance_alerts.list': async () => ({ limit: 10, offset: 0 }),
  'finance_alerts.get': async () => ({ alertId: randomUUID() }),
  'finance_alerts.count': async () => ({}),
  'finance_alerts.decide': async () => ({ clientEventId: randomUUID(), alertId: randomUUID(), status: 'vu' }),
  'finance_alerts.mute': async () => ({ clientEventId: randomUUID(), rule: 'A2_bill', supplierId: supplier, reason: 'Normal' }),
  'finance_alerts.unmute': async () => ({ clientEventId: randomUUID(), muteId: randomUUID() }),
  // W5-2 Cash forecast (1190-1192)
  'cash_forecast.get': async () => ({ days: 30 }),
  'money.bank_gaps': async () => ({}),
  'money.cash_thirteen_weeks': async () => ({}),
  'cash_recurring.list': async () => ({ includeInactive: false }),
  'cash_recurring.create': async () => ({
    label: `Loyer ${uniq()}`,
    direction: 'out',
    amountCentimes: 100000,
    category: 'rent',
    frequency: 'monthly',
    dayOfMonth: 5,
    startOn: '2026-01-01',
    endOn: null,
  }),
  'cash_recurring.update': async () => ({
    id: await newCashRecurring(),
    label: `Loyer ${uniq()}`,
    direction: 'out',
    amountCentimes: 120000,
    category: 'rent',
    frequency: 'monthly',
    dayOfMonth: 5,
    startOn: '2026-01-01',
    endOn: null,
  }),
  'cash_recurring.archive': async () => ({ id: await newCashRecurring(), active: false }),
  // W5-3 debt collection reminders (1200-1202; internal _manual_email_claim/_finish are called by POST /v1/collection/send-email only)
  'collection.settings_get': async () => ({}),
  'collection.settings_set': async () => ({ fields: { warnAfterDays: 7 } }),
  'collection.queue': async () => ({}),
  'money.receivables': async () => ({ after: null }),
  'money.receivable_check': async () => ({ invoiceId: randomUUID(), revision: '0'.repeat(64) }),
  'money.record_contact': async () => ({
    invoiceId: randomUUID(), revision: '0'.repeat(64), channel: 'call', promiseOn: null, eventId: randomUUID(),
  }),
  'collection.prepare': async () => ({ customerId: customer }),
  'collection.log_share': async () => ({ customerId: customer, channel: 'copy', invoiceIds: [randomUUID()] }),
  'collection.pause': async () => ({ scope: 'customer', refId: customer, reason: 'Probe' }),
  'collection.resume': async () => ({ pauseId: randomUUID() }),
  'customers.late_status': async () => ({ customerId: customer }),
};

function allowedFor(r: Role, g: Guard): boolean {
  const held = TEMPLATE_ROLES[r];
  if (g === 'member' || g === 'member_no_shop') return true;
  if (g === 'owner') return r === 'owner';
  if (g === 'users_admin') return held.includes('users.manage');
  if ('anyOf' in g) return r === 'owner' || g.anyOf.some((c) => held.includes(c));
  if ('allOf' in g) return r === 'owner' || g.allOf.every((c) => held.includes(c));
  return held.includes(g.permission);
}

describe('every op has a body and a guard', () => {
  it('BODIES covers the registry exactly', () => {
    expect(Object.keys(BODIES).sort()).toEqual([...REGISTRY.keys()].sort());
  });

  it('every op open to any member is flagged shop (the shop phone may call it)', () => {
    for (const e of REGISTRY.values()) if (e.guard === 'member') expect([e.op.name, e.op.shop]).toEqual([e.op.name, true]);
  });
});

describe('Task 4 cases through the API', () => {
  it("owner: people.create Fatima on ventes -> id; same phone again -> 409 phone_taken; rh -> 403 forbidden_role", async () => {
    const phone = newPhone();
    const body = { displayName: 'Fatima', phone, roleId: A.roleIds.ventes, facePhotoPath: fileRef() };
    const r = await op('people.create', tok(A, 'owner'), body);
    expect(r.status).toBe(200);
    const id = (r.body.data as { id: string }).id;
    const list = await op('people.list', tok(A, 'owner'));
    expect((list.body.data as { userId: string; roleId: string; hasPin: boolean }[]).find((p) => p.userId === id)).toMatchObject({
      roleId: A.roleIds.ventes,
      hasPin: false,
    });
    expect(await op('people.create', tok(A, 'owner'), body)).toEqual({ status: 409, body: { code: 'phone_taken' } });
    expect(await op('people.create', tok(A, 'rh'), { ...body, phone: newPhone() })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
  });

  it('owner: people.create / people.create_shop / people.set_role with the owner role -> 409 owner_role_not_assignable (0930)', async () => {
    const body = { displayName: 'Second', phone: newPhone(), roleId: A.roleIds.owner };
    const refused = { status: 409, body: { code: 'owner_role_not_assignable' } };
    expect(await op('people.create', tok(A, 'owner'), body)).toEqual(refused);
    expect(await op('people.create_shop', tok(A, 'owner'), { label: 'Atelier', roleId: A.roleIds.owner })).toEqual(refused);
    expect(await op('people.set_role', tok(A, 'owner'), { userId: A.userIds.worker, roleId: A.roleIds.owner })).toEqual(refused);
  });

  it('people and role changes need a fresh PIN: 10 minutes old -> 401 pin_required', async () => {
    const body = { displayName: 'X', phone: newPhone(), roleId: A.roleIds.worker, facePhotoPath: fileRef() };
    expect(await op('people.create', tok(A, 'owner', false), body)).toEqual({ status: 401, body: { code: 'pin_required' } });
    expect(await op('roles.create', tok(A, 'owner', false), { name: 'Y' })).toEqual({ status: 401, body: { code: 'pin_required' } });
    for (const e of REGISTRY.values()) {
      if (e.op.name.startsWith('people.') || e.op.name.startsWith('roles.')) {
        // PIN reduction 2026-12-04: renaming a person or a role asks no PIN (a spelling fix, audited)
        expect([e.op.name, e.op.stepUp]).toEqual([e.op.name, !e.op.name.endsWith('.list') && !['roles.assignable', 'people.rename', 'roles.rename'].includes(e.op.name)]);
      }
    }
  });

  it('people.create_shop on a non-draft role -> 400 draft_only_role', async () => {
    expect(await op('people.create_shop', tok(A, 'owner'), { label: 'Atelier', roleId: A.roleIds.ventes })).toEqual({
      status: 400,
      body: { code: 'draft_only_role' },
    });
  });

  it('items.save: no photo -> placeholder (0061); with photo -> id; worker -> 403; B office on A item -> 404', async () => {
    expect((await op('items.save', tok(A, 'office'), { baseUnitId: cat.piece })).status).toBe(200);
    const r = await op('items.save', tok(A, 'office'), { baseUnitId: cat.piece, photoPath: fileRef() });
    expect(r.status).toBe(200);
    const id = (r.body.data as { id: string }).id;
    const items = (await op('items.list', SHOP)).body.data as { id: string; code: string; qtyBase: string | null }[];
    // The shop account here sits on the worker role: production.draft shows the quantity again (0410).
    expect(items.find((i) => i.id === id)).toMatchObject({ code: expect.stringMatching(/^IT-\d{4}$/), qtyBase: '0' });
    const officeItems = (await op('items.list', tok(A, 'office'))).body.data as { id: string; code: string; qtyBase: string | null }[];
    expect(officeItems.find((i) => i.id === id)).toMatchObject({ code: expect.stringMatching(/^IT-\d{4}$/), qtyBase: '0' });
    expect(await op('items.save', tok(A, 'worker'), { id, name: 'x' })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('items.save', tok(B, 'office'), { id, name: 'x' })).toEqual({ status: 404, body: { code: 'not_found' } });
    // A photo that is not a file:<uuid> never reaches the database (0041).
    for (const photoPath of ['photos/vis.jpg', 'file:vis', 'https://evil.example/x.jpg', `file:${randomUUID()}/../x`]) {
      expect(await op('items.save', tok(A, 'office'), { baseUnitId: cat.piece, photoPath }), photoPath).toEqual({
        status: 400,
        body: { code: 'invalid_input' },
      });
    }
    // A key outside the contract never reaches the database.
    expect(await op('items.save', tok(A, 'office'), { id, price: 1 })).toEqual({ status: 400, body: { code: 'invalid_input' } });
  });

  it('products.save_steps reorders 3 steps and deactivates a removed one; products.list shows it', async () => {
    const p = ((await op('products.save', tok(A, 'office'), { name: 'Chaise', photoPath: fileRef() })).body.data as { id: string }).id;
    const first = await op('products.save_steps', tok(A, 'office'), {
      productId: p,
      steps: [
        { name: 'Couper', photoPath: fileRef() },
        { name: 'Poncer', photoPath: fileRef() },
        { name: 'Peindre', photoPath: fileRef() },
      ],
    });
    const [s1, s2, s3] = (first.body.data as { stepIds: string[] }).stepIds as [string, string, string];
    const again = await op('products.save_steps', tok(A, 'office'), { productId: p, steps: [{ id: s3 }, { id: s1 }] });
    expect(again).toEqual({ status: 200, body: { data: { stepIds: [s3, s1] } } });
    const list = (await op('products.list', SHOP)).body.data as { id: string; steps: { id: string; position: number; active: boolean }[] }[];
    expect(list.find((x) => x.id === p)!.steps.map((s) => [s.id, s.position, s.active])).toEqual([
      [s3, 1, true],
      [s1, 2, true],
      [s2, 3, false],
    ]);
  });
});

describe('shop probe: every registry op as the shop phone', () => {
  it('only ops flagged shop succeed; every other op -> 403 forbidden_role from the API (step-up ops too)', async () => {
    const got: Record<string, string> = {};
    const want: Record<string, string> = {};
    for (const e of REGISTRY.values()) {
      const r = await op(e.op.name, SHOP, await BODIES[e.op.name]!());
      got[e.op.name] = r.status === 200 ? 'ok' : `${r.status} ${r.body.code}`;
      // The shop account here sits on the worker role: a shop op its role lacks (receipts.draft needs
      // purchases.draft, held by Magasin) is refused by the database, with the same code.
      const shopAllowed = allowedFor('worker', e.guard) || (typeof e.guard === 'object' && 'anyOf' in e.guard && e.guard.allowShop === true);
      want[e.op.name] = e.op.shop && shopAllowed ? 'ok' : '403 forbidden_role';
    }
    expect(got).toEqual(want);
  }, 240_000); // one call per registry op (as the plan-gate sweeps): times out at 30 s under load

  it('the API refuses before the database: a non-shop op that the shop role WOULD pass in the database -> 403', async () => {
    // devices.list is refused by the database too; here the shop session holds a context whose
    // database role is the owner (a forged / mis-built session): the API flag alone stops it.
    contexts.set('shop-as-owner', { ctx: { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId, isShop: true }, fresh: true });
    expect(await op('people.list', 'shop-as-owner')).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('people.create', 'shop-as-owner', { displayName: 'X', phone: newPhone(), roleId: A.roleIds.worker, facePhotoPath: fileRef() })).toEqual({
      status: 403,
      body: { code: 'forbidden_role' },
    });
    expect((await op('me.permissions', 'shop-as-owner')).status).toBe(200);
  });
});

describe('matrix through the API: every op x every template role = its declared guard', () => {
  for (const r of ROLES) {
    it(`role ${r}`, async () => {
      const got: Record<string, string> = {};
      const want: Record<string, string> = {};
      for (const e of REGISTRY.values()) {
        const res = await op(e.op.name, tok(A, r), await BODIES[e.op.name]!());
        // A refusal by the guard is forbidden_role; anything else means the guard let it through
        // (it may still be a business answer such as run_closed). A bad body or a bug would show here.
        expect([e.op.name, res.status === 500 || res.body.code === 'invalid_input']).toEqual([e.op.name, false]);
        got[e.op.name] = res.status === 403 && res.body.code === 'forbidden_role' ? 'deny' : 'allow';
        // Onboarding welcome requires a real customer session, unlike the matrix fixtures.
        // 1614: the guard lets either payment right in, the function asks for the one of the direction (here 'in').
        const guard: typeof e.guard = e.op.name === 'fiscal.withholding_advice' ? { permission: 'payments.record' } : e.guard;
        want[e.op.name] = e.op.name !== 'onboarding.welcome_once' && allowedFor(r, guard) ? 'allow' : 'deny';
      }
      expect(got).toEqual(want);
      // ~270 ops per role since 0066: over the 30 s default on a loaded machine (as db permission-matrix).
    }, 120_000);
  }
});

// PIN reduction (2026-12-04): every op that asked a PIN before, with its own sample body, through the API.
describe('PIN reduction sweeps over the registry (owner of company A)', () => {
  const dropped = () => [...REGISTRY.values()].filter((e) => PIN_OPS_FROZEN.has(e.op.name) && !e.op.stepUp && e.op.pinGate === undefined);
  const kept = () => [...REGISTRY.values()].filter((e) => e.op.stepUp);

  it('DROP: no PIN ever typed -> never 401 pin_required (the op runs or answers its business code); still 403 for a role without the right', async () => {
    expect(dropped().length).toBe(44);
    const asked: string[] = [];
    const notRefused: string[] = [];
    for (const e of dropped()) {
      const res = await op(e.op.name, neverTok(A, 'owner'), await BODIES[e.op.name]!());
      expect([e.op.name, res.status === 500 || res.body.code === 'invalid_input']).toEqual([e.op.name, false]);
      if (res.status === 401) asked.push(`${e.op.name}:${res.body.code}`);
      // the PIN was not the only lock: a template role the guard refuses is still refused, without a PIN too
      const other = ROLES.find((r) => !allowedFor(r, e.guard));
      if (other) {
        const denied = await op(e.op.name, neverTok(A, other), await BODIES[e.op.name]!());
        if (!(denied.status === 403 && denied.body.code === 'forbidden_role')) notRefused.push(`${e.op.name}:${other}:${denied.status} ${denied.body.code}`);
      }
    }
    expect(asked).toEqual([]);
    expect(notRefused).toEqual([]);
  }, 240_000);

  it('KEEP: every stepUp op -> 401 pin_required with no PIN ever typed and with a 61-minute-old PIN, before its SQL runs', async () => {
    const got: Record<string, string> = {};
    for (const e of kept()) {
      const never = await op(e.op.name, neverTok(A, 'owner'), await BODIES[e.op.name]!());
      const stale = await op(e.op.name, tok(A, 'owner', false), await BODIES[e.op.name]!());
      got[e.op.name] = `${never.status} ${never.body.code} / ${stale.status} ${stale.body.code}`;
    }
    expect(got).toEqual(Object.fromEntries(kept().map((e) => [e.op.name, '401 pin_required / 401 pin_required'])));
  }, 240_000);
});

describe('delegated admin round trip with real logins', () => {
  let h: AuthApp;
  let authPool: DbPool;

  beforeAll(async () => {
    authPool = poolFor(t, 4);
    h = await authApp(authPool);
  });

  afterAll(async () => {
    await h.app.close();
    await authPool.end();
  });

  it('admin adds a person, enrols her phone, resets her PIN (new PIN on next login), and cannot touch the owner', async () => {
    const owner = await ownerPhone(t, h.app, A.companyId, A.userIds.owner, '483920');
    const admin = await enrolAndLogin(h.app, await codeFor(h.app, owner.token!, A.userIds.admin), '702418');
    const call = (name: string, payload: object, token = admin.token!) => post(h.app, `/v1/op/${name}`, payload, token);

    const created = await call('people.create', { displayName: 'Nadia', phone: newPhone(), roleId: A.roleIds.magasin, facePhotoPath: fileRef() });
    expect(created.status).toBe(200);
    const nadiaId = (created.body.data as { id: string }).id;
    const nadia = await enrolAndLogin(h.app, await codeFor(h.app, admin.token!, nadiaId), '591736');
    expect((await call('me.permissions', {}, nadia.token)).body.data).toEqual(['production.draft', 'purchases.draft', 'stock.view_movements']);

    // Her second phone (PIN set before the reset).
    const nadia2 = await enrolAndLogin(h.app, await codeFor(h.app, admin.token!, nadiaId), '591736');
    // Reset on the phone she holds in front of the admin (the first one) only.
    expect(await call('people.reset_pin', { userId: nadiaId, deviceId: nadia.deviceId })).toEqual({ status: 200, body: { data: { ok: true } } });
    expect(await post(h.app, '/v1/auth/pin', { deviceSecret: nadia2.secret, pin: '374015' })).toEqual({ status: 401, body: { code: 'pin_not_allowed' } });
    expect(await post(h.app, '/v1/auth/login', { deviceSecret: nadia2.secret, pin: '591736' })).toEqual({ status: 401, body: { code: 'invalid_login' } });
    expect((await call('me.permissions', {}, nadia.token)).status).toBe(401);
    expect(await post(h.app, '/v1/auth/login', { deviceSecret: nadia.secret, pin: '591736' })).toEqual({ status: 401, body: { code: 'new_pin_required' } });
    expect((await post(h.app, '/v1/auth/pin', { deviceSecret: nadia.secret, pin: '820461' })).status).toBe(200);
    expect((await post(h.app, '/v1/auth/login', { deviceSecret: nadia.secret, pin: '820461' })).status).toBe(200);
    // Another phone's secret never gets new_pin_required.
    expect(await post(h.app, '/v1/auth/login', { deviceSecret: newSecret(), pin: '820461' })).toEqual({ status: 401, body: { code: 'invalid_login' } });

    const refused = { status: 403, body: { code: 'forbidden_role' } };
    expect(await call('people.set_role', { userId: A.userIds.owner, roleId: A.roleIds.worker })).toEqual(refused);
    expect(await call('people.reset_pin', { userId: A.userIds.owner, deviceId: owner.deviceId })).toEqual(refused);
    expect(await call('people.unlock', { userId: A.userIds.owner, deviceId: owner.deviceId })).toEqual(refused);
    // A phone that is not hers -> 404.
    expect(await call('people.reset_pin', { userId: nadiaId, deviceId: admin.deviceId })).toEqual({ status: 404, body: { code: 'not_found' } });
    expect(await call('people.set_active', { userId: A.userIds.owner, active: false })).toEqual(refused);
    expect(await call('devices.revoke', { deviceId: owner.deviceId })).toEqual(refused);
    expect(await post(h.app, '/v1/auth/enrolments', { forUserId: A.userIds.owner, isShop: false, label: 'x' }, admin.token)).toEqual(refused);
    expect(await call('people.set_role', { userId: nadiaId, roleId: A.roleIds.owner })).toEqual(refused);
    expect(await call('people.set_role', { userId: A.userIds.admin, roleId: A.roleIds.finance })).toEqual(refused);
    expect(await call('roles.set_permissions', { roleId: A.roleIds.admin, codes: ['costs.view'] })).toEqual(refused);
    // The owner still works.
    expect((await call('me.permissions', {}, owner.token)).status).toBe(200);
    // No PIN, secret or token in any log line.
    const logs = h.logs.join('\n');
    for (const s of [owner.secret, owner.token!, admin.secret, admin.token!, nadia.secret, nadia2.secret]) {
      expect(logs).not.toContain(s);
    }
    // A PIN is 6 digits: match it as a whole number, not inside a longer one ("responseTime":8.591736000002 is not a PIN).
    for (const pin of ['591736', '820461', '702418', '374015']) {
      expect(containsPin(logs, pin)).toBe(false);
    }
  });
});

describe('containsPin (log check)', () => {
  it('finds a PIN written in a log message, even next to text, but not inside a longer number', () => {
    expect(containsPin('{"msg":"login failed for pin 591736"}', '591736')).toBe(true);
    expect(containsPin('pin=591736,', '591736')).toBe(true);
    expect(containsPin('591736', '591736')).toBe(true);
    expect(containsPin('"responseTime":8.591736000002129', '591736')).toBe(false);
    expect(containsPin('id 12591736', '591736')).toBe(false);
  });
});

describe('plan gate (0060) over the whole registry, company A as its owner', () => {
  const setEnd = (offsetDays: number) =>
    t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + $2::int WHERE id = $1`, [A.companyId, offsetDays]));
  // A name that says "read": it must never need a write.
  // No "reorder": stock.reorder is a read listed in read-ops.ts; task_stages.reorder (0066) is a write.
  const READ = /\.(list|get|aggregate|calendar|summary|thread|waiting|rates|faces|assignable|mine|on_hand|items|moves|suggest|remaining|margin_analysis|status|permissions|company)$/;
  // One write per module -> the table whose row count must not move.
  const WRITES: Record<string, string> = {
    'quotes.create': 'quotes',
    'purchase_orders.create': 'purchase_orders',
    'stock.transfer': 'stock_movements',
    'payments.record': 'payments',
    'people.create': 'users',
    'notes.post': 'record_notes',
    'activity_types.save': 'activity_types',
    'customers.create': 'customers',
    'drive_documents.create': 'drive_documents',
    'drive_folders.save': 'drive_folders',
    'chantiers.create': 'chantiers',
    'site_requests.draft': 'site_requests',
    'tenders.create': 'tenders',
    'price_lists.save': 'price_lists',
    'bank_deposits.save': 'bank_deposits',
    'delivery_returns.create': 'delivery_returns',
    'checks.decide_many': 'text_check_batches',
  };
  const count = async (table: string) => (await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)))[0]!.n;

  it('read-only (trial ended 5 days ago): every read op runs; devices.revoke works; every other write is refused (one per module changes no row)', async () => {
    expect([...PLAN_READ_ONLY_WRITE_ALLOW]).toEqual([
      'devices.revoke', 'people.set_active', 'whatsapp.link_revoke',
      // 1635
      'contact_sources.disconnect',
      // Onboarding
      'onboarding.set_later', 'onboarding.hide', 'onboarding.welcome_once',
    ]);
    await setEnd(-5);
    try {
      const k = tok(A, 'owner');
      const readRefused: string[] = [];
      const writesPassed: string[] = [];
      const errors: string[] = [];
      let reads = 0;
      for (const e of REGISTRY.values()) {
        const name = e.op.name;
        const table = WRITES[name];
        const before = table ? await count(table) : 0;
        const body = await BODIES[name]!();
        const res = await op(name, k, body);
        if (res.status === 500 || res.body.code === 'invalid_input') errors.push(`${name}:${res.status}:${res.body.code}:${errCodeOf(res.body.requestId)}`);
        if (isRead(name) || READ.test(name)) {
          reads++;
          if (res.body.code === 'account_read_only') readRefused.push(name);
        } else if (name === 'people.set_active') {
          // Its sample body deactivates (active: false): allowed; re-activating is refused.
          expect([name, (body as { active: boolean }).active, res.status]).toEqual([name, false, 200]);
          const again = await op(name, k, { ...body, active: true });
          expect([name, again]).toEqual([name, { status: 403, body: { code: 'account_read_only' } }]);
        } else if (planOnboardingWriteAllowed(name)) {
          expect([name, res.status]).toEqual([name, name === 'onboarding.welcome_once' ? 403 : 200]);
          if (name === 'onboarding.welcome_once') expect(res.body.code).toBe('forbidden_role');
        } else if (name === 'whatsapp.link_revoke') {
          // Self-revoke (userId omitted) passes the read-only gate (unknown phone -> 404 not_found).
          expect([name, res.status, res.body.code]).toEqual([name, 404, 'not_found']);
          // Seed a real link for another member so the UPDATE hits SET TRANSACTION READ ONLY -> 403 account_read_only.
          const otherPhone = newPhone();
          await t.asAdmin((q) =>
            q(
              `INSERT INTO public.whatsapp_sender_links (company_id, user_id, phone_e164, status, active, verify_code_hash, verify_expires_at, verified_by)
               VALUES ($1::uuid, $2::uuid, $3::text, 'pending', false, repeat('a', 64), now() + interval '15 minutes', $2::uuid)`,
              [A.companyId, A.userIds.achats, otherPhone],
            ),
          );
          const other = await op(name, k, { phoneE164: otherPhone, userId: A.userIds.achats });
          expect([name, other]).toEqual([name, { status: 403, body: { code: 'account_read_only' } }]);
          // Real self-revoke (owner's own link, userId omitted) succeeds on read-only.
          const ownPhone = newPhone();
          await t.asAdmin((q) =>
            q(
              `INSERT INTO public.whatsapp_sender_links (company_id, user_id, phone_e164, status, active, verify_code_hash, verify_expires_at, verified_by)
               VALUES ($1::uuid, $2::uuid, $3::text, 'pending', false, repeat('b', 64), now() + interval '15 minutes', $2::uuid)`,
              [A.companyId, A.userIds.owner, ownPhone],
            ),
          );
          const selfOk = await op(name, k, { phoneE164: ownPhone });
          expect([name, selfOk.status]).toEqual([name, 200]);
          const [row] = await t.asAdmin((q) =>
            q<{ status: string }>('SELECT status FROM public.whatsapp_sender_links WHERE company_id = $1::uuid AND phone_e164 = $2::text', [A.companyId, ownPhone]),
          );
          expect(row?.status).toBe('revoked');
        } else if (PLAN_READ_ONLY_WRITE_ALLOW.includes(name)) {
          expect([name, res.status]).toEqual([name, 200]);
          const d = await t.asAdmin((q) => q<{ r: boolean }>('SELECT revoked_at IS NOT NULL AS r FROM enrolled_devices WHERE id = $1', [(body as { deviceId: string }).deviceId]));
          expect(d[0]!.r).toBe(true);
        } else if (res.status === 200) {
          writesPassed.push(name);
        }
        if (table) {
          expect([name, res.status, res.body.code]).toEqual([name, 403, 'account_read_only']);
          expect([name, await count(table)]).toEqual([name, before]);
        }
      }
      expect(errors).toEqual([]);
      expect(readRefused).toEqual([]);
      expect(writesPassed).toEqual([]);
      expect(reads).toBeGreaterThan(60);
      expect((await op('plan.status', k)).body.data).toMatchObject({ state: 'trial', access: 'read_only', daysLeft: -5, isOwner: true });
    } finally {
      await setEnd(30);
    }
  }, 240_000);

  it('blocked (trial ended 31 days ago): only PLAN_BLOCKED_ALLOW runs; every other op -> 403 account_blocked', async () => {
    expect([...PLAN_BLOCKED_ALLOW].sort()).toEqual([
      'me.company', 'me.permissions',
      // Onboarding
      'onboarding.hide', 'onboarding.set_later', 'onboarding.status', 'onboarding.welcome_once',
      'plan.invoice_print', 'plan.status',
    ]);
    await setEnd(-31);
    try {
      const got: Record<string, string> = {};
      const want: Record<string, string> = {};
      for (const e of REGISTRY.values()) {
        const res = await op(e.op.name, tok(A, 'owner'), await BODIES[e.op.name]!());
        got[e.op.name] = res.status === 200 ? 'ok' : `${res.status}:${res.body.code}`;
        want[e.op.name] = e.op.name === 'onboarding.welcome_once' ? '403:forbidden_role'
          // 1455: the invoice op is allowed to a blocked owner; the sample payment does not exist, so it reaches the database and answers 404
          : e.op.name === 'plan.invoice_print' ? '404:not_found'
          : PLAN_BLOCKED_ALLOW.includes(e.op.name) ? 'ok' : '403:account_blocked';
      }
      expect(got).toEqual(want);
      expect(got['devices.revoke']).toBe('403:account_blocked');
      expect(got['people.set_active']).toBe('403:account_blocked');
      expect((await op('plan.status', tok(A, 'worker'))).body.data).toEqual({ state: 'trial', access: 'blocked', daysLeft: null, trialEndsOn: null, isOwner: false, tier: 'marches', offers: expect.objectContaining({ vatBp: 2000 }) });
    } finally {
      await setEnd(30);
    }
    expect((await op('quotes.list', tok(A, 'owner'))).status).toBe(200);
  }, 240_000);
});
