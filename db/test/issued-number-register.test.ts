import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCompany } from '../src/seed.js';
import { createTestDb, ledgerOn, type TestDb, type UserCtx } from '../src/testing.js';
import { approveTerms, createContract, priceLines, seedContractsCo, type ContractsCo } from './fixtures/contracts.js';
import { instrumentAccount } from './fixtures/issued-instruments.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine } from './fixtures/invoicing.js';

type Target = { version: 1; lineage: string; generation: string; target: string };
type DocumentEvidence = { company_id: string; doc_type: string; year: number; number: number; provisional?: true };
type Series = {
  documents: DocumentEvidence[];
  contracts: object[];
  ledger: object[];
  physical: object[];
  retiredTestCompanies?: string[];
};
type Register = Omit<Target, 'target' | 'version'> & {
  version: 2; observedAt: string; ancestors: string[]; terminal: boolean; target: Target | null; revision: string; series: Series;
};
type CheckedCounters = { version: 2; target: Target; checkedIssuedDocuments: boolean; checkedPhysicalBooks: boolean; series: Series };
type SealAuthorization = { target: Target; dumpAt: string; purpose: 'drill' | 'recovery'; project: string; proof: string };
let t: TestDb;
let a: ContractsCo;
let b: ContractsCo;
let account: string;
let otherAccount: string;
let contract: string;
const adminValue = async <T>(sql: string, args: unknown[] = []) =>
  (await t.asAdmin(q => q<{ v: T }>(sql, args)))[0]!.v;
const snapshot = () => adminValue<Register | null>('SELECT app.numbering_register_snapshot() AS v');
const target = () => adminValue<Target>('SELECT app.numbering_register_target() AS v');
const apply = (register: Register, sourceLastAliveAt: string | null = null) =>
  adminValue<Target>('SELECT app.numbering_register_apply($1::jsonb,$2::timestamptz) AS v',
    [JSON.stringify(register), sourceLastAliveAt]);
const resume = (register: Register | null, counters: CheckedCounters | null = null, asLowerBound = false,
  sourceLastAliveAt: string | null = null) =>
  adminValue<Target>('SELECT app.numbering_register_resume($1::jsonb,$2::jsonb,$3,$4::timestamptz) AS v',
    [register && JSON.stringify(register), counters && JSON.stringify(counters), asLowerBound, sourceLastAliveAt]);
const emptySeries = (): Series => ({ documents: [], contracts: [], ledger: [], physical: [] });
const checkedFile = (target: Target, series: Series = emptySeries()): CheckedCounters =>
  ({ version: 2, target, checkedIssuedDocuments: true, checkedPhysicalBooks: true, series });
const authorizeSeal = () => adminValue<SealAuthorization>('SELECT app.numbering_register_seal_target() AS v');
const seal = (authorization: SealAuthorization, project = authorization.project, disposableSource: string | null = null) =>
  adminValue<Register>('SELECT app.numbering_register_seal($1::jsonb,$2,$3) AS v',
    [JSON.stringify(authorization), project, disposableSource]);
const markOn = async (db: Db, purpose = 'recovery', project = 'mosaid-restored', dumpAt = '2025-01-01T00:00:00.000Z') => {
  await db.exec(`
    CREATE SCHEMA numbering_recovery_hold;
    CREATE TABLE numbering_recovery_hold.context (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      dump_at timestamptz NOT NULL, project text NOT NULL, purpose text NOT NULL
    );
  `);
  await db.query('INSERT INTO numbering_recovery_hold.context(dump_at,project,purpose) VALUES ($1,$2,$3)', [dumpAt, project, purpose]);
};
const mark = (purpose?: string, project?: string, dumpAt?: string) => markOn(t.db, purpose, project, dumpAt);
const stagedSeal = async (db: Db, purpose = 'recovery', project = 'mosaid-target') => {
  await db.exec('BEGIN');
  try {
    await markOn(db, purpose, project);
    return (await db.query<{ v: SealAuthorization }>('SELECT app.numbering_register_seal_target() AS v'))[0]!.v;
  } finally {
    await db.exec('ROLLBACK');
  }
};
const next = (c: ContractsCo, type: string, year: number) =>
  adminValue<number>('SELECT app.next_document_number($1,$2,$3) AS v', [c.co.companyId, type, year]);
const balancedPosting = (company: string, day: string) => adminValue<string>(`
  SELECT app._ledger_post($1, 'OD', $2::date, $2::date, 'auto', 'test', $3, 'post', 'Écriture essai',
    (SELECT jsonb_agg(jsonb_build_object(
      'account_id', id,
      'debit', CASE WHEN code = '6147' THEN 100 ELSE 0 END,
      'credit', CASE WHEN code = '5141' THEN 100 ELSE 0 END))
     FROM ledger_accounts WHERE company_id = $1 AND code IN ('6147','5141')), 'refuse') AS v
`, [company, day, randomUUID()]);
const book = (c: ContractsCo, bank: string, kind = 'cheque', series = 'R', first = '0000000', last = '0000004') =>
  c.val<string>(c.as('achats'), 'SELECT app.instrument_book_create($1::jsonb) AS v', [JSON.stringify({
    client_event_id: randomUUID(), bank_account_id: bank, kind, series, first_number: first, last_number: last,
  })]);
const leaves = (c: ContractsCo, id: string) => c.val<{ status: string; leaves: Array<{ id: string; number: string; state: string; issuedInstrumentId: string | null }> }>(
  c.as('achats'), 'SELECT app.instrument_book_get($1) AS v', [id]);
const makeDraft = (id: string) => a.val<string>(a.as('achats'), 'SELECT app.issued_save($1::jsonb) AS v', [JSON.stringify({
  client_event_id: randomUUID(), book_id: id, payee_name: 'Essai', amount_centimes: 100,
  words_lang: 'fr', place: 'Rabat', issue_date: '2026-03-10', reserve_leaf: true,
})]);

beforeAll(async () => {
  t = await createTestDb();
  a = await seedContractsCo(t, 'Numéros A');
  b = await seedContractsCo(t, 'Numéros B');
  account = await instrumentAccount(t, a);
  otherAccount = await instrumentAccount(t, b);
  contract = await createContract(t, a);
  await approveTerms(t, a, contract);
  await ledgerOn(t, a.co.companyId);
});

