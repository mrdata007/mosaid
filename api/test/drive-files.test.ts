// Drive (0064) through the HTTP routes (plan 2026-11-18 §3 "Tests", API lines): every allowed type
// accepted by its bytes, a renamed .exe and a macro file refused; 25 MB + 1 byte refused before the
// body is read in full; upload refused in read-only / blocked, download allowed in read-only;
// encrypted on disk (the stored bytes do not hold the plain text; wrong key fails closed); same id
// retried = same file; one log line per download; headers on non-image files. Plus the ops flow
// (create, list, tags, move, versions, restore, bin, record smart button) and the backup copy with
// its restore drill.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { DRIVE_FILE_MAX_BYTES } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, type Role, type SeededCatalog, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import { exportBackup, restoreFile } from '../src/files/backup.js';
import { parseMasterKey, type MasterKey } from '../src/files/crypto.js';
import { loadConfig } from '../src/config.js';
import { checkMasterKey } from '../src/files/keycheck.js';
import { buildServer } from '../src/server.js';
import { DOCX_PARTS, XLSX_PARTS, zip } from './drive-fixtures.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let cat: SeededCatalog;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let dir: string;
let master: MasterKey;

const ROLES_USED: Role[] = ['owner', 'admin', 'achats', 'ventes', 'rh', 'checker', 'worker'];
const tok = (r: Role, co: 'A' | 'B' = 'A') => `${co}-${r}`;

const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\nCONFIDENTIEL-PDF\n%%EOF\n');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpeg body bytes')]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('png body')]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBPVP8 data')]);
const CSV = Buffer.from('date;montant;note\n2026-01-02;1200,50;CONFIDENTIEL-CSV\n');
const EXE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(64, 0x90), Buffer.from([0, 0, 0])]);

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  cat = await seedCatalog(t, A.companyId);
  dir = mkdtempSync(join(tmpdir(), 'erp-drive-'));
  master = parseMasterKey(randomBytes(32).toString('base64'), 't1')!;
  pool = poolFor(t, 4);
  const map: Record<string, { userId: string; companyId: string; deviceId: string }> = {};
  for (const r of ROLES_USED) map[tok(r)] = { userId: A.userIds[r], companyId: A.companyId, deviceId: A.deviceId };
  map[tok('owner', 'B')] = { userId: B.userIds.owner, companyId: B.companyId, deviceId: B.deviceId };
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir, filesMasterKey: master }), sessions: fakeSessions(map) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

const upload = async (token: string, id: string, body: Buffer | Readable, kind = 'drive') => {
  const res = await app.inject({
    method: 'POST',
    url: `/v1/files?id=${id}&kind=${kind}`,
    headers: { ...bearer(token), 'content-type': 'application/octet-stream' },
    payload: body,
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
};
const download = (token: string, id: string, server = app) => server.inject({ method: 'GET', url: `/v1/files/${id}`, headers: bearer(token) });
async function op<T = unknown>(name: string, token: string, payload: object = {}): Promise<{ status: number; data: T; code?: string }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  const j = res.json() as { data: T; code?: string };
  return { status: res.statusCode, data: j.data, code: j.code };
}
const fileRows = async (id: string) => (await t.asAdmin((q) => q('SELECT 1 FROM files WHERE id = $1', [id]))).length;
const leftovers = () => {
  try {
    return readdirSync(join(dir, '.tmp')).length;
  } catch {
    return 0;
  }
};
const downloads = async (doc: string) =>
  (await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM drive_events WHERE document_id = $1 AND action = 'download'`, [doc])))[0]!.n;
const setEnd = (days: number) =>
  t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + $2::int WHERE id = $1`, [A.companyId, days]));

let folder = '';
async function createDoc(token: string, body: Buffer, name: string, extra: object = {}): Promise<{ doc: string; file: string }> {
  const file = randomUUID();
  const up = await upload(token, file, body);
  expect(up.status, JSON.stringify(up.body)).toBe(200);
  const r = await op<{ id: string }>('drive_documents.create', token, { clientEventId: randomUUID(), folderId: folder, name, fileId: file, ...extra });
  expect(r.status, r.code).toBe(200);
  return { doc: r.data.id, file };
}

beforeAll(async () => {
  const r = await op<{ id: string }>('drive_folders.save', tok('owner'), { clientEventId: randomUUID(), name: 'Dossier test' });
  folder = r.data.id;
});

