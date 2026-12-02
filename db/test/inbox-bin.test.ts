// 0116 (REVIEW STOP: personal data, file removal). The inbox bin:
//   - who bins: the sender (own open item), inbox.process (open or rejected); never drafted / done,
//     never while reading; nobody else; another company never; replay-safe;
//   - a binned item is gone from every read (list, counts, get, page rows, files, key) and from the
//     queue and the duplicate check; restore within 30 days by the same people, not after;
//   - audit rows never hold the note or what was read (0115's rows masked too);
//   - app.purge_inbox: only past 30 days; dry run changes nothing; rows, file rows, AI payload gone,
//     bytes queued; pages never put in an item gone after 24 h; app_user cannot run it nor delete.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let C: InvoicingCo;
let Z: InvoicingCo;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const asAuth = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return q<T>(sql, params);
  });
const fails = (p: Promise<unknown>, code: string) => expect(p).rejects.toThrow(new RegExp(`^${code}$`));

async function page(who: UserCtx, content: string = randomUUID()): Promise<string> {
  const k = await val<string>(who, `SELECT key_id::text AS v FROM app.inbox_upload_key(gen_random_uuid(), $1)`, [`k1:${'A'.repeat(80)}`]);
  const id = randomUUID();
  await val(who, `SELECT app.register_inbox_file($1, 'image/jpeg', 1234, $2, $3::uuid)::text AS v`, [id, sha(content), k]);
  return id;
}
const upload = async (who: UserCtx, note: string | null = 'CIN de Rachid', content?: string) => {
  const f = await page(who, content);
  const id = await val<string>(who, `SELECT app.inbox_upload_once($1, $2::uuid[], $3)::text AS v`, [randomUUID(), [f], note]);
  return { id, f };
};
const bin = (who: UserCtx, id: string, ev = randomUUID()) => val<string>(who, `SELECT app.inbox_bin_once($1, $2)::text AS v`, [ev, id]);
const restore = (who: UserCtx, id: string, ev = randomUUID()) => val<string>(who, `SELECT app.inbox_restore_once($1, $2)::text AS v`, [ev, id]);
const item = async (id: string) => (await admin<Record<string, unknown>>(`SELECT * FROM inbox_items WHERE id = $1`, [id]))[0];
const sees = async (who: UserCtx, file: string) => (await t.asUser(who, (q) => q('SELECT 1 FROM files WHERE id = $1', [file]))).length === 1;
const listed = async (who: UserCtx, id: string) =>
  (await t.asUser(who, (q) => q<{ v: { id: string } }>(`SELECT app.inbox_list(NULL, NULL, false, 200, 0) AS v`))).some((r) => r.v.id === id);
const binList = async (who: UserCtx) =>
  (await t.asUser(who, (q) => q<{ v: Record<string, unknown> }>(`SELECT app.inbox_bin_list() AS v`))).map((r) => r.v);
