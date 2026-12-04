// Test harness of the wave-2 import targets (imports-partners / imports-employees tests): a server with
// the real IMPORT_TARGETS, fake sessions (fresh PIN or not), upload / map / check / run helpers, a log
// sink. Invented companies and values only.
import { Writable } from 'node:stream';
import type { ImportChunkAnswer, ImportUploadAnswer } from '@erp/contract';
import { expect } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../../db/src/testing.js';
import type { DbPool } from '../../src/db.js';
import type { Session, SessionResolver } from '../../src/executor.js';
import { buildServer } from '../../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from '../helpers.js';

export interface Harness {
  t: TestDb;
  A: SeededCompany;
  B: SeededCompany;
  pool: DbPool;
  app: ReturnType<typeof buildServer>;
  logs: string[];
  tok(c: SeededCompany, role: Role, opts?: { fresh?: boolean }): string;
  upload(token: string, id: string, body: Buffer, target: string, name?: string): Promise<{ status: number; body: ImportUploadAnswer & { code?: string } }>;
  op(name: string, token: string, payload?: object): Promise<{ status: number; body: { data?: unknown; code?: string } }>;
  post(url: string, token: string, payload: object): Promise<{ status: number; body: ImportChunkAnswer & { code?: string } }>;
  mapJob(token: string, jobId: string, mapping: object, options?: object): Promise<string>;
  checkAll(token: string, jobId: string): Promise<ImportChunkAnswer>;
  runAll(token: string, jobId: string, hash: string): Promise<ImportChunkAnswer>;
  rowsOf(token: string, jobId: string): Promise<{ total: number; rows: { line: number; status: string; code: string | null; params: Record<string, unknown> | null; cells: unknown[] | null; key?: string | null }[] }>;
  count(sql: string, params?: unknown[]): Promise<number>;
  close(): Promise<void>;
}

export async function startHarness(names: [string, string]): Promise<Harness> {
  const t = await createTestDb();
  const A = await seedCompany(t, names[0]);
  const B = await seedCompany(t, names[1]);
  const pool = poolFor(t, 4);
  const logs: string[] = [];
  const contexts = new Map<string, { s: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
  const sessions: SessionResolver = async (_c, token) => {
    const c = contexts.get(token);
    if (!c) return null;
    return { ...c.s, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) };
  };
  const logStream = new Writable({
    write(chunk, _enc, cb) {
      logs.push(String(chunk));
      cb();
    },
  });
  const app = buildServer({ db: pool, config: testConfig({ logLevel: 'info' }), sessions: mirrorSessions(sessions), logStream });
  await app.ready();

  const h: Harness = {
    t,
    A,
    B,
    pool,
    app,
    logs,
    tok(c, role, opts = {}) {
      const k = `${c.companyId}.${role}.${opts.fresh ?? true}`;
      contexts.set(k, { s: { userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId, isShop: false }, fresh: opts.fresh ?? true });
      return k;
    },
    async upload(token, id, body, target, name = 'fichier.csv') {
      const res = await app.inject({
        method: 'POST',
        url: `/v1/imports?id=${id}&target=${target}&name=${encodeURIComponent(name)}`,
        headers: { ...bearer(token), 'content-type': 'application/octet-stream' },
        payload: body,
      });
      return { status: res.statusCode, body: res.json() as ImportUploadAnswer & { code?: string } };
    },
    async op(name, token, payload = {}) {
      const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
      return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
    },
    async post(url, token, payload) {
      const res = await app.inject({ method: 'POST', url, headers: bearer(token), payload });
      return { status: res.statusCode, body: res.json() as ImportChunkAnswer & { code?: string } };
    },
    async mapJob(token, jobId, mapping, options = {}) {
      const r = await h.op('imports.set_mapping', token, { jobId, mapping, options });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return (r.body.data as { mappingHash: string }).mappingHash;
    },
    async checkAll(token, jobId) {
      let from = 0;
      for (;;) {
        const r = await h.post(`/v1/imports/${jobId}/check`, token, { fromRow: from });
        if (r.status !== 200) throw new Error(`check ${r.status} ${JSON.stringify(r.body)}`);
        if (r.body.done) return r.body;
        from = r.body.nextRow;
      }
    },
    async runAll(token, jobId, hash) {
      let from = 0;
      for (;;) {
        const r = await h.post(`/v1/imports/${jobId}/run`, token, { fromRow: from, mappingHash: hash });
        if (r.status !== 200) throw new Error(`run ${r.status} ${JSON.stringify(r.body)}`);
        if (r.body.done) return r.body;
        from = r.body.nextRow;
      }
    },
    async rowsOf(token, jobId) {
      const r = await h.op('imports.rows', token, { jobId, limit: 200 });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body.data as Awaited<ReturnType<Harness['rowsOf']>>;
    },
    async count(sql, params = []) {
      // count(*) is a bigint: a string on node-pg, a number on PGlite
      return Number((await t.asAdmin((q) => q<{ n: number | string }>(sql, params)))[0]!.n);
    },
    async close() {
      await app.close();
      await pool.end();
      await t.db.close();
    },
  };
  return h;
}

/** A CSV file (';', CRLF) from a header line and data lines. */
export const csvFile = (header: string[], lines: (string | number)[][]): Buffer =>
  Buffer.from([header.join(';'), ...lines.map((l) => l.join(';'))].join('\r\n') + '\r\n', 'utf8');

/** Grants (or removes) a permission code on one of a company's template roles. */
export async function setPermission(h: Harness, c: SeededCompany, role: Role, code: string, on: boolean): Promise<void> {
  await h.t.asAdmin((q) =>
    on
      ? q('INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [c.companyId, c.roleIds[role], code])
      : q('DELETE FROM role_permissions WHERE company_id = $1 AND role_id = $2 AND permission_code = $3', [c.companyId, c.roleIds[role], code]),
  );
}
