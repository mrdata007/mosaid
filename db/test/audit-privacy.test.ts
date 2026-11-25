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
it('gates purchase-price, sale-price, and bank audit tables behind their respective permissions', async () => {
  const gated: Array<{ table: string; perm: string }> = [
    { table: 'purchase_order_lines', perm: 'purchase_prices.view' },
    { table: 'receipt_lines', perm: 'purchase_prices.view' },
    { table: 'supplier_invoice_lines', perm: 'purchase_prices.view' },
    { table: 'item_sale_prices', perm: 'sale_prices.view' },
    { table: 'item_catalog_costs', perm: 'costs.view' },
    { table: 'item_default_sale_vat', perm: 'sale_prices.view' },
    { table: 'price_list_rules', perm: 'sale_prices.view' },
    { table: 'customer_item_prices', perm: 'sale_prices.view' },
    { table: 'quote_lines', perm: 'sale_prices.view' },
    { table: 'sales_order_lines', perm: 'sale_prices.view' },
    { table: 'invoice_lines', perm: 'sale_prices.view' },
    { table: 'bank_accounts', perm: 'cash.manage' },
    { table: 'bank_deposits', perm: 'cash.manage' },
  ];
  const tables = gated.map((g) => g.table);

  await t.asAdmin(async (q) => {
    for (const { table } of gated) {
      await q(
        `INSERT INTO public.audit_log (company_id, table_name, row_id, action, new_row, at)
         VALUES ($1, $2, $3, 'insert', '{"secret":1}', '2020-01-01T00:00:00Z')`,
        [fixture.owner.companyId, table, `fixture-r2x5-${table}`],
      );
    }
  });

  // A user with audit.view via set_role_permissions (which does not include cash.manage)
  // cannot see bank_accounts or bank_deposits.
  await expect(
    t.asUser(fixture.reader, (q) => q<Row>(auditPrivacySql, [['bank_accounts', 'bank_deposits']])),
  ).resolves.toEqual([]);

  // Create a role with ONLY audit.view (without purchase_prices.view, sale_prices.view, or cash.manage)
  // to verify every audit_read_rules entry is actively enforced by RLS.
  const [role] = await t.asUser(fixture.owner, (q) =>
    q<{ id: string }>(`SELECT app.create_role('Essai audit R2-X5-001', NULL, false)::text AS id`),
  );
  await t.asUser(fixture.owner, (q) => q('SELECT app.set_member_role($1, $2)', [fixture.employeeViewer.userId, role!.id]));

  const setExactRolePerms = async (perms: string[]) => {
    await t.asAdmin(async (q) => {
      await q('DELETE FROM public.role_permissions WHERE company_id = $1 AND role_id = $2', [
        fixture.owner.companyId,
        role!.id,
      ]);
      for (const perm of perms) {
        await q(
          'INSERT INTO public.role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, $3)',
          [fixture.owner.companyId, role!.id, perm],
        );
      }
    });
  };

  await setExactRolePerms(['audit.view']);
  await expect(t.asUser(fixture.employeeViewer, (q) => q<Row>(auditPrivacySql, [tables]))).resolves.toEqual([]);

  // Granting each respective permission alongside audit.view unlocks only that permission's tables.
  for (const perm of ['purchase_prices.view', 'sale_prices.view', 'costs.view', 'cash.manage'] as const) {
    await setExactRolePerms(['audit.view', perm]);
    const visible = await t.asUser(fixture.employeeViewer, (q) => q<Row>(auditPrivacySql, [tables]));
    const expectedTables = gated.filter((g) => g.perm === perm).map((g) => g.table).sort();
    expect([...new Set(visible.map((r) => r.table_name))].sort()).toEqual(expectedTables);
  }
});

it('masks bank_account RIB in audit_log for company_legal_details and bank_deposits', async () => {
  const legalRib = '007780000123456789012345';
  const legalRibUpdated = '007780000987654321098765';
  const depositRib = '011780000001234567890123';

  await t.asUser(fixture.owner, (q) =>
    q('SELECT app.set_company_legal_details($1::jsonb)', [
      JSON.stringify({ bank_name: 'Banque Test', bank_account: legalRib }),
    ]),
  );
  await t.asUser(fixture.owner, (q) =>
    q('SELECT app.set_company_legal_details($1::jsonb)', [
      JSON.stringify({ bank_account: legalRibUpdated }),
    ]),
  );

  const [dep] = await t.asUser(fixture.owner, (q) =>
    q<{ id: string }>('SELECT app.save_bank_deposit($1::jsonb)::text AS id', [
      JSON.stringify({ bank_name: 'Banque Test', bank_account: depositRib, deposited_on: '2026-11-21' }),
    ]),
  );

  const legalRows = await t.asUser(fixture.owner, (q) =>
    q<Row>(
      `SELECT company_id::text, table_name, row_id, action, old_row, new_row, user_id::text, device_id::text, at::text
         FROM public.audit_log
        WHERE table_name = 'company_legal_details' AND row_id = $1
        ORDER BY id`,
      [fixture.owner.companyId],
    ),
  );
  expect(legalRows.length).toBeGreaterThanOrEqual(2);
  for (const row of legalRows) {
    expect(row.new_row?.bank_account).toBe('[masqué]');
    if (row.old_row) {
      expect(row.old_row.bank_account).toBe('[masqué]');
    }
    expect(JSON.stringify(row)).not.toContain(legalRib);
    expect(JSON.stringify(row)).not.toContain(legalRibUpdated);
  }

  const depositRows = await t.asUser(fixture.owner, (q) =>
    q<Row>(
      `SELECT company_id::text, table_name, row_id, action, old_row, new_row, user_id::text, device_id::text, at::text
         FROM public.audit_log
        WHERE table_name = 'bank_deposits' AND row_id = $1
        ORDER BY id`,
      [dep!.id],
    ),
  );
  expect(depositRows.length).toBe(1);
  expect(depositRows[0]!.new_row?.bank_account).toBe('[masqué]');
  expect(JSON.stringify(depositRows[0])).not.toContain(depositRib);
});

