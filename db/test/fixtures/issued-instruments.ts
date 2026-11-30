import { randomUUID } from 'node:crypto';
import type { TestDb } from '../../src/testing.js';
import type { InvoicingCo } from './invoicing.js';

export async function instrumentAccount(db: TestDb, c: Pick<InvoicingCo, 'co' | 'as'>) {
  // The book only needs a bank account reference. Use the same synthetic envelope as the bank tests.
  const key = randomUUID();
  await db.asAdmin((q) => q('INSERT INTO company_file_keys(id,company_id,wrapped_key) VALUES ($1,$2,$3)',
    [key, c.co.companyId, 'test:' + Buffer.alloc(60, 65).toString('base64')]));
  const id = randomUUID();
  await db.asUser(c.as('owner'), (q) => q(
    "SELECT app.bank_account_add_once($1,$2,'Compte essai','Banque essai',$3,$4,'6789',$5)",
    [randomUUID(), id, key, Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56, 70)]), 'f'.repeat(64)],
  ));
  return id;
}

export async function instrumentBill(
  db: TestDb, c: InvoicingCo, gross: number, vat: number, operation = 'GOODS', supplierRef: string = randomUUID(),
) {
  const header = { supplier_id: c.p.supplier, supplier_ref: supplierRef, invoice_date: '2026-09-01', total_centimes: gross, vat_centimes: vat };
  const line = { description: 'Prestation essai', line_total_centimes: gross, vat_centimes: vat, vat_rate_bp: 2000 };
  return db.asUser(c.as('owner'), async (q) => {
    const [bill] = await q<{ id: string }>(
      "SELECT app.propose_supplier_invoice($1,'test/f.jpg',NULL,$2::jsonb,$3::jsonb,'invoice') AS id",
      [randomUUID(), JSON.stringify(header), JSON.stringify([line])],
    );
    await q("SELECT app.set_cgi_operation('out',$1,$2)", [bill!.id, operation]);
    await q('SELECT app.confirm_supplier_invoice($1)', [bill!.id]);
    return bill!.id;
  });
}