const age = (id: string, days: number) => admin(`UPDATE inbox_items SET binned_at = now() - make_interval(days => $2) WHERE id = $1`, [id, days]);
/** Claims due items as the worker and reads `id` as 'other'; others go back. */
async function readOther(id: string) {
  // 1222 (W5-5b): intake.next_jobs only claims items cleared by the RH gatekeeper.
  await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'clear', 'test')`, [id]);
  const due = await asAuth<{ item_id: string }>(`SELECT item_id::text AS item_id FROM intake.next_jobs(50)`);
  for (const d of due) {
    if (d.item_id === id) {
      await asAuth(`SELECT * FROM intake.job_pages($1)`, [id]);
      await asAuth(`SELECT intake.apply_reading($1, '{"class":"other","fields":{"partnerName":"Banque X"}}'::jsonb, 'fake', 1, 1, 0)`, [id]);
    } else await asAuth(`SELECT intake.job_failed($1, 't')`, [d.item_id]);
  }
}

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Bin Co');
  Z = await seedInvoicing(t, 'Bin Z');
}, 240_000);

afterAll(async () => {
  await t.db.close();
});

describe('who may bin', () => {
  it('the sender (own open item), inbox.process; not another member, not another company; replay-safe', async () => {
    const rep = C.as('rep');
    const a = await upload(rep);
    await fails(bin(C.as('driver'), a.id), 'not_found'); // driver: submit only, not his item
    await fails(bin(C.as('ventes'), a.id), 'forbidden_role'); // ventes sees it (class null, inbox.view) but has no process
    await fails(bin(Z.as('owner'), a.id), 'not_found');
    const ev = randomUUID();
    expect(await bin(rep, a.id, ev)).toBe(a.id);
    expect(await bin(rep, a.id, ev)).toBe(a.id);
    await fails(bin(rep, randomUUID(), ev), 'invalid_event');
    expect(await item(a.id)).toMatchObject({ binned_by: rep.userId });
    // A second bin with a new event: nothing more happens.
    await bin(rep, a.id);
    // inbox.process bins someone else's item.
    const b = await upload(C.as('driver'));
    expect(await bin(C.as('achats'), b.id)).toBe(b.id);
  });

  it('never while reading, never once drafted; the sender not after rejection, inbox.process yes', async () => {
    const rep = C.as('rep');
    const a = await upload(rep);
    await admin(`UPDATE inbox_items SET hr_gate = 'clear', status = 'reading' WHERE id = $1`, [a.id]);
    await fails(bin(rep, a.id), 'not_ready');
    await admin(`UPDATE inbox_items SET status = 'received' WHERE id = $1`, [a.id]);
    const achats = C.as('achats');
    const d = await upload(achats, null);
    await readOther(d.id);
    await val(achats, `SELECT app.inbox_reclassify($1, 'supplier_invoice')::text AS v`, [d.id]);
    await val(achats, `SELECT app.inbox_create_draft($1, $2)::text AS v`, [d.id, C.p.supplier]);
    await fails(bin(achats, d.id), 'already_decided');
    await fails(bin(C.as('owner'), d.id), 'already_decided');
    const r = await upload(rep);
    await val(achats, `SELECT app.inbox_reject($1)::text AS v`, [r.id]);
    await fails(bin(rep, r.id), 'forbidden_role');
    expect(await bin(achats, r.id)).toBe(r.id);
    // A rejected item in the bin can come back (still rejected, still frozen).
    expect(await restore(achats, r.id)).toBe(r.id);
    expect(await item(r.id)).toMatchObject({ status: 'rejected', binned_at: null });
    await fails(admin(`UPDATE inbox_items SET note = 'x' WHERE id = $1`, [r.id]), 'immutable_row');
  });
});

describe('a binned item is gone from every read', () => {
  it('list, counts, get, pages, file, key, queue, office actions, duplicate check; back on restore', async () => {
    const rep = C.as('rep');
    const content = randomUUID();
    const a = await upload(rep, 'Fiche de paie', content);
    expect(await listed(C.as('owner'), a.id)).toBe(true);
    expect(await sees(rep, a.f)).toBe(true);
    await bin(rep, a.id);
    expect(await listed(C.as('owner'), a.id)).toBe(false);
    expect(await listed(rep, a.id)).toBe(false);
    await fails(val(rep, `SELECT app.inbox_get($1) AS v`, [a.id]), 'not_found');
    await fails(val(C.as('owner'), `SELECT app.inbox_get($1) AS v`, [a.id]), 'not_found');
    expect(await sees(rep, a.f)).toBe(false);
    expect(await sees(C.as('owner'), a.f)).toBe(false);
    await fails(val(rep, `SELECT key_id::text AS v FROM app.inbox_open_file($1)`, [a.f]), 'not_found');
    expect((await t.asUser(C.as('owner'), (q) => q(`SELECT 1 FROM inbox_items WHERE id = $1`, [a.id]))).length).toBe(0);
    expect((await t.asUser(C.as('owner'), (q) => q(`SELECT 1 FROM inbox_item_files WHERE item_id = $1`, [a.id]))).length).toBe(0);
    await fails(val(C.as('achats'), `SELECT app.inbox_reject($1)::text AS v`, [a.id]), 'not_found');
    await fails(val(C.as('achats'), `SELECT app.inbox_retry($1)::text AS v`, [a.id]), 'not_found');
    const due = await asAuth<{ item_id: string }>(`SELECT item_id::text AS item_id FROM intake.next_jobs(50)`);
    expect(due.map((d) => d.item_id)).not.toContain(a.id);
    for (const d of due) await asAuth(`SELECT intake.job_failed($1, 't')`, [d.item_id]);
    // The same bytes again: a normal item, not a duplicate of the binned one.
    const again = await upload(C.as('driver'), null, content);
    expect(await item(again.id)).toMatchObject({ status: 'received', duplicate_of: null });
    // In the bin list for the sender and inbox.process (purge date shown), not for ventes / Z.
    const mine = await binList(rep);
    const row = mine.find((x) => x.id === a.id)!;
    expect(row.binnedAtLocal as string).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(row.purgeOnLocal as string).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(row.full).toBe(false);
    expect((await binList(C.as('achats'))).some((x) => x.id === a.id)).toBe(true);
    expect((await binList(C.as('ventes'))).some((x) => x.id === a.id)).toBe(false);
    expect(await binList(Z.as('owner'))).toEqual([]);
    // Restore: everything comes back.
    await fails(restore(C.as('driver'), a.id), 'not_found');
    expect(await restore(rep, a.id)).toBe(a.id);
    expect(await listed(C.as('owner'), a.id)).toBe(true);
    expect(await sees(rep, a.f)).toBe(true);
  });

  it('restore only within 30 days', async () => {
    const rep = C.as('rep');
    const a = await upload(rep);
    await bin(rep, a.id);
    await age(a.id, 29);
    expect(await restore(rep, a.id)).toBe(a.id);
    await bin(rep, a.id);
    await age(a.id, 31);
    await fails(restore(rep, a.id), 'not_found');
    await fails(restore(C.as('owner'), a.id), 'not_found');
    expect((await binList(rep)).some((x) => x.id === a.id)).toBe(false);
  });
});

describe('audit without the content', () => {
  it('every audit row of an item masks the note and what was read', async () => {
    const rep = C.as('rep');
    const a = await upload(rep, 'CIN AB123456 de Rachid');
    await readOther(a.id);
    await bin(rep, a.id);
    const rows = await admin<{ old_row: Record<string, unknown> | null; new_row: Record<string, unknown> | null }>(
      `SELECT old_row, new_row FROM audit_log WHERE table_name = 'inbox_items' AND row_id = $1 ORDER BY id`,
      [a.id],
    );
    expect(rows.length).toBeGreaterThanOrEqual(3);
    const text = JSON.stringify(rows);
    expect(text).not.toContain('AB123456');
    expect(text).not.toContain('Banque X');
    expect(text).toContain('[masqué]');
    expect(rows.at(-1)!.new_row).toMatchObject({ binned_by: rep.userId, note: '[masqué]', extracted: '[masqué]' });
    // No audit row of any inbox item holds a note in clear (0115's rows were masked by 0116).
    const clear = await admin<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'inbox_items'
          AND ((new_row ? 'note' AND jsonb_typeof(new_row -> 'note') = 'string' AND new_row ->> 'note' <> '[masqué]')
            OR (old_row ? 'note' AND jsonb_typeof(old_row -> 'note') = 'string' AND old_row ->> 'note' <> '[masqué]'))`,
    );
    expect(clear[0]!.n).toBe(0);
    // inbox_items carries the masked trigger and not app.audit_row.
    const tg = await admin<{ f: string }>(
      `SELECT tg.tgfoid::regproc::text AS f FROM pg_trigger tg WHERE tg.tgrelid = 'public.inbox_items'::regclass AND NOT tg.tgisinternal AND tg.tgname LIKE 'audit%'`,
    );
    expect(tg.map((x) => x.f)).toEqual(['app.tg_inbox_audit']);
  });
});