beforeEach(async () => {
  // The fixtures share one migrated database. Each test gets its own writer lineage even if
  // a previous test failed while held or after sealing. Business assertions use separate series.
  await t.db.exec(`
    DROP SCHEMA IF EXISTS numbering_recovery_hold CASCADE;
    UPDATE numbering_register.writer
       SET lineage=gen_random_uuid(), generation=gen_random_uuid(), ancestors='{}',
           recovered_target=NULL, recovered_digest=NULL, sealed_register=NULL, restored_context=NULL, lineage_from_backup=true
     WHERE singleton;
  `);
});

afterAll(async () => { await t?.db.close(); });

it('the historical one-argument seal cannot fence a live writer for a drill', async () => {
  let drillTarget: Target;
  await t.db.exec('BEGIN');
  try {
    await mark('drill', 'mosaid-restore-drill');
    const [row] = await t.db.query<{ target: Target }>('SELECT app.numbering_register_target() AS target');
    drillTarget = row!.target;
  } finally {
    await t.db.exec('ROLLBACK');
  }
  await expect(adminValue<Register>('SELECT app.numbering_register_seal($1::jsonb) AS v', [JSON.stringify(drillTarget)]))
    .rejects.toThrow('numbering_register_invalid_seal_authorization');
  expect(await next(a, 'project', 2028)).toBe(1);
});

it('exposes only migrator APIs and keeps an unchanged snapshot revision', async () => {
  for (const [sql, args] of [
    ['SELECT app.numbering_register_snapshot()', []],
    ['SELECT app.numbering_register_apply($1::jsonb)', ['{}']],
    ['SELECT app.numbering_register_resume($1::jsonb,NULL,false,now())', ['{}']],
    ['SELECT * FROM numbering_register.writer', []],
    ['SELECT app.numbering_register_record_test_company_retirement($1)', [a.co.companyId]],
  ] as const) {
    await expect(t.asUser(a.as('owner'), q => q(sql, [...args]))).rejects.toThrow(/permission denied/);
  }
  const initial = await snapshot();
  expect(initial).toMatchObject({ version: 2, terminal: false, target: null, ancestors: [] });
  const refreshed = (await snapshot())!;
  expect(refreshed).toEqual({ ...initial, observedAt: refreshed.observedAt });
  expect(Date.parse(refreshed.observedAt)).toBeGreaterThanOrEqual(Date.parse(initial!.observedAt));
  expect(await next(a, 'project', 2025)).toBe(1);
  const later = (await snapshot())!;
  expect(BigInt(later.revision)).toBeGreaterThan(BigInt(initial!.revision));
  expect(later.series.documents).toContainEqual({ company_id: a.co.companyId, doc_type: 'project', year: 2025, number: 1 });
});

it('uses the dump time and the inclusive 15-minute source-life boundary, and audits the gap once', async () => {
  const c = a.co.companyId;
  const receipt = (number: number): DocumentEvidence => ({ company_id: c, doc_type: 'receipt', year: 2032, number });
  expect(await next(a, 'receipt', 2032)).toBe(1);
  expect(await next(a, 'receipt', 2032)).toBe(2);
  const dump = (await snapshot())!;
  const current: Register = {
    ...dump, observedAt: '2025-03-01T00:00:00.000Z',
    series: {
      ...dump.series,
      documents: [...dump.series.documents.filter(row => row.company_id !== c || row.doc_type !== 'receipt' || row.year !== 2032), receipt(7)],
    },
  };
  const old = { ...current, observedAt: '2025-01-31T23:59:59.000Z' };
  await mark('recovery','mosaid-restored','2025-02-01T00:00:00.000Z');
  const challenge = await target();
  await expect(resume(null)).rejects.toThrow('numbering_register_checked_counters_required');
  await expect(resume(old)).rejects.toThrow('numbering_register_checked_counters_required');
  await expect(resume(old, checkedFile(challenge))).rejects.toThrow('numbering_register_counters_incomplete');
  await expect(resume(current, checkedFile(challenge), true)).rejects.toThrow('numbering_register_counters_incomplete');
  await expect(resume(current, checkedFile(challenge, { ...emptySeries(), documents: [receipt(6)] })))
    .rejects.toThrow('numbering_register_counters_lower_known_floor');
  await expect(resume(current, null, false, '2025-03-01T00:15:00.001Z'))
    .rejects.toThrow('numbering_register_checked_counters_required');
  await expect(next(a, 'receipt', 2032)).rejects.toThrow('recovery_numbering_hold');
  const sourceLastAliveAt = '2025-03-01T00:15:00.000Z';
  expect(await resume(current, null, false, sourceLastAliveAt)).toEqual(challenge);
  const replay = { ...current, observedAt: '2025-03-01T00:01:00.000Z' };
  expect(await resume(replay, null, false, sourceLastAliveAt)).toEqual(challenge);
  await expect(resume(replay, null, false, '2025-03-01T00:16:00.000Z'))
    .rejects.toThrow('numbering_register_target_requires_hold');
  expect(await next(a, 'receipt', 2032)).toBe(8);
  const audited = {
    dump_floor: 2, restart_floor: 7, gap: 5, reason: 'reprise après restauration',
    register_published_at: current.observedAt, source_last_alive_at: sourceLastAliveAt,
  };
  const audit = await t.asAdmin(q => q(`
    SELECT dump_floor::int,restart_floor::int,gap::int,reason,
           numbering_register.utc_iso(register_published_at) AS register_published_at,
           numbering_register.utc_iso(source_last_alive_at) AS source_last_alive_at
      FROM numbering_register.recovery_audit
     WHERE target=$1 AND family='documents' AND scope->>'doc_type'='receipt' AND scope->>'year'='2032'
  `, [challenge.target]));
  expect(audit).toEqual([audited]);
  const tenantAudit = await t.asAdmin(q => q(`
    SELECT new_row FROM public.audit_log
     WHERE company_id=$1 AND table_name='numbering_recovery' AND row_id LIKE $2 || ':%'
       AND new_row->'scope'->>'doc_type'='receipt' AND new_row->'scope'->>'year'='2032'
  `, [c, challenge.target]));
  expect(tenantAudit).toEqual([{ new_row: {
    ...audited, family: 'documents', scope: { company_id: c, doc_type: 'receipt', year: 2032 },
  } }]);
  expect(await adminValue<number>(`
    SELECT count(*)::int AS v FROM numbering_register.recovery_audit
     WHERE target=$1 AND family='documents' AND gap=0
  `, [challenge.target])).toBeGreaterThan(0);
});

