// 0049: the relaxed quotes check (a cancelled quote may have no number; draft <-> no number still
// holds for every other status) and app.confirm_quote / app.cancel_quote at the database level.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { openPg } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
let L: InvoicingCo;
const LINES = JSON.stringify([{ description: 'Pose', qty: 2, unit_price_centimes: 10000, vat_rate_bp: 2000 }]);

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier Q');
});
afterAll(async () => {
  await t.db.close();
});

const draft = async () =>
  (await t.asUser(L.as('owner'), (q) => q<{ id: string }>('SELECT app.create_quote($1, $2::jsonb)::text AS id', [L.p.customer, LINES])))[0]!.id;
const fails = async (sql: string, params: unknown[]): Promise<string> => {
  try {
    await t.asAdmin((q) => q(sql, params));
    return 'ok';
  } catch (e) {
    return (e as { message: string }).message;
  }
};

describe('0049 quotes check', () => {
  it('cancelled without a number is allowed; a draft with a number or a sent quote without one still is not', async () => {
    const q = await draft();
    await t.asUser(L.as('owner'), (x) => x('SELECT app.cancel_quote($1)', [q]));
    const row = await t.asAdmin((x) => x<{ s: string; n: number | null }>('SELECT status::text AS s, number AS n FROM quotes WHERE id = $1', [q]));
    expect(row[0]).toEqual({ s: 'cancelled', n: null });
    const d = await draft();
    expect(await fails(`UPDATE quotes SET status = 'sent' WHERE id = $1`, [d])).toMatch(/quotes_status_number_check/);
    expect(await fails(`UPDATE quotes SET number = 999, year = 2026, quote_date = '2026-01-01' WHERE id = $1`, [d])).toMatch(/quotes_status_number_check/);
  });

  it('confirm_quote on a draft gives an order whose totals equal the quote; cancel_quote needs sales.manage', async () => {
    const q = await draft();
    const order = (await t.asUser(L.as('ventes'), (x) => x<{ id: string }>('SELECT app.confirm_quote($1)::text AS id', [q])))[0]!.id;
    const both = await t.asAdmin((x) =>
      x<{ a: string; b: string }>(
        'SELECT (SELECT ttc_centimes::text FROM quotes WHERE id = $1) AS a, (SELECT ttc_centimes::text FROM sales_orders WHERE id = $2) AS b',
        [q, order],
      ),
    );
    expect(both[0]!.a).toBe(both[0]!.b);
    const d = await draft();
    await expect(t.asUser(L.as('worker'), (x) => x('SELECT app.cancel_quote($1)', [d]))).rejects.toThrow(/forbidden_role/);
  });
});

