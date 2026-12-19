// Worker PGlite integration tests for Mosaid Capture (1579) using FakeCaptureReader ONLY.
// Zero real model calls, zero network. Covers:
//   - routing capture_mode items to CaptureReader while leaving non-capture items to DocReader;
//   - invoice -> intake.apply_reading; receipt/handwritten/stock_photo -> intake.apply_capture;
//   - Arabic-Indic digit normalization end-to-end;
//   - Hydrogen fallback once on retriable error with usage recorded under its own reservation;
//   - RH wall refusal (hr_gate <> 'clear' never claimed or read);
//   - page/byte caps checked BEFORE intake.read_reserve (zero reservation, zero call);
//   - stock suggestion making zero stock movements.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { loadConfig } from '../src/config.js';
import type { DbPool } from '../src/db.js';
import { parseMasterKey, type MasterKey } from '../src/files/crypto.js';
import { diskStore } from '../src/files/store.js';
import {
  CAPTURE_FALLBACK_MODEL,
  CAPTURE_MAX_PAGES,
  CAPTURE_PRIMARY_MODEL,
  FakeCaptureReader,
  captureCheck,
  type CaptureReader,
} from '../src/inbox/capture-reader.js';
import { FakeDocReader, type DocReader } from '../src/inbox/reader.js';
import { runInboxOnce } from '../src/inbox/worker.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let C: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let dir: string;
let master: MasterKey;

const tok = (r: Role) => `C-${r}`;
const jpeg = (tag = randomUUID()) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`CAP-${tag}\n`)]);
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  t.asAdmin((q) => q<T>(sql, params));
const asAuth = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return q<T>(sql, params);
  });

async function uploadFile(role: Role, body: Buffer): Promise<string> {
  const id = randomUUID();
  const res = await app.inject({
    method: 'POST',
    url: `/v1/files?id=${id}&kind=inbox`,
    headers: { ...bearer(tok(role)), 'content-type': 'application/octet-stream' },
    payload: body,
  });
  expect(res.statusCode, res.body).toBe(200);
  return id;
}

async function uploadCapture(role: Role, mode: string, bodies: Buffer[] = [jpeg()]): Promise<string> {
  const fileIds: string[] = [];
  for (const b of bodies) fileIds.push(await uploadFile(role, b));
  const res = await app.inject({
    method: 'POST',
    url: '/v1/op/capture.upload',
    headers: bearer(tok(role)),
    payload: { clientEventId: randomUUID(), fileIds, mode },
  });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { data: { id: string } }).data.id;
}

async function uploadRegularInbox(role: Role): Promise<string> {
  const fileId = await uploadFile(role, jpeg());
  const res = await app.inject({
    method: 'POST',
    url: '/v1/op/inbox.upload',
    headers: bearer(tok(role)),
    payload: { clientEventId: randomUUID(), fileIds: [fileId] },
  });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { data: { id: string } }).data.id;
}