it('requires complete checked counters when authenticated progress after the dump is hours behind source life', async () => {
  const c = b.co.companyId;
  const receipt = (number: number): DocumentEvidence => ({ company_id: c, doc_type: 'receipt', year: 2034, number });
  expect(await next(b, 'receipt', 2034)).toBe(1);
  const dump = (await snapshot())!;
  const sameSeries = (row: DocumentEvidence) => row.company_id === c && row.doc_type === 'receipt' && row.year === 2034;
  const old: Register = {
    ...dump, observedAt: '2025-03-01T00:00:00.000Z',
    series: { ...dump.series, documents: [...dump.series.documents.filter(row => !sameSeries(row)), receipt(5)] },
  };
  await mark('recovery','mosaid-restored','2025-02-01T00:00:00.000Z');
  const challenge = await target();
  const complete = checkedFile(challenge, {
    documents: [...old.series.documents.filter(row => !row.provisional && !sameSeries(row)), receipt(8)],
    contracts: old.series.contracts, ledger: old.series.ledger, physical: old.series.physical,
  });
  const lower = { ...complete, series: {
    ...complete.series, documents: [...complete.series.documents.filter(row => !sameSeries(row)), receipt(4)],
  } };
  const sourceLastAliveAt = '2025-03-01T04:00:00.000Z';
  await expect(resume(old, null, false, sourceLastAliveAt)).rejects.toThrow('numbering_register_checked_counters_required');
  await expect(resume(old, checkedFile(challenge), false, sourceLastAliveAt))
    .rejects.toThrow('numbering_register_counters_incomplete');
  await expect(resume(old, lower, false, sourceLastAliveAt)).rejects.toThrow('numbering_register_counters_lower_known_floor');
  expect(await resume(old, complete, false, sourceLastAliveAt)).toEqual(challenge);
  expect(await next(b, 'receipt', 2034)).toBe(9);
  expect(await adminValue(`
    SELECT jsonb_build_object('published',numbering_register.utc_iso(register_published_at),
                              'last_alive',numbering_register.utc_iso(source_last_alive_at)) AS v
      FROM numbering_register.recovery_audit
     WHERE target=$1 AND family='documents' AND scope->>'doc_type'='receipt' AND scope->>'year'='2034'
  `, [challenge.target])).toEqual({ published: old.observedAt, last_alive: sourceLastAliveAt });
});

it('recovers a historical archive with complete checked counters and reserves unseen identities', async () => {
  const previous = (await snapshot())!;
  const unknown = randomUUID();
  const contractId = randomUUID();
  const accountId = randomUUID();
  await t.db.exec('UPDATE numbering_register.writer SET lineage_from_backup=false WHERE singleton');
  await mark();
  const challenge = await target();
  expect(await adminValue('SELECT app.numbering_register_restore_info() AS v')).toMatchObject({ lineageKnown: false });
  await expect(resume(previous)).rejects.toThrow('numbering_register_backup_has_no_active_lineage');
  const certified = checkedFile(challenge, {
    documents: [...previous.series.documents.filter(row => !row.provisional),
      { company_id: unknown, doc_type: 'sales_invoice', year: 2033, number: 4 }],
    contracts: [...previous.series.contracts,
      { company_id: unknown, family: 'service_orders', contract_id: contractId, number: 9 }],
    ledger: [...previous.series.ledger,
      { company_id: unknown, journal: 'OD', fiscal_start: '2033-01-01', number: 11 }],
    physical: [...previous.series.physical,
      { company_id: unknown, bank_account_id: accountId, kind: 'lcn', series: 'U', first_number: '0', last_number: '3', number: '0' }],
  });
  await expect(resume(null, { ...certified, checkedPhysicalBooks: false }))
    .rejects.toThrow('numbering_register_invalid_checked_counters');
  const sourceLastAliveAt = '2025-01-02T03:00:00.000Z';
  expect(await resume(null, certified, false, sourceLastAliveAt)).toEqual(challenge);
  expect(await adminValue(`
    SELECT jsonb_build_object('published',numbering_register.utc_iso(register_published_at),
                              'last_alive',numbering_register.utc_iso(source_last_alive_at)) AS v
      FROM numbering_register.recovery_audit WHERE target=$1 AND family='recovery'
  `, [challenge.target])).toEqual({ published: null, last_alive: sourceLastAliveAt });
  const outgoing = (await snapshot())!;
  for (const family of ['documents','contracts','ledger','physical'] as const) {
    expect(outgoing.series[family]).toContainEqual(expect.objectContaining({ company_id: unknown }));
  }
  expect(await adminValue<number>('SELECT count(*)::int AS v FROM companies WHERE id=$1',[unknown])).toBe(0);
  expect(await adminValue<number>('SELECT count(*)::int AS v FROM document_counters WHERE company_id=$1',[unknown])).toBe(0);
  await t.asAdmin(q => q("INSERT INTO companies(id,name) VALUES ($1,'Rétablissement identité essai')",[unknown]));
  expect(await adminValue<number>("SELECT app.next_document_number($1,'sales_invoice',2033) AS v",[unknown])).toBe(5);
});

