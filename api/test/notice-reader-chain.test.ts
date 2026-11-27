// Tender agent V1, the whole server chain on a test company with a FAKE model (spec §11 "e2e"; CI never calls a real
// model): notices imported as the importer would -> the shared reader (erp_notice_reader login, fake model) tags one
// notice whose object holds none of the company's words -> marches_reco.list (HTTP, as the person) shows it lifted
// (support ia_metier, aiRead.ia, capped at "à étudier", the "Lu par l'IA" filter keeps it) -> notice_ai.get shows the
// source span -> notice_ai.report records a reason code. With the switch off: no aiRead key, no lift, report 404.
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../../db/src/db.js';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { loadNoticeTags } from '../../knowledge/src/notice-tags.js';
import type { ModelClient } from '../src/ai/client.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { dbReaderStore } from '../src/notice-reader/store.js';
import { runNoticeReader } from '../src/notice-reader/worker.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig } from './helpers.js';

const tags = loadNoticeTags(fileURLToPath(new URL('../../knowledge/', import.meta.url)));
let t: TestDb;
let A: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
const ID: Record<string, string> = {};
const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const owner = () => {
  const k = `${A.companyId}.owner`;
  contexts.set(k, { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId, isShop: false });
  return k;
};
async function op<T>(name: string, payload: object = {}): Promise<{ status: number; data: T; code?: string }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(owner()), payload });
  const b = res.json() as { data: T; code?: string };
  return { status: res.statusCode, data: b.data, code: b.code };
}
function readerDb(db: Db): Db {
  return {
    exec: (sql) => db.exec(sql),
    async query<T>(sql: string, params?: unknown[]) {
      await db.exec('BEGIN');
      try {
        await db.query('SET LOCAL ROLE erp_notice_reader');
        const r = await db.query<T>(sql, params);
        await db.exec('COMMIT');
        return r;
      } catch (e) {
        await db.exec('ROLLBACK');
        throw e;
      }
    },
    close: async () => {},
  };
}
const fake: ModelClient = {
  async complete(req) {
    const items = req.instruction.includes('Réhabilitation du siège')
      ? [{ code: 'gros_oeuvre', lot: null, field: 'object', quote: 'Réhabilitation du siège de la province' }]
      : [];
    return { text: JSON.stringify({ consigne: false, items }), stopReason: 'end_turn', model: 'claude-haiku-5-5', usage: { inputTokens: 2000, outputTokens: 100, cacheWriteTokens: 0, cacheReadTokens: 0 } };
  },
};

type Row = { id: string; reco: { tier: string | null; aiRead?: { status: string; ia: boolean }; topReasons: { code: string; data: { support?: string | null } }[] } };

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'BTP Souss Bâtiment (test construction)');
  await t.db.query('INSERT INTO app.test_companies (company_id) VALUES ($1)', [A.companyId]);
  await t.db.exec(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_notice_reader') THEN CREATE ROLE erp_notice_reader LOGIN; END IF; END $$`);
  await t.db.query('GRANT app_notice_reader TO erp_notice_reader');
  pool = poolFor(t);
  app = buildServer({ config: testConfig(), db: pool, sessions });
  const d = (await t.db.query<{ d: string }>(`SELECT to_char(app._casablanca_day(now()) + 20, 'YYYY-MM-DD') AS d`))[0]!.d;
  await t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_notice_importer');
    const run = (await q<{ id: string }>('SELECT app.notice_import_begin()::text AS id'))[0]!.id;
    const base = { org: 'tiznit', procedure: 'aoo', nature: 'travaux', buyer_name: 'Province de Tiznit', place: 'Tiznit', estimate_centimes: 140_400_000, caution_centimes: 2_000_000, submission_deadline_local: `${d}T10:00` };
    await q('SELECT app.notice_import_publish($1, $2::jsonb)', [
      run,
      JSON.stringify([
        { ...base, ref: '8001', reference: '1/2026/PT', object: 'Réhabilitation du siège de la province de Tiznit' },
        { ...base, ref: '8002', reference: '2/2026/PT', object: 'Travaux de construction du centre de santé' },
      ]),
    ]);
    await q('SELECT app.notice_import_end($1, 2, 0, 0, NULL)', [run]);
  });
  for (const r of await t.db.query<{ id: string; reference: string }>('SELECT id::text AS id, reference FROM tender_notices')) ID[r.reference] = r.id;
  const profile = {
    natures: ['travaux'], estimateMinCentimes: null, estimateMaxCentimes: null, cautionCeilingCentimes: null, minDays: 5, maxSameWeek: 2,
    weights: { mots: 1, qualification: 1, zone: 1, taille: 1, charge: 1, caution: 1, papiers: 1, historique: 1, retours: 1 },
    terms: [{ kind: 'domaine', label: 'Bâtiment', words: ['construction'], regionCode: null }, { kind: 'zone', label: 'Souss', words: ['Tiznit'], regionCode: null }],
    trades: ['gros_oeuvre'], expectedRev: 0,
  };
  expect((await op('marches_reco.profile_save', profile)).status).toBe(200);
  // the reader: switch on (admin), one run with the fake model
  await t.db.query(`SELECT app.admin_set_notice_reader(true, 'claude-haiku-5-5', 'tags@${tags.version}', false)`);
  const s = await runNoticeReader({ store: dbReaderStore(readerDb(t.db)), client: fake, tags, log: () => {}, alert: () => {}, limit: 400, nodeTz: () => true });
  expect(s.byStatus.lu).toBe(2);
}, 240_000);
afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('switch marches_veille OFF (default)', () => {
  it('the list has no aiRead key and no lift; notice_ai.get is null; a report is refused', async () => {
    const list = await op<{ rows: Row[] }>('marches_reco.list', { scope: 'pour_vous' });
    expect(JSON.stringify(list.data)).not.toMatch(/aiRead|ia_metier|aiTrades/);
    expect((await op<{ reading: unknown }>('notice_ai.get', { noticeId: ID['1/2026/PT'] })).data).toEqual({ reading: null });
    expect((await op('notice_ai.report', { noticeId: ID['1/2026/PT'], itemKey: 'trade:gros_oeuvre:-', reason: 'mauvais_metier' })).status).toBe(404);
  });
});

