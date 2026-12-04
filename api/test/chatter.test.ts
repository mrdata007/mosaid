// Plan 4b W12a chatter through the API: keyset paging over 120 mixed items (notes + tracking) with
// no duplicate and no gap, hasMore; HTML stays text; another company -> 404; a shop session -> 403
// (all chatter ops; the full shop probe is in setup-ops.test.ts).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { CHATTER_OPS } from '@erp/contract';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let quote = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: SeededCompany, role: Role, isShop = false) => {
  const k = `${c.companyId}.${role}.${isShop}`;
  contexts.set(k, { userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId, isShop });
  return k;
};
async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: never; code?: string } };
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  const customer = (await seedPartners(t, A)).customer;
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  const r = await op('quotes.create', tok(A, 'owner'), {
    customerId: customer,
    lines: [{ description: 'Pose', qty: 1, unitPriceCentimes: 1000, vatRateBp: 2000 }],
  });
  quote = (r.body.data as unknown as { id: string }).id;
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

const ref = () => ({ recordType: 'quote', recordId: quote });

describe('chatter through the API', () => {
  it('120 mixed items (notes + tracking): pages of 50 with hasMore, no duplicate, no gap', async () => {
    const ventes = tok(A, 'ventes');
    const posted: string[] = [];
    for (let i = 0; i < 118; i++) {
      const r = await op('notes.post', ventes, { ...ref(), body: `note ${i}`, clientEventId: randomUUID() });
      expect(r.status).toBe(200);
      posted.push((r.body.data as unknown as { id: string }).id);
    }
    // Tracking: the quote's creation line + its status change (draft -> sent).
    expect((await op('quotes.send', tok(A, 'owner'), { quoteId: quote })).status).toBe(200);
    const seen: string[] = [];
    const kinds = new Set<string>();
    let before: { at: string; id: string } | null = null;
    let pages = 0;
    for (;;) {
      const r = await op('chatter.thread', ventes, { ...ref(), limit: 50, before });
      expect(r.status).toBe(200);
      const d = r.body.data as unknown as { items: { id: string; kind: string; at: string; cursorAt: string }[]; hasMore: boolean };
      pages++;
      seen.push(...d.items.map((i) => i.id));
      d.items.forEach((i) => kinds.add(i.kind));
      if (!d.hasMore) break;
      const last = d.items[d.items.length - 1]!;
      before = { at: last.cursorAt, id: last.id };
    }
    // 118 notes + the creation line + the fields send_quote changed (status, date, ...).
    expect(pages).toBe(3);
    expect(seen.length).toBeGreaterThanOrEqual(120);
    expect(new Set(seen).size).toBe(seen.length);
    expect(posted.every((id) => seen.includes(id))).toBe(true);
    expect([...kinds].sort()).toEqual(['created', 'note', 'tracking']);
  });

  it('F1: pages of 1 with cursorAt walk through lines written in the same instant, same order as one page', async () => {
    const owner = tok(A, 'owner');
    const customer = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM customers WHERE company_id = $1 LIMIT 1', [A.companyId])))[0]!.id;
    const q = ((await op('quotes.create', owner, { customerId: customer, lines: [{ description: 'Pose', qty: 2, unitPriceCentimes: 1000, vatRateBp: 2000 }] })).body
      .data as unknown as { id: string }).id;
    await op('quotes.send', owner, { quoteId: q });
    const r = { recordType: 'quote', recordId: q };
    const all = ((await op('chatter.thread', owner, { ...r, limit: 50 })).body.data as unknown as { items: { id: string; at: string }[] }).items;
    const ms = new Map<string, number>();
    for (const i of all) ms.set(i.at, (ms.get(i.at) ?? 0) + 1);
    expect(Math.max(...ms.values())).toBeGreaterThanOrEqual(2); // several lines share one instant
    const seen: string[] = [];
    let before: { at: string; id: string } | null = null;
    for (let n = 0; n < 50; n++) {
      const d = (await op('chatter.thread', owner, { ...r, limit: 1, before })).body.data as unknown as {
        items: { id: string; cursorAt: string }[];
        hasMore: boolean;
      };
      seen.push(...d.items.map((i) => i.id));
      if (!d.hasMore) break;
      before = { at: d.items[0]!.cursorAt, id: d.items[0]!.id };
    }
    expect(seen).toEqual(all.map((i) => i.id));
  });

  it('a note with HTML comes back as the same text; another company -> 404; worker -> 403; shop session -> 403 on every chatter op', async () => {
    const html = '<img src=x onerror=alert(1)>';
    const id = (await op('notes.post', tok(A, 'ventes'), { ...ref(), body: html, clientEventId: randomUUID() })).body.data as unknown as { id: string };
    const th = (await op('chatter.thread', tok(A, 'owner'), { ...ref(), q: 'onerror' })).body.data as unknown as { items: { id: string; body: string }[] };
    expect(th.items).toEqual([expect.objectContaining({ id: id.id, body: html })]);
    expect(await op('chatter.thread', tok(B, 'owner'), ref())).toMatchObject({ status: 404, body: { code: 'not_found' } });
    expect(await op('notes.post', tok(B, 'owner'), { ...ref(), body: 'x', clientEventId: randomUUID() })).toMatchObject({ status: 404 });
    expect(await op('chatter.summary', tok(A, 'worker'), ref())).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    // Shop sessions: setup-ops.test.ts runs every registry op (chatter included) with a valid body as the shop phone.
    expect(CHATTER_OPS.every((o) => !o.shop && !o.stepUp)).toBe(true);
    expect(await op('chatter.summary', tok(A, 'worker', true), ref())).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
  });
});