it('keeps legacy authenticated floors and records the missing publication time', async () => {
  const c = a.co.companyId;
  const receipt = (number: number): DocumentEvidence => ({ company_id: c, doc_type: 'receipt', year: 2036, number });
  expect(await next(a, 'receipt', 2036)).toBe(1);
  const dump = (await snapshot())!;
  const evidence: Register = {
    ...dump, observedAt: '1970-01-01T00:00:00.000Z',
    series: {
      ...dump.series,
      documents: [...dump.series.documents.filter(row => row.company_id !== c || row.doc_type !== 'receipt' || row.year !== 2036), receipt(4)],
    },
  };
  await mark('recovery', 'mosaid-restored', '2025-02-01T00:00:00.000Z');
  const challenge = await target();
  const complete = checkedFile(challenge, {
    documents: evidence.series.documents.filter(row => !row.provisional),
    contracts: evidence.series.contracts, ledger: evidence.series.ledger, physical: evidence.series.physical,
  });
  await expect(resume(evidence)).rejects.toThrow('numbering_register_checked_counters_required');
  expect(await resume(evidence, complete)).toEqual(challenge);
  expect(await next(a, 'receipt', 2036)).toBe(5);
  expect(await adminValue(`
    SELECT jsonb_build_object('published',numbering_register.utc_iso(register_published_at),
                              'last_alive',numbering_register.utc_iso(source_last_alive_at)) AS v
      FROM numbering_register.recovery_audit
     WHERE target=$1 AND family='documents' AND scope->>'doc_type'='receipt' AND scope->>'year'='2036'
  `, [challenge.target])).toEqual({ published: null, last_alive: '2025-02-01T00:00:00.000Z' });
});

it('reconciles unissued FA/AV preferences without certifying them as issued', async () => {
  const fixture = await seedInvoicing(t, 'Préférences FA AV');
  const c = fixture.co.companyId;
  const setting = (year: number, first: number, kind = 'invoice') => t.asUser(fixture.as('owner'),
    q => q('SELECT app.set_invoice_start_number($1,$2,$3::app.receivable_kind)', [year, first, kind]));
  const numbers = async () => (await snapshot())!.series.documents.filter(d => d.company_id === c);
  const fa = (year: number, number: number): DocumentEvidence =>
    ({ company_id: c, doc_type: 'sales_invoice', year, number, provisional: true });
  const av = (year: number, number: number): DocumentEvidence =>
    ({ company_id: c, doc_type: 'sales_credit_note', year, number, provisional: true });

  await setting(2025, 1000);
  expect(await numbers()).toEqual([fa(2025, 999)]);
  await setting(2025, 500);
  expect(await numbers()).toEqual([fa(2025, 499)]);
  await setting(2025, 1);
  expect(await numbers()).toEqual([]);
  await setting(2025, 1000);
  await setting(2025, 2000, 'credit_note');
  const archive = (await snapshot())!;

  await mark();
  const challenge = await target();
  const terminal: Register = {
    ...archive, terminal: true, target: challenge, revision: '100',
    series: {
      ...archive.series,
      documents: [...archive.series.documents.filter(d => d.company_id !== c), fa(2025, 299), av(2026, 14)],
    },
  };
  expect(await apply(terminal)).toEqual(challenge);
  expect(await numbers()).toEqual([av(2025, 1999), av(2026, 14), fa(2025, 999)]);

  await setting(2025, 1);
  expect(await numbers()).toEqual([av(2025, 1999), av(2026, 14)]);
  await setting(2025, 1, 'credit_note');
  await setting(2026, 14, 'credit_note');
  expect(await numbers()).toEqual([av(2026, 13)]);
  const invoice = await createInvoice(t, fixture.as('office'), fixture.p.customer, [serviceLine(120000)], '2025-05-07');
  await approveInvoiceText(t, fixture, invoice);
  expect(await postInvoice(t, fixture.as('office'), invoice, fixture.cat.warehouse)).toBe(1);
  const afterIssue = [
    av(2026, 13),
    { company_id: c, doc_type: 'sales_invoice', year: 2025, number: 1 },
  ];
  expect(await numbers()).toEqual(afterIssue);
  expect(await adminValue<number>(
    "SELECT number AS v FROM numbering_register.document_floors WHERE company_id=$1 AND doc_type='sales_invoice' AND year=2025", [c],
  )).toBe(1);
  // Model a numbered invoice that predates the private allocation tracker.
  await t.asAdmin(q => q("DELETE FROM numbering_register.document_floors WHERE company_id=$1 AND doc_type='sales_invoice'", [c]));
  expect(await numbers()).toEqual(afterIssue);
  await expect(setting(2025, 1)).rejects.toThrow('already_decided');
});