describe('copy price basis', () => {
  it('replays both draft removal migrations and keeps the checked writes callable', async () => {
    for (const file of ['1511_quote_draft_removal', '1512_purchase_draft_removal']) {
      await t.db.exec(readFileSync(new URL('../migrations/' + file + '.sql', import.meta.url), 'utf8'));
    }
    const roles = await t.asAdmin(q => q(`SELECT has_function_privilege('app_user', sig, 'EXECUTE') AS granted
      FROM unnest(ARRAY['app.cancel_quote(uuid,boolean)', 'app.cancel_purchase_order_once(uuid,uuid,boolean)',
       'app.create_quote_checked_once(uuid,uuid,jsonb,uuid,date,boolean)',
       'app.create_invoice_checked_once(uuid,uuid,jsonb,date,date,uuid,boolean)']) AS t(sig)`));
    expect(roles).toEqual(Array.from({ length: 4 }, () => ({ granted: true })));
  });

  it.each(['quotes', 'invoices'] as const)('%s rejects a stale HT or TTC preview with no draft or event', async (table) => {
    const c = await seedInvoicing(t, 'TEST ' + table);
    const setBasis = (ttc: boolean) => t.asUser(c.as('owner'), q => q('SELECT app.set_company_prices_include_vat($1)', [ttc]));
    const sql = table === 'quotes'
      ? 'SELECT app.create_quote_checked_once($1,$2,$3::jsonb,NULL,NULL,$4) AS id'
      : 'SELECT app.create_invoice_checked_once($1,$2,$3::jsonb,NULL,NULL,NULL,$4) AS id';
    const create = async (event: string, ttc: boolean) =>
      (await t.asUser(c.as('ventes'), q => q<{ id: string }>(sql, [event, c.p.customer, LINES, ttc])))[0]!.id;
    const read = () => t.asAdmin(q => q(`SELECT id, prices_include_vat AS ttc, ht_centimes::int AS net,
      vat_centimes::int AS vat, ttc_centimes::int AS gross FROM ${table} WHERE company_id = $1 ORDER BY prices_include_vat`, [c.co.companyId]));
    await setBasis(false);
    const sourceEvent = randomUUID();
    const source = await create(sourceEvent, false);
    const original = { id: source, ttc: false, net: 20000, vat: 4000, gross: 24000 };
    expect(await read()).toEqual([original]);
    const event = randomUUID();
    await setBasis(true);
    await expect(create(event, false)).rejects.toThrow('price_basis_changed');
    expect(await read()).toEqual([original]);
    expect(await t.asAdmin(q => q('SELECT 1 FROM client_events WHERE company_id=$1 AND client_event_id=$2', [c.co.companyId, event]))).toEqual([]);
    expect(await create(sourceEvent, false)).toBe(source);
    const copy = await create(event, true);
    await setBasis(false);
    expect(await create(event, true)).toBe(copy);
    await expect(create(randomUUID(), true)).rejects.toThrow('price_basis_changed');
    expect(await read()).toEqual([original, { id: copy, ttc: true, net: 16667, vat: 3333, gross: 20000 }]);
  });
});

describe('draft-only quote removal', () => {
  const remove = (id: string) => t.asUser(L.as('ventes'), x => x('SELECT app.cancel_quote($1, true)', [id]));
  it('keeps the unnumbered draft, lines, actor and cancellation date', async () => {
    const id = await draft();
    await remove(id);
    const row = await t.asAdmin(q => q(
      `SELECT status::text, number, cancelled_by, cancelled_at IS NOT NULL AS dated,
              (SELECT count(*)::int FROM quote_lines WHERE quote_id = a.id AND company_id = a.company_id) AS lines
         FROM quotes a WHERE id = $1 AND company_id = $2`, [id, L.co.companyId]));
    expect(row).toEqual([{ status: 'cancelled', number: null, cancelled_by: L.co.userIds.ventes, dated: true, lines: 1 }]);
    await expect(remove(id)).rejects.toThrow('already_decided');
  });

  it('a stale draft action cannot cancel a sent or accepted quote', async () => {
    const id = await draft();
    await t.asUser(L.as('ventes'), q => q('SELECT app.send_quote($1)', [id]));
    await expect(remove(id)).rejects.toThrow('already_decided');
    await t.asUser(L.as('ventes'), q => q('SELECT app.confirm_quote($1)', [id]));
    await expect(remove(id)).rejects.toThrow('already_decided');
    expect(await t.asAdmin(q => q('SELECT status::text, cancelled_at FROM quotes WHERE id=$1 AND company_id=$2', [id, L.co.companyId])))
      .toEqual([{ status: 'accepted', cancelled_at: null }]);
  });

  it('requires sales.manage in the owning company', async () => {
    const id = await draft();
    const other = await seedInvoicing(t, 'TEST autre société');
    await expect(t.asUser(L.as('worker'), q => q('SELECT app.cancel_quote($1, true)', [id]))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(other.as('owner'), q => q('SELECT app.cancel_quote($1, true)', [id]))).rejects.toThrow('not_found');
  });
});

