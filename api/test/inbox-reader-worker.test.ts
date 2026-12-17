// 0200: the inbox worker with the PAID reader (ModelDocReader on the shared Claude client) and a FAKE
// SDK `messages` (no network, no key, no cost):
//   - happy path: budget reserved, one call, one ai_usage row priced by the database, reading applied
//     (draft bill) with the same cost on the ai_proposals row;
//   - over budget: no call, item not_read 'ai_budget', no usage row;
//   - refusal / bad JSON: billed tokens recorded, item not_read (not retried by itself);
//   - API error before start: nothing billed, back-off; timeout after start: billed at the cap, back-off;
//   - more than 20 pages (PDF pages counted): not read, no call, no reservation;
//   - nothing from the pages and no key in the logs; config refuses INBOX_READER=claude without a key.
import Anthropic from '@anthropic-ai/sdk';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { anthropicModelClient, type MessagesApi } from '../src/ai/anthropic.js';
import { loadConfig } from '../src/config.js';
import type { DbPool } from '../src/db.js';
import { parseMasterKey, type MasterKey } from '../src/files/crypto.js';
import { diskStore } from '../src/files/store.js';
import { ModelDocReader, READER_MAX_OUTPUT_TOKENS } from '../src/inbox/model-reader.js';
import { runInboxOnce } from '../src/inbox/worker.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let C: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let dir: string;
let master: MasterKey;

const ROLES_USED: Role[] = ['owner', 'chef_chantier', 'rep'];
const tok = (r: Role) => `C-${r}`;
const SECRET_TEXT = 'CONFIDENTIEL-PAGE';
const FAKE_KEY = 'sk-ant-test-NEVER-SHOWN-0000';
const OPUS = 'claude-opus-5-5';
const WORST = 120_000 * 4 + 4_000 * 20;

