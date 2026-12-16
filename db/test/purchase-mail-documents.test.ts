import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

describe('1559 supplier document mail', () => {
  let t: TestDb;
  let C: InvoicingCo;
  let other: InvoicingCo;
  const addr = 'supplier@example.test';
  beforeAll(async () => {
    t = await createTestDb();
    C = await seedInvoicing(t, 'TEST Achat', { live: true });
    other = await seedInvoicing(t, 'TEST Autre', { live: true });
    await t.asAdmin((q) => q('UPDATE company_legal_details SET email = $2 WHERE company_id = $1', [C.co.companyId, 'buyer@example.test']));
  }, 180_000);
  afterAll(async () => { await t?.db.close(); });

  async function draft(empty = false) {
    const lines = empty ? [] : [{ item_id: C.cat.wood, unit_id: C.cat.piece, qty: 2, line_total_centimes: 12000, vat_centimes: 2000 }];
    const rows = await t.asUser(C.as('achats'), (q) => q<{ id: string }>(
      'SELECT app.create_purchase_order($1, $2::jsonb, NULL::date) AS id', [C.p.supplier, JSON.stringify(lines)]));
    return rows[0]!.id;
  }
  async function claim(id: string, event: string, dest = addr) {
    const rows = await t.asUser(C.as('owner'), (q) => q<{ v: { outboxId?: string; refusal?: string } }>(
      "SELECT app.purchase_send_claim('rfq', $1, $2, $3) AS v", [id, dest, event]));
    return rows[0]!.v;
  }
  const finish = (id: string, event: string, status: string, dest = addr) =>
    t.asUser(C.as('owner'), (q) => q("SELECT app.purchase_send_finish($1, 'rfq', $2, $3, $4, NULL, true)", [event, id, dest, status]));
  async function state(id: string) {
    const rows = await t.asAdmin((q) => q(`SELECT o.status::text, o.number, o.rfq_sent_at IS NOT NULL AS delivered, s.email,
        (SELECT count(*)::int FROM record_notes n WHERE n.company_id=o.company_id AND n.record_id=o.id AND n.kind='note') AS notes
      FROM purchase_orders o JOIN suppliers s ON s.company_id=o.company_id AND s.id=o.supplier_id WHERE o.id=$1`, [id]));
    return rows[0];
  }

  it('checks role, company, sendable state, content and recipient before claiming', async () => {
    const id = await draft();
    const prep = "SELECT app.purchase_send_prepare('rfq', $1)";
    await expect(t.asUser(C.as('magasin'), (q) => q(prep, [id]))).rejects.toThrow(/forbidden/);
    await expect(t.asUser(other.as('owner'), (q) => q(prep, [id]))).rejects.toThrow(/not_found/);
    await expect(t.asUser(C.as('owner'), (q) => q("SELECT app.purchase_send_prepare('purchase_order', $1)", [id]))).rejects.toThrow(/invalid_transition/);
    await expect(claim(id, randomUUID(), 'a@b.test,second@example.test')).rejects.toThrow(/invalid_input/);
    await expect(claim(await draft(true), randomUUID())).rejects.toThrow(/empty_document/);
    expect(await state(id)).toMatchObject({ status: 'draft', number: null, delivered: false, notes: 0 });
  });

  it('does not mark, save or log a failed or uncertain delivery, and protects the uncertain retry', async () => {
    for (const status of ['failed', 'unknown']) {
      const id = await draft();
      const event = randomUUID();
      expect(await claim(id, event)).toMatchObject({ outboxId: event });
      await finish(id, event, status);
      expect(await state(id)).toMatchObject({ delivered: false, email: null, notes: 0 });
      if (status === 'unknown') expect(await claim(id, randomUUID())).toEqual({ refusal: 'send_in_progress' });
    }
  });

  it('binds a single finish to its document, preserves numbering, owner outbox name and the existing address', async () => {
    const id = await draft();
    const event = randomUUID();
    const second = await draft();
    expect(await claim(id, event)).toMatchObject({ outboxId: event });
    expect(await claim(id, randomUUID())).toEqual({ refusal: 'send_in_progress' });
    await expect(finish(second, event, 'sent')).rejects.toThrow(/not_found/);
    await finish(id, event, 'sent');
    await expect(finish(id, event, 'sent')).rejects.toThrow(/not_found/);
    expect(await state(id)).toEqual({ status: 'draft', number: null, delivered: true, email: addr, notes: 1 });
    const [outbox] = await t.asUser(C.as('owner'), (q) => q('SELECT recipient_kind, recipient_name FROM app.mail_outbox_list(100) WHERE id=$1', [event]));
    expect(outbox).toMatchObject({ recipient_kind: 'supplier', recipient_name: expect.any(String) });
    await t.asAdmin((q) => q("UPDATE mail_outbox SET updated_at = now() - interval '1 hour' WHERE id=$1", [event]));
    expect(await claim(id, event)).toEqual({ refusal: 'send_in_progress' });
    const next = randomUUID();
    await claim(second, next, 'other@example.test');
    await finish(second, next, 'sent', 'other@example.test');
    expect(await state(second)).toMatchObject({ email: addr, delivered: true, notes: 1 });
  });

  it('shares the company mail cap', async () => {
    const id = await draft();
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.mail_settings_set('{"dailyCap":1}'::jsonb)`));
    await expect(claim(id, randomUUID())).rejects.toThrow(/quota_exceeded/);
  });
});
