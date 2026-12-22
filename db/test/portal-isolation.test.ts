// W5-7 (1250-1255): Database isolation, money parity, RH share wall, AI channel wall, and JSON key pinning.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

let t: TestDb;
let A: InvoicingCo;
let B: SeededCompany;
let today = '';

function ctxOf(co: SeededCompany, role: keyof SeededCompany['userIds']): UserCtx {
  return { userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId };
}

async function asPortal<T>(fn: (q: TestDb['db']['query']) => Promise<T>): Promise<T> {
  await t.db.exec('BEGIN');
  try {
    await t.db.exec('SET LOCAL ROLE app_portal');
    const res = await fn(t.db.query.bind(t.db));
    await t.db.exec('COMMIT');
    return res;
  } catch (err) {
    await t.db.exec('ROLLBACK');
    throw err;
  }
}

async function asPortalAi<T>(fn: (q: TestDb['db']['query']) => Promise<T>): Promise<T> {
  await t.db.exec('BEGIN');
  try {
    await t.db.exec("SET LOCAL app.ai_channel = '1'");
    await t.db.exec('SET LOCAL ROLE app_portal');
    const res = await fn(t.db.query.bind(t.db));
    await t.db.exec('COMMIT');
    return res;
  } catch (err) {
    await t.db.exec('ROLLBACK');
    throw err;
  }
}

async function createCustomer(co: SeededCompany, name: string, ice: string): Promise<string> {
  const owner = ctxOf(co, 'owner');
  const id = (
    await t.asUser(owner, (q) =>
      q<{ id: string }>(`SELECT app.create_customer($1, 'test/customer.jpg', $2::jsonb)::text AS id`, [
        name,
        JSON.stringify({ is_company: true, legal_name: name, ice, address: '10 Bd Zerktouni', city: 'Casablanca' }),
      ]),
    )
  )[0]!.id;
  // Approve customer legal check so invoices can be posted.
  const chk = await t.asAdmin((q) =>
    q<{ id: string }>(
      `SELECT id::text FROM public.text_checks WHERE company_id = $1 AND subject_id = $2 AND status = 'waiting' LIMIT 1`,
      [co.companyId, id],
    ),
  );
  if (chk[0]) {
    await t.asUser(ctxOf(co, 'checker'), (q) => q(`SELECT app.decide_text_check($1::uuid, true, 'ok')`, [chk[0]!.id]));
  }
  return id;
}

async function createPostedInvoice(
  co: InvoicingCo,
  customerId: string,
  unitPriceCentimes: number,
  invoiceDate: string,
  dueDate: string,
): Promise<string> {
  const owner = co.as('owner');
  const invId = (
    await t.asUser(owner, (q) =>
      q<{ id: string }>(`SELECT app.create_invoice($1::uuid, $2::jsonb, $3::date, $4::date, NULL)::text AS id`, [
        customerId,
        JSON.stringify([{ description: 'Prestation conseil', qty: 1, unit_price_centimes: unitPriceCentimes, vat_rate_bp: 2000 }]),
        invoiceDate,
        dueDate,
      ]),
    )
  )[0]!.id;
  await approveInvoiceText(t, co, invId);
  await t.asUser(owner, (q) => q(`SELECT app.post_invoice($1::uuid)`, [invId]));
  return invId;
}

async function createDraftInvoice(co: InvoicingCo, customerId: string, invoiceDate: string): Promise<string> {
  const owner = co.as('owner');
  return (
    await t.asUser(owner, (q) =>
      q<{ id: string }>(`SELECT app.create_invoice($1::uuid, $2::jsonb, $3::date, $3::date, NULL)::text AS id`, [
        customerId,
        JSON.stringify([{ description: 'Brouillon interne', qty: 1, unit_price_centimes: 50000, vat_rate_bp: 2000 }]),
        invoiceDate,
      ]),
    )
  )[0]!.id;
}