const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`${SECRET_TEXT}-${randomUUID()}\n`)]);
const pdf = (pages: number) => Buffer.from(`%PDF-1.4\n% ${SECRET_TEXT}-${randomUUID()}\n${'1 0 obj << /Type /Page >> endobj\n'.repeat(pages)}%%EOF\n`);
const answer = (ref: string) => ({
  doc_type: 'facture',
  supplier_name: 'Fournisseur 1 SARL',
  supplier_ice: '000000000000003',
  doc_number: ref,
  date: '2026-11-02',
  total_ttc: 12400,
  total_tva: 2066.67,
  due_date: null,
  confidence: { doc_number: 0.98, date: 0.97, total_ttc: 0.99 },
  lines: [{ description: 'Ciment CPJ 45', qty: 40, total_ttc: 12400 }],
});
const USAGE = { input_tokens: 3000, output_tokens: 400, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
const message = (over: object = {}) => ({ model: OPUS, stop_reason: 'end_turn', content: [{ type: 'text', text: '{}' }], usage: USAGE, ...over });

function fakeApi(result: () => Promise<unknown>, startedUsage?: object) {
  const calls: { signal?: AbortSignal }[] = [];
  const api = {
    messages: {
      stream: (_params: unknown, opts: { signal?: AbortSignal }) => {
        calls.push(opts);
        let onEvent: ((e: unknown, snap: unknown) => void) | undefined;
        return {
          on: (name: string, f: (e: unknown, snap: unknown) => void) => {
            if (name === 'streamEvent') onEvent = f;
          },
          finalMessage: async () => {
            if (startedUsage) onEvent?.({ type: 'message_start' }, { usage: startedUsage });
            return result();
          },
        };
      },
    },
  } as unknown as MessagesApi;
  return { api, calls };
}

const logs: string[] = [];
const log = { info: (o: object, m: string) => logs.push(JSON.stringify([o, m])), error: (o: object, m: string) => logs.push(JSON.stringify([o, m])) };
const run = (api: MessagesApi, timeoutMs?: number) =>
  runInboxOnce({ pool, files: diskStore(dir), masterKey: master, reader: new ModelDocReader(anthropicModelClient(api), timeoutMs ? { timeoutMs } : {}), log, batch: 20 });

async function send(role: Role, bodies: Buffer[]): Promise<string> {
  const ids: string[] = [];
  for (const body of bodies) {
    const id = randomUUID();
    const res = await app.inject({
      method: 'POST',
      url: `/v1/files?id=${id}&kind=inbox`,
      headers: { ...bearer(tok(role)), 'content-type': 'application/octet-stream' },
      payload: body,
    });
    expect(res.statusCode, res.body).toBe(200);
    ids.push(id);
  }
  const res = await app.inject({ method: 'POST', url: '/v1/op/inbox.upload', headers: bearer(tok(role)), payload: { clientEventId: randomUUID(), fileIds: ids } });
  expect(res.statusCode, res.body).toBe(200);
  const itemId = (res.json() as { data: { id: string } }).data.id;
  // 1222 (W5-5b): image-only JPEG without local OCR fails closed to 'unknown'; confirm via real human op.
  const conf = await app.inject({ method: 'POST', url: '/v1/op/inbox.confirm_not_hr', headers: bearer(tok('owner')), payload: { id: itemId } });
  expect(conf.statusCode, conf.body).toBe(200);
  return itemId;
}
const row = async (id: string) => (await t.asAdmin((q) => q<Record<string, unknown>>(`SELECT * FROM inbox_items WHERE id = $1`, [id])))[0]!;
const usageRows = () =>
  t.asAdmin((q) =>
    q<{ input_tokens: number; output_tokens: number; cost: string; outcome: string; user_id: string }>(
      `SELECT input_tokens, output_tokens, cost_micro_usd::text AS cost, outcome, user_id::text AS user_id
         FROM ai_usage WHERE company_id = $1 AND task = 'inbox_read' ORDER BY created_at, id`,
      [C.co.companyId],
    ),
  );
const setLimit = (micro: number | null) => t.asAdmin((q) => q(`SELECT app.admin_set_ai_budget($1, $2)`, [C.co.companyId, micro]));
const committed = async () => Number((await t.asAdmin((q) => q<{ c: string }>(`SELECT app._ai_committed($1)::text AS c`, [C.co.companyId])))[0]!.c);

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Inbox Reader API');
  // Multiple concurrent worst-case reservations exceed the entire trial allowance.
  await t.asAdmin(q => q("UPDATE companies SET plan_state='active', plan_tier='pro' WHERE id=$1", [C.co.companyId]));
  dir = mkdtempSync(join(tmpdir(), 'erp-inbox-reader-'));
  master = parseMasterKey(randomBytes(32).toString('base64'), 't1')!;
  pool = poolFor(t, 4);
  const map: Record<string, { userId: string; companyId: string; deviceId: string }> = {};
  for (const r of ROLES_USED) map[tok(r)] = { userId: C.co.userIds[r], companyId: C.co.companyId, deviceId: C.co.deviceId };
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir, filesMasterKey: master }), sessions: fakeSessions(map) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
  // Nothing from a page, and no key, ever reached a log line.
  expect(logs.join('\n')).not.toContain(SECRET_TEXT);
  expect(logs.join('\n')).not.toContain(FAKE_KEY);
});

