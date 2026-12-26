// Marchés recommendations through the API (0180 + 0182, slice R1, revision "like LinkedIn jobs"): rights
// (no tenders.view -> 403 on every op; shop phone 403; the Checker reads, every tenders.manage write 403
// forbidden_role, its own visit cursor and saved searches allowed), the company wall through every op
// (B never sees A's profile, words or marks; same notice, own score), the PERSONAL wall of saved searches
// (another person of the same company and another company get 404 / nothing), no cost / margin key in
// any output, profile_save replay and 409 stale, mark twice = one row, the pack switch (every
// marches_reco.* op of the registry -> 403 pack_off; on again -> data back), a read-only company reads
// and cannot write. Invented notices and companies only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { isRead } from './read-ops.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let N1 = '';
let N2 = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: c.isShop ? null : new Date() } : null;
};
const tok = (c: SeededCompany, role: Role, isShop = false) => {
  const k = `${c.companyId}.${role}.${isShop}`;
  contexts.set(k, { userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId, isShop });
  return k;
};
type Body = { data?: unknown; code?: string };
async function op(name: string, token: string, payload: object = {}): Promise<{ status: number; body: Body }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Body };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const admin = <R>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R & Record<string, unknown>>(sql, params));

const W1 = { mots: 1, qualification: 1, zone: 1, taille: 1, charge: 1, caution: 1, papiers: 1, historique: 1, retours: 1 };
const PROFILE_A = {
  natures: ['travaux'],
  estimateMinCentimes: 50_000_000,
  estimateMaxCentimes: 300_000_000,
  cautionCeilingCentimes: 10_000_000,
  minDays: 5,
  maxSameWeek: 2,
  weights: W1,
  terms: [
    { kind: 'domaine', label: 'Voirie', words: ['voirie', 'trottoir'], regionCode: null },
    { kind: 'zone', label: 'Rabat-Salé', words: ['Salé'], regionCode: 'rabat_sale_kenitra' },
  ],
};
const PROFILE_B = { ...PROFILE_A, estimateMinCentimes: null, estimateMaxCentimes: null, terms: [{ kind: 'domaine', label: 'Bâtiment', words: ['école'], regionCode: null }] };

/** A saved search of that person, made directly in the database (bodies of alert_delete / alert_open). */
const alertOf = async (co: SeededCompany, role: Role) =>
  (
    await t.asUser({ userId: co.userIds[role], companyId: co.companyId }, (q) =>
      q<{ id: string }>(`SELECT app.reco_alert_save_once(gen_random_uuid(), NULL, $1::jsonb, NULL)::text AS id`, [
        JSON.stringify({ label: `Probe ${randomUUID().slice(0, 6)}`, natures: ['travaux'] }),
      ]),
    )
  )[0]!.id;