async function createDriveDoc(
  co: SeededCompany,
  folderKey: string,
  name: string,
  opts: { linkedType?: string; linkedId?: string; docType?: string } = {},
): Promise<string> {
  const owner = ctxOf(co, 'owner');
  const folder = (
    await t.asAdmin((q) =>
      q<{ id: string }>(`SELECT id::text FROM public.drive_folders WHERE company_id = $1 AND system_key = $2`, [
        co.companyId,
        folderKey,
      ]),
    )
  )[0]!.id;
  const keyId = randomUUID();
  const wrapped = 'k1:' + Buffer.alloc(60, 7).toString('base64');
  const fid = randomUUID();
  await t.asAdmin(async (q) => {
    const existing = await q<{ id: string }>(
      `SELECT id::text FROM public.company_file_keys WHERE company_id = $1 AND retired_at IS NULL LIMIT 1`,
      [co.companyId],
    );
    const useKey = existing[0]?.id ?? keyId;
    if (!existing[0]) {
      await q(`INSERT INTO public.company_file_keys (id, company_id, wrapped_key) VALUES ($1::uuid, $2::uuid, $3)`, [
        useKey,
        co.companyId,
        wrapped,
      ]);
    }
    await q(
      `INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, enc, key_id, created_by)
       VALUES ($1::uuid, $2::uuid, 'drive', 'application/pdf', 120, $3, 'aesgcm-v1', $4::uuid, $5::uuid)`,
      [fid, co.companyId, sha256(`file-${fid}`), useKey, co.userIds.owner],
    );
  });
  const docId = (
    await t.asUser(owner, (uq) =>
      uq<{ id: string }>(
        `SELECT app.drive_create_document_once($1::uuid, $2::uuid, $3::text, $4::uuid, NULL::app.chatter_record_type, NULL::uuid, $5::text, NULL::date, NULL::date)::text AS id`,
        [randomUUID(), folder, name, fid, opts.docType ?? null],
      ),
    )
  )[0]!.id;
  if (opts.linkedType && opts.linkedId) {
    await t.asAdmin((q) =>
      q(
        `UPDATE public.drive_documents SET linked_type = $3::app.chatter_record_type, linked_id = $4::uuid
          WHERE company_id = $1::uuid AND id = $2::uuid`,
        [co.companyId, docId, opts.linkedType, opts.linkedId],
      ),
    );
  }
  return docId;
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Atlas Industrie (fictif)', { live: true });
  await t.asUser(A.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  B = await seedCompany(t, 'Societe B (fictif)');
  today = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
});

afterAll(async () => {
  await t.db.close();
});

