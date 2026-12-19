// Capture Slice 2 — WhatsApp provider, media validation, and webhook HTTP integration tests.
// Uses FakeWhatsAppProvider (and injected mock fetch for CloudWhatsAppProvider unit checks) ONLY:
// ZERO real Meta HTTP calls!
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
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
  extractInboundWebhookMessages,
  extractVerificationCode,
  keyedPhoneHash,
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
  phoneNumberId?: string;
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
              metadata: {
                phone_number_id: opts.phoneNumberId ?? TEST_PHONE_NUMBER_ID,
              },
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

function makeTextWebhookPayload(opts: {
  id: string;
  from: string;
  body: string;
  phoneNumberId?: string;
}): string {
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
              metadata: {
                phone_number_id: opts.phoneNumberId ?? TEST_PHONE_NUMBER_ID,
              },
              messages: [
                {
                  id: opts.id,
                  from: opts.from,
                  timestamp: '1700000000',
                  type: 'text',
                  text: { body: opts.body },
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

  it('detects capture mode from FR/EN/AR captions; uncaptioned PDF -> invoice, image -> handwritten', () => {
    expect(detectCaptureMode(null)).toBe('handwritten');
    expect(detectCaptureMode(null, 'image/jpeg')).toBe('handwritten');
    expect(detectCaptureMode(null, 'image/png')).toBe('handwritten');
    expect(detectCaptureMode('Voici une photo sans mot-clé', 'image/jpeg')).toBe('handwritten');
    expect(detectCaptureMode(null, 'application/pdf')).toBe('invoice');
    expect(detectCaptureMode('Document reçu ce matin', 'application/pdf')).toBe('receipt');
    expect(detectCaptureMode('Ticket essence')).toBe('receipt');
    expect(detectCaptureMode('reçu parking')).toBe('receipt');
    expect(detectCaptureMode('Recu taxi')).toBe('receipt');
    expect(detectCaptureMode('Carburant station')).toBe('receipt');
    expect(detectCaptureMode('Facture fournisseur XYZ')).toBe('invoice');
    expect(detectCaptureMode('INVOICE #42')).toBe('invoice');
    expect(detectCaptureMode('فاتورة المورد')).toBe('invoice');
    expect(detectCaptureMode('Stock étagère A')).toBe('stock_photo');
    expect(detectCaptureMode('صورة مخزون')).toBe('stock_photo');
    expect(detectCaptureMode('Note manuscrite chantier')).toBe('handwritten');
    expect(detectCaptureMode('ملاحظة مهمة')).toBe('handwritten');
  });

  it('uses keyed HMAC for phone log hashes and extracts verification codes', () => {
    const h1 = keyedPhoneHash('+212612345678', 'key-a');
    const h2 = keyedPhoneHash('+212612345678', 'key-b');
    expect(h1).toHaveLength(12);
    expect(h1).not.toBe(h2);

    expect(extractVerificationCode('MOSAID-a1b2c3d4')).toBe('MOSAID-A1B2C3D4');
    expect(extractVerificationCode('Bonjour voici mon code MOSAID-0123ABCD merci')).toBe('MOSAID-0123ABCD');
    expect(extractVerificationCode('bonjour')).toBeNull();
  });

  it('normalizes phone numbers to E.164, filters phone_number_id, and extracts media + verification messages', () => {
    expect(normalizeWaPhoneE164('212612345678')).toBe('+212612345678');
    expect(normalizeWaPhoneE164('+212 6 12 34 56 78')).toBe('+212612345678');
    expect(normalizeWaPhoneE164('00212612345678')).toBe('+212612345678');
    expect(normalizeWaPhoneE164('123')).toBeNull();
    expect(normalizeWaPhoneE164('abc')).toBeNull();

    const envelope = {
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: TEST_PHONE_NUMBER_ID },
                statuses: [{ id: 'wamid.status', status: 'delivered' }],
                messages: [
                  { id: 'wamid.txt', from: '212612345678', type: 'text', text: { body: 'bonjour' } },
                  { id: 'wamid.ver', from: '212612345678', type: 'text', text: { body: 'mosaid-deadbeef' } },
                  { id: 'wamid.img', from: '212612345678', type: 'image', image: { id: 'm1', caption: 'facture' } },
                  { id: 'wamid.doc', from: '212612345678', type: 'document', document: { id: 'm2' } },
                ],
              },
            },
          ],
        },
      ],
    };

    const parsedAll = extractInboundWebhookMessages(envelope, TEST_PHONE_NUMBER_ID);
    expect(parsedAll.media).toEqual([
      { providerMessageId: 'wamid.img', senderPhoneE164: '+212612345678', mediaId: 'm1', caption: 'facture' },
      { providerMessageId: 'wamid.doc', senderPhoneE164: '+212612345678', mediaId: 'm2', caption: null },
    ]);
    expect(parsedAll.verifications).toEqual([
      { providerMessageId: 'wamid.ver', senderPhoneE164: '+212612345678', code: 'MOSAID-DEADBEEF' },
    ]);

    expect(extractInboundMediaMessages(envelope, '999999999')).toEqual([]);
    expect(extractInboundWebhookMessages(envelope, '999999999').verifications).toEqual([]);
  });
});