describe('0051 quote transitions (any role, direct UPDATE included)', () => {
  const as = (id: string, from: string) => t.asUser(L.as('owner'), (x) => x(from, [id]));
  it('accepted or refused -> cancelled or sent: invalid_transition even as the admin connection; back to draft stays refused (immutable_row, 0028)', async () => {
    const acc = await draft();
    await as(acc, 'SELECT app.confirm_quote($1)');
    const ref = await draft();
    await as(ref, 'SELECT app.send_quote($1)');
    await as(ref, 'SELECT app.refuse_quote($1)');
    for (const id of [acc, ref]) {
      expect(await fails(`UPDATE quotes SET status = 'cancelled', cancelled_at = now(), cancelled_by = $2 WHERE id = $1`, [id, L.co.userIds.owner])).toMatch(/invalid_transition/);
      expect(await fails(`UPDATE quotes SET status = 'sent' WHERE id = $1`, [id])).toMatch(/invalid_transition/);
    }
    const snt = await draft();
    await as(snt, 'SELECT app.send_quote($1)');
    expect(await fails(`UPDATE quotes SET status = 'draft' WHERE id = $1`, [snt])).toMatch(/immutable_row|invalid_transition/);
    const cnl = await draft();
    await as(cnl, 'SELECT app.cancel_quote($1)');
    expect(await fails(`UPDATE quotes SET status = 'draft' WHERE id = $1`, [cnl])).toMatch(/immutable_row|invalid_transition/);
    const role = await t.asAdmin((x) => x<{ r: string }>('SELECT current_user AS r'));
    expect(role[0]!.r).not.toBe('app_user');
  });
});


