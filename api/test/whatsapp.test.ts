// Capture Slice 2 — WhatsApp provider, media validation, and webhook HTTP integration tests.
// Uses FakeWhatsAppProvider (and injected mock fetch for CloudWhatsAppProvider unit checks) ONLY:
// ZERO real Meta HTTP calls!
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { decryptStream, MAGIC, parseMasterKey, unwrapKey, type MasterKey } from '../src/files/crypto.js';
import { diskStore } from '../src/files/store.js';
import type { MalwareScanner } from '../src/inbox/clamav.js';
import { WHATSAPP_MAX_MEDIA_BYTES, validateWhatsAppMedia, WhatsAppMediaError } from '../src/whatsapp/media.js';
import {
  CloudWhatsAppProvider,
  FakeWhatsAppProvider,
  loadWhatsAppEnvConfig,
  META_GRAPH_BASE_URL,
  WhatsAppProviderError,
} from '../src/whatsapp/provider.js';
import {
  detectCaptureMode,
  extractInboundMediaMessages,
  normalizeWaPhoneE164,
  registerWhatsAppWebhookRoutes,
  timingSafeEqualStrings,
  verifyMetaSignature,
  WHATSAPP_WEBHOOK_ROUTE,
} from '../src/whatsapp/webhook.js';
import { poolFor } from './helpers.js';

const TEST_VERIFY_TOKEN = 'wa-verify-token-test-0123456789';
const TEST_APP_SECRET = 'wa-app-secret-test-0123456789abcdef';
const TEST_ACCESS_TOKEN = 'wa-access-token-never-logged-secret';
const TEST_PHONE_NUMBER_ID = '123456789012345';

const VALID_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('test-jpeg-receipt-body')]);
const VALID_PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('png-body')]);
const VALID_WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.from('vp8-body')]);
const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n', 'latin1');
const SPOOFED_HTML = Buffer.from('<!doctype html><html><script>alert(1)</script></html>', 'utf8');

function signMeta(raw: Buffer | string, secret: string = TEST_APP_SECRET): string {
  const buf = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw;
  return `sha256=${createHmac('sha256', secret).update(buf).digest('hex')}`;
}

function makeMediaWebhookPayload(opts: {
  id: string;
  from: string;
  mediaId: string;
  type?: 'image' | 'document';
  caption?: string;
}): string {
  const mediaField = opts.type ?? 'image';
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba-1',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              messages: [
                {
                  id: opts.id,
                  from: opts.from,
                  timestamp: '1700000000',
                  type: mediaField,
                  [mediaField]: {
                    id: opts.mediaId,
                    ...(opts.caption !== undefined ? { caption: opts.caption } : {}),
                  },
                },
              ],
            },
          },
        ],
      },
    ],
  });
}

