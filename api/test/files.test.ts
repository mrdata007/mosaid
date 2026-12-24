// Plan 4 Task 5: photo upload and download behind permissions (Review Focus 8).
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import { sniffMime } from '../src/files/sniff.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let C: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let dir: string;

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpeg body bytes')]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('png body')]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBPVP8 data')]);
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n');
const EXE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(64, 0x90)]);

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  C = await seedCompany(t, 'Atelier C');
  let shopUser = '';
  await t.asAdmin(async (q) => {
    const u = await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('shop A', true) RETURNING id::text AS id`);
    shopUser = u[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, shopUser, A.roleIds.worker]);
  });
  dir = mkdtempSync(join(tmpdir(), 'erp-files-'));
  pool = poolFor(t, 4);
  app = buildServer({
    db: pool,
    config: testConfig({ filesDir: dir }),
    sessions: fakeSessions({
      'tok-office-a': { userId: A.userIds.office, companyId: A.companyId, deviceId: A.deviceId },
      'tok-achats-a': { userId: A.userIds.achats, companyId: A.companyId, deviceId: A.deviceId },
      'tok-shop-a': { userId: shopUser, companyId: A.companyId, deviceId: A.deviceId, isShop: true },
      'tok-owner-b': { userId: B.userIds.owner, companyId: B.companyId, deviceId: B.deviceId },
      'tok-owner-c': { userId: C.userIds.owner, companyId: C.companyId, deviceId: C.deviceId },
    }),
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

const upload = async (token: string | null, id: string, kind: string, body: Buffer) => {
  const res = await app.inject({
    method: 'POST',
    url: `/v1/files?id=${encodeURIComponent(id)}&kind=${kind}`,
    headers: { ...(token ? bearer(token) : {}), 'content-type': 'application/octet-stream' },
    payload: body,
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
};
const download = (token: string | null, id: string) =>
  app.inject({ method: 'GET', url: `/v1/files/${encodeURIComponent(id)}`, headers: token ? bearer(token) : {} });
const rows = async (id: string) => (await t.asAdmin((q) => q('SELECT 1 FROM files WHERE id = $1', [id]))).length;
const leftovers = () => {
  try {
    return readdirSync(join(dir, '.tmp')).length;
  } catch {
    return 0;
  }
};

describe('sniff', () => {
  it('reads the type from the bytes only', () => {
    expect([JPEG, PNG, WEBP, PDF, EXE, Buffer.alloc(0)].map(sniffMime)).toEqual([
      'image/jpeg',
      'image/png',
      'image/webp',
      'application/pdf',
      null,
      null,
    ]);
  });
});

describe('POST /v1/files and GET /v1/files/:id', () => {
  it('upload -> 200; GET gives the same bytes, its type and a private immutable cache header', async () => {
    const id = randomUUID();
    expect(await upload('tok-office-a', id, 'catalog', JPEG)).toEqual({ status: 200, body: { id, mime: 'image/jpeg', bytes: JPEG.length } });
    const res = await download('tok-office-a', id);
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(JPEG)).toBe(true);
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(res.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(readdirSync(join(dir, A.companyId))).toContain(id);
  });

  it('same id + same bytes again -> 200, one row; same id + other bytes -> 400, file unchanged', async () => {
    const id = randomUUID();
    expect((await upload('tok-shop-a', id, 'material', PNG)).status).toBe(200);
    expect((await upload('tok-shop-a', id, 'material', PNG)).status).toBe(200);
    expect(await rows(id)).toBe(1);
    expect(await upload('tok-shop-a', id, 'material', JPEG)).toEqual({ status: 400, body: { code: 'invalid_event' } });
    expect((await download('tok-shop-a', id)).rawPayload.equals(PNG)).toBe(true);
    expect(leftovers()).toBe(0);
  });

  it('a .jpg that is really an executable -> 400 invalid_file; a PDF as a catalog photo -> 400 invalid_file; empty -> 400', async () => {
    expect(await upload('tok-office-a', randomUUID(), 'catalog', EXE)).toEqual({ status: 400, body: { code: 'invalid_file' } });
    expect(await upload('tok-office-a', randomUUID(), 'catalog', PDF)).toEqual({ status: 400, body: { code: 'invalid_file' } });
    expect(await upload('tok-office-a', randomUUID(), 'catalog', Buffer.alloc(0))).toEqual({ status: 400, body: { code: 'invalid_file' } });
    expect((await upload('tok-achats-a', randomUUID(), 'document', PDF)).status).toBe(200);
  });

  it('6 MB -> 413 too_large; nothing registered', async () => {
    const id = randomUUID();
    const big = Buffer.concat([JPEG, Buffer.alloc(6 * 1024 * 1024)]);
    expect(await upload('tok-office-a', id, 'catalog', big)).toEqual({ status: 413, body: { code: 'too_large' } });
    expect(await rows(id)).toBe(0);
  });

  it("company B's session on A's file -> 404", async () => {
    const id = randomUUID();
    await upload('tok-office-a', id, 'catalog', JPEG);
    const res = await download('tok-owner-b', id);
    expect([res.statusCode, res.json()]).toEqual([404, { code: 'not_found' }]);
    // Nor can B claim A's id for a file of its own.
    expect(await upload('tok-owner-b', id, 'catalog', JPEG)).toEqual({ status: 400, body: { code: 'invalid_event' } });
  });

  it('shop session: a document -> 404 (even the one it sent); a catalog file -> 200', async () => {
    const doc = randomUUID();
    expect((await upload('tok-shop-a', doc, 'document', JPEG)).status).toBe(200);
    expect((await download('tok-shop-a', doc)).statusCode).toBe(404);
    expect((await download('tok-achats-a', doc)).statusCode).toBe(200);
    const cat = randomUUID();
    await upload('tok-office-a', cat, 'catalog', WEBP);
    expect((await download('tok-shop-a', cat)).statusCode).toBe(200);
  });

  it('path traversal in the id -> 400; unknown kind -> 400; unknown id -> 404', async () => {
    expect(await upload('tok-office-a', '../x', 'catalog', JPEG)).toEqual({ status: 400, body: { code: 'invalid_input' } });
    expect(await upload('tok-office-a', `${randomUUID()}/../../x`, 'catalog', JPEG)).toEqual({ status: 400, body: { code: 'invalid_input' } });
    expect(await upload('tok-office-a', randomUUID(), 'avatar', JPEG)).toEqual({ status: 400, body: { code: 'invalid_input' } });
    expect((await download('tok-office-a', '..%2F..%2Fetc')).statusCode).toBe(400);
    expect((await download('tok-office-a', randomUUID())).statusCode).toBe(404);
  });

  it('no session -> 401 (upload and download); an unknown token -> 401', async () => {
    const id = randomUUID();
    expect(await upload(null, id, 'catalog', JPEG)).toEqual({ status: 401, body: { code: 'no_session' } });
    expect(await upload('tok-nobody', id, 'catalog', JPEG)).toEqual({ status: 401, body: { code: 'no_session' } });
    expect((await download(null, id)).statusCode).toBe(401);
    expect(await rows(id)).toBe(0);
    expect(leftovers()).toBe(0);
  });

  it('A3b: every answer of the file routes carries the sandbox CSP and nosniff (photo, document, upload JSON, 400 / 401 / 404 / 413); the op route does not', async () => {
    const csp = (h: Record<string, unknown>) => [h['content-security-policy'], h['x-content-type-options']];
    const want = ["sandbox; default-src 'none'", 'nosniff'];
    const photo = randomUUID();
    const up = await app.inject({
      method: 'POST',
      url: `/v1/files?id=${photo}&kind=catalog`,
      headers: { ...bearer('tok-office-a'), 'content-type': 'application/octet-stream' },
      payload: JPEG,
    });
    expect([up.statusCode, ...csp(up.headers)]).toEqual([200, ...want]);
    const doc = randomUUID();
    expect((await upload('tok-office-a', doc, 'document', PDF)).status).toBe(200);
    for (const [res, status] of [
      [await download('tok-office-a', photo), 200],
      [await download('tok-office-a', doc), 200],
      [await download(null, photo), 401],
      [await download('tok-office-a', randomUUID()), 404],
      [await download('tok-office-a', 'not-a-uuid'), 400],
      [
        await app.inject({
          method: 'POST',
          url: `/v1/files?id=${randomUUID()}&kind=catalog`,
          headers: { ...bearer('tok-office-a'), 'content-type': 'application/octet-stream', 'content-length': String(6 * 1024 * 1024) },
          payload: Buffer.alloc(6 * 1024 * 1024),
        }),
        413,
      ],
    ] as const) {
      expect([res.statusCode, ...csp(res.headers)]).toEqual([status, ...want]);
    }
    const opRes = await app.inject({ method: 'POST', url: '/v1/op/me.permissions', headers: bearer('tok-office-a'), payload: {} });
    expect(opRes.headers['content-security-policy']).toBeUndefined();
  });

  it('the JSON op route still parses JSON (the raw parser is scoped to /v1/files)', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/op/me.permissions', headers: bearer('tok-office-a'), payload: {} });
    expect(res.statusCode).toBe(200);
  });
});

describe('0041 hardening of the file routes', () => {
  it('an unknown token is refused BEFORE the body is read: 6 MB -> 401 (not 413), and the body stream is never pulled', async () => {
    const id = randomUUID();
    const big = Buffer.concat([JPEG, Buffer.alloc(6 * 1024 * 1024)]);
    expect(await upload('tok-nobody', id, 'catalog', big)).toEqual({ status: 401, body: { code: 'no_session' } });

    let pulled = 0;
    const body = new Readable({
      read() {
        pulled++;
        this.push(pulled === 1 ? JPEG : null);
      },
    });
    const res = await app.inject({
      method: 'POST',
      url: `/v1/files?id=${id}&kind=catalog`,
      headers: { ...bearer('tok-nobody'), 'content-type': 'application/octet-stream' },
      payload: body,
    });
    expect([res.statusCode, res.json()]).toEqual([401, { code: 'no_session' }]);
    expect(pulled).toBe(0);
    expect(await rows(id)).toBe(0);
    expect(leftovers()).toBe(0);
    // The same streamed body with a real session is read and stored.
    let read2 = 0;
    const ok = await app.inject({
      method: 'POST',
      url: `/v1/files?id=${id}&kind=catalog`,
      headers: { ...bearer('tok-office-a'), 'content-type': 'application/octet-stream' },
      payload: new Readable({
        read() {
          read2++;
          this.push(read2 === 1 ? JPEG : null);
        },
      }),
    });
    expect(ok.statusCode).toBe(200);
  });

  it("over the company's daily cap -> 409 quota_exceeded, nothing stored; other companies unaffected", async () => {
    await t.asAdmin((q) =>
      q(
        `INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by)
         SELECT gen_random_uuid(), $1, 'catalog', 'image/png', 1, repeat('a', 64), $2 FROM generate_series(1, 500)`,
        [C.companyId, C.userIds.worker],
      ),
    );
    const id = randomUUID();
    expect(await upload('tok-owner-c', id, 'catalog', JPEG)).toEqual({ status: 409, body: { code: 'quota_exceeded' } });
    expect(await rows(id)).toBe(0);
    expect(leftovers()).toBe(0);
    expect((await upload('tok-office-a', randomUUID(), 'catalog', JPEG)).status).toBe(200);
  });

  it('per-IP limits: uploads, operations and /healthz -> 429 rate_limited', async () => {
    const limited = buildServer({
      db: pool,
      config: testConfig({ filesDir: dir, filesIpMax: 2, opIpMax: 2, healthIpMax: 1 }),
      sessions: fakeSessions({ 'tok-office-a': { userId: A.userIds.office, companyId: A.companyId, deviceId: A.deviceId } }),
    });
    await limited.ready();
    try {
      const up = async () =>
        (
          await limited.inject({
            method: 'POST',
            url: `/v1/files?id=${randomUUID()}&kind=catalog`,
            headers: { ...bearer('tok-office-a'), 'content-type': 'application/octet-stream' },
            payload: JPEG,
          })
        ).statusCode;
      expect([await up(), await up(), await up()]).toEqual([200, 200, 429]);
      const op = async () =>
        (await limited.inject({ method: 'POST', url: '/v1/op/me.permissions', headers: bearer('tok-office-a'), payload: {} })).statusCode;
      expect([await op(), await op(), await op()]).toEqual([200, 200, 429]);
      // #118: exports count per address before any session is read (no session here).
      for (const kind of ['list', 'report', 'accountant']) {
        const out = async () => (await limited.inject({ method: 'POST', url: `/v1/export/${kind}`, payload: {} })).statusCode;
        expect([await out(), await out(), await out()]).toEqual([401, 401, 429]);
      }
      const health = async () => (await limited.inject({ method: 'GET', url: '/healthz' })).statusCode;
      expect([await health(), await health()]).toEqual([200, 429]);
      const r = await limited.inject({ method: 'GET', url: '/healthz' });
      expect(r.json()).toEqual({ code: 'rate_limited' });
    } finally {
      await limited.close();
    }
  });
});