describe('1541 revision-bound quote confirmation', () => {
  const revision = async (id: string, actor = L.as('ventes')) =>
    (await t.asUser(actor, q => q<{ revision: string }>('SELECT app.quote_confirm_revision($1) AS revision', [id])))[0]!.revision;
  const confirm = async (event: string | null, id: string, expected: string | null, actor = L.as('ventes')) =>
    (await t.asUser(actor, q => q<{ id: string }>('SELECT app.confirm_quote_once($1,$2,$3)::text AS id', [event, id, expected])))[0]!.id;

  it('replays only the same actor, quote and revision, with one order even when another key competes', async () => {
    const id = await draft();
    const event = randomUUID();
    const rev = await revision(id);
    expect(rev).toMatch(/^[0-9a-f]{64}$/);
    const order = await confirm(event, id, rev);
    expect(await confirm(event, id, rev)).toBe(order);
    await expect(confirm(event, id, rev, L.as('owner'))).rejects.toThrow('invalid_event');
    await expect(confirm(event, await draft(), rev)).rejects.toThrow('invalid_event');
    await expect(confirm(event, id, await revision(id))).rejects.toThrow('invalid_event');
    await expect(confirm(randomUUID(), id, rev)).rejects.toThrow('value_changed');
    expect(await t.asAdmin(q => q('SELECT id::text FROM sales_orders WHERE quote_id=$1 AND company_id=$2', [id, L.co.companyId]))).toEqual([{ id: order }]);
  });

  it('rejects an equal-total line edit before numbering and leaves the key available for fresh approval', async () => {
    const id = await draft();
    const event = randomUUID();
    const rev = await revision(id);
    const other = await seedInvoicing(t, 'Other event owner');
    const actor = other.as('owner');
    const otherId = (await t.asUser(actor, q => q<{id:string}>(
      'SELECT app.create_quote($1,$2::jsonb)::text AS id', [other.p.customer, LINES],
    )))[0]!.id;
    const otherOrder = await confirm(event, otherId, await revision(otherId, actor), actor);
    await t.asAdmin(q => q("UPDATE quote_lines SET description='Autre pose' WHERE quote_id=$1 AND company_id=$2", [id, L.co.companyId]));
    await expect(confirm(event, id, rev)).rejects.toThrow('value_changed');
    expect(await t.asAdmin(q => q('SELECT status::text, number FROM quotes WHERE id=$1 AND company_id=$2', [id, L.co.companyId])))
      .toEqual([{ status: 'draft', number: null }]);
    expect(await t.asAdmin(q => q('SELECT result_id FROM client_events WHERE client_event_id=$1 AND company_id=$2', [event, L.co.companyId]))).toEqual([]);
    expect(await t.asAdmin(q => q('SELECT result_id FROM client_events WHERE client_event_id=$1 AND company_id=$2',
      [event, other.co.companyId]))).toEqual([{result_id:otherOrder}]);
    expect(await confirm(event, id, await revision(id))).toBeTruthy();
  });

  it('requires a complete event pair, supports sent quotes and keeps the unkeyed legacy path', async () => {
    const id = await draft();
    const rev = await revision(id);
    await expect(confirm(null, id, rev)).rejects.toThrow('invalid_event');
    await expect(confirm(randomUUID(), id, null)).rejects.toThrow('invalid_event');
    await expect(confirm(randomUUID(), id, 'bad')).rejects.toThrow('invalid_event');
    await t.asUser(L.as('ventes'), q => q('SELECT app.send_quote($1)', [id]));
    await expect(confirm(randomUUID(), id, rev)).rejects.toThrow('value_changed');
    expect(await confirm(randomUUID(), id, await revision(id))).toBeTruthy();
    expect(await confirm(null, await draft(), null)).toBeTruthy();
  });

  it('checks permissions and tenant before exposing revisions or replaying an order', async () => {
    const id = await draft();
    const event = randomUUID();
    const rev = await revision(id);
    await confirm(event, id, rev);
    await expect(revision(id, L.as('worker'))).rejects.toThrow('forbidden_role');
    await expect(confirm(event, id, rev, L.as('checker'))).rejects.toThrow('forbidden_role');
    const other = (await seedInvoicing(t, 'Autre confirmation')).as('owner');
    expect(await revision(id, other)).toBeNull();
    await expect(confirm(event, id, rev, other)).rejects.toThrow('not_found');
  });

  it('refuses linked projects even with a current revision', async () => {
    const id = (await t.asUser(L.as('owner'), q => q<{ id: string }>(
      "SELECT app.create_quote($1,$2::jsonb,app.create_project('Salon','test/s.jpg'))::text AS id",
      [L.p.customer, LINES],
    )))[0]!.id;
    await expect(confirm(randomUUID(), id, await revision(id))).rejects.toThrow('value_changed');
  });

  it('invalidates approval when the displayed customer name changes', async () => {
    const id = await draft();
    const rev = await revision(id);
    await t.asAdmin(q => q("UPDATE customers SET name='Autre client' WHERE id=$1 AND company_id=$2", [L.p.customer, L.co.companyId]));
    await expect(confirm(randomUUID(), id, rev)).rejects.toThrow('value_changed');
  });

  it.skipIf(!process.env.TEST_DATABASE_URL)('rechecks after waiting for an uncommitted quote edit', async () => {
    const id = await draft();
    const rev = await revision(id);
    const pid = (await t.db.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))[0]!.pid;
    const editor = await openPg(t.url!);
    try {
      await editor.exec('BEGIN');
      await editor.query("UPDATE quotes SET valid_until=DATE '2035-12-31' WHERE id=$1 AND company_id=$2", [id, L.co.companyId]);
      const result = confirm(randomUUID(), id, rev).catch((err: Error) => err.message);
      let blocked = false;
      for (let i = 0; i < 200 && !blocked; i++) {
        blocked = (await editor.query<{ waiting: boolean }>(
          'SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS waiting', [pid],
        ))[0]!.waiting;
        if (!blocked) await new Promise(resolve => setTimeout(resolve, 10));
      }
      await editor.exec('COMMIT');
      expect(await result).toBe('value_changed');
      expect(blocked).toBe(true);
    } finally {
      await editor.close();
    }
  });
});
