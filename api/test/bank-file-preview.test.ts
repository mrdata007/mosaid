import { readFile } from 'node:fs/promises';
import Fastify from 'fastify';
import { afterAll, beforeAll, it, expect } from 'vitest';
import { seedCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { registerBankPreview } from '../src/bank/preview.js';
import { webCookies } from '../src/http.js';
import { bearer, fakeSessions, poolFor } from './helpers.js';

const server = Fastify({ logger: false });
let db: TestDb;
let pool: ReturnType<typeof poolFor>;
beforeAll(async () => {
  db = await createTestDb();
  const company = await seedCompany(db, 'Simulation relevé');
  pool = poolFor(db);
  const session = (userId: string) => ({ companyId: company.companyId, userId, deviceId: company.deviceId });
  registerBankPreview(server, {
    pool, sessions: fakeSessions({ reader: session(company.userIds.worker), importer: session(company.userIds.owner) }),
    cookies: webCookies(false), now: () => new Date(), uploadIpMax: 10
  });
  await server.ready();
});
afterAll(async () => { await server.close(); await pool?.end(); await db?.db.close(); });
const upload = (token: string, bytes: Buffer) => server.inject({
  method: 'POST', url: '/v1/bank/statements/preview',
  headers: { ...bearer(token), 'content-type': 'application/octet-stream' }, payload: bytes
});
it('checks the caller before parsing a malformed PDF', async () => {
  const pdf = Buffer.from('%PDF-1.5\n');
  expect((await upload('invalid', pdf)).statusCode).toBe(401);
  expect((await upload('reader', pdf)).statusCode).toBe(403);
  expect((await upload('importer', pdf)).json()).toEqual({ code: 'unsupported_type' });
});
it('accepts XLSX and masks an account number in CSV before returning a non-cacheable preview', async () => {
  const bytes = await readFile(new URL('./fixtures/bank/boa-bmce.xlsx', import.meta.url));
  const result = await upload('importer', bytes);
  expect(result.statusCode).toBe(200);
  expect(result.headers['cache-control']).toBe('no-store');
  expect(result.json().rows).toHaveLength(5);
  expect(result.json().rows[0]).toEqual(['2026-11-01', 'REM-FICTIF-01', '6000000', '18000000']);
  const secret = '0000 1111 2222 3333 4444 5555';
  const csv = await upload('importer', Buffer.from('Date;Libellé;Montant\n03/11/2026;VIR ' + secret + ';1,20'));
  expect(csv.json().rows).toEqual([['2026-11-03', 'Virement — masqué', '120', null]]);
});