describe('upload: types from the bytes', () => {
  it('pdf, jpeg, png, webp, docx, xlsx, csv are accepted with their type', async () => {
    const cases: [Buffer, string][] = [
      [PDF, 'application/pdf'],
      [JPEG, 'image/jpeg'],
      [PNG, 'image/png'],
      [WEBP, 'image/webp'],
      [zip(DOCX_PARTS), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
      [zip(XLSX_PARTS), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
      [CSV, 'text/plain'],
    ];
    for (const [body, mime] of cases) {
      const id = randomUUID();
      expect(await upload(tok('ventes'), id, body), mime).toEqual({ status: 200, body: { id, mime, bytes: body.length } });
    }
  });

  it('a renamed .exe, a macro document (docm), a plain zip, html, svg -> 400 invalid_file, nothing kept', async () => {
    for (const body of [EXE, zip([...DOCX_PARTS, 'word/vbaProject.bin']), zip(['a.txt']), Buffer.from('<html><script>x</script></html>'), Buffer.from('<svg/>')]) {
      const id = randomUUID();
      expect(await upload(tok('ventes'), id, body)).toEqual({ status: 400, body: { code: 'invalid_file' } });
      expect(await fileRows(id)).toBe(0);
    }
    expect(leftovers()).toBe(0);
    // Office and text types stay Drive-only: the same docx as a catalog photo is refused.
    expect(await upload(tok('ventes'), randomUUID(), zip(DOCX_PARTS), 'catalog')).toEqual({ status: 400, body: { code: 'invalid_file' } });
  });

  it('without drive.upload (checker, worker) -> 403 forbidden_role before the body is read', async () => {
    for (const r of ['checker', 'worker'] as const) {
      let pulled = 0;
      const body = new Readable({
        read() {
          pulled++;
          this.push(pulled === 1 ? PDF : null);
        },
      });
      const id = randomUUID();
      expect(await upload(tok(r), id, body), r).toEqual({ status: 403, body: { code: 'forbidden_role' } });
      expect(pulled).toBe(0);
      expect(await fileRows(id)).toBe(0);
    }
  });
});

describe('size', () => {
  it('25 MB + 1 byte with its Content-Length -> 413 at once; exactly 25 MB -> 200', async () => {
    const id = randomUUID();
    const over = Buffer.concat([PDF, Buffer.alloc(DRIVE_FILE_MAX_BYTES + 1 - PDF.length, 0x20)]);
    expect(await upload(tok('achats'), id, over)).toEqual({ status: 413, body: { code: 'too_large' } });
    expect(await fileRows(id)).toBe(0);
    const okId = randomUUID();
    const exact = over.subarray(0, DRIVE_FILE_MAX_BYTES);
    expect(await upload(tok('achats'), okId, exact)).toEqual({ status: 200, body: { id: okId, mime: 'application/pdf', bytes: DRIVE_FILE_MAX_BYTES } });
    expect(leftovers()).toBe(0);
  });

  it('streamed without a length: refused as soon as it passes 25 MB, the rest is never pulled', async () => {
    const MB = 1024 * 1024;
    const total = 40;
    let pulled = 0;
    const body = new Readable({
      read() {
        pulled++;
        this.push(pulled > total ? null : pulled === 1 ? Buffer.concat([PDF, Buffer.alloc(MB - PDF.length, 0x20)]) : Buffer.alloc(MB, 0x20));
      },
    });
    const id = randomUUID();
    expect(await upload(tok('achats'), id, body)).toEqual({ status: 413, body: { code: 'too_large' } });
    expect(pulled).toBeLessThan(total);
    expect(await fileRows(id)).toBe(0);
    expect(leftovers()).toBe(0);
  });
});

describe('encryption, retries, download log and headers', () => {
  it('on disk: header MSDRV1, no plain text; the GET gives the plain bytes back', async () => {
    const { doc, file } = await createDoc(tok('ventes'), CSV, 'Relevé.csv');
    const stored = readFileSync(join(dir, A.companyId, file));
    expect(stored.subarray(0, 6).toString('latin1')).toBe('MSDRV1');
    expect(stored.includes(Buffer.from('CONFIDENTIEL-CSV'))).toBe(false);
    const res = await download(tok('ventes'), file);
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(CSV)).toBe(true);
    // Non-image file: download only, never sniffed, never cached, named.
    expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(res.headers['content-disposition']).toBe(`attachment; filename="Relev_.csv"; filename*=UTF-8''Relev%C3%A9.csv`);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['content-length']).toBe(String(CSV.length));
    expect(doc).toBeTruthy();
    // A PDF is shown in the page.
    const pdf = await createDoc(tok('ventes'), PDF, 'Plan.pdf');
    const r2 = await download(tok('ventes'), pdf.file);
    expect([r2.statusCode, r2.headers['content-type'], String(r2.headers['content-disposition']).split(';')[0]]).toEqual([200, 'application/pdf', 'inline']);
    expect(r2.rawPayload.equals(PDF)).toBe(true);
  });

  it('same id + same bytes again = the same file (one row, counted once); same id + other bytes -> 400 invalid_event', async () => {
    const used = async () => Number((await t.asAdmin((q) => q<{ u: string }>('SELECT bytes_used::text AS u FROM company_storage WHERE company_id = $1', [A.companyId])))[0]!.u);
    const id = randomUUID();
    const before = await used();
    expect((await upload(tok('ventes'), id, PDF)).status).toBe(200);
    expect(await upload(tok('ventes'), id, PDF)).toEqual({ status: 200, body: { id, mime: 'application/pdf', bytes: PDF.length } });
    expect(await fileRows(id)).toBe(1);
    expect(await used()).toBe(before + PDF.length);
    expect(await upload(tok('ventes'), id, Buffer.concat([PDF, Buffer.from('x')]))).toEqual({ status: 400, body: { code: 'invalid_event' } });
    expect(leftovers()).toBe(0);
  });

  it('one GET = exactly one download line; a caller who may not read gets 404 and writes none', async () => {
    const { doc, file } = await createDoc(tok('ventes'), PDF, 'Compté.pdf');
    const n0 = await downloads(doc);
    expect((await download(tok('ventes'), file)).statusCode).toBe(200);
    expect(await downloads(doc)).toBe(n0 + 1);
    expect((await download(tok('worker'), file)).statusCode).toBe(404);
    expect((await download(tok('owner', 'B'), file)).statusCode).toBe(404);
    expect(await downloads(doc)).toBe(n0 + 1);
  });

  it('wrong master key or a changed byte on disk -> 500 internal, no plain byte sent', async () => {
    const { file } = await createDoc(tok('ventes'), CSV, 'Clé.csv');
    const other = buildServer({
      db: pool,
      config: testConfig({ filesDir: dir, filesMasterKey: parseMasterKey(randomBytes(32).toString('base64'), 't1')! }),
      sessions: fakeSessions({ x: { userId: A.userIds.ventes, companyId: A.companyId, deviceId: A.deviceId } }),
    });
    await other.ready();
    try {
      const res = await download('x', file, other);
      expect([res.statusCode, res.json()]).toEqual([500, expect.objectContaining({ code: 'internal' })]);
      expect(res.rawPayload.includes(Buffer.from('CONFIDENTIEL'))).toBe(false);
    } finally {
      await other.close();
    }
    const path = join(dir, A.companyId, file);
    const stored = readFileSync(path);
    stored[stored.length - 20] = stored[stored.length - 20]! ^ 0xff;
    writeFileSync(path, stored);
    const res = await download(tok('ventes'), file);
    expect(res.statusCode).toBe(500);
    expect(res.rawPayload.includes(Buffer.from('CONFIDENTIEL'))).toBe(false);
  });

  it('no master key configured -> drive upload 500 internal (other kinds unchanged)', async () => {
    const off = buildServer({
      db: pool,
      config: testConfig({ filesDir: dir }),
      sessions: fakeSessions({ x: { userId: A.userIds.ventes, companyId: A.companyId, deviceId: A.deviceId } }),
    });
    await off.ready();
    try {
      const res = await off.inject({ method: 'POST', url: `/v1/files?id=${randomUUID()}&kind=drive`, headers: { ...bearer('x'), 'content-type': 'application/octet-stream' }, payload: PDF });
      expect(res.statusCode).toBe(500);
      const ok = await off.inject({ method: 'POST', url: `/v1/files?id=${randomUUID()}&kind=catalog`, headers: { ...bearer('x'), 'content-type': 'application/octet-stream' }, payload: JPEG });
      expect(ok.statusCode).toBe(200);
    } finally {
      await off.close();
    }
  });
});

