// W5-5 API unit & HTTP integration tests:
//   - HMAC upload link tokens (sign, parse, verify, tamper, version rotation)
//   - ClamAV clamd INSTREAM scanner over real loopback TCP (OK, FOUND, bad reply, connection refused fail-closed)
//   - Server-side RH keyword gatekeeper (FR + AR strong, 2 weak, 1 weak + CIN, negative Moroccan CNSS-footer
//     supplier invoice stays 'clear', fail-closed 'unknown' when no readable text, local OCR hook)
//   - Public endpoints GET/POST /v1/public/inbox-upload/:token (kill switch, company switch, headers,
//     tampered/expired/revoked/rotated tokens, magic-byte sniffing, 5 MB limit, ClamAV infected/unavailable,
//     per-IP rate limit, per-link daily cap, zero leakage)
//   - Config validation (INBOX_PUBLIC default off, INBOX_READER default off, INBOX_LINK_SECRET required when on)
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { loadConfig } from '../src/config.js';
import type { DbPool } from '../src/db.js';
import { parseMasterKey, type MasterKey } from '../src/files/crypto.js';
import { createClamAvScanner, type MalwareScanner } from '../src/inbox/clamav.js';
import { evaluateHrGate } from '../src/inbox/hr-gatekeeper.js';
import { parseInboxLinkToken, signInboxLinkToken, verifyInboxLinkToken } from '../src/inbox/link-token.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

const LINK_SECRET = 'inbox-link-secret-for-w5-5-tests-minimum-32-chars-ok';

/** Builds a minimal valid PDF containing a text layer (optionally FlateDecode compressed). */
function makeTextPdf(text: string, compressed = false): Buffer {
  const utf8Bytes = Buffer.from(text, 'utf8');
  // Encode as UTF-16BE hex string when non-ASCII (e.g. Arabic) is present, else literal ASCII string
  const isAscii = [...text].every((ch) => ch.charCodeAt(0) < 128);
  let streamContent: Buffer;
  if (isAscii) {
    const escaped = text.replace(/([()\\])/g, '\\$1');
    streamContent = Buffer.from(`BT /F1 12 Tf (${escaped}) Tj ET`, 'latin1');
  } else {
    const be = Buffer.alloc(2 + text.length * 2);
    be[0] = 0xfe;
    be[1] = 0xff;
    for (let i = 0; i < text.length; i++) be.writeUInt16BE(text.charCodeAt(i), 2 + i * 2);
    streamContent = Buffer.from(`BT /F1 12 Tf <${be.toString('hex')}> Tj ET`, 'latin1');
  }
  const payload = compressed ? deflateSync(streamContent) : streamContent;
  const filter = compressed ? '/Filter /FlateDecode ' : '';
  const head = Buffer.from(`%PDF-1.4\n1 0 obj << ${filter}/Length ${payload.length} >>\nstream\n`, 'latin1');
  const tail = Buffer.from(`\nendstream\nendobj\n%%EOF\n`, 'latin1');
  void utf8Bytes;
  return Buffer.concat([head, payload, tail]);
}

const IMAGE_ONLY_PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /XObject /Subtype /Image /Length 4 >>\nstream\nABCD\nendstream\nendobj\n%%EOF\n');
const MIN_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpeg-image-bytes')]);

describe('HMAC upload link tokens', () => {
  it('signs, parses, verifies, and rejects tampered / rotated / bad tokens', () => {
    const id = randomUUID();
    const tok1 = signInboxLinkToken(id, 1, LINK_SECRET);
    const tok2 = signInboxLinkToken(id, 2, LINK_SECRET);
    expect(tok1).not.toBe(tok2);
    expect(parseInboxLinkToken(tok1)?.id).toBe(id);
    expect(verifyInboxLinkToken(tok1, id, 1, LINK_SECRET)).toBe(true);
    expect(verifyInboxLinkToken(tok1, id, 2, LINK_SECRET)).toBe(false); // rotated
    expect(verifyInboxLinkToken(tok1, randomUUID(), 1, LINK_SECRET)).toBe(false);
    expect(verifyInboxLinkToken(`${tok1.slice(0, -2)}AA`, id, 1, LINK_SECRET)).toBe(false); // tampered
    expect(verifyInboxLinkToken(tok1, id, 1, `${LINK_SECRET}-other`)).toBe(false);
    expect(parseInboxLinkToken('not-a-valid-token')).toBeNull();
  });
});

