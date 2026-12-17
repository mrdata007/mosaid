import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createTestDb, MIGRATIONS_DIR } from '../src/testing.js';
import { seedInvoicing } from './fixtures/invoicing.js';

it('replays the raw 1566 SQL on an already migrated database without the migration runner', async () => {
  const test = await createTestDb();
  try {
    const sql = await readFile(join(MIGRATIONS_DIR, '1566_purchase_document_mail.sql'), 'utf8');
    const schema = () => test.db.query(`SELECT c.relname, c.relkind, c.relowner, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace ORDER BY c.relname`);
    const c = await seedInvoicing(test, 'TEST replay RFQ', { live: true });
    await test.asAdmin(async q => {
      await q("UPDATE company_legal_details SET email='sender@example.test' WHERE company_id=$1", [c.co.companyId]);
      await q("UPDATE suppliers SET email='supplier@example.test' WHERE company_id=$1 AND id=$2", [c.co.companyId, c.p.supplier]);
    });
    const lines = [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 2, line_total_centimes: 12000, vat_centimes: 2000 }];
    const [order] = await test.asUser(c.as('achats'), q => q<{ id: string }>(
      'SELECT app.create_purchase_order($1, $2::jsonb, NULL::date) AS id', [c.p.supplier, JSON.stringify(lines)],
    ));
    const event = randomUUID();
    const claim = () => test.asUser(c.as('owner'), q => q<{ result: { outboxId?: string; refusal?: string } }>(
      "SELECT app.purchase_send_claim('rfq', $1, 'supplier@example.test', $2) AS result", [order!.id, event],
    ));
    expect((await claim())[0]!.result.outboxId).toBe(event);
    const before = await schema();
    await test.db.exec(sql);
    await test.db.exec(sql);
    expect(await schema()).toEqual(before);
    expect((await claim())[0]!.result.refusal).toBe('send_in_progress');
    expect(await test.asAdmin(q => q(`SELECT s.email, m.status FROM suppliers s
      JOIN mail_outbox m ON m.company_id = s.company_id AND m.recipient_id = s.id
      WHERE s.company_id=$1 AND s.id=$2 AND m.id=$3`, [c.co.companyId, c.p.supplier, event])))
      .toEqual([{ email: 'supplier@example.test', status: 'sending' }]);
  } finally {
    await test.db.close();
  }
}, 600_000);
