// Runs a real FastAPI process against a fresh PG16 database with a read-only login.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import type { InjectOptions } from 'fastify';
import { createTestDb } from '../../db/src/testing.js';
import { seedInvoicing } from '../../db/test/fixtures/invoicing.js';
import { buildServer } from '../src/server.js';
import { fakeSessions, poolFor, testConfig, bearer } from '../test/helpers.js';

if (!process.env.TEST_DATABASE_URL) throw new Error('A PostgreSQL 16 test cluster is required');
const db = await createTestDb();
const role = 'pi_test_' + randomBytes(8).toString('hex');
const password = randomBytes(24).toString('hex');
const key = randomBytes(32).toString('hex');
const pool = poolFor(db);
const portProbe = createServer();
portProbe.listen(0, '127.0.0.1');
await once(portProbe, 'listening');
const address = portProbe.address();
if (typeof address !== 'object' || !address) throw Error('missing address');
const port = address.port;
await new Promise<void>((resolve) => portProbe.close(() => resolve()));
const url = 'http://127.0.0.1:' + port;
const serviceDir = fileURLToPath(new URL('../../services/procurement-intelligence/', import.meta.url));
const requestA = 'a'.repeat(43),
  requestB = 'b'.repeat(43),
  device = randomUUID();
const a = await seedInvoicing(db, 'Integration A'),
  b = await seedInvoicing(db, 'Integration B');