/** A valid body for every marches_reco op, for that person (the profile save brings new words at the current rev). */
const RECO_OPS = [...REGISTRY.keys()].filter((n) => n.startsWith('marches_reco.')).sort();
const MANAGE_WRITES = [
  'marches_reco.history_delete',
  'marches_reco.history_import',
  'marches_reco.history_save',
  'marches_reco.mark',
  'marches_reco.profile_save',
  'marches_reco.unmark',
];
const HISTORY = { decidedOn: '2026-01-10', nature: 'travaux', buyerName: 'Commune de Salé', object: 'Aménagement de la voirie', result: 'perdu' };
async function bodyFor(name: string, co: SeededCompany = A, role: Role = 'owner'): Promise<object> {
  switch (name) {
    case 'marches_reco.profile_save': {
      const rev = (await admin<{ r: number }>('SELECT coalesce((SELECT rev FROM tender_reco_profiles WHERE company_id = $1), 0) AS r', [co.companyId]))[0]!.r;
      return { ...PROFILE_A, terms: [{ kind: 'domaine', label: `Probe ${randomUUID().slice(0, 6)}`, words: ['voirie'], regionCode: null }], expectedRev: rev };
    }
    case 'marches_reco.list':
      return { scope: 'pour_vous' };
    case 'marches_reco.get':
    case 'marches_reco.unmark':
    case 'marches_reco.similar':
      return { noticeId: N2 };
    case 'marches_reco.mark':
      return { noticeId: N2, mark: 'masque', reason: 'trop_loin' };
    case 'marches_reco.alert_save':
      return { clientEventId: randomUUID(), fields: { label: `Probe ${randomUUID().slice(0, 6)}`, words: ['voirie'] } };
    case 'marches_reco.history_list':
      return { filters: ['perdu'], groupBy: 'nature' };
    case 'marches_reco.history_save':
      return { clientEventId: randomUUID(), fields: HISTORY };
    case 'marches_reco.history_import':
      return { clientEventId: randomUUID(), rows: [HISTORY, HISTORY] };
    case 'marches_reco.history_delete':
      return {
        entryId: (await canView(co, role))
          ? (await t.asUser({ userId: co.userIds.owner, companyId: co.companyId }, (q) =>
              q<{ id: string }>(`SELECT app.tender_history_save_once(gen_random_uuid(), NULL, $1::jsonb)::text AS id`, [
                JSON.stringify({ decided_on: '2026-01-10', nature: 'travaux', buyer_name: 'Probe', object: 'Probe', result: 'perdu' }),
              ]),
            ))[0]!.id
          : randomUUID(),
      };
    case 'marches_reco.alert_delete':
    case 'marches_reco.alert_open':
      // a person without tenders.view cannot make one: any id (the right is checked first)
      return { alertId: (await canView(co, role)) ? await alertOf(co, role) : randomUUID() };
    default:
      return {};
  }
}
const canView = async (co: SeededCompany, role: Role) =>
  (await t.asUser({ userId: co.userIds[role], companyId: co.companyId }, (q) => q<{ v: boolean }>(`SELECT app.has_permission('tenders.view') AS v`)))[0]!.v;
const markRows = async (co: SeededCompany) => (await admin<{ n: number }>('SELECT count(*)::int AS n FROM tender_notice_marks WHERE company_id = $1', [co.companyId]))[0]!.n;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'BTP A');
  B = await seedCompany(t, 'BTP B');
  pool = poolFor(t);
  app = buildServer({ config: testConfig(), db: pool, sessions: mirrorSessions(sessions) });
  const d = (await admin<{ d: string }>(`SELECT to_char(app._casablanca_day(now()) + 20, 'YYYY-MM-DD') AS d`))[0]!.d;
  await t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_notice_importer');
    const run = (await q<{ id: string }>('SELECT app.notice_import_begin()::text AS id'))[0]!.id;
    const base = { org: 'cmsale', procedure: 'aoo', nature: 'travaux', buyer_name: 'Commune de Salé', place: 'Salé', estimate_centimes: 140_400_000, caution_centimes: 2_000_000 };
    await q('SELECT app.notice_import_publish($1, $2::jsonb)', [
      run,
      JSON.stringify([
        { ...base, ref: '7001', reference: '1/2026', object: 'Aménagement de la voirie à Salé', submission_deadline_local: `${d}T10:00` },
        { ...base, ref: '7002', reference: '2/2026', object: "Construction d'une école à Salé", submission_deadline_local: `${d}T11:00` },
      ]),
    ]);
    await q('SELECT app.notice_import_end($1, 2, 0, 0, NULL)', [run]);
  });
  N1 = (await admin<{ id: string }>(`SELECT id::text AS id FROM tender_notices WHERE portal_ref = '7001'`))[0]!.id;
  N2 = (await admin<{ id: string }>(`SELECT id::text AS id FROM tender_notices WHERE portal_ref = '7002'`))[0]!.id;
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('marches_reco: the op list', () => {
  it('the R1 + R3 ops and the 1626 reads are registered; reads listed as reads', () => {
    expect(RECO_OPS).toEqual([
      'marches_reco.alert_delete',
      'marches_reco.alert_open',
      'marches_reco.alert_save',
      'marches_reco.alerts_list',
      'marches_reco.capacity',
      'marches_reco.contracts',
      'marches_reco.digest',
      'marches_reco.get',
      'marches_reco.history_delete',
      'marches_reco.history_import',
      'marches_reco.history_list',
      'marches_reco.history_save',
      'marches_reco.list',
      'marches_reco.mark',
      'marches_reco.market',
      'marches_reco.overview',
      'marches_reco.paper_alerts',
      'marches_reco.patterns',
      'marches_reco.price_position',
      'marches_reco.profile_get',
      'marches_reco.profile_save',
      'marches_reco.seen',
      'marches_reco.similar',
      'marches_reco.unmark',
    ]);
    expect(RECO_OPS.filter((n) => !isRead(n))).toEqual([
      'marches_reco.alert_delete',
      'marches_reco.alert_open',
      'marches_reco.alert_save',
      'marches_reco.history_delete',
      'marches_reco.history_import',
      'marches_reco.history_save',
      'marches_reco.mark',
      'marches_reco.profile_save',
      'marches_reco.seen',
      'marches_reco.unmark',
    ]);
  });
});

