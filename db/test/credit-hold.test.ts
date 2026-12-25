// 0186 (REVIEW STOP money): the manual credit hold. On hold: confirming (every new sales order) and delivering
// (posting a BL) are refused with credit_hold; quotes, invoicing what was delivered, payments stay allowed.
// Only credit.manage (finance, admin, owner) puts on / lifts, with a reason; a rep cannot. Test values only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let c: InvoicingCo;
let other: InvoicingCo;
let K = '';
let FREE = '';

async function val<T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(who, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
const owner = () => c.as('owner');
let iceSeq = 500;
async function newCustomer(name: string, co: InvoicingCo = c): Promise<string> {
  const ice = String(++iceSeq).padStart(15, '0');
  return t.asAdmin(async (q) => {
    const id = (
      await q<{ id: string }>(
        `INSERT INTO customers (company_id, name, photo_path, legal_name, ice, city, address, payment_terms_days, legal_rev, created_by)
         VALUES ($1, $2, 'test/partner.jpg', $3, $4, 'Casablanca', '3 rue Test', 30, 1, $5) RETURNING id::text AS id`,
        [co.co.companyId, name, `${name} SARL`, ice, co.co.userIds.owner],
      )
    )[0]!.id;
    await q(
      `INSERT INTO text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, status, requested_by, decided_by, decided_at)
       VALUES ($1, 'customer', $2, 1, '{}'::jsonb, 'approved', $3, $4, now())`,
      [co.co.companyId, id, co.co.userIds.owner, co.co.userIds.checker],
    );
    return id;
  });
}
const chairLine = (qty: number) => ({ item_id: c.chair, qty, unit_price_centimes: 120000, vat_rate_bp: 2000 });
async function order(cu: string): Promise<{ id: string; line: string }> {
  const id = await val<string>(owner(), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [cu, JSON.stringify([chairLine(4)])]);
  const line = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1', [id]));
  return { id, line: line[0]!.id };
}
const draftNote = (cu: string, o: { id: string; line: string }, qty: number) =>
  val<string>(c.as('ventes'), 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
    cu,
    JSON.stringify([{ item_id: c.chair, qty, sales_order_line_id: o.line }]),
    o.id,
    c.cat.warehouse,
  ]);
const post = (dn: string) => t.asUser(c.as('ventes'), (q) => q('SELECT app.post_delivery_note($1)', [dn]));
const setHold = (cu: string, on: boolean, reason: string | null, who: UserCtx = c.as('finance')) =>
  val<string>(who, 'SELECT app.set_customer_credit_hold($1, $2, $3)::text AS v', [cu, on, reason]);
type Hold = { on_hold: boolean; reason: string | null; since: string | null; by_name: string | null };
const readHold = (cu: string, who: UserCtx = owner()) =>
  t.asUser(who, (q) => q<Hold>('SELECT on_hold, reason, since, by_name FROM app.customer_credit_hold($1)', [cu])).then((r) => r[0]!);
