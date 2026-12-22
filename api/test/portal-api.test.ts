// W5-7: Portal HTTP API tests (auth limits, anti-enumeration, POST link flow, cookie flags, CSRF/origin,
// blocked vs read-only company, cached PDF + per-session rate limit, decrypted Drive download, PIN switch).
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { LETTERHEAD_PATH } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { catalog } from '../src/cli/company-copy-data.js';
import { loadConfig } from '../src/config.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { encryptStream, newDataKey, wrapKey } from '../src/files/crypto.js';
import { diskStore } from '../src/files/store.js';
import { recordingMailer } from '../src/mail/mailer.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { a4Png } from './letterhead-pictures.js';

const PORTAL_ORIGIN = 'https://portail.mosaid.ma';
const PORTAL_HEADERS = { origin: PORTAL_ORIGIN, 'x-mosaid-portal': '1' };
const masterKey = { id: 'k1', key: Buffer.alloc(32, 9) };

let t: TestDb;
let C: InvoicingCo;
let pool: DbPool;
let portalPool: DbPool;
let filesDir: string;
let mailer: ReturnType<typeof recordingMailer>;
let app: ReturnType<typeof buildServer>;
let today = '';
let portalCode = '';
let customerId = '';
let invoiceId = '';

const contexts = new Map<string, Session>();
const sessions: SessionResolver = async (_c, token) => contexts.get(token) ?? null;

function tokenFor(role: Role, withPin = true): string {
  const k = `${C.co.companyId}.${role}.${withPin ? 'pin' : 'nopin'}`;
  contexts.set(k, {
    userId: C.co.userIds[role],
    companyId: C.co.companyId,
    deviceId: C.co.deviceId,
    isShop: false,
    pinVerifiedAt: withPin ? new Date() : null,
  });
  return k;
}

function extractCookie(setCookie: string | string[] | undefined, name: string): { raw: string; pair: string } {
  const arr = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const found = arr.find((c) => c.startsWith(`${name}=`));
  if (!found) throw new Error(`Cookie ${name} not found in ${JSON.stringify(arr)}`);
  return { raw: found, pair: found.split(';')[0]! };
}

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Atlas Portal Test (societe fictive)', { live: true });
  today = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
  pool = poolFor(t);
  portalPool = poolFor(t);
  filesDir = await mkdtemp(join(tmpdir(), 'mosaid-portal-test-'));
  mailer = recordingMailer(true);

  app = buildServer({
    db: pool,
    portalDb: portalPool,
    config: {
      ...testConfig(),
      cookieSecure: true,
      filesDir,
      filesMasterKey: masterKey,
      portalOrigins: [PORTAL_ORIGIN],
      portalPublicUrl: PORTAL_ORIGIN,
      portalPdfMaxPerMin: 2,
    },
    sessions: mirrorSessions(sessions),
    files: diskStore(filesDir),
    portalMailer: mailer,
    portalMinAuthMs: 0,
  });

  // Create customer & posted invoice
  customerId = (
    await t.asUser(C.as('owner'), (q) =>
      q<{ id: string }>(`SELECT app.create_customer($1, 'test/customer.jpg', $2::jsonb)::text AS id`, [
        'Client API Test SARL',
        JSON.stringify({ is_company: true, legal_name: 'Client API Test SARL', ice: '002233445566778', address: 'Rue 1', city: 'Rabat' }),
      ]),
    )
  )[0]!.id;
  const chk = await t.asAdmin((q) =>
    q<{ id: string }>(`SELECT id::text FROM public.text_checks WHERE company_id = $1 AND subject_id = $2 AND status = 'waiting' LIMIT 1`, [
      C.co.companyId,
      customerId,
    ]),
  );
  if (chk[0]) {
    await t.asUser(C.as('checker'), (q) => q(`SELECT app.decide_text_check($1::uuid, true, 'ok')`, [chk[0]!.id]));
  }
  invoiceId = (
    await t.asUser(C.as('owner'), (q) =>
      q<{ id: string }>(`SELECT app.create_invoice($1::uuid, $2::jsonb, $3::date, $3::date, NULL)::text AS id`, [
        customerId,
        JSON.stringify([{ description: 'Maintenance', qty: 2, unit_price_centimes: 75000, vat_rate_bp: 2000 }]),
        today,
      ]),
    )
  )[0]!.id;
  await approveInvoiceText(t, C, invoiceId);
  await t.asUser(C.as('owner'), (q) => q(`SELECT app.post_invoice($1::uuid)`, [invoiceId]));
});

afterAll(async () => {
  await app.close();
  await rm(filesDir, { recursive: true, force: true });
  await t.db.close();
});