describe('marches_reco: profile, replay, stale, marks', () => {
  it('cold start: no profile, set-up card data (completeness, next step); list empty with hasProfile false', async () => {
    const p = await data<{ profile: unknown; terms: unknown[]; complete: boolean; canManage: boolean; completenessPct: number; nextStep: string | null }>(
      'marches_reco.profile_get',
      tok(A, 'ventes'),
    );
    expect(p).toMatchObject({ profile: null, terms: [], complete: false, canManage: true, completenessPct: 0, nextStep: 'natures' });
    expect(await data('marches_reco.list', tok(A, 'ventes'), { scope: 'semaine' })).toEqual({ rows: [], total: 0, hasProfile: false });
    const g = await data<{ reco: { status: string; score: null }; hasProfile: boolean }>('marches_reco.get', tok(A, 'ventes'), { noticeId: N1 });
    expect([g.reco.status, g.reco.score, g.hasProfile]).toEqual(['profil_incomplet', null, false]);
  });

  it('profile_save: rev 1; the same content again (old expectedRev) -> rev 1; other content with the old rev -> 409 stale', async () => {
    const v = tok(A, 'ventes');
    expect(await data('marches_reco.profile_save', v, { ...PROFILE_A, expectedRev: 0 })).toEqual({ rev: 1 });
    expect(await data('marches_reco.profile_save', v, { ...PROFILE_A, expectedRev: 0 })).toEqual({ rev: 1 });
    expect(await op('marches_reco.profile_save', v, { ...PROFILE_A, minDays: 7, expectedRev: 0 })).toEqual({ status: 409, body: { code: 'stale' } });
    expect(await op('marches_reco.profile_save', v, { ...PROFILE_A, estimateMinCentimes: 400_000_000, expectedRev: 1 })).toEqual({ status: 400, body: { code: 'invalid_event' } });
    const p = await data<{ profile: { rev: number; minDays: number }; terms: { label: string; regionCode: string | null }[]; completenessPct: number; nextStep: string }>(
      'marches_reco.profile_get',
      v,
    );
    expect([p.profile.rev, p.profile.minDays, p.terms.map((x) => [x.label, x.regionCode])]).toEqual([1, 5, [['Voirie', null], ['Rabat-Salé', 'rabat_sale_kenitra']]]);
    // natures 20 + size 20 + domaines 20 + zones 15 + caution 10 = 85; certificates next
    expect([p.completenessPct, p.nextStep]).toEqual([85, 'qualifications']);
  });

  it('list, get, similar, seen: ranked notices with reasons and counts; mark twice = one row; a reason only with masque; unknown notice 404', async () => {
    const v = tok(A, 'ventes');
    expect(await data('marches_reco.seen', v)).toEqual({ previousVisitLocal: null });
    const page = await data<{
      rows: { id: string; reco: { status: string; score: number; topReasons: unknown[]; setAside: unknown[]; matchCount: number; criteriaCount: number; isNew: boolean } }[];
      total: number;
      hasProfile: boolean;
    }>('marches_reco.list', v, { scope: 'pour_vous', sort: 'pertinence' });
    // 0505: only the voirie notice hits the trade words; the other (no word of A's families) is capped faible and
    // stays out of Pour vous (still readable through marches_reco.get and Avis publiés)
    expect([page.hasProfile, page.total]).toEqual([true, 1]);
    expect(page.rows.map((r) => r.id)).toEqual([N1]);
    expect(page.rows[0]!.reco).toMatchObject({ status: 'classe', setAside: [], isNew: true });
    expect(page.rows[0]!.reco.topReasons.length).toBe(3);
    expect(page.rows[0]!.reco.criteriaCount).toBeGreaterThan(page.rows[0]!.reco.matchCount);
    const g = await data<{ notice: { id: string }; reco: { reasons: { criterion: string }[]; matchCount: number; criteriaCount: number; isNew: boolean } }>(
      'marches_reco.get',
      v,
      { noticeId: N1 },
    );
    expect(g.notice.id).toBe(N1);
    expect([g.reco.matchCount, g.reco.criteriaCount, g.reco.isNew]).toEqual([page.rows[0]!.reco.matchCount, page.rows[0]!.reco.criteriaCount, true]);
    expect(g.reco.reasons.map((r) => r.criterion)).toEqual(['mots', 'qualification', 'zone', 'taille', 'charge', 'caution', 'papiers', 'historique', 'retours']);
    expect(await data('marches_reco.similar', v, { noticeId: N1 })).toEqual({ rows: [] }); // two notices sharing one word only (sale)

    expect(await data('marches_reco.mark', v, { noticeId: N1, mark: 'masque', reason: 'trop_loin' })).toEqual({ ok: true });
    expect(await data('marches_reco.mark', v, { noticeId: N1, mark: 'masque', reason: 'trop_loin' })).toEqual({ ok: true });
    expect(await markRows(A)).toBe(1);
    expect(await op('marches_reco.mark', v, { noticeId: N2, mark: 'suivi', reason: 'autre' })).toEqual({ status: 400, body: { code: 'invalid_event' } });
    expect(await op('marches_reco.mark', v, { noticeId: N2, mark: 'ecarte' })).toEqual({ status: 400, body: { code: 'invalid_input' } });
    expect(await op('marches_reco.mark', v, { noticeId: randomUUID(), mark: 'suivi' })).toEqual({ status: 404, body: { code: 'not_found' } });
    expect(await op('marches_reco.get', v, { noticeId: randomUUID() })).toEqual({ status: 404, body: { code: 'not_found' } });
    expect(await op('marches_reco.similar', v, { noticeId: randomUUID() })).toEqual({ status: 404, body: { code: 'not_found' } });
    const ms = await data<{ rows: { id: string; reco: { mark: { mark: string; reason: string } } }[] }>('marches_reco.list', v, { scope: 'masques' });
    expect(ms.rows.map((r) => [r.id, r.reco.mark.mark, r.reco.mark.reason])).toEqual([[N1, 'masque', 'trop_loin']]);
    // N2 is in Salé like the notice hidden for "trop loin": its retours criterion now counts against it
    const g2 = await data<{ reco: { reasons: { criterion: string; state: string; data: { hidden: number; hiddenReasons: string[] } }[] } }>('marches_reco.get', v, { noticeId: N2 });
    expect(g2.reco.reasons.find((r) => r.criterion === 'retours')!.data).toMatchObject({ hidden: 1, hiddenReasons: ['trop_loin'] });
  });
});

