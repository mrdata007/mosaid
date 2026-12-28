// Capture Slice 2 — WhatsApp provider, media validation, and webhook HTTP integration tests.
// Uses FakeWhatsAppProvider (and injected mock fetch for CloudWhatsAppProvider unit checks) ONLY:
// ZERO real Meta HTTP calls!
import { createHash, createHmac, randomBytes } from 'node:crypto';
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
import type { LeadAlert } from '../src/lead-alert.js';
import {
  getWhatsAppFailedIds,
  getWhatsAppQueueStatus,
  parseWhatsAppQueueArgs,
  purgeWhatsAppFailed,
  requeueWhatsAppFailed,
} from '../src/cli/whatsapp-queue.js';
import { WHATSAPP_MAX_MEDIA_BYTES, validateWhatsAppMedia, WhatsAppMediaError } from '../src/whatsapp/media.js';
import {
  CloudWhatsAppProvider,
  FakeWhatsAppProvider,
  loadWhatsAppEnvConfig,
  META_GRAPH_BASE_URL,
  WhatsAppProviderError,
} from '../src/whatsapp/provider.js';
import {
  buildSalesBotMessage,
  buildSalesBotReply,
  isPotentialVerifyCodeText,
  isWithinCustomerServiceWindow,
  SALES_BOT_DEMO_URL_AR,
  SALES_BOT_DEMO_URL_FR,
  SALES_BOT_REPLIES,
  SALES_BOT_REPLIES_AR,
  SALES_BOT_TARIFS_URL_AR,
  SALES_BOT_TARIFS_URL_FR,
  SALES_BOT_TRIAL_URL_AR,
  SALES_BOT_TRIAL_URL_FR,
  SALES_BOT_WELCOME_IMAGE_AR,
  SALES_BOT_WELCOME_IMAGE_FR,
  SalesBotGuard,
} from '../src/whatsapp/sales-bot.js';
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
import { loadConfig } from '../src/config.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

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
  timestamp?: string | null;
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
                  ...(opts.timestamp === null ? {} : { timestamp: opts.timestamp ?? '1700000000' }),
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