it('validates all series in one transaction and preserves payable paper and legal floors across generations', async () => {
  const c = a.co.companyId;
  const aBook = await book(a, account);
  const bBook = await book(b, otherAccount);
  const anotherSeries = await book(a, account, 'cheque', 'OTHER');
  const anotherBook = await book(a, account, 'cheque', 'R', '0000005', '0000006');
  const quarantineBook = await book(a, account, 'cheque', 'VOID', '0000001', '0000002');
  const [spoiled] = (await leaves(a, quarantineBook)).leaves;
  await a.val(a.as('achats'), "SELECT app.instrument_leaf_void($1,'spoiled','Essai',NULL) AS v", [spoiled!.id]);
  const handwritten = await makeDraft(quarantineBook);
  await a.val(a.as('achats'), "SELECT app.instrument_give($1,$2,'0000002',true,NULL,NULL) AS v", [randomUUID(), handwritten]);
  expect(await adminValue<number>('SELECT count(*)::int AS v FROM print_jobs WHERE issued_instrument_id=$1',
    [handwritten])).toBe(0);
  const [zero, one] = (await leaves(a, aBook)).leaves;
  const existing = await makeDraft(aBook);
  const reserved = (await leaves(a, aBook)).leaves.find(l => l.issuedInstrumentId === existing);
  expect(reserved?.number).toBe('0000000');
  await t.asAdmin(q => q("UPDATE instrument_leaves SET state='printing' WHERE id=$1", [zero!.id]));
  expect((await snapshot())!.series.physical).toContainEqual({
    company_id: c, bank_account_id: account, kind: 'cheque', series: 'R', number: '0', first_number: '0', last_number: '4',
  });
  await a.val(a.as('achats'), "SELECT app.instrument_leaf_void($1,'lost','Essai',NULL) AS v", [one!.id]);
  expect(await next(a, 'sales_invoice', 2025)).toBe(1);
  await a.val(a.as('owner'), "SELECT app.set_invoice_start_number(2026,900,'credit_note') AS v");
  const before = (await snapshot())!;
  expect(before.series.documents).toContainEqual({
    company_id: c, doc_type: 'sales_credit_note', year: 2026, number: 899, provisional: true,
  });
  expect(before.series.physical).toEqual(expect.arrayContaining([
    { company_id: c, bank_account_id: account, kind: 'cheque', series: 'R', number: '1', first_number: '0', last_number: '4' },
    { company_id: c, bank_account_id: account, kind: 'cheque', series: 'VOID', number: '2', first_number: '1', last_number: '2' },
  ]));

  const higher = await next(a, 'sales_invoice', 2025);
  expect(higher).toBe(2);
  const existingPosting = await balancedPosting(c, '2026-01-09');
  await mark();
  const challenge = await target();
  expect(await target()).toEqual(challenge);
  expect(await snapshot()).toBeNull();
  await expect(seal(await authorizeSeal())).rejects.toThrow('numbering_register_source_is_held');
  await expect(next(a, 'sales_invoice', 2025)).rejects.toThrow('recovery_numbering_hold');
  await expect(apply(before)).rejects.toThrow('numbering_register_wrong_terminal');

  // Model the authenticated terminal from the fenced source, including series absent in this dump.
  const verified = {
    ...before, terminal: true, target: challenge, revision: '100',
    series: {
      documents: [
        ...before.series.documents.filter(d => !(d.company_id === c && d.doc_type === 'sales_credit_note' && d.year === 2026)),
        { company_id: c, doc_type: 'sales_credit_note', year: 2026, number: 11 },
      ],
      contracts: ['service_orders','contract_amendments','attachements','decomptes'].map((family, i) =>
        ({ company_id: c, family, contract_id: contract, number: i + 4 })),
      ledger: [{ company_id: c, journal: 'OD', fiscal_start: '2026-01-01', number: 2 }],
      physical: [
        ...before.series.physical.filter(row => !('series' in row && row.series === 'R')),
        { company_id: c, bank_account_id: account, kind: 'cheque', series: 'R', number: '3', first_number: '0', last_number: '4' },
        { company_id: c, bank_account_id: account, kind: 'cheque', series: 'R', number: '13', first_number: '10', last_number: '14' },
        { company_id: c, bank_account_id: account, kind: 'lcn', series: 'POST', number: '12', first_number: '12', last_number: '13' },
      ],
    },
  };
  const wrong = { ...verified, target: { ...challenge, target: randomUUID() } };
  await expect(apply(wrong)).rejects.toThrow('numbering_register_wrong_terminal');
  const incomplete = { ...verified, series: { ...verified.series, physical: undefined } } as unknown as Register;
  await expect(apply(incomplete)).rejects.toThrow('numbering_register_missing_series');
  const missing = { ...verified, series: { ...verified.series, physical: [
    ...verified.series.physical,
    { company_id: c, bank_account_id: otherAccount, kind: 'cheque', series: 'R', number: '3', first_number: '0', last_number: '4' },
  ] } };
  await expect(apply(missing)).rejects.toThrow('numbering_register_scope_company_conflict');
  const duplicate = { ...verified, series: { ...verified.series, ledger: [
    ...verified.series.ledger, { company_id: c, journal: 'OD', fiscal_start: '2026-01-01', number: 3 },
  ] } };
  await expect(apply(duplicate)).rejects.toThrow('numbering_register_invalid_series');
  const lateSource = new Date(Date.parse(verified.observedAt) + 4 * 60 * 60 * 1000).toISOString();
  await expect(apply(verified, lateSource)).rejects.toThrow('numbering_register_checked_counters_required');
  expect(await adminValue<number>(
    "SELECT last_number AS v FROM document_counters WHERE company_id=$1 AND doc_type='sales_credit_note' AND year=2026", [c],
  )).toBe(899);
  expect(await adminValue<number>('SELECT count(*)::int AS v FROM numbering_register.ledger_numbers WHERE company_id=$1', [c])).toBe(0);
  expect((await leaves(a, aBook)).leaves[0]!.state).toBe('printing');

  expect(await apply(verified)).toEqual(challenge);
  expect(await apply(verified)).toEqual(challenge);
  await expect(apply({ ...verified, revision: '101' })).rejects.toThrow('numbering_register_target_requires_hold');
  expect(await target()).toEqual(challenge);
  expect(await next(a,'sales_invoice',2025)).toBe(3);
  expect(await next(a,'sales_credit_note',2026)).toBe(900);
  expect(await next(b,'sales_credit_note',2026)).toBe(1);
  await expect(a.val(a.as('owner'), "SELECT app.set_invoice_start_number(2025,1,'credit_note') AS v")).rejects.toThrow('already_decided');
  const order = await a.val<string>(a.as('ventes'), 'SELECT app.service_order_save($1,NULL,$2::jsonb) AS v',
    [contract, JSON.stringify({ kind: 'approbation', notified_on: '2026-01-05' })]);
  expect(await adminValue<number>('SELECT number AS v FROM service_orders WHERE id=$1', [order])).toBe(5);
  const amendment = await a.val<string>(a.as('ventes'), 'SELECT app.amendment_save($1,NULL,$2::jsonb) AS v',
    [contract, JSON.stringify({ reason: 'Travaux en plus', amount_change_ht_centimes: 1000 })]);
  expect(await adminValue<number>('SELECT number AS v FROM contract_amendments WHERE id=$1', [amendment])).toBe(6);
  const lines = await priceLines(t, contract);
  const attachement = await a.val<string>(a.as('ventes'), 'SELECT app.attachement_save_once($1,$2,NULL,$3::jsonb) AS v',
    [randomUUID(), contract, JSON.stringify({ period_from: '2026-02-01', period_to: '2026-02-28',
      lines: [{ price_line_id: lines.l1, qty_period: 10 }] })]);
  expect(await adminValue<number>('SELECT number AS v FROM attachements WHERE id=$1', [attachement])).toBe(7);
  const decompte = await a.val<string>(a.as('ventes'), 'SELECT app.decompte_create($1,$2::jsonb) AS v',
    [contract, JSON.stringify({ period_to: '2026-02-28' })]);
  expect(await adminValue<number>('SELECT number AS v FROM decomptes WHERE id=$1', [decompte])).toBe(8);
  expect((await leaves(a, aBook)).leaves.map(l => l.state)).toEqual(['recovery_blocked','lost','recovery_blocked','recovery_blocked','free']);
  expect((await leaves(b,bBook)).leaves.every(l => l.state === 'free')).toBe(true);
  expect((await leaves(a,anotherSeries)).leaves.every(l => l.state === 'free')).toBe(true);
  expect((await leaves(a,anotherBook)).leaves.every(l => l.state === 'free')).toBe(true);
  const nextPaper = await makeDraft(aBook);
  expect((await leaves(a,aBook)).leaves.find(l => l.issuedInstrumentId === nextPaper)?.number).toBe('0000004');
  const newBook = await book(a, account, 'lcn', 'POST', '012', '013');
  expect((await leaves(a,newBook)).leaves.map(l => l.state)).toEqual(['recovery_blocked','free']);
  const postDumpBook = await book(a, account, 'cheque', 'R', '0000010', '0000014');
  expect((await leaves(a,postDumpBook)).leaves.map(l => l.state)).toEqual([
    'recovery_blocked','recovery_blocked','recovery_blocked','recovery_blocked','free',
  ]);
  const exhausted = await book(a, account, 'lcn', 'EMPTY', '012', '012');
  expect((await leaves(a,exhausted)).status).toBe('active');

  expect(await adminValue<number | null>('SELECT number AS v FROM ledger_entries WHERE id=$1', [existingPosting])).toBeNull();
  // Compact evidence reserves the interval without changing or fabricating any posting.
  const work = await balancedPosting(c, '2026-01-10');
  await expect(t.asAdmin(q => q(`
    UPDATE ledger_entries e SET number=1, fiscal_year_id=y.id
      FROM fiscal_years y
     WHERE e.id=$1 AND y.company_id=e.company_id AND y.start_date='2026-01-01'`, [work])))
    .rejects.toThrow('number_taken');
  expect(await adminValue<number | null>('SELECT number AS v FROM ledger_entries WHERE id=$1', [work])).toBeNull();
  await t.asAdmin(async q => {
    const [p] = await q<{ id: string }>("SELECT app._ledger_ensure_period($1,'2026-01-10') AS id", [c]);
    await q('SELECT app._ledger_number_period($1,$2)', [c,p!.id]);
  });
  expect(await adminValue<number>('SELECT number AS v FROM ledger_entries WHERE id=$1', [existingPosting])).toBe(3);
  expect(await adminValue<number>('SELECT number AS v FROM ledger_entries WHERE id=$1', [work])).toBe(4);
  expect(await a.val<number>(a.as('owner'), "SELECT diff_centimes::int AS v FROM app._ledger_checks_periods() WHERE code='number_gaps'")).toBe(1);
  expect(await adminValue<number>('SELECT count(*)::int AS v FROM ledger_entries WHERE company_id=$1 AND number BETWEEN 1 AND 2', [c])).toBe(0);

  const outgoing = (await snapshot())!;
  expect(outgoing.generation).toBe(challenge.target);
  expect(outgoing.ancestors).toEqual([before.generation]);
  expect(outgoing.series.ledger).toContainEqual({ ...verified.series.ledger[0], number: 4 });
  expect(outgoing.series.physical).toContainEqual(verified.series.physical.at(-1));
  expect(outgoing.series.contracts).toEqual(expect.arrayContaining(
    verified.series.contracts.map(witness => ({ ...witness, number: witness.number + 1 })),
  ));
  expect(await adminValue<number>(
    "SELECT number AS v FROM numbering_register.contract_floors WHERE company_id=$1 AND contract_id=$2 AND family='decomptes'",
    [c, contract],
  )).toBe(7);
});

