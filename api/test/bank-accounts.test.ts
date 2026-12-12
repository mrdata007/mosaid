import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { runBatch } from '../src/executor.js';
import { decryptStream, unwrapKey } from '../src/files/crypto.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { testTarget } from './fixtures/import-test-target.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let pool: ReturnType<typeof poolFor>;
let app: ReturnType<typeof buildServer>;
let a: SeededCompany;
let b: SeededCompany;
let importer: SeededCompany;
const master = { id: 'test-bank', key: Buffer.alloc(32, 11) };
const now = new Date('2026-11-21T11:00:00Z');
const rib = '000000000000000000546789';
const replacement = '0117 8000 0123.4567 8983-6789';
const log: string[] = [];
const newAccount = (label: string) => ({ clientEventId: randomUUID(), label, bankName: 'Banque fictive', rib });

beforeAll(async () => {
  t = await createTestDb();
  a = await seedCompany(t, 'Essai API banque A');
  b = await seedCompany(t, 'Essai API banque B');
  importer = await seedCompany(t, 'Essai API import bancaire');
  pool = poolFor(t);
  const owner = (c: SeededCompany) => ({ companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId, pinVerifiedAt: now });
  for (const [role, permission] of [['rh', 'cash.manage'], ['office', 'cash.view']] as const) {
    await t.asUser(owner(a), async (q) => {
      const [created] = await q<{ id: string }>('SELECT app.create_role($1, NULL, false)::text AS id', ['Banque test ' + role]);
      await q('SELECT app.set_role_permissions($1, $2::text[])', [created!.id, [permission]]);
      await q('SELECT app.set_member_role($1, $2)', [a.userIds[role], created!.id]);
    });
  }
  app = buildServer({
    db: pool, now: () => now,
    config: testConfig({ filesMasterKey: master, logLevel: 'info' }),
    logStream: new Writable({ write(chunk, _enc, done) { log.push(String(chunk)); done(); } }),
    importTargets: new Map([['bank_probe', {
      ...testTarget('bank_probe'),
      beforeLines: () => [{ op: 'bank_accounts.add', input: newAccount('Import fictif') }],
    }]]),
    sessions: fakeSessions({
      ownerA: owner(a), ownerB: owner(b), importOwner: owner(importer),
      staleA: { ...owner(a), pinVerifiedAt: null },
      workerA: { ...owner(a), userId: a.userIds.worker },
      cashManagerA: { ...owner(a), userId: a.userIds.rh },
      cashViewerA: { ...owner(a), userId: a.userIds.office },
    }),
  });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

async function op(name: string, who: string, body: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(who), payload: body });
  return { status: res.statusCode, body: res.json() as { code?: string; data?: unknown } };
}

it('refuses unauthenticated, stale PIN and non-cash sessions before creating a company key', async () => {
  const input = newAccount('Refus fictif');
  const refused = (status: number, code: string) => ({ status, body: { code } });
  expect(await op('bank_accounts.add', 'unknown', input)).toEqual(refused(401, 'no_session'));
  expect(await op('bank_accounts.add', 'staleA', input)).toEqual(refused(401, 'pin_required'));
  expect(await op('bank_accounts.add', 'workerA', input)).toEqual(refused(403, 'forbidden_role'));
  expect(await op('bank_accounts.add', 'ownerA', { ...input, rib: 'Fictif 123' })).toEqual(refused(400, 'invalid_input'));
  for (const bad of ['1234', 'RIB FICTIF É 🧪 11.11 67-89', '007780000123456789012345', '00778000012345678901239', '0077800001234567890123960']) {
    expect(await op('bank_accounts.add', 'ownerA', { ...input, rib: bad })).toEqual(refused(400, 'invalid_input'));
    expect(await op('bank_accounts.edit', 'ownerA', { ...input, accountId: randomUUID(), rib: bad })).toEqual(refused(400, 'invalid_input'));
  }
  expect(await op('bank_accounts.add', 'ownerA', { ...input, rib: 'Fictif 1234 \uD800' })).toEqual(refused(400, 'invalid_input'));
  expect(await op('bank_accounts.add', 'ownerA', { ...input, label: 'Fictif \uD800' })).toEqual(refused(400, 'invalid_input'));
  expect(await op('bank_accounts.add', 'ownerA', { ...input, bankName: 'Fictif \uDC00' })).toEqual(refused(400, 'invalid_input'));
  expect(await op('bank_accounts.edit', 'staleA', { ...input, accountId: randomUUID() })).toEqual(refused(401, 'pin_required'));
  // PIN reduction 2026-12-04: deactivating / choosing the default asks no PIN (nothing leaves; reactivating needs edit, PIN):
  // a stale PIN reaches the op (an unknown account -> not_found).
  for (const name of ['deactivate', 'set_default']) {
    expect(await op(`bank_accounts.${name}`, 'staleA', { clientEventId: randomUUID(), accountId: randomUUID() }))
      .toEqual(refused(404, 'not_found'));
  }
  expect(await op('bank_accounts.list', 'workerA')).toEqual(refused(403, 'forbidden_role'));
  expect(await op('bank_accounts.list', 'cashViewerA')).toEqual(refused(403, 'forbidden_role'));
  expect(await op('bank_accounts.key', 'ownerA')).toEqual(refused(404, 'unknown_op'));
  expect(await t.asAdmin((q) => q('SELECT id FROM public.company_file_keys'))).toEqual([]);
});

