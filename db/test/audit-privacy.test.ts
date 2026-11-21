import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { auditPrivacySql, auditPrivacyTables, seedAuditPrivacy } from './fixtures/audit-privacy.js';

let t: TestDb;
let fixture: Awaited<ReturnType<typeof seedAuditPrivacy>>;
beforeAll(async () => {
  t = await createTestDb();
  fixture = await seedAuditPrivacy(t);
});
afterAll(async () => {
  await t?.db.close();
});

type Row = {
  company_id: string;
  table_name: string;
  row_id: string;
  action: string;
  old_row: Record<string, unknown> | null;
  new_row: Record<string, unknown> | null;
  user_id: string | null;
  device_id: string | null;
  at: string;
};

const read = (ctx: UserCtx) =>
  t.asUser(ctx, (q) => q<Row>(auditPrivacySql, [auditPrivacyTables]));

it('requires both the audit permission and the secondary table permission on historical rows', async () => {
  const reader = await read(fixture.reader);
  expect(reader.map((row) => row.table_name)).toEqual([
    'test_audit_open', 'employees', 'test_audit_masked', 'test_audit_masked', 'test_audit_masked',
  ]);
  expect(reader.find((row) => row.table_name === 'employees')?.new_row).toEqual({
    id_number: 'TESTCIN1', day_rate_centimes: 1234,
  });
  expect(await read(fixture.employeeEditor)).toEqual([]);
  const owner = await read(fixture.owner);
  expect(owner.map((row) => row.table_name)).toContain('test_audit_restricted');
  expect(owner.every((row) => row.company_id === fixture.owner.companyId)).toBe(true);
  const ownerB = await read(fixture.ownerB);
  expect(ownerB.map((row) => row.table_name)).toEqual(['test_audit_open', 'test_audit_restricted', 'employees']);
  expect(ownerB.every((row) => row.company_id === fixture.ownerB.companyId)).toBe(true);
});

it('records insert, sensitive-only update and delete with masked values and full audit metadata', async () => {
  const rows = (await read(fixture.owner)).filter((row) => row.table_name === 'test_audit_masked');
  expect(rows.map((row) => row.action)).toEqual(['insert', 'update', 'delete']);
  const snapshot = {
    id: 'fixture-masked', company_id: fixture.owner.companyId,
    id_number: '[masqué]', day_rate_centimes: '[masqué]', note: 'fixture-note',
  };
  expect(rows.map((row) => [row.old_row, row.new_row])).toEqual([
    [null, snapshot], [snapshot, snapshot], [snapshot, null],
  ]);
  for (const row of rows) {
    expect(row).toMatchObject({
      row_id: 'fixture-masked', user_id: fixture.owner.userId, device_id: fixture.owner.deviceId,
    });
    expect(Number.isFinite(Date.parse(row.at))).toBe(true);
  }
});

it('requires tenders.view for tender price line history even for a reader with costs.view', async () => {
  await t.asAdmin((q) => q(`
    INSERT INTO public.audit_log (company_id, table_name, row_id, action, new_row, at)
    VALUES ($1, 'tender_price_lines', 'fixture-tender-line', 'insert',
            '{"estimated_cost_centimes":5555}', '2020-01-01T00:00:00Z')
  `, [fixture.owner.companyId]));
  await expect(t.asUser(fixture.reader, (q) => q(auditPrivacySql, [['tender_price_lines']]))).resolves.toEqual([]);
  const rows = await t.asUser(fixture.owner, (q) => q(auditPrivacySql, [['tender_price_lines']]));
  expect(rows).toEqual([expect.objectContaining({ row_id: 'fixture-tender-line' })]);
});

it('forbids application rule changes', async () => {
  await expect(t.asUser(fixture.owner, (q) => q('DELETE FROM public.audit_read_rules')))
    .rejects.toMatchObject({ code: '42501' });
});

it('requires audit.view and cash.manage for bank history and keeps it company-scoped', async () => {
  await t.asAdmin((q) => q(`
    INSERT INTO public.audit_log (company_id, table_name, row_id, action, new_row)
    VALUES ($1, 'bank_accounts', 'fixture-bank-a', 'insert', '{"rib_last4":"1111"}'),
           ($2, 'bank_accounts', 'fixture-bank-b', 'insert', '{"rib_last4":"2222"}')
  `, [fixture.owner.companyId, fixture.ownerB.companyId]));
  const bankHistory = (ctx: UserCtx) => t.asUser(ctx, (q) => q<Row>(auditPrivacySql, [['bank_accounts']]));
  expect(await bankHistory(fixture.reader)).toEqual([]);
  expect((await bankHistory(fixture.cashAuditor)).map((r) => r.row_id)).toEqual(['fixture-bank-a']);
  expect((await bankHistory(fixture.ownerB)).map((r) => r.row_id)).toEqual(['fixture-bank-b']);
});