describe('marches_reco: rights', () => {
  it('a member without tenders.view -> 403 forbidden_role on every op; the shop phone -> 403 on every op', async () => {
    const got: Record<string, string> = {};
    for (const name of RECO_OPS) {
      const w = await op(name, tok(A, 'worker'), await bodyFor(name, A, 'worker'));
      const s = await op(name, tok(A, 'worker', true), await bodyFor(name, A, 'worker'));
      got[name] = `${w.status} ${w.body.code} / ${s.status} ${s.body.code}`;
    }
    expect(got).toEqual(Object.fromEntries(RECO_OPS.map((n) => [n, '403 forbidden_role / 403 forbidden_role'])));
  });

  it('the Checker (view only) reads, keeps its own visit and saved searches; every tenders.manage write -> 403 forbidden_role, nothing written', async () => {
    const before = await markRows(A);
    const rev = (await admin<{ r: number }>('SELECT rev AS r FROM tender_reco_profiles WHERE company_id = $1', [A.companyId]))[0]!.r;
    for (const name of RECO_OPS) {
      const r = await op(name, tok(A, 'checker'), await bodyFor(name, A, 'checker'));
      expect([name, r.status, r.body.code]).toEqual(MANAGE_WRITES.includes(name) ? [name, 403, 'forbidden_role'] : [name, 200, undefined]);
    }
    expect(await markRows(A)).toBe(before);
    expect((await admin<{ r: number }>('SELECT rev AS r FROM tender_reco_profiles WHERE company_id = $1', [A.companyId]))[0]!.r).toBe(rev);
    expect((await data<{ canManage: boolean }>('marches_reco.profile_get', tok(A, 'checker'))).canManage).toBe(false);
  });
});