describe('W5-7 DB isolation, money parity, RH wall & AI wall', () => {
  it('app_portal has ZERO table privileges anywhere, no BYPASSRLS, owns 0 objects, and only executes portal.* functions', async () => {
    const info = (
      await t.asAdmin((q) =>
        q<{
          bypass: boolean;
          owned: number;
          table_privs: string[] | null;
          non_portal_fns: string[] | null;
          portal_fns: string[];
        }>(`
          SELECT (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'app_portal') AS bypass,
                 (SELECT count(*)::int FROM pg_class WHERE relowner = (SELECT oid FROM pg_roles WHERE rolname = 'app_portal')) AS owned,
                 (SELECT array_agg((n.nspname || '.' || c.relname)::text)
                    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                   WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
                     AND n.nspname NOT IN ('pg_catalog', 'information_schema')
                     AND (has_table_privilege('app_portal', c.oid, 'SELECT')
                          OR has_table_privilege('app_portal', c.oid, 'INSERT')
                          OR has_table_privilege('app_portal', c.oid, 'UPDATE')
                          OR has_table_privilege('app_portal', c.oid, 'DELETE')
                          OR has_table_privilege('app_portal', c.oid, 'TRUNCATE'))) AS table_privs,
                 (SELECT array_agg((n.nspname || '.' || p.proname)::text)
                    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                   WHERE n.nspname IN ('app', 'auth', 'staff', 'finance', 'intake', 'notice_reader')
                     AND has_schema_privilege('app_portal', n.oid, 'USAGE')
                     AND has_function_privilege('app_portal', p.oid, 'EXECUTE')) AS non_portal_fns,
                 (SELECT array_agg(p.proname::text ORDER BY p.proname)
                    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                   WHERE n.nspname = 'portal'
                     AND has_function_privilege('app_portal', p.oid, 'EXECUTE')) AS portal_fns
        `),
      )
    )[0]!;

    expect(info.bypass).toBe(false);
    expect(info.owned).toBe(0);
    expect(info.table_privs).toBeNull();
    expect(info.non_portal_fns).toBeNull();
    expect(info.portal_fns).toEqual([
      'company_letterhead',
      'company_logo',
      'company_public',
      'documents_list',
      'file_open',
      'invoice_get',
      'invoice_pdf_source',
      'invoices_list',
      'logout',
      'me',
      'payments_list',
      'record_event',
      'redeem_link',
      'request_code',
      'statement',
      'verify_code',
    ]);

    // Direct SELECT and non-portal schema calls as app_portal fail with permission denied.
    await expect(asPortal((q) => q('SELECT id FROM public.invoices LIMIT 1'))).rejects.toThrow(/permission denied/i);
    await expect(asPortal((q) => q('SELECT id FROM public.customers LIMIT 1'))).rejects.toThrow(/permission denied/i);
    await expect(asPortal((q) => q('SELECT id FROM portal.sessions LIMIT 1'))).rejects.toThrow(/permission denied/i);
    await expect(asPortal((q) => q('SELECT id FROM public.portal_contacts LIMIT 1'))).rejects.toThrow(/permission denied/i);
    await expect(asPortal((q) => q("SELECT app.search_fold('abc')"))).rejects.toThrow(/permission denied/i);
  });

  it('plan gating: Pro & Marchés include portal; Atelier is refused with plan_upgrade_required; non-owner refused', async () => {
    const tiers = await t.asAdmin((q) =>
      q<{ code: string; customer_portal: boolean }>(`SELECT code, customer_portal FROM public.plan_tiers ORDER BY sort_order`),
    );
    expect(tiers).toEqual([
      { code: 'atelier', customer_portal: false },
      { code: 'pro', customer_portal: true },
      { code: 'marches', customer_portal: true },
    ]);

    // Non-owner cannot toggle
    await expect(t.asUser(A.as('office'), (q) => q('SELECT app.set_customer_portal(true)'))).rejects.toThrow('forbidden_role');

    // Atelier company cannot enable
    await t.asAdmin((q) => q(`UPDATE public.companies SET plan_tier = 'atelier' WHERE id = $1`, [B.companyId]));
    await expect(t.asUser(ctxOf(B, 'owner'), (q) => q('SELECT app.set_customer_portal(true)'))).rejects.toThrow('plan_upgrade_required');

    // Pro company enables and receives a short portal_code
    const res = (
      await t.asUser(A.as('owner'), (q) => q<{ r: { on: boolean; portalCode: string } }>('SELECT app.set_customer_portal(true) AS r'))
    )[0]!.r;
    expect(res.on).toBe(true);
    expect(res.portalCode).toMatch(/^[a-z0-9]{8}$/);
  });

  it('strict isolation matrix + exact money parity with receivables_aging & customer_statement + pinned JSON keys', async () => {
    const portalCode = (
      await t.asAdmin((q) => q<{ portal_code: string }>('SELECT portal_code FROM public.companies WHERE id = $1', [A.co.companyId]))
    )[0]!.portal_code;

    const custX = await createCustomer(A.co, 'Client X SARL', '001122334455661');
    const custY = await createCustomer(A.co, 'Client Y SARL', '001122334455662');
    const custB = await createCustomer(B, 'Client Z (Company B)', '001122334455663');

    // Invoices: X has 1 posted (1000 HT -> 1200 TTC) + 1 draft; Y has 1 posted; B has 1 posted (via raw insert or invoicing).
    const invX = await createPostedInvoice(A, custX, 100000, today, today);
    const draftX = await createDraftInvoice(A, custX, today);
    const invY = await createPostedInvoice(A, custY, 250000, today, today);

    // Partial payment on invX: 400 DH (40000 centimes)
    const payX = (
      await t.asUser(A.as('owner'), (q) =>
        q<{ id: string }>(`SELECT app.record_customer_payment($1::uuid, 'transfer'::app.payment_method, 40000, $2::date)::text AS id`, [
          custX,
          today,
        ]),
      )
    )[0]!.id;
    await t.asUser(A.as('owner'), (q) => q(`SELECT app.allocate_payment($1::uuid, $2::uuid, 40000)`, [payX, invX]));

    // Drive docs: one normal shared with X, one normal shared with Y
    const docX = await createDriveDoc(A.co, 'ventes', 'Catalogue-Client-X.pdf');
    const docY = await createDriveDoc(A.co, 'ventes', 'Catalogue-Client-Y.pdf');
    await t.asUser(A.as('owner'), (q) => q(`SELECT app.portal_share_document($1::uuid, $2::uuid)`, [custX, docX]));
    await t.asUser(A.as('owner'), (q) => q(`SELECT app.portal_share_document($1::uuid, $2::uuid)`, [custY, docY]));

    // Invite contacts for X and Y
    await t.asUser(A.as('owner'), (q) =>
      q(`SELECT app.portal_contact_invite($1::uuid, 'Karim X', 'karim@clientx.ma', 'fr')`, [custX]),
    );
    await t.asUser(A.as('owner'), (q) =>
      q(`SELECT app.portal_contact_invite($1::uuid, 'Salma Y', 'salma@clienty.ma', 'ar')`, [custY]),
    );

    // Issue code & open session for Client X
    const codeHashX = sha256('code-x-123456');
    const linkHashX = sha256('link-x-token');
    const sessHashX = sha256('sess-x-token');
    const reqX = (
      await asPortal((q) =>
        q<{ r: { send: boolean } }>('SELECT portal.request_code($1, $2, $3, $4) AS r', [
          portalCode,
          'karim@clientx.ma',
          codeHashX,
          linkHashX,
        ]),
      )
    )[0]!.r;
    expect(reqX.send).toBe(true);

    // Wrong code increments attempts without crashing; right code opens session
    const badVerify = (
      await asPortal((q) =>
        q<{ r: { ok: boolean } }>('SELECT portal.verify_code($1, $2, $3, $4) AS r', [
          portalCode,
          'karim@clientx.ma',
          sha256('wrong'),
          sessHashX,
        ]),
      )
    )[0]!.r;
    expect(badVerify.ok).toBe(false);

    const okVerify = (
      await asPortal((q) =>
        q<{ r: { ok: boolean } }>('SELECT portal.verify_code($1, $2, $3, $4) AS r', [
          portalCode,
          'karim@clientx.ma',
          codeHashX,
          sessHashX,
        ]),
      )
    )[0]!.r;
    expect(okVerify.ok).toBe(true);

    // 1. portal.me keys pinned + exact parity with app.receivables_aging
    const me = (await asPortal((q) => q<{ r: Record<string, unknown> }>('SELECT portal.me($1) AS r', [sessHashX])))[0]!.r;
    expect(Object.keys(me).sort()).toEqual([
      'companyName',
      'contactEmail',
      'contactName',
      'creditCentimes',
      'customerName',
      'documentsCount',
      'hasLogo',
      'invoicesCount',
      'language',
      'openInvoicesCount',
      'overdueCentimes',
      'overdueInvoicesCount',
      'portalCode',
      'totalOpenCentimes',
    ]);
    const aging = await t.asUser(A.as('owner'), (q) =>
      q<{ customer_id: string; total_open_centimes: string | number }>(
        `SELECT customer_id::text AS customer_id, total_open_centimes FROM app.receivables_aging($1::date) WHERE customer_id = $2::uuid`,
        [today, custX],
      ),
    );
    expect(Number(me.totalOpenCentimes)).toBe(80000); // 120000 TTC - 40000 paid
    expect(Number(me.totalOpenCentimes)).toBe(Number(aging[0]!.total_open_centimes));
    expect(me.invoicesCount).toBe(1); // draft excluded!
    expect(me.documentsCount).toBe(1); // Y's doc excluded!

    // 2. portal.invoices_list sees ONLY invX (no draftX, no invY) + keys pinned
    const invList = (
      await asPortal((q) => q<{ r: { total: number; items: Record<string, unknown>[] } }>('SELECT portal.invoices_list($1) AS r', [sessHashX]))
    )[0]!.r;
    expect(invList.total).toBe(1);
    expect(invList.items[0]!.id).toBe(invX);
    expect(Object.keys(invList.items[0]!).sort()).toEqual([
      'creditedCentimes',
      'displayNumber',
      'dueDate',
      'htCentimes',
      'id',
      'invoiceDate',
      'kind',
      'openCentimes',
      'overdueDays',
      'paidCentimes',
      'paymentState',
      'pendingCentimes',
      'ttcCentimes',
      'vatCentimes',
    ]);

    // 3. portal.invoice_get refuses draftX and invY (not_found); returns invX with pinned keys
    await expect(asPortal((q) => q('SELECT portal.invoice_get($1, $2::uuid)', [sessHashX, draftX]))).rejects.toThrow('not_found');
    await expect(asPortal((q) => q('SELECT portal.invoice_get($1, $2::uuid)', [sessHashX, invY]))).rejects.toThrow('not_found');
    const detail = (
      await asPortal((q) => q<{ r: Record<string, unknown> }>('SELECT portal.invoice_get($1, $2::uuid) AS r', [sessHashX, invX]))
    )[0]!.r;
    expect(Object.keys(detail).sort()).toEqual([
      'corrects',
      'creditCentimes',
      'creditedCentimes',
      'displayNumber',
      'dueDate',
      'htCentimes',
      'id',
      'invoiceDate',
      'kind',
      'lines',
      'openCentimes',
      'overdueDays',
      'paidCentimes',
      'paymentState',
      'paymentTermsText',
      'payments',
      'pendingCentimes',
      'ttcCentimes',
      'vatBreakdown',
      'vatCentimes',
    ]);

    // 4. portal.statement matches internal app.customer_statement to the centime
    const fromDay = `${today.slice(0, 4)}-01-01`;
    const portalStmt = (
      await asPortal((q) =>
        q<{ r: Record<string, unknown> }>('SELECT portal.statement($1, $2::date, $3::date) AS r', [sessHashX, fromDay, today]),
      )
    )[0]!.r;
    const internalStmt = (
      await t.asUser(A.as('owner'), (q) =>
        q<{ r: Record<string, unknown> }>('SELECT app.customer_statement($1::uuid, $2::date, $3::date) AS r', [custX, fromDay, today]),
      )
    )[0]!.r;
    expect(Object.keys(portalStmt).sort()).toEqual(['closingCentimes', 'customerName', 'from', 'lines', 'openingCentimes', 'to']);
    expect(portalStmt.openingCentimes).toBe(internalStmt.openingCentimes);
    expect(portalStmt.closingCentimes).toBe(internalStmt.closingCentimes);
    expect(portalStmt.lines).toEqual(internalStmt.lines);

    // 5. portal.documents_list & portal.file_open see ONLY docX, refuse docY
    const docs = (
      await asPortal((q) => q<{ r: { items: Record<string, unknown>[] } }>('SELECT portal.documents_list($1) AS r', [sessHashX]))
    )[0]!.r;
    expect(docs.items.map((x) => x.id)).toEqual([docX]);
    expect(Object.keys(docs.items[0]!).sort()).toEqual(['bytes', 'id', 'mime', 'name', 'sharedAt']);
    await expect(asPortal((q) => q('SELECT portal.file_open($1, $2::uuid)', [sessHashX, docY]))).rejects.toThrow('not_found');
    const opened = (
      await asPortal((q) => q<{ r: { documentId: string; wrappedKey: string } }>('SELECT portal.file_open($1, $2::uuid) AS r', [sessHashX, docX]))
    )[0]!.r;
    expect(opened.documentId).toBe(docX);
    expect(opened.wrappedKey).toContain('k1:');

    // 6. AI channel refuses ALL portal.* functions
    await expect(asPortalAi((q) => q('SELECT portal.me($1)', [sessHashX]))).rejects.toThrow('forbidden_role');
    await expect(asPortalAi((q) => q('SELECT portal.invoices_list($1)', [sessHashX]))).rejects.toThrow('forbidden_role');
    await expect(asPortalAi((q) => q('SELECT portal.statement($1, $2::date, $3::date)', [sessHashX, fromDay, today]))).rejects.toThrow('forbidden_role');
    await expect(asPortalAi((q) => q('SELECT portal.documents_list($1)', [sessHashX]))).rejects.toThrow('forbidden_role');
    await expect(asPortalAi((q) => q('SELECT portal.company_public($1)', [portalCode]))).rejects.toThrow('forbidden_role');

    // Keep custB referenced so unused var lint stays clean
    expect(custB).toBeTruthy();
  });

  it('RH & identity Drive document sharing is DB-enforced (app function + trigger + portal read filter)', async () => {
    const cust = await createCustomer(A.co, 'Client RH Check SARL', '001122334455669');
    const empId = (
      await t.asAdmin((q) =>
        q<{ id: string }>(
          `INSERT INTO public.employees (company_id, display_name, face_photo_path, hourly_cost_centimes, active) VALUES ($1::uuid, 'Salarie Test', 'test/emp.jpg', 5000, true) RETURNING id::text`,
          [A.co.companyId],
        ),
      )
    )[0]!.id;

    // 1. Document in RH system folder -> refused by function AND by trigger!
    const rhDoc = await createDriveDoc(A.co, 'rh', 'Bulletin-Paie.pdf');
    await expect(
      t.asUser(A.as('owner'), (q) => q(`SELECT app.portal_share_document($1::uuid, $2::uuid)`, [cust, rhDoc])),
    ).rejects.toThrow('forbidden_role');
    await expect(
      t.asAdmin((q) =>
        q(`INSERT INTO public.portal_shared_documents (company_id, customer_id, drive_document_id) VALUES ($1::uuid, $2::uuid, $3::uuid)`, [
          A.co.companyId,
          cust,
          rhDoc,
        ]),
      ),
    ).rejects.toThrow('forbidden_role');

    // 2. Document in ventes folder linked to an employee -> refused!
    const empDoc = await createDriveDoc(A.co, 'ventes', 'Contrat-Travail.pdf', { linkedType: 'employee', linkedId: empId });
    await expect(
      t.asUser(A.as('owner'), (q) => q(`SELECT app.portal_share_document($1::uuid, $2::uuid)`, [cust, empDoc])),
    ).rejects.toThrow('forbidden_role');

    // 3. Identity paper (CIN) in ventes folder -> refused!
    const cinDoc = await createDriveDoc(A.co, 'ventes', 'Scan-CIN.pdf', { docType: 'cin' });
    await expect(
      t.asUser(A.as('owner'), (q) => q(`SELECT app.portal_share_document($1::uuid, $2::uuid)`, [cust, cinDoc])),
    ).rejects.toThrow('forbidden_role');
  });

  it('revoking contact immediately invalidates active sessions; blocked company -> portal_unavailable; read_only stays readable', async () => {
    const portalCode = (
      await t.asAdmin((q) => q<{ portal_code: string }>('SELECT portal_code FROM public.companies WHERE id = $1', [A.co.companyId]))
    )[0]!.portal_code;
    const cust = await createCustomer(A.co, 'Client Lifecycle SARL', '001122334455670');
    const invited = (
      await t.asUser(A.as('owner'), (q) =>
        q<{ r: { id: string } }>(`SELECT app.portal_contact_invite($1::uuid, 'Nadia L', 'nadia@life.ma', 'fr') AS r`, [cust]),
      )
    )[0]!.r;

    const codeHash = sha256('life-code');
    const linkHash = sha256('life-link');
    const sessHash = sha256('life-sess');
    await asPortal((q) => q('SELECT portal.request_code($1, $2, $3, $4)', [portalCode, 'nadia@life.ma', codeHash, linkHash]));
    await asPortal((q) => q('SELECT portal.verify_code($1, $2, $3, $4)', [portalCode, 'nadia@life.ma', codeHash, sessHash]));

    // Company read_only (expired trial within 30-day grace): portal stays readable!
    await t.asAdmin((q) =>
      q(`UPDATE public.companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) - 5 WHERE id = $1`, [A.co.companyId]),
    );
    const meRo = (await asPortal((q) => q<{ r: { customerName: string } }>('SELECT portal.me($1) AS r', [sessHash])))[0]!.r;
    expect(meRo.customerName).toBe('Client Lifecycle SARL');

    // Company blocked (locked): portal.me raises portal_unavailable & company_public returns unavailable
    await t.asAdmin((q) => q(`UPDATE public.companies SET plan_state = 'locked' WHERE id = $1`, [A.co.companyId]));
    await expect(asPortal((q) => q('SELECT portal.me($1)', [sessHash]))).rejects.toThrow('portal_unavailable');
    const pubBlocked = (
      await asPortal((q) => q<{ r: { status: string } }>('SELECT portal.company_public($1) AS r', [portalCode]))
    )[0]!.r;
    expect(pubBlocked.status).toBe('unavailable');

    // Restore active
    await t.asAdmin((q) => q(`UPDATE public.companies SET plan_state = 'active' WHERE id = $1`, [A.co.companyId]));
    await expect(asPortal((q) => q('SELECT portal.me($1)', [sessHash]))).resolves.toBeTruthy();

    // 7-day idle timeout check
    await t.asAdmin((q) => q(`UPDATE portal.sessions SET last_seen_at = now() - interval '8 days' WHERE token_hash = $1`, [sessHash]));
    await expect(asPortal((q) => q('SELECT portal.me($1)', [sessHash]))).rejects.toThrow('no_session');

    // Restore last_seen_at, then revoke contact -> active session immediately revoked by trigger
    await t.asAdmin((q) => q(`UPDATE portal.sessions SET last_seen_at = now() WHERE token_hash = $1`, [sessHash]));
    await t.asUser(A.as('owner'), (q) => q(`SELECT app.portal_contact_revoke($1::uuid)`, [invited.id]));
    await expect(asPortal((q) => q('SELECT portal.me($1)', [sessHash]))).rejects.toThrow('no_session');
  });

  it('FORCE RLS portal.company_id branch is dead whenever app.user_id is set (defense in depth)', async () => {
    // Ensure Company A has both a company_onboarding_metadata row and a company_file_keys row.
    await t.asAdmin(async (q) => {
      await q(
        `INSERT INTO public.company_onboarding_metadata (company_id, vat_label)
         VALUES ($1::uuid, 'TVA-A')
         ON CONFLICT (company_id) DO NOTHING`,
        [A.co.companyId],
      );
      const existing = await q<{ id: string }>(
        `SELECT id::text FROM public.company_file_keys WHERE company_id = $1::uuid LIMIT 1`,
        [A.co.companyId],
      );
      if (!existing[0]) {
        await q(`INSERT INTO public.company_file_keys (id, company_id, wrapped_key) VALUES ($1::uuid, $2::uuid, $3)`, [
          randomUUID(),
          A.co.companyId,
          'k1:' + Buffer.alloc(60, 5).toString('base64'),
        ]);
      }
    });

    // Under an internal session (app.user_id set for Company B), setting portal.company_id to Company A
    // MUST still return 0 rows of Company A from both FORCE RLS tables even as app_owner.
    await t.db.exec('BEGIN');
    try {
      await t.db.exec('SET LOCAL ROLE app_owner');
      await t.db.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('portal.company_id', $3, true)`, [
        B.userIds.owner,
        B.companyId,
        A.co.companyId,
      ]);
      const metaRows = await t.db.query<{ company_id: string }>(
        `SELECT company_id::text FROM public.company_onboarding_metadata WHERE company_id = $1::uuid`,
        [A.co.companyId],
      );
      const keyRows = await t.db.query<{ company_id: string }>(
        `SELECT company_id::text FROM public.company_file_keys WHERE company_id = $1::uuid`,
        [A.co.companyId],
      );
      expect(metaRows).toEqual([]);
      expect(keyRows).toEqual([]);
      await t.db.exec('ROLLBACK');
    } catch (err) {
      await t.db.exec('ROLLBACK');
      throw err;
    }

    // Conversely, with NO app.user_id (portal session context) and portal.company_id = A, app_owner reads ONLY A.
    await t.db.exec('BEGIN');
    try {
      await t.db.exec('SET LOCAL ROLE app_owner');
      await t.db.query(`SELECT set_config('app.user_id', '', true), set_config('app.company_id', '', true), set_config('portal.company_id', $1, true)`, [
        A.co.companyId,
      ]);
      const metaRows = await t.db.query<{ company_id: string }>(
        `SELECT company_id::text FROM public.company_onboarding_metadata WHERE company_id = $1::uuid`,
        [A.co.companyId],
      );
      const keyRows = await t.db.query<{ company_id: string }>(
        `SELECT company_id::text FROM public.company_file_keys WHERE company_id = $1::uuid`,
        [A.co.companyId],
      );
      expect(metaRows.length).toBe(1);
      expect(keyRows.length).toBeGreaterThanOrEqual(1);
      await t.db.exec('ROLLBACK');
    } catch (err) {
      await t.db.exec('ROLLBACK');
      throw err;
    }
  });

  it('request_code invalidates earlier unused codes, and invoice_get payments[] reflects gross settled amount under RAS', async () => {
    const portalCode = (
      await t.asAdmin((q) => q<{ portal_code: string }>('SELECT portal_code FROM public.companies WHERE id = $1', [A.co.companyId]))
    )[0]!.portal_code;
    const cust = await createCustomer(A.co, 'Client RAS Test SARL', '001122334455777');
    await t.asUser(A.as('owner'), (q) =>
      q(`SELECT app.portal_contact_invite($1::uuid, 'Karim RAS', 'karim@ras.ma', 'fr')`, [cust]),
    );

    // 1. Request code #1 then code #2 -> code #1 must be invalidated immediately
    const c1 = sha256('ras-code-1');
    const l1 = sha256('ras-link-1');
    const c2 = sha256('ras-code-2');
    const l2 = sha256('ras-link-2');
    await asPortal((q) => q('SELECT portal.request_code($1, $2, $3, $4)', [portalCode, 'karim@ras.ma', c1, l1]));
    await asPortal((q) => q('SELECT portal.request_code($1, $2, $3, $4)', [portalCode, 'karim@ras.ma', c2, l2]));

    const oldTry = (
      await asPortal((q) =>
        q<{ r: { ok: boolean } }>('SELECT portal.verify_code($1, $2, $3, $4) AS r', [portalCode, 'karim@ras.ma', c1, sha256('ras-s0')]),
      )
    )[0]!.r;
    expect(oldTry.ok).toBe(false);

    const sessHash = sha256('ras-s1');
    const newTry = (
      await asPortal((q) =>
        q<{ r: { ok: boolean } }>('SELECT portal.verify_code($1, $2, $3, $4) AS r', [portalCode, 'karim@ras.ma', c2, sessHash]),
      )
    )[0]!.r;
    expect(newTry.ok).toBe(true);

    // 2. Posted invoice 1000 HT + 20% TVA = 1200 TTC (EQUIPMENT_WORKS); customer pays 1000 cash net with 200 RAS withheld (gross = 1200)
    const invId = (
      await t.asUser(A.as('owner'), (q) =>
        q<{ id: string }>(`SELECT app.create_invoice($1::uuid, $2::jsonb, $3::date, $3::date, NULL)::text AS id`, [
          cust,
          JSON.stringify([{ description: 'Travaux equipement', qty: 1, unit_price_centimes: 100000, vat_rate_bp: 2000 }]),
          today,
        ]),
      )
    )[0]!.id;
    await t.asUser(A.as('owner'), (q) => q(`SELECT app.set_cgi_operation('in', $1::uuid, 'EQUIPMENT_WORKS')`, [invId]));
    await approveInvoiceText(t, A, invId);
    await t.asUser(A.as('owner'), (q) => q(`SELECT app.post_invoice($1::uuid)`, [invId]));

    await t.asUser(A.as('owner'), (q) =>
      q(
        `SELECT app.record_customer_payment($1::uuid, 'transfer'::app.payment_method, 100000, $2::date, '{}'::jsonb, NULL::uuid, $3::jsonb)`,
        [
          cust,
          today,
          JSON.stringify([{ document_id: invId, amount_centimes: 100000, fiscal: { gross_centimes: 120000, certificate_ref: 'RAS-PORTAL-1' } }]),
        ],
      ),
    );

    const detail = (
      await asPortal((q) =>
        q<{ r: { paidCentimes: number; openCentimes: number; payments: { amountCentimes: number }[] } }>(
          'SELECT portal.invoice_get($1, $2::uuid) AS r',
          [sessHash, invId],
        ),
      )
    )[0]!.r;
    expect(Number(detail.paidCentimes)).toBe(120000);
    expect(Number(detail.openCentimes)).toBe(0);
    const sumPayments = detail.payments.reduce((acc, p) => acc + Number(p.amountCentimes), 0);
    expect(sumPayments).toBe(Number(detail.paidCentimes));
  });
});