describe('switch ON for the test company', () => {
  beforeAll(async () => {
    await t.db.query(`SELECT app.set_ai_doc_switch($1, 'marches_veille', true, 'claude-haiku-5-5', 'tags@${tags.version}')`, [A.companyId]);
  });

  it('Recommandés: the notice without any of the words is lifted by the AI trade (IA), capped at "à étudier"; the filter keeps it', async () => {
    const get = await op<{ reco: { tier: string | null; reasons: { code: string; data: { support?: string | null; aiTrades?: unknown } }[] } }>('marches_reco.get', { noticeId: ID['1/2026/PT'] });
    const mots = get.data.reco.reasons.find((r) => r.code === 'mots')!;
    expect(mots.data.support).toBe('ia_metier');
    expect(mots.data.aiTrades).toEqual([{ code: 'gros_oeuvre', lotNo: null }]);
    expect(get.data.reco.tier).not.toBe('tres_bon');
    const all = await op<{ rows: Row[] }>('marches_reco.list', { scope: 'pour_vous' });
    const lifted = all.data.rows.find((r) => r.id === ID['1/2026/PT']);
    expect(lifted).toBeDefined();
    expect(lifted!.reco.aiRead).toEqual({ status: 'lu', readAtLocal: expect.any(String), ia: true });
    for (const r of all.data.rows) expect(r.reco.aiRead).toBeDefined();
    const ai = await op<{ rows: Row[] }>('marches_reco.list', { scope: 'pour_vous', aiOnly: true });
    expect(ai.data.rows.every((r) => r.reco.aiRead?.status === 'lu')).toBe(true);
  });

  it('notice_ai.get: the source span; report with a reason code (last reason wins); an unknown item -> 400', async () => {
    const g = await op<{ reading: { status: string; items: { key: string; span: string }[] } }>('notice_ai.get', { noticeId: ID['1/2026/PT'] });
    expect(g.data.reading.items).toEqual([expect.objectContaining({ key: 'trade:gros_oeuvre:-', span: 'Réhabilitation du siège de la province' })]);
    expect((await op('notice_ai.report', { noticeId: ID['1/2026/PT'], itemKey: 'trade:gros_oeuvre:-', reason: 'mauvais_metier' })).status).toBe(200);
    expect((await op('notice_ai.report', { noticeId: ID['1/2026/PT'], itemKey: 'trade:voirie:-', reason: 'autre' })).status).toBe(400);
    const again = await op<{ reading: { myReports: unknown[] } }>('notice_ai.get', { noticeId: ID['1/2026/PT'] });
    expect(again.data.reading.myReports).toEqual([{ key: 'trade:gros_oeuvre:-', reason: 'mauvais_metier' }]);
    const rows = await t.db.query('SELECT reason, item_key FROM tender_notice_ai_reports');
    expect(rows).toEqual([{ reason: 'mauvais_metier', item_key: 'trade:gros_oeuvre:-' }]);
  });
});
