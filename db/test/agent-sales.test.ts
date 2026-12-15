import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import type { Db } from '../src/db.js';

let t: TestDb;
let a: SeededCompany;
let b: SeededCompany;
const owner = (c: SeededCompany) => ({ companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId });
const channel = "SET LOCAL app.ai_channel = '1'";
const key = [randomUUID(), randomUUID(), 1, 'a'.repeat(64), 'createCustomer'];
const receipt = async (q: Db['query'], parts = key, refs: object | null = null) =>
  (await q<{ refs: unknown }>('SELECT app.agent_sale_receipt($1,$2,$3,$4,$5,$6) AS refs',
    [...parts, refs === null ? null : JSON.stringify(refs)]))[0]!.refs;

beforeAll(async () => {
  t = await createTestDb();
  a = await seedCompany(t, 'Atlas A');
  b = await seedCompany(t, 'Atlas B');
  for (const c of [a, b]) {
    await t.asUser(owner(c), q => q("SELECT app.set_company_text_chat(true, '2026-11-28')"));
  }
}, 600_000);
afterAll(async () => { await t?.db.close(); });

it('serializes a request, replays only exact steps and binds the actor and tenant', async () => {
  const refs = await t.asUser(owner(a), async q => {
    await q(channel);
    expect(await receipt(q)).toBeNull();
    const [{ id } = { id: '' }] = await q<{ id: string }>("SELECT app.create_customer('Atlas Client','test/photo','{}') AS id");
    await receipt(q, key, { customerId: id });
    return { customerId: id };
  });
  const thread = (company: SeededCompany) => t.asUser(owner(company), q =>
    q<{ author_name: string; author_id: string }>(
      "SELECT author_name, author_id FROM app.record_thread('customer', $1, NULL, NULL, 10, NULL) WHERE kind = 'created'",
      [refs.customerId],
    ));
  const created = await thread(a);
  expect(created[0]?.author_id).toBe(a.userIds.owner);
  expect(created[0]?.author_name).toContain('Mosaid IA ' + String.fromCharCode(183) + ' ' + key[0]);
  await expect(thread(b)).rejects.toThrow(/not_found/);
  const replay = (c: SeededCompany, parts = key, data: object | null = null) =>
    t.asUser(owner(c), async q => { await q(channel); return receipt(q, parts, data); });
  expect(await replay(a)).toEqual(refs);
  expect(await replay(b)).toBeNull();
  await expect(replay(b, key, refs)).rejects.toThrow(/invalid_input/);
  await expect(replay(a, key, refs)).rejects.toThrow(/invalid_event/);
  await expect(replay(a, [randomUUID(), ...key.slice(1)])).rejects.toThrow(/invalid_event/);
  await expect(replay(a, [...key.slice(0, 2), 2, 'b'.repeat(64), 'createQuote'])).rejects.toThrow(/invalid_event/);
  await expect(replay(a, [...key.slice(0, 4), 'createQuote'])).rejects.toThrow(/invalid_event/);
  const audit = await t.asAdmin(q => q('SELECT company_id,actor_id,conversation_id,refs FROM public.agent_sale_receipts'));
  expect(audit).toEqual([{ company_id: a.companyId, actor_id: a.userIds.owner, conversation_id: key[0], refs }]);
});

it('rolls back a receipt with its transaction, rejects arbitrary payloads and blocks direct reads', async () => {
  const next = [randomUUID(), randomUUID(), 1, 'b'.repeat(64), 'resolveCustomer'];
  await expect(t.asUser(owner(a), async q => {
    await q(channel);
    await receipt(q, next, {});
    throw new Error('rollback');
  })).rejects.toThrow('rollback');
  await expect(t.asUser(owner(a), async q => {
    await q(channel);
    expect(await receipt(q, next)).toBeNull();
    await receipt(q, next, { text: 'untrusted' });
  })).rejects.toThrow(/invalid_input/);
  await expect(t.asUser(owner(a), q => q('SELECT * FROM public.agent_sale_receipts'))).rejects.toThrow(/permission denied/);
  await expect(t.asUser(owner(a), q => receipt(q, next))).rejects.toThrow(/forbidden_role/);
  await expect(t.asUser({ companyId: a.companyId, userId: a.userIds.finance }, async q => {
    await q(channel);
    await receipt(q, next);
  })).rejects.toThrow(/forbidden_role/);
});

it('binds the request to its session and expires from the original step, without freeing its key', async () => {
  const session = 'a'.repeat(64);
  const next = [randomUUID(), randomUUID(), 1, 'c'.repeat(64), 'resolveCustomer'];
  const ctx = { ...owner(a), pinSessionHash: session };
  await t.asAdmin(q => q(
    `INSERT INTO auth.sessions(token_hash,user_id,company_id,device_id,expires_at,pin_verified_at)
       VALUES ($1,$2,$3,$4,now()+interval '1 hour',now())`,
    [session, ctx.userId, ctx.companyId, ctx.deviceId],
  ));
  await t.asUser(ctx, async q => { await q(channel); await receipt(q, next, {}); });
  await expect(t.asUser(owner(a), async q => { await q(channel); await receipt(q, next); })).rejects.toThrow(/invalid_event/);
  await t.asAdmin(q => q("UPDATE public.agent_sale_receipts SET created_at = now() - interval '25 hours' WHERE request_id = $1", [next[1]]));
  await expect(t.asUser(ctx, async q => { await q(channel); await receipt(q, next); })).rejects.toThrow(/invalid_event/);
  await t.asAdmin(q => q("UPDATE auth.sessions SET revoked_at = now() WHERE token_hash = $1", [session]));
  await expect(t.asUser(ctx, async q => { await q(channel); await receipt(q, next); })).rejects.toThrow(/no_session/);
});

it('requires the current owner consent even on replay', async () => {
  const doc = JSON.stringify({ title: 'Test', summary: 'Test', checkbox: 'Test', popup: 'Test', body: 'Test' });
  await t.asAdmin(q => q("SELECT app.admin_publish_terms('ai_data', 2, 'owner', true, $1::jsonb, $1::jsonb)", [doc]));
  await expect(t.asUser(owner(a), async q => {
    await q(channel);
    await receipt(q);
  })).rejects.toThrow(/ai_data_not_accepted/);
});