const api = buildServer({
  db: pool,
  config: testConfig({ procurement: { url, key } }),
  sessions: fakeSessions({
    [requestA]: { companyId: a.co.companyId, userId: a.co.userIds.owner, deviceId: device },
    [requestB]: { companyId: b.co.companyId, userId: b.co.userIds.owner, deviceId: device },
  }),
});
await db.db.exec(
  `CREATE ROLE ${role} LOGIN NOINHERIT NOBYPASSRLS PASSWORD '${password}'; GRANT app_procurement_reader TO ${role}`,
);
const readerUrl = new URL(db.url!);
readerUrl.username = role;
readerUrl.password = password;
const child = spawn(
  process.env.PI_PYTHON ?? 'python',
  ['-m', 'uvicorn', 'app:app', '--host', '127.0.0.1', '--port', String(port)],
  {
    cwd: serviceDir,
    env: { ...process.env, DATABASE_PROCUREMENT_URL: readerUrl.href, PROCUREMENT_INTERNAL_KEY: key },
    stdio: ['ignore', 'ignore', 'inherit'],
  },
);
const exited = once(child, 'exit');
try {
  for (let attempt = 0; ; attempt++) {
    try {
      if ((await fetch(url + '/healthz')).ok) break;
    } catch {
      /* the server is starting */
    }
    if (attempt === 120 || child.exitCode !== null) throw Error('FastAPI startup failed');
    await delay(250);
  }
  const fixture = (name: string) => readFile(serviceDir + '/tests/fixtures/' + name);
  const html = await fixture('pmmp-pv.html');
  const event = randomUUID();
  const uploadUrl =
    '/tenders/ingest-pv-file?' +
    new URLSearchParams({
      clientEventId: event,
      ref_consultation: '101',
      org_acronyme: 'rsk',
      estimate: '1245600.50',
      basis: 'TTC',
      category: 'TRAVAUX',
      region: 'Rabat',
    }).toString();
  // Same small fixture, different sessions. Only a live cookie reaches the raw body-size check.
  for (const [cookie, status] of [['x'.repeat(43), 401], [requestA, 413]] as const) {
    const res = await api.inject({
      method: 'POST', url: uploadUrl, payload: 'PV',
      headers: {
        cookie: '__Host-mo_sess=' + cookie, origin: 'https://app.test.ma', 'x-mosaid-web': '1',
        'content-type': 'text/html', 'content-length': String(12 * 1024 * 1024 + 1),
      },
    });
    assert.equal(res.statusCode, status, res.body);
    if (status === 401) assert.equal(res.json().code, 'no_session');
  }
  const identity = { ref_consultation: '101', org_acronyme: 'rsk', clientEventId: randomUUID() };
  const documents = { notice: { html: (await fixture('pmmp-notice.html')).toString() }, pv: { html: html.toString() } };
  for (const fields of [{}, { fetch_from_portal: true }, { ...documents, fetch_from_portal: false }]) {
    const res = await api.inject({
      method: 'POST', url: '/api/v1/pmmp/ingest-pv', headers: bearer(requestA), payload: { ...identity, ...fields },
    });
    assert.equal(res.statusCode, 400, res.body);
    assert.equal(res.json().code, 'invalid_input');
  }
  async function upload() {
    const res = await api.inject({
      method: 'POST',
      url: uploadUrl,
      headers: { ...bearer(requestA), 'content-type': 'text/html' },
      payload: html,
    });
    assert.equal(res.statusCode, 200, res.body);
    return res.json();
  }
  assert.equal((await upload()).publication.verification.status, 'MATCH');
  assert.equal((await upload()).persistence, 'UNCHANGED');
  const publication = await api.inject({
    method: 'POST', url: '/api/v1/pmmp/ingest-pv', headers: bearer(requestA), payload: { ...identity, ...documents },
  });
  assert.equal(publication.statusCode, 200, publication.body);
  assert.equal(publication.json().publication.verification.status, 'MATCH');
  for (const [token, expected] of [
    [requestA, 1],
    [requestB, 0],
  ] as const) {
    const res = await api.inject({ method: 'GET', url: '/api/v1/pmmp/priors', headers: bearer(token) });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().matched_lots, expected);
  }
  const cps = await api.inject({
    method: 'POST',
    url: '/api/v1/tenders/auto-cost-cps',
    headers: bearer(requestA),
    payload: { fiscal_date: '2026-03-01', cps: { pdf_base64: (await fixture('cps-bpde.pdf')).toString('base64') } },
  });
  assert.equal(cps.statusCode, 200, cps.body);
  assert.ok(cps.json().lines.length);
  const bid = await api.inject({
    method: 'POST',
    url: '/api/v1/tenders/optimize-bid',
    headers: bearer(requestA),
    payload: {
      fiscal_date: '2026-09-01',
      category: 'TRAVAUX',
      estimate: '1000',
      simulation: { n_simulations: 200, grid_size: 11 },
      lines: [
        { code: 'A', designation: 'Line A', quantity: '1', cmup_unit_cost: '300', reference_unit_price: '500', tva_rate: 7 },
        { code: 'B', designation: 'Line B', quantity: '1', cmup_unit_cost: '300', reference_unit_price: '500', tva_rate: 20 },
      ],
    },
  });
  assert.equal(bid.statusCode, 200, bid.body);
  assert.equal(bid.json().allocation?.submission_summary?.by_rate?.length, 2);
  const gatedRequests: InjectOptions[] = [
    { method: 'GET', url: '/api/v1/pmmp/priors' },
    { method: 'POST', url: '/api/v1/tenders/auto-cost-cps', payload: {} },
    { method: 'POST', url: '/api/v1/tenders/optimize-bid', payload: {} },
    { method: 'POST', url: '/api/v1/pmmp/ingest-pv', payload: { ...identity, ...documents } },
    { method: 'POST', url: uploadUrl, payload: html, headers: { 'content-type': 'text/html' } },
  ];
  async function expectDenied(code: string) {
    for (const request of gatedRequests) {
      const res = await api.inject({ ...request, headers: { ...bearer(requestA), ...request.headers } });
      assert.equal(res.statusCode, 403, request.url + ' ' + res.body);
      assert.equal(res.json().code, code, String(request.url));
    }
  }
  for (const tier of ['atelier', 'pro']) {
    await db.asAdmin((q) => q('UPDATE companies SET plan_tier=$2 WHERE id=$1', [a.co.companyId, tier]));
    await expectDenied('plan_module_locked');
  }
  await db.asAdmin((q) => q("UPDATE companies SET plan_tier='marches' WHERE id=$1", [a.co.companyId]));
  await db.asUser(a.as('owner'), (q) => q('SELECT app.set_construction_pack(false)'));
  await expectDenied('pack_off');
  await db.asUser(a.as('owner'), (q) => q('SELECT app.set_construction_pack(true)'));
  for (const [days, code] of [[-5, 'account_read_only'], [-31, 'account_blocked']] as const) {
    await db.asAdmin((q) => q(
      "UPDATE companies SET plan_state='trial', trial_ends_on=app._casablanca_day(now())+$2::int WHERE id=$1",
      [a.co.companyId, days],
    ));
    await expectDenied(code);
  }
  console.log(
    'Verified pre-buffer session validation, upload-only PVs, replay, isolated priors, costing, BPDE and Marchés plan and pack gates.',
  );
} finally {
  child.kill();
  await exited;
  await api.close();
  await pool.end();
  await db.db.exec('DROP ROLE ' + role);
  await db.db.close();
}
