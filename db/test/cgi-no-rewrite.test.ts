import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { migrate } from '../src/migrate.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine } from './fixtures/invoicing.js';

const migration = '0328_locked_payment_settlement.sql';
const heaps = ['companies', 'customers', 'suppliers', 'invoices', 'supplier_invoices'];

it.skipIf(!process.env.TEST_DATABASE_URL)('keeps all five populated heaps in place when CGI classifies older documents', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cgi-no-rewrite-'));
  let database: TestDb | undefined;
  try {
    const copy = (file: string) => copyFileSync(join(MIGRATIONS_DIR, file), join(dir, file));
    readdirSync(MIGRATIONS_DIR)
      .filter((file) => /^\d{4}_.*\.sql$/.test(file) && (file < migration || file >= '0330')).forEach(copy);
    const t = database = await createTestDb(dir);
    const c = await seedInvoicing(t, 'Ancien dossier CGI test');
    const oldDate = '2025-05-12';
    const saleDraft = () => createInvoice(t, c.as('office'), c.p.customer, [serviceLine(100000)], oldDate);
    const invoice = await saleDraft();
    await approveInvoiceText(t, c, invoice);
    await postInvoice(t, c.as('office'), invoice);
    const draft = await saleDraft();
    const billDraft = async () => (await t.asUser(c.as('owner'), (q) => q<{ id: string }>(
      "SELECT app.propose_supplier_invoice($1,'old/fixture.jpg',NULL,$2::jsonb,$3::jsonb,'invoice') AS id",
      [randomUUID(), JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: randomUUID(),
        invoice_date: oldDate, total_centimes: 120000, vat_centimes: 20000 }),
      JSON.stringify([{ description: 'Ancien achat', line_total_centimes: 120000, vat_centimes: 20000, vat_rate_bp: 2000 }])],
    )))[0]!.id;
    const bill = await billDraft();
    await t.asUser(c.as('owner'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [bill]));
    const proposed = await billDraft();
    const filenodes = () => t.db.query<{ heap: string; node: number }>(
      "SELECT heap, pg_relation_filenode(('public.'||heap)::regclass)::int AS node FROM unnest($1::text[]) AS heap ORDER BY heap",
      [heaps]);
    const before = await filenodes();
    expect(before).toHaveLength(heaps.length);
    expect(before.every((r) => r.node > 0)).toBe(true);
    copy(migration);
    expect(await migrate(t.db, dir)).toEqual(['0328']);
    expect(await filenodes()).toEqual(before);

    expect(await t.db.query(
      `SELECT co.cgi_kind AS company, cu.cgi_kind AS customer, s.cgi_kind AS supplier,
              i.cgi_operation AS sale, b.cgi_operation AS purchase, i.status::text AS sale_status, b.status::text AS purchase_status,
              i.invoice_date::text AS sale_date, b.invoice_date::text AS purchase_date
         FROM companies co, customers cu, suppliers s, invoices i, supplier_invoices b
        WHERE co.id=$1 AND cu.id=$2 AND s.id=$3 AND i.id=$4 AND b.id=$5`, [c.co.companyId, c.p.customer, c.p.supplier, invoice, bill],
    )).toEqual([{ company: 'PRIVATE_ASSUJETTI', customer: 'PRIVATE_ASSUJETTI', supplier: 'PRIVATE_ASSUJETTI',
      sale: 'GOODS', purchase: 'GOODS', sale_status: 'posted', purchase_status: 'confirmed', sale_date: oldDate, purchase_date: oldDate }]);
    expect(await t.db.query(
      `SELECT c.relname AS heap,a.atttypid::regtype::text AS type,a.atthasmissing AS fast_default
         FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
        WHERE c.oid=ANY($1::regclass[]) AND a.attname IN ('cgi_kind','cgi_operation') ORDER BY c.relname`, [heaps],
    )).toEqual([...heaps].sort().map((heap) => ({ heap, type: 'text', fast_default: true })));

    for (const [heap, field, id] of [
      ['companies', 'cgi_kind', c.co.companyId], ['customers', 'cgi_kind', c.p.customer], ['suppliers', 'cgi_kind', c.p.supplier],
      ['invoices', 'cgi_operation', draft], ['supplier_invoices', 'cgi_operation', proposed],
    ] as const) {
      await expect(t.db.query(`UPDATE public.${heap} SET ${field}='INVALID' WHERE id=$1`, [id]))
        .rejects.toMatchObject({ code: '23514', constraint: `${heap}_${field}_check` });
    }
  } finally {
    try { await database?.db.close(); } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});
