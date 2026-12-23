// 1608: a draft is saved, sent, confirmed or posted only as the person read it. Changed since: draft_changed, nothing written.
// The race of two saves at once is in draft-expected-revision.concurrent.test.ts (real PostgreSQL).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { DRAFTS, type Call } from './fixtures/drafts.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let c: InvoicingCo;
let other: InvoicingCo;

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Atelier Brouillons');
  other = await seedInvoicing(t, 'Autre Atelier');
});
afterAll(async () => {
  await t.db.close();
});

const run = async (co: InvoicingCo, role: Role, [sql, params]: Call): Promise<string | null> =>
  (await t.asUser(co.as(role), (q) => q<{ v: string | null }>(sql, params)))[0]!.v;
const read = async (sql: string, id: string): Promise<string> => (await t.asAdmin((q) => q<{ v: string }>(sql, [id])))[0]!.v;
const revision = (co: InvoicingCo, role: Role, kind: string, id: string) =>
  run(co, role, ['SELECT app.draft_revision($1, $2) AS v', [kind, id]]);

describe.each(DRAFTS.map((d) => [d.kind, d] as const))('%s', (kind, d) => {
  const [first, second] = d.editors;
  const open = async () => {
    const id = await d.make(t, c);
    return { id, rev: (await revision(c, 'admin', kind, id))! };
  };

  it('the second person to save an old copy is refused, and the first one\'s work is still there', async () => {
    const { id, rev } = await open();
    expect(rev).toMatch(/^[0-9a-f]{64}$/);
    const saved = await run(c, first, d.save(c, id, 5, rev, null));
    expect(saved).not.toBe(rev);
    // the answer of the save is what a fresh read gives: the same person goes on without reading again
    expect(await revision(c, 'admin', kind, id)).toBe(saved);
    const kept = await read(d.content, id);

    await expect(run(c, second, d.save(c, id, 9, rev, randomUUID()))).rejects.toThrow('draft_changed');
    expect(await read(d.content, id)).toBe(kept);
    // the refused request left no event behind
    expect(await revision(c, 'admin', kind, id)).toBe(saved);

    await run(c, second, d.save(c, id, 9, saved, null));
    expect(await read(d.content, id)).not.toBe(kept);
  });

  it('the very same content saved by someone else is a change too', async () => {
    const { id, rev } = await open();
    await run(c, first, d.save(c, id, 5, rev, null));
    await expect(run(c, second, d.save(c, id, 5, rev, null))).rejects.toThrow('draft_changed');
  });

  it('a caller that sends no revision saves and commits as before', async () => {
    const { id, rev } = await open();
    await run(c, first, d.save(c, id, 5, rev, null));
    await run(c, second, d.save(c, id, 6, null, null));
    await run(c, d.committer, d.commit(id, null, randomUUID()));
    expect(await read(d.status, id)).toBe(d.committed);
  });

  it('the same request twice is answered, not refused, even when the draft moved in between', async () => {
    const { id, rev } = await open();
    const event = randomUUID();
    const next = await run(c, first, d.save(c, id, 5, rev, event));
    const kept = await read(d.content, id);
    expect(await run(c, first, d.save(c, id, 5, rev, event))).toBe(next);
    expect(await read(d.content, id)).toBe(kept);
    await run(c, second, d.save(c, id, 7, next, null));
    const later = await read(d.content, id);
    // the revision its own save left, not the colleague's: going on from it is still refused
    expect(await run(c, first, d.save(c, id, 5, rev, event))).toBe(next);
    expect(await read(d.content, id)).toBe(later);
    await expect(run(c, first, d.save(c, id, 6, next, null))).rejects.toThrow('draft_changed');
    await expect(run(c, d.committer, d.commit(id, next, randomUUID()))).rejects.toThrow('draft_changed');
    expect(await read(d.content, id)).toBe(later);
    // another content under the same event is still refused
    await expect(run(c, first, d.save(c, id, 8, rev, event))).rejects.toThrow('invalid_event');
  });

  it('one person whose answer was lost: the repeat gives the revision to go on with, to save and to commit', async () => {
    const { id, rev } = await open();
    const call = d.save(c, id, 5, rev, randomUUID());
    await run(c, first, call);
    const mine = await run(c, first, call);
    expect(mine).toBe(await revision(c, 'admin', kind, id));
    const next = await run(c, first, d.save(c, id, 6, mine, randomUUID()));
    await run(c, d.committer, d.commit(id, next, randomUUID()));
    expect(await read(d.status, id)).toBe(d.committed);
  });

  it('one login in two tabs: the copy left behind is refused like anybody else\'s', async () => {
    const { id, rev } = await open();
    await run(c, first, d.save(c, id, 5, rev, randomUUID()));
    const kept = await read(d.content, id);
    await expect(run(c, first, d.save(c, id, 9, rev, randomUUID()))).rejects.toThrow('draft_changed');
    expect(await read(d.content, id)).toBe(kept);
  });

  it('what was changed since it was read is not sent, confirmed or posted', async () => {
    const { id, rev } = await open();
    const next = await run(c, first, d.save(c, id, 5, rev, null));
    const before = await read(d.status, id);
    await expect(run(c, d.committer, d.commit(id, rev, randomUUID()))).rejects.toThrow('draft_changed');
    expect(await read(d.status, id)).toBe(before);
    await run(c, d.committer, d.commit(id, next, randomUUID()));
    expect(await read(d.status, id)).toBe(d.committed);
    // no longer a draft: no revision to give, and a save is refused in the words it always had
    expect(await revision(c, 'admin', kind, id)).toBeNull();
    await expect(run(c, first, d.save(c, id, 6, next, null))).rejects.toThrow(/already_decided|invalid_transition/);
  });

  it('another company and a person without the right learn nothing and change nothing', async () => {
    const { id, rev } = await open();
    const kept = await read(d.content, id);
    const wrong = '0'.repeat(64);
    expect(await revision(other, 'admin', kind, id)).toBeNull();
    for (const expected of [rev, wrong, null]) {
      await expect(run(other, 'admin', d.save(c, id, 5, expected, null))).rejects.toThrow('not_found');
      await expect(run(other, 'admin', d.commit(id, expected, randomUUID()))).rejects.toThrow('not_found');
      await expect(run(c, d.stranger, d.save(c, id, 5, expected, null))).rejects.toThrow('forbidden_role');
      await expect(run(c, d.stranger, d.commit(id, expected, randomUUID()))).rejects.toThrow('forbidden_role');
    }
    await expect(revision(c, d.stranger, kind, id)).rejects.toThrow('forbidden_role');
    expect(await read(d.content, id)).toBe(kept);
  });

  it('a revision that is not one is refused', async () => {
    const { id } = await open();
    await expect(run(c, first, d.save(c, id, 5, 'hier', null))).rejects.toThrow('invalid_event');
  });
});

