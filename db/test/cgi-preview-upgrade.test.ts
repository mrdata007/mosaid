// Install each published tree with its own migration runner before upgrading it.
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { migrate } from '../src/migrate.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb } from '../src/testing.js';
import { seedInvoicing } from './fixtures/invoicing.js';

async function fromPreview(commit: string, run: (db: TestDb) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'cgi-preview-'));
  try {
    const archive = join(dir, 'schema.tar');
    const cwd = fileURLToPath(new URL('../../', import.meta.url));
    // A shallow Actions checkout may only contain the previews fetched by the matrix setup.
    if (process.env.GITHUB_ACTIONS === 'true' && spawnSync('git', ['cat-file', '-e', commit + '^{commit}'], { cwd }).status !== 0) {
      execFileSync('git', ['fetch', '--no-tags', '--no-write-fetch-head', '--depth=1', 'origin', commit], { cwd });
    }
    execFileSync('git', ['archive', '-o', archive, commit, 'db/migrations', 'db/src/migrate.ts'], { cwd });
    execFileSync('tar', ['-xf', archive, '-C', dir]);
    // The earliest previews predate the current runner's 0542 prerequisite for 0324.
    const empty = join(dir, 'empty');
    mkdirSync(empty);
    const db = await createTestDb(empty);
    try {
      const preview = createRequire(import.meta.url)(join(dir, 'db/src/migrate.ts')) as { migrate: typeof migrate };
      await preview.migrate(db.db, join(dir, 'db/migrations'));
      await run(db);
    } finally { await db.db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

type Owner = <T extends object>(sql: string, args?: unknown[]) => Promise<T[]>;
async function previewBill(owner: Owner, supplier: string) {
  const bill = (await owner<{ id: string }>("SELECT app.propose_supplier_invoice($1,'scan/f.jpg',NULL,$2::jsonb,$3::jsonb,'invoice') AS id",
    [randomUUID(), JSON.stringify({ supplier_id: supplier, supplier_ref: 'PV-24', invoice_date: '2026-09-01', total_centimes: 2400000, vat_centimes: 400000 }),
      JSON.stringify([{ description: 'Lot', line_total_centimes: 2400000, vat_centimes: 400000, vat_rate_bp: 2000 }])]))[0]!.id;
  await owner('SELECT app.confirm_supplier_invoice($1)', [bill]);
  return bill;
}

const allSettlementMigrations = ['0327', '0328', '0329'];
it.each([
  { commit: '31d7c9e965424913396f2a210fab810e3d89f4c6', changed: allSettlementMigrations },
  { commit: 'a28a2316d15c5a9927c3808d6884e804b257baae', changed: allSettlementMigrations },
  { commit: '862c0a668fff76295264d3454adbb1b57d39b370', changed: allSettlementMigrations },
  { commit: '9bc84e078639b985d53683c08a8cf0ca0096d3f4', changed: allSettlementMigrations },
  { commit: '794ccdadcae87f6bb6c790013df1ee64312d8131', changed: allSettlementMigrations },
  { commit: '27548d92bb728f5c08fc51108524d4c2d47db030', changed: allSettlementMigrations },
  { commit: 'f85a957364a8d16b29600aa8323dd319aa96ce0f', changed: ['0328', '0329'] },
  { commit: 'd1718f3d1827c3487ca099237c48a9d861a1ed32', changed: ['0328', '0329'] },
  { commit: 'cd1721f26513878960ada7a31df24107a5a3c4f4', changed: ['0329'] },
])(
  'upgrades the installed settlement migrations from $commit and applies zero files on retry', { timeout: 120_000 }, async ({ commit, changed }) => {
    await fromPreview(commit, async db => {
      const installed = () => db.db.query("SELECT version,applied_at::text FROM schema_migrations WHERE version BETWEEN '0327' AND '0329' ORDER BY version");
      const before = await installed();
      const applied = await migrate(db.db, MIGRATIONS_DIR);
      expect(applied.filter(v => v >= '0327' && v <= '0329')).toEqual(changed);
      expect(await installed()).toEqual(before);
      expect(await migrate(db.db, MIGRATIONS_DIR)).toEqual([]);
      expect(await db.db.query('SELECT company_id FROM ledger_settings WHERE live')).toEqual([]);
    });
  });

it('adds only posted VAT account history to the fully migrated #9 release', { timeout: 120_000 }, async () => {
  await fromPreview('10fe1e1f2bfc8e64a7b4dcec932a20bef110e8da', async db => {
    const delta = mkdtempSync(join(tmpdir(), 'vat-release-upgrade-'));
    try {
      const migration = '0331_vat_posted_account_history.sql';
      copyFileSync(join(MIGRATIONS_DIR, migration), join(delta, migration));
      const existing = () => db.db.query("SELECT * FROM schema_migrations WHERE version <> '0331' ORDER BY version");
      const before = await existing();
      expect(await migrate(db.db, delta)).toEqual(['0331']);
      expect(await existing()).toEqual(before);
      expect(await migrate(db.db, delta)).toEqual([]);
    } finally { rmSync(delta, { recursive: true, force: true }); }
  });
});

it('preserves attached PO bills, legal reviews and credit reasons when upgrading Wave 1 main', { timeout: 120_000 }, async () => {
  await fromPreview('21c077eb29816261d074849f988901e02f06fbba', async db => {
    const c = await seedInvoicing(db, 'Vérification fournisseur');
    const owner: Owner = (sql, args = []) => db.asUser(c.as('owner'), q => q(sql, args));
    const checker: Owner = (sql, args = []) => db.asUser(c.as('checker'), q => q(sql, args));
    const detail = (check: string) => checker('SELECT app.text_check_get($1) AS detail', [check]);
    await owner('SELECT app.company_set_legal_details($1)', [JSON.stringify({ city: 'Meknès' })]);
    const [legal] = await checker<{ id: string }>("SELECT id FROM app.waiting_checks() WHERE subject_type='company_legal' AND subject_id=$1", [c.co.companyId]);
    const legalBefore = await detail(legal!.id);
    expect(legalBefore).toMatchObject([{ detail: { companyLegal: { asked: { city: 'Meknès' }, current: { city: 'Meknès' } } } }]);
    const id = async (sql: string, args: unknown[]) => (await owner<{ id: string }>(sql, args))[0]!.id;
    const item = { item_id: c.cat.wood, unit_id: c.cat.piece, qty: 1 };
    const po = await id('SELECT app.create_purchase_order_once($1,$2,$3,NULL,NULL) AS id',
      [randomUUID(), c.p.supplier, JSON.stringify([{ ...item, unit_price_centimes: 10000, vat_rate_bp: 2000 }])]);
    await owner('SELECT app.send_purchase_order($1)', [po]);
    const [line] = await db.db.query<{ id: string }>('SELECT id FROM purchase_order_lines WHERE purchase_order_id=$1', [po]);
    const receipt = await id('SELECT app.draft_receipt($1,$2,NULL,NULL,$3,$4) AS id',
      [randomUUID(), c.p.supplier, JSON.stringify([{ ...item, po_line_id: line!.id }]), po]);
    await owner('SELECT app.post_receipt($1)', [receipt]);
    const header = { supplier_id: c.p.supplier, supplier_ref: 'BC-1', invoice_date: '2026-09-01' };
    const bill = await id("SELECT app.propose_supplier_bill_once($1,NULL,'invoice',$2,'[]',$3) AS id",
      [randomUUID(), JSON.stringify(header), po]);
    const pdf = randomUUID();
    await owner("SELECT app.register_file($1,'document','application/pdf',1000,repeat('a',64))", [pdf]);
    await owner('SELECT app.attach_supplier_invoice_file($1,$2)', [bill, pdf]);
    const request = (doc: string) => id('SELECT app.request_supplier_invoice_check($1) AS id', [doc]);
    await expect(request(bill)).rejects.toThrow('invalid_event');

    await migrate(db.db, MIGRATIONS_DIR);
    expect(await detail(legal!.id)).toEqual(legalBefore);
    await expect(request(bill)).rejects.toThrow('invalid_event');
    await owner('SELECT app.confirm_supplier_invoice($1)', [bill]);
    const credit = await id("SELECT app.propose_supplier_bill_once($1,NULL,'credit_note',$2,$3) AS id", [randomUUID(),
      JSON.stringify({ ...header, supplier_ref: 'AV-1', corrects_id: bill, total_centimes: 12000, vat_centimes: 2000 }),
      JSON.stringify([{ description: 'Avoir', line_total_centimes: 12000, vat_centimes: 2000, vat_rate_bp: 2000 }])]);
    const check = await request(credit);
    expect(await db.db.query("SELECT snapshot->>'credit_note_reason' AS reason FROM text_checks WHERE id=$1", [check]))
      .toEqual([{ reason: 'return' }]);
    expect(await detail(check))
      .toMatchObject([{ detail: { bill: { creditNoteReason: 'return', requestedCreditNoteReason: 'return' } } }]);
    expect(await migrate(db.db, MIGRATIONS_DIR)).toEqual([]);
  });
});

it('keeps an unallocated preview advance warning false after upgrade, a warned allocation and a record retry', { timeout: 120_000 }, async () => {
  await fromPreview('1d63d2566bdcd509c7ff204266b9f5deb05ef7b0', async db => {
    const c = await seedInvoicing(db, randomUUID());
    const owner = <T extends object>(sql: string, params: unknown[] = []) => db.asUser(c.as('owner'), q => q<T>(sql, params));
    const box = (await owner<{ id: string }>("SELECT app.create_cash_register('Caisse') AS id"))[0]!.id;
    await owner("SELECT app.post_cash_movement($1,'opening',100000,'2026-09-01')", [box]);
    const args = [randomUUID(), c.p.supplier, box];
    const payment = (await owner<{ id: string }>("SELECT app.record_supplier_payment_once($1,$2,'cash',100,'2026-09-01','{}',$3,'[]') AS id", args))[0]!.id;
    const bill = await previewBill(owner, c.p.supplier);
    const inline = randomUUID();
    const legacyAllocation = randomUUID();
    const legacyAdvance = randomUUID();
    // Equal transaction timestamps: only the inline allocation belongs to its record.
    const { oldPayment, inlineId } = await db.asUser(c.as('owner'), async q => {
      const [paid] = await q<{ id: string }>("SELECT app.record_supplier_payment_once($1,$2,'cash',100,'2026-09-01','{}',$3,$4::jsonb) AS id",
        [inline, c.p.supplier, box, JSON.stringify([{ document_id: bill, amount_centimes: 100 }])]);
      const [advance] = await q<{ id: string }>("SELECT app.record_supplier_payment_once($1,$2,'cash',100,'2026-09-01','{}',$3,'[]') AS id",
        [legacyAdvance, c.p.supplier, box]);
      await q("SELECT app.allocate_payment_once($1,'out',$2,$3,100,'{}')", [legacyAllocation, advance!.id, bill]);
      return { oldPayment: advance!.id, inlineId: paid!.id };
    });
    const [released] = await db.db.query<{ id: string }>('SELECT id FROM payment_allocations WHERE payment_id=$1', [inlineId]);
    await owner("SELECT app.release_allocation_once($1,'out',$2)", [randomUUID(), released!.id]);
    await migrate(db.db, MIGRATIONS_DIR);
    const allocation = randomUUID();
    await owner("SELECT app.allocate_payment_noted($1,'out',$2,$3,100,'{}')", [allocation, payment, bill]);
    const warning = async (event: string) => (await owner<{ art_193_warning: boolean }>('SELECT * FROM app.payment_write_warning($1)', [event]))[0]!.art_193_warning;
    expect(await warning(inline)).toBe(true);
    expect(await warning(legacyAllocation)).toBe(true);
    expect(await warning(legacyAdvance)).toBe(false);
    expect(await owner("SELECT app.record_supplier_payment_noted($1,$2,'cash',100,'2026-09-01','{}',$3,'[]') AS id",
      [legacyAdvance, c.p.supplier, box])).toEqual([{ id: oldPayment }]);
    expect(await warning(legacyAdvance)).toBe(false);
    expect(await warning(allocation)).toBe(true);
    expect(await warning(args[0]!)).toBe(false);
    expect(await owner("SELECT app.record_supplier_payment_noted($1,$2,'cash',100,'2026-09-01','{}',$3,'[]') AS id", args)).toEqual([{ id: payment }]);
    expect(await warning(args[0]!)).toBe(false);
  });
});

it('repairs warnings first cached on a preview retry after a later allocation or release', { timeout: 120_000 }, async () => {
  await fromPreview('27548d92bb728f5c08fc51108524d4c2d47db030', async db => {
    const c = await seedInvoicing(db, randomUUID());
    const owner: Owner = (sql, args = []) => db.asUser(c.as('owner'), q => q(sql, args));
    const box = (await owner<{ id: string }>("SELECT app.create_cash_register('Caisse') AS id"))[0]!.id;
    await owner("SELECT app.post_cash_movement($1,'opening',100000,'2026-09-01')", [box]);
    const doc = await previewBill(owner, c.p.supplier);
    const advance = randomUUID();
    const inline = randomUUID();
    const applied = randomUUID();
    const record = async (event: string, original: boolean, withBill: boolean) => {
      const op = original ? 'record_supplier_payment_once' : 'record_supplier_payment_noted';
      return (await owner<{ id: string }>(`SELECT app.${op}($1,$2,'cash',100,'2026-09-01','{}',$3,$4::jsonb) AS id`,
        [event, c.p.supplier, box, JSON.stringify(withBill ? [{ document_id: doc, amount_centimes: 100 }] : [])]))[0]!.id;
    };
    const warning = async (event: string) => (await owner<{ art_193_warning: boolean }>('SELECT * FROM app.payment_write_warning($1)', [event]))[0]!.art_193_warning;
    const paidAdvance = await record(advance, true, false);
    const paidInline = await record(inline, true, true);
    await owner("SELECT app.allocate_payment_noted($1,'out',$2,$3,100,'{}')", [applied, paidAdvance, doc]);
    const [allocation] = await db.db.query<{ id: string }>('SELECT id FROM payment_allocations WHERE payment_id=$1', [paidInline]);
    await owner("SELECT app.release_allocation_once($1,'out',$2)", [randomUUID(), allocation!.id]);
    await record(advance, false, false);
    await record(inline, false, true);
    expect([await warning(advance), await warning(inline)]).toEqual([true, false]);
    await migrate(db.db, MIGRATIONS_DIR);
    expect([await warning(advance), await warning(inline), await warning(applied)]).toEqual([false, true, true]);
    expect(await record(advance, false, false)).toBe(paidAdvance);
    expect(await record(inline, false, true)).toBe(paidInline);
    expect([await warning(advance), await warning(inline)]).toEqual([false, true]);
  });
});
