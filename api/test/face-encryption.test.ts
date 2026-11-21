// 0401 (X5-001): Face photos (files kind 'face') encrypted at rest with company file keys (aesgcm-v1).
// Verifies:
//   - Uploaded kind=face bytes on disk start with MSDRV1\0\0 (not JPEG/PNG header), DB row has enc='aesgcm-v1' & key_id
//   - GET /v1/files/:id decrypts for authorized users and returns 404 for unauthorized
//   - GET /v1/check-photos/:checkId/face decrypts and serves encrypted face photo
//   - GET /v1/shared-faces/:id decrypts and serves encrypted face photo on shared shop device (and 500 without masterKey)
//   - Silhouette and legacy enc='none' face rows still serve cleanly
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PHOTO_PLACEHOLDER_FACE } from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { makePinHasher } from '../src/auth/pin.js';
import type { DbPool } from '../src/db.js';
import { MAGIC, parseMasterKey } from '../src/files/crypto.js';
import { SILHOUETTE_PNG } from '../src/files/silhouette.js';
import { buildServer } from '../src/server.js';
import { enrolAndLogin, ownerPhone, PEPPER, post, type Phone } from './auth-helpers.js';
import { bearer, poolFor, testConfig } from './helpers.js';

const ORIGIN = 'https://app.test.ma';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('encrypted-face-jpeg-payload')]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('legacy-plain-face-png')]);

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pool: DbPool;
let dir: string;
let app: FastifyInstance;
let noKeyApp: FastifyInstance;
let ownerA: Phone;
let ownerB: Phone;
const pins = makePinHasher(PEPPER, { cost: 1024 });

const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(text, params));

class Browser {
  jar = new Map<string, string>();
  constructor(private readonly server: () => FastifyInstance = () => app) {}
  async req(method: 'GET' | 'POST', url: string, payload?: object, o: { header?: boolean } = {}) {
    const headers: Record<string, string> = { origin: ORIGIN };
    if (o.header !== false) headers['x-mosaid-web'] = '1';
    if (this.jar.size > 0) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await this.server().inject({ method, url, headers, ...(payload !== undefined ? { payload } : {}) });
    const sc = res.headers['set-cookie'];
    for (const raw of sc === undefined ? [] : Array.isArray(sc) ? sc : [String(sc)]) {
      const first = raw.split(';')[0]!;
      const i = first.indexOf('=');
      if (/Max-Age=0\b/i.test(raw) || /Expires=Thu, 01 Jan 1970/i.test(raw)) this.jar.delete(first.slice(0, i));
      else this.jar.set(first.slice(0, i), first.slice(i + 1));
    }
    return res;
  }
}

async function enrolCode(owner: Phone, userId: string, isShop: boolean): Promise<string> {
  const r = await post(app, '/v1/auth/enrolments', { forUserId: userId, isShop, label: isShop ? 'tablette' : 'phone' }, owner.token);
  expect(r.status).toBe(200);
  return String(r.body.code);
}

async function uploadFace(token: string, body: Buffer = JPEG): Promise<string> {
  const id = randomUUID();
  const res = await app.inject({
    method: 'POST',
    url: `/v1/files?id=${id}&kind=face`,
    headers: { ...bearer(token), 'content-type': 'application/octet-stream' },
    payload: body,
  });
  expect(res.statusCode).toBe(200);
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'FaceEnc A');
  B = await seedCompany(t, 'FaceEnc B');
  pool = poolFor(t, 4);
  dir = mkdtempSync(join(tmpdir(), 'erp-face-enc-'));
  const master = parseMasterKey(randomBytes(32).toString('base64'), 'k1')!;
  app = buildServer({ db: pool, config: testConfig({ pinPepper: PEPPER, filesDir: dir, filesMasterKey: master }), pins });
  noKeyApp = buildServer({ db: pool, config: testConfig({ pinPepper: PEPPER, filesDir: dir, filesMasterKey: null }), pins });
  await app.ready();
  await noKeyApp.ready();
  ownerA = await ownerPhone(t, app, A.companyId, A.userIds.owner, '483920');
  ownerB = await ownerPhone(t, app, B.companyId, B.userIds.owner, '483920');
});

