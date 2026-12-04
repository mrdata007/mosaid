// Notice ops through the API (0135): list / get / match_link / status / tenders.create_from_notice. The
// shared list read by two companies, the "followed" mark per company, follow twice = one tender, the
// pasted-link tender found by match_link, a read-only company (trial ended) reads but cannot follow, a
// shop phone gets nothing, plain text returned as sent. Invented notices only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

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
const url = (ref: string, org = 'cmsale') =>
  `https://www.marchespublics.gov.ma/index.php?page=entreprise.EntrepriseDetailsConsultation&refConsultation=${ref}&orgAcronyme=${org}`;

type Row = { id: string; reference: string | null; object: string | null; followedTenderId: string | null; deadlineChip: string | null; missingFields: string[] };
type Page = { rows: Row[]; total: number };

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'BTP A');
  B = await seedCompany(t, 'BTP B');
  pool = poolFor(t);
  app = buildServer({ config: testConfig(), db: pool, sessions: mirrorSessions(sessions) });
  await t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_notice_importer');
    const run = (await q<{ id: string }>('SELECT app.notice_import_begin()::text AS id'))[0]!.id;
    const base = { org: 'cmsale', procedure: 'aoo', nature: 'travaux', buyer_name: 'Commune de Salé', place: 'Salé', estimate_centimes: 140_400_000 };
    await q('SELECT app.notice_import_publish($1, $2::jsonb)', [
      run,
      JSON.stringify([
        { ...base, ref: '5001', reference: '1/2030', object: 'École <b>Hay Salam</b>', caution_centimes: 2_000_000, submission_deadline_local: '2030-12-09T10:00' },
        { ...base, ref: '5002', reference: '2/2030', object: 'Voirie', submission_deadline_local: '2030-12-20T10:00' },
        { ...base, ref: '5003', reference: '3/2020', object: 'Ancien', submission_deadline_local: '2020-01-01T10:00' },
      ]),
    ]);
    await q('SELECT app.notice_import_end($1, 4, 0, 0, NULL)', [run]);
  });
});
afterAll(async () => {
  await app.close();
  await t.db.close();
});

