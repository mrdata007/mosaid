// 1618: Pack BTP & Marchés publics ad funnel — API multi-offer routing, Brevo pack settings,
// self-signup UTM attribution, CLI funnel args, and WhatsApp sales-bot PACK BTP triggers.
import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { parseGuideSyncArgs } from '../src/cli/guide-leads-sync.js';
import { loadConfig, type Config } from '../src/config.js';
import { GUIDE_OFFER_REDIRECT, guideDoiBody, packBtpSettingsFromEnv, type GuideLead } from '../src/mail/brevo-guide.js';
import { GUIDE_LEADS_ROUTE, GUIDE_TOKEN_ROUTE } from '../src/public/guide-leads.js';
import { SELF_SIGNUP_ROUTE } from '../src/public/self-signup.js';
import { buildServer } from '../src/server.js';
import { poolFor, testConfig } from './helpers.js';
import {
  buildSalesBotMessage,
  isPotentialVerifyCodeText,
  SALES_BOT_PACK_BTP_URL_AR,
  SALES_BOT_PACK_BTP_URL_FR,
  SALES_BOT_TRIAL_MARCHES_URL_AR,
  SALES_BOT_TRIAL_MARCHES_URL_FR,
} from '../src/whatsapp/sales-bot.js';

const ORIGIN = 'https://mosaid.ma';
const SEAL_PUB = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey;

let t: TestDb;
let clockMs = Date.UTC(2026, 11, 24, 18, 0, 0);

const baseConfig = (over: Partial<Config> = {}): Config =>
  testConfig({
    publicSiteOrigins: [ORIGIN],
    selfSignupEnabled: true,
    guideBrevo: { listId: 3, templateId: 12 },
    packBtpBrevo: { listId: 8, templateId: 21 },
    guideIpMaxPerHour: 30,
    guideNetMaxPerHour: 60,
    guideBrevoDailyMax: 100,
    ...over,
  });

beforeAll(async () => {
  t = await createTestDb();
}, 240_000);

afterAll(async () => {
  await t.db.close();
});

beforeEach(async () => {
  clockMs += 10_000;
  await t.asAdmin(async (q) => {
    await q('DELETE FROM auth.guide_leads');
    await q('DELETE FROM auth.guide_brevo_calls');
    await q('DELETE FROM auth.self_signups');
    await q('DELETE FROM app.lifecycle_event_outbox');
  });
});

describe('1618 Brevo pack-btp settings & DOI redirect', () => {
  it('parses BREVO_PACK_BTP_* env vars cleanly and throws only variable name on invalid input', () => {
    expect(packBtpSettingsFromEnv({})).toBeNull();
    expect(packBtpSettingsFromEnv({ BREVO_PACK_BTP_LIST_ID: '8' })).toBeNull();
    expect(packBtpSettingsFromEnv({ BREVO_PACK_BTP_LIST_ID: '8', BREVO_PACK_BTP_DOI_TEMPLATE_ID: '21' })).toEqual({ listId: 8, templateId: 21 });
    expect(() => packBtpSettingsFromEnv({ BREVO_PACK_BTP_LIST_ID: 'bad', BREVO_PACK_BTP_DOI_TEMPLATE_ID: '21' })).toThrow(/^BREVO_PACK_BTP_LIST_ID$/);
    expect(() => packBtpSettingsFromEnv({ BREVO_PACK_BTP_LIST_ID: '8', BREVO_PACK_BTP_DOI_TEMPLATE_ID: '0' })).toThrow(/^BREVO_PACK_BTP_DOI_TEMPLATE_ID$/);

    const cfgBase = { DATABASE_URL: 'postgres://x/y', PIN_PEPPER: 'p'.repeat(40), COOKIE_SECURE: 'false', HOST: '127.0.0.1', WEB_ORIGINS: 'http://127.0.0.1:5173' };
    expect(loadConfig(cfgBase).packBtpBrevo).toBeNull();
    expect(loadConfig({ ...cfgBase, BREVO_PACK_BTP_LIST_ID: '8', BREVO_PACK_BTP_DOI_TEMPLATE_ID: '21' }).packBtpBrevo).toEqual({ listId: 8, templateId: 21 });
  });

  it('routes DOI redirect and default SOURCE by offer (pack-btp FR & AR)', () => {
    const frLead: GuideLead = { offer: 'pack-btp', email: 'omar@btp-maroc.ma', firstName: 'Omar', sector: 'marches', language: 'fr', source: null };
    const arLead: GuideLead = { offer: 'pack-btp', email: 'salma@btp-maroc.ma', firstName: 'سلمى', sector: 'btp', language: 'ar', source: 'meta-pack' };
    expect(guideDoiBody({ listId: 8, templateId: 21 }, frLead)).toEqual({
      email: 'omar@btp-maroc.ma',
      includeListIds: [8],
      templateId: 21,
      redirectionUrl: GUIDE_OFFER_REDIRECT['pack-btp'].fr,
      attributes: { PRENOM: 'Omar', SECTEUR: 'Marchés publics', SOURCE: 'pack-btp' },
    });
    expect(guideDoiBody({ listId: 8, templateId: 21 }, arLead)).toEqual({
      email: 'salma@btp-maroc.ma',
      includeListIds: [8],
      templateId: 21,
      redirectionUrl: GUIDE_OFFER_REDIRECT['pack-btp'].ar,
      attributes: { PRENOM: 'سلمى', SECTEUR: 'BTP', SOURCE: 'meta-pack' },
    });
  });

  it('parses CLI funnel command args cleanly', () => {
    expect(parseGuideSyncArgs(['funnel'])).toEqual({ cmd: 'funnel', days: 30 });
    expect(parseGuideSyncArgs(['funnel', '--days', '14'])).toEqual({ cmd: 'funnel', days: 14 });
    expect(() => parseGuideSyncArgs(['funnel', '--days', '0'])).toThrow();
    expect(() => parseGuideSyncArgs(['funnel', '--days', '400'])).toThrow();
  });
});