describe('W5-7 Portal HTTP API security & flows', () => {
  it('enabling customer portal requires owner + fresh PIN (stepUp)', async () => {
    // Owner without fresh PIN -> 401 pin_required
    const noPin = await app.inject({
      method: 'POST',
      url: '/v1/op/company.set_customer_portal',
      headers: bearer(tokenFor('owner', false)),
      payload: { on: true },
    });
    expect(noPin.statusCode).toBe(401);
    expect(noPin.json().code).toBe('pin_required');

    // Office even with PIN -> 403 forbidden_role
    const office = await app.inject({
      method: 'POST',
      url: '/v1/op/company.set_customer_portal',
      headers: bearer(tokenFor('office', true)),
      payload: { on: true },
    });
    expect(office.statusCode).toBe(403);
    expect(office.json().code).toBe('forbidden_role');

    // Owner with PIN -> 200 with portalCode
    const ok = await app.inject({
      method: 'POST',
      url: '/v1/op/company.set_customer_portal',
      headers: bearer(tokenFor('owner', true)),
      payload: { on: true },
    });
    expect(ok.statusCode).toBe(200);
    portalCode = ok.json().data.portalCode;
    expect(portalCode).toMatch(/^[a-z0-9]{8}$/);
  });

  it('CSRF / Origin guard & security headers on /v1/portal/*', async () => {
    // Missing X-Mosaid-Portal header -> 403 bad_origin
    const noHdr = await app.inject({ method: 'GET', url: `/v1/portal/public/${portalCode}` });
    expect(noHdr.statusCode).toBe(403);
    expect(noHdr.json().code).toBe('bad_origin');
    expect(noHdr.headers['cache-control']).toBe('no-store');
    expect(noHdr.headers['referrer-policy']).toBe('no-referrer');
    expect(noHdr.headers['x-robots-tag']).toBe('noindex, nofollow');

    // Wrong Origin -> 403 bad_origin
    const badOrigin = await app.inject({
      method: 'POST',
      url: '/v1/portal/auth/request-code',
      headers: { origin: 'https://evil.example', 'x-mosaid-portal': '1' },
      payload: { portalCode, email: 'x@example.ma' },
    });
    expect(badOrigin.statusCode).toBe(403);

    // Sec-Fetch-Site: cross-site -> 403 bad_origin
    const crossSite = await app.inject({
      method: 'GET',
      url: `/v1/portal/public/${portalCode}`,
      headers: { ...PORTAL_HEADERS, 'sec-fetch-site': 'cross-site' },
    });
    expect(crossSite.statusCode).toBe(403);

    // Valid portal origin + header -> 200
    const good = await app.inject({
      method: 'GET',
      url: `/v1/portal/public/${portalCode}`,
      headers: PORTAL_HEADERS,
    });
    expect(good.statusCode).toBe(200);
    expect(good.json().data).toEqual({
      status: 'ok',
      companyName: 'Atlas Portal Test (societe fictive)',
      hasLogo: false,
    });
  });

  it('invite email + no email enumeration + 5-try lockout + POST one-time link flow + cookie flags', async () => {
    mailer.sent.length = 0;

    // Invite contact -> sends invite email pointing to portail.mosaid.ma/<portalCode> (no CNDP claim!)
    const inv = await app.inject({
      method: 'POST',
      url: '/v1/op/portal.contacts_invite',
      headers: bearer(tokenFor('owner', true)),
      payload: { customerId, name: 'Amine Client', email: 'amine@clientapi.ma', language: 'fr' },
    });
    expect(inv.statusCode).toBe(200);
    expect(inv.json().data.emailSent).toBe(true);
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]!.text).toContain(`${PORTAL_ORIGIN}/${portalCode}`);
    expect(mailer.sent[0]!.text.toLowerCase()).not.toContain('cndp');
    expect(mailer.sent[0]!.text.toLowerCase()).not.toContain('certif');

    // Request code for UNKNOWN email -> uniform 200 { ok: true }, NO email sent
    mailer.sent.length = 0;
    const unk = await app.inject({
      method: 'POST',
      url: '/v1/portal/auth/request-code',
      headers: PORTAL_HEADERS,
      payload: { portalCode, email: 'nobody@unknown.ma' },
    });
    expect(unk.statusCode).toBe(200);
    expect(unk.json()).toEqual({ ok: true });
    expect(mailer.sent).toHaveLength(0);

    // Request code for KNOWN email -> identical 200 { ok: true }, email sent with 6-digit code & one-time link
    const known = await app.inject({
      method: 'POST',
      url: '/v1/portal/auth/request-code',
      headers: PORTAL_HEADERS,
      payload: { portalCode, email: 'amine@clientapi.ma' },
    });
    expect(known.statusCode).toBe(200);
    expect(known.json()).toEqual({ ok: true });
    expect(mailer.sent).toHaveLength(1);

    const codeMatch = /\b(\d{6})\b/.exec(mailer.sent[0]!.text);
    expect(codeMatch).not.toBeNull();
    const realCode = codeMatch![1]!;
    const wrongCode = realCode === '000000' ? '111111' : '000000';

    // 5 wrong attempts lock out the code -> 6th attempt even with realCode fails!
    for (let i = 0; i < 5; i++) {
      const r = await app.inject({
        method: 'POST',
        url: '/v1/portal/auth/verify-code',
        headers: PORTAL_HEADERS,
        payload: { portalCode, email: 'amine@clientapi.ma', code: wrongCode },
      });
      expect(r.statusCode).toBe(401);
      expect(r.json().code).toBe('invalid_code');
    }
    const locked = await app.inject({
      method: 'POST',
      url: '/v1/portal/auth/verify-code',
      headers: PORTAL_HEADERS,
      payload: { portalCode, email: 'amine@clientapi.ma', code: realCode },
    });
    expect(locked.statusCode).toBe(401);

    // Request fresh code -> redeem via POST /v1/portal/auth/redeem-link ("Continuer") -> sets Secure/HttpOnly/SameSite=Strict cookie!
    mailer.sent.length = 0;
    await app.inject({
      method: 'POST',
      url: '/v1/portal/auth/request-code',
      headers: PORTAL_HEADERS,
      payload: { portalCode, email: 'amine@clientapi.ma' },
    });
    const linkMatch = /connexion\?token=([A-Za-z0-9_-]+)/.exec(mailer.sent[0]!.text);
    expect(linkMatch).not.toBeNull();
    const linkToken = linkMatch![1]!;

    const redeem = await app.inject({
      method: 'POST',
      url: '/v1/portal/auth/redeem-link',
      headers: PORTAL_HEADERS,
      payload: { portalCode, token: linkToken },
    });
    expect(redeem.statusCode).toBe(200);
    const ck = extractCookie(redeem.headers['set-cookie'], '__Host-mo_portal');
    expect(ck.raw).toContain('HttpOnly');
    expect(ck.raw).toContain('Secure');
    expect(ck.raw).toContain('SameSite=Strict');
    expect(ck.raw).toContain('Path=/');

    // Reusing the same link token fails (single-use)
    const reuse = await app.inject({
      method: 'POST',
      url: '/v1/portal/auth/redeem-link',
      headers: PORTAL_HEADERS,
      payload: { portalCode, token: linkToken },
    });
    expect(reuse.statusCode).toBe(401);

    // Cached PDF download + per-session rate limit (max 2/min configured above)
    const pdf1 = await app.inject({
      method: 'GET',
      url: `/v1/portal/invoices/${invoiceId}/pdf`,
      headers: { cookie: ck.pair, origin: PORTAL_ORIGIN },
    });
    expect(pdf1.statusCode).toBe(200);
    expect(pdf1.headers['content-type']).toBe('application/pdf');
    expect(pdf1.headers['content-security-policy']).toContain('sandbox');
    expect(pdf1.rawPayload.subarray(0, 5).toString('utf8')).toBe('%PDF-');

    const pdf2 = await app.inject({
      method: 'GET',
      url: `/v1/portal/invoices/${invoiceId}/pdf`,
      headers: { cookie: ck.pair, origin: PORTAL_ORIGIN },
    });
    expect(pdf2.statusCode).toBe(200);
    expect(pdf2.rawPayload.equals(pdf1.rawPayload)).toBe(true); // served byte-identical cached PDF!

    // 3rd PDF in same minute -> 429 rate_limited
    const pdf3 = await app.inject({
      method: 'GET',
      url: `/v1/portal/invoices/${invoiceId}/pdf`,
      headers: { cookie: ck.pair, origin: PORTAL_ORIGIN },
    });
    expect(pdf3.statusCode).toBe(429);
    expect(pdf3.json().code).toBe('rate_limited');
  });

  it('shared encrypted Drive document downloads decrypted bytes cleanly on portal', async () => {
    // Sign in with a fresh session (fresh rate limit bucket)
    mailer.sent.length = 0;
    await app.inject({
      method: 'POST',
      url: '/v1/portal/auth/request-code',
      headers: PORTAL_HEADERS,
      payload: { portalCode, email: 'amine@clientapi.ma' },
    });
    const code = /\b(\d{6})\b/.exec(mailer.sent[0]!.text)![1]!;
    const v = await app.inject({
      method: 'POST',
      url: '/v1/portal/auth/verify-code',
      headers: PORTAL_HEADERS,
      payload: { portalCode, email: 'amine@clientapi.ma', code },
    });
    const ck = extractCookie(v.headers['set-cookie'], '__Host-mo_portal');

    // Create encrypted Drive file in ventes folder and share with customerId
    const keyId = randomUUID();
    const dataKey = newDataKey();
    const wrapped = wrapKey(masterKey, C.co.companyId, keyId, dataKey);
    const fileId = randomUUID();
    const plain = Buffer.from('Bon de garantie officiel - Client API', 'utf8');
    const chunks: Buffer[] = [];
    for await (const ch of encryptStream(Readable.from([plain]), dataKey, fileId)) chunks.push(ch);
    await diskStore(filesDir).put(C.co.companyId, fileId, Buffer.concat(chunks));

    const folderId = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`SELECT id::text FROM public.drive_folders WHERE company_id = $1 AND system_key = 'ventes'`, [
          C.co.companyId,
        ]),
      )
    )[0]!.id;
    await t.asAdmin(async (q) => {
      await q(`INSERT INTO public.company_file_keys (id, company_id, wrapped_key) VALUES ($1::uuid, $2::uuid, $3)`, [
        keyId,
        C.co.companyId,
        wrapped,
      ]);
      await q(
        `INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, enc, key_id, created_by)
         VALUES ($1::uuid, $2::uuid, 'drive', 'application/pdf', $3, $4, 'aesgcm-v1', $5::uuid, $6::uuid)`,
        [fileId, C.co.companyId, plain.length, 'a'.repeat(64), keyId, C.co.userIds.owner],
      );
    });
    const docId = (
      await t.asUser(C.as('owner'), (q) =>
        q<{ id: string }>(
          `SELECT app.drive_create_document_once($1::uuid, $2::uuid, 'Garantie.pdf', $3::uuid, NULL::app.chatter_record_type, NULL::uuid, NULL::text, NULL::date, NULL::date)::text AS id`,
          [randomUUID(), folderId, fileId],
        ),
      )
    )[0]!.id;

    const shareRes = await app.inject({
      method: 'POST',
      url: '/v1/op/portal.share_document',
      headers: bearer(tokenFor('owner', true)),
      payload: { customerId, driveDocumentId: docId },
    });
    expect(shareRes.statusCode).toBe(200);

    const listRes = await app.inject({
      method: 'GET',
      url: '/v1/portal/documents',
      headers: { ...PORTAL_HEADERS, cookie: ck.pair },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().data.items.map((d: { id: string }) => d.id)).toEqual([docId]);

    const dl = await app.inject({
      method: 'GET',
      url: `/v1/portal/documents/${docId}/download`,
      headers: { cookie: ck.pair, origin: PORTAL_ORIGIN },
    });
    expect(dl.statusCode).toBe(200);
    expect(dl.headers['content-type']).toContain('application/pdf');
    expect(dl.headers['content-disposition']).toContain('attachment');
    expect(dl.rawPayload.toString('utf8')).toBe('Bon de garantie officiel - Client API');

    // 1605: the customer's own download of the invoice is on the company's letterhead, once it has one
    const invoicePdf = () =>
      app.inject({ method: 'GET', url: `/v1/portal/invoices/${invoiceId}/pdf`, headers: { cookie: ck.pair, origin: PORTAL_ORIGIN } });
    const unheaded = await invoicePdf();
    expect([unheaded.statusCode, unheaded.rawPayload.includes('/Subtype /Image')]).toEqual([200, false]);
    const set = await app.inject({
      method: 'POST', url: `${LETTERHEAD_PATH}?id=${randomUUID()}`, headers: { ...bearer(tokenFor('owner')), 'content-type': 'application/octet-stream' }, payload: a4Png(),
    });
    expect(set.statusCode).toBe(200);
    const headed = await invoicePdf();
    expect([headed.statusCode, headed.rawPayload.includes('/Subtype /Image')]).toEqual([200, true]);
  });

  it('company-copy policy classifies all new public portal tables cleanly', async () => {
    const tables = await catalog(t.db);
    // catalog() throws if any company-scoped table is unclassified; verify all 3 new public portal tables are present & classified.
    expect(tables.has('portal_contacts')).toBe(true);
    expect(tables.has('portal_shared_documents')).toBe(true);
    expect(tables.has('portal_events')).toBe(true);
  });

  it('portal.contacts_invite post-hook never bypasses SESSION_PROOF_HEADER ordering in /v1/op/:name', async () => {
    const { readFile } = await import('node:fs/promises');
    const serverSrc = await readFile(new URL('../src/server.ts', import.meta.url), 'utf8');
    const inviteIdx = serverSrc.indexOf("entry.op.name === 'portal.contacts_invite'");
    const proofIdx = serverSrc.indexOf('if (observedProof !== undefined)');
    expect(inviteIdx).toBeGreaterThan(-1);
    expect(proofIdx).toBeGreaterThan(inviteIdx);
    // No early `return { data:` inside the portal.contacts_invite block before SESSION_PROOF_HEADER.
    const between = serverSrc.slice(inviteIdx, proofIdx);
    expect(between).not.toMatch(/\breturn\s+\{\s*data\s*:/);
  });

  it('production loadConfig refuses missing PORTAL_DATABASE_URL and accepts when set', () => {
    const baseProd = {
      DATABASE_URL: 'postgres://erp_api:pw@db:5432/erp',
      PIN_PEPPER: 'p'.repeat(40),
      FILES_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
      WEB_ORIGINS: 'https://app.mosaid.ma',
      NODE_ENV: 'production',
      COOKIE_SECURE: 'true',
      HOST: '0.0.0.0',
      TRUST_PROXY: 'true',
    };
    expect(() => loadConfig(baseProd)).toThrow(/PORTAL_DATABASE_URL/);
    expect(loadConfig({ ...baseProd, PORTAL_DATABASE_URL: 'postgres://erp_portal:pw@db:5432/erp' }).portalDatabaseUrl).toBe(
      'postgres://erp_portal:pw@db:5432/erp',
    );
  });

  it('throttles repeated view_* portal_events to at most once per session per minute and keeps /auth/request-code non-blocking on slow mail', async () => {
    // 1. Invite a contact, sign in, and hit /v1/portal/invoices 3 times rapidly -> only 1 view_invoices event logged
    await app.inject({
      method: 'POST',
      url: '/v1/op/portal.contacts_invite',
      headers: bearer(tokenFor('owner', true)),
      payload: { customerId, name: 'Throttle Test', email: 'throttle@client.ma', language: 'fr' },
    });
    mailer.sent.length = 0;
    await app.inject({
      method: 'POST',
      url: '/v1/portal/auth/request-code',
      headers: PORTAL_HEADERS,
      payload: { portalCode, email: 'throttle@client.ma' },
    });
    const code = /\b(\d{6})\b/.exec(mailer.sent[0]!.text)![1]!;
    const ver = await app.inject({
      method: 'POST',
      url: '/v1/portal/auth/verify-code',
      headers: PORTAL_HEADERS,
      payload: { portalCode, email: 'throttle@client.ma', code },
    });
    const ck = extractCookie(ver.headers['set-cookie'], '__Host-mo_portal');

    for (let i = 0; i < 3; i++) {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/portal/invoices',
        headers: { ...PORTAL_HEADERS, cookie: ck.pair },
      });
      expect(res.statusCode).toBe(200);
    }
    const events = await t.asAdmin((q) =>
      q<{ action: string }>(
        `SELECT e.action FROM public.portal_events e
           JOIN public.portal_contacts c ON c.id = e.contact_id
          WHERE e.company_id = $1 AND c.email = 'throttle@client.ma' AND e.action = 'view_invoices'`,
        [C.co.companyId],
      ),
    );
    expect(events).toHaveLength(1);

    // 2. Unresolved mailer promise does NOT block /v1/portal/auth/request-code response (deterministic non-blocking proof)
    let releaseMail!: () => void;
    let mailResolved = false;
    const mailGate = new Promise<void>((resolve) => {
      releaseMail = () => {
        mailResolved = true;
        resolve();
      };
    });
    const slowApp = buildServer({
      db: pool,
      portalDb: portalPool,
      config: {
        ...testConfig(),
        cookieSecure: true,
        filesDir,
        filesMasterKey: masterKey,
        portalOrigins: [PORTAL_ORIGIN],
        portalPublicUrl: PORTAL_ORIGIN,
      },
      sessions: mirrorSessions(sessions),
      files: diskStore(filesDir),
      portalMailer: {
        live: true,
        send: () => mailGate,
      },
      portalMinAuthMs: 0,
    });
    try {
      const resp = await slowApp.inject({
        method: 'POST',
        url: '/v1/portal/auth/request-code',
        headers: PORTAL_HEADERS,
        payload: { portalCode, email: 'throttle@client.ma' },
      });
      expect(resp.statusCode).toBe(200);
      expect(mailResolved).toBe(false);
    } finally {
      releaseMail();
      await slowApp.close();
    }
  });
});
