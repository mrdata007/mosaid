import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { checksum, migrate } from '../src/migrate.js';
import { createTestDb, expectLedgerClean, ledgerOn, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine } from './fixtures/invoicing.js';

const migration = '0325_ras_receivable_routing.sql';
const repair = '0326_vat_filing_and_ras.sql';
const oldFilerChecksum = '20377ff810419ab7b5ea9b9c2bb90139c23708b84810de118c7fc42d43959a61';
const oldRepairChecksum = '4a08362f20abb4759546369669982403269cc47262252a483914a9966a400db0';
const previewChecksum = '064d1ce8655e3d72c9b6688a93688e739b8bb6905ace22089e2018481bb91266';

it.each(['0325 only', '0326 without recovery', '0326 recovery and 0329 already installed'] as const)(
  'repairs filed preview checkpoints and retains original RAS accounts (%s)', { timeout: 120_000 }, async (preview) => {
  const dir = mkdtempSync(join(tmpdir(), 'ras-checkpoint-'));
  let database: TestDb | undefined;
  try {
    const files = readdirSync(MIGRATIONS_DIR).filter((name) => /^\d{4}_.*\.sql$/.test(name));
    const copyMigration = (name: string) => copyFileSync(join(MIGRATIONS_DIR, name), join(dir, name));
    for (const name of files.filter((name) => name < migration || name >= '0400')) copyMigration(name);
    const settlement = files.filter((name) => name >= '0327' && name < '0330');
    const t = database = await createTestDb(dir);
    const c = await seedInvoicing(t, 'RAS preview');
    const company = c.co.companyId;
    const owner = c.as('owner');
    const office = c.as('office');
    const admin = c.as('admin');
    const val = async (who: UserCtx, sql: string, params: unknown[] = []): Promise<string> => {
      const [row] = await t.asUser(who, (q) => q<{ v: string }>(sql, params));
      return row!.v;
    };
    await t.db.query('UPDATE companies SET prices_include_vat=false WHERE id=$1', [company]);
    await t.db.query("UPDATE suppliers SET tax_id='12345678' WHERE id=$1", [c.p.supplier]);
    await t.asUser(owner, (q) => q("SELECT app.set_company_cost_basis('ht')"));
    await ledgerOn(t, company, '2025-01-01');

    const invoice = await createInvoice(t, office, c.p.customer, [serviceLine(100000, 'Installation')], '2025-01-02');
    await approveInvoiceText(t, c, invoice);
    await postInvoice(t, office, invoice, c.cat.warehouse);
    const bill = await val(c.as('achats'),
      "SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice')::text AS v",
      [randomUUID(), JSON.stringify({
        supplier_id: c.p.supplier, supplier_ref: 'CK-0325', invoice_date: '2025-01-02', total_centimes: 23000, vat_centimes: 3000,
      }), JSON.stringify([
        { description: 'R10', line_total_centimes: 11000, vat_centimes: 1000, vat_rate_bp: 1000 },
        { description: 'R20', line_total_centimes: 12000, vat_centimes: 2000, vat_rate_bp: 2000 },
      ])],
    );
    await val(c.as('achats'), 'SELECT app.confirm_supplier_invoice($1) AS v', [bill]);
    const pay = async (amount: number, date: string): Promise<string> => {
      const payment = await val(admin,
        "SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'transfer', $2, $3::date, '{}', NULL, '[]')::text AS v",
        [c.p.supplier, amount, date],
      );
      return val(admin, "SELECT app.allocate_payment_once($1,'out',$2,$3,$4)::text AS v", [randomUUID(), payment, bill, amount]);
    };
    const declare = (month: number, event = randomUUID()) =>
      val(owner, 'SELECT app.declare_vat_return_once($1,2025,$2)::text AS v', [event, month]);
    const withhold = (amount: number, date: string, ref: string) => val(office,
      'SELECT app.record_vat_withholding_once($1,$2,$3,$4::date,$5)::text AS v',
      [randomUUID(), invoice, amount, date, ref],
    );
    const chooseRas = (code: string) => t.asUser(owner, (q) => q(
      "SELECT app.save_ledger_rule('vat_withheld',NULL,NULL,NULL,(SELECT id FROM ledger_accounts WHERE company_id=app.current_company_id() AND code=$1))",
      [code],
    ));
    const filed = () => t.db.query<{ fingerprint: string }>(
      'SELECT to_jsonb(r)::text AS fingerprint FROM vat_returns r WHERE company_id=$1 ORDER BY period_end', [company],
    );
    const checkpoints = () => t.db.query<{ period: string; return_id: string; allocations: unknown }>(
      'SELECT period_end::text AS period, return_id, allocations FROM app.vat_deduction_checkpoints WHERE company_id=$1 ORDER BY period_end',
      [company],
    );
    const ras = (month: number) => t.db.query<{ code: string; credit: string }>(
      `SELECT a.code, l.credit_centimes::text AS credit FROM vat_returns r
       JOIN ledger_lines l ON l.company_id=r.company_id AND l.entry_id=r.entry_id
       JOIN ledger_accounts a ON a.company_id=l.company_id AND a.id=l.account_id
       WHERE r.company_id=$1 AND r.period_no=$2 AND l.label='TVA retenue à la source' ORDER BY a.code`, [company, month],
    );

    const januaryAllocation = await pay(9, '2025-01-03');
    const january = await declare(1);
    const [januaryCheckpoint] = await checkpoints();
    expect(januaryCheckpoint).toMatchObject({ period: '2025-01-31', return_id: january });
    // A certificate posted before rerouting retains 34581 even when settled under the preview.
    await withhold(330, '2025-02-02', 'RAS legacy');
    copyFileSync(join(MIGRATIONS_DIR, migration), join(dir, migration));
    expect(await migrate(t.db, dir)).toEqual(['0325']);
    // Reproduce the published preview's declaration omission on the otherwise
    // identical RAS schema. The schema_migrations row carries its exact checksum.
    const [previewDeclaration] = await t.db.query<{ definition: string }>(
      "SELECT pg_get_functiondef('app.declare_vat_return_once(uuid,integer,integer)'::regprocedure) AS definition",
    );
    const previewBody = previewDeclaration!.definition
      .replace('    v_checkpoint jsonb;\n', '')
      .replace(
        /    SELECT c\.o_fig, c\.o_ded, c\.o_checkpoint INTO v_fig, v_ded, v_checkpoint\n      FROM app\._ledger_vat_compute_filing\(v_company, p_year, p_period, v_kind, true\) c;/,
        '    SELECT c.o_fig, c.o_ded INTO v_fig, v_ded FROM app._ledger_vat_compute(v_company, p_year, p_period, v_kind) c;',
      )
      .replace(
        /    INSERT INTO app\.vat_deduction_checkpoints \(company_id, period_end, return_id, allocations\)\n    VALUES \(v_company, v_end, v_id, v_checkpoint\);\n/,
        '',
      );
    expect(previewBody).not.toContain('v_checkpoint');
    await t.db.exec(previewBody);
    await t.db.query("UPDATE schema_migrations SET checksum=$1 WHERE version='0325'", [previewChecksum]);
    await withhold(440, '2025-02-03', 'RAS new');
    const zeroAllocation = await pay(1, '2025-02-04');
    const febEvent = randomUUID();
    const february = await declare(2, febEvent);
    expect(await checkpoints()).toEqual([januaryCheckpoint]);
    expect(await ras(2)).toEqual([{ code: '34553', credit: '440' }, { code: '34581', credit: '330' }]);
    const history = await filed();
    // Subsequent choices belong to the accountant, including an explicit legacy default.
    await chooseRas('34581');
    const filer = () => t.db.query(
      "SELECT pg_get_functiondef('app.declare_vat_return_once(uuid,integer,integer)'::regprocedure) AS definition",
    );
    let settlementFiler: Awaited<ReturnType<typeof filer>> | undefined;
    if (preview !== '0325 only') {
      const oldChecksum = preview === '0326 without recovery' ? oldFilerChecksum : oldRepairChecksum;
      if (preview === '0326 without recovery') {
        await t.db.exec(previewDeclaration!.definition);
        expect(await checkpoints()).toEqual([januaryCheckpoint]);
      } else {
        // Reproduce the old 0326 bootstrap's reset of already recognized allocations.
        const repairSql = readFileSync(join(MIGRATIONS_DIR, repair), 'utf8');
        const oldBootstrap = repairSql.slice(repairSql.indexOf('WITH latest AS MATERIALIZED'))
          .replace('coalesce(s.first_end, s.period_end) AS first_end', 's.period_end AS first_end');
        await t.db.exec(oldBootstrap);
        const before = await checkpoints();
        expect(before[1]).toMatchObject({
          period: '2025-02-28',
          allocations: expect.arrayContaining([
            expect.objectContaining({ aid: januaryAllocation, first_end: '2025-02-28' }),
          ]),
        });
      }
      await t.db.query("INSERT INTO schema_migrations (version, name, checksum) VALUES ('0326', 'vat_filing_and_ras', $1)", [oldChecksum]);
      // The already installed 0325 preview must match its file while 0329 installs.
      await t.db.query("UPDATE schema_migrations SET checksum=$1 WHERE version='0325'", [
        checksum(readFileSync(join(dir, migration), 'utf8')),
      ]);
      for (const name of settlement) copyMigration(name);
      expect(await migrate(t.db, dir)).toEqual(['0327', '0328', '0329']);
      await t.db.query("UPDATE schema_migrations SET checksum=$1 WHERE version='0325'", [previewChecksum]);
      settlementFiler = await filer();
    } else {
      for (const name of settlement) copyMigration(name);
    }
    copyMigration(repair);
    expect(await migrate(t.db, dir)).toEqual(preview === '0325 only' ? ['0325', '0326', '0327', '0328', '0329'] : ['0325', '0326']);
    if (settlementFiler) expect(await filer()).toEqual(settlementFiler);
    expect(await migrate(t.db, dir)).toEqual([]);
    expect(await t.db.query("SELECT version, checksum FROM schema_migrations WHERE version IN ('0325', '0326') ORDER BY version"))
      .toEqual([
        { version: '0325', checksum: checksum(readFileSync(join(dir, migration), 'utf8')) },
        { version: '0326', checksum: checksum(readFileSync(join(dir, repair), 'utf8')) },
      ]);
    expect(await filed()).toEqual(history);
    expect(await declare(2, febEvent)).toBe(february);
    expect(await val(owner, 'SELECT app.ras_vat_receivable_code() AS v')).toBe('34581');
    const repaired = await checkpoints();
    expect(repaired[0]).toEqual(januaryCheckpoint);
    expect(repaired[1]).toMatchObject({ period: '2025-02-28', return_id: february });
    const shares = repaired[1]!.allocations as { aid: string; first_end: string; rate: number; base: number; vat: number; lost: number }[];
    expect(shares.filter((share) => share.aid === januaryAllocation).map(({ first_end }) => first_end)).toEqual(['2025-01-31', '2025-01-31']);
    expect(shares.filter((share) => share.aid === zeroAllocation).map(({ first_end, rate, vat, lost }) => ({ first_end, rate, vat, lost }))).toEqual([
      { first_end: '2025-02-28', rate: 1000, vat: 0, lost: 0 },
      { first_end: '2025-02-28', rate: 2000, vat: 0, lost: 0 },
    ]);

    copyMigration('0331_vat_posted_account_history.sql');
    expect(await migrate(t.db, dir)).toEqual(['0331']);
    expect(await filed()).toEqual(history);

    await withhold(220, '2025-03-02', 'RAS back to legacy');
    await chooseRas('34553');
    await withhold(110, '2025-03-03', 'RAS new again');
    const march = await declare(3);
    expect(await ras(3)).toEqual([{ code: '34553', credit: '110' }, { code: '34581', credit: '220' }]);
    const marchDeductions = await t.db.query('SELECT deductions FROM vat_returns WHERE id=$1', [march]);
    expect(marchDeductions).toEqual([{ deductions: [] }]);
    expect((await filed()).slice(0, 2)).toEqual(history);
    const afterMarch = await checkpoints();
    expect(afterMarch.slice(0, 2)).toEqual(repaired);
    expect(afterMarch[2]).toMatchObject({ period: '2025-03-31', return_id: march });
    expect(afterMarch[2]!.allocations).toHaveLength(shares.length);
    expect(afterMarch[2]!.allocations).toEqual(expect.arrayContaining(shares));
    await expectLedgerClean(t, owner);
  } finally {
    await database?.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