describe('WhatsApp env config & provider adapters (zero real Meta calls)', () => {
  it('reads env vars by name only and collapses blank values to undefined', () => {
    const cfg = loadWhatsAppEnvConfig({
      WHATSAPP_VERIFY_TOKEN: `  ${TEST_VERIFY_TOKEN}  `,
      WHATSAPP_APP_SECRET: '',
      WHATSAPP_ACCESS_TOKEN: '   ',
      WHATSAPP_PHONE_NUMBER_ID: TEST_PHONE_NUMBER_ID,
    });
    expect(cfg).toEqual({
      verifyToken: TEST_VERIFY_TOKEN,
      appSecret: undefined,
      accessToken: undefined,
      phoneNumberId: TEST_PHONE_NUMBER_ID,
    });
    expect(META_GRAPH_BASE_URL).toBe('https://graph.facebook.com/v21.0/');
  });

  it('CloudWhatsAppProvider pins graph.facebook.com/v21.0, validates URLs, caps bytes, and never leaks secrets', async () => {
    const requestedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(u);
      if (u === `${META_GRAPH_BASE_URL}media-ok`) {
        return new Response(
          JSON.stringify({ url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1', mime_type: 'image/jpeg' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (u.startsWith('https://lookaside.fbsbx.com/')) {
        return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }
      if (u === `${META_GRAPH_BASE_URL}media-ssrf`) {
        return new Response(JSON.stringify({ url: 'http://169.254.169.254/latest/meta-data/' }), { status: 200 });
      }
      if (u === `${META_GRAPH_BASE_URL}media-big`) {
        return new Response(
          JSON.stringify({ url: 'https://lookaside.fbsbx.com/big', mime_type: 'image/jpeg' }),
          { status: 200 },
        );
      }
      if (u === `${META_GRAPH_BASE_URL}${TEST_PHONE_NUMBER_ID}/messages`) {
        return new Response(JSON.stringify({ messages: [{ id: 'wamid.sent.1' }] }), { status: 200 });
      }
      return new Response('secret-upstream-body', { status: 500 });
    };

    const provider = new CloudWhatsAppProvider({
      accessToken: TEST_ACCESS_TOKEN,
      phoneNumberId: TEST_PHONE_NUMBER_ID,
      fetchFn: mockFetch,
    });

    const dl = await provider.downloadMedia('media-ok', WHATSAPP_MAX_MEDIA_BYTES, new AbortController().signal);
    expect(dl.bytes.equals(VALID_JPEG)).toBe(true);
    expect(requestedUrls[0]).toBe(`${META_GRAPH_BASE_URL}media-ok`);

    // SSRF guard rejects non-Meta / non-HTTPS media URL
    await expect(
      provider.downloadMedia('media-ssrf', WHATSAPP_MAX_MEDIA_BYTES, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'unsafe_media_url' });

    // Invalid media ID rejected before network call
    await expect(
      provider.downloadMedia('../../secret', WHATSAPP_MAX_MEDIA_BYTES, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'invalid_media_id' });

    // Error messages never contain access token
    try {
      await provider.downloadMedia('media-err', WHATSAPP_MAX_MEDIA_BYTES, new AbortController().signal);
      throw new Error('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(WhatsAppProviderError);
      expect((err as Error).message).not.toContain(TEST_ACCESS_TOKEN);
      expect((err as Error).message).toBe('upstream_error');
    }

    // Slice 3 sendTemplate hook posts to fixed Graph v21.0 endpoint
    const sent = await provider.sendTemplate(
      { toE164: '+212612345678', templateName: 'payment_reminder_d3', languageCode: 'fr' },
      new AbortController().signal,
    );
    expect(sent.providerMessageId).toBe('wamid.sent.1');
    expect(requestedUrls[requestedUrls.length - 1]).toBe(`${META_GRAPH_BASE_URL}${TEST_PHONE_NUMBER_ID}/messages`);
  });

  it('FakeWhatsAppProvider enforces streaming byte cap and records calls', async () => {
    const fake = new FakeWhatsAppProvider();
    fake.seedMedia('big', { bytes: Buffer.alloc(64, 0xff), reportedMime: 'image/jpeg', chunkSize: 16 });
    await expect(fake.downloadMedia('big', 32, new AbortController().signal)).rejects.toMatchObject({
      code: 'media_too_large',
    });
    expect(fake.sentTemplates).toEqual([]);
  });
});

describe('WhatsApp media validation (magic bytes, >5 MB, ClamAV)', () => {
  it('accepts JPEG, PNG, WebP, and PDF by magic bytes', async () => {
    expect((await validateWhatsAppMedia(VALID_JPEG)).mime).toBe('image/jpeg');
    expect((await validateWhatsAppMedia(VALID_PNG)).mime).toBe('image/png');
    expect((await validateWhatsAppMedia(VALID_WEBP)).mime).toBe('image/webp');
    expect((await validateWhatsAppMedia(VALID_PDF)).mime).toBe('application/pdf');
  });

  it('rejects spoofed Content-Type payloads, empty buffers, and >5 MB files', async () => {
    await expect(validateWhatsAppMedia(SPOOFED_HTML)).rejects.toMatchObject({ code: 'unsupported_media_type' });
    await expect(validateWhatsAppMedia(Buffer.alloc(0))).rejects.toMatchObject({ code: 'empty_media' });
    const oversized = Buffer.concat([VALID_JPEG, Buffer.alloc(WHATSAPP_MAX_MEDIA_BYTES + 1 - VALID_JPEG.length)]);
    await expect(validateWhatsAppMedia(oversized)).rejects.toMatchObject({ code: 'media_too_large' });
  });

  it('passes through ClamAV hook (infected rejected, error fails closed)', async () => {
    const infectedScanner: MalwareScanner = {
      enabled: true,
      scan: async () => ({ status: 'infected', signature: 'Eicar-Test-Signature' }),
    };
    const errorScanner: MalwareScanner = {
      enabled: true,
      scan: async () => ({ status: 'error', reason: 'clamd_down' }),
    };
    await expect(validateWhatsAppMedia(VALID_JPEG, infectedScanner)).rejects.toMatchObject({
      code: 'infected_file',
    });
    await expect(validateWhatsAppMedia(VALID_JPEG, errorScanner)).rejects.toBeInstanceOf(WhatsAppMediaError);
    await expect(validateWhatsAppMedia(VALID_JPEG, errorScanner)).rejects.toMatchObject({
      code: 'scanner_unavailable',
    });
  });
});

describe('WhatsApp webhook pure helpers', () => {
  it('verifies Meta X-Hub-Signature-256 over exact raw bytes', () => {
    const raw = Buffer.from('{"a": 1}', 'utf8');
    const sig = signMeta(raw);
    expect(verifyMetaSignature(raw, sig, TEST_APP_SECRET)).toBe(true);
    expect(verifyMetaSignature(Buffer.from('{"a":1}', 'utf8'), sig, TEST_APP_SECRET)).toBe(false);
    expect(verifyMetaSignature(raw, signMeta(raw, 'wrong-secret'), TEST_APP_SECRET)).toBe(false);
    expect(verifyMetaSignature(raw, undefined, TEST_APP_SECRET)).toBe(false);
    expect(verifyMetaSignature(raw, 'sha256=nothex', TEST_APP_SECRET)).toBe(false);
    expect(verifyMetaSignature(raw, sig.toUpperCase(), TEST_APP_SECRET)).toBe(false);
    expect(timingSafeEqualStrings('abc', 'abc')).toBe(true);
    expect(timingSafeEqualStrings('abc', 'abcd')).toBe(false);
  });

  it('detects capture mode from FR/EN/AR captions and defaults to receipt', () => {
    expect(detectCaptureMode(null)).toBe('receipt');
    expect(detectCaptureMode('Ticket essence')).toBe('receipt');
    expect(detectCaptureMode('Facture fournisseur XYZ')).toBe('invoice');
    expect(detectCaptureMode('INVOICE #42')).toBe('invoice');
    expect(detectCaptureMode('فاتورة المورد')).toBe('invoice');
    expect(detectCaptureMode('Stock étagère A')).toBe('stock_photo');
    expect(detectCaptureMode('صورة مخزون')).toBe('stock_photo');
    expect(detectCaptureMode('Note manuscrite chantier')).toBe('handwritten');
    expect(detectCaptureMode('ملاحظة مهمة')).toBe('handwritten');
  });

  it('normalizes phone numbers to E.164 and extracts media messages only', () => {
    expect(normalizeWaPhoneE164('212612345678')).toBe('+212612345678');
    expect(normalizeWaPhoneE164('+212 6 12 34 56 78')).toBe('+212612345678');
    expect(normalizeWaPhoneE164('00212612345678')).toBe('+212612345678');
    expect(normalizeWaPhoneE164('123')).toBeNull();
    expect(normalizeWaPhoneE164('abc')).toBeNull();

    const parsed = extractInboundMediaMessages({
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                statuses: [{ id: 'wamid.status', status: 'delivered' }],
                messages: [
                  { id: 'wamid.txt', from: '212612345678', type: 'text', text: { body: 'bonjour' } },
                  { id: 'wamid.img', from: '212612345678', type: 'image', image: { id: 'm1', caption: 'facture' } },
                  { id: 'wamid.doc', from: '212612345678', type: 'document', document: { id: 'm2' } },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(parsed).toEqual([
      { providerMessageId: 'wamid.img', senderPhoneE164: '+212612345678', mediaId: 'm1', caption: 'facture' },
      { providerMessageId: 'wamid.doc', senderPhoneE164: '+212612345678', mediaId: 'm2', caption: null },
    ]);
  });
});

describe('WhatsApp webhook HTTP + PGlite integration (FakeWhatsAppProvider only)', () => {
  let t: TestDb;
  let co: InvoicingCo;
  let filesDir: string;
  let masterKey: MasterKey;
  let fakeProvider: FakeWhatsAppProvider;
  const senderPhone = '+212612000111';

  async function buildWebhookApp(over: {
    verifyToken?: string;
    appSecret?: string;
    scanner?: MalwareScanner;
  } = {}) {
    const app = Fastify({ logger: false });
    registerWhatsAppWebhookRoutes(app, {
      pool: poolFor(t, 2),
      files: diskStore(filesDir),
      masterKey,
      provider: fakeProvider,
      verifyToken: 'verifyToken' in over ? over.verifyToken : TEST_VERIFY_TOKEN,
      appSecret: 'appSecret' in over ? over.appSecret : TEST_APP_SECRET,
      scanner: over.scanner,
    });
    await app.ready();
    return app;
  }

  beforeAll(async () => {
    t = await createTestDb();
    co = await seedInvoicing(t, 'co-wa-api');
    filesDir = mkdtempSync(join(tmpdir(), 'mosaid-wa-test-'));
    masterKey = parseMasterKey(randomBytes(32).toString('base64'), 'k1')!;
    fakeProvider = new FakeWhatsAppProvider();

    // Simulate S1A migration 1579 columns for full end-to-end testing
    await t.asAdmin(async (q) => {
      await q(`ALTER TABLE public.companies ADD COLUMN capture_on boolean NOT NULL DEFAULT false`);
      await q(`ALTER TABLE public.inbox_items ADD COLUMN capture_mode text`);
      await q(`UPDATE public.companies SET capture_on = true WHERE id = $1::uuid`, [co.co.companyId]);
      await q(
        `INSERT INTO public.role_permissions (company_id, role_id, permission_code)
         SELECT m.company_id, m.role_id, 'inbox.submit'
           FROM public.memberships m
          WHERE m.company_id = $1::uuid AND m.user_id = $2::uuid
         ON CONFLICT DO NOTHING`,
        [co.co.companyId, co.co.userIds.ventes],
      );
    });

    await t.asUser(co.as('owner'), (q) =>
      q('SELECT app.whatsapp_sender_link_set($1::uuid, $2::text)', [co.co.userIds.ventes, senderPhone]),
    );
  });

  afterAll(async () => {
    await t.db.close();
    rmSync(filesDir, { recursive: true, force: true });
  });

  it('handles GET /webhooks/whatsapp handshake (503 unconfigured, 403 mismatch, 200 challenge)', async () => {
    const unconfigured = await buildWebhookApp({ verifyToken: undefined });
    const r503 = await unconfigured.inject({
      method: 'GET',
      url: `${WHATSAPP_WEBHOOK_ROUTE}?hub.mode=subscribe&hub.verify_token=${TEST_VERIFY_TOKEN}&hub.challenge=abc123`,
    });
    expect(r503.statusCode).toBe(503);
    await unconfigured.close();

    const app = await buildWebhookApp();
    const rBad = await app.inject({
      method: 'GET',
      url: `${WHATSAPP_WEBHOOK_ROUTE}?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=abc123`,
    });
    expect(rBad.statusCode).toBe(403);

    const rMode = await app.inject({
      method: 'GET',
      url: `${WHATSAPP_WEBHOOK_ROUTE}?hub.mode=unsubscribe&hub.verify_token=${TEST_VERIFY_TOKEN}&hub.challenge=abc123`,
    });
    expect(rMode.statusCode).toBe(403);

    const rOk = await app.inject({
      method: 'GET',
      url: `${WHATSAPP_WEBHOOK_ROUTE}?hub.mode=subscribe&hub.verify_token=${TEST_VERIFY_TOKEN}&hub.challenge=ch-98765`,
    });
    expect(rOk.statusCode).toBe(200);
    expect(rOk.body).toBe('ch-98765');
    expect(rOk.headers['cache-control']).toBe('no-store');
    await app.close();
  });

  it('fails closed 503 if secret unset, returns 401 on missing/bad HMAC, and 200 on non-media events', async () => {
    const body = makeMediaWebhookPayload({ id: 'wamid.sec.1', from: '212612000111', mediaId: 'm-ok' });

    const unconfigured = await buildWebhookApp({ appSecret: undefined });
    const r503 = await unconfigured.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(body) },
      payload: body,
    });
    expect(r503.statusCode).toBe(503);
    await unconfigured.close();

    const app = await buildWebhookApp();
    const rMissing = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json' },
      payload: body,
    });
    expect(rMissing.statusCode).toBe(401);

    const rBad = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(body, 'wrong-secret') },
      payload: body,
    });
    expect(rBad.statusCode).toBe(401);

    // Status callback ignored with 200 OK
    const statusBody = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ field: 'messages', value: { statuses: [{ id: 'wamid.st', status: 'read' }] } }] }],
    });
    const rStatus = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(statusBody) },
      payload: statusBody,
    });
    expect(rStatus.statusCode).toBe(200);
    await app.close();
  });

  it('returns silent 200 on unknown phone, spoofed Content-Type, and >5 MB media without storing anything', async () => {
    const app = await buildWebhookApp();
    fakeProvider.seedMedia('m-spoof', { bytes: SPOOFED_HTML, reportedMime: 'image/jpeg' });
    fakeProvider.seedMedia('m-huge', {
      bytes: Buffer.concat([VALID_JPEG, Buffer.alloc(WHATSAPP_MAX_MEDIA_BYTES + 10 - VALID_JPEG.length)]),
      reportedMime: 'image/jpeg',
      chunkSize: 512 * 1024,
    });

    const beforeDownloads = fakeProvider.downloadCalls.length;

    // Unknown phone -> silent 200, no download call
    const unknownBody = makeMediaWebhookPayload({ id: 'wamid.unk.1', from: '212699999999', mediaId: 'm-spoof' });
    const rUnknown = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(unknownBody) },
      payload: unknownBody,
    });
    expect(rUnknown.statusCode).toBe(200);
    expect(fakeProvider.downloadCalls.length).toBe(beforeDownloads);

    // Spoofed Content-Type: image/jpeg carrying HTML -> rejected before storage
    const spoofBody = makeMediaWebhookPayload({ id: 'wamid.spoof.1', from: '212612000111', mediaId: 'm-spoof' });
    const rSpoof = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(spoofBody) },
      payload: spoofBody,
    });
    expect(rSpoof.statusCode).toBe(200);

    // >5 MB media -> rejected by streaming byte cap before storage
    const hugeBody = makeMediaWebhookPayload({ id: 'wamid.huge.1', from: '212612000111', mediaId: 'm-huge' });
    const rHuge = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(hugeBody) },
      payload: hugeBody,
    });
    expect(rHuge.statusCode).toBe(200);

    const [counts] = await t.asAdmin((q) =>
      q<{ items: number; files: number }>(`
        SELECT (SELECT count(*)::int FROM public.inbox_items) AS items,
               (SELECT count(*)::int FROM public.files WHERE kind = 'inbox') AS files
      `),
    );
    expect(counts).toEqual({ items: 0, files: 0 });
    await app.close();
  });

  it('ingests encrypted WhatsApp media with hr_gate=pending, deduplicates retries, preserves RH wall, and decrypts cleanly', async () => {
    const app = await buildWebhookApp();
    fakeProvider.seedMedia('m-invoice-1', { bytes: VALID_PDF, reportedMime: 'application/octet-stream' });

    const body = makeMediaWebhookPayload({
      id: 'wamid.ok.001',
      from: '212612000111',
      mediaId: 'm-invoice-1',
      type: 'document',
      caption: 'Facture alpha',
    });

    const r1 = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(body) },
      payload: body,
    });
    expect(r1.statusCode, r1.body).toBe(200);
    const downloadsAfterFirst = fakeProvider.downloadCalls.length;

    // Duplicate retry -> 200 OK, skipped pre-download, no second DB row
    const r2 = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(body) },
      payload: body,
    });
    expect(r2.statusCode).toBe(200);
    expect(fakeProvider.downloadCalls.length).toBe(downloadsAfterFirst);

    const items = await t.asAdmin((q) =>
      q<{
        id: string;
        channel: string;
        hr_gate: string;
        capture_mode: string;
        external: boolean;
        sender_user_id: string;
        file_id: string;
        mime: string;
        enc: string;
        key_id: string;
        wrapped_key: string;
      }>(`
        SELECT i.id::text, i.channel, i.hr_gate, i.capture_mode, i.external, i.sender_user_id::text,
               f.id::text AS file_id, f.mime, f.enc, f.key_id::text, k.wrapped_key
          FROM public.inbox_items i
          JOIN public.inbox_item_files x ON x.company_id = i.company_id AND x.item_id = i.id
          JOIN public.files f ON f.company_id = x.company_id AND f.id = x.file_id
          JOIN public.company_file_keys k ON k.company_id = f.company_id AND k.id = f.key_id
         WHERE i.company_id = $1::uuid
      `, [co.co.companyId]),
    );
    expect(items).toHaveLength(1);
    const item = items[0]!;
    expect(item).toMatchObject({
      channel: 'whatsapp',
      hr_gate: 'pending',
      capture_mode: 'invoice',
      external: false,
      sender_user_id: co.co.userIds.ventes,
      mime: 'application/pdf',
      enc: 'aesgcm-v1',
    });

    // Blob on disk is encrypted (MSDRV1 header, never plaintext PDF)
    const blobPath = join(filesDir, co.co.companyId, item.file_id);
    const rawOnDisk = readFileSync(blobPath);
    expect(rawOnDisk.subarray(0, MAGIC.length).equals(MAGIC)).toBe(true);
    expect(rawOnDisk.includes(Buffer.from('%PDF-1.4'))).toBe(false);

    // Decrypt round-trip matches original bytes exactly
    const dk = unwrapKey(masterKey, co.co.companyId, item.key_id, item.wrapped_key);
    async function* encStream() {
      yield rawOnDisk;
    }
    const plainChunks: Buffer[] = [];
    for await (const c of decryptStream(encStream(), dk, item.file_id)) plainChunks.push(c);
    expect(Buffer.concat(plainChunks).equals(VALID_PDF)).toBe(true);

    // RH wall preserved: intake.next_jobs must NOT claim hr_gate = 'pending' item
    const claimed = await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_auth');
      return q<{ item_id: string }>('SELECT item_id::text FROM intake.next_jobs(10)');
    });
    expect(claimed).toEqual([]);

    // Slice 3 sendTemplate hook is NEVER called in Slice 2
    expect(fakeProvider.sentTemplates).toEqual([]);

    // No orphan temp files remain
    const tmpDir = join(filesDir, '.tmp');
    expect(readdirSync(tmpDir)).toEqual([]);

    await app.close();
  });

  it('fails closed 503 when ClamAV scanner errors during webhook ingest', async () => {
    const downScanner: MalwareScanner = {
      enabled: true,
      scan: async () => ({ status: 'error', reason: 'clamd_down' }),
    };
    const app = await buildWebhookApp({ scanner: downScanner });
    fakeProvider.seedMedia('m-clam-err', { bytes: VALID_PNG, reportedMime: 'image/png' });
    const body = makeMediaWebhookPayload({ id: 'wamid.clam.err', from: '212612000111', mediaId: 'm-clam-err' });
    const res = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(body) },
      payload: body,
    });
    expect(res.statusCode).toBe(503);
    await app.close();
  });
});