it('shows a recovery-only journal gap to its owner and preserves the AI and other tenant responses', async () => {
  const tenant = await seedCompany(t, 'Diagnostic comptable essai');
  const c = tenant.companyId;
  const owner = { companyId: c, userId: tenant.userIds.owner, deviceId: tenant.deviceId };
  const books = '2026-01-01';
  await ledgerOn(t, c, books);
  await ledgerOn(t, b.co.companyId, books);
  await balancedPosting(c, '2026-01-10');
  await t.asAdmin(async q => {
    const [p] = await q<{ id: string }>('SELECT app._ledger_ensure_period($1,$2::date) AS id', [c, books]);
    await q('SELECT app._ledger_number_period($1,$2)', [c,p!.id]);
  });

  const readGaps = (who: UserCtx, aiChannel = false) =>
    t.asUser(who, async q => {
      // Voice, MCP and chat use this transaction-local marker in the shared executor.
      if (aiChannel) await q("SET LOCAL app.ai_channel = '1'");
      return (await q<{ result: Record<string, unknown> }>(
        "SELECT to_jsonb(checks) AS result FROM app.ledger_checks() checks WHERE code='number_gaps'",
      ))[0]!.result;
    });
  const clean = await readGaps(owner);
  expect(clean).toMatchObject({ code: 'number_gaps', expected_centimes: 0, actual_centimes: 0, diff_centimes: 0 });

  const source = (await snapshot())!;
  const missing = { company_id: c, journal: 'OD', fiscal_start: books, number: 2 };
  await mark();
  const challenge = await target();
  await apply({
    ...source, terminal: true, target: challenge, revision: '100',
    series: {
      ...source.series,
      ledger: [...source.series.ledger.filter(row => !('company_id' in row && row.company_id === c)), missing],
    },
  });
  expect(await adminValue<number>('SELECT max(number)::int AS v FROM ledger_entries WHERE company_id=$1', [c])).toBe(1);
  expect(await readGaps(owner)).toEqual({ ...clean, actual_centimes: 1, diff_centimes: 1 });
  expect(await readGaps(owner, true)).toEqual(clean);
  expect(await readGaps(b.as('owner'))).toEqual(clean);
});

