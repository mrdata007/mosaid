// 0075 (REVIEW STOP: money): a supplier bill made by hand without a file (Ali 2026-11-18).
//   - photo_path optional only on a hand-made bill (no AI proposal); "sans pièce" = no file
//   - the Checker must approve its exact content before it can be confirmed (check_required)
//   - the file can be attached later, once (even on a confirmed bill), never changed
//   - app.propose_supplier_bill_once: replay-safe proposal (same content -> same bill)
// Amounts: bill 120000 TTC with 20000 VAT (test values only).
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let c: InvoicingCo;
let other: InvoicingCo;

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Atelier S');
  other = await seedInvoicing(t, 'Atelier T');
});
afterAll(async () => {
  await t.db.close();
});

async function val<T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(who, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

const header = (ref: string, total = 120000) => ({
  supplier_id: c.p.supplier,
  supplier_ref: ref,
  invoice_date: '2025-05-02',
  due_date: '2025-06-01',
  total_centimes: total,
  vat_centimes: 20000,
});
const lines = (total = 120000) => [{ description: 'Sous-traitance', line_total_centimes: total, vat_centimes: 20000, vat_rate_bp: 2000 }];

const propose = (who: UserCtx, ev: string, file: string | null, h: object, l: object[], kind = 'invoice') =>
  val<string>(who, 'SELECT app.propose_supplier_bill_once($1, $2, $3::app.payable_kind, $4::jsonb, $5::jsonb)::text AS v', [
    ev,
    file,
    kind,
    JSON.stringify(h),
    JSON.stringify(l),
  ]);
const confirm = (id: string, who: UserCtx = c.as('achats')) => t.asUser(who, (q) => q('SELECT app.confirm_supplier_invoice($1)', [id]));
const requestCheck = (id: string, who: UserCtx = c.as('achats')) => val<string>(who, 'SELECT app.request_supplier_invoice_check($1)::text AS v', [id]);
const decide = (check: string, approve: boolean) => t.asUser(c.as('checker'), (q) => q('SELECT app.decide_text_check($1, $2)', [check, approve]));
const attach = (id: string, file: string | null, who: UserCtx = c.as('achats')) =>
  val<string>(who, 'SELECT app.attach_supplier_invoice_file($1, $2)::text AS v', [id, file]);
const bill = async (id: string) =>
  (await t.asAdmin((q) => q<{ status: string; photo: string | null; number: number | null }>('SELECT status::text, photo_path AS photo, number FROM supplier_invoices WHERE id = $1', [id])))[0]!;

async function file(co: InvoicingCo, kind = 'document'): Promise<string> {
  const id = randomUUID();
  await t.asUser(co.as('owner'), (q) =>
    q('SELECT app.register_file($1, $2, $3, 1000, $4)', [id, kind, 'image/jpeg', createHash('sha256').update(id).digest('hex')]),
  );
  return id;
}

describe('proposal without a file', () => {
  it('no file -> photo_path NULL; replay -> same bill; other content -> invalid_event; one row', async () => {
    const ev = randomUUID();
    const a = await propose(c.as('achats'), ev, null, header('M-1'), lines());
    expect(await propose(c.as('achats'), ev, null, header('M-1'), lines())).toBe(a);
    await expect(propose(c.as('achats'), ev, null, header('M-1', 120001), lines())).rejects.toThrow('invalid_event');
    expect(await bill(a)).toMatchObject({ status: 'proposed', photo: null, number: null });
    const n = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM supplier_invoices WHERE client_event_id = $1', [ev]));
    expect(n[0]!.n).toBe(1);
  });

  it("with a file: it must be a 'document' file of the company (catalog file, unknown id, another company's file -> not_found)", async () => {
    const f = await file(c);
    const a = await propose(c.as('achats'), randomUUID(), f, header('M-2'), lines());
    expect((await bill(a)).photo).toBe(`file:${f}`);
    await expect(propose(c.as('achats'), randomUUID(), await file(c, 'catalog'), header('M-3'), lines())).rejects.toThrow('not_found');
    await expect(propose(c.as('achats'), randomUUID(), randomUUID(), header('M-3'), lines())).rejects.toThrow('not_found');
    await expect(propose(c.as('achats'), randomUUID(), await file(other), header('M-3'), lines())).rejects.toThrow('not_found');
  });

  it('an AI-read bill still needs its file; opening kind refused; no purchases.draft -> forbidden_role', async () => {
    const ai = await val<string>(c.as('owner'), `SELECT app.log_ai_proposal('supplier_invoice', NULL, 'test-model', 1, 1, 0, '{}'::jsonb)::text AS v`);
    await expect(
      val<string>(c.as('achats'), `SELECT app.propose_supplier_invoice($1, NULL, $2, $3::jsonb, $4::jsonb)::text AS v`, [
        randomUUID(),
        ai,
        JSON.stringify(header('M-4')),
        JSON.stringify(lines()),
      ]),
    ).rejects.toThrow('invalid_event');
    await expect(propose(c.as('achats'), randomUUID(), null, header('M-4'), lines(), 'opening')).rejects.toThrow('invalid_event');
    await expect(propose(c.as('ventes'), randomUUID(), null, header('M-4'), lines())).rejects.toThrow('forbidden_role');
    // A bill made another way with this event id -> refused, not returned.
    const ev = randomUUID();
    await val<string>(c.as('achats'), `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb)::text AS v`, [
      ev,
      JSON.stringify(header('M-5')),
      JSON.stringify(lines()),
    ]);
    await expect(propose(c.as('achats'), ev, null, header('M-5'), lines())).rejects.toThrow('invalid_event');
  });

  it('the table CHECK: a row with an AI proposal and no file is refused even for the admin', async () => {
    const ai = await val<string>(c.as('owner'), `SELECT app.log_ai_proposal('supplier_invoice', NULL, 'test-model', 1, 1, 0, '{}'::jsonb)::text AS v`);
    await expect(
      t.asAdmin((q) =>
        q(`INSERT INTO supplier_invoices (company_id, kind, ai_proposal_id, proposed_by) VALUES ($1, 'invoice', $2, $3)`, [c.co.companyId, ai, c.co.userIds.owner]),
      ),
    ).rejects.toThrow(/check constraint/);
  });
});

describe('the Checker gate', () => {
  it('confirm without an approved check -> check_required; approved -> confirmed and numbered', async () => {
    const id = await propose(c.as('achats'), randomUUID(), null, header('G-1'), lines());
    await expect(confirm(id)).rejects.toThrow('check_required');
    const chk = await requestCheck(id);
    expect(await requestCheck(id)).toBe(chk);
    await expect(confirm(id)).rejects.toThrow('check_required');
    const waiting = await val<string[]>(c.as('checker'), `SELECT array_agg(subject_id::text) AS v FROM app.waiting_checks() WHERE subject_type = 'supplier_invoice'`);
    expect(waiting).toContain(id);
    await decide(chk, true);
    await confirm(id);
    expect(await bill(id)).toMatchObject({ status: 'confirmed', photo: null });
    expect((await bill(id)).number).toBeGreaterThan(0);
  });

  it('an edit after the approval needs a new check (the approval is for that exact content)', async () => {
    const id = await propose(c.as('achats'), randomUUID(), null, header('G-2'), lines());
    const chk1 = await requestCheck(id);
    await decide(chk1, true);
    await t.asUser(c.as('achats'), (q) =>
      q('SELECT app.update_supplier_invoice($1, $2::jsonb, $3::jsonb)', [id, JSON.stringify({ total_centimes: 110000 }), JSON.stringify(lines(110000))]),
    );
    await expect(confirm(id)).rejects.toThrow('check_required');
    const chk2 = await requestCheck(id);
    expect(chk2).not.toBe(chk1);
    await decide(chk2, true);
    await confirm(id);
    expect((await bill(id)).status).toBe('confirmed');
  });

  it('requires a fresh approval when the attachment arrives after the manual bill was approved', async () => {
    const id = await propose(c.as('achats'), randomUUID(), null, header('G-attached'), lines());
    const original = await requestCheck(id);
    await decide(original, true);
    await attach(id, await file(c));
    await expect(confirm(id)).rejects.toThrow('check_required');
    const attached = await requestCheck(id);
    expect(attached).not.toBe(original);
    await decide(attached, true);
    await confirm(id);
    expect((await bill(id)).status).toBe('confirmed');
  });

  it('back to the approved content -> the old approval counts again (same hash)', async () => {
    const id = await propose(c.as('achats'), randomUUID(), null, header('G-3'), lines());
    await decide(await requestCheck(id), true);
    const upd = (total: number) =>
      t.asUser(c.as('achats'), (q) =>
        q('SELECT app.update_supplier_invoice($1, $2::jsonb, $3::jsonb)', [id, JSON.stringify({ total_centimes: total }), JSON.stringify(lines(total))]),
      );
    await upd(100000);
    await upd(120000);
    await confirm(id);
  });

  it('rejected -> asking again for the same content -> already_decided; a bill with a file needs no check (invalid_event)', async () => {
    const id = await propose(c.as('achats'), randomUUID(), null, header('G-4'), lines());
    await decide(await requestCheck(id), false);
    await expect(requestCheck(id)).rejects.toThrow('already_decided');
    await expect(confirm(id)).rejects.toThrow('check_required');
    const withFile = await propose(c.as('achats'), randomUUID(), await file(c), header('G-5'), lines());
    await expect(requestCheck(withFile)).rejects.toThrow('invalid_event');
    await confirm(withFile);
  });

  // G10 (2026-11-30): no invoice date (or a future one) -> refused at "Demander la vérification" with the posting rule's
  // code, before any check is opened; with the date typed in, it goes to the Checker as before.
  it('no invoice date or a future one -> invalid_date at request, no check opened; posting refuses it as before', async () => {
    const id = await propose(c.as('achats'), randomUUID(), null, { ...header('G-nodate'), invoice_date: null }, lines());
    await expect(requestCheck(id)).rejects.toThrow('invalid_date');
    await expect(confirm(id)).rejects.toThrow(/invalid_date|check_required/);
    const checks = () => t.asAdmin((q) => q("SELECT id FROM text_checks WHERE subject_type = 'supplier_invoice' AND subject_id = $1", [id]));
    expect(await checks()).toEqual([]);
    const later = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
    await t.asUser(c.as('achats'), (q) => q('SELECT app.update_supplier_invoice($1, $2::jsonb, NULL)', [id, JSON.stringify({ invoice_date: later })]));
    await expect(requestCheck(id)).rejects.toThrow('invalid_date');
    expect(await checks()).toEqual([]);
    await t.asUser(c.as('achats'), (q) => q('SELECT app.update_supplier_invoice($1, $2::jsonb, NULL)', [id, JSON.stringify({ invoice_date: '2025-05-02' })]));
    await decide(await requestCheck(id), true);
    await confirm(id);
    expect((await bill(id)).status).toBe('confirmed');
  });

  it('roles and companies: magasin (purchases.draft only) cannot ask; another company -> not_found; a confirmed bill -> already_decided', async () => {
    const id = await propose(c.as('magasin'), randomUUID(), null, header('G-6'), lines());
    await expect(requestCheck(id, c.as('magasin'))).rejects.toThrow('forbidden_role');
    await expect(requestCheck(id, other.as('owner'))).rejects.toThrow('not_found');
    await decide(await requestCheck(id), true);
    await confirm(id);
    await expect(requestCheck(id)).rejects.toThrow('already_decided');
  });

  it('a manual bill retains Checker review after attachment, bound to the new content', async () => {
    const id = await propose(c.as('achats'), randomUUID(), null, header('G-7'), lines());
    const before = await requestCheck(id);
    await attach(id, await file(c));
    expect(await t.asAdmin((q) => q('SELECT status FROM text_checks WHERE id=$1', [before]))).toEqual([{ status: 'waiting' }]);
    await expect(confirm(id)).rejects.toThrow('check_required');
    const after = await requestCheck(id);
    expect(after).not.toBe(before);
    await decide(after, true);
    await confirm(id);
    expect((await bill(id)).status).toBe('confirmed');
  });


  it('the snapshot carries what the Checker approves: supplier, totals, and per line description / qty / unit price / VAT / total', async () => {
    const id = await propose(c.as('achats'), randomUUID(), null, header('G-8'), [
      { description: 'Tôle', qty: 3, line_total_centimes: 100000, vat_centimes: 16667, vat_rate_bp: 2000 },
      { description: 'Transport', line_total_centimes: 20000, vat_centimes: 3333, vat_rate_bp: 2000 },
    ]);
    const chk = await requestCheck(id);
    const snap = (await t.asAdmin((q) => q<{ s: Record<string, unknown> }>('SELECT snapshot AS s FROM text_checks WHERE id = $1', [chk])))[0]!.s;
    expect(snap).toMatchObject({
      supplier_name: 'Fournisseur 1',
      supplier_ref: 'G-8',
      total_centimes: 120000,
      vat_centimes: 20000,
      file_attached: false,
      lines: [
        { description: 'Tôle', qty: '3.000', unit_price_centimes: 33333, vat_centimes: 16667, vat_rate_bp: 2000, line_total_centimes: 100000 },
        { description: 'Transport', qty: null, unit_price_centimes: null, vat_centimes: 3333, vat_rate_bp: 2000, line_total_centimes: 20000 },
      ],
    });
    expect(typeof snap.hash).toBe('string');
  });

  it('check state: who asked, who decided, self_approved; nothing without purchases.view', async () => {
    const state = (who: UserCtx, id: string) =>
      t.asUser(who, (q) =>
        q<{ status: string; requested_by: string; decided_by: string | null; self_approved: boolean; matches_current: boolean }>(
          'SELECT status, requested_by::text, decided_by::text, self_approved, matches_current FROM app.supplier_invoice_check_state($1)',
          [id],
        ),
      );
    const a = await propose(c.as('achats'), randomUUID(), null, header('G-9'), lines());
    expect(await state(c.as('achats'), a)).toEqual([]);
    await decide(await requestCheck(a), true);
    expect(await state(c.as('achats'), a)).toEqual([
      { status: 'approved', requested_by: c.co.userIds.achats, decided_by: c.co.userIds.checker, self_approved: false, matches_current: true },
    ]);
    const b = await propose(c.as('owner'), randomUUID(), null, header('G-10'), lines());
    const chk = await requestCheck(b, c.as('owner'));
    await t.asUser(c.as('owner'), (q) => q('SELECT app.decide_text_check($1, true)', [chk]));
    expect((await state(c.as('achats'), b))[0]).toMatchObject({ requested_by: c.co.userIds.owner, decided_by: c.co.userIds.owner, self_approved: true });
    expect(await state(c.as('checker'), b)).toEqual([]);
  });
});

describe('attaching the file later', () => {
  let id = '';
  let f = '';

  beforeAll(async () => {
    id = await propose(c.as('achats'), randomUUID(), null, header('A-1'), lines());
    await decide(await requestCheck(id), true);
    await confirm(id);
    f = await file(c);
  });

  it('on a confirmed bill: set once; the same file again -> same id; another file -> already_decided', async () => {
    expect(await attach(id, f)).toBe(id);
    expect((await bill(id)).photo).toBe(`file:${f}`);
    expect(await attach(id, f)).toBe(id);
    await expect(attach(id, await file(c))).rejects.toThrow('already_decided');
  });

  it('the file never changes again, even for the admin; the other columns of a confirmed bill stay immutable', async () => {
    await expect(t.asAdmin((q) => q(`UPDATE supplier_invoices SET photo_path = 'file:x' WHERE id = $1`, [id]))).rejects.toThrow('immutable_row');
    await expect(t.asAdmin((q) => q(`UPDATE supplier_invoices SET photo_path = NULL WHERE id = $1`, [id]))).rejects.toThrow('immutable_row');
    await expect(t.asAdmin((q) => q(`UPDATE supplier_invoices SET supplier_ref = 'X' WHERE id = $1`, [id]))).rejects.toThrow('immutable_row');
  });

  it("a file already on another document -> file_in_use (attach and propose); nothing changes", async () => {
    const b = await propose(c.as('achats'), randomUUID(), null, header('A-3'), lines());
    await expect(attach(b, f)).rejects.toThrow('file_in_use');
    expect((await bill(b)).photo).toBeNull();
    await expect(propose(c.as('achats'), randomUUID(), f, header('A-4'), lines())).rejects.toThrow('file_in_use');
    // A file on a payment is in use too.
    const pf = await file(c);
    await t.asAdmin((q) =>
      q(
        `INSERT INTO payments (company_id, direction, number, year, supplier_id, method, amount_centimes, paid_on, status, status_changed_on, photo_path, created_by)
         VALUES ($1, 'out', 9999, 2025, $2, 'transfer', 100, '2025-01-01', 'cleared', '2025-01-01', $3, $4)`,
        [c.co.companyId, c.p.supplier, `file:${pf}`, c.co.userIds.owner],
      ),
    );
    await expect(attach(b, pf)).rejects.toThrow('file_in_use');
  });

  it('wrong file kind / unknown / other company -> not_found; rejected bill -> already_decided; roles and companies', async () => {
    const b = await propose(c.as('achats'), randomUUID(), null, header('A-2'), lines());
    await expect(attach(b, await file(c, 'catalog'))).rejects.toThrow('not_found');
    await expect(attach(b, randomUUID())).rejects.toThrow('not_found');
    await expect(attach(b, null)).rejects.toThrow('not_found');
    await expect(attach(b, await file(c), c.as('magasin'))).rejects.toThrow('forbidden_role');
    await expect(attach(b, await file(other), other.as('owner'))).rejects.toThrow('not_found');
    await t.asUser(c.as('achats'), (q) => q('SELECT app.reject_supplier_invoice($1)', [b]));
    await expect(attach(b, await file(c))).rejects.toThrow('already_decided');
    expect((await bill(b)).photo).toBeNull();
  });
});