describe('marches_reco: the company wall and the personal wall', () => {
  it("B sees nothing of A's profile, words or marks; the shared notice is untouched for B", async () => {
    const b = tok(B, 'owner');
    const p = await data<{ profile: unknown; terms: unknown[] }>('marches_reco.profile_get', b);
    expect([p.profile, p.terms]).toEqual([null, []]);
    expect(await data('marches_reco.list', b, { scope: 'masques' })).toEqual({ rows: [], total: 0, hasProfile: false });
    const g = await data<{ notice: { followedTenderId: string | null }; reco: { mark: unknown }; hasProfile: boolean }>('marches_reco.get', b, { noticeId: N1 });
    expect([g.reco.mark, g.notice.followedTenderId, g.hasProfile]).toEqual([null, null, false]);
    // A follows N2: never B's
    await data('tenders.create_from_notice', tok(A, 'ventes'), { clientEventId: randomUUID(), noticeId: N2 });
    expect((await data<{ reco: { status: string } }>('marches_reco.get', tok(A, 'owner'), { noticeId: N2 })).reco.status).toBe('suivi');
    expect((await data<{ notice: { followedTenderId: string | null } }>('marches_reco.get', b, { noticeId: N2 })).notice.followedTenderId).toBeNull();
    // B's own profile: both notices ranked for B, unmarked, with B's own scores; A's hide / follow are not B's feedback
    expect(await data('marches_reco.profile_save', tok(B, 'ventes'), { ...PROFILE_B, expectedRev: 0 })).toEqual({ rev: 1 });
    const bl = await data<{ rows: { id: string; followedTenderId: string | null; reco: { status: string; mark: unknown; score: number } }[] }>('marches_reco.list', b, { scope: 'pour_vous' });
    // B's trade word is "école": N2 in the feed; N1 holds none of B's words -> capped faible, out of the feed (0505)
    expect(bl.rows.map((r) => [r.id, r.reco.status, r.reco.mark, r.followedTenderId])).toEqual([[N2, 'classe', null, null]]);
    expect((await data<{ reco: { status: string; tier: string; mark: unknown } }>('marches_reco.get', b, { noticeId: N1 })).reco).toMatchObject({ status: 'classe', tier: 'faible', mark: null });
    const gb = await data<{ reco: { score: number; reasons: { criterion: string; state: string }[] } }>('marches_reco.get', b, { noticeId: N1 });
    expect(gb.reco.reasons.find((r) => r.criterion === 'retours')!.state).toBe('inconnu');
    const cap = await data<{ cautions: { blockedCentimes: number; toSetUpCentimes: number } }>('marches_reco.capacity', b);
    expect(cap.cautions).toMatchObject({ blockedCentimes: 0, toSetUpCentimes: 0 });
    expect((await data<{ cautions: { toSetUpCentimes: number } }>('marches_reco.capacity', tok(A, 'owner'))).cautions.toSetUpCentimes).toBe(2_000_000);
    expect(await data('marches_reco.paper_alerts', b)).toEqual({ papers: [], certificates: [] });
    expect((await data<{ hasProfile: boolean; alertsNew: number }>('marches_reco.digest', b)).hasProfile).toBe(true);
  });

  it('saved searches are personal: replay-safe; another person of A and company B see nothing and get 404', async () => {
    const mine = tok(A, 'ventes');
    const ev = randomUUID();
    const fields = { label: 'Écoles', words: ['école'], regionCode: 'rabat_sale_kenitra' };
    const { id } = await data<{ id: string }>('marches_reco.alert_save', mine, { clientEventId: ev, fields });
    expect(await data('marches_reco.alert_save', mine, { clientEventId: ev, fields })).toEqual({ id });
    expect(await op('marches_reco.alert_save', mine, { clientEventId: ev, fields: { ...fields, label: 'Autre' } })).toEqual({ status: 400, body: { code: 'invalid_event' } });
    expect(await op('marches_reco.alert_save', mine, { clientEventId: randomUUID(), fields: { label: 'Nulle part', regionCode: 'atlantide' } })).toEqual({
      status: 400,
      body: { code: 'invalid_event' },
    });
    const l = await data<{ alerts: { id: string; matchCount: number; newCount: number }[]; newTotal: number }>('marches_reco.alerts_list', mine);
    expect(l.alerts.find((a) => a.id === id)).toMatchObject({ matchCount: 1, newCount: 0 }); // N2 (école, Salé)
    expect((await data<{ rows: { id: string }[] }>('marches_reco.list', mine, { scope: 'pour_vous', alertId: id })).rows.map((r) => r.id)).toEqual([]);

    for (const other of [tok(A, 'owner'), tok(B, 'owner')]) {
      expect((await data<{ alerts: { id: string }[] }>('marches_reco.alerts_list', other)).alerts.map((a) => a.id)).not.toContain(id);
      expect(await op('marches_reco.alert_open', other, { alertId: id })).toEqual({ status: 404, body: { code: 'not_found' } });
      expect(await op('marches_reco.alert_delete', other, { alertId: id })).toEqual({ status: 404, body: { code: 'not_found' } });
      expect(await op('marches_reco.alert_save', other, { clientEventId: randomUUID(), alertId: id, fields })).toEqual({ status: 404, body: { code: 'not_found' } });
      expect(await op('marches_reco.list', other, { scope: 'pour_vous', alertId: id })).toEqual({ status: 404, body: { code: 'not_found' } });
    }
    expect(await data('marches_reco.alert_open', mine, { alertId: id })).toEqual({ ok: true });
    expect(await data('marches_reco.alert_delete', mine, { alertId: id })).toEqual({ ok: true });
    expect(await op('marches_reco.alert_delete', mine, { alertId: id })).toEqual({ status: 404, body: { code: 'not_found' } });
  });

  it('no response of any marches_reco op carries a cost, a margin or estimated_cost_centimes', async () => {
    const keys = new Set<string>();
    const walk = (v: unknown) => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) (keys.add(k), walk(x));
    };
    await alertOf(A, 'owner');
    for (const co of [A, B]) {
      for (const name of RECO_OPS.filter(isRead)) {
        const bodies = name === 'marches_reco.list' ? ['pour_vous', 'semaine', 'suivis', 'masques', 'ecartes'].map((scope) => ({ scope })) : [await bodyFor(name, co)];
        for (const body of bodies) walk(await data(name, tok(co, 'owner'), body));
      }
    }
    expect(keys.size).toBeGreaterThan(40);
    expect([...keys].filter((k) => /cost|margin|marge|cout|coût/i.test(k))).toEqual([]);
  });
});