it('keeps a target held for a still-present retired test copy and rejects retirement of a real tenant', async () => {
  const registered = await adminValue<string>(
    "INSERT INTO public.companies(name) VALUES ('Retraite (copie test)') RETURNING id AS v",
  );
  await t.asAdmin(q => q("INSERT INTO app.test_companies(company_id,origin) VALUES ($1,'clone')", [registered]));
  await expect(t.asAdmin(q => q('SELECT app.numbering_register_record_test_company_retirement($1)', [registered])))
    .rejects.toThrow('numbering_register_test_company_must_be_deleted');
  await expect(t.asAdmin(q => q('SELECT app.numbering_register_record_test_company_retirement($1)', [a.co.companyId])))
    .rejects.toThrow('numbering_register_test_company_not_registered');

  const source = (await snapshot())!;
  const absent = randomUUID();
  await mark();
  const challenge = await target();
  const terminal: Register = { ...source, terminal: true, target: challenge, revision: '100' };
  const withRetired = (companyId: string): Register => ({
    ...terminal, series: { ...terminal.series, retiredTestCompanies: [companyId] },
  });
  await expect(apply(withRetired(registered))).rejects.toMatchObject({
    message: 'numbering_register_delete_retired_test_company', detail: registered,
  });
  const realConflict = withRetired(a.co.companyId);
  realConflict.series = { retiredTestCompanies: [a.co.companyId], documents: [], contracts: [], ledger: [], physical: [] };
  await expect(apply(realConflict)).rejects.toThrow('numbering_register_retired_identity_conflict');
  const contradictory = withRetired(absent);
  contradictory.series.documents = [...source.series.documents, { company_id: absent, doc_type: 'project', year: 2025, number: 1 }];
  await expect(apply(contradictory)).rejects.toThrow('numbering_register_invalid_series');
  await expect(apply({ ...terminal, series: { ...terminal.series, retiredTestCompanies: [absent, absent] } }))
    .rejects.toThrow('numbering_register_invalid_series');
  expect(await snapshot()).toBeNull();

  // Model orphaned witnesses in an old staged archive after its test-copy rows were cleared.
  await t.asAdmin(async q => {
    await q(`INSERT INTO numbering_register.document_floors (company_id,doc_type,year,number)
      VALUES ($1,'sales_invoice',2025,2)`, [absent]);
    await q(`INSERT INTO numbering_register.contract_floors (company_id,family,contract_id,number)
      VALUES ($1,'service_orders',$2,3)`, [absent,randomUUID()]);
    await q(`INSERT INTO numbering_register.ledger_numbers (company_id,journal,fiscal_start,number)
      VALUES ($1,'OD','2025-01-01',1)`, [absent]);
    await q(`INSERT INTO numbering_register.physical_numbers
      (company_id,bank_account_id,kind,series,number,first_number,last_number)
      VALUES ($1,$2,'cheque','R',3,1,3)`, [absent,randomUUID()]);
  });
  try {
    expect(await apply(withRetired(absent))).toEqual(challenge);
    const outgoing = (await snapshot())!;
    expect(outgoing.series.retiredTestCompanies).toContain(absent);
    for (const family of ['documents','contracts','ledger','physical'] as const) {
      expect(outgoing.series[family]).not.toContainEqual(expect.objectContaining({ company_id: absent }));
    }
    await expect(t.asAdmin(q => q("INSERT INTO public.companies(id,name) VALUES ($1,'Réemploi essai')", [absent])))
      .rejects.toThrow('numbering_register_retired_identity_conflict');
  } finally {
    // Keep the shared database independent of failures after inserting these orphan fixtures.
    await t.asAdmin(async q => {
      await q('DELETE FROM numbering_register.document_floors WHERE company_id=$1', [absent]);
      await q('DELETE FROM numbering_register.contract_floors WHERE company_id=$1', [absent]);
      await q('DELETE FROM numbering_register.ledger_numbers WHERE company_id=$1', [absent]);
      await q('DELETE FROM numbering_register.physical_numbers WHERE company_id=$1', [absent]);
    });
  }
});