function makeInteractiveWebhookPayload(opts: {
  id: string;
  from: string;
  replyType: 'button_reply' | 'list_reply';
  replyId: string;
  replyTitle?: string;
  phoneNumberId?: string;
  timestamp?: string | null;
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
                  ...(opts.timestamp === null ? {} : { timestamp: opts.timestamp ?? '1700000000' }),
                  type: 'interactive',
                  interactive: {
                    type: opts.replyType,
                    [opts.replyType]: {
                      id: opts.replyId,
                      title: opts.replyTitle ?? 'Choix',
                    },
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
    expect(META_GRAPH_BASE_URL).toBe('https://graph.facebook.com/v26.0/');
  });

  it('CloudWhatsAppProvider pins graph.facebook.com/v26.0, validates URLs, caps bytes, and never leaks secrets', async () => {
    const requestedUrls: string[] = [];
    const postedBodies: Array<Record<string, unknown>> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(u);
      if (init?.method === 'POST' && typeof init.body === 'string') {
        postedBodies.push(JSON.parse(init.body) as Record<string, unknown>);
      }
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

    // Slice 3 sendTemplate hook posts to fixed Graph v26.0 endpoint
    const sent = await provider.sendTemplate(
      { toE164: '+212612345678', templateName: 'payment_reminder_d3', languageCode: 'fr' },
      new AbortController().signal,
    );
    expect(sent.providerMessageId).toBe('wamid.sent.1');
    expect(requestedUrls[requestedUrls.length - 1]).toBe(`${META_GRAPH_BASE_URL}${TEST_PHONE_NUMBER_ID}/messages`);

    // Free-form sendText defaults preview_url to false (safe for failure notices) and allows opt-in true
    const sentText = await provider.sendText(
      { toE164: '+212612345678', body: 'Bonjour.' },
      new AbortController().signal,
    );
    expect(sentText.providerMessageId).toBe('wamid.sent.1');
    expect(requestedUrls[requestedUrls.length - 1]).toBe(`${META_GRAPH_BASE_URL}${TEST_PHONE_NUMBER_ID}/messages`);
    expect(postedBodies[postedBodies.length - 1]).toEqual({
      messaging_product: 'whatsapp',
      to: '+212612345678',
      type: 'text',
      text: { preview_url: false, body: 'Bonjour.' },
    });

    await provider.sendText(
      { toE164: '+212612345678', body: 'https://mosaid.ma/tarifs.html', previewUrl: true },
      new AbortController().signal,
    );
    expect(postedBodies[postedBodies.length - 1]).toEqual({
      messaging_product: 'whatsapp',
      to: '+212612345678',
      type: 'text',
      text: { preview_url: true, body: 'https://mosaid.ma/tarifs.html' },
    });

    // Interactive button reply with HTTPS header image
    const sentBtn = await provider.sendInteractive(
      {
        kind: 'button',
        toE164: '+212612345678',
        headerImageUrl: SALES_BOT_WELCOME_IMAGE_FR,
        body: 'Bonjour',
        footer: 'mosaid.ma',
        buttons: [{ id: 'wa_sectors_fr', title: 'Choisir mon secteur' }],
      },
      new AbortController().signal,
    );
    expect(sentBtn.providerMessageId).toBe('wamid.sent.1');
    expect(postedBodies[postedBodies.length - 1]).toEqual({
      messaging_product: 'whatsapp',
      to: '+212612345678',
      type: 'interactive',
      interactive: {
        type: 'button',
        header: { type: 'image', image: { link: SALES_BOT_WELCOME_IMAGE_FR } },
        body: { text: 'Bonjour' },
        footer: { text: 'mosaid.ma' },
        action: { buttons: [{ type: 'reply', reply: { id: 'wa_sectors_fr', title: 'Choisir mon secteur' } }] },
      },
    });

    // Interactive list reply
    const sentList = await provider.sendInteractive(
      {
        kind: 'list',
        toE164: '+212612345678',
        headerText: 'Mosaid · Secteurs',
        body: 'Choisissez',
        footer: 'mosaid.ma',
        buttonText: 'Voir les secteurs',
        sectionTitle: 'Métiers',
        rows: [{ id: 'wa_btp_fr', title: 'BTP', description: 'Pointage' }],
      },
      new AbortController().signal,
    );
    expect(sentList.providerMessageId).toBe('wamid.sent.1');
    expect(postedBodies[postedBodies.length - 1]).toEqual({
      messaging_product: 'whatsapp',
      to: '+212612345678',
      type: 'interactive',
      interactive: {
        type: 'list',
        header: { type: 'text', text: 'Mosaid · Secteurs' },
        body: { text: 'Choisissez' },
        footer: { text: 'mosaid.ma' },
        action: {
          button: 'Voir les secteurs',
          sections: [{ title: 'Métiers', rows: [{ id: 'wa_btp_fr', title: 'BTP', description: 'Pointage' }] }],
        },
      },
    });

    // Strict Meta interactive payload validation
    const sig = new AbortController().signal;
    const badInteractiveCases = [
      { kind: 'button' as const, toE164: '212612345678', body: 'ok', buttons: [{ id: 'a', title: 'A' }] },
      { kind: 'button' as const, toE164: '+212612345678', headerImageUrl: 'http://mosaid.ma/x.png', body: 'ok', buttons: [{ id: 'a', title: 'A' }] },
      { kind: 'button' as const, toE164: '+212612345678', body: '', buttons: [{ id: 'a', title: 'A' }] },
      { kind: 'button' as const, toE164: '+212612345678', body: 'x'.repeat(1025), buttons: [{ id: 'a', title: 'A' }] },
      { kind: 'button' as const, toE164: '+212612345678', body: 'ok', footer: 'f'.repeat(61), buttons: [{ id: 'a', title: 'A' }] },
      { kind: 'button' as const, toE164: '+212612345678', body: 'ok', buttons: [] },
      { kind: 'button' as const, toE164: '+212612345678', body: 'ok', buttons: [
        { id: '1', title: '1' }, { id: '2', title: '2' }, { id: '3', title: '3' }, { id: '4', title: '4' },
      ] },
      { kind: 'button' as const, toE164: '+212612345678', body: 'ok', buttons: [{ id: 'a', title: 't'.repeat(21) }] },
      { kind: 'button' as const, toE164: '+212612345678', body: 'ok', buttons: [{ id: 'dup', title: 'A' }, { id: 'dup', title: 'B' }] },
      { kind: 'button' as const, toE164: '+212612345678', body: 'ok', buttons: [{ id: 'i'.repeat(257), title: 'A' }] },
      { kind: 'list' as const, toE164: '+212612345678', headerText: 'h'.repeat(61), body: 'ok', buttonText: 'Menu', sectionTitle: 'S', rows: [{ id: 'r1', title: 'R1' }] },
      { kind: 'list' as const, toE164: '+212612345678', body: 'ok', buttonText: 'b'.repeat(21), sectionTitle: 'S', rows: [{ id: 'r1', title: 'R1' }] },
      { kind: 'list' as const, toE164: '+212612345678', body: 'ok', buttonText: 'Menu', sectionTitle: 's'.repeat(25), rows: [{ id: 'r1', title: 'R1' }] },
      { kind: 'list' as const, toE164: '+212612345678', body: 'ok', buttonText: 'Menu', sectionTitle: 'S', rows: [] },
      { kind: 'list' as const, toE164: '+212612345678', body: 'ok', buttonText: 'Menu', sectionTitle: 'S', rows: Array.from({ length: 11 }, (_, i) => ({ id: `r${i}`, title: `R${i}` })) },
      { kind: 'list' as const, toE164: '+212612345678', body: 'ok', buttonText: 'Menu', sectionTitle: 'S', rows: [{ id: 'r'.repeat(201), title: 'R1' }] },
      { kind: 'list' as const, toE164: '+212612345678', body: 'ok', buttonText: 'Menu', sectionTitle: 'S', rows: [{ id: 'r1', title: 't'.repeat(25) }] },
      { kind: 'list' as const, toE164: '+212612345678', body: 'ok', buttonText: 'Menu', sectionTitle: 'S', rows: [{ id: 'r1', title: 'R1', description: 'd'.repeat(73) }] },
      { kind: 'list' as const, toE164: '+212612345678', body: 'ok', buttonText: 'Menu', sectionTitle: 'S', rows: [{ id: 'dup', title: 'R1' }, { id: 'dup', title: 'R2' }] },
    ];
    for (const bad of badInteractiveCases) {
      await expect(provider.sendInteractive(bad, sig)).rejects.toMatchObject({ code: 'invalid_interactive_request' });
    }
  });

  it('sales-bot replies use branded Style B interactive menus, in-brand FR/AR copy, exact pricing, and Meta limits', () => {
    expect(buildSalesBotReply('1')).toBe(SALES_BOT_REPLIES.btp);
    expect(buildSalesBotReply('2')).toBe(SALES_BOT_REPLIES.atelier);
    expect(buildSalesBotReply('3')).toBe(SALES_BOT_REPLIES.negoce);
    expect(buildSalesBotReply('4')).toBe(SALES_BOT_REPLIES.marches);
    expect(buildSalesBotReply('5')).toBe(SALES_BOT_REPLIES.pricing);
    // Arabic-Indic digits reply in Arabic (with Western digits 0-9)
    expect(buildSalesBotReply('١')).toBe(SALES_BOT_REPLIES_AR.btp);
    expect(buildSalesBotReply('٢')).toBe(SALES_BOT_REPLIES_AR.atelier);
    expect(buildSalesBotReply('٣')).toBe(SALES_BOT_REPLIES_AR.negoce);
    expect(buildSalesBotReply('٤')).toBe(SALES_BOT_REPLIES_AR.marches);
    expect(buildSalesBotReply('٥')).toBe(SALES_BOT_REPLIES_AR.pricing);
    expect(buildSalesBotReply('١')).toContain('7 أيام');
    expect(buildSalesBotReply('Je cherche un logiciel pour mon chantier')).toBe(SALES_BOT_REPLIES.btp);
    expect(buildSalesBotReply('Atelier de métallerie')).toBe(SALES_BOT_REPLIES.atelier);
    expect(buildSalesBotReply('activité négoce')).toBe(SALES_BOT_REPLIES.negoce);
    expect(buildSalesBotReply('répondre à un marché')).toBe(SALES_BOT_REPLIES.marches);
    expect(buildSalesBotReply('tarifs')).toBe(SALES_BOT_REPLIES.pricing);
    expect(buildSalesBotReply('prix')).toBe(SALES_BOT_REPLIES.pricing);
    expect(buildSalesBotReply("Mosaid c'est combien ?")).toBe(SALES_BOT_REPLIES.pricing);
    expect(buildSalesBotReply('الأسعار')).toBe(SALES_BOT_REPLIES_AR.pricing);
    expect(SALES_BOT_REPLIES.pricing).toContain(SALES_BOT_TARIFS_URL_FR);
    expect(SALES_BOT_REPLIES_AR.pricing).toContain(SALES_BOT_TARIFS_URL_AR);
    expect(buildSalesBotReply('Bonjour')).toBe(SALES_BOT_REPLIES.menu);
    // Word-boundary checks: avoid false substring matches
    expect(buildSalesBotReply('comment ça marche')).toBe(SALES_BOT_REPLIES.menu);
    expect(buildSalesBotReply('je tiens un supermarché')).toBe(SALES_BOT_REPLIES.menu);
    // Bare "ok" and unrelated/negated "demo" return menu (NOT trial link)
    expect(buildSalesBotReply('ok')).toBe(SALES_BOT_REPLIES.menu);
    expect(buildSalesBotReply('ok merci')).toBe(SALES_BOT_REPLIES.menu);
    expect(buildSalesBotReply('mon compte demo bug')).toBe(SALES_BOT_REPLIES.menu);
    expect(buildSalesBotReply('le fichier demo ne marche plus')).toBe(SALES_BOT_REPLIES.menu);
    expect(buildSalesBotReply('la demo ne marche pas')).toBe(SALES_BOT_REPLIES.menu);
    expect(buildSalesBotReply('la demo ne fonctionne pas')).toBe(SALES_BOT_REPLIES.menu);
    expect(buildSalesBotReply('problème avec la demo')).toBe(SALES_BOT_REPLIES.menu);
    expect(buildSalesBotReply('la demo erreur')).toBe(SALES_BOT_REPLIES.menu);
    expect(buildSalesBotReply('la demo لا يعمل')).toBe(SALES_BOT_REPLIES_AR.menu);
    expect(buildSalesBotReply('la demo مشكلة')).toBe(SALES_BOT_REPLIES_AR.menu);
    // Clear trial/signup confirmations return exact live mosaid.ma URLs
    expect(buildSalesBotReply('oui')).toBe(SALES_BOT_REPLIES.trial);
    expect(buildSalesBotReply('oui merci')).toBe(SALES_BOT_REPLIES.trial);
    expect(buildSalesBotReply('oui svp')).toBe(SALES_BOT_REPLIES.trial);
    expect(buildSalesBotReply("d'accord")).toBe(SALES_BOT_REPLIES.trial);
    expect(buildSalesBotReply('ok pour un essai')).toBe(SALES_BOT_REPLIES.trial);
    expect(buildSalesBotReply('inscription')).toBe(SALES_BOT_REPLIES.trial);
    expect(buildSalesBotReply('demo')).toBe(SALES_BOT_REPLIES.trial);
    expect(buildSalesBotReply('démo')).toBe(SALES_BOT_REPLIES.trial);
    expect(buildSalesBotReply('une démo svp')).toBe(SALES_BOT_REPLIES.trial);
    expect(buildSalesBotReply('je veux une démo')).toBe(SALES_BOT_REPLIES.trial);
    expect(buildSalesBotReply('pas de problème, je veux une démo')).toBe(SALES_BOT_REPLIES.trial);
    expect(buildSalesBotReply('aucun problème, une démo svp')).toBe(SALES_BOT_REPLIES.trial);
    expect(buildSalesBotReply('je veux voir la demo')).toBe(SALES_BOT_REPLIES.trial);
    expect(buildSalesBotReply('yes')).toBe(SALES_BOT_REPLIES.trial);
    expect(SALES_BOT_REPLIES.trial).toContain(SALES_BOT_TRIAL_URL_FR);
    expect(SALES_BOT_REPLIES.trial).toContain(SALES_BOT_DEMO_URL_FR);
    // Arabic MSA replies with Western digits & 7-day trial
    expect(buildSalesBotReply('مرحبا')).toBe(SALES_BOT_REPLIES_AR.menu);
    expect(buildSalesBotReply('أريد برنامج بناء')).toBe(SALES_BOT_REPLIES_AR.btp);
    expect(buildSalesBotReply('نعم')).toBe(SALES_BOT_REPLIES_AR.trial);
    expect(buildSalesBotReply('تجربة')).toBe(SALES_BOT_REPLIES_AR.trial);
    expect(buildSalesBotReply('تسجيل')).toBe(SALES_BOT_REPLIES_AR.trial);
    expect(buildSalesBotReply('عرض')).toBe(SALES_BOT_REPLIES_AR.trial);
    expect(SALES_BOT_REPLIES_AR.trial).toContain(SALES_BOT_TRIAL_URL_AR);
    expect(SALES_BOT_REPLIES_AR.trial).toContain(SALES_BOT_DEMO_URL_AR);
    // Potential verification codes (require code-like token, never silence normal questions or years)
    expect(isPotentialVerifyCodeText('MOSAID-1234')).toBe(true);
    expect(isPotentialVerifyCodeText('mosaid ab12cd34')).toBe(true);
    expect(isPotentialVerifyCodeText('mosaid 123456')).toBe(true);
    expect(isPotentialVerifyCodeText('mosaid-ab12cd34')).toBe(true);
    expect(isPotentialVerifyCodeText('mosaid - ab12cd34')).toBe(true);
    expect(isPotentialVerifyCodeText('mosaid-wrong')).toBe(true);
    expect(isPotentialVerifyCodeText('Mosaid 2026 ?')).toBe(false);
    expect(buildSalesBotReply('Mosaid 2026 ?')).toBe(SALES_BOT_REPLIES.menu);
    expect(isPotentialVerifyCodeText("Mosaid c'est combien ?")).toBe(false);
    expect(isPotentialVerifyCodeText('bonjour')).toBe(false);

    // Interactive messages & Meta length limit verification (FR & AR)
    const welcomeFr = buildSalesBotMessage('bonjour');
    const welcomeAr = buildSalesBotMessage('السلام عليكم');
    const listFr = buildSalesBotMessage('wa_sectors_fr');
    const listAr = buildSalesBotMessage('wa_sectors_ar');
    expect(welcomeFr.kind).toBe('button');
    expect(welcomeAr.kind).toBe('button');
    expect(listFr.kind).toBe('list');
    expect(listAr.kind).toBe('list');
    if (welcomeFr.kind === 'button') {
      expect(welcomeFr.headerImageUrl).toBe(SALES_BOT_WELCOME_IMAGE_FR);
      expect(welcomeFr.buttons).toHaveLength(3);
    }
    if (welcomeAr.kind === 'button') {
      expect(welcomeAr.headerImageUrl).toBe(SALES_BOT_WELCOME_IMAGE_AR);
      expect(welcomeAr.buttons).toHaveLength(3);
    }
    if (listFr.kind === 'list') expect(listFr.rows).toHaveLength(5);
    if (listAr.kind === 'list') expect(listAr.rows).toHaveLength(5);

    for (const msg of [welcomeFr, welcomeAr]) {
      expect(msg.kind).toBe('button');
      if (msg.kind !== 'button') continue;
      expect(msg.body.length).toBeGreaterThan(0);
      expect(msg.body.length).toBeLessThanOrEqual(1024);
      expect(msg.footer.length).toBeLessThanOrEqual(60);
      expect(msg.headerImageUrl.startsWith('https://')).toBe(true);
      expect(msg.buttons.length).toBeGreaterThanOrEqual(1);
      expect(msg.buttons.length).toBeLessThanOrEqual(3);
      for (const b of msg.buttons) {
        expect(b.id.length).toBeLessThanOrEqual(256);
        expect(b.title.length).toBeGreaterThan(0);
        expect(b.title.length).toBeLessThanOrEqual(20);
      }
    }
    for (const msg of [listFr, listAr]) {
      expect(msg.kind).toBe('list');
      if (msg.kind !== 'list') continue;
      expect(msg.headerText.length).toBeLessThanOrEqual(60);
      expect(msg.body.length).toBeGreaterThan(0);
      expect(msg.body.length).toBeLessThanOrEqual(1024);
      expect(msg.footer.length).toBeLessThanOrEqual(60);
      expect(msg.buttonText.length).toBeGreaterThan(0);
      expect(msg.buttonText.length).toBeLessThanOrEqual(20);
      expect(msg.sectionTitle.length).toBeGreaterThan(0);
      expect(msg.sectionTitle.length).toBeLessThanOrEqual(24);
      expect(msg.rows.length).toBeGreaterThanOrEqual(1);
      expect(msg.rows.length).toBeLessThanOrEqual(10);
      for (const r of msg.rows) {
        expect(r.id.length).toBeLessThanOrEqual(200);
        expect(r.title.length).toBeGreaterThan(0);
        expect(r.title.length).toBeLessThanOrEqual(24);
        expect(r.description.length).toBeLessThanOrEqual(72);
      }
    }

    // All follow-up interactive IDs return text with previewUrl: true
    for (const id of [
      'wa_btp_fr', 'wa_btp_ar', 'wa_atelier_fr', 'wa_atelier_ar',
      'wa_negoce_fr', 'wa_negoce_ar', 'wa_marches_fr', 'wa_marches_ar',
      'wa_pricing_fr', 'wa_pricing_ar', 'wa_trial_fr', 'wa_trial_ar',
    ]) {
      const m = buildSalesBotMessage(id);
      expect(m.kind).toBe('text');
      if (m.kind === 'text') expect(m.previewUrl).toBe(true);
    }

    // Prototype-chain keys must never match INTERACTIVE_REPLY_MAP or throw; fall through to default FR welcome
    for (const protoKey of ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty']) {
      expect(() => buildSalesBotReply(protoKey)).not.toThrow();
      expect(buildSalesBotReply(protoKey)).toBe(SALES_BOT_REPLIES.menu);
      const m = buildSalesBotMessage(protoKey);
      expect(m).toEqual(welcomeFr);
    }

    // Copy invariants: zero emojis, zero exclamation marks, Western digits, no unverified claims, 7-day trial only
    const allReplies = [...Object.values(SALES_BOT_REPLIES), ...Object.values(SALES_BOT_REPLIES_AR)];
    const allText = allReplies.join('\n');
    expect(allText).toContain('7 jours');
    expect(allText).toContain('7 أيام');
    expect(allText).toContain('299');
    expect(allText).toContain('799');
    expect(allText).toContain('1 600');
    expect(allText).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(allText).not.toContain('!');
    expect(allText).not.toMatch(/[\u0660-\u0669\u06F0-\u06F9]/);
    expect(allText).not.toMatch(/\b(?:cndp|certifi[ée]|h[ée]berg[ée]|iso\s*27001|said)\b/i);
    // 1632: no reply promises read-only days any more; the trial reply says the access closes and the data is kept
    for (const [k, v] of Object.entries(SALES_BOT_REPLIES)) {
      if (k === 'trial') expect(v).toContain('l’accès est fermé à la fin des 7 jours. Vos données sont conservées.');
      expect(v).not.toMatch(/30 jours|lecture seule/);
    }
    for (const [k, v] of Object.entries(SALES_BOT_REPLIES_AR)) {
      if (k === 'trial') expect(v).toContain('يُقفل الولوج بعد 7 أيام، وتبقى معطياتكم محفوظة');
      expect(v).not.toMatch(/30 يوم|للقراءة فقط/);
    }

    const nowSec = 1_700_000_000;
    expect(isWithinCustomerServiceWindow(String(nowSec), nowSec)).toBe(true);
    expect(isWithinCustomerServiceWindow(String(nowSec - 86_400), nowSec)).toBe(true);
    expect(isWithinCustomerServiceWindow(String(nowSec - 86_401), nowSec)).toBe(false);
    expect(isWithinCustomerServiceWindow(String(nowSec + 1), nowSec)).toBe(false);
    expect(isWithinCustomerServiceWindow(null, nowSec)).toBe(false);
    expect(isWithinCustomerServiceWindow('not-a-number', nowSec)).toBe(false);

    const guard = new SalesBotGuard({ maxPerHour: 2, maxPerDay: 3 });
    const nowMs = nowSec * 1000;
    expect(guard.allowAndRecord('m1', 'hash-a', nowMs)).toBe('ok');
    expect(guard.allowAndRecord('m1', 'hash-a', nowMs + 1)).toBe('duplicate');
    expect(guard.allowAndRecord('m2', 'hash-a', nowMs + 2)).toBe('ok');
    expect(guard.allowAndRecord('m3', 'hash-a', nowMs + 3)).toBe('throttled');
    // Different sender has independent bucket
    expect(guard.allowAndRecord('m4', 'hash-b', nowMs + 4)).toBe('ok');
    // After 1 hour window expires, sender can receive 1 more reply (hits daily cap 3)
    expect(guard.allowAndRecord('m5', 'hash-a', nowMs + 3_600_001)).toBe('ok');
    expect(guard.allowAndRecord('m6', 'hash-a', nowMs + 7_200_002)).toBe('throttled');
    // After 24h window expires, sender can receive again
    expect(guard.allowAndRecord('m7', 'hash-a', nowMs + 86_400_001)).toBe('ok');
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
                  { id: 'wamid.btn', from: '212612345678', timestamp: '1700000100', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: ' wa_sectors_fr ', title: 'Secteurs' } } },
                  { id: 'wamid.lst', from: '212612345678', timestamp: '1700000200', type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'wa_btp_fr', title: 'BTP' } } },
                  { id: 'wamid.ver', from: '212612345678', type: 'text', text: { body: 'mosaid-deadbeef' } },
                  { id: 'wamid.img', from: '212612345678', type: 'image', image: { id: 'm1', caption: 'facture' } },
                  { id: 'wamid.doc', from: '212612345678', type: 'document', document: { id: 'm2' } },
                  { id: 'wamid.badbtn', from: '212612345678', timestamp: '1700000300', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'x'.repeat(201), title: 'TooLong' } } },
                ],
              },
            },
          ],
        },
      ],
    };

    const parsedAll = extractInboundWebhookMessages(envelope, TEST_PHONE_NUMBER_ID);
    expect(parsedAll.texts).toEqual([
      { providerMessageId: 'wamid.txt', senderPhoneE164: '+212612345678', body: 'bonjour', timestamp: null },
      { providerMessageId: 'wamid.btn', senderPhoneE164: '+212612345678', body: 'wa_sectors_fr', timestamp: '1700000100' },
      { providerMessageId: 'wamid.lst', senderPhoneE164: '+212612345678', body: 'wa_btp_fr', timestamp: '1700000200' },
    ]);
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
    enabled?: boolean;
    verifyToken?: string;
    appSecret?: string;
    phoneNumberId?: string;
    scanner?: MalwareScanner;
    provider?: FakeWhatsAppProvider;
    withSibling?: boolean;
    logChunks?: string[];
    queueConcurrency?: number;
    queueMaxPending?: number;
    mediaPollMs?: number;
    now?: () => Date;
    salesBotEnabled?: boolean;
    salesBotMaxPerHour?: number;
    salesBotMaxPerDay?: number;
    alert?: LeadAlert;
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
    const webhook = registerWhatsAppWebhookRoutes(app, {
      pool: poolFor(t, 2),
      files: diskStore(filesDir),
      masterKey,
      provider: over.provider ?? fakeProvider,
      enabled: over.enabled,
      verifyToken: 'verifyToken' in over ? over.verifyToken : TEST_VERIFY_TOKEN,
      appSecret: 'appSecret' in over ? over.appSecret : TEST_APP_SECRET,
      phoneNumberId: 'phoneNumberId' in over ? over.phoneNumberId : TEST_PHONE_NUMBER_ID,
      scanner: over.scanner,
      queueConcurrency: over.queueConcurrency,
      queueMaxPending: over.queueMaxPending,
      mediaPollMs: over.mediaPollMs,
      now: over.now,
      salesBotEnabled: over.salesBotEnabled,
      salesBotMaxPerHour: over.salesBotMaxPerHour,
      salesBotMaxPerDay: over.salesBotMaxPerDay,
      alert: over.alert,
    });
    await app.ready();
    return { app, drain: webhook.drain };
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
    const { app: unconfigured } = await buildWebhookApp({ verifyToken: undefined });
    const r503 = await unconfigured.inject({
      method: 'GET',
      url: `${WHATSAPP_WEBHOOK_ROUTE}?hub.mode=subscribe&hub.verify_token=${TEST_VERIFY_TOKEN}&hub.challenge=abc123`,
    });
    expect(r503.statusCode).toBe(503);
    await unconfigured.close();

    const logChunks: string[] = [];
    const { app } = await buildWebhookApp({ logChunks });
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

    const { app: unconfigured } = await buildWebhookApp({ appSecret: undefined });
    const r503 = await unconfigured.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(body) },
      payload: body,
    });
    expect(r503.statusCode).toBe(503);
    await unconfigured.close();

    const { app } = await buildWebhookApp();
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
    const { app } = await buildWebhookApp({ withSibling: true });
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
    const { app, drain } = await buildWebhookApp();
    fakeProvider.seedMedia('m-before-verify', { bytes: VALID_JPEG, reportedMime: 'image/jpeg' });

    // Pending link cannot send documents to the company (silent 200, nothing in the capture queue). 1612: the photo of a
    // number that is not linked yet goes to the back-office inbox, so it is downloaded for that inbox only.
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
    await drain();
    expect(
      await t.asAdmin((q) => q(`SELECT 1 FROM public.whatsapp_pending_media WHERE provider_message_id = 'wamid.pending.1'`)),
    ).toHaveLength(0);
    expect(await t.asAdmin((q) => q('SELECT 1 FROM public.inbox_items'))).toHaveLength(0);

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
    const { app, drain } = await buildWebhookApp();
    fakeProvider.seedMedia('m-spoof', { bytes: SPOOFED_HTML, reportedMime: 'image/jpeg' });
    fakeProvider.seedMedia('m-huge', {
      bytes: Buffer.concat([VALID_JPEG, Buffer.alloc(WHATSAPP_MAX_MEDIA_BYTES + 10 - VALID_JPEG.length)]),
      reportedMime: 'image/jpeg',
      chunkSize: 512 * 1024,
    });

    // Unknown phone -> silent 200, nothing in the capture queue (1612: only the back-office inbox looks at the file)
    const unknownBody = makeMediaWebhookPayload({ id: 'wamid.unk.1', from: '212699999999', mediaId: 'm-spoof' });
    const rUnknown = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(unknownBody) },
      payload: unknownBody,
    });
    expect(rUnknown.statusCode).toBe(200);
    await drain();
    expect(
      await t.asAdmin((q) => q(`SELECT 1 FROM public.whatsapp_pending_media WHERE provider_message_id = 'wamid.unk.1'`)),
    ).toHaveLength(0);
    const beforeDownloads = fakeProvider.downloadCalls.length;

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
    await drain();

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
    const { app, drain } = await buildWebhookApp();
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
    await drain();
    const downloadsAfterFirst = fakeProvider.downloadCalls.length;

    // Duplicate retry -> 200 OK, skipped pre-download, no second DB row
    const r2 = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(body) },
      payload: body,
    });
    expect(r2.statusCode).toBe(200);
    await drain();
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
    const { app, drain } = await buildWebhookApp();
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
    await drain();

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

  it('keeps row queued in whatsapp_pending_media (fails closed, retries later) when ClamAV errors, and keeps permanent failures with status=failed', async () => {
    const downScanner: MalwareScanner = {
      enabled: true,
      scan: async () => ({ status: 'error', reason: 'clamd_down' }),
    };
    const logChunks: string[] = [];
    const { app, drain } = await buildWebhookApp({ scanner: downScanner, logChunks, mediaPollMs: 60_000 });
    fakeProvider.seedMedia('m-clam-err', { bytes: VALID_PNG, reportedMime: 'image/png' });
    const [before] = await t.asAdmin((q) =>
      q<{ items: number }>('SELECT count(*)::int AS items FROM public.inbox_items WHERE company_id = $1::uuid', [
        co.co.companyId,
      ]),
    );
    const body = makeMediaWebhookPayload({ id: 'wamid.clam.err', from: '212612000111', mediaId: 'm-clam-err' });
    const res = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(body) },
      payload: body,
    });
    expect(res.statusCode).toBe(200);
    await drain();

    const [after] = await t.asAdmin((q) =>
      q<{ items: number }>('SELECT count(*)::int AS items FROM public.inbox_items WHERE company_id = $1::uuid', [
        co.co.companyId,
      ]),
    );
    expect(after!.items).toBe(before!.items);
    const [pendingRow] = await t.asAdmin((q) =>
      q<{ attempts: number; last_error: string }>(
        `SELECT attempts, last_error FROM public.whatsapp_pending_media WHERE provider_message_id = 'wamid.clam.err'`,
      ),
    );
    expect(pendingRow).toEqual({ attempts: 1, last_error: 'scanner_unavailable' });
    expect(logChunks.join('')).toContain('scanner_unavailable');

    // Clean up transient row for subsequent tests
    await t.asAdmin((q) => q(`DELETE FROM public.whatsapp_pending_media WHERE provider_message_id = 'wamid.clam.err'`));

    // Permanent failure (infected_file) keeps row with status = 'failed' without retrying forever
    const infectedScanner: MalwareScanner = {
      enabled: true,
      scan: async () => ({ status: 'infected', signature: 'Eicar-Test' }),
    };
    const { app: infApp, drain: infDrain } = await buildWebhookApp({ scanner: infectedScanner, mediaPollMs: 60_000 });
    fakeProvider.seedMedia('m-clam-inf', { bytes: VALID_PNG, reportedMime: 'image/png' });
    const infBody = makeMediaWebhookPayload({ id: 'wamid.clam.inf', from: '212612000111', mediaId: 'm-clam-inf' });
    expect(
      (await infApp.inject({
        method: 'POST',
        url: WHATSAPP_WEBHOOK_ROUTE,
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(infBody) },
        payload: infBody,
      })).statusCode,
    ).toBe(200);
    await infDrain();
    const [infPending] = await t.asAdmin((q) =>
      q<{ status: string; last_error: string }>(
        `SELECT status, last_error FROM public.whatsapp_pending_media WHERE provider_message_id = 'wamid.clam.inf'`,
      ),
    );
    expect(infPending).toEqual({ status: 'failed', last_error: 'infected_file' });
    await infApp.close();
    await app.close();
  });

  it('answers 200 immediately before slow download completes and completes deterministically on drain()', async () => {
    let releaseDownload!: () => void;
    let startResolve!: () => void;
    const downloadStarted = new Promise<void>((resolve) => {
      startResolve = resolve;
    });
    const downloadGate = new Promise<void>((resolve) => {
      releaseDownload = resolve;
    });

    const slowProvider = new FakeWhatsAppProvider();
    const slowBytes = Buffer.concat([VALID_PNG, Buffer.from('-slow-bg')]);
    const origDownload = slowProvider.downloadMedia.bind(slowProvider);
    slowProvider.seedMedia('m-slow-bg', { bytes: slowBytes, reportedMime: 'image/png' });
    slowProvider.downloadMedia = async (mediaId, maxBytes, signal) => {
      startResolve();
      await downloadGate;
      return origDownload(mediaId, maxBytes, signal);
    };

    const { app, drain } = await buildWebhookApp({ provider: slowProvider, queueConcurrency: 1 });
    const body = makeMediaWebhookPayload({
      id: 'wamid.slow.bg.1',
      from: '212612000111',
      mediaId: 'm-slow-bg',
      caption: 'ticket slow',
    });

    const res = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(body) },
      payload: body,
    });
    // Must return 200 BEFORE releaseDownload() is ever called!
    expect(res.statusCode).toBe(200);
    await downloadStarted;

    const [midRow] = await t.asAdmin((q) =>
      q<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM public.whatsapp_inbound_messages WHERE provider_message_id = 'wamid.slow.bg.1'`,
      ),
    );
    expect(midRow!.cnt).toBe(0);

    releaseDownload();
    await drain();

    const [doneRow] = await t.asAdmin((q) =>
      q<{ provider_message_id: string; capture_mode: string }>(
        `SELECT m.provider_message_id, i.capture_mode
           FROM public.whatsapp_inbound_messages m
           JOIN public.inbox_items i ON i.company_id = m.company_id AND i.id = m.inbox_item_id
          WHERE m.provider_message_id = 'wamid.slow.bg.1'`,
      ),
    );
    expect(doneRow).toEqual({ provider_message_id: 'wamid.slow.bg.1', capture_mode: 'receipt' });
    await app.close();
  });

  it('durably persists all inbound media BEFORE 200 OK even when concurrency=1 and sales queue is full, and drains without loss', async () => {
    let releaseDownload!: () => void;
    const downloadGate = new Promise<void>((resolve) => {
      releaseDownload = resolve;
    });
    const blockedProvider = new FakeWhatsAppProvider();
    blockedProvider.seedMedia('m-block-q', { bytes: VALID_JPEG, reportedMime: 'image/jpeg' });
    const orig = blockedProvider.downloadMedia.bind(blockedProvider);
    blockedProvider.downloadMedia = async (id, max, sig) => {
      await downloadGate;
      return orig(id, max, sig);
    };

    const logChunks: string[] = [];
    const { app, drain } = await buildWebhookApp({
      provider: blockedProvider,
      queueConcurrency: 1,
      queueMaxPending: 1,
      mediaPollMs: 60_000,
      logChunks,
    });

    // Send 4 media messages + 3 sales texts in one envelope:
    // sales queue may drop excess texts, but ALL 4 media rows must be durably persisted and ingested!
    const multiPayload = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: TEST_PHONE_NUMBER_ID },
                messages: [
                  ...[1, 2, 3, 4].map((n) => ({
                    id: `wamid.qfull.${n}`,
                    from: '212612000111',
                    type: 'image',
                    image: { id: 'm-block-q' },
                  })),
                  ...[1, 2, 3].map((n) => ({
                    id: `wamid.sqfull.${n}`,
                    from: '212688112233',
                    timestamp: String(Math.floor(Date.now() / 1000) - 10),
                    type: 'text',
                    text: { body: 'bonjour' },
                  })),
                ],
              },
            },
          ],
        },
      ],
    });
    const res = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(multiPayload) },
      payload: multiPayload,
    });
    expect(res.statusCode).toBe(200);

    // All 4 persisted in DB immediately upon 200 OK (zero dropped!)
    const [persistedCount] = await t.asAdmin((q) =>
      q<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM public.whatsapp_pending_media WHERE provider_message_id LIKE 'wamid.qfull.%'`,
      ),
    );
    expect(persistedCount!.cnt).toBe(4);

    releaseDownload();
    await drain();

    const [remaining] = await t.asAdmin((q) =>
      q<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM public.whatsapp_pending_media WHERE provider_message_id LIKE 'wamid.qfull.%'`,
      ),
    );
    expect(remaining!.cnt).toBe(0);

    const [ingested] = await t.asAdmin((q) =>
      q<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM public.whatsapp_inbound_messages WHERE provider_message_id LIKE 'wamid.qfull.%'`,
      ),
    );
    expect(ingested!.cnt).toBe(4);

    const logs = logChunks.join('');
    expect(logs).toContain('sales_queue_full');
    expect(logs).not.toContain('212612000111');
    await app.close();
  });

  it('returns 503 when durable media persistence fails (never drops silently with 200 OK)', async () => {
    const brokenPool = {
      connect: async () => {
        throw new Error('db_down');
      },
      query: async () => {
        throw new Error('db_down');
      },
    } as unknown as ReturnType<typeof poolFor>;
    const app = Fastify({ logger: false });
    registerWhatsAppWebhookRoutes(app, {
      pool: brokenPool,
      files: diskStore(filesDir),
      masterKey,
      provider: fakeProvider,
      enabled: true,
      verifyToken: TEST_VERIFY_TOKEN,
      appSecret: TEST_APP_SECRET,
      phoneNumberId: TEST_PHONE_NUMBER_ID,
      mediaPollMs: 60_000,
    });
    await app.ready();
    const body = makeMediaWebhookPayload({ id: 'wamid.db.fail', from: '212612000111', mediaId: 'm-1' });
    const res = await app.inject({
      method: 'POST',
      url: WHATSAPP_WEBHOOK_ROUTE,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(body) },
      payload: body,
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ code: 'storage_unavailable' });
    await app.close();
  });

  it('checks quota BEFORE calling provider.downloadMedia and records dropped attempt without PII', async () => {
    const { app, drain } = await buildWebhookApp();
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
    await drain();
    expect(fakeProvider.downloadCalls.length).toBe(downloadsBefore);

    const [dropRow] = await t.asAdmin((q) =>
      q<{ provider_message_id: string; inbox_item_id: string | null }>(
        'SELECT provider_message_id, inbox_item_id::text FROM public.whatsapp_inbound_messages WHERE provider_message_id = $1::text',
        ['wamid.quota.drop.1'],
      ),
    );
    expect(dropRow).toEqual({ provider_message_id: 'wamid.quota.drop.1', inbox_item_id: null });
    const [dropQueueRow] = await t.asAdmin((q) =>
      q<{ status: string; last_error: string }>(
        'SELECT status, last_error FROM public.whatsapp_pending_media WHERE provider_message_id = $1::text',
        ['wamid.quota.drop.1'],
      ),
    );
    expect(dropQueueRow).toEqual({ status: 'failed', last_error: 'quota_exceeded' });
    await app.close();
  });

  it('wires WHATSAPP_WEBHOOK through buildServer: default off (404), masks hub.verify_token & redacts sig, rate-limits (429), and exposes HTTP self-service ops', async () => {
    // 1. loadConfig fails closed when WHATSAPP_WEBHOOK=on and Meta vars or ClamAV are missing
    const baseEnv = {
      DATABASE_URL: 'postgres://localhost/test',
      PIN_PEPPER: 'p'.repeat(40),
      HOST: '127.0.0.1',
      COOKIE_SECURE: 'false',
      WEB_ORIGINS: 'http://127.0.0.1:5173',
    };
    const defaultCfg = loadConfig(baseEnv);
    expect(defaultCfg.whatsappWebhook).toBe('off');
    expect(defaultCfg.captureReader).toBe('off');
    expect(defaultCfg.whatsappIpMaxPerMin).toBe(300);
    expect(defaultCfg.whatsappSalesBot).toBe('on');
    expect(defaultCfg.whatsappSalesBotMaxPerDay).toBe(30);

    expect(() => loadConfig({ ...baseEnv, WHATSAPP_WEBHOOK: 'on' })).toThrow(/config_invalid.*WHATSAPP_VERIFY_TOKEN/);
    expect(() =>
      loadConfig({
        ...baseEnv,
        WHATSAPP_WEBHOOK: 'on',
        WHATSAPP_VERIFY_TOKEN: TEST_VERIFY_TOKEN,
        WHATSAPP_APP_SECRET: TEST_APP_SECRET,
        WHATSAPP_ACCESS_TOKEN: TEST_ACCESS_TOKEN,
        WHATSAPP_PHONE_NUMBER_ID: TEST_PHONE_NUMBER_ID,
      }),
    ).toThrow(/config_invalid.*CLAMAV_HOST/);

    // Accepts WHATSAPP_WEBHOOK=on with CLAMAV_HOST=clamav + all 4 Meta vars
    const okWaCfg = loadConfig({
      ...baseEnv,
      WHATSAPP_WEBHOOK: 'on',
      WHATSAPP_VERIFY_TOKEN: TEST_VERIFY_TOKEN,
      WHATSAPP_APP_SECRET: TEST_APP_SECRET,
      WHATSAPP_ACCESS_TOKEN: TEST_ACCESS_TOKEN,
      WHATSAPP_PHONE_NUMBER_ID: TEST_PHONE_NUMBER_ID,
      CLAMAV_HOST: 'clamav',
      WHATSAPP_DISPLAY_NUMBER: '+212 6 00 00 00 00',
      WHATSAPP_SALES_BOT: 'off',
      WHATSAPP_SALES_BOT_MAX_PER_DAY: '15',
    });
    expect(okWaCfg.whatsappWebhook).toBe('on');
    expect(okWaCfg.clamav?.host).toBe('clamav');
    expect(okWaCfg.whatsappDisplayNumber).toBe('+212 6 00 00 00 00');
    expect(okWaCfg.whatsappSalesBot).toBe('off');
    expect(okWaCfg.whatsappSalesBotMaxPerDay).toBe(15);
    expect(() => loadConfig({ ...baseEnv, WHATSAPP_DISPLAY_NUMBER: 'not-a-phone' })).toThrow(
      /config_invalid.*WHATSAPP_DISPLAY_NUMBER/,
    );

    const waSessions = fakeSessions({
      ventes: { userId: co.co.userIds.ventes, companyId: co.co.companyId, deviceId: co.co.deviceId },
      owner: { userId: co.co.userIds.owner, companyId: co.co.companyId, deviceId: co.co.deviceId },
    });

    // 2. buildServer with WHATSAPP_WEBHOOK=off (default) returns 404 without revealing config
    const offServer = buildServer({
      db: poolFor(t, 2),
      config: testConfig({ filesDir, filesMasterKey: masterKey }),
      sessions: waSessions,
      whatsappProvider: fakeProvider,
    });
    await offServer.ready();
    expect(
      (await offServer.inject({ method: 'GET', url: `${WHATSAPP_WEBHOOK_ROUTE}?hub.mode=subscribe&hub.verify_token=x&hub.challenge=1` })).statusCode,
    ).toBe(404);
    expect(
      (await offServer.inject({ method: 'POST', url: WHATSAPP_WEBHOOK_ROUTE, headers: { 'content-type': 'application/json' }, payload: '{}' })).statusCode,
    ).toBe(404);
    const rStatusOff = await offServer.inject({
      method: 'POST',
      url: '/v1/op/whatsapp.status',
      headers: bearer('ventes'),
      payload: {},
    });
    expect(rStatusOff.statusCode).toBe(200);
    expect(rStatusOff.json().data).toEqual({ enabled: false, displayNumber: null });
    await offServer.close();

    // 3. buildServer with WHATSAPP_WEBHOOK=on: masks hub.verify_token, redacts x-hub-signature-256, enforces 429 rate limit
    const logLines: string[] = [];
    const onServer = buildServer({
      db: poolFor(t, 2),
      config: testConfig({
        filesDir,
        filesMasterKey: masterKey,
        logLevel: 'info',
        whatsappWebhook: 'on',
        whatsappVerifyToken: TEST_VERIFY_TOKEN,
        whatsappAppSecret: TEST_APP_SECRET,
        whatsappPhoneNumberId: TEST_PHONE_NUMBER_ID,
        whatsappDisplayNumber: '+212 6 00 00 00 00',
        whatsappIpMaxPerMin: 2,
      }),
      sessions: waSessions,
      whatsappProvider: fakeProvider,
      logStream: new Writable({
        write(chunk, _enc, cb) {
          logLines.push(chunk.toString('utf8'));
          cb();
        },
      }),
    });
    await onServer.ready();

    const secretQueryToken = 'SUPER-SECRET-VERIFY-9988';
    const g1 = await onServer.inject({
      method: 'GET',
      url: `${WHATSAPP_WEBHOOK_ROUTE}?hub.mode=subscribe&hub.verify_token=${secretQueryToken}&hub.challenge=ch1`,
    });
    expect(g1.statusCode).toBe(403);
    const g2 = await onServer.inject({
      method: 'GET',
      url: `${WHATSAPP_WEBHOOK_ROUTE}?hub.mode=subscribe&hub.verify_token=${TEST_VERIFY_TOKEN}&hub.challenge=ch2`,
    });
    expect(g2.statusCode).toBe(200);
    const g3 = await onServer.inject({
      method: 'GET',
      url: `${WHATSAPP_WEBHOOK_ROUTE}?hub.mode=subscribe&hub.verify_token=${TEST_VERIFY_TOKEN}&hub.challenge=ch3`,
    });
    expect(g3.statusCode).toBe(429);

    // Also hit a normally info-logged route to exercise Fastify's req serializer masking & header redaction directly.
    const sigHeader = 'sha256=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    await onServer.inject({
      method: 'GET',
      url: `/healthz?hub.verify_token=${secretQueryToken}`,
      headers: { 'x-hub-signature-256': sigHeader },
    });

    const joinedLogs = logLines.join('');
    expect(joinedLogs).not.toContain(secretQueryToken);
    expect(joinedLogs).not.toContain(TEST_VERIFY_TOKEN);
    expect(joinedLogs).not.toContain(sigHeader);
    expect(joinedLogs).toContain('[masqu');

    // 4. HTTP self-service ops: whatsapp.status, whatsapp.link_set, whatsapp.my_links, whatsapp.link_revoke, whatsapp.links_list
    const rStatusOn = await onServer.inject({
      method: 'POST',
      url: '/v1/op/whatsapp.status',
      headers: bearer('ventes'),
      payload: {},
    });
    expect(rStatusOn.statusCode).toBe(200);
    expect(rStatusOn.json().data).toEqual({ enabled: true, displayNumber: '+212 6 00 00 00 00' });

    const selfPhone = '+212677889900';
    const rSet = await onServer.inject({
      method: 'POST',
      url: '/v1/op/whatsapp.link_set',
      headers: bearer('ventes'),
      payload: { phoneE164: selfPhone },
    });
    expect(rSet.statusCode, rSet.body).toBe(200);
    const setData = rSet.json().data as { phoneE164: string; status: string; verifyCode: string };
    expect(setData.phoneE164).toBe(selfPhone);
    expect(setData.status).toBe('pending');
    expect(setData.verifyCode).toMatch(/^MOSAID-[0-9A-F]{8}$/);

    const rMine = await onServer.inject({
      method: 'POST',
      url: '/v1/op/whatsapp.my_links',
      headers: bearer('ventes'),
      payload: {},
    });
    expect(rMine.statusCode).toBe(200);
    const mineData = rMine.json().data as Array<Record<string, unknown>>;
    expect(mineData.some((r) => r.phoneE164 === selfPhone && r.status === 'pending')).toBe(true);
    expect(mineData.every((r) => !('verifyCodeHash' in r) && !('verifyCode' in r))).toBe(true);

    // Non-manager cannot list all company links or revoke another user's link
    const rListDenied = await onServer.inject({
      method: 'POST',
      url: '/v1/op/whatsapp.links_list',
      headers: bearer('ventes'),
      payload: {},
    });
    expect(rListDenied.statusCode).toBe(403);

    const rRevokeOtherDenied = await onServer.inject({
      method: 'POST',
      url: '/v1/op/whatsapp.link_revoke',
      headers: bearer('ventes'),
      payload: { phoneE164: selfPhone, userId: co.co.userIds.owner },
    });
    expect(rRevokeOtherDenied.statusCode).toBe(403);

    // Manager (owner) can list
    const rListOwner = await onServer.inject({
      method: 'POST',
      url: '/v1/op/whatsapp.links_list',
      headers: bearer('owner'),
      payload: {},
    });
    expect(rListOwner.statusCode).toBe(200);
    expect((rListOwner.json().data as Array<{ phoneE164: string }>).some((r) => r.phoneE164 === selfPhone)).toBe(true);

    // Self-revoke without userId works for non-manager
    const rRevokeSelf = await onServer.inject({
      method: 'POST',
      url: '/v1/op/whatsapp.link_revoke',
      headers: bearer('ventes'),
      payload: { phoneE164: selfPhone },
    });
    expect(rRevokeSelf.statusCode).toBe(200);
    expect(rRevokeSelf.json().data).toEqual({ ok: true });

    await onServer.close();

    // POST rate limit verified in its own fresh buildServer instance
    const postLimitServer = buildServer({
      db: poolFor(t, 2),
      config: testConfig({
        filesDir,
        filesMasterKey: masterKey,
        whatsappWebhook: 'on',
        whatsappVerifyToken: TEST_VERIFY_TOKEN,
        whatsappAppSecret: TEST_APP_SECRET,
        whatsappPhoneNumberId: TEST_PHONE_NUMBER_ID,
        whatsappIpMaxPerMin: 2,
      }),
      sessions: waSessions,
      whatsappProvider: fakeProvider,
    });
    await postLimitServer.ready();
    const statusBody = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
    const postHeaders = { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(statusBody) };
    expect((await postLimitServer.inject({ method: 'POST', url: WHATSAPP_WEBHOOK_ROUTE, headers: postHeaders, payload: statusBody })).statusCode).toBe(200);
    expect((await postLimitServer.inject({ method: 'POST', url: WHATSAPP_WEBHOOK_ROUTE, headers: postHeaders, payload: statusBody })).statusCode).toBe(200);
    expect((await postLimitServer.inject({ method: 'POST', url: WHATSAPP_WEBHOOK_ROUTE, headers: postHeaders, payload: statusBody })).statusCode).toBe(429);
    await postLimitServer.close();
  });

  it('routes unlinked texts to Mosaid 05 sales bot (24h window, dedup, 10/hr throttle) and NEVER replies to linked users or verify codes', async () => {
    const fixedNowSec = 1_700_000_000;
    const botProvider = new FakeWhatsAppProvider();
    const logChunks: string[] = [];
    const { app, drain } = await buildWebhookApp({
      provider: botProvider,
      now: () => new Date(fixedNowSec * 1000),
      logChunks,
    });

    const prospectPhoneDigits = '212688776655';
    const prospectPhoneE164 = '+212688776655';
    const sendTextWebhook = async (id: string, from: string, text: string, timestamp?: string | null) => {
      const payload = makeTextWebhookPayload({ id, from, body: text, timestamp: timestamp === undefined ? String(fixedNowSec - 30) : timestamp });
      const res = await app.inject({
        method: 'POST',
        url: WHATSAPP_WEBHOOK_ROUTE,
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(payload) },
        payload,
      });
      expect(res.statusCode).toBe(200);
    };

    // 1. Linked verified Mosaid user sending text -> NO sales reply
    await sendTextWebhook('wamid.bot.linked.1', '212612000111', '1');
    // 1b. Revoked user (has a link row in whatsapp_sender_links) -> NO sales reply
    await sendTextWebhook('wamid.bot.revoked.1', '212677889900', '1');
    // 1c. Mistyped verification code text -> NO sales reply
    await sendTextWebhook('wamid.bot.mistyped.1', prospectPhoneDigits, 'mosaid-wrong');
    await sendTextWebhook('wamid.bot.mistyped.2', prospectPhoneDigits, 'mosaid ab12cd34');
    // 2. MOSAID-XXXXXXXX code from unlinked phone -> verification path, NO sales reply
    await sendTextWebhook('wamid.bot.code.1', prospectPhoneDigits, 'MOSAID-ABCDEF12');
    // 3. Stale (> 24h) message -> NO sales reply
    await sendTextWebhook('wamid.bot.stale.1', prospectPhoneDigits, '1', String(fixedNowSec - 86_401));
    // 4. Future timestamp -> NO sales reply
    await sendTextWebhook('wamid.bot.future.1', prospectPhoneDigits, '2', String(fixedNowSec + 60));
    // 5. Missing timestamp -> NO sales reply
    await sendTextWebhook('wamid.bot.notime.1', prospectPhoneDigits, '3', null);

    await drain();
    expect(botProvider.sentTexts).toHaveLength(0);

    // 6. Valid unlinked messages: choices 1..4 + keywords + default menu
    await sendTextWebhook('wamid.bot.ok.1', prospectPhoneDigits, '1');
    await sendTextWebhook('wamid.bot.ok.1', prospectPhoneDigits, '1'); // duplicate -> ignored
    await sendTextWebhook('wamid.bot.ok.2', prospectPhoneDigits, 'métallerie');
    await sendTextWebhook('wamid.bot.ok.3', prospectPhoneDigits, 'négoce');
    await sendTextWebhook('wamid.bot.ok.4', prospectPhoneDigits, 'marché');
    await sendTextWebhook('wamid.bot.ok.5', prospectPhoneDigits, "Mosaid c'est combien ? secret-body-xyz");
    await drain();

    expect(botProvider.sentTexts).toHaveLength(5);
    expect(botProvider.sentTexts).toEqual(
      expect.arrayContaining([
        { toE164: prospectPhoneE164, body: SALES_BOT_REPLIES.btp, previewUrl: true },
        { toE164: prospectPhoneE164, body: SALES_BOT_REPLIES.atelier, previewUrl: true },
        { toE164: prospectPhoneE164, body: SALES_BOT_REPLIES.negoce, previewUrl: true },
        { toE164: prospectPhoneE164, body: SALES_BOT_REPLIES.marches, previewUrl: true },
        { toE164: prospectPhoneE164, body: SALES_BOT_REPLIES.pricing, previewUrl: true },
      ]),
    );
    expect(botProvider.sentInteractives).toHaveLength(0);
    expect(botProvider.sentTemplates).toHaveLength(0);

    // 7. Per-phone throttle stops > 10 replies/hr (5 already sent -> send 7 more -> total capped at 10)
    for (let i = 6; i <= 12; i += 1) {
      await sendTextWebhook(`wamid.bot.ok.${i}`, prospectPhoneDigits, 'bonjour');
    }
    await drain();
    expect(botProvider.sentTexts.length + botProvider.sentInteractives.length).toBe(10);
    expect(botProvider.sentInteractives).toHaveLength(5);

    // 8. Logs contain zero phone numbers, zero message bodies, zero verify tokens
    const logs = logChunks.join('');
    expect(logs).toContain('sales_bot_throttled');
    expect(logs).not.toContain(prospectPhoneDigits);
    expect(logs).not.toContain(prospectPhoneE164);
    expect(logs).not.toContain('secret-body-xyz');
    expect(logs).not.toContain('MOSAID-ABCDEF12');
    expect(logs).not.toContain(TEST_ACCESS_TOKEN);
    expect(logs).not.toContain(TEST_APP_SECRET);

    // 9. Sales bot kill switch (salesBotEnabled: false) suppresses ALL replies independently
    const disabledBotProvider = new FakeWhatsAppProvider();
    const { app: disabledBotApp, drain: disabledBotDrain } = await buildWebhookApp({
      provider: disabledBotProvider,
      now: () => new Date(fixedNowSec * 1000),
      salesBotEnabled: false,
    });
    const offBotPayload = makeTextWebhookPayload({
      id: 'wamid.bot.off.1',
      from: prospectPhoneDigits,
      body: '1',
      timestamp: String(fixedNowSec - 10),
    });
    expect(
      (await disabledBotApp.inject({
        method: 'POST',
        url: WHATSAPP_WEBHOOK_ROUTE,
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(offBotPayload) },
        payload: offBotPayload,
      })).statusCode,
    ).toBe(200);
    await disabledBotDrain();
    expect(disabledBotProvider.sentTexts).toHaveLength(0);
    await disabledBotApp.close();

    // 10. NIT checks via webhook: "Mosaid 2026 ?" and "la demo ne marche pas" get sales menu
    const nitProvider = new FakeWhatsAppProvider();
    const { app: nitApp, drain: nitDrain } = await buildWebhookApp({
      provider: nitProvider,
      now: () => new Date(fixedNowSec * 1000),
      mediaPollMs: 60_000,
    });
    for (const [id, text] of [
      ['wamid.bot.nit.year', 'Mosaid 2026 ?'],
      ['wamid.bot.nit.neg', 'la demo ne marche pas'],
      ['wamid.bot.nit.code', 'mosaid ab12cd34'],
      ['wamid.bot.nit.wrong', 'mosaid-wrong'],
      ['wamid.bot.nit.demo', 'je veux une démo'],
    ] as const) {
      const p = makeTextWebhookPayload({
        id,
        from: prospectPhoneDigits,
        body: text,
        timestamp: String(fixedNowSec - 10),
      });
      expect(
        (await nitApp.inject({
          method: 'POST',
          url: WHATSAPP_WEBHOOK_ROUTE,
          headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(p) },
          payload: p,
        })).statusCode,
      ).toBe(200);
    }
    await nitDrain();
    expect(nitProvider.sentInteractives).toHaveLength(2);
    expect(nitProvider.sentInteractives.every((x) => x.kind === 'button' && x.headerImageUrl === SALES_BOT_WELCOME_IMAGE_FR)).toBe(true);
    expect(nitProvider.sentTexts).toEqual([
      { toE164: prospectPhoneE164, body: SALES_BOT_REPLIES.trial, previewUrl: true },
    ]);
    await nitApp.close();

    await app.close();
  });

  it('handles branded interactive welcome/list E2E, upstream fallback, custom stub fallback, and suppresses linked/revoked taps', async () => {
    const fixedNowSec = 1_700_000_000;
    const prospectPhoneDigits = '212688554433';
    const prospectPhoneE164 = '+212688554433';
    const provider = new FakeWhatsAppProvider();
    const logChunks: string[] = [];
    const { app, drain } = await buildWebhookApp({
      provider,
      now: () => new Date(fixedNowSec * 1000),
      logChunks,
      mediaPollMs: 60_000,
    });

    const sendRaw = async (payload: string) => {
      const res = await app.inject({
        method: 'POST',
        url: WHATSAPP_WEBHOOK_ROUTE,
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(payload) },
        payload,
      });
      expect(res.statusCode).toBe(200);
    };

    // Linked (212612000111) & revoked (212677889900) get ZERO replies even on interactive taps
    await sendRaw(makeInteractiveWebhookPayload({ id: 'wamid.int.linked', from: '212612000111', replyType: 'button_reply', replyId: 'wa_sectors_fr', timestamp: String(fixedNowSec - 10) }));
    await sendRaw(makeInteractiveWebhookPayload({ id: 'wamid.int.revoked', from: '212677889900', replyType: 'list_reply', replyId: 'wa_btp_fr', timestamp: String(fixedNowSec - 10) }));
    await drain();
    expect(provider.sentInteractives).toHaveLength(0);
    expect(provider.sentTexts).toHaveLength(0);

    // Unlinked FR & AR welcome -> Style B banner buttons
    await sendRaw(makeTextWebhookPayload({ id: 'wamid.int.hi.fr', from: prospectPhoneDigits, body: 'bonjour', timestamp: String(fixedNowSec - 10) }));
    await sendRaw(makeTextWebhookPayload({ id: 'wamid.int.hi.ar', from: prospectPhoneDigits, body: 'السلام عليكم', timestamp: String(fixedNowSec - 10) }));
    // Button taps -> 5-row sector lists
    await sendRaw(makeInteractiveWebhookPayload({ id: 'wamid.int.sec.fr', from: prospectPhoneDigits, replyType: 'button_reply', replyId: 'wa_sectors_fr', timestamp: String(fixedNowSec - 10) }));
    await sendRaw(makeInteractiveWebhookPayload({ id: 'wamid.int.sec.ar', from: prospectPhoneDigits, replyType: 'button_reply', replyId: 'wa_sectors_ar', timestamp: String(fixedNowSec - 10) }));
    // List taps -> text with previewUrl: true
    await sendRaw(makeInteractiveWebhookPayload({ id: 'wamid.int.btp.fr', from: prospectPhoneDigits, replyType: 'list_reply', replyId: 'wa_btp_fr', timestamp: String(fixedNowSec - 10) }));
    await sendRaw(makeInteractiveWebhookPayload({ id: 'wamid.int.mar.ar', from: prospectPhoneDigits, replyType: 'list_reply', replyId: 'wa_marches_ar', timestamp: String(fixedNowSec - 10) }));
    // Direct pricing triggers -> pricing text with previewUrl: true
    await sendRaw(makeTextWebhookPayload({ id: 'wamid.int.prix', from: prospectPhoneDigits, body: 'prix', timestamp: String(fixedNowSec - 10) }));
    await sendRaw(makeTextWebhookPayload({ id: 'wamid.int.five', from: prospectPhoneDigits, body: '5', timestamp: String(fixedNowSec - 10) }));
    await sendRaw(makeTextWebhookPayload({ id: 'wamid.int.arprice', from: prospectPhoneDigits, body: 'الأسعار', timestamp: String(fixedNowSec - 10) }));
    await drain();

    expect(provider.sentInteractives).toHaveLength(4);
    expect(provider.sentInteractives.some((m) => m.kind === 'button' && m.headerImageUrl === SALES_BOT_WELCOME_IMAGE_FR)).toBe(true);
    expect(provider.sentInteractives.some((m) => m.kind === 'button' && m.headerImageUrl === SALES_BOT_WELCOME_IMAGE_AR)).toBe(true);
    expect(provider.sentInteractives.some((m) => m.kind === 'list' && m.rows.length === 5 && m.headerText === 'Mosaid · Secteurs')).toBe(true);
    expect(provider.sentInteractives.some((m) => m.kind === 'list' && m.rows.length === 5 && m.headerText === 'Mosaid · القطاعات')).toBe(true);
    expect(provider.sentTexts).toHaveLength(5);
    expect(provider.sentTexts).toEqual(
      expect.arrayContaining([
        { toE164: prospectPhoneE164, body: SALES_BOT_REPLIES.btp, previewUrl: true },
        { toE164: prospectPhoneE164, body: SALES_BOT_REPLIES_AR.marches, previewUrl: true },
        { toE164: prospectPhoneE164, body: SALES_BOT_REPLIES.pricing, previewUrl: true },
        { toE164: prospectPhoneE164, body: SALES_BOT_REPLIES_AR.pricing, previewUrl: true },
      ]),
    );
    await app.close();

    // sendInteractive clearly refused (4xx) falls back cleanly to plain-text menu (previewUrl: false)
    const fallbackProvider = new FakeWhatsAppProvider();
    let refusal = 400;
    fallbackProvider.sendInteractive = async () => {
      throw new WhatsAppProviderError('upstream_error', refusal || undefined);
    };
    const fbLogs: string[] = [];
    const { app: fbApp, drain: fbDrain } = await buildWebhookApp({
      provider: fallbackProvider,
      now: () => new Date(fixedNowSec * 1000),
      logChunks: fbLogs,
      mediaPollMs: 60_000,
    });
    const fbPayload = makeTextWebhookPayload({ id: 'wamid.int.fb', from: '212688554422', body: 'bonjour', timestamp: String(fixedNowSec - 10) });
    expect(
      (await fbApp.inject({
        method: 'POST',
        url: WHATSAPP_WEBHOOK_ROUTE,
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(fbPayload) },
        payload: fbPayload,
      })).statusCode,
    ).toBe(200);
    await fbDrain();
    expect(fallbackProvider.sentTexts).toEqual([
      { toE164: '+212688554422', body: SALES_BOT_REPLIES.menu, previewUrl: false },
    ]);
    expect(fbLogs.join('')).toContain('whatsapp_sales_bot_interactive_fallback');
    // 502, or a cut without any answer: the menu may have arrived, nothing is sent a second time
    for (const code of [502, 0]) {
      refusal = code;
      const again = makeTextWebhookPayload({ id: `wamid.int.fb.${code}`, from: '212688554422', body: 'bonjour', timestamp: String(fixedNowSec - 10) });
      const res = await fbApp.inject({
        method: 'POST',
        url: WHATSAPP_WEBHOOK_ROUTE,
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(again) },
        payload: again,
      });
      expect(res.statusCode).toBe(200);
      await fbDrain();
      expect(fallbackProvider.sentTexts, String(code)).toHaveLength(1);
    }
    await fbApp.close();

    // Prototype keys sent via webhook from an unlinked number return HTTP 200 and send the normal FR welcome menu
    const protoProvider = new FakeWhatsAppProvider();
    const protoLogs: string[] = [];
    const { app: protoApp, drain: protoDrain } = await buildWebhookApp({
      provider: protoProvider,
      now: () => new Date(fixedNowSec * 1000),
      logChunks: protoLogs,
      mediaPollMs: 60_000,
    });
    for (const [idx, protoBody] of (['constructor', '__proto__'] as const).entries()) {
      const protoPayload = makeTextWebhookPayload({
        id: `wamid.int.proto.${idx}`,
        from: '212688554411',
        body: protoBody,
        timestamp: String(fixedNowSec - 10),
      });
      const res = await protoApp.inject({
        method: 'POST',
        url: WHATSAPP_WEBHOOK_ROUTE,
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(protoPayload) },
        payload: protoPayload,
      });
      expect(res.statusCode).toBe(200);
    }
    await protoDrain();
    expect(protoProvider.sentInteractives).toHaveLength(2);
    expect(
      protoProvider.sentInteractives.every(
        (m) => m.kind === 'button' && m.headerImageUrl === SALES_BOT_WELCOME_IMAGE_FR,
      ),
    ).toBe(true);
    expect(protoProvider.sentTexts).toHaveLength(0);
    await protoApp.close();
  });

  it('alerts zero-PII on failed media, sends bilingual FR/AR notice once inside 24h, expires stuck rows, and supports whatsapp-queue CLI', async () => {
    // Use a dedicated verified sender (owner) so this test is isolated from earlier ventes quota tests.
    const alertPhoneDigits = '212612000222';
    const alertPhoneE164 = '+212612000222';
    const [ownerLink] = await t.asUser(co.as('owner'), (q) =>
      q<{ r: { verifyCode: string } }>(
        'SELECT app.whatsapp_sender_link_set($1::uuid, $2::text) AS r',
        [co.co.userIds.owner, alertPhoneE164],
      ),
    );
    await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_auth');
      const codeHash = createHash('sha256').update(ownerLink!.r.verifyCode, 'utf8').digest('hex');
      await q('SELECT auth.whatsapp_verify_link($1::text, $2::text)', [alertPhoneE164, codeHash]);
    });

    const alerts: Array<{ msg: string; opts?: { click?: string; tags?: string } }> = [];
    const alert: LeadAlert = (msg, opts) => {
      alerts.push({ msg, opts });
    };
    const notifyProvider = new FakeWhatsAppProvider();
    notifyProvider.seedMedia('m-fail-inf', { bytes: VALID_PNG, reportedMime: 'image/png' });
    notifyProvider.seedMedia('m-fail-gen', { bytes: SPOOFED_HTML, reportedMime: 'text/html' });

    const infectedScanner: MalwareScanner = {
      enabled: true,
      scan: async () => ({ status: 'infected', signature: 'Eicar-Test' }),
    };

    const { app, drain } = await buildWebhookApp({
      provider: notifyProvider,
      scanner: infectedScanner,
      alert,
      mediaPollMs: 60_000,
    });

    // 1. Permanent infected failure -> ONE zero-PII alert + ONE bilingual security notice + caption cleared
    const infPayload = makeMediaWebhookPayload({
      id: 'wamid.alert.inf.1',
      from: alertPhoneDigits,
      mediaId: 'm-fail-inf',
      caption: 'secret-caption-never-alerted',
    });
    expect(
      (await app.inject({
        method: 'POST',
        url: WHATSAPP_WEBHOOK_ROUTE,
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(infPayload) },
        payload: infPayload,
      })).statusCode,
    ).toBe(200);
    await drain();

    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.opts).toEqual({ title: 'Mosaid - WhatsApp capture', tags: 'warning' });
    expect(alerts[0]!.msg).toContain('infected_file');
    expect(alerts[0]!.msg).not.toContain(alertPhoneDigits);
    expect(alerts[0]!.msg).not.toContain('secret-caption-never-alerted');
    expect(alerts[0]!.msg).not.toContain('wamid.alert.inf.1');
    expect(alerts[0]!.msg).not.toContain(TEST_ACCESS_TOKEN);
    expect(notifyProvider.sentTexts).toHaveLength(1);
    expect(notifyProvider.sentTexts[0]!.toE164).toBe(alertPhoneE164);
    expect(notifyProvider.sentTexts[0]!.previewUrl).toBeUndefined();
    expect(notifyProvider.sentTexts[0]!.body).toContain('raisons de sécurité');
    expect(notifyProvider.sentTexts[0]!.body).toContain('لأسباب أمنية');
    expect(notifyProvider.sentTemplates).toHaveLength(0);

    const [infDb] = await t.asAdmin((q) =>
      q<{ status: string; caption: string | null; sender_notified_at: string | null }>(
        `SELECT status, caption, sender_notified_at::text FROM public.whatsapp_pending_media WHERE provider_message_id = 'wamid.alert.inf.1'`,
      ),
    );
    expect(infDb?.status).toBe('failed');
    expect(infDb?.caption).toBeNull();
    expect(infDb?.sender_notified_at).not.toBeNull();

    // 2. Permanent non-infected failure -> ONE generic bilingual notice referencing app.mosaid.ma
    const genPayload = makeMediaWebhookPayload({
      id: 'wamid.alert.gen.1',
      from: alertPhoneDigits,
      mediaId: 'm-fail-gen',
      caption: 'another-secret-caption',
    });
    expect(
      (await app.inject({
        method: 'POST',
        url: WHATSAPP_WEBHOOK_ROUTE,
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(genPayload) },
        payload: genPayload,
      })).statusCode,
    ).toBe(200);
    await drain();

    expect(alerts).toHaveLength(2);
    expect(alerts[1]!.msg).toContain('unsupported_media_type');
    expect(notifyProvider.sentTexts).toHaveLength(2);
    expect(notifyProvider.sentTexts[1]!.body).toContain('https://app.mosaid.ma');
    expect(notifyProvider.sentTexts[1]!.body).toContain('تعذر معالجة المستند');

    await app.close();

    // 3. Poll tick expires stuck attempts >= 10 rows (inside 24h notifies once; outside 24h alerts only, NEVER texts!)
    const pollAlerts: string[] = [];
    const pollProvider = new FakeWhatsAppProvider();
    await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_auth');
      await q(`SELECT auth.whatsapp_enqueue_media('wamid.stuck.in24', $1::text, 'mid-in24', 'cap-in24', 'receipt')`, [
        alertPhoneE164,
      ]);
      await q(`SELECT auth.whatsapp_enqueue_media('wamid.stuck.old', $1::text, 'mid-old', 'cap-old', 'receipt')`, [
        alertPhoneE164,
      ]);
    });
    await t.asAdmin((q) =>
      q(
        `UPDATE public.whatsapp_pending_media
            SET attempts = 10,
                next_retry_at = now() - interval '1 minute',
                created_at = CASE WHEN provider_message_id = 'wamid.stuck.in24' THEN now() - interval '2 hours' ELSE now() - interval '30 hours' END
          WHERE provider_message_id IN ('wamid.stuck.in24', 'wamid.stuck.old')`,
      ),
    );
    const { app: pollApp, drain: pollDrain } = await buildWebhookApp({
      provider: pollProvider,
      alert: (m) => pollAlerts.push(m),
      mediaPollMs: 100,
    });
    // Wait for first poll tick to run maintenance pass (expire + alert + notify + purge)
    await new Promise((r) => setTimeout(r, 220));
    await pollDrain();
    await pollApp.close();

    expect(pollAlerts).toHaveLength(1); // 5-min per-error-code cooldown throttles duplicate max_attempts_exceeded
    expect(pollAlerts[0]).toContain('max_attempts_exceeded');
    expect(pollProvider.sentTexts).toHaveLength(1);
    expect(pollProvider.sentTexts[0]!.toE164).toBe(alertPhoneE164);
    expect(pollProvider.sentTexts[0]!.body).toContain('https://app.mosaid.ma');

    // 4. Verify whatsapp-queue CLI helpers (args parsing, status, --failed-ids, requeue, purge)
    expect(parseWhatsAppQueueArgs(['status'])).toEqual({ cmd: 'status', failedIds: false });
    expect(parseWhatsAppQueueArgs(['status', '--failed-ids'])).toEqual({ cmd: 'status', failedIds: true });
    expect(parseWhatsAppQueueArgs(['requeue', '--all'])).toEqual({ cmd: 'requeue' });
    expect(parseWhatsAppQueueArgs(['requeue', '--id', 'w1'])).toEqual({ cmd: 'requeue', id: 'w1' });
    expect(parseWhatsAppQueueArgs(['purge', '--days', '14', '--dry-run'])).toEqual({
      cmd: 'purge',
      days: 14,
      dryRun: true,
    });
    expect(() => parseWhatsAppQueueArgs(['requeue', '--id', 'w1', '--include-infected'])).toThrow(/invalid_input/);
    expect(() => parseWhatsAppQueueArgs(['requeue', '--all', '--include-infected'])).toThrow(/invalid_input/);
    expect(() => parseWhatsAppQueueArgs(['status', '--bogus'])).toThrow(/invalid_input/);
    expect(() => parseWhatsAppQueueArgs(['requeue'])).toThrow(/invalid_input/);
    expect(() => parseWhatsAppQueueArgs(['requeue', '--id', 'w1', '--all'])).toThrow(/invalid_input/);
    expect(() => parseWhatsAppQueueArgs(['purge', '--days', '0'])).toThrow(/invalid_input/);

    const statusRows = await getWhatsAppQueueStatus(t.db);
    expect(statusRows.some((r) => r.status === 'failed' && r.last_error === 'infected_file')).toBe(true);
    expect(statusRows.some((r) => r.status === 'failed' && r.last_error === 'max_attempts_exceeded')).toBe(true);

    // Zero-PII failed IDs output: ONLY provider_message_id, last_error, failed_at
    const failedIdRows = await getWhatsAppFailedIds(t.db);
    const infFailedRow = failedIdRows.find((r) => r.provider_message_id === 'wamid.alert.inf.1');
    expect(infFailedRow).toBeDefined();
    expect(Object.keys(infFailedRow!).sort()).toEqual(['failed_at', 'last_error', 'provider_message_id']);
    expect(infFailedRow!.last_error).toBe('infected_file');
    expect(infFailedRow!.failed_at.length).toBeGreaterThan(0);

    // Requeue ALWAYS skips infected_file (both by --all and by --id)
    expect(await requeueWhatsAppFailed(t.db, { id: 'wamid.alert.inf.1' })).toBe(0);
    const requeued = await requeueWhatsAppFailed(t.db);
    expect(requeued).toBeGreaterThanOrEqual(3); // gen + stuck.in24 + stuck.old
    const [infStillFailed] = await t.asAdmin((q) =>
      q<{ status: string }>(`SELECT status FROM public.whatsapp_pending_media WHERE provider_message_id = 'wamid.alert.inf.1'`),
    );
    expect(infStillFailed?.status).toBe('failed');

    // Age wamid.alert.inf.1 to 35 days and test dry-run + real purge
    await t.asAdmin((q) =>
      q(`UPDATE public.whatsapp_pending_media SET failed_at = now() - interval '35 days' WHERE provider_message_id = 'wamid.alert.inf.1'`),
    );
    expect(await purgeWhatsAppFailed(t.db, { days: 30, dryRun: true })).toBe(1);
    expect(await purgeWhatsAppFailed(t.db, { days: 30, dryRun: false })).toBe(1);

    // Clean up test rows created here
    await t.asAdmin((q) =>
      q(
        `DELETE FROM public.whatsapp_pending_media
          WHERE provider_message_id IN ('wamid.alert.inf.1', 'wamid.alert.gen.1', 'wamid.stuck.in24', 'wamid.stuck.old')`,
      ),
    );
  });

  it('fixes #853 review: attempt-10 ClamAV outage alerts+notifies, quota_exceeded requeue redownloads, handwritten mode preserved, throttle, multi-link skipped, aborted notice unmarked', async () => {
    const ownerPhoneE164 = '+212612000222';
    const ownerPhoneDigits = '212612000222';
    const secondOwnerPhoneE164 = '+212612000333';

    // Clear any leftover pending rows from earlier tests (e.g. wamid.quota.drop.1 requeued above)
    // so poll ticks in this test observe only the rows we explicitly enqueue.
    await t.asAdmin((q) => q(`DELETE FROM public.whatsapp_pending_media WHERE status = 'pending'`));

    // --- 1. MUST #1: attempt 10 failing with ClamAV down hits 'failed', triggers alert (with title) AND 24h sender notice ---
    let fakeNowMs = Date.parse('2026-12-20T12:00:00Z');
    const downScanner: MalwareScanner = {
      enabled: true,
      scan: async () => ({ status: 'error', reason: 'clamd_down' }),
    };
    const m1Alerts: Array<{ msg: string; opts?: { click?: string; tags?: string; title?: string } }> = [];
    const m1Provider = new FakeWhatsAppProvider();
    m1Provider.seedMedia('m-clam-10', { bytes: VALID_JPEG, reportedMime: 'image/jpeg' });
    await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_auth');
      await q(
        `SELECT auth.whatsapp_enqueue_media('wamid.clam.att10', $1::text, 'm-clam-10', 'cap-clam-10', 'invoice')`,
        [ownerPhoneE164],
      );
    });
    await t.asAdmin((q) =>
      q(
        `UPDATE public.whatsapp_pending_media
            SET attempts = 9, next_retry_at = now() - interval '1 second', created_at = now() - interval '1 hour'
          WHERE provider_message_id = 'wamid.clam.att10'`,
      ),
    );
    const { app: m1App, drain: m1Drain } = await buildWebhookApp({
      provider: m1Provider,
      scanner: downScanner,
      alert: (msg, opts) => m1Alerts.push({ msg, opts }),
      now: () => new Date(fakeNowMs),
      mediaPollMs: 100,
    });
    await new Promise((r) => setTimeout(r, 220));
    await m1Drain();

    const [clam10Row] = await t.asAdmin((q) =>
      q<{ status: string; attempts: number; last_error: string; caption: string | null; sender_notified_at: string | null }>(
        `SELECT status, attempts, last_error, caption, sender_notified_at::text
           FROM public.whatsapp_pending_media WHERE provider_message_id = 'wamid.clam.att10'`,
      ),
    );
    expect(clam10Row?.status).toBe('failed');
    expect(clam10Row?.attempts).toBe(10);
    expect(clam10Row?.last_error).toBe('scanner_unavailable');
    expect(clam10Row?.caption).toBeNull();
    expect(clam10Row?.sender_notified_at).not.toBeNull();
    expect(m1Alerts).toHaveLength(1);
    expect(m1Alerts[0]!.msg).toContain('scanner_unavailable');
    expect(m1Alerts[0]!.opts).toEqual({ title: 'Mosaid - WhatsApp capture', tags: 'warning' });
    expect(m1Provider.sentTexts).toHaveLength(1);
    expect(m1Provider.sentTexts[0]!.toE164).toBe(ownerPhoneE164);

    // Alert throttle: a second scanner_unavailable inside 5 min is throttled; after 5 min it alerts again
    await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_auth');
      await q(
        `SELECT auth.whatsapp_enqueue_media('wamid.clam.att10b', $1::text, 'm-clam-10', NULL, 'invoice')`,
        [ownerPhoneE164],
      );
      await q(
        `SELECT auth.whatsapp_enqueue_media('wamid.clam.att10c', $1::text, 'm-clam-10', NULL, 'invoice')`,
        [ownerPhoneE164],
      );
    });
    await t.asAdmin((q) =>
      q(
        `UPDATE public.whatsapp_pending_media
            SET attempts = 9, next_retry_at = now() - interval '1 second', created_at = now() - interval '1 hour'
          WHERE provider_message_id = 'wamid.clam.att10b'`,
      ),
    );
    await new Promise((r) => setTimeout(r, 220));
    await m1Drain();
    expect(m1Alerts).toHaveLength(1); // throttled within 5 min
    expect(m1Provider.sentTexts).toHaveLength(2); // sender notice still delivered

    fakeNowMs += 5 * 60 * 1000 + 1;
    await t.asAdmin((q) =>
      q(
        `UPDATE public.whatsapp_pending_media
            SET attempts = 9, next_retry_at = now() - interval '1 second', created_at = now() - interval '1 hour'
          WHERE provider_message_id = 'wamid.clam.att10c'`,
      ),
    );
    await new Promise((r) => setTimeout(r, 220));
    await m1Drain();
    expect(m1Alerts).toHaveLength(2); // fires again after cooldown
    await m1App.close();

    // --- 2. NIT: aborted/failed sendText MUST NOT mark sender_notified_at ---
    const abortProvider = new FakeWhatsAppProvider();
    abortProvider.seedMedia('m-abort-1', { bytes: SPOOFED_HTML, reportedMime: 'text/html' });
    abortProvider.sendText = async () => {
      throw new WhatsAppProviderError('upstream_error');
    };
    const { app: abortApp, drain: abortDrain } = await buildWebhookApp({
      provider: abortProvider,
      mediaPollMs: 60_000,
    });
    const abortPayload = makeMediaWebhookPayload({
      id: 'wamid.abort.notice.1',
      from: ownerPhoneDigits,
      mediaId: 'm-abort-1',
    });
    expect(
      (await abortApp.inject({
        method: 'POST',
        url: WHATSAPP_WEBHOOK_ROUTE,
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(abortPayload) },
        payload: abortPayload,
      })).statusCode,
    ).toBe(200);
    await abortDrain();
    await abortApp.close();
    const [abortRow] = await t.asAdmin((q) =>
      q<{ status: string; sender_notified_at: string | null }>(
        `SELECT status, sender_notified_at::text FROM public.whatsapp_pending_media WHERE provider_message_id = 'wamid.abort.notice.1'`,
      ),
    );
    expect(abortRow).toEqual({ status: 'failed', sender_notified_at: null });

    // --- 3. SHOULD #4: multi-link user receives NO failure notice ---
    const [secondLink] = await t.asUser(co.as('owner'), (q) =>
      q<{ r: { verifyCode: string } }>(
        'SELECT app.whatsapp_sender_link_set($1::uuid, $2::text) AS r',
        [co.co.userIds.owner, secondOwnerPhoneE164],
      ),
    );
    await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_auth');
      const h = createHash('sha256').update(secondLink!.r.verifyCode, 'utf8').digest('hex');
      await q('SELECT auth.whatsapp_verify_link($1::text, $2::text)', [secondOwnerPhoneE164, h]);
    });
    const multiProvider = new FakeWhatsAppProvider();
    multiProvider.seedMedia('m-multi-fail', { bytes: SPOOFED_HTML, reportedMime: 'text/html' });
    const { app: multiApp, drain: multiDrain } = await buildWebhookApp({
      provider: multiProvider,
      mediaPollMs: 60_000,
    });
    const multiPayload = makeMediaWebhookPayload({
      id: 'wamid.multi.fail.1',
      from: ownerPhoneDigits,
      mediaId: 'm-multi-fail',
    });
    expect(
      (await multiApp.inject({
        method: 'POST',
        url: WHATSAPP_WEBHOOK_ROUTE,
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMeta(multiPayload) },
        payload: multiPayload,
      })).statusCode,
    ).toBe(200);
    await multiDrain();
    await multiApp.close();
    expect(multiProvider.sentTexts).toHaveLength(0);
    // Revoke second link so owner is single-link again
    await t.asUser(co.as('owner'), (q) =>
      q('SELECT app.whatsapp_sender_link_revoke($1::uuid, $2::text)', [co.co.userIds.owner, secondOwnerPhoneE164]),
    );

    // --- 4. SHOULD #1: requeuing a quota_exceeded row clears its drop record and ACTUALLY downloads + ingests it ---
    let quotaDownloads = 0;
    const quotaProvider = new FakeWhatsAppProvider();
    const origDl = quotaProvider.downloadMedia.bind(quotaProvider);
    quotaProvider.downloadMedia = async (mediaId, maxBytes, signal) => {
      quotaDownloads += 1;
      return origDl(mediaId, maxBytes, signal);
    };
    quotaProvider.seedMedia('m-quota-requeue', {
      bytes: Buffer.concat([VALID_PDF, Buffer.from('%quota-requeue')]),
      reportedMime: 'application/pdf',
    });
    await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_auth');
      await q(
        `SELECT auth.whatsapp_enqueue_media('wamid.quota.req.1', $1::text, 'm-quota-requeue', NULL, 'invoice')`,
        [ownerPhoneE164],
      );
      await q(`SELECT auth.whatsapp_record_drop('wamid.quota.req.1', $1::uuid)`, [co.co.companyId]);
      await q(`SELECT auth.whatsapp_fail_pending_media('wamid.quota.req.1', 'quota_exceeded', true)`);
    });
    expect(await requeueWhatsAppFailed(t.db, { id: 'wamid.quota.req.1' })).toBe(1);

    // --- 5. SHOULD #5: requeued 'handwritten' PDF row (caption scrubbed to NULL) stays 'handwritten' ---
    quotaProvider.seedMedia('m-hw-requeue', {
      bytes: Buffer.concat([VALID_PDF, Buffer.from('%hw-requeue')]),
      reportedMime: 'application/pdf',
    });
    await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_auth');
      await q(
        `SELECT auth.whatsapp_enqueue_media('wamid.hw.req.1', $1::text, 'm-hw-requeue', 'Note manuscrite', 'handwritten')`,
        [ownerPhoneE164],
      );
      await q(`SELECT auth.whatsapp_fail_pending_media('wamid.hw.req.1', 'upstream_error', true)`);
    });
    const [hwScrubbed] = await t.asAdmin((q) =>
      q<{ caption: string | null; mode: string }>(
        `SELECT caption, mode FROM public.whatsapp_pending_media WHERE provider_message_id = 'wamid.hw.req.1'`,
      ),
    );
    expect(hwScrubbed).toEqual({ caption: null, mode: 'handwritten' });
    expect(await requeueWhatsAppFailed(t.db, { id: 'wamid.hw.req.1' })).toBe(1);

    const { app: reqApp, drain: reqDrain } = await buildWebhookApp({
      provider: quotaProvider,
      mediaPollMs: 100,
    });
    await new Promise((r) => setTimeout(r, 220));
    await reqDrain();
    await reqApp.close();

    expect(quotaDownloads).toBeGreaterThanOrEqual(2);
    const reqItems = await t.asAdmin((q) =>
      q<{ provider_message_id: string; capture_mode: string; inbox_item_id: string | null }>(`
        SELECT m.provider_message_id, i.capture_mode, m.inbox_item_id::text
          FROM public.whatsapp_inbound_messages m
          JOIN public.inbox_items i ON i.company_id = m.company_id AND i.id = m.inbox_item_id
         WHERE m.provider_message_id IN ('wamid.quota.req.1', 'wamid.hw.req.1')
         ORDER BY m.provider_message_id
      `),
    );
    expect(reqItems.map((r) => ({ id: r.provider_message_id, mode: r.capture_mode }))).toEqual([
      { id: 'wamid.hw.req.1', mode: 'handwritten' },
      { id: 'wamid.quota.req.1', mode: 'invoice' },
    ]);
    expect(reqItems.every((r) => r.inbox_item_id !== null)).toBe(true);

    // Clean up pending rows created here
    await t.asAdmin((q) =>
      q(
        `DELETE FROM public.whatsapp_pending_media
          WHERE provider_message_id IN ('wamid.clam.att10', 'wamid.clam.att10b', 'wamid.clam.att10c', 'wamid.abort.notice.1', 'wamid.multi.fail.1')`,
      ),
    );
  });
});