describe('1618 HTTP routes: pack-btp lead capture & attributed self-signup', () => {
  it('returns 404 for offre=pack-btp when only guide-2027 is enabled, and accepts when enabled', async () => {
    const onlyGuide = buildServer({
      db: poolFor(t),
      config: baseConfig({ packBtpBrevo: null }),
      now: () => new Date(clockMs),
      guideBrevo: async () => ({ ok: true }),
    });
    const tokRes = await onlyGuide.inject({ method: 'GET', url: GUIDE_TOKEN_ROUTE, headers: { origin: ORIGIN } });
    expect(tokRes.statusCode).toBe(200);
    const { token } = tokRes.json() as { token: string };
    clockMs += 4_000;
    const blocked = await onlyGuide.inject({
      method: 'POST',
      url: GUIDE_LEADS_ROUTE,
      headers: { origin: ORIGIN, accept: 'application/json', 'content-type': 'application/json' },
      payload: { prenom: 'Omar', email: 'omar@btp-maroc.ma', secteur: 'marches', langue: 'fr', consentement: 'oui', offre: 'pack-btp', jeton: token },
    });
    expect(blocked.statusCode).toBe(404);
    await onlyGuide.close();

    const sent: GuideLead[] = [];
    const jobs: Promise<void>[] = [];
    const both = buildServer({
      db: poolFor(t),
      config: baseConfig(),
      now: () => new Date(clockMs),
      guideBrevo: async (lead) => {
        sent.push(lead);
        return { ok: true };
      },
      guideTrack: (j) => jobs.push(j),
    });
    const tok2 = ((await both.inject({ method: 'GET', url: GUIDE_TOKEN_ROUTE, headers: { origin: ORIGIN } })).json() as { token: string }).token;
    clockMs += 4_000;
    const res = await both.inject({
      method: 'POST',
      url: GUIDE_LEADS_ROUTE,
      headers: { origin: ORIGIN, accept: 'application/json', 'content-type': 'application/json' },
      payload: {
        prenom: 'Omar',
        email: 'omar@btp-maroc.ma',
        secteur: 'marches',
        langue: 'fr',
        consentement: 'oui',
        offre: 'pack-btp',
        source: 'pack-btp',
        utm_source: 'meta',
        utm_medium: 'paid',
        utm_campaign: 'pack_btp_v1',
        utm_content: 'fr_bpde',
        jeton: tok2,
      },
    });
    expect(res.statusCode).toBe(200);
    await Promise.all(jobs);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ offer: 'pack-btp', email: 'omar@btp-maroc.ma', sector: 'marches', source: 'pack-btp' });

    // Plain HTML form without JS redirects to /pack-btp/ar.html#erreur
    const noJs = await both.inject({
      method: 'POST',
      url: GUIDE_LEADS_ROUTE,
      headers: { origin: ORIGIN, accept: 'text/html', 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ prenom: 'سلمى', email: 'salma@btp-maroc.ma', secteur: 'btp', langue: 'ar', consentement: 'oui', offre: 'pack-btp' }).toString(),
    });
    expect(noJs.statusCode).toBe(303);
    expect(noJs.headers.location).toBe(`${ORIGIN}/pack-btp/ar.html#erreur`);
    await both.close();
  });

  it('persists optional UTM attribution on POST /v1/public/signup without failing on overlong tags', async () => {
    const app = buildServer({
      db: poolFor(t),
      config: baseConfig(),
      now: () => new Date(clockMs),
      activationSealKey: SEAL_PUB,
    });
    const res = await app.inject({
      method: 'POST',
      url: SELF_SIGNUP_ROUTE,
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      payload: {
        entreprise: 'BTP Atlas Nord SARL',
        metier: 'btp',
        ville: 'Rabat',
        nom_complet: 'Karim Idrissi',
        email: 'karim@atlas-nord.ma',
        telephone: '+212612345678',
        langue: 'fr',
        cgu: 'oui',
        formule: 'marches',
        source: 'pack-btp',
        utm_source: 'meta',
        utm_medium: 'paid',
        utm_campaign: 'pack_btp_v1',
        utm_content: 'x'.repeat(180),
      },
    });
    expect(res.statusCode).toBe(200);
    const saved = await t.asAdmin((q) =>
      q<{ plan_tier: string; source: string | null; utm_source: string | null; utm_campaign: string | null; utm_content: string | null }>(
        `SELECT plan_tier, source, utm_source, utm_campaign, utm_content FROM auth.self_signups WHERE owner_email = 'karim@atlas-nord.ma'`,
      ),
    );
    expect(saved).toHaveLength(1);
    expect(saved[0]).toEqual({
      plan_tier: 'marches',
      source: 'pack-btp',
      utm_source: 'meta',
      utm_campaign: 'pack_btp_v1',
      utm_content: 'x'.repeat(100),
    });
    await app.close();
  });
});

