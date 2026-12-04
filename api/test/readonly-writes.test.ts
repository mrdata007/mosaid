// #142 / #143: a read-only role (comptable_lecture) writes nothing; roles that legitimately write still do.
//   - finance_alerts.decide / mute / letters.mark_shared: forbidden_role (403), also for an empty probe body (B2)
//   - a self-actor cannot mark his own alert "vu" (self_decision); a disabled agent refuses writes
//   - POST /v1/files kind document / catalog / material: forbidden_role for comptable_lecture, 200 for writers
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { parseMasterKey } from '../src/files/crypto.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let A: SeededCompany;
let supplier: string;
const sessionsMap = new Map<string, Session>();
const tokens = new Map<string, string>();
const sessions: SessionResolver = async (_c, token) => sessionsMap.get(token) ?? null;

const tok = (role: Role): string => {
  let token = tokens.get(role);
  if (!token) {
    token = randomBytes(32).toString('base64url');
    tokens.set(role, token);
    sessionsMap.set(token, { userId: A.userIds[role], companyId: A.companyId, deviceId: A.deviceId, pinVerifiedAt: new Date(), isShop: false });
  }
  return token;
};

const op = async (name: string, role: Role, payload: unknown = {}) => {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(tok(role)), payload: payload as Record<string, unknown> });
  return { status: res.statusCode, code: (res.json() as { code?: string }).code };
};

// A 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const upload = async (role: Role, kind: string) => {
  const res = await app.inject({
    method: 'POST',
    url: `/v1/files?id=${randomUUID()}&kind=${kind}`,
    headers: { ...bearer(tok(role)), 'content-type': 'application/octet-stream' },
    payload: PNG,
  });
  return { status: res.statusCode, code: (res.json() as { code?: string }).code };
};

