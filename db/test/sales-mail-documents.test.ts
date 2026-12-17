import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, MIGRATIONS_DIR, type TestDb } from '../src/testing.js';
import { seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

describe('sales mail reservations for non-fiscal documents', () => {
  let db: TestDb;
  let c: InvoicingCo;
  let other: InvoicingCo;
  beforeAll(async () => {
    db = await createTestDb();
    c = await seedInvoicing(db, 'TEST Sales pro forma', { live: true });
    other = await seedInvoicing(db, 'TEST Other recipient');
    await db.asAdmin(q => q("UPDATE company_legal_details SET email = 'sender@example.test' WHERE company_id = $1", [c.co.companyId]));
  }, 180_000);
  afterAll(async () => { await db?.db.close(); });

  const run = async <T = string>(sql: string, params: unknown[], company = c) =>
    (await db.asUser(company.as('office'), q => q<{ v: T }>(sql, params)))[0]!.v;
  const quote = () => run('SELECT app.create_quote($1, $2::jsonb) AS v', [c.p.customer, JSON.stringify([serviceLine(12340)])]);
  const prepare = (kind: string, id: string, company = c) =>
    run<{ status: string; lastSentAt: string | null }>('SELECT app.sales_send_prepare($1, $2) AS v', [kind, id], company);
  const claim = (kind: string, id: string) =>
    run<{ outboxId: string; refusal?: string }>("SELECT app.sales_send_claim($1, $2, 'client@example.test') AS v", [kind, id]);
  const finish = (kind: string, id: string, key: string, status = 'sent') =>
    run("SELECT app.sales_send_finish($1, $2, $3, 'client@example.test', $4, NULL, false) AS v", [key, kind, id, status]);
  const accounting = () => db.asAdmin(q => q(
    `SELECT (SELECT count(*) FROM invoices WHERE company_id = $1) AS invoices,
            (SELECT count(*) FROM ledger_entries WHERE company_id = $1) AS entries,
            (SELECT count(*) FROM vat_returns WHERE company_id = $1) AS returns,
            (SELECT jsonb_object_agg(doc_type || year::text, last_number) FROM document_counters WHERE company_id = $1) AS counters`,
    [c.co.companyId],
  ));

  it('leaves draft, fiscal numbering, VAT and journal untouched and logs on the source only once', async () => {
    const id = await quote();
    const before = await accounting();
    expect(await prepare('quote_proforma', id)).toMatchObject({ status: 'draft', lastSentAt: null });
    const { outboxId } = await claim('quote_proforma', id);
    expect(await claim('quote_proforma', id)).toMatchObject({ refusal: 'send_in_progress' });
    await expect(finish('quote', id, outboxId)).rejects.toThrow(/not_found/);
    await finish('quote_proforma', id, outboxId);
    await expect(finish('quote_proforma', id, outboxId)).rejects.toThrow(/not_found/);
    expect(await prepare('quote', id)).toMatchObject({ status: 'draft', lastSentAt: null });
    expect((await prepare('quote_proforma', id)).lastSentAt).toBeTruthy();
    expect(await accounting()).toEqual(before);
    expect(await db.asAdmin(q => q("SELECT 1 FROM record_notes WHERE record_type = 'quote' AND record_id = $1 AND client_event_id = $2", [id, outboxId]))).toHaveLength(1);
  });

  it('keeps order and pro forma claims distinct, retries a known failure and preserves all fiscal state', async () => {
    const source = await quote();
    const id = await run('SELECT app.confirm_quote($1) AS v', [source]);
    expect((await prepare('quote_proforma', source)).status).toBe('accepted');
    const before = await accounting();
    const attempt = await claim('order_proforma', id);
    await finish('order_proforma', id, attempt.outboxId, 'failed');
    for (const kind of ['order_proforma', 'order']) {
      const { outboxId } = await claim(kind, id);
      await finish(kind, id, outboxId);
      expect(await claim(kind, id)).toMatchObject({ refusal: 'send_in_progress' });
    }
    expect(await accounting()).toEqual(before);
    expect(await db.asAdmin(q => q("SELECT 1 FROM record_notes WHERE record_type = 'sales_order' AND record_id = $1", [id]))).toHaveLength(2);
  });

  it('retains an uncertain pro forma through raw replay and allows an immediate retry only after a known failure', async () => {
    const id = await quote();
    const { outboxId } = await claim('quote_proforma', id);
    await finish('quote_proforma', id, outboxId, 'unknown');
    const sql = await readFile(join(MIGRATIONS_DIR, '1565_sales_order_proforma_mail.sql'), 'utf8');
    await db.db.exec(sql);
    await db.db.exec(sql);
    expect(await claim('quote_proforma', id)).toMatchObject({ refusal: 'send_in_progress' });
    const unrelated = await claim('quote', id);
    expect(unrelated.outboxId).toBeTruthy();
    await finish('quote', id, unrelated.outboxId, 'failed');
    const retry = await claim('quote', id);
    expect(retry.outboxId).toBeTruthy();
    expect(retry.outboxId).not.toBe(unrelated.outboxId);
    await finish('quote', id, retry.outboxId, 'sent');
    expect(await db.asAdmin(q => q(
      "SELECT status FROM public.mail_outbox WHERE company_id=$1 AND id=$2", [c.co.companyId, outboxId],
    ))).toEqual([{ status: 'unknown' }]);
    await db.asAdmin(q => q(
      "UPDATE public.mail_outbox SET updated_at = now() - interval '4 minutes' WHERE company_id=$1 AND id=$2",
      [c.co.companyId, outboxId],
    ));
    const afterHold = await claim('quote_proforma', id);
    expect(afterHold.outboxId).toBeTruthy();
    await finish('quote_proforma', id, afterHold.outboxId, 'sent');
  });

  it('rejects foreign, cancelled, mismatched and unprivileged sources before any claim', async () => {
    const source = await quote();
    const order = await run('SELECT app.confirm_quote($1) AS v', [source]);
    await expect(prepare('quote_proforma', source, other)).rejects.toThrow(/not_found/);
    await expect(prepare('quote_proforma', order)).rejects.toThrow(/not_found/);
    await expect(db.asUser(c.as('worker'), q => q("SELECT app.sales_send_prepare('order', $1)", [order]))).rejects.toThrow(/forbidden_role/);
    await expect(db.asUser(c.as('office'), q => q("SELECT * FROM app._sales_send_doc('order', $1)", [order]))).rejects.toThrow(/permission denied/);
    await run('SELECT app.cancel_sales_order($1) AS v', [order]);
    for (const kind of ['order', 'order_proforma']) {
      await expect(prepare(kind, order, other)).rejects.toThrow(/not_found/);
      await expect(claim(kind, order)).rejects.toThrow(/invalid_transition/);
    }
    const draft = await quote();
    await run('SELECT app.cancel_quote($1, true) AS v', [draft]);
    await expect(claim('quote_proforma', draft)).rejects.toThrow(/invalid_transition/);
  });
});