describe('marches_reco: Analyse (0181) — old results, patterns, price position', () => {
  it('history_save replay-safe; import all or nothing and replay-safe; delete; B never sees the results of A', async () => {
    const v = tok(A, 'ventes');
    const ev = randomUUID();
    const fields = { ...HISTORY, ourAmountCentimes: 110_000_000, winningAmountCentimes: 100_000_000, estimateCentimes: 120_000_000 };
    const { id } = await data<{ id: string }>('marches_reco.history_save', v, { clientEventId: ev, fields });
    expect(await data('marches_reco.history_save', v, { clientEventId: ev, fields })).toEqual({ id });
    expect(await op('marches_reco.history_save', v, { clientEventId: ev, fields: { ...fields, object: 'Autre' } })).toEqual({ status: 400, body: { code: 'invalid_event' } });
    expect(await op('marches_reco.history_save', v, { clientEventId: randomUUID(), entryId: randomUUID(), fields })).toEqual({ status: 404, body: { code: 'not_found' } });
    // a win with rank 2 is refused by the database: the whole import is refused, nothing written
    const count = async () => (await admin<{ n: number }>('SELECT count(*)::int AS n FROM tender_history_entries WHERE company_id = $1', [A.companyId]))[0]!.n;
    const before = await count();
    expect(await op('marches_reco.history_import', v, { clientEventId: randomUUID(), rows: [HISTORY, { ...HISTORY, result: 'gagne', ourRank: 2 }] })).toEqual({
      status: 400,
      body: { code: 'invalid_event' },
    });
    expect(await count()).toBe(before);
    const iev = randomUUID();
    expect(await data('marches_reco.history_import', v, { clientEventId: iev, rows: [HISTORY, { ...HISTORY, result: 'gagne' }] })).toEqual({ count: 2 });
    expect(await data('marches_reco.history_import', v, { clientEventId: iev, rows: [HISTORY, { ...HISTORY, result: 'gagne' }] })).toEqual({ count: 2 });
    expect(await count()).toBe(before + 2);
    const page = await data<{ rows: { id: string; amountsBasis: string; ourAmountCentimes: number }[]; total: number }>('marches_reco.history_list', v, {});
    expect(page.total).toBe(before + 2);
    expect(page.rows.find((r) => r.id === id)).toMatchObject({ amountsBasis: 'ttc', ourAmountCentimes: 110_000_000 });
    // company B: nothing of A
    expect(await data('marches_reco.history_list', tok(B, 'owner'), {})).toMatchObject({ rows: [], total: 0 });
    expect(await op('marches_reco.history_delete', tok(B, 'owner'), { entryId: id })).toEqual({ status: 404, body: { code: 'not_found' } });
    expect((await data<{ total: number }>('marches_reco.patterns', tok(B, 'owner'))).total).toBe(0);
    expect((await data<{ rows: unknown[] }>('marches_reco.price_position', tok(B, 'owner'))).rows).toEqual([]);
    // A: the lost row with both amounts shows its gap: (110 − 100) / 100 = 10 %
    const pp = await data<{ rows: { id: string; gapPct: number; source: string }[] }>('marches_reco.price_position', tok(A, 'checker'));
    expect(pp.rows.find((r) => r.id === id)).toMatchObject({ gapPct: 10, source: 'history' });
    const pt = await data<{ total: number; won: number }>('marches_reco.patterns', tok(A, 'checker'));
    expect(pt.total).toBeGreaterThanOrEqual(before + 2);
    expect(await data('marches_reco.history_delete', v, { entryId: id })).toEqual({ ok: true });
    expect(await op('marches_reco.history_delete', v, { entryId: id })).toEqual({ status: 404, body: { code: 'not_found' } });
  });
});

