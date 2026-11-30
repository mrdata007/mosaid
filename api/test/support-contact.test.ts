import { SupportContactAnswer } from '@erp/contract';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { DbPool } from '../src/db.js';
import { webCookies } from '../src/http.js';
import { SUPPORT_ROUTE } from '../src/public/support.js';
import { buildServer } from '../src/server.js';
import { testConfig } from './helpers.js';

const BASE_ENV = {
  DATABASE_URL: 'postgres://x/y',
  PIN_PEPPER: 'p'.repeat(40),
  COOKIE_SECURE: 'false',
  HOST: '127.0.0.1',
  WEB_ORIGINS: 'http://127.0.0.1:5173',
};

const UNUSED_DB: DbPool = {
  async connect() {
    throw new Error('database should not be queried by /v1/public/support');
  },
  async end() {},
};

describe('support contact config (loadConfig)', () => {
  it('defaults to contact@mosaid.ma and null optional fields when env vars are unset', () => {
    const cfg = loadConfig(BASE_ENV);
    expect(cfg.support).toEqual({
      email: 'contact@mosaid.ma',
      phone: null,
      whatsapp: null,
      hours: null,
    });
  });

  it('trims and preserves all configured fields', () => {
    const cfg = loadConfig({
      ...BASE_ENV,
      SUPPORT_EMAIL: '  aide@mosaid.ma  ',
      SUPPORT_PHONE: '  +212 5 22 00 00 00  ',
      SUPPORT_WHATSAPP: '  +212 6 00 00 00 00  ',
      SUPPORT_HOURS: '  Lun-Ven 9h-18h  ',
    });
    expect(cfg.support).toEqual({
      email: 'aide@mosaid.ma',
      phone: '+212 5 22 00 00 00',
      whatsapp: '+212 6 00 00 00 00',
      hours: 'Lun-Ven 9h-18h',
    });
  });

  it('treats whitespace-only optional fields as null and whitespace-only email as default', () => {
    const cfg = loadConfig({
      ...BASE_ENV,
      SUPPORT_EMAIL: '   ',
      SUPPORT_PHONE: '  \t ',
      SUPPORT_WHATSAPP: '',
      SUPPORT_HOURS: '   ',
    });
    expect(cfg.support).toEqual({
      email: 'contact@mosaid.ma',
      phone: null,
      whatsapp: null,
      hours: null,
    });
  });
});

describe('GET /v1/public/support', () => {
  it('defaults when config.support is absent and requires no session, cookie, or CSRF header', async () => {
    const app = buildServer({ db: UNUSED_DB, config: testConfig() });
    await app.ready();
    try {
      const res = await app.inject({ method: 'GET', url: SUPPORT_ROUTE });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(Object.keys(body).sort()).toEqual(['email', 'hours', 'phone', 'whatsapp']);
      expect(SupportContactAnswer.parse(body)).toEqual({
        email: 'contact@mosaid.ma',
        phone: null,
        whatsapp: null,
        hours: null,
      });
    } finally {
      await app.close();
    }
  });

  it('returns configured fields from loadConfig and ignores cookies / cross-site headers', async () => {
    const cfg = loadConfig({
      ...BASE_ENV,
      SUPPORT_EMAIL: 'support@exemple.ma',
      SUPPORT_PHONE: '0522000000',
      SUPPORT_WHATSAPP: '212600000000',
      SUPPORT_HOURS: '9h - 18h',
    });
    const app = buildServer({ db: UNUSED_DB, config: cfg });
    await app.ready();
    try {
      const c = webCookies(false);
      const res = await app.inject({
        method: 'GET',
        url: SUPPORT_ROUTE,
        headers: {
          cookie: `${c.session}=stale; ${c.device}=stale`,
          'sec-fetch-site': 'cross-site',
        },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(Object.keys(body).sort()).toEqual(['email', 'hours', 'phone', 'whatsapp']);
      expect(body).toEqual({
        email: 'support@exemple.ma',
        phone: '0522000000',
        whatsapp: '212600000000',
        hours: '9h - 18h',
      });
    } finally {
      await app.close();
    }
  });

  it('returns default email and nulls when loadConfig receives whitespace-only values', async () => {
    const cfg = loadConfig({
      ...BASE_ENV,
      SUPPORT_EMAIL: '   ',
      SUPPORT_PHONE: '   ',
      SUPPORT_WHATSAPP: '   ',
      SUPPORT_HOURS: '   ',
    });
    const app = buildServer({ db: UNUSED_DB, config: cfg });
    await app.ready();
    try {
      const res = await app.inject({ method: 'GET', url: SUPPORT_ROUTE });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        email: 'contact@mosaid.ma',
        phone: null,
        whatsapp: null,
        hours: null,
      });
    } finally {
      await app.close();
    }
  });

  it('is rate-limited per IP using opIpMax', async () => {
    const app = buildServer({ db: UNUSED_DB, config: testConfig({ opIpMax: 2 }) });
    await app.ready();
    try {
      expect((await app.inject({ method: 'GET', url: SUPPORT_ROUTE })).statusCode).toBe(200);
      expect((await app.inject({ method: 'GET', url: SUPPORT_ROUTE })).statusCode).toBe(200);
      const third = await app.inject({ method: 'GET', url: SUPPORT_ROUTE });
      expect(third.statusCode).toBe(429);
      expect(third.json()).toEqual({ code: 'rate_limited' });
    } finally {
      await app.close();
    }
  });
});