it('recovers a second time from the original archive using the current descendant writer', async () => {
  const original = (await snapshot())!;
  const resetToOriginal = () => t.db.query(`
    UPDATE numbering_register.writer
       SET generation=$1, ancestors='{}', recovered_target=NULL, recovered_digest=NULL, sealed_register=NULL
     WHERE singleton`, [original.generation]);

  // Stage an isolated copy of the original archive long enough to obtain its durable
  // challenge. Rolling back the staging fixture leaves the separate source state active.
  const archivedTarget = async () => {
    await t.db.exec('BEGIN');
    try {
      await resetToOriginal();
      await mark();
      const [row] = await t.db.query<{ v: SealAuthorization }>('SELECT app.numbering_register_seal_target() AS v');
      return row!.v;
    } finally {
      await t.db.exec('ROLLBACK');
    }
  };
  const loadOriginalArchive = async (challenge: Target, discardLaterReceipts = false) => {
    await resetToOriginal();
    if (discardLaterReceipts) {
      await t.db.query("DELETE FROM document_counters WHERE company_id=$1 AND doc_type='receipt' AND year=2031", [a.co.companyId]);
    }
    await mark();
    await t.db.exec(`CREATE TABLE numbering_recovery_hold.challenge (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton), id uuid NOT NULL
    )`);
    await t.db.query('INSERT INTO numbering_recovery_hold.challenge(id) VALUES ($1)', [challenge.target]);
    expect(await target()).toEqual(challenge);
  };

  const firstAuthorization = await archivedTarget();
  const firstChallenge = firstAuthorization.target;
  const firstTerminal = await seal(firstAuthorization);
  await loadOriginalArchive(firstChallenge);
  expect(await apply(firstTerminal)).toEqual(firstChallenge);
  const authorization = await archivedTarget();
  const archivedChallenge = authorization.target;
  const wrongFreshAuthorization = await archivedTarget();

  const active = (await snapshot())!;
  expect(archivedChallenge.generation).toBe(original.generation);
  expect(active.ancestors).toEqual([original.generation]);
  expect(active.generation).toBe(firstTerminal.target!.target);
  expect(await next(a, 'receipt', 2031)).toBe(1);
  expect(await next(a, 'receipt', 2031)).toBe(2);
  for (const tampered of [
    { ...archivedChallenge, lineage: randomUUID() }, { ...archivedChallenge, generation: randomUUID() },
    { ...archivedChallenge, target: original.generation },
  ]) {
    await expect(seal({ ...authorization, target: tampered })).rejects.toThrow('numbering_register_invalid_seal_authorization');
  }
  const terminal = await seal(authorization);
  expect(terminal).toMatchObject({
    terminal: true, generation: active.generation, ancestors: [original.generation], target: archivedChallenge,
  });
  await expect(next(a, 'receipt', 2031)).rejects.toThrow('recovery_numbering_hold');
  await expect(seal(wrongFreshAuthorization)).rejects.toThrow('numbering_register_source_already_sealed');

  // Simulate reloading the original dump. It did not know the descendant's issued receipts
  // or have a receipt for the first recovery. The fresh challenge belongs solely to this target.
  await loadOriginalArchive(archivedChallenge, true);
  await expect(apply(firstTerminal)).rejects.toThrow('numbering_register_wrong_terminal');
  await expect(apply({ ...terminal, ancestors: [] })).rejects.toThrow('numbering_register_wrong_terminal');
  await expect(apply({ ...terminal, ancestors: [original.generation, original.generation] }))
    .rejects.toThrow('numbering_register_wrong_terminal');
  await expect(apply({ ...terminal, ancestors: [original.generation, active.generation] }))
    .rejects.toThrow('numbering_register_wrong_terminal');
  await expect(apply({ ...terminal, ancestors: [randomUUID(), original.generation] }))
    .rejects.toThrow('numbering_register_wrong_terminal');
  expect(await apply(terminal)).toEqual(archivedChallenge);
  expect(await next(a, 'receipt', 2031)).toBe(3);
  expect(await snapshot()).toMatchObject({
    generation: archivedChallenge.target, ancestors: [original.generation, active.generation],
  });
});

it('verifies the seal proof and independently named project before fencing, with safe retries', async () => {
  const active = (await snapshot())!;
  const drill = await stagedSeal(t.db, 'drill', 'mosaid-disposable-target');
  await expect(seal(drill, drill.project, 'mosaid-live')).rejects.toThrow('numbering_register_drill_requires_disposable_source');
  await expect(seal({ ...drill, purpose: 'recovery' })).rejects.toThrow('numbering_register_invalid_seal_authorization');
  await expect(authorizeSeal()).rejects.toThrow('numbering_register_target_requires_hold');
  const authorization = await stagedSeal(t.db);
  const wrongFreshAuthorization = await stagedSeal(t.db);
  await expect(seal(authorization, 'another-project')).rejects.toThrow('numbering_register_invalid_seal_authorization');
  await expect(seal({ ...authorization, target: { ...authorization.target, generation: active.generation, target: active.generation } }))
    .rejects.toThrow('numbering_register_invalid_seal_authorization');
  const terminal = await seal(authorization);
  expect(terminal).toMatchObject({ terminal: true, target: authorization.target, generation: active.generation });
  expect(terminal.series).toEqual(active.series);
  expect(BigInt(terminal.revision)).toBeGreaterThan(BigInt(active.revision));
  expect(await seal(authorization)).toEqual(terminal);
  await expect(seal(wrongFreshAuthorization)).rejects.toThrow('numbering_register_source_already_sealed');
  await expect(next(a,'sales_invoice',2025)).rejects.toThrow('recovery_numbering_hold');
  expect(await snapshot()).toBeNull();
});

it('allows a named drill seal only from a previously promoted disposable drill project', async () => {
  const original = (await snapshot())!;
  await mark('drill','mosaid-disposable-source');
  const disposable = await target();
  expect(await resume(original)).toEqual(disposable);
  const authorization = await stagedSeal(t.db,'drill','mosaid-disposable-target');
  await expect(seal(authorization, authorization.project, 'mosaid-live'))
    .rejects.toThrow('numbering_register_drill_requires_disposable_source');
  const terminal = await seal(authorization,authorization.project,'mosaid-disposable-source');
  expect(terminal).toMatchObject({ terminal: true, generation: disposable.target, target: authorization.target });
  expect(await snapshot()).toBeNull();
});

it.skipIf(!process.env.TEST_DATABASE_URL)('waits through an in-flight issue and fences an older repeatable-read snapshot', async () => {
  const working = await createTestDb();
  const writer = await openPg(working.url!);
  const sealer = await openPg(working.url!);
  const stale = await openPg(working.url!);
  try {
    const c = await seedContractsCo(working, 'Concurrence');
    const authorization = await stagedSeal(working.db);
    const [sealingConnection] = await sealer.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await stale.exec('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await stale.query('SELECT generation FROM numbering_register.writer');
    await writer.exec('BEGIN');
    await writer.query("SELECT app.next_document_number($1,'project',2028)", [c.co.companyId]);
    const sealing = sealer.query<{ v: Register }>('SELECT app.numbering_register_seal($1::jsonb,$2) AS v',
      [JSON.stringify(authorization), authorization.project]);
    try {
      let blocked = false;
      for (let i = 0; i < 100 && !blocked; i++) {
        const [state] = await working.db.query<{ blocked: boolean }>(
          'SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked', [sealingConnection!.pid]);
        blocked = state!.blocked;
        if (!blocked) await delay(10);
      }
      expect(blocked).toBe(true);
    } finally {
      await writer.exec('COMMIT');
    }
    const [sealed] = await sealing;
    expect(sealed!.v.series.documents).toContainEqual({
      company_id: c.co.companyId, doc_type: 'project', year: 2028, number: 1,
    });
    await expect(stale.query("SELECT app.next_document_number($1,'project',2028)", [c.co.companyId]))
      .rejects.toMatchObject({ code: '40001' });
  } finally {
    await Promise.all([writer.close(), sealer.close(), stale.close()]);
    await working.db.close();
  }
});