describe('plan gate', () => {
  it('read-only: upload -> 403 account_read_only before the body is read; download works and writes its line', async () => {
    const { doc, file } = await createDoc(tok('ventes'), PDF, 'Avant.pdf');
    await setEnd(-5);
    try {
      let pulled = 0;
      const body = new Readable({
        read() {
          pulled++;
          this.push(pulled === 1 ? PDF : null);
        },
      });
      const id = randomUUID();
      expect(await upload(tok('ventes'), id, body)).toEqual({ status: 403, body: { code: 'account_read_only' } });
      expect(pulled).toBe(0);
      expect(await fileRows(id)).toBe(0);
      const n0 = await downloads(doc);
      const res = await download(tok('ventes'), file);
      expect(res.statusCode).toBe(200);
      expect(res.rawPayload.equals(PDF)).toBe(true);
      expect(await downloads(doc)).toBe(n0 + 1);
      // Writes through ops are refused too; reads run.
      expect((await op('drive_documents.rename', tok('ventes'), { id: doc, name: 'x' })).code).toBe('account_read_only');
      expect((await op('drive_documents.list', tok('ventes'))).status).toBe(200);
    } finally {
      await setEnd(30);
    }
  });

  it('blocked: upload and download -> 403 account_blocked', async () => {
    const { file } = await createDoc(tok('ventes'), PDF, 'Bloqué.pdf');
    await setEnd(-31);
    try {
      expect(await upload(tok('ventes'), randomUUID(), PDF)).toEqual({ status: 403, body: { code: 'account_blocked' } });
      const res = await download(tok('ventes'), file);
      expect([res.statusCode, res.json()]).toEqual([403, { code: 'account_blocked' }]);
    } finally {
      await setEnd(30);
    }
  });
});