describe('1618 WhatsApp sales-bot PACK BTP triggers', () => {
  it('routes FR and AR Pack BTP keywords to interactive button messages with titles <= 20 chars', () => {
    for (const phrase of ['PACK BTP', 'Bonjour, je veux le pack marchés publics', 'excel btp', 'bpde']) {
      const msg = buildSalesBotMessage(phrase);
      expect(msg.kind, phrase).toBe('button');
      if (msg.kind === 'button') {
        expect(msg.body).toContain(SALES_BOT_PACK_BTP_URL_FR);
        expect(msg.buttons).toHaveLength(3);
        for (const b of msg.buttons) expect(b.title.length, b.title).toBeLessThanOrEqual(20);
      }
    }

    for (const phrase of ['باك BTP', 'السلام عليكم أريد ملفات الصفقات', 'نماذج البناء']) {
      const msg = buildSalesBotMessage(phrase);
      expect(msg.kind, phrase).toBe('button');
      if (msg.kind === 'button') {
        expect(msg.body).toContain(SALES_BOT_PACK_BTP_URL_AR);
        expect(msg.buttons).toHaveLength(3);
        for (const b of msg.buttons) expect(b.title.length, b.title).toBeLessThanOrEqual(20);
      }
    }
  });

  it('handles wa_trial_marches interactive buttons and preserves existing menu/sector/verify behavior', () => {
    const fr = buildSalesBotMessage('wa_trial_marches_fr');
    expect(fr.kind).toBe('text');
    if (fr.kind === 'text') expect(fr.body).toContain(SALES_BOT_TRIAL_MARCHES_URL_FR);

    const ar = buildSalesBotMessage('wa_trial_marches_ar');
    expect(ar.kind).toBe('text');
    if (ar.kind === 'text') expect(ar.body).toContain(SALES_BOT_TRIAL_MARCHES_URL_AR);

    // Existing sector keywords still go to sector replies, not Pack BTP.
    expect(buildSalesBotMessage('1').kind).toBe('text');
    expect(buildSalesBotMessage('btp').kind).toBe('text');
    expect(buildSalesBotMessage('4').kind).toBe('text');
    expect(isPotentialVerifyCodeText('MOSAID-12345678')).toBe(true);
  });
});