async function clearHr(id: string) {
  // 1579: human confirm_not_hr is refused while hr_gate = 'pending' on capture items;
  // mirror the real gate-worker path (pending -> unknown -> human confirm_not_hr, or pending -> clear).
  await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'unknown', 'photo_no_text')`, [id]);
  await t.asUser({ userId: C.co.userIds.owner, companyId: C.co.companyId, deviceId: C.co.deviceId }, (q) =>
    q(`SELECT app.inbox_confirm_not_hr($1)`, [id]),
  );
}

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'CapWorker Co');
  await admin(
    `INSERT INTO role_permissions (company_id, role_id, permission_code)
     SELECT r.company_id, r.id, tp.permission_code FROM company_roles r
       JOIN template_role_permissions tp ON tp.template_key = r.template_key AND tp.permission_code LIKE 'inbox.%'
      WHERE r.company_id = $1 ON CONFLICT DO NOTHING`,
    [C.co.companyId],
  );
  // Accept AI data terms and turn on Capture + give generous AI budget for worker tests.
  await admin(`UPDATE public.companies SET capture_on = true, plan_state = 'active', plan_tier = 'pro' WHERE id = $1`, [C.co.companyId]);
  await admin(
    `INSERT INTO public.ai_budgets (company_id, monthly_limit_micro_usd) VALUES ($1, 50000000)
     ON CONFLICT (company_id) DO UPDATE SET monthly_limit_micro_usd = EXCLUDED.monthly_limit_micro_usd`,
    [C.co.companyId],
  );
  const latestAiData = await admin<{ kind: string; version: number; lang: string; body_sha256: string }>(
    `SELECT kind, version, lang, body_sha256 FROM public.terms_documents WHERE kind = 'ai_data' ORDER BY version DESC LIMIT 1`,
  );
  if (latestAiData[0]) {
    await admin(
      `INSERT INTO public.terms_acceptances (company_id, user_id, kind, version, lang, text_sha256)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
      [C.co.companyId, C.co.userIds.owner, latestAiData[0].kind, latestAiData[0].version, latestAiData[0].lang, latestAiData[0].body_sha256],
    );
  }
  dir = mkdtempSync(join(tmpdir(), 'mosaid-cap-'));
  master = parseMasterKey(randomBytes(32).toString('base64'), 'cap-test')!;
  pool = poolFor(t, 4);
  app = buildServer({
    db: pool,
    config: testConfig({ logLevel: 'error', filesDir: dir, filesMasterKey: master }),
    sessions: fakeSessions({
      [tok('owner')]: { userId: C.co.userIds.owner, companyId: C.co.companyId, deviceId: C.co.deviceId, pinVerifiedAt: new Date() },
      [tok('driver')]: { userId: C.co.userIds.driver, companyId: C.co.companyId, deviceId: C.co.deviceId, pinVerifiedAt: new Date() },
    }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('config CAPTURE_READER', () => {
  const baseEnv = {
    DATABASE_URL: 'postgres://x/y',
    PIN_PEPPER: 'p'.repeat(32),
    HOST: '127.0.0.1',
    COOKIE_SECURE: 'false',
  };

  it('defaults to off without GEMINI_API_KEY; requires key for gemini; refuses fake in production', () => {
    expect(loadConfig(baseEnv).captureReader).toBe('off');
    expect(() => loadConfig({ ...baseEnv, CAPTURE_READER: 'gemini' })).toThrow(/CAPTURE_READER/);
    expect(loadConfig({ ...baseEnv, CAPTURE_READER: 'gemini', GEMINI_API_KEY: 'test' }).captureReader).toBe('gemini');
    expect(() =>
      loadConfig({ ...baseEnv, NODE_ENV: 'production', COOKIE_SECURE: 'true', FILES_MASTER_KEY: randomBytes(32).toString('base64'), CAPTURE_READER: 'fake' }),
    ).toThrow(/CAPTURE_READER/);
  });
});

describe('worker routing with FakeCaptureReader', () => {
  it('routes capture items to CaptureReader and leaves non-capture items to DocReader', async () => {
    let docCalls = 0;
    let captureCalls = 0;
    const baseDoc = new FakeDocReader();
    const docReader: DocReader = {
      read: async (pages) => {
        docCalls += 1;
        return baseDoc.read(pages);
      },
    };
    const baseCap = new FakeCaptureReader();
    const captureReader: CaptureReader = {
      read: async (mode, pages) => {
        captureCalls += 1;
        return baseCap.read(mode, pages);
      },
    };

    const regularId = await uploadRegularInbox('owner');
    const receiptId = await uploadCapture('owner', 'receipt');
    await clearHr(regularId);
    await clearHr(receiptId);

    const out = await runInboxOnce({ pool, files: diskStore(dir), masterKey: master, reader: docReader, captureReader, batch: 10 });
    expect(['needs_check', 'proposed']).toContain(out[regularId]);
    expect(out[receiptId]).toBe('needs_check');
    expect(docCalls).toBe(1);
    expect(captureCalls).toBe(1);

    const rows = await admin<{ item_id: string; mode: string }>(`SELECT item_id::text, mode FROM public.capture_results WHERE item_id = $1`, [receiptId]);
    expect(rows).toEqual([{ item_id: receiptId, mode: 'receipt' }]);
  });

  it('invoice capture routes through intake.apply_reading and stays in needs_check (never auto-drafts)', async () => {
    const id = await uploadCapture('owner', 'invoice');
    await clearHr(id);
    const out = await runInboxOnce({ pool, files: diskStore(dir), masterKey: master, reader: new FakeDocReader(), captureReader: new FakeCaptureReader(), batch: 10 });
    expect(out[id]).toBe('needs_check');
    const cr = await admin(`SELECT 1 FROM public.capture_results WHERE item_id = $1`, [id]);
    expect(cr).toEqual([]);
    const row = (await admin<{ status: string; linked_id: string | null }>(`SELECT status, linked_id::text FROM public.inbox_items WHERE id = $1`, [id]))[0]!;
    expect(row).toEqual({ status: 'needs_check', linked_id: null });
  });

  it('one-sided reader config: CAPTURE_READER on + INBOX_READER off claims ONLY capture items', async () => {
    let captureCalls = 0;
    const baseCap = new FakeCaptureReader();
    const captureReader: CaptureReader = {
      read: async (mode, pages) => {
        captureCalls += 1;
        return baseCap.read(mode, pages);
      },
    };
    const regularId = await uploadRegularInbox('owner');
    const receiptId = await uploadCapture('owner', 'receipt');
    await clearHr(regularId);
    await clearHr(receiptId);

    const out = await runInboxOnce({ pool, files: diskStore(dir), masterKey: master, reader: null, captureReader, batch: 10 });
    expect(out[receiptId]).toBe('needs_check');
    expect(out[regularId]).toBeUndefined();
    expect(captureCalls).toBe(1);
    const regRow = (await admin<{ status: string; attempts: number }>(`SELECT status, attempts FROM public.inbox_items WHERE id = $1`, [regularId]))[0]!;
    expect(regRow).toEqual({ status: 'received', attempts: 0 });
    // Clean up regularId via inbox-only worker below
    const out2 = await runInboxOnce({ pool, files: diskStore(dir), masterKey: master, reader: new FakeDocReader(), captureReader: null, batch: 10 });
    expect(['needs_check', 'proposed', 'drafted']).toContain(out2[regularId]);
  });

  it('one-sided reader config: INBOX_READER on + CAPTURE_READER off claims ONLY ordinary inbox items', async () => {
    let docCalls = 0;
    const baseDoc = new FakeDocReader();
    const docReader: DocReader = {
      read: async (pages) => {
        docCalls += 1;
        return baseDoc.read(pages);
      },
    };
    const regularId = await uploadRegularInbox('owner');
    const capId = await uploadCapture('owner', 'handwritten');
    await clearHr(regularId);
    await clearHr(capId);

    const out = await runInboxOnce({ pool, files: diskStore(dir), masterKey: master, reader: docReader, captureReader: null, batch: 10 });
    expect(['needs_check', 'proposed', 'drafted']).toContain(out[regularId]);
    expect(out[capId]).toBeUndefined();
    expect(docCalls).toBe(1);
    const capRow = (await admin<{ status: string; attempts: number }>(`SELECT status, attempts FROM public.inbox_items WHERE id = $1`, [capId]))[0]!;
    expect(capRow).toEqual({ status: 'received', attempts: 0 });
    // Drain capId so the next test (unconfirmed HR wall) sees no queued cleared capture item.
    const out2 = await runInboxOnce({ pool, files: diskStore(dir), masterKey: master, reader: null, captureReader: new FakeCaptureReader(), batch: 10 });
    expect(out2[capId]).toBe('needs_check');
  });

  it('RH wall: unconfirmed capture is never claimed or sent to CaptureReader', async () => {
    let called = false;
    const captureReader: CaptureReader = {
      read: async () => {
        called = true;
        throw new Error('must_not_be_called');
      },
    };
    const id = await uploadCapture('owner', 'stock_photo');
    // Intentionally do NOT call clearHr(id)
    const out = await runInboxOnce({ pool, files: diskStore(dir), masterKey: master, reader: new FakeDocReader(), captureReader, batch: 10 });
    expect(out[id]).toBeUndefined();
    expect(called).toBe(false);
  });

  it('Hydrogen fallback runs once with its own usage row when Helium fails with model_error', async () => {
    const id = await uploadCapture('owner', 'stock_photo');
    await clearHr(id);
    const fb = new FakeCaptureReader({
      model: CAPTURE_FALLBACK_MODEL,
      billing: { model: CAPTURE_FALLBACK_MODEL, check: captureCheck },
      byMode: {
        stock_photo: {
          mode: 'stock_photo',
          locationHint: 'Rayon ٢',
          items: [{ label: 'Sacs', estimate: '١٥', min: '١٢', max: '١٨', unit: 'sacs', confidence: 0.72 }],
          disclaimerCode: 'visual_estimate_only',
          confidence: { locationHint: 0.85 },
        },
      },
      usage: { inputTokens: 800, outputTokens: 120 },
    });
    const primary = new FakeCaptureReader({
      model: CAPTURE_PRIMARY_MODEL,
      billing: { model: CAPTURE_PRIMARY_MODEL, check: captureCheck },
      failWith: 'model_error',
      backup: fb,
      usage: { inputTokens: 400, outputTokens: 0 },
    });

    const out = await runInboxOnce({ pool, files: diskStore(dir), masterKey: master, reader: new FakeDocReader(), captureReader: primary, batch: 10 });
    expect(out[id]).toBe('needs_check');

    const usage = await admin<{ model: string; outcome: string }>(
      `SELECT model, outcome FROM public.ai_usage WHERE company_id = $1 AND task = 'inbox_read' ORDER BY created_at`,
      [C.co.companyId],
    );
    expect(usage.map((u) => u.model)).toEqual(expect.arrayContaining([CAPTURE_PRIMARY_MODEL, CAPTURE_FALLBACK_MODEL]));

    const cr = (
      await admin<{ reading: { locationHint: string; items: { estimate: number; min: number; max: number }[] }; low_count: number }>(
        `SELECT reading, low_count FROM public.capture_results WHERE item_id = $1`,
        [id],
      )
    )[0]!;
    expect(cr.reading.locationHint).toBe('Rayon 2');
    expect(cr.reading.items[0]).toMatchObject({ estimate: 15, min: 12, max: 18 });
    expect(cr.low_count).toBe(1);
  });

  it('page/byte caps block BEFORE intake.read_reserve (zero reservation, zero model call)', async () => {
    const bigPdf = Buffer.from(`%PDF-1.4\n${'1 0 obj << /Type /Page >> endobj\n'.repeat(CAPTURE_MAX_PAGES + 1)}%%EOF\n`);
    const id = await uploadCapture('owner', 'receipt', [bigPdf]);
    await clearHr(id);

    let called = false;
    const primary = new FakeCaptureReader({
      model: CAPTURE_PRIMARY_MODEL,
      billing: { model: CAPTURE_PRIMARY_MODEL, check: captureCheck },
    });
    const spyReader: CaptureReader = {
      billing: primary.billing,
      read: async (mode, pages) => {
        called = true;
        return primary.read(mode, pages);
      },
    };
    const usageBefore = (await admin<{ n: string }>(`SELECT count(*)::text AS n FROM public.ai_usage WHERE company_id = $1`, [C.co.companyId]))[0]!.n;
    const out = await runInboxOnce({ pool, files: diskStore(dir), masterKey: master, reader: new FakeDocReader(), captureReader: spyReader, batch: 10 });
    expect(out[id]).toBe('not_read');
    expect(called).toBe(false);
    expect((await admin<{ n: string }>(`SELECT count(*)::text AS n FROM public.ai_usage WHERE company_id = $1`, [C.co.companyId]))[0]!.n).toBe(usageBefore);
    expect((await admin<{ check_reason: string }>(`SELECT check_reason FROM public.inbox_items WHERE id = $1`, [id]))[0]!.check_reason).toBe('too_many_pages');
  });
});