describe('ops flow', () => {
  it('runs a manager-defined workspace button as an uploader and preserves the uploaded file on replay', async () => {
    const owner = tok('owner');
    const buyer = tok('achats');
    const { doc, file } = await createDoc(buyer, PDF, 'TEST classement.pdf');
    const destinationId = (await op<{ id: string }>('drive_folders.save', owner, {
      clientEventId: randomUUID(), name: 'TEST classés',
    })).data.id;
    const input = { clientEventId: randomUUID(), folderId: folder, label: 'Classer', destinationId, tagId: null };
    expect((await op('drive_actions.save', buyer, input)).status).toBe(403);
    expect((await op('drive_actions.list', buyer, { folderId: folder, config: true })).status).toBe(403);
    const saved = await op<{ id: string }>('drive_actions.save', owner, input);
    expect(saved.status).toBe(200);
    const actionId = saved.data.id;
    expect((await op('drive_actions.list', buyer, { folderId: folder })).data).toMatchObject([{ id: actionId, label: 'Classer', revision: 1 }]);
    const run = { documentId: doc, actionId, revision: 1, clientEventId: randomUUID() };
    expect((await op('drive_actions.run', tok('owner', 'B'), run)).status).toBe(404);
    expect(await op('drive_actions.run', buyer, run)).toMatchObject({ status: 200, data: { id: doc } });
    expect(await op('drive_actions.run', buyer, run)).toMatchObject({ status: 200, data: { id: doc } });
    expect((await op('drive_documents.get', owner, { id: doc })).data).toMatchObject({ folderId: destinationId, fileId: file });
  });

  it('create -> list -> tags -> move -> new version -> versions -> restore -> bin -> record button -> log', async () => {
    const { doc, file } = await createDoc(tok('achats'), PDF, 'Devis fournisseur.pdf', { linked: { recordType: 'item', recordId: cat.wood } });
    const list = await op<{ rows: { id: string; mime: string; fileId: string; currentVersion: number }[]; total: number }>('drive_documents.list', tok('achats'), {
      folderId: folder,
      search: { field: 'name', text: 'devis' },
    });
    expect(list.data.rows.map((r) => [r.id, r.mime, r.fileId, r.currentVersion])).toEqual([[doc, 'application/pdf', file, 1]]);
    const catId = (await op<{ id: string }>('drive_tags.save_category', tok('admin'), { name: 'Statut' })).data.id;
    const tag = (await op<{ id: string }>('drive_tags.save', tok('admin'), { categoryId: catId, name: 'À valider', color: 2 })).data.id;
    expect((await op('drive_documents.set_tags', tok('achats'), { id: doc, tagIds: [tag] })).status).toBe(200);
    const byTag = await op<{ rows: { id: string; tagIds: string[] }[] }>('drive_documents.list', tok('achats'), { tagIds: [tag] });
    expect(byTag.data.rows.map((r) => [r.id, r.tagIds])).toEqual([[doc, [tag]]]);
    const sub = (await op<{ id: string }>('drive_folders.save', tok('admin'), { clientEventId: randomUUID(), name: 'Sous-dossier', parentId: folder })).data.id;
    expect((await op('drive_documents.move', tok('achats'), { id: doc, folderId: sub })).status).toBe(200);
    const f2 = randomUUID();
    expect((await upload(tok('achats'), f2, JPEG)).status).toBe(200);
    expect(await op('drive_documents.new_version', tok('achats'), { clientEventId: randomUUID(), documentId: doc, fileId: f2, note: 'photo' })).toMatchObject({
      status: 200,
      data: { versionNo: 2 },
    });
    const versions = await op<{ versionNo: number; mime: string }[]>('drive_versions.list', tok('achats'), { documentId: doc });
    expect(versions.data.map((v) => [v.versionNo, v.mime])).toEqual([
      [2, 'image/jpeg'],
      [1, 'application/pdf'],
    ]);
    expect(await op('drive_versions.restore', tok('achats'), { clientEventId: randomUUID(), documentId: doc, versionNo: 1 })).toMatchObject({ data: { versionNo: 3 } });
    const got = await op<{ currentVersion: number; mime: string; folderId: string; canWrite: boolean; canManage: boolean }>('drive_documents.get', tok('achats'), { id: doc });
    expect(got.data).toMatchObject({ currentVersion: 3, mime: 'application/pdf', folderId: sub, canWrite: true, canManage: false });
    // The old version's file is still served (it is pointed to by a visible version).
    expect((await download(tok('achats'), f2)).statusCode).toBe(200);
    const rec = await op<{ count: number; rows: { id: string }[] }>('drive.record_documents', tok('ventes'), { recordType: 'item', recordId: cat.wood });
    expect([rec.data.count, rec.data.rows.map((r) => r.id)]).toEqual([1, [doc]]);
    expect(await op('drive_documents.trash', tok('achats'), { id: doc })).toMatchObject({ status: 403, code: 'forbidden_role' });
    expect((await op('drive_documents.trash', tok('admin'), { id: doc })).status).toBe(200);
    const bin = await op<{ rows: { id: string }[] }>('drive_documents.list', tok('achats'), { filters: ['trashed'] });
    expect(bin.data.rows.map((r) => r.id)).toContain(doc);
    expect((await op<{ count: number }>('drive.record_documents', tok('ventes'), { recordType: 'item', recordId: cat.wood })).data.count).toBe(0);
    const agg = await op<{ folderId: string; count: number }[]>('drive_documents.aggregate', tok('achats'), { trashed: true });
    expect(agg.data.find((x) => x.folderId === sub)?.count).toBe(1);
    const usage = await op<{ bytesUsed: number; quotaBytes: number }>('drive.usage', tok('checker'));
    expect(usage.data.quotaBytes).toBe(1073741824);
    expect(usage.data.bytesUsed).toBeGreaterThan(0);
    const log = await op<{ rows: { action: string }[]; hasMore: boolean }>('drive_events.list', tok('owner'), { documentId: doc, limit: 100 });
    expect(log.data.rows.map((r) => r.action).reverse()).toEqual(['upload', 'link', 'tag', 'move', 'new_version', 'version_restore', 'download', 'trash']);
    expect((await op('drive_events.list', tok('admin'), {})).code).toBe('forbidden_role');
    const paged = await op<{ rows: { seq: string }[]; hasMore: boolean }>('drive_events.list', tok('owner'), { documentId: doc, limit: 3 });
    expect([paged.data.rows.length, paged.data.hasMore]).toEqual([3, true]);
    const next = await op<{ rows: { seq: string }[] }>('drive_events.list', tok('owner'), { documentId: doc, limit: 100, beforeSeq: paged.data.rows[2]!.seq });
    expect(next.data.rows.length).toBe(5);
  });

  it('a folder only rh may read: ventes does not see the document, nor its file; the folder list and get follow', async () => {
    const rhFolder = (await op<{ id: string }>('drive_folders.save', tok('owner'), { clientEventId: randomUUID(), name: 'Paie' })).data.id;
    expect((await op('drive_folders.set_access', tok('owner'), { folderId: rhFolder, rules: [{ roleId: A.roleIds.rh, level: 'write' }] })).status).toBe(200);
    const file = randomUUID();
    expect((await upload(tok('rh'), file, PDF)).status).toBe(200);
    const doc = (await op<{ id: string }>('drive_documents.create', tok('rh'), { clientEventId: randomUUID(), folderId: rhFolder, name: 'Bulletin.pdf', fileId: file })).data.id;
    expect((await op('drive_documents.get', tok('ventes'), { id: doc })).data).toBeNull();
    expect((await op<{ rows: unknown[] }>('drive_documents.list', tok('ventes'), { folderId: rhFolder })).data.rows).toEqual([]);
    expect((await download(tok('ventes'), file)).statusCode).toBe(404);
    expect((await download(tok('rh'), file)).statusCode).toBe(200);
    const folders = await op<{ id: string; level: string }[]>('drive_folders.list', tok('ventes'));
    expect(folders.data.find((f) => f.id === rhFolder)).toBeUndefined();
    const asRh = await op<{ id: string; level: string }[]>('drive_folders.list', tok('rh'));
    expect(asRh.data.find((f) => f.id === rhFolder)?.level).toBe('write');
    const got = await op<{ access: { roleId: string; level: string }[]; rulesFromFolderId: string | null }>('drive_folders.get', tok('owner'), { id: rhFolder });
    expect(got.data).toMatchObject({ access: [{ roleId: A.roleIds.rh, level: 'write' }], rulesFromFolderId: rhFolder });
    // System folders: listed for everyone with drive.view, except RH without employees.view (F2).
    const systems = folders.data.filter((f) => (f as { systemKey?: string | null }).systemKey);
    expect(systems.map((f) => (f as { systemKey?: string }).systemKey).sort()).toEqual(['achats', 'inbox_classes', 'marches', 'projets', 'societe', 'ventes']);
    expect(asRh.data.some((f) => (f as { systemKey?: string | null }).systemKey === 'rh')).toBe(true);
  });
});

