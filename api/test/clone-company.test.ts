// Synthetic tenants only. CI runs this suite with PGlite and a fresh PostgreSQL 16 database.
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openPg, type Db } from '../../db/src/db.js';
import { createTestDb, ledgerOn, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { instrumentBill } from '../../db/test/fixtures/issued-instruments.js';
import {
  approveInvoiceText,
  createInvoice,
  postInvoice,
  seedInvoicing,
  serviceLine,
  type InvoicingCo,
} from '../../db/test/fixtures/invoicing.js';
import { makePasswordHasher } from '../src/auth/password.js';
import { cloneCompany, deleteTestCompany } from '../src/cli/clone-company.js';
import { catalog } from '../src/cli/company-copy-data.js';
import { copyTables, skippedTables } from '../src/cli/company-copy-policy.js';
import { runIssueCredentials } from '../src/cli/issue-credentials.js';
import { decryptStream, encryptStream, newDataKey, unwrapKey, wrapKey } from '../src/files/crypto.js';
import { SILHOUETTE_PNG } from '../src/files/silhouette.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';
import { preetabliLines } from '../../contract/test/cnss-fixture.js';
import { useSeedCostBasis as useSeedBasisForSwitch } from '../../db/src/seed.js';

// The TTC -> HT switch needs an outside-VAT (ttc) company to start from; seeds are ht since S4 (#85).
useSeedBasisForSwitch('ttc');

let t: TestDb;
let source: InvoicingCo;
let root: string;
let sourceId: string;
let draft: string;
let posted: string;
let reservedBill: string;
const reservedBillRef = 'B2-COPY-001';
let driveBytes: Buffer;
const master = { id: 'test', key: newDataKey() };
const driveFile = randomUUID();
const plainFile = randomUUID();
const faceFile = randomUUID();
const notice = randomUUID();
const document = randomUUID();
const attachment = Buffer.from('synthetic attachment\n'.repeat(5000));
const photo = Buffer.from('synthetic catalog photo');
const rib = Buffer.from('000000000000000000001234');
const payRib = '011780000012345678901296';
const email = 'fixture@customer.example';
const phone = '+212699001234';
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const query = <T>(sql: string, params: unknown[] = []) => t.db.query<T>(sql, params);
type RegisterScope = { company_id: string; number: number | string; provisional?: true; [field: string]: unknown };
type RegisterSeries = {
  documents: (RegisterScope & { doc_type: string; number: number })[];
  contracts: RegisterScope[];
  ledger: RegisterScope[];
  physical: RegisterScope[];
  retiredTestCompanies?: string[];
};
const numberingSnapshot = async () => (await one<{
  v: { version: 2; lineage: string; generation: string; ancestors: string[]; observedAt: string; series: RegisterSeries } | null;
}>('SELECT app.numbering_register_snapshot() AS v')).v;
async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  const [row] = await query<T>(sql, params);
  if (!row) throw new Error('Expected a fixture row for ' + sql);
  return row;
}
async function billBalance(who: UserCtx, billId: string) {
  const [balance] = await t.asUser(who, (q) => q(
    `SELECT o.open_centimes::int AS open, r.reserved::int AS reserved, (o.open_centimes-r.reserved)::int AS available
       FROM app.document_open('out',ARRAY[$1::uuid],app.today()) o
       CROSS JOIN (SELECT app.document_reserved($1) AS reserved) r`, [billId],
  ));
  return balance;
}
async function bytes(iter: AsyncIterable<Buffer>) {
  const chunks: Buffer[] = [];
  for await (const chunk of iter) chunks.push(chunk);
  return Buffer.concat(chunks);
}

// Fingerprint every tenant table independently of the copy policy, including auth, staff and
// excluded queues. Sorted row digests include all columns and duplicate rows.
async function fingerprint(company: string, verifiedNewAuditIds: string[] = []) {
  const tables = await catalog(t.db);
  const parts: string[] = [];
  for (const [name, columns] of tables) {
    const key = name === 'companies' ? 'id' : 'company_id';
    if (!columns.some((c) => c.name === key)) continue;
    const auditFilter = name === 'audit_log' && verifiedNewAuditIds.length ? ' AND NOT (id::text = ANY($2::text[]))' : '';
    parts.push(`SELECT '${name}' AS name, count(*)::int AS rows,
      md5(coalesce(string_agg(digest, '' ORDER BY digest),'')) AS hash
      FROM (SELECT md5(to_jsonb(r)::text) AS digest FROM ${name} r WHERE ${key}=$1${auditFilter}) s`);
  }
  const rows = await query<{ name: string; rows: number; hash: string }>(
    parts.join(' UNION ALL '), verifiedNewAuditIds.length ? [company, verifiedNewAuditIds] : [company]);
  return Object.fromEntries(rows.map((r) => [r.name, { rows: r.rows, hash: r.hash }]));
}

async function identities() {
  const tables = [
    'users',
    'auth.credentials',
    'auth.device_secrets',
    'auth.connector_tokens',
    'auth.welcome_reservations',
    'staff.staff_users',
  ];
  return query(
    tables
      .map(
        (name) =>
          `SELECT '${name}' AS name, count(*)::int, md5(string_agg(to_jsonb(r)::text,'' ORDER BY to_jsonb(r)::text)) FROM ${name} r`,
      )
      .join(' UNION ALL '),
  );
}