it('encrypts and replays by content, isolates companies, and exposes only the last four digits', async () => {
  const [permissions] = await t.asUser({ companyId: a.companyId, userId: a.userIds.rh }, (q) =>
    q("SELECT app.has_permission('cash.manage') AS cash, app.has_permission('drive.upload') AS drive"));
  expect(permissions).toEqual({ cash: true, drive: false });
  const input = newAccount('Compte API fictif');
  const added = await op('bank_accounts.add', 'cashManagerA', input);
  expect(added.status).toBe(200);
  const id = (added.body.data as { id: string }).id;
  expect(added).toEqual({ status: 200, body: { data: { id } } });
  expect(await op('bank_accounts.add', 'ownerA', input)).toEqual(added);
  expect(await op('bank_accounts.add', 'ownerA', { ...input, rib: replacement })).toEqual({
    status: 400, body: { code: 'invalid_event' },
  });
  const edit = { ...input, clientEventId: randomUUID(), accountId: id, rib: replacement };
  expect(await op('bank_accounts.edit', 'ownerB', edit)).toEqual({ status: 404, body: { code: 'not_found' } });
  expect(await op('bank_accounts.edit', 'ownerA', edit)).toEqual(added);
  expect(await op('bank_accounts.edit', 'ownerA', edit)).toEqual(added);
  expect(await op('bank_accounts.list', 'ownerB')).toEqual({ status: 200, body: { data: [] } });
  expect(await op('bank_accounts.list', 'staleA')).toEqual({ status: 200, body: { data: [
    { id, label: input.label, bankName: input.bankName, ribLast4: '6789', isDefault: false, active: true },
  ] } });

  const [stored] = await t.asAdmin((q) => q<{ enc: string; key_id: string; wrapped_key: string }>(`
    SELECT encode(a.rib_enc, 'base64') AS enc, k.id::text AS key_id, k.wrapped_key
      FROM public.bank_accounts a
      JOIN public.company_file_keys k ON (k.company_id, k.id) = (a.company_id, a.rib_key_id)
     WHERE a.id = $1
  `, [id]));
  const bytes = Buffer.from(stored!.enc, 'base64');
  expect(bytes.includes(Buffer.from(replacement))).toBe(false);
  const dataKey = unwrapKey(master, a.companyId, stored!.key_id, stored!.wrapped_key);
  const source = (async function* () { yield bytes; })();
  const parts: Buffer[] = [];
  for await (const part of decryptStream(source, dataKey, ['mosaid-bank-rib-v1', a.companyId, id].join(':'))) parts.push(part);
  expect(Buffer.concat(parts).toString('utf8')).toBe(replacement);

  const audit = await t.asUser({ companyId: a.companyId, userId: a.userIds.owner }, (q) =>
    q<{ action: string; old_row: unknown; new_row: unknown; user_id: string; device_id: string }>(
      "SELECT action, old_row, new_row, user_id::text, device_id::text FROM public.audit_log WHERE table_name = 'bank_accounts' AND row_id = $1 ORDER BY id", [id],
    ),
  );
  expect(audit.map((row) => row.action)).toEqual(['insert', 'update']);
  const safe = { id, label: input.label, bank_name: input.bankName, rib_last4: '6789', is_default: false, active: true };
  expect(audit[0]).toEqual({ action: 'insert', old_row: null, new_row: safe, user_id: a.userIds.rh, device_id: a.deviceId });
  expect(audit[1]).toEqual({ action: 'update', old_row: safe, new_row: safe, user_id: a.userIds.owner, device_id: a.deviceId });
  const reported = JSON.stringify(audit) + log.join('');
  for (const privateValue of [rib, replacement, stored!.enc, stored!.key_id, stored!.wrapped_key]) {
    expect(reported).not.toContain(privateValue);
  }
});