describe('doc-type filter on drive_documents.list', () => {
  it('docType / anyVaultType only narrow; a folder the caller cannot read stays hidden; the bin rule still holds', async () => {
    const mk = async (token: string, name: string, docType: string | null, folderId = folder) => {
      const file = randomUUID();
      expect((await upload(token, file, PDF)).status).toBe(200);
      const r = await op<{ id: string }>('drive_documents.create', token, { clientEventId: randomUUID(), folderId, name, fileId: file, docType });
      expect(r.status, r.code).toBe(200);
      return r.data.id;
    };
    const ids = async (token: string, extra: object) => {
      const r = await op<{ rows: { id: string; docType: string | null }[] }>('drive_documents.list', token, { limit: 80, ...extra });
      expect(r.status, r.code).toBe(200);
      return r.data.rows;
    };
    const cnss = await mk(tok('ventes'), 'CNSS filtre.pdf', 'attestation_cnss');
    const fisc = await mk(tok('ventes'), 'Fiscale filtre.pdf', 'attestation_fiscale');
    const other = await mk(tok('ventes'), 'Autre filtre.pdf', 'facture_x');
    const plain = await mk(tok('ventes'), 'Sans type filtre.pdf', null);
    const only = await ids(tok('ventes'), { docType: 'attestation_cnss' });
    expect(only.map((r) => r.id)).toContain(cnss);
    expect(only.every((r) => r.docType === 'attestation_cnss')).toBe(true);
    const vault = (await ids(tok('ventes'), { anyVaultType: true })).map((r) => r.id);
    expect(vault).toEqual(expect.arrayContaining([cnss, fisc]));
    expect(vault).not.toContain(other);
    expect(vault).not.toContain(plain);
    expect((await ids(tok('ventes'), { docType: 'attestation_cnss', anyVaultType: true })).map((r) => r.id)).toEqual(only.map((r) => r.id));
    expect((await ids(tok('ventes'), { docType: 'facture_x', anyVaultType: true }))).toEqual([]);
    expect((await ids(tok('ventes'), { docType: null })).map((r) => r.id)).toEqual(expect.arrayContaining([cnss, fisc, other, plain]));
    expect((await op('drive_documents.list', tok('ventes'), { docType: 'Bad Type' })).status).toBe(400);
    // A folder only rh may read: its typed paper never leaks through the filter.
    const hr = (await op<{ id: string }>('drive_folders.save', tok('owner'), { clientEventId: randomUUID(), name: 'Papiers RH filtre' })).data.id;
    expect((await op('drive_folders.set_access', tok('owner'), { folderId: hr, rules: [{ roleId: A.roleIds.rh, level: 'write' }] })).status).toBe(200);
    const secret = await mk(tok('rh'), 'Statuts RH.pdf', 'attestation_cnss', hr);
    expect((await ids(tok('rh'), { docType: 'attestation_cnss' })).map((r) => r.id)).toContain(secret);
    expect((await ids(tok('ventes'), { docType: 'attestation_cnss' })).map((r) => r.id)).not.toContain(secret);
    expect((await ids(tok('ventes'), { anyVaultType: true })).map((r) => r.id)).not.toContain(secret);
    // Trashed papers leave the live list and show in the bin, still filtered.
    expect((await op('drive_documents.trash', tok('admin'), { id: fisc })).status).toBe(200);
    expect((await ids(tok('ventes'), { docType: 'attestation_fiscale' })).map((r) => r.id)).not.toContain(fisc);
    expect((await ids(tok('ventes'), { docType: 'attestation_fiscale', filters: ['trashed'] })).map((r) => r.id)).toContain(fisc);
  });
});