async function newAlert(actors: string[] = []): Promise<string> {
  const id = randomUUID();
  await t.asAdmin((q) =>
    q(
      `INSERT INTO public.finance_alerts (id, company_id, rule, dedupe_key, facts_hash, subject_type, subject_actors, facts, severity, first_detected_day, detected_day)
       VALUES ($1, $2, 'A1_sale', $3, $4, 'invoice', $5::uuid[], '{}'::jsonb, 'info', current_date, current_date)`,
      [id, A.companyId, `k-${id}`, createHash('sha256').update(id).digest('hex'), actors],
    ),
  );
  return id;
}
const status = async (id: string) => (await t.asAdmin((q) => q<{ status: string }>('SELECT status FROM public.finance_alerts WHERE id = $1', [id])))[0]!.status;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier Lecture Seule');
  ({ supplier } = await seedPartners(t, A));
  await t.asAdmin(async (q) => {
    await q(`INSERT INTO app.test_companies (company_id, origin) VALUES ($1, 'seed')`, [A.companyId]);
    await q(`SELECT app.admin_set_finance_rollout($1, true, false, 'readonly writes test')`, [A.companyId]);
  });
  await t.asUser({ userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId }, (q) =>
    q(`SELECT app.set_company_finance_agent(true, '2026-11-27', 'test', false)`),
  );
  pool = poolFor(t, 4);
  app = buildServer({
    db: pool,
    config: testConfig({
      financeAgent: 'test',
      filesDir: mkdtempSync(join(tmpdir(), 'erp-ro-writes-')),
      filesMasterKey: parseMasterKey(randomBytes(32).toString('base64'), 't1')!,
    }),
    sessions: mirrorSessions(sessions),
  });
  await app.ready();
}, 600_000);

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('#142 finance alert writes', () => {
  it('comptable_lecture is refused 403 forbidden_role on decide, mute, mark_shared (valid body and empty probe)', async () => {
    const alert = await newAlert();
    const valid = [
      ['finance_alerts.decide', { clientEventId: randomUUID(), alertId: alert, status: 'vu' }],
      ['finance_alerts.mute', { clientEventId: randomUUID(), rule: 'A2_bill', supplierId: supplier, reason: 'Normal' }],
      ['finance_letters.mark_shared', { letterId: randomUUID(), channel: 'copy' }],
    ] as const;
    for (const [name, body] of valid) {
      expect(await op(name, 'comptable_lecture', body), name).toEqual({ status: 403, code: 'forbidden_role' });
      expect(await op(name, 'comptable_lecture', {}), `${name} {}`).toEqual({ status: 403, code: 'forbidden_role' });
    }
    expect(await status(alert)).toBe('nouveau');
  });

  it('comptable_lecture is refused at the database too (vu on an alert it can see)', async () => {
    const alert = await newAlert();
    await expect(
      t.asUser({ userId: A.userIds.comptable_lecture, companyId: A.companyId, deviceId: A.deviceId }, (q) =>
        q(`SELECT app.finance_alert_decide_once($1, $2, 'vu', NULL, 'test')`, [randomUUID(), alert]),
      ),
    ).rejects.toThrow('forbidden_role');
    expect(await status(alert)).toBe('nouveau');
  });

  it('a self-actor with the manage right cannot mark his own alert vu (self_decision); another ventes user can', async () => {
    const own = await newAlert([A.userIds.ventes]);
    const refused = await op('finance_alerts.decide', 'ventes', { clientEventId: randomUUID(), alertId: own, status: 'vu' });
    expect(refused.code).toBe('self_decision');
    expect(await status(own)).toBe('nouveau');
    const other = await newAlert([A.userIds.owner]);
    expect((await op('finance_alerts.decide', 'ventes', { clientEventId: randomUUID(), alertId: other, status: 'vu' })).status).toBe(200);
    expect(await status(other)).toBe('vu');
  });

  it('legit writers still work: owner decides and mutes', async () => {
    const alert = await newAlert();
    expect((await op('finance_alerts.decide', 'owner', { clientEventId: randomUUID(), alertId: alert, status: 'normal' })).status).toBe(200);
    expect(await status(alert)).toBe('normal');
    expect((await op('finance_alerts.mute', 'owner', { clientEventId: randomUUID(), rule: 'A2_bill', supplierId: supplier, reason: 'Fournisseur habituel' })).status).toBe(200);
  });

  it('a disabled agent refuses decide and mute with finance_agent_off', async () => {
    const alert = await newAlert();
    expect((await op('company.disable_finance_agent', 'owner')).status).toBe(200);
    expect((await op('finance_alerts.decide', 'owner', { clientEventId: randomUUID(), alertId: alert, status: 'normal' })).code).toBe('finance_agent_off');
    expect((await op('finance_alerts.mute', 'owner', { clientEventId: randomUUID(), rule: 'A2_bill', supplierId: supplier, reason: 'Autre' })).code).toBe(
      'finance_agent_off',
    );
    expect(await status(alert)).toBe('nouveau');
  });
});

describe('#142 agent off: unmute and mark_shared', () => {
  it('owner unmute and mark_shared are refused finance_agent_off while the agent is off; non-owner mark_shared is forbidden_role', async () => {
    // the previous describe left the agent disabled
    expect((await op('finance_alerts.unmute', 'owner', { clientEventId: randomUUID(), muteId: randomUUID() })).code).toBe('finance_agent_off');
    expect((await op('finance_letters.mark_shared', 'owner', { letterId: randomUUID(), channel: 'copy' })).code).toBe('finance_agent_off');
    expect((await op('finance_letters.mark_shared', 'finance', { letterId: randomUUID(), channel: 'copy' })).code).toBe('forbidden_role');
  });
});

describe('#143 file uploads', () => {
  it('comptable_lecture cannot upload document, catalog or material (403 forbidden_role), no row is written', async () => {
    for (const kind of ['document', 'catalog', 'material']) {
      expect(await upload('comptable_lecture', kind), kind).toEqual({ status: 403, code: 'forbidden_role' });
    }
    const n = await t.asAdmin((q) => q<{ n: string }>('SELECT count(*)::text AS n FROM public.files WHERE created_by = $1', [A.userIds.comptable_lecture]));
    expect(n[0]!.n).toBe('0');
  });

  it('writers keep uploading: owner, finance, ventes, checker, worker', async () => {
    for (const role of ['owner', 'finance', 'ventes', 'checker', 'worker'] as const) {
      expect((await upload(role, 'document')).status, role).toBe(200);
    }
    expect((await upload('owner', 'catalog')).status).toBe(200);
    expect((await upload('owner', 'material')).status).toBe(200);
  });
});