describe('quotes, beyond the save', () => {
  const quote = DRAFTS[0]!;
  it('the value is the one Mosaid IA already confirms with (1541), and its refusal keeps its own word', async () => {
    const id = await quote.make(t, c);
    const rev = await revision(c, 'ventes', 'quote', id);
    expect(await run(c, 'ventes', ['SELECT app.quote_confirm_revision($1) AS v', [id]])).toBe(rev);
    await run(c, 'admin', quote.save(c, id, 5, rev, null));
    await expect(run(c, 'ventes', ['SELECT app.confirm_quote_checked_once($1, $2, $3)::text AS v', [randomUUID(), id, rev]])).rejects.toThrow('value_changed');
  });

  it('a draft changed and sent by someone else is not confirmed from the old copy', async () => {
    const id = await quote.make(t, c);
    const rev = await revision(c, 'ventes', 'quote', id);
    await run(c, 'admin', quote.save(c, id, 5, rev, null));
    await expect(run(c, 'ventes', ['SELECT app.send_quote_checked($1, $2) AS v', [id, rev]])).rejects.toThrow('draft_changed');
    await run(c, 'admin', ['SELECT app.send_quote_checked($1, NULL) AS v', [id]]);
    await expect(run(c, 'ventes', quote.commit(id, rev, ''))).rejects.toThrow('draft_changed');
    await run(c, 'ventes', quote.commit(id, await revision(c, 'ventes', 'quote', id), ''));
    expect(await read(quote.status, id)).toBe('accepted');
  });

  it('a sales rep\'s draft: the office\'s change is not overwritten by the phone; another rep\'s quote stays unknown', async () => {
    await run(c, 'owner', ['SELECT app.set_customer_salesperson($1, $2)::text AS v', [c.p.customer, c.co.userIds.rep]]);
    await run(c, 'owner', ['SELECT app.save_item($1::jsonb)::text AS v', [JSON.stringify({ id: c.chair, sale_price_centimes: 50000, sale_vat_rate_bp: 2000 })]]);
    const lines = (qty: number) => JSON.stringify([{ item_id: c.chair, qty, unit_price_centimes: 50000, vat_rate_bp: 2000 }]);
    const id = (await run(c, 'rep', ['SELECT app.rep_create_quote_once($1, $2, $3::jsonb, now())::text AS v', [randomUUID(), c.p.customer, lines(1)]]))!;
    const save = (co: InvoicingCo, qty: number, expected: string | null, event = randomUUID()) =>
      run(co, 'rep', ['SELECT app.save_rep_quote_draft($1, $2, $3::jsonb, now(), $4) AS v', [event, id, lines(qty), expected]]);
    const rev = await revision(c, 'rep', 'rep_quote', id);
    expect(rev).toBe(await revision(c, 'ventes', 'quote', id));
    const event = randomUUID();
    const next = await save(c, 2, rev, event);
    expect(await save(c, 2, rev, event)).toBe(next);
    await run(c, 'ventes', quote.save(c, id, 5, next, null));
    const kept = await read(quote.content, id);
    await expect(save(c, 3, next)).rejects.toThrow('draft_changed');
    const submit = (co: InvoicingCo, expected: string | null, ev: string = randomUUID()) =>
      run(co, 'rep', ['SELECT app.rep_submit_quote_checked_once($1, $2, now(), $3)::text AS v', [ev, id, expected]]);
    await expect(submit(c, next)).rejects.toThrow('draft_changed');
    expect(await read('SELECT (submitted_at IS NULL)::text AS v FROM quotes WHERE id = $1', id)).toBe('true');
    await expect(submit(other, next)).rejects.toThrow('not_found');
    expect(await read(quote.content, id)).toBe(kept);

    expect(await revision(other, 'rep', 'rep_quote', id)).toBeNull();
    await expect(save(other, 3, next)).rejects.toThrow('not_found');
    await run(c, 'owner', ['SELECT app.set_customer_salesperson($1, $2)::text AS v', [c.p.customer, c.co.userIds.ventes]]);
    expect(await revision(c, 'rep', 'rep_quote', id)).toBeNull();
    await expect(save(c, 3, next)).rejects.toThrow('not_found');
    await expect(submit(c, next)).rejects.toThrow('not_found');
    // the rep's again: sent to the office as the phone shows it, once, and the same request is answered again
    await run(c, 'owner', ['SELECT app.set_customer_salesperson($1, $2)::text AS v', [c.p.customer, c.co.userIds.rep]]);
    const sent = randomUUID();
    const latest = await revision(c, 'rep', 'rep_quote', id);
    expect(await submit(c, latest, sent)).toBe(id);
    expect(await submit(c, latest, sent)).toBe(id);
    expect(await read('SELECT (submitted_at IS NULL)::text AS v FROM quotes WHERE id = $1', id)).toBe('false');
  });
});