describe('verdict D1 / Sonnet fixes', () => {
  it('F1: the download name takes the stored type extension (.bat, .ps1, .hta, .html as text -> .txt; .docm as docx -> .docx)', async () => {
    const name = async (body: Buffer, docName: string) => {
      const { file } = await createDoc(tok('ventes'), body, docName);
      const res = await download(tok('ventes'), file);
      expect(res.statusCode).toBe(200);
      return /filename\*=UTF-8''(.*)$/.exec(String(res.headers['content-disposition']))![1]!;
    };
    expect(await name(CSV, 'devis.bat')).toBe('devis.bat.txt');
    expect(await name(CSV, 'run.ps1')).toBe('run.ps1.txt');
    expect(await name(CSV, 'app.hta')).toBe('app.hta.txt');
    expect(await name(CSV, 'page.html')).toBe('page.html.txt');
    expect(await name(CSV, 'sans extension')).toBe('sans%20extension.txt');
    expect(await name(CSV, 'export.CSV')).toBe('export.CSV');
    expect(await name(zip(DOCX_PARTS), 'lettre.docm')).toBe('lettre.docm.docx');
    expect(await name(PDF, 'plan.pdf')).toBe('plan.pdf');
    expect(await name(JPEG, 'photo.jpeg')).toBe('photo.jpeg');
    expect(await name(JPEG, 'photo.svg')).toBe('photo.svg.jpg');
  });

  it('S1: every Drive answer carries a sandbox CSP (inline image and PDF too) and nosniff', async () => {
    for (const body of [PDF, PNG, CSV]) {
      const { file } = await createDoc(tok('ventes'), body, 'csp');
      const res = await download(tok('ventes'), file);
      expect([res.headers['content-security-policy'], res.headers['x-content-type-options']]).toEqual(["sandbox; default-src 'none'", 'nosniff']);
    }
  });

  it('A3b: a CSV (text) leaves only as an attachment, text/plain; a 404 on a Drive id carries the CSP too', async () => {
    const { file } = await createDoc(tok('ventes'), CSV, 'export.csv');
    const res = await download(tok('ventes'), file);
    expect([res.statusCode, res.headers['content-type'], String(res.headers['content-disposition']).split(';')[0]]).toEqual([
      200,
      'text/plain; charset=utf-8',
      'attachment',
    ]);
    const missing = await download(tok('ventes'), randomUUID());
    expect([missing.statusCode, missing.headers['content-security-policy'], missing.headers['x-content-type-options']]).toEqual([
      404,
      "sandbox; default-src 'none'",
      'nosniff',
    ]);
  });

  it('S2: a declared size over the quota -> 409 quota_exceeded before the body is read', async () => {
    const used = Number((await t.asAdmin((q) => q<{ u: string }>('SELECT bytes_used::text AS u FROM company_storage WHERE company_id = $1', [A.companyId])))[0]!.u);
    await t.asAdmin((q) => q('SELECT app.admin_set_storage_quota($1, $2)', [A.companyId, used + 10]));
    try {
      let pulled = 0;
      const body = new Readable({
        read() {
          pulled++;
          this.push(pulled === 1 ? PDF : null);
        },
      });
      const res = await app.inject({
        method: 'POST',
        url: `/v1/files?id=${randomUUID()}&kind=drive`,
        headers: { ...bearer(tok('ventes')), 'content-type': 'application/octet-stream', 'content-length': String(PDF.length) },
        payload: body,
      });
      expect([res.statusCode, res.json()]).toEqual([409, { code: 'quota_exceeded' }]);
      expect(pulled).toBe(0);
    } finally {
      await t.asAdmin((q) => q('SELECT app.admin_set_storage_quota($1, 1073741824)', [A.companyId]));
    }
  });

  it('F3: production config without FILES_MASTER_KEY refuses; the start check opens the stored key or refuses', async () => {
    const env = { DATABASE_URL: 'postgres://x/y', PIN_PEPPER: 'p'.repeat(40) };
    expect(() => loadConfig(env)).toThrow('config_invalid: FILES_MASTER_KEY');
    expect(() => loadConfig({ ...env, NODE_ENV: 'production', COOKIE_SECURE: 'false', HOST: '127.0.0.1' })).toThrow(/FILES_MASTER_KEY/);
    expect(() => loadConfig({ ...env, COOKIE_SECURE: 'false', HOST: '127.0.0.1' })).not.toThrow();
    expect(loadConfig({ ...env, FILES_MASTER_KEY: master.key.toString('base64'), FILES_MASTER_KEY_ID: 't1' }).filesMasterKey?.id).toBe('t1');
    // Company A has a key by now (uploads above): the right master opens it, another one is refused.
    expect(await checkMasterKey(pool, master)).toBe('ok');
    await expect(checkMasterKey(pool, parseMasterKey(randomBytes(32).toString('base64'), 't1'))).rejects.toThrow('config_invalid: FILES_MASTER_KEY');
    await expect(checkMasterKey(pool, parseMasterKey(master.key.toString('base64'), 't2'))).rejects.toThrow('config_invalid: FILES_MASTER_KEY');
    expect(await checkMasterKey(pool, null)).toBe('no_key');
  });
});