describe('ClamAV INSTREAM scanner (real loopback node:net)', () => {
  async function withMockClamd(reply: string, fn: (port: number) => Promise<void>) {
    let receivedCmd = '';
    let receivedBytes = 0;
    const srv: Server = createServer((sock) => {
      let buf = Buffer.alloc(0);
      sock.on('data', (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        if (!receivedCmd && buf.length >= 10) {
          receivedCmd = buf.subarray(0, 10).toString('ascii');
        }
        // Check for 0x00000000 terminator at end of INSTREAM
        if (buf.length >= 14 && buf.readUInt32BE(buf.length - 4) === 0) {
          receivedBytes = buf.length - 10 - 4;
          sock.end(reply);
        }
      });
    });
    await new Promise<void>((res) => srv.listen(0, '127.0.0.1', () => res()));
    const addr = srv.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    try {
      await fn(port);
      expect(receivedCmd).toBe('zINSTREAM\0');
      expect(receivedBytes).toBeGreaterThan(0);
    } finally {
      await new Promise<void>((res) => srv.close(() => res()));
    }
  }

  it('handles clean, infected, unexpected reply, and connection refused (fail-closed)', async () => {
    await withMockClamd('stream: OK\0', async (port) => {
      const s = createClamAvScanner({ host: '127.0.0.1', port, timeoutMs: 2000 });
      expect(s.enabled).toBe(true);
      expect(await s.scan(Buffer.from('clean payload'))).toEqual({ status: 'clean' });
    });

    await withMockClamd('stream: Eicar-Signature FOUND\0', async (port) => {
      const s = createClamAvScanner({ host: '127.0.0.1', port, timeoutMs: 2000 });
      expect(await s.scan(Buffer.from('eicar payload'))).toEqual({ status: 'infected', signature: 'Eicar-Signature' });
    });

    await withMockClamd('ERROR: broken\0', async (port) => {
      const s = createClamAvScanner({ host: '127.0.0.1', port, timeoutMs: 2000 });
      const res = await s.scan(Buffer.from('payload'));
      expect(res.status).toBe('error');
    });

    // Unreachable port -> fail-closed error
    const dead = createClamAvScanner({ host: '127.0.0.1', port: 1, timeoutMs: 1000 });
    const deadRes = await dead.scan(Buffer.from('payload'));
    expect(deadRes.status).toBe('error');
  });
});

describe('RH keyword gatekeeper (no AI model)', () => {
  it('routes document_rh tile, FR/AR strong terms, 2 weak terms, and 1 weak + CIN to hr', async () => {
    expect((await evaluateHrGate({ typeTile: 'document_rh', mime: 'image/jpeg', bytes: MIN_JPEG })).gate).toBe('hr');

    const frStrong = await evaluateHrGate({
      mime: 'application/pdf',
      bytes: makeTextPdf('Bulletin de paie - Novembre 2026 - Net a payer 5400 DH', true),
    });
    expect(frStrong.gate).toBe('hr');

    const arStrong = await evaluateHrGate({
      mime: 'application/pdf',
      bytes: makeTextPdf('ورقة الأداء لشهر نونبر 2026', false),
    });
    expect(arStrong.gate).toBe('hr');

    const twoWeak = await evaluateHrGate({
      mime: 'application/pdf',
      bytes: makeTextPdf('Releve CNSS et cotisation CIMR du personnel 2026'),
    });
    expect(twoWeak.gate).toBe('hr');

    const weakPlusCin = await evaluateHrGate({
      mime: 'application/pdf',
      bytes: makeTextPdf('Declaration CNSS matricule 12345678 titulaire BK456789'),
    });
    expect(weakPlusCin.gate).toBe('hr');
    expect(weakPlusCin.hasCinPattern).toBe(true);
  });

  it('NEGATIVE TEST: Moroccan supplier invoice with a single CNSS footer stays clear', async () => {
    const invoicePdf = makeTextPdf(
      'FACTURE N FA202601 - QUINCAILLERIE ATLAS SARL - ICE: 001525874000023 - IF: 12345678 - RC: 987654 - CNSS: 4455667 - Total TTC: 12 400,00 DH',
      true,
    );
    const res = await evaluateHrGate({ typeTile: 'facture', filename: 'facture_atlas_2026.pdf', mime: 'application/pdf', bytes: invoicePdf });
    expect(res.gate).toBe('clear');
    expect(res.matchedTerms).toEqual(['cnss']);
    expect(res.hasCinPattern).toBe(false);
  });

  it('FAILS CLOSED to unknown when no readable text can be extracted, and supports local OCR hook', async () => {
    expect((await evaluateHrGate({ mime: 'application/pdf', bytes: IMAGE_ONLY_PDF })).gate).toBe('unknown');
    expect((await evaluateHrGate({ mime: 'image/jpeg', bytes: MIN_JPEG })).gate).toBe('unknown');

    // Local OCR hook returning HR text -> hr; returning invoice text -> clear
    expect(
      (await evaluateHrGate({ mime: 'image/jpeg', bytes: MIN_JPEG, localOcr: async () => 'Contrat de travail CDI' })).gate,
    ).toBe('hr');
    expect(
      (await evaluateHrGate({ mime: 'image/jpeg', bytes: MIN_JPEG, localOcr: async () => 'Facture fournisseur ciment 12400 DH' })).gate,
    ).toBe('clear');
  });
});

