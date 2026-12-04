// 0198 "photo à prendre" through the API: workers.save with facePhotoPath 'placeholder:face' (the S6 import's
// way to make a worker without a face), the silhouette served from the file route (bytes written on first
// read, matched by sha256), workers.list photoMissing, employees.missing_photo (employees.edit only, company
// wall), and a real face through the form clearing it. Placeholder bytes only: no real photo here.
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { PHOTO_PLACEHOLDER_FACE, workersSave } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { parseMasterKey } from '../src/files/crypto.js';
import { SILHOUETTE_PNG, SILHOUETTE_SHA256 } from '../src/files/silhouette.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let dir: string;

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('face bytes')]);
const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: SeededCompany, role: Role) => {
  const k = `${c.companyId}.${role}`;
  contexts.set(k, { userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId, isShop: false });
  return k;
};
type Res = { status: number; body: { data?: unknown; code?: string } };
async function op(name: string, token: string, payload: object = {}): Promise<Res> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Res['body'] };
}
const data = async <T>(name: string, token: string, payload: object = {}): Promise<T> => {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${r.body.code}`);
  return r.body.data as T;
};
const code = (r: Res) => [r.status, r.body.code];
const download = (token: string, id: string) => app.inject({ method: 'GET', url: `/v1/files/${id}`, headers: bearer(token) });
type Worker = { id: string; facePhotoPath: string; photoMissing?: boolean };
type Missing = { count: number; rows: { id: string; displayName: string; workerKind: string; trade: string }[] };

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Photo A');
  B = await seedCompany(t, 'Photo B');
  dir = mkdtempSync(join(tmpdir(), 'erp-photo-ph-'));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir, filesMasterKey: parseMasterKey(randomBytes(32).toString('base64'), 't1')! }), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('the silhouette PNG', () => {
  it('is the size and sha256 the database stores (app._face_placeholder_png)', async () => {
    const r = await t.asAdmin((q) => q<{ bytes: number; sha256: string }>('SELECT bytes, sha256 FROM app._face_placeholder_png()'));
    expect(r[0]).toEqual({ bytes: SILHOUETTE_PNG.length, sha256: SILHOUETTE_SHA256 });
  });

  it('is a 96 x 96 greyscale PNG of two greys only', () => {
    expect(SILHOUETTE_PNG.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(SILHOUETTE_PNG.readUInt32BE(16)).toBe(96);
    expect(SILHOUETTE_PNG.readUInt32BE(20)).toBe(96);
    expect(SILHOUETTE_PNG[24]).toBe(8); // bit depth
    expect(SILHOUETTE_PNG[25]).toBe(0); // greyscale
    const idatLen = SILHOUETTE_PNG.readUInt32BE(33);
    expect(SILHOUETTE_PNG.subarray(37, 41).toString('ascii')).toBe('IDAT');
    const raw = inflateSync(SILHOUETTE_PNG.subarray(41, 41 + idatLen));
    expect(raw.length).toBe(97 * 96);
    const greys = new Set<number>();
    for (let y = 0; y < 96; y++) for (let x = 1; x <= 96; x++) greys.add(raw[y * 97 + x]!);
    expect([...greys].sort()).toEqual([0xa8, 0xe6]);
  });
});

describe('workers.save with PHOTO_PLACEHOLDER_FACE', () => {
  let emp: string;
  let file: string;

  it('the contract takes it (a file:<uuid> too, anything else refused)', () => {
    expect(workersSave.input.safeParse({ displayName: 'X', facePhotoPath: PHOTO_PLACEHOLDER_FACE }).success).toBe(true);
    expect(workersSave.input.safeParse({ displayName: 'X', facePhotoPath: `file:${randomUUID()}` }).success).toBe(true);
    expect(workersSave.input.safeParse({ displayName: 'X', facePhotoPath: 'placeholder:web' }).success).toBe(false);
  });

  it('creates the worker on the silhouette: "photo à prendre", the file served (bytes written on first read)', async () => {
    emp = (await data<{ id: string }>('workers.save', tok(A, 'rh'), { id: null, displayName: 'Importé', workerKind: 'journalier', facePhotoPath: PHOTO_PLACEHOLDER_FACE })).id;
    const row = (await data<Worker[]>('workers.list', tok(A, 'rh'))).find((w) => w.id === emp)!;
    expect(row.photoMissing).toBe(true);
    expect(row.facePhotoPath).toMatch(/^file:/);
    file = row.facePhotoPath.slice(5);
    expect(existsSync(join(dir, A.companyId, file))).toBe(false);
    const res = await download(tok(A, 'rh'), file);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.rawPayload.equals(SILHOUETTE_PNG)).toBe(true);
    expect(existsSync(join(dir, A.companyId, file))).toBe(true);
    // a second read serves the stored bytes
    expect((await download(tok(A, 'owner'), file)).rawPayload.equals(SILHOUETTE_PNG)).toBe(true);
  });

  it('employees.missing_photo: employees.edit lists it; employees.view only or nothing -> 403', async () => {
    const m = await data<Missing>('employees.missing_photo', tok(A, 'rh'));
    expect(m.count).toBe(1);
    expect(m.rows).toEqual([{ id: emp, displayName: 'Importé', workerKind: 'journalier', trade: '' }]);
    expect(code(await op('employees.missing_photo', tok(A, 'checker')))).toEqual([403, 'forbidden_role']);
    expect(code(await op('employees.missing_photo', tok(A, 'worker')))).toEqual([403, 'forbidden_role']);
    expect(code(await op('workers.save', tok(A, 'worker'), { id: null, displayName: 'Non', facePhotoPath: PHOTO_PLACEHOLDER_FACE }))).toEqual([
      403,
      'forbidden_role',
    ]);
  });

  it('another company: sees nothing, cannot read the file, cannot touch the worker (404)', async () => {
    expect(await data<Missing>('employees.missing_photo', tok(B, 'rh'))).toEqual({ count: 0, rows: [] });
    expect((await download(tok(B, 'rh'), file)).statusCode).toBe(404);
    expect(code(await op('workers.save', tok(B, 'rh'), { id: emp, displayName: 'Volé' }))).toEqual([404, 'not_found']);
  });

  it('never put back on an update -> 400 invalid_event', async () => {
    expect(code(await op('workers.save', tok(A, 'rh'), { id: emp, facePhotoPath: PHOTO_PLACEHOLDER_FACE }))).toEqual([400, 'invalid_event']);
  });

  it('a real face through the form clears "photo à prendre"', async () => {
    const face = randomUUID();
    const up = await app.inject({
      method: 'POST',
      url: `/v1/files?id=${face}&kind=face`,
      headers: { ...bearer(tok(A, 'rh')), 'content-type': 'application/octet-stream' },
      payload: JPEG,
    });
    expect(up.statusCode).toBe(200);
    await data('workers.save', tok(A, 'rh'), { id: emp, facePhotoPath: `file:${face}` });
    const row = (await data<Worker[]>('workers.list', tok(A, 'rh'))).find((w) => w.id === emp)!;
    expect(row.photoMissing).toBe(false);
    expect(row.facePhotoPath).toBe(`file:${face}`);
    expect(await data<Missing>('employees.missing_photo', tok(A, 'rh'))).toEqual({ count: 0, rows: [] });
  });
});

describe("the Checker's photo route (/v1/check-photos/:checkId/face)", () => {
  it('serves the silhouette of an imported employee with a CIN, bytes written on first read; other company 404', async () => {
    // company B: no silhouette bytes on disk yet (nobody read it through /v1/files)
    const id = (await data<{ id: string }>('workers.save', tok(B, 'rh'), { id: null, displayName: 'Importé CIN', idNumber: 'AB123456', facePhotoPath: PHOTO_PLACEHOLDER_FACE })).id;
    const face = (await data<Worker[]>('workers.list', tok(B, 'rh'))).find((w) => w.id === id)!.facePhotoPath.slice(5);
    expect(existsSync(join(dir, B.companyId, face))).toBe(false);
    const check = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`SELECT id::text FROM text_checks WHERE company_id = $1 AND subject_type = 'worker_identity' AND subject_id = $2 AND status = 'waiting'`, [B.companyId, id]),
      )
    )[0]!.id;
    const get = (token: string) => app.inject({ method: 'GET', url: `/v1/check-photos/${check}/face`, headers: bearer(token) });
    expect((await get(tok(A, 'checker'))).statusCode).toBe(404);
    const res = await get(tok(B, 'checker'));
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.rawPayload.equals(SILHOUETTE_PNG)).toBe(true);
    expect(existsSync(join(dir, B.companyId, face))).toBe(true);
    expect((await get(tok(B, 'checker'))).rawPayload.equals(SILHOUETTE_PNG)).toBe(true);
  });

  it('a real face whose bytes are missing stays a 404 (only the silhouette is written)', async () => {
    const real = randomUUID();
    await t.asAdmin((q) =>
      q(`INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by) VALUES ($1, $2, 'face', 'image/png', $3, $4, $5)`, [
        real,
        B.companyId,
        SILHOUETTE_PNG.length,
        'c'.repeat(64),
        B.userIds.rh,
      ]),
    );
    const id = (await data<{ id: string }>('workers.save', tok(B, 'rh'), { id: null, displayName: 'Visage Perdu', idNumber: 'CD654321', facePhotoPath: `file:${real}` })).id;
    const check = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`SELECT id::text FROM text_checks WHERE company_id = $1 AND subject_type = 'worker_identity' AND subject_id = $2 AND status = 'waiting'`, [B.companyId, id]),
      )
    )[0]!.id;
    expect((await app.inject({ method: 'GET', url: `/v1/check-photos/${check}/face`, headers: bearer(tok(B, 'checker')) })).statusCode).toBe(404);
    expect(existsSync(join(dir, B.companyId, real))).toBe(false);
  });
});