const bankState = (companyId: string) => t.asAdmin((q) => q(`
  SELECT (SELECT count(*)::text FROM public.bank_accounts WHERE company_id = $1) AS accounts,
         (SELECT count(*)::text FROM public.company_file_keys WHERE company_id = $1) AS keys,
         (SELECT count(*)::text FROM public.client_events WHERE company_id = $1 AND kind LIKE 'bank_account%') AS events,
         (SELECT count(*)::text FROM public.audit_log WHERE company_id = $1 AND table_name = 'bank_accounts') AS audit
`, [companyId]));

it('refuses every bank write in a committing batch before validating inputs or preparing keys', async () => {
  const added = await op('bank_accounts.add', 'ownerB', newAccount('Compte de lot fictif'));
  expect(added.status).toBe(200);
  const { id: accountId } = added.body.data as { id: string };
  const session = { companyId: b.companyId, userId: b.userIds.owner, deviceId: b.deviceId, pinVerifiedAt: now };
  const deps = { pool, now: () => now, filesMasterKey: master, sessions: fakeSessions({ freshB: session }) };
  const batch = { name: 'test.bank_batch', shop: false, stepUp: false };
  const statusInput = () => ({ accountId, clientEventId: randomUUID() });
  const requests = [
    ['bank_accounts.add', newAccount('Ajout fictif')],
    ['bank_accounts.edit', { ...newAccount('Édition fictive'), accountId }],
    ['bank_accounts.set_default', statusInput()],
    ['bank_accounts.deactivate', statusInput()],
  ] as const;
  const steps = requests.map(([name, payload]) => {
    const base = REGISTRY.get(name)!;
    const prepare = base.prepare ? vi.fn(base.prepare) : undefined;
    return { entry: prepare ? { ...base, prepare } : base, payload, prepare };
  });
  const list = REGISTRY.get('bank_accounts.list')!;
  const before = await bankState(b.companyId);
  const beforeList = (await op('bank_accounts.list', 'ownerB')).body.data;
  const { refused, read } = await runBatch(deps, 'freshB', batch, {}, async (tx) => {
    const refused = [];
    for (const { entry, payload } of steps) {
      refused.push(await tx.attempt(() => tx.run(entry, payload)));
      refused.push(await tx.attempt(() => tx.run(entry, null)));
    }
    return { refused, read: await tx.run(list, {}) };
  }, { commit: true, allowEntry: (entry) => entry === list || steps.some((step) => step.entry === entry) });

  expect(refused).toEqual(Array.from({ length: 8 }, () => ({ ok: false, status: 409, code: 'bank_write_online_only' })));
  for (const { prepare } of steps) {
    if (prepare) expect(prepare).not.toHaveBeenCalled();
  }
  expect(read).toEqual(beforeList);
  expect(await bankState(b.companyId)).toEqual(before);

  expect(await op('bank_accounts.set_default', 'ownerB', statusInput())).toEqual({ status: 200, body: { data: { id: accountId } } });
  expect(await op('bank_accounts.deactivate', 'ownerB', statusInput())).toEqual({ status: 200, body: { data: { id: accountId } } });
});

it('refuses bank operations reaching the real HTTP import check and leaves no bank state', async () => {
  const payload = Buffer.from('Nom;ICE\nImport fictif;\n');
  const headers = { ...bearer('importOwner'), 'content-type': 'text/csv' };
  const unsupported = await app.inject({
    method: 'POST', url: `/v1/imports?id=${randomUUID()}&target=bank_accounts&name=f.csv`, headers, payload,
  });
  expect({ status: unsupported.statusCode, body: unsupported.json() }).toEqual({ status: 404, body: { code: 'not_found' } });

  const id = randomUUID();
  const up = await app.inject({
    method: 'POST', url: `/v1/imports?id=${id}&target=bank_probe&name=f.csv`, headers, payload,
  });
  expect(up.statusCode, up.body).toBe(200);
  const mapping = await op('imports.set_mapping', 'importOwner', { jobId: id, mapping: { name: 0 }, options: {} });
  expect(mapping.status).toBe(200);
  const before = await bankState(importer.companyId);
  const check = await app.inject({
    method: 'POST', url: `/v1/imports/${id}/check`, headers: bearer('importOwner'), payload: { fromRow: 0 },
  });
  expect({ status: check.statusCode, body: check.json() }).toEqual({ status: 409, body: { code: 'bank_write_online_only' } });
  expect(await bankState(importer.companyId)).toEqual(before);
});