describe('marches_reco: the construction pack and the trial', () => {
  it('pack off -> every marches_reco op of the registry answers 403 pack_off, nothing runs; on again -> profile and marks as they were', async () => {
    const owner = tok(A, 'owner');
    const before = { p: await data('marches_reco.profile_get', owner), marks: await markRows(A) };
    expect(await data('company.set_construction_pack', owner, { on: false })).toEqual({ on: false });
    try {
      const got: Record<string, unknown> = {};
      for (const name of RECO_OPS) got[name] = await op(name, owner, await bodyFor(name));
      expect(got).toEqual(Object.fromEntries(RECO_OPS.map((n) => [n, { status: 403, body: { code: 'pack_off' } }])));
      expect(await markRows(A)).toBe(before.marks);
      // the other company keeps its pack
      expect((await op('marches_reco.profile_get', tok(B, 'owner'))).status).toBe(200);
    } finally {
      expect(await data('company.set_construction_pack', owner, { on: true })).toEqual({ on: true });
    }
    expect(await data('marches_reco.profile_get', owner)).toEqual(before.p);
    expect(await markRows(A)).toBe(before.marks);
  });

  it('trial ended (read only): every read answers; every write -> 403 account_read_only, nothing written', async () => {
    await admin(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) - 5 WHERE id = $1`, [A.companyId]);
    try {
      const owner = tok(A, 'owner');
      const marks = await markRows(A);
      const alerts = (await admin<{ n: number }>('SELECT count(*)::int AS n FROM tender_reco_alerts WHERE company_id = $1', [A.companyId]))[0]!.n;
      for (const name of RECO_OPS) {
        const body = await bodyFor(name);
        const before = (await admin<{ n: number }>('SELECT count(*)::int AS n FROM tender_reco_alerts WHERE company_id = $1', [A.companyId]))[0]!.n;
        const r = await op(name, owner, body);
        expect([name, r.status, r.body.code]).toEqual(isRead(name) ? [name, 200, undefined] : [name, 403, 'account_read_only']);
        expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM tender_reco_alerts WHERE company_id = $1', [A.companyId]))[0]!.n).toBe(before);
      }
      expect(await markRows(A)).toBe(marks);
      expect(alerts).toBeGreaterThan(0);
    } finally {
      await admin(`UPDATE companies SET trial_ends_on = app._casablanca_day(now()) + 30 WHERE id = $1`, [A.companyId]);
    }
  });
});