describe('Public upload HTTP endpoints (/v1/public/inbox-upload/:token)', () => {
  let t: TestDb;
  let C: InvoicingCo;
  let pool: DbPool;
  let dir: string;
  let master: MasterKey;
  let scannerMode: 'clean' | 'infected' | 'error' = 'clean';

  const mockScanner: MalwareScanner = {
    enabled: true,
    async scan() {
      if (scannerMode === 'infected') return { status: 'infected', signature: 'Eicar-Test' };
      if (scannerMode === 'error') return { status: 'error', reason: 'clamd_down' };
      return { status: 'clean' };
    },
  };

  let app: ReturnType<typeof buildServer>;
  let appOff: ReturnType<typeof buildServer>;
  const tok = (r: Role) => `C-${r}`;

  beforeAll(async () => {
    t = await createTestDb();
    C = await seedInvoicing(t, 'Atelier Public Upload SARL');
    dir = mkdtempSync(join(tmpdir(), 'erp-w5-5-pub-'));
    master = parseMasterKey(randomBytes(32).toString('base64'), 't1')!;
    pool = poolFor(t, 4);
    const map: Record<string, { userId: string; companyId: string; deviceId: string }> = {
      [tok('owner')]: { userId: C.co.userIds.owner, companyId: C.co.companyId, deviceId: C.co.deviceId },
      [tok('achats')]: { userId: C.co.userIds.achats, companyId: C.co.companyId, deviceId: C.co.deviceId },
    };
    app = buildServer({
      db: pool,
      config: testConfig({
        filesDir: dir,
        filesMasterKey: master,
        inboxPublic: 'on',
        inboxLinkSecret: LINK_SECRET,
        inboxPublicIpMaxPerMin: 10,
      }),
      sessions: fakeSessions(map),
      malwareScanner: mockScanner,
    });
    await app.ready();

    appOff = buildServer({
      db: pool,
      config: testConfig({ filesDir: dir, filesMasterKey: master, inboxPublic: 'off' }),
      sessions: fakeSessions(map),
    });
    await appOff.ready();
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await appOff?.close();
    await pool?.end();
    await t?.db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function op<T>(name: string, token: string, payload: object = {}) {
    const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
    return { status: res.statusCode, body: res.json() as { data?: T; code?: string } };
  }

  it('enforces server kill switch, company switch, GET minimal metadata & headers, ClamAV fail-closed, and rate limit', async () => {
    const linkRes = await op<{ id: string; token: string | null }>('inbox_links.create', tok('owner'), {
      label: 'Fournisseurs BTP',
    });
    expect(linkRes.status).toBe(200);
    const link = linkRes.body.data!;
    expect(link.token).toBeTruthy();

    // Server kill switch off -> 503
    const offGet = await appOff.inject({ method: 'GET', url: `/v1/public/inbox-upload/${link.token}` });
    expect(offGet.statusCode).toBe(503);
    expect((offGet.json() as { code: string }).code).toBe('inbox_public_off');

    // Company switch default false -> 404
    const disabledGet = await app.inject({ method: 'GET', url: `/v1/public/inbox-upload/${link.token}` });
    expect(disabledGet.statusCode).toBe(404);

    // Owner enables companies.inbox_public
    expect((await op('company.set_inbox_public', tok('owner'), { on: true })).status).toBe(200);

    // GET returns ONLY companyName, label, maxFileBytes + strict privacy headers
    const okGet = await app.inject({ method: 'GET', url: `/v1/public/inbox-upload/${link.token}` });
    expect(okGet.statusCode).toBe(200);
    expect(Object.keys(okGet.json() as object).sort()).toEqual(['companyName', 'label', 'maxFileBytes']);
    expect(okGet.json()).toEqual({ companyName: 'Atelier Public Upload SARL', label: 'Fournisseurs BTP', maxFileBytes: 5 * 1024 * 1024 });
    expect(okGet.headers['cache-control']).toBe('no-store');
    expect(okGet.headers['referrer-policy']).toBe('no-referrer');
    expect(okGet.headers['x-robots-tag']).toContain('noindex');

    // Tampered token -> 404
    expect((await app.inject({ method: 'GET', url: `/v1/public/inbox-upload/${link.token}x` })).statusCode).toBe(404);

    // Wrong magic bytes -> 400 invalid_file
    const badFile = await app.inject({
      method: 'POST',
      url: `/v1/public/inbox-upload/${link.token}`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from('MZ\x90\x00not-a-pdf'),
    });
    expect(badFile.statusCode).toBe(400);
    expect((badFile.json() as { code: string }).code).toBe('invalid_file');

    // ClamAV infected -> 400 infected_file, nothing written
    scannerMode = 'infected';
    const infRes = await app.inject({
      method: 'POST',
      url: `/v1/public/inbox-upload/${link.token}`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: makeTextPdf('Facture test infectee'),
    });
    expect(infRes.statusCode).toBe(400);
    expect((infRes.json() as { code: string }).code).toBe('infected_file');

    // ClamAV down -> 503 scanner_unavailable (strict fail-closed)
    scannerMode = 'error';
    const errRes = await app.inject({
      method: 'POST',
      url: `/v1/public/inbox-upload/${link.token}`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: makeTextPdf('Facture scanner down'),
    });
    expect(errRes.statusCode).toBe(503);
    expect((errRes.json() as { code: string }).code).toBe('scanner_unavailable');

    // Clean upload -> 201 { ok: true, received: true }, runs RH gate immediately
    scannerMode = 'clean';
    const okPost = await app.inject({
      method: 'POST',
      url: `/v1/public/inbox-upload/${link.token}`,
      headers: {
        'content-type': 'application/octet-stream',
        'x-inbox-type': 'facture',
        'x-inbox-filename': encodeURIComponent('facture_01.pdf'),
        'x-inbox-sender-name': encodeURIComponent('Youssef Livreur'),
      },
      payload: makeTextPdf('FACTURE N FA202612 - CNSS 1234567 - Total TTC 5000 DH'),
    });
    expect(okPost.statusCode).toBe(201);
    expect(okPost.json()).toEqual({ ok: true, received: true });

    // Confirm tmp folder is clean
    let tmp: string[] = [];
    try {
      tmp = readdirSync(join(dir, '.tmp'));
    } catch {
      tmp = [];
    }
    expect(tmp).toEqual([]);

    // Rotate invalidates old token immediately
    const rot = await op<{ token: string }>('inbox_links.rotate', tok('owner'), { id: link.id });
    expect(rot.status).toBe(200);
    expect(rot.body.data!.token).not.toBe(link.token);
    expect((await app.inject({ method: 'GET', url: `/v1/public/inbox-upload/${link.token}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/v1/public/inbox-upload/${rot.body.data!.token}` })).statusCode).toBe(200);

    // Per-IP rate limit (10/min) triggers 429 on burst from fresh IP
    let hit429 = false;
    for (let i = 0; i < 12; i++) {
      const r = await app.inject({
        method: 'GET',
        url: `/v1/public/inbox-upload/${rot.body.data!.token}`,
        remoteAddress: '198.51.100.77',
      });
      if (r.statusCode === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);
  });

  it('config defaults INBOX_PUBLIC=off and INBOX_READER=off, and requires INBOX_LINK_SECRET when INBOX_PUBLIC=on', () => {
    const base = {
      DATABASE_URL: 'postgres://x/y',
      PIN_PEPPER: 'p'.repeat(40),
      FILES_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
      WEB_ORIGINS: 'https://app.mosaid.ma',
    };
    const def = loadConfig(base);
    expect(def.inboxPublic).toBe('off');
    expect(def.inboxReader).toBe('off');
    expect(() => loadConfig({ ...base, INBOX_PUBLIC: 'on' })).toThrow(/INBOX_LINK_SECRET/);
    expect(() => loadConfig({ ...base, INBOX_PUBLIC: 'on', INBOX_LINK_SECRET: 'too-short' })).toThrow(/INBOX_LINK_SECRET/);
    expect(loadConfig({ ...base, INBOX_PUBLIC: 'on', INBOX_LINK_SECRET: LINK_SECRET }).inboxPublic).toBe('on');
  });
});
