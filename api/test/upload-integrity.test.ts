// Ops fix 2026-11-26: a public.files row must never exist without its blob. The bytes are published
// (written + renamed) BEFORE the row commits; a failing blob write leaves no row; a failing row
// registration removes the blob this call published (and never one that was already there).
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import { parseMasterKey } from '../src/files/crypto.js';
import { diskStore, publishThenRegister, type FileStore } from '../src/files/store.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let pool: DbPool;
let dir: string;
const master = parseMasterKey(randomBytes(32).toString('base64'), 't1')!;
const apps: ReturnType<typeof buildServer>[] = [];

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpeg body bytes')]);
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');

const rowCount = async (id: string) =>
  Number((await t.db.query<{ n: string }>('SELECT count(*)::text AS n FROM public.files WHERE id=$1', [id]))[0]!.n);
const blobs = () => {
  try {
    return readdirSync(join(dir, A.companyId));
  } catch {
    return [] as string[];
  }
};

/** The real disk store, except that the final rename (the blob write becoming visible) fails. */
const failingStore = (real: FileStore): FileStore => {
  const wrap = (s: Awaited<ReturnType<FileStore['stage']>>) => ({
    commit: async () => Promise.reject(new Error('disk full')),
    discard: () => s.discard(),
  });
  return {
    ...real,
    stage: async (d) => wrap(await real.stage(d)),
    stageStream: async (c) => wrap(await real.stageStream(c)),
  };
};

const serverWith = (files: FileStore) => {
  const app = buildServer({
    db: pool,
    files,
    config: testConfig({ filesDir: dir, filesMasterKey: master }),
    sessions: fakeSessions({ owner: { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId } }),
  });
  apps.push(app);
  return app;
};
const upload = (app: ReturnType<typeof buildServer>, id: string, kind: string, body: Buffer) =>
  app.inject({ method: 'POST', url: `/v1/files?id=${id}&kind=${kind}`, headers: { ...bearer('owner'), 'content-type': 'application/octet-stream' }, payload: body });

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Integrity A');
  pool = poolFor(t, 4);
  dir = mkdtempSync(join(tmpdir(), 'erp-upload-int-'));
});
afterAll(async () => {
  for (const a of apps) await a.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('upload integrity: no row without its blob', () => {
  it.each([
    ['face', JPEG],
    ['drive', PDF],
    ['inbox', JPEG],
    ['document', PDF],
  ] as const)('a failing blob write on kind %s leaves no row and no blob', async (kind, body) => {
    const id = randomUUID();
    const res = await upload(serverWith(failingStore(diskStore(dir))), id, kind, body);
    expect(res.statusCode, res.body).toBe(500);
    expect(await rowCount(id)).toBe(0);
    expect(blobs()).not.toContain(id);
  });

  it('a normal upload has both the row and the blob (blob published before the row)', async () => {
    const id = randomUUID();
    const res = await upload(serverWith(diskStore(dir)), id, 'face', JPEG);
    expect(res.statusCode, res.body).toBe(200);
    expect(await rowCount(id)).toBe(1);
    expect(existsSync(join(dir, A.companyId, id))).toBe(true);
  });
});

describe('publishThenRegister', () => {
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  it('removes the blob it published when the row registration fails', async () => {
    const store = diskStore(dir);
    const id = randomUUID();
    const staged = await store.stage(Buffer.from('bytes'));
    await expect(publishThenRegister(store, staged, A.companyId, id, async () => Promise.reject(new Error('quota_exceeded')))).rejects.toThrow('quota_exceeded');
    expect(await store.exists(A.companyId, id)).toBe(false);
  });
  it('keeps a blob that was already there (earlier idempotent attempt) when the registration fails', async () => {
    const store = diskStore(dir);
    const id = randomUUID();
    await store.put(A.companyId, id, Buffer.from('first'));
    const staged = await store.stage(Buffer.from('second'));
    await expect(publishThenRegister(store, staged, A.companyId, id, async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(await store.exists(A.companyId, id)).toBe(true);
  });
  it('keeps the blob after an error the caller names (lost race on a fixed id)', async () => {
    const store = diskStore(dir);
    const id = randomUUID();
    const staged = await store.stage(Buffer.from(sha(id)));
    await expect(
      publishThenRegister(store, staged, A.companyId, id, async () => Promise.reject(new Error('invalid_event')), (e) => (e as Error).message === 'invalid_event'),
    ).rejects.toThrow();
    expect(await store.exists(A.companyId, id)).toBe(true);
  });
  it('a failing publish never calls register', async () => {
    const store = diskStore(dir);
    let called = false;
    const staged = { commit: async () => Promise.reject(new Error('disk full')), discard: async () => {} };
    await expect(publishThenRegister(store, staged, A.companyId, randomUUID(), async () => ((called = true), { companyId: A.companyId }))).rejects.toThrow('disk full');
    expect(called).toBe(false);
  });
});