describe('invoices and bills, beyond the lines', () => {
  it.each([['invoice', 'in', DRAFTS[1]!], ['bill', 'out', DRAFTS[2]!]] as const)('%s: another kind of operation is a change', async (kind, direction, d) => {
    const id = await d.make(t, c);
    const rev = await revision(c, 'admin', kind, id);
    await run(c, 'admin', ['SELECT app.set_cgi_operation($1, $2, $3::app.cgi_operation)::text AS v', [direction, id, 'EQUIPMENT_WORKS']]);
    expect(await revision(c, 'admin', kind, id)).not.toBe(rev);
    await expect(run(c, d.committer, d.commit(id, rev, randomUUID()))).rejects.toThrow('draft_changed');
    await run(c, 'admin', ['SELECT app.set_cgi_operation($1, $2, $3::app.cgi_operation)::text AS v', [direction, id, 'GOODS']]);
    expect(await revision(c, 'admin', kind, id)).toBe(rev);
  });

  it.each([['invoice', 'invoice', DRAFTS[1]!], ['bill', 'supplier_invoice', DRAFTS[2]!]] as const)('%s: another credit note reason is a change', async (kind, target, d) => {
    const id = await d.make(t, c);
    const seen = [await revision(c, 'admin', kind, id)];
    for (const reason of ['return', 'discount']) {
      await t.asAdmin((q) => q(`INSERT INTO ledger_document_options (company_id, target_type, target_id, credit_note_reason) VALUES ($1, $2, $3, $4)
        ON CONFLICT (company_id, target_type, target_id) DO UPDATE SET credit_note_reason = EXCLUDED.credit_note_reason`, [c.co.companyId, target, id, reason]));
      seen.push(await revision(c, 'admin', kind, id));
    }
    expect(new Set(seen).size).toBe(3);
  });
});