describe('the purge', () => {
  it('app_user cannot run it nor delete rows; dry run changes nothing; then rows, files, payload, bytes queued', async () => {
    await expect(t.asUser(C.as('owner'), (q) => q(`SELECT * FROM app.purge_inbox(true)`))).rejects.toThrow(/permission denied/);
    const rep = C.as('rep');
    const old = await upload(rep, 'à effacer');
    await readOther(old.id);
    const ai1 = (await item(old.id))!.ai_proposal_id as string;
    // Read again after a retry: a second AI row; the purge must blank both.
    await val(C.as('achats'), `SELECT app.inbox_retry($1)::text AS v`, [old.id]);
    await readOther(old.id);
    const ai = (await item(old.id))!.ai_proposal_id as string;
    expect(ai).not.toBe(ai1);
    await bin(rep, old.id);
    const recent = await upload(rep);
    await bin(rep, recent.id);
    // Another item names the old one as duplicate_of (and is rejected, so frozen).
    const dupContent = randomUUID();
    const first = await upload(rep, null, dupContent);
    const dup = await upload(C.as('driver'), null, dupContent);
    expect(await item(dup.id)).toMatchObject({ duplicate_of: first.id });
    await val(C.as('achats'), `SELECT app.inbox_reject($1)::text AS v`, [dup.id]);
    await bin(rep, first.id);
    await age(first.id, 40);
    await age(old.id, 31);
    // A page never put in an item, two days old; and one from now.
    const loose = await page(rep);
    const fresh = await page(rep);
    await admin(`UPDATE files SET created_at = now() - interval '2 days' WHERE id = $1`, [loose]);
    await fails(admin(`DELETE FROM inbox_items WHERE id = $1`, [old.id]), 'immutable_row');

    const dry = await admin<{ reason: string; item_id: string | null; file_id: string }>(
      `SELECT reason, item_id::text, file_id::text FROM app.purge_inbox(true)`,
    );
    const pick = (rows: typeof dry) => rows.filter((r) => [old.id, first.id].includes(r.item_id ?? '') || r.file_id === loose || r.file_id === fresh);
    expect(pick(dry).map((r) => [r.reason, r.file_id]).sort()).toEqual(
      [['inbox_bin', old.f], ['inbox_bin', first.f], ['inbox_unattached', loose]].sort(),
    );
    expect(await item(old.id)).toBeDefined();

    await admin(`SELECT * FROM app.purge_inbox(false)`);
    expect(await item(old.id)).toBeUndefined();
    expect(await item(first.id)).toBeUndefined();
    expect(await item(recent.id)).toBeDefined();
    expect(await item(dup.id)).toMatchObject({ duplicate_of: null, status: 'rejected' });
    const files = await admin<{ id: string }>(`SELECT id::text FROM files WHERE id = ANY ($1::uuid[])`, [[old.f, first.f, loose, fresh, recent.f]]);
    expect(files.map((f) => f.id).sort()).toEqual([fresh, recent.f].sort());
    for (const id of [ai1, ai]) expect((await admin<{ payload: unknown }>(`SELECT payload FROM ai_proposals WHERE id = $1`, [id]))[0]!.payload).toEqual({ purged: true });
    expect((await admin<{ n: number }>(`SELECT count(*)::int AS n FROM ai_proposals WHERE payload::text LIKE '%Banque X%' AND source_ref = $1`, ['inbox:' + old.id]))[0]!.n).toBe(0);
    const queued = await admin<{ file_id: string; reason: string }>(`SELECT file_id::text, reason FROM drive_purge_queue WHERE file_id = ANY ($1::uuid[])`, [
      [old.f, first.f, loose],
    ]);
    expect(queued.map((q) => [q.reason, q.file_id]).sort()).toEqual([['inbox_bin', old.f], ['inbox_bin', first.f], ['inbox_unattached', loose]].sort());
    // The delete's audit row holds no content either.
    const del = await admin<{ old_row: Record<string, unknown> }>(`SELECT old_row FROM audit_log WHERE table_name = 'inbox_items' AND row_id = $1 AND action = 'delete'`, [
      old.id,
    ]);
    expect(del[0]!.old_row).toMatchObject({ note: '[masqué]', extracted: '[masqué]' });
    // A second run: nothing more for these.
    const again = await admin<{ item_id: string | null; file_id: string }>(`SELECT item_id::text, file_id::text FROM app.purge_inbox(false)`);
    expect(again.filter((r) => [old.id, first.id].includes(r.item_id ?? '') || r.file_id === loose)).toEqual([]);
  });
});