const quote = (cu: string, who: UserCtx = owner()) =>
  val<string>(who, 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [cu, JSON.stringify([chairLine(2)])]);

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Grossiste Blocage');
  other = await seedInvoicing(t, 'Grossiste Voisin Blocage');
  await t.asUser(owner(), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 50, 1900000, 'test', NULL)`, [c.chair, c.cat.warehouse]));
  K = await newCustomer('Client Bloqué');
  FREE = await newCustomer('Client Libre');
}, 120_000);
afterAll(async () => {
  await t.db.close();
});

describe('0186 credit hold', () => {
  let before: { id: string; line: string };
  let dnBefore = '';
  let dnDraft = '';

  it('off by default; finance puts the customer on hold with a reason; the read shows reason, since, who', async () => {
    expect((await readHold(K)).on_hold).toBe(false);
    // an order and a posted BL made before the hold; a draft BL waiting
    before = await order(K);
    dnBefore = await draftNote(K, before, 2);
    await post(dnBefore);
    dnDraft = await draftNote(K, before, 1);
    expect(await setHold(K, true, 'Chèque impayé CH-0042')).toBe(K);
    const h = await readHold(K);
    expect(h.on_hold).toBe(true);
    expect(h.reason).toBe('Chèque impayé CH-0042');
    expect(h.since).toMatch(/^\d{4}-\d{2}-\d{2}/);
    expect(h.by_name).toBeTruthy();
  });

  it('confirming is refused: a direct order and a quote confirm both raise credit_hold', async () => {
    await expect(order(K)).rejects.toThrow(/credit_hold/);
    const q = await quote(K); // quotes stay allowed
    await expect(val<string>(owner(), 'SELECT app.confirm_quote($1)::text AS v', [q])).rejects.toThrow(/credit_hold/);
    // another customer is not touched
    await expect(order(FREE)).resolves.toBeTruthy();
  });

  it('delivering is refused: posting the draft BL raises credit_hold; a new draft can still be made and cancelled', async () => {
    await expect(post(dnDraft)).rejects.toThrow(/credit_hold/);
    const st = await t.asAdmin((q) => q<{ status: string }>('SELECT status::text FROM delivery_notes WHERE id = $1', [dnDraft]));
    expect(st[0]!.status).toBe('draft');
    await t.asUser(c.as('ventes'), (q) => q('SELECT app.cancel_delivery_note_once(NULL, $1, $2)', [dnDraft, 'Client bloqué']));
  });

  it('invoicing what was already delivered stays allowed', async () => {
    const inv = await val<string>(c.as('ventes'), 'SELECT app.create_invoice_from_delivery_notes($1::uuid[])::text AS v', [[dnBefore]]);
    expect(inv).toBeTruthy();
  });

  it('a reason is required, on and off', async () => {
    await expect(setHold(K, false, null)).rejects.toThrow(/invalid_event/);
    await expect(setHold(K, false, '   ')).rejects.toThrow(/invalid_event/);
    await expect(setHold(K, true, 'x'.repeat(501))).rejects.toThrow(/invalid_event/);
  });

  it('a rep cannot put on or lift a hold; ventes (no credit.manage) neither', async () => {
    await expect(setHold(K, false, 'Le rep essaie', c.as('rep'))).rejects.toThrow(/forbidden_role/);
    await expect(setHold(K, false, 'Ventes essaie', c.as('ventes'))).rejects.toThrow(/forbidden_role/);
    expect((await readHold(K)).on_hold).toBe(true);
  });

  it('another company: cannot set, cannot read (not_found), and its own documents are not blocked', async () => {
    await expect(setHold(K, false, 'Voisin', other.as('finance'))).rejects.toThrow(/not_found/);
    await expect(readHold(K, other.as('owner'))).rejects.toThrow(/not_found/);
    expect((await readHold(K)).on_hold).toBe(true);
  });

  it('the change is audited with its reason', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ n: number }>(
        `SELECT count(*)::int AS n FROM audit_log
          WHERE table_name = 'customers' AND row_id = $1 AND new_row ->> 'credit_hold_reason' = 'Chèque impayé CH-0042'`,
        [K],
      ),
    );
    expect(rows[0]!.n).toBeGreaterThanOrEqual(1);
  });

  it('the owner lifts the hold with a reason; confirming and delivering work again; the read hides the old reason', async () => {
    await setHold(K, false, 'Chèque remplacé, payé', owner());
    const h = await readHold(K);
    expect(h).toEqual({ on_hold: false, reason: null, since: null, by_name: null });
    const o = await order(K);
    await post(await draftNote(K, o, 1));
  });

  it('replay-safe: same event + same content -> nothing re-run; other content -> invalid_event', async () => {
    const ev = randomUUID();
    const once = (on: boolean, reason: string) =>
      val<string>(c.as('finance'), 'SELECT app.set_customer_credit_hold_once($1, $2, $3, $4)::text AS v', [ev, K, on, reason]);
    expect(await once(true, 'LCN rejetée')).toBe(K);
    await setHold(K, false, 'Levée entre-temps');
    expect(await once(true, 'LCN rejetée')).toBe(K); // replay: not re-run, stays lifted
    expect((await readHold(K)).on_hold).toBe(false);
    await expect(once(true, 'Autre motif')).rejects.toThrow(/invalid_event/);
  });

  it('the rep reads the hold of his own customer only; no direct write to the column', async () => {
    await setHold(K, true, 'Retard 90 jours');
    await t.asUser(owner(), (q) => q('SELECT app.set_customer_salesperson($1, $2)', [K, c.as('rep').userId]));
    expect((await readHold(K, c.as('rep'))).on_hold).toBe(true);
    await expect(readHold(FREE, c.as('rep'))).rejects.toThrow(/forbidden_role/);
    await expect(t.asUser(owner(), (q) => q('UPDATE customers SET credit_hold = false WHERE id = $1', [K]))).rejects.toThrow();
  });

  it('on hold again with a new reason: the reason is updated (QA 2026-11-20); same reason -> no new audit row', async () => {
    await setHold(K, true, 'Deuxième chèque impayé');
    expect((await readHold(K)).reason).toBe('Deuxième chèque impayé');
    const n = () =>
      t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'customers' AND row_id = $1`, [K])).then((r) => r[0]!.n);
    const before = await n();
    await setHold(K, true, 'Deuxième chèque impayé');
    expect(await n()).toBe(before);
  });

  it('Ali 2026-11-20: a rep sees the hold of his own customers only (rep_credit_holds), never another rep, cannot set or lift', async () => {
    const b = await t.asAdmin(async (q) => {
      const u = (await q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Rep B Blocage') RETURNING id::text AS id`))[0]!.id;
      await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [c.co.companyId, u, c.co.roleIds.rep]);
      return u;
    });
    const repA = c.as('rep');
    const repB: UserCtx = { userId: b, companyId: c.co.companyId };
    const KB = await newCustomer('Client du rep B bloqué');
    await t.asUser(owner(), (q) => q('SELECT app.set_customer_salesperson($1, $2)', [KB, b]));
    await setHold(KB, true, 'Effet LCN rejeté');
    // K (rep A's, on hold since the test above) and KB (rep B's, on hold)
    const holds = (who: UserCtx) =>
      t.asUser(who, (q) => q<{ customer_id: string; reason: string; since: string }>('SELECT customer_id::text, reason, since FROM app.rep_credit_holds()'));
    const a = await holds(repA);
    expect(a.map((r) => r.customer_id)).toEqual([K]);
    expect(a[0]!.reason).toBe('Deuxième chèque impayé');
    expect(a[0]!.since).toBeTruthy();
    expect((await holds(repB)).map((r) => [r.customer_id, r.reason])).toEqual([[KB, 'Effet LCN rejeté']]);
    // the single read: own yes, other rep's no
    await expect(readHold(KB, repA)).rejects.toThrow(/forbidden_role/);
    expect((await readHold(KB, repB)).on_hold).toBe(true);
    // cannot set or lift, own customer or not
    await expect(setHold(K, false, 'Le rep lève', repA)).rejects.toThrow(/forbidden_role/);
    await expect(setHold(KB, false, 'Le rep lève', repB)).rejects.toThrow(/forbidden_role/);
    await expect(setHold(FREE, true, 'Le rep bloque', repA)).rejects.toThrow(/forbidden_role/);
    // a role without sales.own cannot call the rep list; another company sees nothing of ours
    await expect(holds(c.as('worker'))).rejects.toThrow(/forbidden_role/);
    expect(await holds(other.as('rep'))).toEqual([]);
  });
});