describe('WhatsApp webhook HTTP + PGlite integration (FakeWhatsAppProvider only)', () => {
  let t: TestDb;
  let co: InvoicingCo;
  let filesDir: string;
  let masterKey: MasterKey;
  let fakeProvider: FakeWhatsAppProvider;
  const senderPhone = '+212612000111';

  let pendingVerifyCode = '';

  async function buildWebhookApp(over: {
    verifyToken?: string;
    appSecret?: string;
    phoneNumberId?: string;
    scanner?: MalwareScanner;
    withSibling?: boolean;
    logChunks?: string[];
  } = {}) {
    const logger = over.logChunks
      ? {
          level: 'warn',
          stream: new Writable({
            write(chunk, _enc, cb) {
              over.logChunks!.push(chunk.toString('utf8'));
              cb();
            },
          }),
        }
      : false;
    const app = Fastify({ logger });
    if (over.withSibling) {
      app.post('/sibling', async (req) => ({ parsed: req.body }));
    }
    registerWhatsAppWebhookRoutes(app, {
      pool: poolFor(t, 2),
      files: diskStore(filesDir),
      masterKey,
      provider: fakeProvider,
      verifyToken: 'verifyToken' in over ? over.verifyToken : TEST_VERIFY_TOKEN,
      appSecret: 'appSecret' in over ? over.appSecret : TEST_APP_SECRET,
      phoneNumberId: 'phoneNumberId' in over ? over.phoneNumberId : TEST_PHONE_NUMBER_ID,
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

    // Turn capture_on ON (columns come from 1579_capture.sql) and ensure inbox.submit
    await t.asAdmin(async (q) => {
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

    // Self-service link: ventes links their own phone
    const [created] = await t.asUser(co.as('ventes'), (q) =>
      q<{ r: { verifyCode: string; status: string; active: boolean } }>(
        'SELECT app.whatsapp_sender_link_set($1::uuid, $2::text) AS r',
        [co.co.userIds.ventes, senderPhone],
      ),
    );
    expect(created!.r.status).toBe('pending');
    expect(created!.r.active).toBe(false);
    pendingVerifyCode = created!.r.verifyCode;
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

    const logChunks: string[] = [];
    const app = await buildWebhookApp({ logChunks });
    const submittedBadToken = 'ZQXJ92-WRONG-TOKEN-7419';
    const rBad = await app.inject({
      method: 'GET',
      url: `${WHATSAPP_WEBHOOK_ROUTE}?hub.mode=subscribe&hub.verify_token=${submittedBadToken}&hub.challenge=abc123`,
    });
    expect(rBad.statusCode).toBe(403);

    // Logs must record verify_token_mismatch with ZERO characters from the submitted token
    const mismatchLogs = logChunks
      .join('')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.code === 'verify_token_mismatch');
    expect(mismatchLogs.length).toBe(1);
    const mismatchJson = JSON.stringify(mismatchLogs[0]);
    expect(mismatchLogs[0]).not.toHaveProperty('token');
    expect(mismatchJson).not.toContain('7419');
    expect(mismatchJson).not.toContain(submittedBadToken);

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

  it('encapsulates content-type parser and onSend hook without affecting sibling Fastify routes', async () => {
    const app = await buildWebhookApp({ withSibling: true });
    const res = await app.inject({
      method: 'POST',
      url: '/sibling',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ hello: 'world' }),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ parsed: { hello: 'world' } });
    expect(res.headers['cache-control']).toBeUndefined();
    await app.close();
  });

  it('requires proof-of-ownership code via webhook before accepting docs, and ignores wrong phone_number_id', async () => {
    const app = await buildWebhookApp();
    fakeProvider.seedMedia('m-before-verify', { bytes: VALID_JPEG, reportedMime: 'image/jpeg' });
    const downloadsStart = fakeProvider.downloadCalls.length;

    // Pending link cannot receive documents (silent 200, zero downloads)
    const pendingMedia = makeMediaWebhookPayload({
      id: 'wamid.pending.1',
      from: '212612000111',
      mediaId: 'm-before-verify',
    });
    const rPending = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(pendingMedia) },
      payload: pendingMedia,
    });
    expect(rPending.statusCode).toBe(200);
    expect(fakeProvider.downloadCalls.length).toBe(downloadsStart);

    // Wrong code -> silent 200, stays pending
    const badCodeBody = makeTextWebhookPayload({
      id: 'wamid.ver.bad',
      from: '212612000111',
      body: 'MOSAID-00000000',
    });
    const rBadCode = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(badCodeBody) },
      payload: badCodeBody,
    });
    expect(rBadCode.statusCode).toBe(200);

    // Valid code sent to WRONG phone_number_id -> silent 200, stays pending
    const wrongPhoneIdBody = makeTextWebhookPayload({
      id: 'wamid.ver.wrongid',
      from: '212612000111',
      body: pendingVerifyCode,
      phoneNumberId: '999999999999999',
    });
    const rWrongPhoneId = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(wrongPhoneIdBody) },
      payload: wrongPhoneIdBody,
    });
    expect(rWrongPhoneId.statusCode).toBe(200);

    const [stillPending] = await t.asAdmin((q) =>
      q<{ status: string; active: boolean }>(
        'SELECT status, active FROM public.whatsapp_sender_links WHERE company_id = $1::uuid AND phone_e164 = $2::text',
        [co.co.companyId, senderPhone],
      ),
    );
    expect(stillPending).toEqual({ status: 'pending', active: false });

    // Valid code from the RIGHT phone & RIGHT phone_number_id -> verifies & activates!
    const validCodeBody = makeTextWebhookPayload({
      id: 'wamid.ver.ok',
      from: '212612000111',
      body: `Code: ${pendingVerifyCode.toLowerCase()}`,
    });
    const rOk = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(validCodeBody) },
      payload: validCodeBody,
    });
    expect(rOk.statusCode).toBe(200);

    const [nowVerified] = await t.asAdmin((q) =>
      q<{ status: string; active: boolean; verify_code_hash: string | null }>(
        'SELECT status, active, verify_code_hash FROM public.whatsapp_sender_links WHERE company_id = $1::uuid AND phone_e164 = $2::text',
        [co.co.companyId, senderPhone],
      ),
    );
    expect(nowVerified).toEqual({ status: 'verified', active: true, verify_code_hash: null });
    await app.close();
  });

  it('returns silent 200 on unknown phone, wrong phone_number_id, spoofed Content-Type, and >5 MB media without storing anything', async () => {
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

    // Wrong phone_number_id on verified sender -> silent 200, no download call
    const wrongIdMedia = makeMediaWebhookPayload({
      id: 'wamid.wrongid.1',
      from: '212612000111',
      mediaId: 'm-spoof',
      phoneNumberId: '888888888888888',
    });
    const rWrongIdMedia = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(wrongIdMedia) },
      payload: wrongIdMedia,
    });
    expect(rWrongIdMedia.statusCode).toBe(200);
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

  it('maps uncaptioned PDF -> invoice and uncaptioned image -> handwritten', async () => {
    const app = await buildWebhookApp();
    fakeProvider.seedMedia('m-uncap-pdf', { bytes: Buffer.concat([VALID_PDF, Buffer.from('%u1')]), reportedMime: 'application/pdf' });
    fakeProvider.seedMedia('m-uncap-img', { bytes: Buffer.concat([VALID_JPEG, Buffer.from('-uncap')]), reportedMime: 'image/jpeg' });

    const pdfBody = makeMediaWebhookPayload({
      id: 'wamid.uncap.pdf',
      from: '212612000111',
      mediaId: 'm-uncap-pdf',
      type: 'document',
    });
    const rPdf = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(pdfBody) },
      payload: pdfBody,
    });
    expect(rPdf.statusCode).toBe(200);

    const imgBody = makeMediaWebhookPayload({
      id: 'wamid.uncap.img',
      from: '212612000111',
      mediaId: 'm-uncap-img',
      type: 'image',
    });
    const rImg = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(imgBody) },
      payload: imgBody,
    });
    expect(rImg.statusCode).toBe(200);

    const rows = await t.asAdmin((q) =>
      q<{ provider_message_id: string; capture_mode: string | null }>(`
        SELECT m.provider_message_id, i.capture_mode
          FROM public.whatsapp_inbound_messages m
          JOIN public.inbox_items i ON i.company_id = m.company_id AND i.id = m.inbox_item_id
         WHERE m.provider_message_id IN ('wamid.uncap.pdf', 'wamid.uncap.img')
         ORDER BY m.provider_message_id
      `),
    );
    expect(rows).toEqual([
      { provider_message_id: 'wamid.uncap.img', capture_mode: 'handwritten' },
      { provider_message_id: 'wamid.uncap.pdf', capture_mode: 'invoice' },
    ]);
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

  it('checks quota BEFORE calling provider.downloadMedia and records dropped attempt without PII', async () => {
    const app = await buildWebhookApp();
    fakeProvider.seedMedia('m-over-quota', { bytes: VALID_PNG, reportedMime: 'image/png' });

    // Ensure sender has >= 30 items in the last hour
    const [cntRow] = await t.asAdmin((q) =>
      q<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM public.inbox_items
          WHERE company_id = $1::uuid AND sender_user_id = $2::uuid AND received_at > now() - interval '1 hour'`,
        [co.co.companyId, co.co.userIds.ventes],
      ),
    );
    const need = Math.max(0, 30 - (cntRow?.cnt ?? 0));
    if (need > 0) {
      await t.asAdmin((q) =>
        q(
          `INSERT INTO public.inbox_items (company_id, channel, sender_user_id, external, client_event_id, status, next_attempt_at, hr_gate, received_at)
           SELECT $1::uuid, 'whatsapp', $2::uuid, false, gen_random_uuid(), 'received', now(), 'pending', now()
             FROM generate_series(1, $3::int)`,
          [co.co.companyId, co.co.userIds.ventes, need],
        ),
      );
    }

    const downloadsBefore = fakeProvider.downloadCalls.length;
    const body = makeMediaWebhookPayload({
      id: 'wamid.quota.drop.1',
      from: '212612000111',
      mediaId: 'm-over-quota',
    });
    const res = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(body) },
      payload: body,
    });
    expect(res.statusCode).toBe(200);
    expect(fakeProvider.downloadCalls.length).toBe(downloadsBefore);

    const [dropRow] = await t.asAdmin((q) =>
      q<{ provider_message_id: string; inbox_item_id: string | null }>(
        'SELECT provider_message_id, inbox_item_id::text FROM public.whatsapp_inbound_messages WHERE provider_message_id = $1::text',
        ['wamid.quota.drop.1'],
      ),
    );
    expect(dropRow).toEqual({ provider_message_id: 'wamid.quota.drop.1', inbox_item_id: null });
    await app.close();
  });
});