describe('paid reader in the worker', () => {
  it('happy path: one call, one usage row priced by the database, draft made with that cost', async () => {
    const ref = `F-${randomUUID().slice(0, 6)}`;
    const item = await send('chef_chantier', [jpeg(), pdf(2)]);
    const n = (await usageRows()).length;
    const { api, calls } = fakeApi(async () => message({ content: [{ type: 'text', text: JSON.stringify(answer(ref)) }] }));
    const out = await run(api);
    expect(out[item]).toBe('drafted');
    expect(calls).toHaveLength(1);
    expect((await usageRows()).slice(n)).toEqual([
      { input_tokens: 3000, output_tokens: 400, cost: String(3000 * 4 + 400 * 20), outcome: 'ok', user_id: C.co.userIds.chef_chantier },
    ]);
    const r = await row(item);
    expect(r).toMatchObject({ status: 'drafted', ai_reserved_at: null, ai_reserved_model: null });
    const ai = await t.asAdmin((q) => q<{ model: string; cost: string }>(`SELECT model, cost_micro_usd::text AS cost FROM ai_proposals WHERE id = $1`, [r.ai_proposal_id]));
    expect(ai[0]).toEqual({ model: OPUS, cost: String(20_000) });
  });

  it('trial cutoff: a read-only, blocked or locked company is not read (no call, item stays queued) and resumes when it pays', async () => {
    const item = await send('chef_chantier', [jpeg()]);
    const setPlan = (state: string, endOffset: number) =>
      t.asAdmin((q) => q(`UPDATE companies SET plan_state = $2::app.plan_state, trial_ends_on = app._casablanca_day(now()) + $3::int WHERE id = $1`, [C.co.companyId, state, endOffset]));
    try {
      for (const [state, offset] of [['trial', 0], ['trial', -30], ['locked', 5]] as const) {
        await setPlan(state, offset);
        const { api, calls } = fakeApi(async () => message());
        expect(await run(api)).toEqual({});
        expect(calls, `${state} ${offset}`).toHaveLength(0);
        expect(await row(item), `${state} ${offset}`).toMatchObject({ status: 'received', attempts: 0 });
      }
      await setPlan('active', 0);
      const ref = `F-${randomUUID().slice(0, 6)}`;
      const { api, calls } = fakeApi(async () => message({ content: [{ type: 'text', text: JSON.stringify(answer(ref)) }] }));
      expect((await run(api))[item]).toBe('drafted');
      expect(calls).toHaveLength(1);
    } finally {
      await setPlan('active', 30);
    }
  });

  it('over budget: no call, not_read ai_budget, no usage row', async () => {
    const item = await send('rep', [jpeg()]);
    const n = (await usageRows()).length;
    await setLimit((await committed()) + WORST - 1);
    const { api, calls } = fakeApi(async () => message());
    const out = await run(api);
    await setLimit(null);
    expect(out[item]).toBe('ai_budget');
    expect(calls).toHaveLength(0);
    expect(await row(item)).toMatchObject({ status: 'not_read', check_reason: 'ai_budget', ai_reserved_at: null });
    expect((await usageRows()).length).toBe(n);
  });

  it('refusal and bad JSON: billed tokens recorded as echec, item not_read (no automatic re-spend)', async () => {
    const a = await send('rep', [jpeg()]);
    let n = (await usageRows()).length;
    expect((await run(fakeApi(async () => message({ stop_reason: 'refusal', content: [] })).api))[a]).toBe('not_read');
    expect(await row(a)).toMatchObject({ status: 'not_read', check_reason: 'model_refused' });
    expect((await usageRows()).slice(n)).toMatchObject([{ input_tokens: 3000, output_tokens: 400, outcome: 'echec' }]);
    const b = await send('rep', [jpeg()]);
    n = (await usageRows()).length;
    expect((await run(fakeApi(async () => message({ content: [{ type: 'text', text: 'pas du JSON' }] })).api))[b]).toBe('not_read');
    expect(await row(b)).toMatchObject({ status: 'not_read', check_reason: 'bad_answer', ai_reserved_at: null });
    expect((await usageRows()).slice(n)).toMatchObject([{ outcome: 'echec', cost: String(20_000) }]);
  });

  it('API error before the answer: nothing billed, back-off; timeout after start: billed at the cap, back-off', async () => {
    const a = await send('rep', [jpeg()]);
    let n = (await usageRows()).length;
    const down = fakeApi(async () => {
      throw new Anthropic.APIConnectionError({ message: `down ${FAKE_KEY}` });
    });
    expect((await run(down.api))[a]).toBe('model_error');
    expect(await row(a)).toMatchObject({ status: 'received', attempts: 1, ai_reserved_at: null });
    expect((await usageRows()).length).toBe(n);
    // Back to work for the next test: due now.
    await t.asAdmin((q) => q(`UPDATE inbox_items SET status = 'rejected', decided_by = sender_user_id, decided_at = now(), next_attempt_at = NULL WHERE id = $1`, [a]));

    const b = await send('rep', [jpeg()]);
    n = (await usageRows()).length;
    const slow = fakeApi(
      () => new Promise((_res, rej) => slow.calls[0]?.signal?.addEventListener('abort', () => rej(new Anthropic.APIUserAbortError()))),
      USAGE,
    );
    expect((await run(slow.api, 30))[b]).toBe('model_timeout');
    expect(await row(b)).toMatchObject({ status: 'received', attempts: 1, ai_reserved_at: null });
    expect((await usageRows()).slice(n)).toMatchObject([
      { input_tokens: 3000, output_tokens: READER_MAX_OUTPUT_TOKENS, outcome: 'echec', cost: String(3000 * 4 + READER_MAX_OUTPUT_TOKENS * 20) },
    ]);
    await t.asAdmin((q) => q(`UPDATE inbox_items SET status = 'rejected', decided_by = sender_user_id, decided_at = now(), next_attempt_at = NULL WHERE id = $1`, [b]));
  });

  it('more than 20 pages (PDF pages counted): not read, no reservation, no call', async () => {
    const item = await send('rep', [pdf(15), pdf(6)]);
    const n = (await usageRows()).length;
    const { api, calls } = fakeApi(async () => message());
    expect((await run(api))[item]).toBe('not_read');
    expect(calls).toHaveLength(0);
    expect(await row(item)).toMatchObject({ status: 'not_read', check_reason: 'too_many_pages', ai_reserved_at: null });
    expect((await usageRows()).length).toBe(n);
  });
});