describe('tender_notices through the API', () => {
  it('list: shared between companies, closed hidden unless show_closed, plain text as sent', async () => {
    const a = await data<Page>('tender_notices.list', tok(A, 'ventes'), {});
    expect(a.rows.map((r) => r.reference)).toEqual(['1/2030', '2/2030']);
    expect(a.rows[0]!.object).toBe('École <b>Hay Salam</b>');
    expect(a.rows[0]!.deadlineChip).toBe('green');
    expect((await data<Page>('tender_notices.list', tok(B, 'checker'), {})).total).toBe(2);
    const all = await data<Page>('tender_notices.list', tok(A, 'ventes'), { filters: ['show_closed'] });
    expect(all.total).toBe(3);
    const caution = await data<Page>('tender_notices.list', tok(A, 'ventes'), { filters: ['with_caution'], cautionMaxCentimes: 2_000_000 });
    expect(caution.rows.map((r) => r.reference)).toEqual(['1/2030']);
  });

  it('get: the details of the page (0212), only on the sheet, not in the list', async () => {
    await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_notice_importer');
      const run = (await q<{ id: string }>('SELECT app.notice_import_begin()::text AS id'))[0]!.id;
      await q('SELECT app.notice_import_publish($1, $2::jsonb)', [
        run,
        JSON.stringify([
          {
            org: 'cmsale', ref: '5004', procedure: 'aoo', nature: 'travaux', reference: '4/2030', object: 'Bloc sanitaire', buyer_name: 'Commune de Rabat',
            place: 'Rabat', estimate_centimes: 50_000_000, submission_deadline_local: '2020-12-15T10:00', published_local: '2030-11-04T09:15',
            notice_type: 'Annonce de consultation', activity_domains: 'Travaux / Gros œuvre ; Travaux / Voirie', variant: true,
            plans_price_centimes: 25_000, withdrawal_address: 'Service des marchés', submission_address: 'Dépôt électronique', opening_place: 'Salle B',
            meeting: 'Appeler Mme fictif@example.invalid', missing: ['caution', 'qualification'],
          },
        ]),
      ]);
      await q('SELECT app.notice_import_end($1, 2, 0, 0, NULL)', [run]);
    });
    // a closed notice (the other tests count the open ones)
    const list = await data<Page>('tender_notices.list', tok(A, 'ventes'), { filters: ['show_closed'] });
    const row = list.rows.find((r) => r.reference === '4/2030')!;
    expect(row).not.toHaveProperty('openingPlace');
    const n = await data<Record<string, unknown>>('tender_notices.get', tok(B, 'checker'), { noticeId: row.id });
    expect(n).toMatchObject({
      publishedLocal: '2030-11-04T09:15',
      noticeType: 'Annonce de consultation',
      activityDomains: 'Travaux / Gros œuvre ; Travaux / Voirie',
      agrements: null,
      meeting: null, // held an e-mail: never stored
      variant: true,
      plansPriceCentimes: 25_000,
      withdrawalAddress: 'Service des marchés',
      submissionAddress: 'Dépôt électronique',
      openingPlace: 'Salle B',
      missingFields: ['caution', 'qualification'],
    });
  });

  it('get: the lots of a multi-lot notice (0213), by number; sums flagged; not in the list', async () => {
    await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_notice_importer');
      const run = (await q<{ id: string }>('SELECT app.notice_import_begin()::text AS id'))[0]!.id;
      await q('SELECT app.notice_import_publish($1, $2::jsonb)', [
        run,
        JSON.stringify([
          {
            org: 'cmsale', ref: '5005', procedure: 'aoo', nature: 'travaux', reference: '5/2030', object: 'Deux lots', buyer_name: 'Office de Fès',
            place: 'Fès', submission_deadline_local: '2020-12-15T10:00', missing: ['estimate', 'caution'],
            lots: [
              { lot_no: 2, object: 'Voirie', nature: 'travaux', estimate_centimes: 196_000_050, caution_centimes: null, qualification_text: null, agrements: 'D14' },
              { lot_no: 1, object: 'Bâtiment', nature: 'travaux', estimate_centimes: 450_000_000, caution_centimes: 8_500_000, qualification_text: 'Classe 2', agrements: null },
            ],
          },
        ]),
      ]);
      await q('SELECT app.notice_import_end($1, 2, 0, 0, NULL)', [run]);
    });
    const list = await data<Page>('tender_notices.list', tok(A, 'ventes'), { filters: ['show_closed'] });
    const row = list.rows.find((r) => r.reference === '5/2030')!;
    expect(row).not.toHaveProperty('lots');
    const n = await data<Record<string, unknown>>('tender_notices.get', tok(A, 'ventes'), { noticeId: row.id });
    expect(n).toMatchObject({ estimateCentimes: 646_000_050, estimateFromLots: true, cautionCentimes: null, cautionFromLots: false });
    expect(n.lots).toEqual([
      { lotNo: 1, object: 'Bâtiment', nature: 'travaux', estimateCentimes: 450_000_000, cautionCentimes: 8_500_000, qualificationText: 'Classe 2', agrements: null },
      { lotNo: 2, object: 'Voirie', nature: 'travaux', estimateCentimes: 196_000_050, cautionCentimes: null, qualificationText: null, agrements: 'D14' },
    ]);
    // a notice without lots: an empty list, flags false
    const other = list.rows.find((r) => r.reference === '1/2030')!;
    expect(await data<Record<string, unknown>>('tender_notices.get', tok(A, 'ventes'), { noticeId: other.id })).toMatchObject({ lots: [], estimateFromLots: false, cautionFromLots: false });
  });

  it('status: "Mis à jour le …"', async () => {
    const s = await data<{ lastGoodRunLocal: string | null; stopped: boolean; halted: boolean }>('tender_notices.status', tok(A, 'checker'));
    expect(s.lastGoodRunLocal).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(s).toMatchObject({ stopped: false, halted: false });
  });

  it('follow: a tender for A only; follow twice = the same tender; B unaffected', async () => {
    const list = await data<Page>('tender_notices.list', tok(A, 'ventes'), {});
    const n = list.rows[0]!;
    const first = await data<{ id: string; created: boolean }>('tenders.create_from_notice', tok(A, 'ventes'), { clientEventId: randomUUID(), noticeId: n.id });
    expect(first.created).toBe(true);
    const again = await data<{ id: string; created: boolean }>('tenders.create_from_notice', tok(A, 'owner'), { clientEventId: randomUUID(), noticeId: n.id });
    expect(again).toEqual({ id: first.id, created: false });
    expect((await data<Row>('tender_notices.get', tok(A, 'ventes'), { noticeId: n.id })).followedTenderId).toBe(first.id);
    expect((await data<Row>('tender_notices.get', tok(B, 'owner'), { noticeId: n.id })).followedTenderId).toBeNull();
    const tender = await data<{ stage: string; reference: string }>('tenders.get', tok(A, 'ventes'), { tenderId: first.id });
    expect(tender).toMatchObject({ stage: 'repere', reference: '1/2030' });
    const seen = await op('tenders.get', tok(B, 'owner'), { tenderId: first.id });
    expect(JSON.stringify(seen.body)).not.toContain('1/2030');
  });

  it('0506: readable buyer on the row; "Suivre" keeps published date, domains, plans price, per-lot qualification; list shows the lot caution sum', async () => {
    await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_notice_importer');
      const run = (await q<{ id: string }>('SELECT app.notice_import_begin()::text AS id'))[0]!.id;
      await q('SELECT app.notice_import_publish($1, $2::jsonb)', [
        run,
        JSON.stringify([
          {
            org: 'cmsale', ref: '5006', procedure: 'aoo', nature: 'travaux', reference: '6/2030', object: 'Construction de deux écoles',
            buyer_name: 'MENESFC / DPT - DIRECTION PROVINCIALE DE L’EDUCATION NATIONALE DE TAZA', place: 'Taza',
            estimate_centimes: 300_000_000, submission_deadline_local: '2030-12-22T10:00', missing: ['caution'],
            published_local: '2030-11-10T09:30', notice_type: 'Annonce de consultation', plans_price_centimes: 20_000,
            activity_domains: 'Travaux / Travaux de construction et d’aménagement',
            lots: [
              { lot_no: 1, object: 'École A', nature: 'travaux', estimate_centimes: 150_000_000, caution_centimes: 2_000_000,
                qualification_text: 'Equipement / A- Construction / A.2- Travaux courants / Classe 4', agrements: null },
              { lot_no: 2, object: 'École B', nature: 'travaux', estimate_centimes: 150_000_000, caution_centimes: 3_000_000, qualification_text: null, agrements: 'D14' },
            ],
          },
        ]),
      ]);
      await q('SELECT app.notice_import_end($1, 1, 0, 0, NULL)', [run]);
    });
    const list = await data<{ rows: (Row & { buyerName: string; buyerDisplayName: string })[] }>('tender_notices.list', tok(A, 'ventes'), {});
    const row = list.rows.find((r) => r.reference === '6/2030')!;
    expect([row.buyerName, row.buyerDisplayName]).toEqual(['MENESFC / DPT - DIRECTION PROVINCIALE DE L’EDUCATION NATIONALE DE TAZA', 'DIRECTION PROVINCIALE DE L’EDUCATION NATIONALE DE TAZA']);
    expect(list.rows.find((r) => r.reference === '1/2030')).toMatchObject({ buyerDisplayName: 'Commune de Salé' });
    const f = await data<{ id: string }>('tenders.create_from_notice', tok(A, 'ventes'), { clientEventId: randomUUID(), noticeId: row.id });
    const tg = await data<Record<string, unknown> & { lots: Record<string, unknown>[] }>('tenders.get', tok(A, 'ventes'), { tenderId: f.id });
    expect(tg).toMatchObject({
      buyerName: 'DIRECTION PROVINCIALE DE L’EDUCATION NATIONALE DE TAZA', cautionCentimes: null, publishedLocal: '2030-11-10T09:30',
      noticeType: 'Annonce de consultation', activityDomains: 'Travaux / Travaux de construction et d’aménagement', plansPriceCentimes: 20_000,
    });
    expect(tg.lots.map((l) => [l.lotNo, l.cautionCentimes, l.qualificationText, l.agrements])).toEqual([
      [1, 2_000_000, 'Equipement / A- Construction / A.2- Travaux courants / Classe 4', null],
      [2, 3_000_000, null, 'D14'],
    ]);
    // the list and the board: the lots' sum, marked as such (the header itself stays empty)
    const tl = await data<{ rows: { id: string; cautionCentimes: number | null; cautionFromLots: boolean }[] }>('tenders.list', tok(A, 'ventes'), {});
    expect(tl.rows.find((r) => r.id === f.id)).toMatchObject({ cautionCentimes: 5_000_000, cautionFromLots: true });
    expect(tl.rows.filter((r) => r.id !== f.id).every((r) => r.cautionFromLots === false)).toBe(true);
  });

  it('match_link: a pasted link of a notice already read', async () => {
    const list = await data<Page>('tender_notices.list', tok(A, 'ventes'), {});
    const id = list.rows.find((r) => r.reference === '2/2030')!.id;
    expect(await data('tender_notices.match_link', tok(A, 'ventes'), { portalUrl: url('5002') })).toEqual({ noticeId: id });
    expect(await data('tender_notices.match_link', tok(A, 'ventes'), { portalUrl: url('9999') })).toEqual({ noticeId: null });
    expect((await op('tender_notices.match_link', tok(A, 'ventes'), { portalUrl: 'https://evil.example/?refConsultation=5002' })).status).toBe(400);
  });

  it('errors: unknown notice 404, closed notice 409 deadline_passed, rights 403', async () => {
    expect((await op('tender_notices.get', tok(A, 'ventes'), { noticeId: randomUUID() })).status).toBe(404);
    const closed = (await data<Page>('tender_notices.list', tok(A, 'ventes'), { filters: ['show_closed'] })).rows.find((r) => r.reference === '3/2020')!;
    expect(await op('tenders.create_from_notice', tok(A, 'ventes'), { clientEventId: randomUUID(), noticeId: closed.id })).toMatchObject({
      status: 409,
      body: { code: 'deadline_passed' },
    });
    expect(await op('tender_notices.list', tok(A, 'worker'), {})).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect((await op('tenders.create_from_notice', tok(A, 'checker'), { clientEventId: randomUUID(), noticeId: closed.id })).status).toBe(403);
  });

  it('a shop phone gets nothing', async () => {
    for (const name of ['tender_notices.list', 'tender_notices.status']) {
      expect((await op(name, tok(A, 'worker', true), {})).status).toBe(403);
    }
  });

  it('trial ended (read-only): reads the notices, cannot follow', async () => {
    await admin(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) - 5 WHERE id = $1`, [B.companyId]);
    const list = await data<Page>('tender_notices.list', tok(B, 'owner'), {});
    expect(list.total).toBe(3); // the two open notices of the setup + 6/2030 (0506 case)
    expect(await op('tenders.create_from_notice', tok(B, 'owner'), { clientEventId: randomUUID(), noticeId: list.rows[1]!.id })).toMatchObject({
      status: 403,
      body: { code: 'account_read_only' },
    });
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM tenders WHERE company_id = $1', [B.companyId]))[0]!.n).toBe(0);
  });
});