beforeAll(async () => {
  t = await createTestDb();
  root = await mkdtemp(join(tmpdir(), 'mosaid-clone-'));
  source = await seedInvoicing(t, 'Synthetic workshop');
  sourceId = source.co.companyId;
  const owner = source.co.userIds.owner;
  await query(
    `INSERT INTO app.cgi_arf_changes (company_id,supplier_id,prior_issued_on,new_issued_on,reason)
     VALUES ($1,$2,'2025-01-01','2025-07-01','renewal')`, [sourceId, source.p.supplier],
  );
  await mkdir(join(root, sourceId));
  await query('UPDATE customers SET email=$1, phone=$2 WHERE id=$3', [email, phone, source.p.customer]);
  await query('UPDATE suppliers SET phone=$1 WHERE id=$2', [phone, source.p.supplier]);
  const [production] = await t.asUser(source.as('owner'), (q) =>
    q<{ id: string }>('SELECT app.create_production_run($1, 1) AS id', [source.prod.product]));
  await t.asUser({ ...source.as('worker'), deviceId: source.co.deviceId }, async (q) => {
    for (const [kind, minutesAgo] of [['start', 65], ['finish', 5]] as const) {
      await q(`SELECT app.record_step_event($1, $2, $3, $4, $5, now() - $6::int * interval '1 minute')`,
        [randomUUID(), production!.id, source.prod.s1, source.prod.e1, kind, minutesAgo]);
    }
  });
  await t.asUser(source.as('owner'), (q) => q('SELECT app.close_production_run($1)', [production!.id]));
  await query("UPDATE companies SET ai_connectors_allowed=true, ai_vendors=ARRAY['claude'] WHERE id=$1", [sourceId]);
  await query('INSERT INTO mail_settings(company_id,master_on,c1_on) VALUES ($1,true,true)', [sourceId]);
  await query(
    `INSERT INTO mail_outbox(company_id,kind,recipient_kind,recipient_id,period_key,status)
    VALUES ($1,'c1_reminder','customer',$2,'test','queued')`,
    [sourceId, source.p.customer],
  );
  await query("INSERT INTO auth.credentials(user_id,phone_e164) VALUES ($1,'+999111111111')", [owner]);
  await t.asUser(source.as('owner'), async (q) => {
    await q("SELECT app.post_stock_movement_once(NULL, $1,$2,NULL,'receipt',10,50000,'test',NULL)", [source.cat.wood, source.cat.warehouse]);
    await q("SELECT app.post_stock_movement_once(NULL, $1,$2,NULL,'receipt',5,25000,'test',NULL)", [source.cat.screw, source.cat.warehouse]);
    const [dest] = await q<{ id: string }>("SELECT app.save_location($1::jsonb) AS id", [
      JSON.stringify({ kind: 'warehouse', name: 'Depot B' }),
    ]);
    await q('SELECT app.transfer_stock_batch_once($1,$2,$3,$4::jsonb,$5)', [
      randomUUID(),
      source.cat.warehouse,
      dest!.id,
      JSON.stringify([
        { item_id: source.cat.wood, qty_base: 2 },
        { item_id: source.cat.screw, qty_base: 3 },
      ]),
      'Batch note',
    ]);
  });
  await t.asUser(source.as('owner'), async q => {
    const [item] = await q<{ id: string }>('SELECT app.save_item($1::jsonb) AS id', [{
      name: 'Article tarifé', base_unit_id: source.cat.piece, sale_price_centimes: 12000, sale_vat_rate_bp: 2000,
    }]);
    const [list] = await q<{ id: string }>('SELECT app.save_price_list($1::jsonb) AS id', [{ name: 'Volume', is_default: true }]);
    const [rule] = await q<{ id: string }>('SELECT app.save_price_list_rule($1::jsonb) AS id', [{
      price_list_id: list!.id, item_id: item!.id, min_qty: 10, discount_bp: 1000,
    }]);
    const lines = [serviceLine(15000), { item_id: item!.id, qty: 1, vat_rate_bp: 2000 }, {
      item_id: item!.id, qty: 10, vat_rate_bp: 2000, unit_price_centimes: 10800, list_price_centimes: 12000,
      discount_bp: 1000, price_rule_id: rule!.id, price_source: 'rule',
    }];
    const [quote] = await q<{ id: string }>('SELECT app.create_quote($1,$2::jsonb) AS id', [source.p.customer, JSON.stringify(lines)]);
    await q('SELECT app.confirm_quote($1)', [quote!.id]);
  });
  posted = await createInvoice(t, source.as('office'), source.p.customer, [serviceLine(18000)]);
  await approveInvoiceText(t, source, posted);
  await postInvoice(t, source.as('office'), posted);
  draft = await createInvoice(t, source.as('office'), source.p.customer, [serviceLine(19100)]);
  await approveInvoiceText(t, source, draft);
  for (const ref of ['approved', 'waiting', 'stale']) {
    const [bill] = await t.asUser(source.as('achats'), (q) =>
      q<{ id: string }>("SELECT app.propose_supplier_bill_once($1,NULL,'invoice',$2::jsonb,$3::jsonb) AS id", [
        randomUUID(),
        JSON.stringify({
          supplier_id: source.p.supplier,
          supplier_ref: ref,
          invoice_date: '2025-05-02',
          due_date: '2025-06-01',
          total_centimes: 120000,
          vat_centimes: 20000,
        }),
        JSON.stringify([{ description: 'Fixture service', line_total_centimes: 120000, vat_centimes: 20000, vat_rate_bp: 2000 }]),
      ]),
    );
    const [check] = await t.asUser(source.as('achats'), (q) =>
      q<{ id: string }>('SELECT app.request_supplier_invoice_check($1) AS id', [bill!.id]),
    );
    if (ref !== 'waiting') await t.asUser(source.as('checker'), (q) => q('SELECT app.decide_text_check($1,true)', [check!.id]));
    if (ref === 'stale') await query("UPDATE supplier_invoices SET supplier_ref='edited' WHERE id=$1", [bill!.id]);
  }
  reservedBill = await instrumentBill(t, source, 120000, 20000, 'GOODS', reservedBillRef);
  await ledgerOn(t, sourceId);
  await query(
    `INSERT INTO app.vat_posted_dual_classes(company_id,bill_id,rate,account_id,period_end,assets)
     SELECT b.company_id,b.id,1000,a.id,'2025-09-30',true FROM supplier_invoices b
     JOIN ledger_accounts a ON a.company_id=b.company_id AND a.code='34551'
     WHERE b.company_id=$1 AND b.supplier_ref='approved'`, [sourceId],
  );
  await t.asUser(source.as('office'), (q) =>
    q("SELECT app.record_customer_payment($1,'cheque',6000,current_date,$2::jsonb,NULL,'[]',NULL,NULL)", [
      source.p.customer,
      JSON.stringify({ number: 'TEST-17', bank_name: 'Fixture bank' }),
    ]),
  );
  await t.asUser(source.as('achats'), (q) =>
    q('SELECT app.create_purchase_order($1,$2::jsonb,NULL)', [
      source.p.supplier,
      JSON.stringify([
        { item_id: source.cat.wood, unit_id: source.cat.piece, qty: 2, unit_price_centimes: 500, vat_rate_bp: 2000 },
      ]),
    ]),
  );
  const project = await one<{ id: string }>(
    `INSERT INTO projects(company_id,number,year,name,photo_path,created_by)
    VALUES ($1,42,2026,'Fixture site','catalog/site.png',$2) RETURNING id`,
    [sourceId, owner],
  );
  await query(
    'INSERT INTO project_collaborators(company_id,project_id,user_id,assigned,revision) VALUES ($1,$2,$3,true,1)',
    [sourceId, project.id, owner],
  );
  await query(
    `INSERT INTO drive_workspace_actions(company_id,folder_id,label,destination_id,enabled,revision)
     SELECT a.company_id,a.id,'TEST filing',b.id,false,3
       FROM drive_folders a JOIN drive_folders b ON b.company_id=a.company_id
      WHERE a.company_id=$1 AND a.system_key='societe' AND b.system_key='projets'`,
    [sourceId],
  );
  await query(
    `INSERT INTO timesheet_lines(company_id,employee_id,project_id,work_date,minutes,hourly_cost_centimes,created_by)
    VALUES ($1,$2,$3,current_date,90,5000,$4)`,
    [sourceId, source.prod.e1, project.id, owner],
  );
  await query(
    `INSERT INTO record_notes(company_id,record_type,record_id,kind,author_user_id,body)
    VALUES ($1,'invoice',$2,'note',$3,$4)`,
    [sourceId, draft, owner, email + ' / ' + phone],
  );
  await query(
    `INSERT INTO import_refs(company_id,source,entity,external_ref,target_id,data,imported_by)
    VALUES ($1,'odoo','customer',$5,$2,$3,$4)`,
    [
      sourceId,
      source.p.customer,
      JSON.stringify({
        nested: [{ email, phone, account: { access_token: { value: 'synthetic-token' } } }],
        [source.p.customer]: { amount: 19001 },
      }),
      owner,
      email,
    ],
  );
  await query(
    `INSERT INTO record_notes(company_id,record_type,record_id,kind,author_user_id,body)
    VALUES ($1,'customer',$2,'note',$3,repeat('x',3993)||' a@b.co')`,
    [sourceId, source.p.customer, owner],
  );
  await query(
    `INSERT INTO tender_notices(id,portal_ref,portal_org,parse_status,official_url) VALUES ($1,'123','fixture','illisible',
    'https://www.marchespublics.gov.ma/test?refConsultation=123&orgAcronyme=fixture')`,
    [notice],
  );
  await query("INSERT INTO tender_notice_marks(company_id,notice_id,mark,marked_by) VALUES ($1,$2,'suivi',$3)", [
    sourceId,
    notice,
    owner,
  ]);

  const dataKey = newDataKey();
  const kid = randomUUID();
  await query('INSERT INTO company_file_keys(company_id,id,wrapped_key) VALUES ($1,$2,$3)', [
    sourceId,
    kid,
    wrapKey(master, sourceId, kid, dataKey),
  ]);
  driveBytes = await bytes(encryptStream(Readable.from([attachment]), dataKey, driveFile));
  await writeFile(join(root, sourceId, driveFile), driveBytes);
  await writeFile(join(root, sourceId, plainFile), photo);
  // No face file on disk. A successful copy proves the copier did not open it.
  for (const [id, kind, mime, plain] of [
    [driveFile, 'drive', 'text/plain', attachment],
    [plainFile, 'catalog', 'image/png', photo],
    [faceFile, 'face', 'image/png', Buffer.from('private face')],
  ] as const) {
    await query(
      `INSERT INTO files(company_id,id,kind,mime,bytes,sha256,created_by,enc,key_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        sourceId,
        id,
        kind,
        mime,
        plain.length,
        sha(plain),
        owner,
        kind === 'drive' ? 'aesgcm-v1' : 'none',
        kind === 'drive' ? kid : null,
      ],
    );
  }
  await query("UPDATE employees SET face_photo_path='file:'||$2::text WHERE company_id=$1", [sourceId, faceFile]);
  await query(
    `INSERT INTO drive_documents(company_id,id,folder_id,name,owner_id,linked_type,linked_id)
    SELECT $1,$2,id,'Attachment',$3,'invoice',$4 FROM drive_folders WHERE company_id=$1 LIMIT 1`,
    [sourceId, document, owner, draft],
  );
  await query(
    `INSERT INTO drive_document_versions(company_id,document_id,version_no,file_id,bytes,sha256,created_by)
    VALUES ($1,$2,1,$3,$4,$5,$6)`,
    [sourceId, document, driveFile, attachment.length, sha(attachment), owner],
  );
  const account = randomUUID();
  const sealed = await bytes(encryptStream(Readable.from([rib]), dataKey, 'mosaid-bank-rib-v1:' + sourceId + ':' + account));
  await query(
    `INSERT INTO bank_accounts(company_id,id,label,bank_name,rib_key_id,rib_enc,rib_last4)
    VALUES ($1,$2,'Fixture','Synthetic',$3,decode($4,'hex'),'1234')`,
    [sourceId, account, kid, sealed.toString('hex')],
  );
  await t.asUser(source.as('achats'), async (q) => {
    for (const [kind, amount] of [['cheque', 75000], ['lcn', 45000]] as const) {
      const [book] = await q<{ id: string }>('SELECT app.instrument_book_create($1::jsonb) AS id', [
        { client_event_id: randomUUID(), bank_account_id: account, kind, first_number: '0000201', last_number: '0000201' },
      ]);
      await q('SELECT app.issued_save($1::jsonb)', [{
        client_event_id: randomUUID(), book_id: book!.id, supplier_id: source.p.supplier, amount_centimes: amount,
        issue_date: '2026-09-10', due_date: '2026-10-10', place: 'Rabat',
        allocations: [{ document_id: reservedBill, amount_centimes: amount }],
      }]);
    }
  });
  // Payroll C2: the source has payroll on, pay terms (which write the real day rate into employees), pay facts
  // and a sealed employee RIB, through the real functions as its owner. None of it may reach a test copy.
  const employeeRib = await bytes(encryptStream(Readable.from([Buffer.from(payRib)]), dataKey,
    'mosaid-employee-rib-v1:' + sourceId + ':' + source.prod.e1));
  await t.asUser(source.as('owner'), async (q) => {
    await q('SELECT app.set_payroll_enabled(true)');
    await q(`SELECT app.payroll_settings_set_once($1, '2026-01-01', NULL, NULL, NULL, NULL, false, 300, 600, NULL, NULL)`, [randomUUID()]);
    await q(`SELECT app.employee_pay_terms_set_once($1, $2, '2026-01-01', 'jour', 23456, 'attendance', NULL, false, 'chantier')`,
      [randomUUID(), source.prod.e1]);
    await q(`SELECT app.employee_pay_facts_set_once($1, $2, '2026-01-01', 2, 'marie', NULL, 'virement')`, [randomUUID(), source.prod.e1]);
    await q('SELECT app.employee_rib_set_once($1, $2, $3, decode($4, \'hex\'), $5, $6)',
      [randomUUID(), source.prod.e1, kid, employeeRib.toString('hex'), payRib.slice(-4), 'a'.repeat(64)]);
    // Payroll C4: a computed run of the month (one row per listed person, with the preview).
    const [run] = await q<{ id: string }>('SELECT app.payroll_run_open_once($1, 2026, 1)::text AS id', [randomUUID()]);
    await q('SELECT app.payroll_run_compute($1)', [run!.id]);
    // W4-4 (1030-1032): an occasional payee (its name tokens) and a draft payment, never copied.
    const [payee] = await q<{ id: string }>(
      "SELECT app.payroll_occasional_payee_save_once($1, NULL, 'Prestataire Synthétique', 'ZS123456', 'Adresse synthétique')::text AS id", [randomUUID()]);
    await q("SELECT app.payroll_occasional_create_once($1, $2, '2026-01-15', 150000, 'Travail synthétique', 'virement')", [randomUUID(), payee!.id]);
  });
  // 1120: a fictitious CNSS préétabli of January (its lines) and one BDS handed out (pay_declarations), never copied.
  await query(`INSERT INTO company_legal_details (company_id, cnss_number) VALUES ($1, '2468107')
               ON CONFLICT (company_id) DO UPDATE SET cnss_number = excluded.cnss_number`, [sourceId]);
  await t.asUser(source.as('owner'), async (q) => {
    const [pre] = await q<{ id: string }>('SELECT app.payroll_cnss_preetabli_import_once($1, 2026, 1, $2, $3, $4::text[])::text AS id',
      [randomUUID(), 'AFFEBDS_2468107_202601.txt', 'c'.repeat(64), preetabliLines({ period: '202601' })]);
    await q("SELECT app.payroll_cnss_bds_record(2026, 1, $1, 'DS_2468107_202601.txt', $2, 2088)", [pre!.id, 'd'.repeat(64)]);
  });
  // Payroll C11 (1110-1111): the 9421 declarant (commune), one employee's declaration identity, one IR payment and one
  // export trace row, all fictitious, never copied.
  await t.asUser(source.as('owner'), async (q) => {
    await q("SELECT app.payroll_dts_declarant_set_once($1, '141.01.01', NULL, NULL, NULL, NULL, NULL)", [randomUUID()]);
    await q("SELECT app.payroll_dts_identity_set_once($1, $2, 'SYNTHETIQUE', 'OUVRIER', 'cin', NULL, NULL, '0001')", [randomUUID(), source.prod.e1]);
    await q("SELECT app.payroll_ir_remittance_add_once($1, 2026, 1, '2026-02-10', 1000, 0, 0, 'SIR', 'REF-SYNTH', NULL)", [randomUUID()]);
    // 1177: one employee's "no earlier pay this year" (an opening year-to-date row), never copied.
    await q("SELECT app.payroll_opening_ytd_none_once($1, $2, 2026, 'Synthétique')", [randomUUID(), source.prod.e1]);
  });
  // The trace is written by the file route only when nothing is missing; the fixture company is not complete, so the row
  // is inserted directly (the table refuses updates and deletes, not inserts by the migration login).
  await query(`INSERT INTO payroll_dts_exports (company_id, year, format, people, occasional, exported_by)
               SELECT $1, 2026, 'zip', 1, 0, m.user_id FROM memberships m WHERE m.company_id = $1 ORDER BY m.user_id LIMIT 1`, [sourceId]);
  expect(await one('SELECT day_rate_centimes::int AS rate FROM employees WHERE id=$1', [source.prod.e1])).toEqual({ rate: 23456 });
  dataKey.fill(0);
});

afterAll(async () => {
  await t?.db.close();
  if (root) await rm(root, { recursive: true, force: true });
});

it('copies the business graph and files, provisions an independent test seat, and posts only in the copy', async () => {
  // 0653: the source still has 14 % active (a company made before 0653); the test copy keeps it inactive
  await query('UPDATE vat_rates SET active=true WHERE company_id=$1 AND rate_bp=1400', [sourceId]);
  await query(`INSERT INTO public.document_counters (company_id,doc_type,year,last_number)
    VALUES ($1,'sales_credit_note',2028,55)`, [sourceId]);
  await query(`INSERT INTO numbering_register.document_floors (company_id,doc_type,year,number)
    VALUES ($1,'sales_credit_note',2028,55)`, [sourceId]);
  const before = await fingerprint(sourceId);
  const globalBefore = await identities();
  const registerRows = () => query(`
    SELECT 'writer' AS relation, to_jsonb(r) AS payload FROM numbering_register.writer r
    UNION ALL SELECT 'last_export', to_jsonb(r) FROM numbering_register.last_export r
    UNION ALL SELECT 'document_floors', to_jsonb(r) FROM numbering_register.document_floors r
    UNION ALL SELECT 'contract_floors', to_jsonb(r) FROM numbering_register.contract_floors r
    UNION ALL SELECT 'ledger_numbers', to_jsonb(r) FROM numbering_register.ledger_numbers r
    UNION ALL SELECT 'physical_numbers', to_jsonb(r) FROM numbering_register.physical_numbers r
    UNION ALL SELECT 'recovery_audit', to_jsonb(r) FROM numbering_register.recovery_audit r
    UNION ALL SELECT 'retired_test_companies', to_jsonb(r) FROM numbering_register.retired_test_companies r
    ORDER BY relation, payload`);
  await query('SELECT app.numbering_register_snapshot()');
  const registerBefore = await registerRows();
  const result = await cloneCompany(t.db, root, master, sourceId, 'Synthetic workshop (copie test)');
  const id = result.id;
  expect(id).not.toBe(sourceId);
  expect(result.files).toBe(2);
  expect(result.contacts).toBeGreaterThanOrEqual(2);
  expect(await identities()).toEqual(globalBefore);
  expect(await registerRows()).toEqual(registerBefore);
  expect([...(await catalog(t.db)).keys()].some(name => name.startsWith('numbering_register.'))).toBe(false);
  expect(await query(`SELECT company_id, doc_type, number FROM numbering_register.document_floors
    WHERE company_id IN ($1,$2) ORDER BY doc_type, year`, [sourceId,id])).toEqual([
    { company_id: sourceId, doc_type: 'sales_credit_note', number: 55 },
    { company_id: sourceId, doc_type: 'sales_invoice', number: 1 },
  ]);
  expect(await fingerprint(sourceId)).toEqual(before);
  const copied = await fingerprint(id);
  for (const table of ['instrument_books', 'instrument_leaves', 'issued_instruments', 'issued_instrument_allocations']) {
    expect(before[table]!.rows, table).toBe(2);
    expect(copied[table]!.rows, table).toBe(0);
  }
  expect(await query(
    `SELECT i.kind, l.number FROM issued_instruments i
       JOIN instrument_leaves l ON (l.company_id,l.id,l.issued_instrument_id)=(i.company_id,i.leaf_id,i.id)
      WHERE i.company_id=$1 AND i.state='prepared' AND l.state='reserved' ORDER BY i.kind`, [sourceId],
  )).toEqual([{ kind: 'cheque', number: '0000201' }, { kind: 'lcn', number: '0000201' }]);
  expect(await billBalance(source.as('achats'), reservedBill)).toEqual({ open: 120000, reserved: 120000, available: 0 });
  for (const name of copyTables) {
    // The one source face becomes a new neutral silhouette. Its bytes do not count as copied.
    expect(result.rows[name], name).toBe(before[name]!.rows - (name === 'files' ? 1 : 0));
    expect(copied[name]!.rows, name).toBe(before[name]!.rows);
  }
  for (const group of Object.values(skippedTables).slice(0, 3)) {
    for (const name of group) expect(copied[name]!.rows, name).toBe(0);
  }
  // Payroll C2: the source has pay rows; the copy has none, payroll off, and no rate on its employees.
  // C6 (0959): the source run is computed, not posted (no payslip, no ledger_pay_run_events row in the fixture): those
  // tables are skipped like the others, so the copy has none either.
  // W4-4: the occasional payment is a draft (not confirmed), so it has no ledger-side lines either.
  const notPosted = [
    'payslips', 'payslip_lines', 'ledger_pay_run_events', 'payslip_mentions', 'ledger_occasional_payment_events',
    'salary_advances', 'salary_advance_recoveries', 'pay_run_payments', 'payroll_transfer_batches', 'ledger_payroll_settlement_events',
    // 1171 (P1-12): no file is voided in the fixture
    'payroll_transfer_batch_voids',
  ];
  for (const name of skippedTables['Payroll (personal pay data)']) {
    if (!notPosted.includes(name)) expect(before[name]!.rows, name).toBeGreaterThan(0);
    expect(copied[name]!.rows, name).toBe(0);
  }
  // 0972: payroll follows the plan; the copy carries the owner's "off" (payroll_opt_out), the retired switch stays false.
  expect(await one('SELECT payroll_enabled, payroll_opt_out FROM companies WHERE id=$1', [id])).toEqual({ payroll_enabled: false, payroll_opt_out: true });
  expect(await one(
    `SELECT count(*)::int AS employees, count(*) FILTER (WHERE day_rate_centimes IS NOT NULL OR hourly_cost_centimes <> 0)::int AS rated
       FROM employees WHERE company_id=$1`, [id],
  )).toEqual({ employees: before.employees!.rows, rated: 0 });
  // Lead (C2 review of #210): no per-person rate or wage cost anywhere in the copy. Every numeric column of a copied
  // table named like a wage cost (hourly, day rate, labour, wage, salary) is 0 or NULL there, while the source has some.
  const wageColumns = await query<{ tbl: string; col: string }>(
    `SELECT CASE WHEN n.nspname = 'public' THEN c.relname ELSE n.nspname || '.' || c.relname END AS tbl, a.attname AS col
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid
      WHERE c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
        AND a.atttypid IN ('bigint'::regtype, 'integer'::regtype, 'numeric'::regtype)
        AND a.attname ~* '(labou?r|wage|salar|hourly|day_rate)'`);
  const copiedWageColumns = wageColumns.filter((w) => (copyTables as readonly string[]).includes(w.tbl));
  expect(copiedWageColumns.map((w) => `${w.tbl}.${w.col}`).sort()).toEqual([
    'employees.day_rate_centimes', 'employees.hourly_cost_centimes', 'run_step_totals.labour_centimes',
    'step_events.hourly_cost_centimes', 'timesheet_lines.hourly_cost_centimes',
  ]);
  const nonZero = async (company: string) => {
    const out: string[] = [];
    for (const { tbl, col } of copiedWageColumns) {
      const { n } = await one<{ n: number }>(`SELECT count(*)::int AS n FROM ${tbl} WHERE company_id = $1 AND coalesce(${col}, 0) <> 0`, [company]);
      if (n > 0) out.push(`${tbl}.${col}`);
    }
    return out;
  };
  expect(await nonZero(sourceId)).toEqual(expect.arrayContaining(['employees.day_rate_centimes', 'employees.hourly_cost_centimes',
    'timesheet_lines.hourly_cost_centimes', 'step_events.hourly_cost_centimes', 'run_step_totals.labour_centimes']));
  expect(await nonZero(id)).toEqual([]);
  expect(await query('SELECT kind::text, hourly_cost_centimes::int AS rate FROM step_events WHERE company_id = $1 ORDER BY device_at', [id]))
    .toEqual([{ kind: 'start', rate: 0 }, { kind: 'finish', rate: null }]);
  const projectedRates = (company: string) => one<{ n: number }>(
    'SELECT count(*)::int AS n FROM app.project_attendance_pay_rates WHERE company_id = $1', [company]);
  expect(await projectedRates(sourceId)).toEqual({ n: 1 });
  expect(await projectedRates(id)).toEqual({ n: 0 });
  const cardRates = (company: string) => one<{ n: number }>(
    'SELECT count(*)::int AS n FROM app.project_attendance_card_rates WHERE company_id = $1 AND day_rate_centimes > 0', [company]);
  expect(await cardRates(sourceId)).toEqual({ n: 1 });
  expect(await cardRates(id)).toEqual({ n: 0 });
  const snapshots = (company: string) => one<{ rows: number; dated: number }>(
    'SELECT count(*)::int AS rows, count(daily_labour)::int AS dated FROM run_step_totals WHERE company_id = $1', [company]);
  expect(await snapshots(sourceId)).toEqual({ rows: 1, dated: 1 });
  expect(await snapshots(id)).toEqual({ rows: 1, dated: 0 });
  for (const name of Object.keys(copied).filter((n) => n.startsWith('auth.') || n.startsWith('staff.')))
    expect(copied[name]!.rows, name).toBe(0);
  expect(await one('SELECT plan_tier,ai_connectors_allowed,voice_chat FROM companies WHERE id=$1', [id])).toEqual({
    plan_tier: 'marches',
    ai_connectors_allowed: false,
    voice_chat: false,
  });
  expect(await one(
    `SELECT c.id <> original.id AS remapped, c.supplier_id <> original.supplier_id AS supplier_remapped,
        s.company_id = c.company_id AS local_supplier, c.prior_issued_on::text, c.new_issued_on::text, c.reason
       FROM app.cgi_arf_changes c JOIN suppliers s ON s.id=c.supplier_id
       CROSS JOIN app.cgi_arf_changes original WHERE c.company_id=$1 AND original.company_id=$2`, [id, sourceId],
  )).toEqual({
    remapped: true, supplier_remapped: true, local_supplier: true,
    prior_issued_on: '2025-01-01', new_issued_on: '2025-07-01', reason: 'renewal',
  });
  const customer = await one<{ id: string; name: string; phone: string; email: string }>(
    'SELECT id,name,email,phone FROM customers WHERE company_id=$1',
    [id],
  );
  expect(customer).toMatchObject({
    name: 'Client 1',
    phone: expect.stringMatching(/^\+000/),
    email: expect.stringMatching(/@example\.invalid$/),
  });
  expect(customer.id).not.toBe(source.p.customer);
  expect(await one('SELECT phone FROM suppliers WHERE company_id=$1', [id])).toEqual({ phone: customer.phone });
  const { data, external_ref } = await one<{ data: object; external_ref: string }>(
    'SELECT data,external_ref FROM import_refs WHERE company_id=$1',
    [id],
  );
  expect(external_ref).toBe(customer.email);
  const note = await one<{ body: string }>("SELECT body FROM record_notes WHERE company_id=$1 AND record_type='customer'", [id]);
  expect(note.body).toMatch(/^x{3993} ~[A-Za-z0-9+/]+$/);
  expect(note.body.length).toBeLessThanOrEqual(4000);
  expect(data).toEqual({
    nested: [{ email: customer.email, phone: customer.phone, account: { access_token: null } }],
    [customer.id]: { amount: 19001 },
  });
  const copiedRule = await one<{ id: string }>('SELECT id FROM price_list_rules WHERE company_id=$1', [id]);
  for (const table of ['quote_lines', 'sales_order_lines']) {
    const lines = await query(`SELECT price_source, unit_price_centimes::int AS price, price_rule_id FROM ${table} WHERE company_id=$1 ORDER BY position`, [id]);
    expect(lines).toEqual([
      { price_source: 'manual', price: 15000, price_rule_id: null }, { price_source: 'catalog', price: 12000, price_rule_id: null },
      { price_source: 'rule', price: 10800, price_rule_id: copiedRule.id },
    ]);
  }
  const { id: newDraft } = await one<{ id: string }>("SELECT id FROM invoices WHERE company_id=$1 AND status='draft'", [id]);
  expect(newDraft).not.toBe(draft);
  expect(await one("SELECT record_id,body FROM record_notes WHERE company_id=$1 AND record_type='invoice'", [id])).toEqual({
    record_id: newDraft,
    body: customer.email + ' / ' + customer.phone,
  });
  expect(await one('SELECT notice_id FROM tender_notice_marks WHERE company_id=$1', [id])).toEqual({ notice_id: notice });
  const file = await one<{ id: string; wrapped_key: string; key_id: string; linked_id: string }>(
    `
    SELECT f.id,f.key_id,k.wrapped_key,d.linked_id FROM drive_documents d JOIN drive_document_versions v ON v.company_id=d.company_id AND v.document_id=d.id
    JOIN files f ON f.company_id=v.company_id AND f.id=v.file_id JOIN company_file_keys k ON k.id=f.key_id WHERE d.company_id=$1`,
    [id],
  );
  expect(file.linked_id).toBe(newDraft);
  expect(before.project_collaborators!.rows).toBe(1);
  expect(copied.project_collaborators!.rows).toBe(0);
  expect(await one(
    `SELECT a.id<>s.id AS new_id, a.folder_id<>s.folder_id AS remapped_source,
            a.destination_id<>s.destination_id AS remapped_target, a.enabled, a.revision,
            f.system_key AS source_key, d.system_key AS target_key
       FROM drive_workspace_actions a
       JOIN drive_folders f ON (f.company_id,f.id)=(a.company_id,a.folder_id)
       JOIN drive_folders d ON (d.company_id,d.id)=(a.company_id,a.destination_id)
       JOIN drive_workspace_actions s ON s.company_id=$2 AND s.label=a.label
      WHERE a.company_id=$1 AND a.label='TEST filing'`, [id, sourceId],
  )).toEqual({
    new_id: true, remapped_source: true, remapped_target: true, enabled: false, revision: 3,
    source_key: 'societe', target_key: 'projets',
  });
  expect(await one(
    `SELECT c.bill_id<>original.bill_id AS bill_remapped, c.account_id<>original.account_id AS account_remapped,
        b.supplier_ref, a.code, c.rate, c.period_end::text, c.assets
       FROM app.vat_posted_dual_classes c
       JOIN supplier_invoices b ON (b.company_id,b.id)=(c.company_id,c.bill_id)
       JOIN ledger_accounts a ON (a.company_id,a.id)=(c.company_id,c.account_id)
       CROSS JOIN app.vat_posted_dual_classes original WHERE c.company_id=$1 AND original.company_id=$2`, [id, sourceId],
  )).toEqual({
    bill_remapped: true, account_remapped: true, supplier_ref: 'approved', code: '34551',
    rate: 1000, period_end: '2025-09-30', assets: true,
  });
  expect(
    await one(
      `SELECT e.source_event='status:'||h.seq AS linked FROM ledger_source_events e
    JOIN payment_status_history h ON h.company_id=e.company_id AND h.payment_id=e.source_id
    WHERE e.company_id=$1 AND e.source_type='payment'`,
      [id],
    ),
  ).toEqual({ linked: true });
  expect(
    await one(
      `SELECT e.display_name AS employee,p.number,t.minutes FROM timesheet_lines t
    JOIN projects p ON p.id=t.project_id AND p.company_id=t.company_id
    JOIN employees e ON e.id=t.employee_id AND e.company_id=t.company_id WHERE t.company_id=$1`,
      [id],
    ),
  ).toEqual({ employee: 'E1', number: 42, minutes: 90 });
  expect(
    await one(
      `SELECT count(DISTINCT t.id)::int AS docs, count(DISTINCT l.id)::int AS lines,
              count(DISTINCT m.transfer_id)::int AS linked_moves,
              bool_and(t.id <> orig.id) AS doc_remapped,
              bool_and(l.transfer_id = t.id) AS header_linked
         FROM stock_transfers t
         JOIN stock_transfer_lines l ON l.company_id=t.company_id AND l.transfer_id=t.id
         JOIN stock_movements m ON m.company_id=l.company_id AND m.transfer_id=l.movement_transfer_id
         CROSS JOIN stock_transfers orig
        WHERE t.company_id=$1 AND orig.company_id=$2`,
      [id, sourceId],
    ),
  ).toEqual({ docs: 1, lines: 2, linked_moves: 2, doc_remapped: true, header_linked: true });
  expect(file.id).not.toBe(driveFile);
  const newKey = unwrapKey(master, id, file.key_id, file.wrapped_key);
  const stored = await readFile(join(root, id, file.id));
  expect(stored.equals(driveBytes)).toBe(false);
  expect(await bytes(decryptStream(Readable.from([stored]), newKey, file.id))).toEqual(attachment);
  const account = await one<{ id: string; sealed: string }>(
    "SELECT id,encode(rib_enc,'hex') AS sealed FROM bank_accounts WHERE company_id=$1",
    [id],
  );
  expect(
    await bytes(
      decryptStream(Readable.from([Buffer.from(account.sealed, 'hex')]), newKey, 'mosaid-bank-rib-v1:' + id + ':' + account.id),
    ),
  ).toEqual(rib);
  newKey.fill(0);
  const portrait = await one<{ id: string }>('SELECT file_id AS id FROM face_placeholders WHERE company_id=$1', [id]);
  expect(await readFile(join(root, id, portrait.id))).toEqual(SILHOUETTE_PNG);
  expect(await query('SELECT DISTINCT face_photo_path,user_id FROM employees WHERE company_id=$1', [id])).toEqual([
    { face_photo_path: 'file:' + portrait.id, user_id: null },
  ]);
  expect(await one("SELECT f.id FROM files f WHERE f.company_id=$1 AND kind='catalog'", [id])).not.toEqual({ id: plainFile });
  expect(
    await one('SELECT count(*)::int AS n FROM app.company_record_actors a JOIN users u ON u.id=a.user_id WHERE a.company_id=$1', [
      id,
    ]),
  ).toEqual({ n: 0 });
  expect(await one('SELECT live FROM ledger_settings WHERE company_id=$1', [id])).toEqual({ live: false });
  expect(await query('SELECT rate_bp FROM vat_rates WHERE company_id=$1 AND active ORDER BY rate_bp', [id])).toEqual([
    { rate_bp: 0 }, { rate_bp: 1000 }, { rate_bp: 2000 },
  ]);
  expect(await query('SELECT rate_bp FROM vat_rates WHERE company_id=$1 AND rate_bp=1400 AND active', [sourceId])).toEqual([{ rate_bp: 1400 }]);
  expect(await one('SELECT app._ai_limit($1)::text AS budget', [id])).toEqual({ budget: '0' });
  await expect(query('UPDATE ledger_settings SET live=true,live_at=now() WHERE company_id=$1', [id])).rejects.toThrow(
    'test_company_ledger_disabled',
  );
  await expect(query('UPDATE mail_settings SET master_on=true WHERE company_id=$1', [id])).rejects.toThrow(
    'test_company_delivery_disabled',
  );
  await expect(query('UPDATE companies SET ai_connectors_allowed=true WHERE id=$1', [id])).rejects.toThrow(
    'test_company_connectors_disabled',
  );
  expect(await one("SELECT app.mail_claim($1,'c1_reminder','customer',$2,'again','queued') AS id", [id, customer.id])).toEqual({
    id: null,
  });
  await query('UPDATE ai_budgets SET monthly_limit_micro_usd=50 WHERE company_id=$1', [id]);
  expect(await one('SELECT app._ai_limit($1)::text AS budget', [id])).toEqual({ budget: '50' });

  const messages: string[] = [];
  const cli = {
    openDb: async () => ({ ...t.db, close: async () => {} }),
    hasher: async () => makePasswordHasher(testConfig().pinPepper),
    appUrl: 'https://fixture.example',
    out: (line: string) => messages.push(line),
  };
  const args = ['--company', id, '--new-test-owner', 'Fixture operator'];
  expect(await runIssueCredentials(args, cli)).toBe(2);
  expect(await runIssueCredentials([...args, '--confirm'], cli), messages.join('\n')).toBe(0);
  expect(await runIssueCredentials([...args, '--confirm'], cli)).toBe(1);
  const { user_id: user } = await one<{ user_id: string }>('SELECT user_id FROM memberships WHERE company_id=$1', [id]);
  const copyBill = await one<{ id: string }>('SELECT id FROM supplier_invoices WHERE company_id=$1 AND supplier_ref=$2', [id, reservedBillRef]);
  expect(copyBill.id).not.toBe(reservedBill);
  expect(await billBalance({ companyId: id, userId: user }, copyBill.id)).toEqual({ open: 120000, reserved: 0, available: 120000 });
  const device = await one<{ id: string }>(
    "INSERT INTO enrolled_devices(company_id,user_id,label,enrolled_by) VALUES ($1,$2,'Fixture',$2) RETURNING id",
    [id, user],
  );
  const credential = await one<{ phone_e164: string }>(
    "UPDATE auth.credentials SET email='operator@fixture.example',email_verified_at=now() WHERE user_id=$1 RETURNING phone_e164",
    [user],
  );
  for (const [contact, sms] of [
    ['operator@fixture.example', false],
    [credential.phone_e164, true],
  ] as const) {
    if (sms) await query("UPDATE auth.credentials SET recovery_channel='sms' WHERE user_id=$1", [user]);
    expect(await query("SELECT * FROM auth.start_owner_recovery($1,repeat('1',64),repeat('2',64),$2)", [contact, sms])).toEqual(
      [],
    );
  }
  expect(await one('SELECT auth._company_code_cap($1,$2) AS denied', [id, user])).toEqual({ denied: true });
  const pool = poolFor(t);
  const server = buildServer({
    db: pool,
    config: testConfig(),
    sessions: fakeSessions({
      copy: { companyId: id, userId: user, deviceId: device.id, pinVerifiedAt: new Date() },
    }),
  });
  try {
    const op = async (name: string, payload: object) => {
      const response = await server.inject({ method: 'POST', url: '/v1/op/' + name, headers: bearer('copy'), payload });
      expect(response.statusCode, response.body).toBe(200);
      return response.json().data;
    };
    const bills = await query<{ id: string; ref: string; check_id: string; current: boolean }>(
      `
      SELECT b.id, b.supplier_ref AS ref, c.id AS check_id, c.snapshot->>'hash'=app._supplier_invoice_content_hash(b.id) AS current
        FROM supplier_invoices b JOIN text_checks c ON c.company_id=b.company_id AND c.subject_id=b.id AND c.subject_type='supplier_invoice'
       WHERE b.company_id=$1 ORDER BY b.supplier_ref`,
      [id],
    );
    expect(bills.map((b) => [b.ref, b.current])).toEqual([
      ['approved', true],
      ['edited', false],
      ['waiting', true],
    ]);
    await op('checks.decide', { checkId: bills[2]!.check_id, approve: true });
    for (const bill of [bills[0]!, bills[2]!]) await op('bills.confirm', { clientEventId: randomUUID(), billId: bill.id });
    const list = await op('invoices.list', {});
    expect(list.rows).toHaveLength(2);
    const original = await one<{ number: string }>('SELECT display_number AS number FROM invoices WHERE id=$1', [posted]);
    expect(list.rows).toContainEqual(expect.objectContaining({ displayNumber: original.number }));
    expect(await op('invoices.get', { invoiceId: draft })).toBeNull();
    expect(await op('invoices.get', { invoiceId: newDraft })).toMatchObject({
      status: 'draft',
      customerId: customer.id,
      ttcCentimes: 19100,
    });
    expect(await op('invoices.post', { invoiceId: newDraft })).toEqual({ number: 2 });
    expect(await op('invoices.get', { invoiceId: newDraft })).toMatchObject({ status: 'posted' });
  } finally {
    await server.close();
    await pool.end();
  }
  const latest = (await numberingSnapshot())!;
  expect(latest.series.documents).toContainEqual(expect.objectContaining({
    company_id: id, doc_type: 'sales_invoice', number: 2,
  }));
  await deleteTestCompany(t.db, root, id);
  expect(await query('SELECT FROM companies WHERE id=$1', [id])).toEqual([]);
  const afterDeletion = (await numberingSnapshot())!;
  expect(afterDeletion.series.retiredTestCompanies).toContain(id);
  for (const family of ['documents', 'contracts', 'ledger', 'physical'] as const) {
    expect(afterDeletion.series[family].some(row => row.company_id === id)).toBe(false);
  }
  expect(await query('SELECT company_id FROM numbering_register.document_floors WHERE company_id=$1', [id])).toEqual([]);
  expect(await readdir(root)).not.toContain(id);
  expect(await readFile(join(root, sourceId, driveFile))).toEqual(driveBytes);
  expect(await fingerprint(sourceId)).toEqual(before);
}, 120_000);

it('refuses existing targets, protects ordinary companies and rolls back a damaged file or failed database commit', async () => {
  const before = await fingerprint(sourceId);
  for (const existing of [sourceId, '  SYNTHETIC WORKSHOP  ']) {
    await expect(cloneCompany(t.db, root, master, sourceId, existing)).rejects.toThrow('existing company');
  }
  await expect(cloneCompany(t.db, root, master, randomUUID(), 'absent')).rejects.toThrow('Source company not found');
  await expect(deleteTestCompany(t.db, root, sourceId)).rejects.toThrow('registered test company');
  const unregistered = await one<{ id: string }>("INSERT INTO companies(name) VALUES ('Ordinary (copie test)') RETURNING id");
  await expect(deleteTestCompany(t.db, root, unregistered.id)).rejects.toThrow('registered test company');
  expect(await query(
    'SELECT company_id FROM numbering_register.retired_test_companies WHERE company_id IN ($1,$2)', [sourceId, unregistered.id],
  )).toEqual([]);
  await writeFile(join(root, sourceId, plainFile), 'wrong bytes');
  await expect(cloneCompany(t.db, root, master, sourceId, 'Rollback file')).rejects.toThrow('checksum mismatch');
  await writeFile(join(root, sourceId, plainFile), photo);
  const failingDb: Db = {
    ...t.db,
    exec: async (sql) => {
      if (sql === 'COMMIT') throw new Error('synthetic commit failure');
      return t.db.exec(sql);
    },
  };
  await expect(cloneCompany(failingDb, root, master, sourceId, 'Rollback database')).rejects.toThrow('synthetic commit failure');
  expect(await query("SELECT FROM companies WHERE name LIKE 'Rollback %'")).toEqual([]);
  expect((await readdir(root)).filter((name) => !name.startsWith('.'))).toEqual([sourceId]);
  expect(await readdir(join(root, '.test-company-operations'))).toEqual([]);
  const copy = await cloneCompany(t.db, root, master, sourceId, 'Registered without suffix');
  await expect(deleteTestCompany(t.db, root, copy.id)).rejects.toThrow('ends in');
  await query("UPDATE companies SET name='Renamed (copie test)' WHERE id=$1", [copy.id]);
  await expect(deleteTestCompany(failingDb, root, copy.id)).rejects.toThrow('synthetic commit failure');
  expect(await query('SELECT id FROM companies WHERE id=$1', [copy.id])).toEqual([{ id: copy.id }]);
  expect(await query('SELECT company_id FROM numbering_register.retired_test_companies WHERE company_id=$1', [copy.id])).toEqual([]);

  const sourceRegister = (await numberingSnapshot())!;
  await t.db.exec(`CREATE SCHEMA numbering_recovery_hold;
    CREATE TABLE numbering_recovery_hold.context (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      dump_at timestamptz NOT NULL, project text NOT NULL, purpose text NOT NULL
    )`);
  await query(`INSERT INTO numbering_recovery_hold.context(dump_at,project,purpose)
    VALUES ($1::timestamptz - interval '1 minute','copy-recovery','recovery')`, [sourceRegister.observedAt]);
  const { v: target } = await one<{ v: object }>('SELECT app.numbering_register_target() AS v');
  const series: RegisterSeries = {
    documents: sourceRegister.series.documents.filter(row => row.company_id !== copy.id),
    contracts: sourceRegister.series.contracts.filter(row => row.company_id !== copy.id),
    ledger: sourceRegister.series.ledger.filter(row => row.company_id !== copy.id),
    physical: sourceRegister.series.physical.filter(row => row.company_id !== copy.id),
    retiredTestCompanies: [...(sourceRegister.series.retiredTestCompanies ?? []), copy.id],
  };
  const terminal = { ...sourceRegister, target, terminal: true, revision: '1', series };
  const apply = () => query('SELECT app.numbering_register_apply($1::jsonb)', [JSON.stringify(terminal)]);
  await expect(apply()).rejects.toMatchObject({ message: 'numbering_register_delete_retired_test_company', detail: copy.id });
  await deleteTestCompany(t.db, root, copy.id);
  expect(await numberingSnapshot()).toBeNull();
  expect(await fingerprint(sourceId)).toEqual(before);
  await apply();
  expect((await numberingSnapshot())!.series.retiredTestCompanies).toContain(copy.id);
  const expectedAudit = (['documents', 'contracts', 'ledger', 'physical'] as const).flatMap(family =>
    series[family].filter(row => row.company_id === sourceId).map(({ number, provisional: _provisional, ...scope }) =>
      ({ family, scope, dump: String(number), restart: String(number), gap: '0', reason: 'reprise après restauration' })));
  const entries = await query<{ id: string; family: string; scope: object; dump: string; restart: string; gap: string; reason: string }>(
    `SELECT id::text, new_row->>'family' AS family, new_row->'scope' AS scope, old_row->>'dump_floor' AS dump,
       new_row->>'restart_floor' AS restart, new_row->>'gap' AS gap, new_row->>'reason' AS reason
       FROM public.audit_log WHERE company_id=$1 AND table_name='numbering_recovery' AND action='insert'
       AND split_part(row_id,':',1)=($2::jsonb->>'target')`, [sourceId, JSON.stringify(target)]);
  expect(expectedAudit.length).toBeGreaterThan(0);
  expect(entries).toHaveLength(expectedAudit.length);
  expect(entries.map(({ id: _id, ...entry }) => entry)).toEqual(expect.arrayContaining(expectedAudit));
  // All business rows and every pre-restart audit row must still match byte for byte.
  expect(await fingerprint(sourceId, entries.map(entry => entry.id))).toEqual(before);
}, 120_000);

it('keeps ordinary authorship tied to a real seat', async () => {
  await expect(
    query('INSERT INTO app.company_record_actors(company_id,user_id) VALUES ($1,$2)', [sourceId, randomUUID()]),
  ).rejects.toThrow(/foreign key/);
  await expect(t.asUser(source.as('owner'), (q) => q('SELECT * FROM app.test_companies'))).rejects.toThrow(/permission denied/);
});

it('copies a TTC -> HT switched company with its report, remapped last_movement_seq, and no double VAT subtraction on later bills', async () => {
  const switched = await seedInvoicing(t, 'Synthetic switched');
  const sid = switched.co.companyId;
  await mkdir(join(root, sid));
  const today = (await one<{ d: string }>('SELECT app.today()::text AS d')).d;
  const admin = switched.as('admin');
  const owner = switched.as('owner');

  // Pre-switch priced receipt (10 u @ 12000 TTC, 2000 VAT) + one open project with material issue
  const rc = (
    await t.asUser(admin, (q) =>
      q<{ id: string }>(`SELECT app.draft_receipt($1, $2, 'test/r.jpg', NULL, $3::jsonb, NULL)::text AS id`, [
        randomUUID(),
        switched.p.supplier,
        JSON.stringify([{ item_id: switched.cat.wood, unit_id: switched.cat.piece, qty: 10 }]),
      ]),
    )
  )[0]!.id;
  await t.asUser(admin, (q) =>
    q(`SELECT app.update_receipt_draft($1, $2::jsonb, $3::jsonb)`, [
      rc,
      JSON.stringify({ receipt_date: today }),
      JSON.stringify([{ item_id: switched.cat.wood, unit_id: switched.cat.piece, qty: 10, line_total_centimes: 12000, vat_centimes: 2000 }]),
    ]),
  );
  await t.asUser(admin, (q) => q('SELECT app.post_receipt($1)', [rc]));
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

  await t.asUser(owner, (q) => q(`SELECT app.switch_cost_basis_to_ht_once($1::uuid, 'yes')`, [randomUUID()]));

  const cloned = await cloneCompany(t.db, root, master, sid, 'Synthetic switched (copie test)');
  const cid = cloned.id;
  expect(cloned.rows.cost_basis_switches).toBe(1);
  expect(cloned.rows.cost_basis_switch_lines).toBe(1);
  expect(cloned.rows.cost_basis_switch_project_adjustments).toBe(1);

  // Verify last_movement_seq was remapped to the clone's stock_movements sequence so pre-switch receipts still read as TTC
  const seqCheck = await one<{ pre_basis: string; reval_basis: string }>(
    `SELECT app._cost_basis_at_movement($1, m_rc.seq, m_rc.created_at)::text AS pre_basis,
            app._cost_basis_at_movement($1, m_rv.seq, m_rv.created_at)::text AS reval_basis
       FROM stock_movements m_rc
       JOIN stock_movements m_rv ON m_rv.company_id = m_rc.company_id AND m_rv.movement_type = 'revaluation'
      WHERE m_rc.company_id = $1 AND m_rc.movement_type = 'receipt' LIMIT 1`,
    [cid],
  );
  expect(seqCheck).toEqual({ pre_basis: 'ttc', reval_basis: 'ht' });

  // Provision a test owner in the clone and confirm a supplier bill for the pre-switch receipt -> 0 diff (no double VAT removal!)
  const cli = {
    openDb: async () => ({ ...t.db, close: async () => {} }),
    hasher: async () => makePasswordHasher(testConfig().pinPepper),
    appUrl: 'https://fixture.example',
    out: () => undefined,
  };
  expect(await runIssueCredentials(['--company', cid, '--new-test-owner', 'Switch tester', '--confirm'], cli)).toBe(0);
  const { user_id: cloneOwner } = await one<{ user_id: string }>('SELECT user_id FROM memberships WHERE company_id=$1', [cid]);
  const cloneRl = await one<{ id: string; item_id: string; unit_id: string; supplier_id: string }>(
    `SELECT rl.id::text, rl.item_id::text, rl.unit_id::text, r.supplier_id::text
       FROM receipt_lines rl JOIN receipts r ON r.id = rl.receipt_id
      WHERE rl.company_id = $1 LIMIT 1`,
    [cid],
  );
  const cloneCtx = { companyId: cid, userId: cloneOwner };
  const billId = (
    await t.asUser(cloneCtx, (q) =>
      q<{ id: string }>(
        `SELECT app.propose_supplier_invoice($1, 'test/b.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice'::app.payable_kind)::text AS id`,
        [
          randomUUID(),
          JSON.stringify({ supplier_id: cloneRl.supplier_id, supplier_ref: 'F-CLONE-1', invoice_date: today, total_centimes: 12000, vat_centimes: 2000 }),
          JSON.stringify([{ item_id: cloneRl.item_id, unit_id: cloneRl.unit_id, qty: 10, line_total_centimes: 12000, vat_centimes: 2000, receipt_line_id: cloneRl.id }]),
        ],
      ),
    )
  )[0]!.id;
  await t.asUser(cloneCtx, (q) => q('SELECT app.confirm_supplier_invoice($1)', [billId]));
  const diff = await one<{ diff: string }>('SELECT price_diff_centimes::text AS diff FROM supplier_invoice_lines WHERE supplier_invoice_id = $1', [billId]);
  expect(diff.diff).toBe('0');
  const cloneVal = await one<{ v: string }>('SELECT total_value_centimes::text AS v FROM item_costs WHERE company_id = $1 AND item_id = $2', [cid, cloneRl.item_id]);
  expect(cloneVal.v).toBe('8000'); // 8 u remaining @ 1000 HT (not 6000!)
  const rep = await t.asUser(cloneCtx, (q) => q<{ r: { deltaCentimes: number } }>('SELECT app.cost_basis_switch_latest() AS r'));
  expect(rep[0]!.r.deltaCentimes).toBe(-1600);

  await deleteTestCompany(t.db, root, cid);
}, 120_000);

it.skipIf(!process.env.TEST_DATABASE_URL)(
  'serializes two operators requesting the same name',
  async () => {
    const otherConnection = await openPg(t.url!);
    try {
      const results = await Promise.allSettled(
        [t.db, otherConnection].map((db) => cloneCompany(db, root, master, sourceId, 'Concurrent (copie test)')),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.find((r) => r.status === 'rejected');
      expect(String(rejected?.reason)).toMatch(/existing company/);
      const { id } = await one<{ id: string }>("SELECT id FROM companies WHERE name='Concurrent (copie test)'");
      await deleteTestCompany(t.db, root, id);
    } finally {
      await otherConnection.close();
    }
  },
  120_000,
);