describe('QA fixes', () => {
  it('continues the batch when loading pages and reporting the failure both throw', async () => {
    const bad = await send('rep', [jpeg()]);
    const good = await send('chef_chantier', [jpeg()]);
    const { api, calls } = fakeApi(async () => message({ content: [{ type: 'text', text: JSON.stringify(answer('Independent')) }] }));
    const broken: DbPool = {
      async connect() {
        const conn = await pool.connect();
        return {
          query: <T>(sql: string, params?: unknown[]) => params?.[0] === bad && /intake\.job_(pages|failed)/.test(sql)
            ? Promise.reject(new Error('db blip')) : conn.query<T>(sql, params),
          release: (d?: boolean) => conn.release(d),
        };
      },
      end: async () => undefined,
    };
    const reader = new ModelDocReader(anthropicModelClient(api));
    const result = await runInboxOnce({ pool: broken, reader, files: diskStore(dir), masterKey: master, log, batch: 20 });
    expect(result[bad]).toBe('report_failed');
    expect(result[good]).toBe('drafted');
    expect(calls).toHaveLength(1);
  });

  /** A pool whose apply_reading always fails (a database error after the paid call). */
  const failingApply: () => DbPool = () => ({
    connect: async () => {
      const conn = await pool.connect();
      return {
        query: <T>(sql: string, params?: unknown[]) => (sql.includes('intake.apply_reading') ? Promise.reject(new Error('db blip')) : conn.query<T>(sql, params)),
        release: (d?: boolean) => conn.release(d),
      };
    },
    end: async () => undefined,
  });

  it('fix 2: apply fails after a billed read -> usage recorded once, not_read apply_failed, the next rounds make no call', async () => {
    const item = await send('rep', [jpeg()]);
    const n = (await usageRows()).length;
    const { api, calls } = fakeApi(async () => message({ content: [{ type: 'text', text: JSON.stringify(answer('F-x')) }] }));
    const reader = new ModelDocReader(anthropicModelClient(api));
    const out = await runInboxOnce({ pool: failingApply(), files: diskStore(dir), masterKey: master, reader, log, batch: 20 });
    expect(out[item]).toBe('apply_failed');
    expect(await row(item)).toMatchObject({ status: 'not_read', check_reason: 'apply_failed', ai_reserved_at: null });
    expect((await usageRows()).slice(n)).toMatchObject([{ input_tokens: 3000, output_tokens: 400, outcome: 'ok', cost: String(20_000) }]);
    await run(api);
    await run(api);
    expect(calls).toHaveLength(1);
    expect((await usageRows()).length).toBe(n + 1);
  });

  it('fix 3: an unknown error from the reader leaves the reservation; the next round books its worst case (never zero)', async () => {
    const item = await send('rep', [jpeg()]);
    const n = (await usageRows()).length;
    const real = new ModelDocReader(anthropicModelClient(fakeApi(async () => message()).api));
    const buggy = { billing: real.billing, read: async () => Promise.reject(new TypeError('bug')) };
    const out = await runInboxOnce({ pool, files: diskStore(dir), masterKey: master, reader: buggy, log, batch: 20 });
    expect(out[item]).toBe('read_failed');
    expect(await row(item)).toMatchObject({ status: 'received', ai_reserved_model: OPUS });
    expect((await usageRows()).length).toBe(n);
    // Next round (the item is not due yet: back-off), the reservation is booked at its worst case.
    await runInboxOnce({ pool, files: diskStore(dir), masterKey: master, reader: buggy, log, batch: 20 });
    expect((await usageRows()).slice(n)).toMatchObject([{ input_tokens: 120_000, output_tokens: 4_000, outcome: 'echec', cost: String(WORST) }]);
    expect(await row(item)).toMatchObject({ ai_reserved_at: null });
    await t.asAdmin((q) => q(`UPDATE inbox_items SET status = 'rejected', decided_by = sender_user_id, decided_at = now(), next_attempt_at = NULL WHERE id = $1`, [item]));
  });

  it('fix 1: a later item of the round whose lease ran out before its call -> stale, no call, no reservation; claimed again next round', async () => {
    const i1 = await send('rep', [jpeg()]);
    const i2 = await send('rep', [jpeg()]);
    const n = (await usageRows()).length;
    const a = fakeApi(async () => {
      // The first call takes long: every claimed item not reserved yet sees its lease run out.
      await t.asAdmin((q) =>
        q(`UPDATE inbox_items SET next_attempt_at = now() - interval '1 second' WHERE id = ANY($1::uuid[]) AND ai_reserve_id IS NULL`, [[i1, i2]]),
      );
      return message({ content: [{ type: 'text', text: JSON.stringify(answer(`F-${randomUUID().slice(0, 6)}`)) }] });
    });
    const out = await run(a.api);
    expect(a.calls).toHaveLength(1);
    expect([out[i1], out[i2]].filter((s) => s === 'stale')).toHaveLength(1);
    const late = out[i1] === 'stale' ? i1 : i2;
    expect(await row(late)).toMatchObject({ status: 'reading', ai_reserve_id: null });
    expect((await usageRows()).length).toBe(n + 1);
    // Next round: claimed again (attempt 2) and read once.
    const b = fakeApi(async () => message({ content: [{ type: 'text', text: JSON.stringify(answer(`F-${randomUUID().slice(0, 6)}`)) }] }));
    expect((await run(b.api))[late]).not.toBe('stale');
    expect(b.calls).toHaveLength(1);
    expect(await row(late)).toMatchObject({ attempts: 2 });
  });

  it('fix 1: a call that outlives its lease (forced here) is still counted with its real tokens; the item is applied once', async () => {
    const item = await send('rep', [jpeg()]);
    const n = (await usageRows()).length;
    const other = fakeApi(async () => message({ content: [{ type: 'text', text: JSON.stringify(answer(`F-${randomUUID().slice(0, 6)}`)) }] }));
    let otherOut: Record<string, string> = {};
    const a = fakeApi(async () => {
      // During A's call: A's lease runs out and worker B claims the item (A's reservation is booked at its worst case).
      await t.asAdmin((q) => q(`UPDATE inbox_items SET next_attempt_at = now() - interval '1 second' WHERE id = $1`, [item]));
      otherOut = await run(other.api);
      return message({ content: [{ type: 'text', text: JSON.stringify(answer(`F-${randomUUID().slice(0, 6)}`)) }] });
    });
    const out = await run(a.api);
    const after = (await usageRows()).slice(n);
    // Both calls billed, both counted with real tokens; A's worst-case estimate was replaced, not added.
    expect(other.calls).toHaveLength(1);
    expect(after).toMatchObject([
      { input_tokens: 3000, outcome: 'ok' },
      { input_tokens: 3000, outcome: 'ok' },
    ]);
    // B applied; A's late answer finds the item no longer reading: stale.
    expect(out[item]).toBe('stale');
    expect(['proposed', 'needs_check', 'drafted']).toContain(otherOut[item]);
  });
});