describe('backup copy and restore drill', () => {
  it('export: every stored file encrypted in the copy; restore gives the exact bytes back; wrong key or a changed copy -> refused', async () => {
    const photo = randomUUID();
    expect((await upload(tok('ventes'), photo, JPEG, 'catalog')).status).toBe(200);
    const { file } = await createDoc(tok('ventes'), CSV, 'À sauver.csv');
    const out = mkdtempSync(join(tmpdir(), 'erp-drive-backup-'));
    try {
      const r1 = await exportBackup(t.db, dir, out, master);
      expect(r1.files).toBeGreaterThan(5);
      expect(r1.written).toBe(r1.files);
      const again = await exportBackup(t.db, dir, out, master);
      expect([again.written, again.unchanged]).toEqual([0, r1.files]);
      // Nothing readable in the copy: not the CSV, not the photo, not in the manifest.
      const copied = readFileSync(join(out, 'files', A.companyId, photo));
      expect(copied.includes(Buffer.from('jpeg body bytes'))).toBe(false);
      expect(readFileSync(join(out, 'files', A.companyId, file)).includes(Buffer.from('CONFIDENTIEL-CSV'))).toBe(false);
      const manifest = readFileSync(join(out, 'manifest.json'), 'utf8');
      expect(manifest).not.toContain('À sauver');
      expect(manifest).not.toContain(master.key.toString('base64'));
      expect((await restoreFile(out, file, master)).equals(CSV)).toBe(true);
      expect((await restoreFile(out, photo, master)).equals(JPEG)).toBe(true);
      const wrong = parseMasterKey(randomBytes(32).toString('base64'), 't1')!;
      await expect(restoreFile(out, file, wrong)).rejects.toThrow('key_unwrap_failed');
      await expect(restoreFile(out, photo, wrong)).rejects.toThrow('decrypt_failed');
      const p = join(out, 'files', A.companyId, file);
      const b = readFileSync(p);
      b[b.length - 1] = b[b.length - 1]! ^ 1;
      writeFileSync(p, b);
      await expect(restoreFile(out, file, master)).rejects.toThrow('decrypt_failed');
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});

describe('0802 folder access guard through HTTP ops (Issue #111)', () => {
  it('non-owner drive.manage gets 403 forbidden_role on RH, Marchés, and Owner-restricted folders; owner gets 200', async () => {
    const sysId = async (key: string) =>
      (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM drive_folders WHERE company_id = $1 AND system_key = $2', [A.companyId, key])))[0]!.id;
    const rhRoot = await sysId('rh');
    const marchesRoot = await sysId('marches');
    const rhSub = (await op<{ id: string }>('drive_folders.save', tok('owner'), { clientEventId: randomUUID(), name: `RH-HTTP-${randomUUID().slice(0, 6)}`, parentId: rhRoot })).data.id;
    const marchesSub = (await op<{ id: string }>('drive_folders.save', tok('owner'), { clientEventId: randomUUID(), name: `MP-HTTP-${randomUUID().slice(0, 6)}`, parentId: marchesRoot })).data.id;
    const priv = (await op<{ id: string }>('drive_folders.save', tok('owner'), { clientEventId: randomUUID(), name: `Priv-HTTP-${randomUUID().slice(0, 6)}` })).data.id;
    const privSub = (await op<{ id: string }>('drive_folders.save', tok('owner'), { clientEventId: randomUUID(), name: 'Secret', parentId: priv })).data.id;
    expect((await op('drive_folders.set_access', tok('owner'), { folderId: priv, rules: [{ roleId: A.roleIds.rh, level: 'write' }] })).status).toBe(200);

    // Non-owner drive.manage (admin) cannot overwrite ACLs or move out of RH, Marchés, or private folder.
    for (const f of [rhRoot, rhSub, marchesRoot, marchesSub, priv, privSub]) {
      expect(await op('drive_folders.set_access', tok('admin'), { folderId: f, rules: [{ roleId: A.roleIds.admin, level: 'write' }] })).toMatchObject({
        status: 403,
        code: 'forbidden_role',
      });
    }
    for (const sub of [rhSub, marchesSub, privSub]) {
      expect(await op('drive_folders.move', tok('admin'), { id: sub, parentId: null })).toMatchObject({ status: 403, code: 'forbidden_role' });
    }
    expect(await op('drive_folders.save', tok('admin'), { clientEventId: randomUUID(), name: 'Inject', parentId: priv })).toMatchObject({
      status: 403,
      code: 'forbidden_role',
    });
    expect(await op('drive_folders.archive', tok('admin'), { id: privSub, archived: true })).toMatchObject({ status: 403, code: 'forbidden_role' });

    // Owner still succeeds.
    expect((await op('drive_folders.set_access', tok('owner'), { folderId: priv, rules: [] })).status).toBe(200);
    expect((await op('drive_folders.archive', tok('owner'), { id: privSub, archived: true })).status).toBe(200);
  });
});