afterAll(async () => {
  await app.close();
  await noKeyApp.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('0401 face photos encrypted at rest (X5-001)', () => {
  it('stores kind=face encrypted on disk (MSDRV1\\0\\0) with enc=aesgcm-v1 and non-null key_id in DB', async () => {
    const faceId = await uploadFace(ownerA.token!);
    const diskBytes = readFileSync(join(dir, A.companyId, faceId));
    expect(diskBytes.subarray(0, MAGIC.length).equals(MAGIC)).toBe(true);
    expect(diskBytes.subarray(0, 4).equals(JPEG.subarray(0, 4))).toBe(false);
    expect(diskBytes.includes(Buffer.from('encrypted-face-jpeg-payload'))).toBe(false);

    const rows = await sql<{ enc: string; key_id: string | null; kind: string; mime: string; bytes: number }>(
      `SELECT enc, key_id::text AS key_id, kind, mime, bytes FROM public.files WHERE id = $1::uuid`,
      [faceId],
    );
    expect(rows[0]).toMatchObject({ kind: 'face', enc: 'aesgcm-v1', mime: 'image/jpeg', bytes: JPEG.length });
    expect(rows[0]!.key_id).toMatch(/^[0-9a-f-]{36}$/);

    // Without filesMasterKey, uploading kind=face fails closed with 500
    const noKeyRes = await noKeyApp.inject({
      method: 'POST',
      url: `/v1/files?id=${randomUUID()}&kind=face`,
      headers: { ...bearer(ownerA.token!), 'content-type': 'application/octet-stream' },
      payload: JPEG,
    });
    expect(noKeyRes.statusCode).toBe(500);
  });

  it('GET /v1/files/:id decrypts for authorized users and returns 404 for unauthorized', async () => {
    const faceId = await uploadFace(ownerA.token!);

    // Owner (has employees.view / users.manage) gets original plaintext JPEG
    const ok = await app.inject({ method: 'GET', url: `/v1/files/${faceId}`, headers: bearer(ownerA.token!) });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-type']).toBe('image/jpeg');
    expect(ok.headers['cache-control']).toBe('private, no-store');
    expect(ok.rawPayload.equals(JPEG)).toBe(true);

    // Unauthorized role in same company (worker with no face link) -> 404
    const workerA = await enrolAndLogin(app, await enrolCode(ownerA, A.userIds.worker, false), '583920');
    const unauth = await app.inject({ method: 'GET', url: `/v1/files/${faceId}`, headers: bearer(workerA.token!) });
    expect(unauth.statusCode).toBe(404);

    // Other company owner -> 404
    const cross = await app.inject({ method: 'GET', url: `/v1/files/${faceId}`, headers: bearer(ownerB.token!) });
    expect(cross.statusCode).toBe(404);
  });

  it('GET /v1/check-photos/:checkId/face decrypts and serves encrypted face photo', async () => {
    const faceId = await uploadFace(ownerA.token!);
    const saveRes = await post(
      app,
      '/v1/op/workers.save',
      { id: null, displayName: 'Ouvrier Chiffre', idNumber: 'EF123456', facePhotoPath: `file:${faceId}` },
      ownerA.token,
    );
    expect(saveRes.status).toBe(200);
    const empId = (saveRes.body.data as { id: string }).id;

    const checks = await sql<{ id: string }>(
      `SELECT id::text FROM public.text_checks WHERE company_id = $1 AND subject_type = 'worker_identity' AND subject_id = $2 AND status = 'waiting'`,
      [A.companyId, empId],
    );
    const checkId = checks[0]!.id;

    const checkerA = await enrolAndLogin(app, await enrolCode(ownerA, A.userIds.checker, false), '583920');
    const res = await app.inject({ method: 'GET', url: `/v1/check-photos/${checkId}/face`, headers: bearer(checkerA.token!) });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.rawPayload.equals(JPEG)).toBe(true);

    // Another company's checker -> 404
    const checkerB = await enrolAndLogin(app, await enrolCode(ownerB, B.userIds.checker, false), '583920');
    const other = await app.inject({ method: 'GET', url: `/v1/check-photos/${checkId}/face`, headers: bearer(checkerB.token!) });
    expect(other.statusCode).toBe(404);
  });

  it('GET /v1/shared-faces/:id decrypts and serves encrypted face photo on shared shop device (and 500 without masterKey)', async () => {
    const faceId = await uploadFace(ownerA.token!);
    const u = await sql<{ id: string }>(`INSERT INTO public.users (display_name) VALUES ('Ouvrier Tablette') RETURNING id::text AS id`);
    const workerId = u[0]!.id;
    await sql(`INSERT INTO public.memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)`, [A.companyId, workerId, A.roleIds.worker]);
    await sql(`UPDATE public.users SET face_photo_path = $2 WHERE id = $1`, [workerId, `file:${faceId}`]);
    await enrolAndLogin(app, await enrolCode(ownerA, workerId, false), '583920');

    const shopU = await sql<{ id: string }>(`INSERT INTO public.users (display_name, is_shop_account) VALUES ('Tablette Enc', true) RETURNING id::text AS id`);
    const shopId = shopU[0]!.id;
    await sql(`INSERT INTO public.memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)`, [A.companyId, shopId, A.roleIds.worker]);

    const browser = new Browser(() => app);
    const enrol = await browser.req('POST', '/v1/web/enrol', { code: await enrolCode(ownerA, shopId, true) });
    expect(enrol.statusCode).toBe(200);

    const photo = await browser.req('GET', `/v1/shared-faces/${faceId}`, undefined, { header: false });
    expect(photo.statusCode).toBe(200);
    expect(photo.headers['content-type']).toBe('image/jpeg');
    expect(photo.headers['cache-control']).toBe('private, no-store');
    expect(photo.rawPayload.equals(JPEG)).toBe(true);

    // Missing masterKey fails closed with 500
    const noKeyBrowser = new Browser(() => noKeyApp);
    noKeyBrowser.jar = new Map(browser.jar);
    const failClosed = await noKeyBrowser.req('GET', `/v1/shared-faces/${faceId}`, undefined, { header: false });
    expect(failClosed.statusCode).toBe(500);
    expect(failClosed.json()).toEqual({ code: 'internal' });
  });

  it('still serves silhouette placeholder and legacy enc=none face photos cleanly', async () => {
    // 1. Silhouette placeholder (enc='none')
    const saveRes = await post(
      app,
      '/v1/op/workers.save',
      { id: null, displayName: 'Importe Silhouette', facePhotoPath: PHOTO_PLACEHOLDER_FACE },
      ownerA.token,
    );
    expect(saveRes.status).toBe(200);
    const empId = (saveRes.body.data as { id: string }).id;
    const empRow = await sql<{ face_photo_path: string }>(`SELECT face_photo_path FROM public.employees WHERE id = $1`, [empId]);
    const phId = empRow[0]!.face_photo_path.slice(5);

    const phRes = await app.inject({ method: 'GET', url: `/v1/files/${phId}`, headers: bearer(ownerA.token!) });
    expect(phRes.statusCode).toBe(200);
    expect(phRes.headers['content-type']).toBe('image/png');
    expect(phRes.rawPayload.equals(SILHOUETTE_PNG)).toBe(true);

    // 2. Legacy enc='none' face row on disk
    const legacyId = randomUUID();
    const sha256 = createHash('sha256').update(PNG).digest('hex');
    await sql(
      `INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, created_by, enc, key_id)
       VALUES ($1, $2, 'face', 'image/png', $3, $4, $5, 'none', NULL)`,
      [legacyId, A.companyId, PNG.length, sha256, A.userIds.owner],
    );
    mkdirSync(join(dir, A.companyId), { recursive: true });
    writeFileSync(join(dir, A.companyId, legacyId), PNG);

    const legRes = await app.inject({ method: 'GET', url: `/v1/files/${legacyId}`, headers: bearer(ownerA.token!) });
    expect(legRes.statusCode).toBe(200);
    expect(legRes.headers['content-type']).toBe('image/png');
    expect(legRes.headers['cache-control']).toBe('private, no-store');
    expect(legRes.rawPayload.equals(PNG)).toBe(true);
  });
});