describe('config', () => {
  const base = { DATABASE_URL: 'postgres://x/y', PIN_PEPPER: 'p'.repeat(40), FILES_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'), WEB_ORIGINS: 'https://app.mosaid.ma' };
  it('off by default; claude needs the key (the error names the variable, never the key)', () => {
    expect(loadConfig(base).inboxReader).toBe('off');
    expect(() => loadConfig({ ...base, INBOX_READER: 'claude' })).toThrow(/INBOX_READER/);
    expect(() => loadConfig({ ...base, INBOX_READER: 'claude', ANTHROPIC_API_KEY: '  ' })).toThrow(/INBOX_READER/);
    expect(loadConfig({ ...base, INBOX_READER: 'claude', ANTHROPIC_API_KEY: FAKE_KEY, NODE_ENV: 'production', PORTAL_DATABASE_URL: 'postgres://erp_portal:x@db:5432/erp' }).inboxReader).toBe('claude');
    try {
      loadConfig({ ...base, INBOX_READER: 'gemini', ANTHROPIC_API_KEY: FAKE_KEY });
      throw new Error('should refuse');
    } catch (e) {
      expect((e as Error).message).toMatch(/INBOX_READER/);
      expect((e as Error).message).not.toContain(FAKE_KEY);
    }
  });
});
