// MP1 Marchés publics, win half (0068 / 0099) through the API. Every op x every template role is the
// setup-ops matrix; here:
//   - the win path: create (Casablanca deadline, chip, template, provisoire, Drive folder) -> list,
//     groups, aggregate, calendar -> lots, lines (quote engine amounts; cost column owner-only), import
//     -> papers (state on the submission day from Drive papers) -> caution active -> Checker (checks.waiting
//     / checks.get carry the new subject) -> go -> "Marquer déposé" (fresh PIN; refused while red) -> won
//   - the lost path: provisoire to release + activity; guarantee release; the blocked total
//   - qualifications, vault.expiring, public buyers, templates
//   - company wall and shop phone
// Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type Role, type SeededCompany, type SeededPartners } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pA: SeededPartners;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) } : null;
};
const tok = (c: SeededCompany, role: Role, fresh = true) => {
  const k = `${c.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId, isShop: false }, fresh });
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
const refused = (code: string, status = 409) => ({ status, body: { code } });
async function paper(docType: string, expiresOn: string | null): Promise<string> {
  const r = await t.asAdmin((q) =>
    q<{ id: string }>(
      `INSERT INTO drive_documents (company_id, folder_id, name, owner_id, doc_type, expires_on)
       SELECT $1, f.id, $2, $3, $4, $5::date FROM drive_folders f WHERE f.company_id = $1 AND f.system_key = 'societe'
       RETURNING id::text AS id`,
      [A.companyId, `Pièce ${docType}`, A.userIds.owner, docType, expiresOn],
    ),
  );
  return r[0]!.id;
}

type Row = Record<string, unknown>;
type Page<R> = { rows: R[]; total: number; groups: { key: string | null; label: string | null; count: number }[]; totals: unknown };

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'BTP A');
  B = await seedCompany(t, 'BTP B');
  pA = await seedPartners(t, A);
  await seedPartners(t, B);
  contexts.set('shop', { ctx: { userId: A.userIds.worker, companyId: A.companyId, deviceId: A.deviceId, isShop: true }, fresh: true });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('the win path through the API', () => {
  let T = '';
  let LOT = '';
  const ventes = () => tok(A, 'ventes');

  it('tenders.create: Casablanca deadline printed back, chip, template, provisoire a_constituer, Drive folder; same event -> same id', async () => {
    const body = {
      clientEventId: randomUUID(),
      reference: 'AO 12/2030',
      buyerName: 'Commune Test',
      buyerCustomerId: pA.customer,
      object: 'Construction d’un centre de santé',
      nature: 'travaux',
      procedure: 'aoo',
      portalUrl: 'https://www.marchespublics.gov.ma/index.php?page=entreprise.EntrepriseDetailsConsultation&refConsultation=990011&orgAcronyme=T9Z',
      estimateCentimes: 120_000_000,
      cautionCentimes: 2_000_000,
      submissionDeadline: '2030-12-09T10:00',
      siteVisitAt: '2030-11-25T09:30',
      place: 'Rabat',
    };
    T = (await data<{ id: string }>('tenders.create', ventes(), body)).id;
    expect((await data<{ id: string }>('tenders.create', ventes(), body)).id).toBe(T);
    expect(await op('tenders.create', ventes(), { ...body, clientEventId: randomUUID() })).toEqual(refused('duplicate_document'));
    expect(await op('tenders.create', ventes(), { ...body, clientEventId: randomUUID(), portalUrl: 'https://evil.example/x' })).toMatchObject({
      status: 400,
      body: { code: 'invalid_input' },
    });
    expect(await op('tenders.create', ventes(), { ...body, clientEventId: randomUUID(), portalUrl: null, submissionDeadline: '2021-01-01T10:00' })).toEqual(
      refused('invalid_date', 400),
    );
    const g = await data<Row>('tenders.get', ventes(), { tenderId: T });
    expect(g).toMatchObject({
      reference: 'AO 12/2030',
      stage: 'repere',
      submissionDeadlineLocal: '2030-12-09T10:00',
      siteVisitLocal: '2030-11-25T09:30',
      deadlineChip: 'green',
      portalRef: '990011',
      portalOrg: 'T9Z',
      pricesIncludeVat: false,
      checkState: 'none',
      papersTotal: 8,
      papersReady: 0,
      papersRing: 'red',
      guaranteeCount: 1,
      canManage: true,
      canSubmit: false,
      canSeeCosts: false,
    });
    expect(g.driveFolderId).toEqual(expect.any(String));
    expect(await data('tenders.get', tok(B, 'owner'), { tenderId: T })).toBeNull();
  });

  it('tenders.list: filters, search, groups; aggregate; calendar (records’ own dates)', async () => {
    const page = await data<Page<Row>>('tenders.list', ventes(), {
      filters: ['open'],
      groupBy: 'stage',
      search: { field: 'buyer', text: 'commune' },
    });
    expect(page.rows.map((r) => r.id)).toEqual([T]);
    expect(page.rows[0]).toMatchObject({ papersRing: 'red', papersTotal: 8, bidTtcCentimes: 0, cautionCentimes: 2_000_000, deadlineChip: 'green' });
    expect(page.groups).toEqual([{ key: 'repere', label: 'repere', count: 1, htCentimes: null, ttcCentimes: null }]);
    expect((await data<Page<Row>>('tenders.list', ventes(), { filters: ['gagne'] })).total).toBe(0);
    const agg = await data<Row>('tenders.aggregate', tok(A, 'checker'));
    expect(agg).toMatchObject({ byStage: [{ stage: 'repere', count: 1, estimateCentimes: 120_000_000 }], blockedCentimes: 0, toSetUpCentimes: 2_000_000 });
    const cal = await data<Row[]>('tenders.calendar', ventes(), { from: '2030-11-01', to: '2030-12-31' });
    expect(cal.map((e) => [e.kind, e.day, e.local])).toEqual([
      ['site_visit', '2030-11-25', '2030-11-25T09:30'],
      ['submission_deadline', '2030-12-09', '2030-12-09T10:00'],
    ]);
    expect(await op('tenders.list', tok(A, 'achats'), {})).toEqual(refused('forbidden_role', 403));
  });

  it('lots and lines: quote engine amounts; the cost column only for the owner; import', async () => {
    LOT = (await data<{ id: string }>('tender_lots.save', ventes(), { tenderId: T, lotNo: 1, object: 'Gros œuvre' })).id;
    expect(await op('tender_lots.save', ventes(), { tenderId: T, lotNo: 1, object: 'Doublon' })).toEqual(refused('code_taken'));
    await data('tender_lines.save', ventes(), { tenderId: T, fields: { kind: 'section', designation: 'Fondations', lotId: LOT } });
    const L1 = (
      await data<{ id: string }>('tender_lines.save', ventes(), {
        tenderId: T,
        fields: { lotId: LOT, priceNo: '1', designation: 'Béton de propreté', unit: 'm3', quantity: 12.5, unitPriceCentimes: 85050, vatRateBp: 2000 },
      })
    ).id;
    expect(await op('tender_lines.save', ventes(), { tenderId: T, lineId: L1, fields: { estimatedCostCentimes: 1 } })).toEqual(refused('forbidden_role', 403));
    await data('tender_lines.save', tok(A, 'owner'), { tenderId: T, lineId: L1, fields: { estimatedCostCentimes: 850500 } });
    expect(
      await data<{ added: number }>('tender_lines.import', ventes(), {
        tenderId: T,
        lotId: LOT,
        lines: [{ priceNo: '2', designation: 'Remblais', unit: 'm3', quantity: 3, unitPriceCentimes: 33333, vatRateBp: 2000 }],
      }),
    ).toEqual({ added: 1 });
    const v = await data<{ lines: Row[]; totals: Row[]; canSeeCosts: boolean }>('tender_lines.list', ventes(), { tenderId: T });
    expect(v.canSeeCosts).toBe(false);
    expect(v.lines.map((l) => [l.kind, l.quantity, l.htCentimes, l.vatCentimes, l.ttcCentimes, l.estimatedCostCentimes])).toEqual([
      ['section', null, null, null, null, null],
      ['prix', '12.500', 1063125, 212625, 1275750, null],
      ['prix', '3.000', 99999, 20000, 119999, null],
    ]);
    // VAT on the lot's HT (F1): round(1163124 x 20 %) = 232625.
    expect(v.totals.find((x) => x.isTotal)).toMatchObject({
      htCentimes: 1163124,
      vatCentimes: 232625,
      ttcCentimes: 1395749,
      costCentimes: null,
      marginBp: null,
      vatByRate: [{ rateBp: 2000, htCentimes: 1163124, vatCentimes: 232625 }],
    });
    const o = await data<{ lines: Row[]; totals: Row[]; canSeeCosts: boolean }>('tender_lines.list', tok(A, 'owner'), { tenderId: T });
    expect(o.lines[1]!.estimatedCostCentimes).toBe(850500);
    expect(o.totals.find((x) => x.isTotal)).toMatchObject({ costCentimes: 850500, marginBp: 2000 });
    const c = await data<{ lines: Row[] }>('tender_lines.list', tok(A, 'checker'), { tenderId: T });
    expect(c.lines.every((l) => l.estimatedCostCentimes === null)).toBe(true);
  });

  it('papers: only the bid’s "tous" papers count; a Drive paper valid on the submission day makes it ready', async () => {
    const list = await data<{ rows: Row[]; ring: string | null }>('tender_requirements.list', ventes(), { tenderId: T });
    expect(list.rows).toHaveLength(11);
    for (const r of list.rows) {
      if (r.askedFrom !== 'tous') continue;
      if (r.docType === 'pouvoirs') continue;
      const fields = r.docType === null ? { markedReady: true } : { notApplicable: true };
      await data('tender_requirements.save', ventes(), { tenderId: T, requirementId: r.id, fields });
    }
    expect((await data<{ ring: string }>('tender_requirements.list', ventes(), { tenderId: T })).ring).toBe('red');
    const doc = await paper('pouvoirs', '2031-01-01');
    const req = list.rows.find((r) => r.docType === 'pouvoirs')!;
    await data('tender_requirements.attach', ventes(), { requirementId: req.id, documentId: doc });
    const after = await data<{ rows: Row[]; ring: string; ready: number; total: number }>('tender_requirements.list', ventes(), { tenderId: T });
    expect(after).toMatchObject({ ring: 'green' });
    expect(after.ready).toBe(after.total);
    expect(after.rows.find((r) => r.id === req.id)).toMatchObject({ state: 'pret', documentName: 'Pièce pouvoirs', documentExpiresOn: '2031-01-01' });
    // B cannot attach A's paper on its own tender.
    const tb = (await data<{ id: string }>('tenders.create', tok(B, 'owner'), { clientEventId: randomUUID(), reference: 'B', buyerName: 'B', object: 'B', nature: 'travaux' })).id;
    const rb = (await data<{ rows: Row[] }>('tender_requirements.list', tok(B, 'owner'), { tenderId: tb })).rows[0]!;
    expect(await op('tender_requirements.attach', tok(B, 'owner'), { requirementId: rb.id, documentId: doc })).toEqual(refused('not_found', 404));
  });

  it('"Marquer déposé": no PIN needed (2026-12-04); red items one by one; Checker approval (new subject in checks.waiting / checks.get)', async () => {
    const admin = tok(A, 'admin');
    const submit = () => op('tenders.mark_submitted', admin, { clientEventId: randomUUID(), tenderId: T });
    // PIN reduction 2026-12-04: no PIN on "Marquer déposé": a 61-minute-old PIN reaches the business checks.
    expect(await op('tenders.mark_submitted', tok(A, 'admin', false), { clientEventId: randomUUID(), tenderId: T })).toEqual(refused('tender_not_ready'));
    expect(await op('tenders.mark_submitted', ventes(), { clientEventId: randomUUID(), tenderId: T })).toEqual(refused('forbidden_role', 403));
    expect(await submit()).toEqual(refused('tender_not_ready'));
    await data('tenders.decide_go', admin, { tenderId: T, go: true, note: 'On y va' });
    expect((await data<Row>('tenders.get', ventes(), { tenderId: T })).stage).toBe('preparation');
    // The caution asked is still a_constituer.
    expect(await submit()).toEqual(refused('tender_not_ready'));
    const gs = await data<Page<Row>>('guarantees.list', ventes(), { tenderId: T, filters: ['to_set_up'] });
    expect(gs.rows).toHaveLength(1);
    expect(gs.rows[0]).toMatchObject({ status: 'a_constituer', amountCentimes: 2_000_000, ruleCentimes: 2_000_000 });
    const G = gs.rows[0]!.id as string;
    expect(await op('guarantees.save', ventes(), { clientEventId: randomUUID(), guaranteeId: G, fields: { amountCentimes: 1_900_000 } })).toEqual(refused('invalid_amount', 400));
    const gEvent = randomUUID();
    const gActive = { clientEventId: gEvent, guaranteeId: G, fields: { status: 'active', bank: 'Banque Test', reference: 'CP-1', issuedOn: '2026-11-15' } };
    expect(await data('guarantees.save', ventes(), gActive)).toEqual({ id: G });
    // 0114: an answer lost on the network -> the same event again gives the first answer; the same event
    // with other content -> invalid_event (nothing written).
    expect(await data('guarantees.save', ventes(), gActive)).toEqual({ id: G });
    expect(await op('guarantees.save', ventes(), { ...gActive, fields: { ...gActive.fields, reference: 'CP-2' } })).toEqual(refused('invalid_event', 400));
    expect((await data<Row>('guarantees.get', ventes(), { guaranteeId: G })).reference).toBe('CP-1');
    expect(await submit()).toEqual(refused('check_required'));
    const { checkId } = await data<{ checkId: string }>('tenders.request_check', ventes(), { tenderId: T });
    const waiting = await data<Row[]>('checks.waiting', tok(A, 'checker'));
    expect(waiting.find((w) => w.id === checkId)).toMatchObject({ subjectType: 'tender_bid', subjectId: T, bill: null });
    expect(await data<Row>('checks.get', tok(A, 'checker'), { checkId })).toMatchObject({ subjectType: 'tender_bid', status: 'waiting' });
    await data('checks.decide', tok(A, 'checker'), { checkId, approve: true, note: null });
    expect((await data<Row>('tenders.get', ventes(), { tenderId: T })).checkState).toBe('approved');
    // F4: the caution is approved by the Checker before filing; its requester cannot tick it (F3).
    expect(await submit()).toEqual(refused('check_required'));
    const gc = (await data<{ checkId: string }>('guarantees.request_check', ventes(), { guaranteeId: G })).checkId;
    expect((await data<Row[]>('checks.waiting', tok(A, 'checker'))).find((w) => w.id === gc)).toMatchObject({ subjectType: 'guarantee' });
    await data('checks.decide', tok(A, 'checker'), { checkId: gc, approve: true, note: null });
    expect((await data<Row>('guarantees.get', ventes(), { guaranteeId: G })).checkState).toBe('approved');
    const filed = { clientEventId: randomUUID(), tenderId: T, submittedAtLocal: null, note: null, receiptDocumentId: null };
    await data('tenders.mark_submitted', admin, filed);
    // 0114: the filing's answer lost -> the same event again is ok (not already_decided), nothing re-run;
    // a new event is a new filing (already_decided); the same event with other content -> invalid_event.
    expect(await op('tenders.mark_submitted', admin, filed)).toEqual({ status: 200, body: { data: { ok: true } } });
    expect(await op('tenders.mark_submitted', admin, { ...filed, clientEventId: randomUUID() })).toEqual(refused('already_decided'));
    expect(await op('tenders.mark_submitted', admin, { ...filed, note: 'Autre texte' })).toEqual(refused('invalid_event', 400));
    const g = await data<Row>('tenders.get', ventes(), { tenderId: T });
    expect(g).toMatchObject({ stage: 'depose', deadlineChip: 'grey', submittedBy: A.userIds.admin, submittedLateEntry: false, submittedNote: null });
    expect(g.submittedRev).toBe(g.bidRev);
    expect(await op('tender_lines.save', ventes(), { tenderId: T, fields: { designation: 'Ajout' } })).toEqual(refused('already_decided'));
  });

  it('won: the bid lots won, amount = our TTC; the provisoire stays active (blocked)', async () => {
    await data('tenders.mark_won', ventes(), { tenderId: T });
    const g = await data<Row>('tenders.get', ventes(), { tenderId: T });
    expect(g).toMatchObject({ stage: 'gagne', winningAmountCentimes: 1395749, ourRank: 1 });
    expect((g.lots as Row[])[0]).toMatchObject({ result: 'gagne' });
    expect(await data<Row>('tenders.aggregate', ventes())).toMatchObject({ blockedCentimes: 2_000_000, blockedCount: 1 });
  });
});

describe('the lost path, guarantees, qualifications, vault, buyers, templates', () => {
  it('lost: provisoire to release with an activity; release asked then given back; the blocked total follows', async () => {
    const v = tok(A, 'ventes');
    const T = (
      await data<{ id: string }>('tenders.create', v, {
        clientEventId: randomUUID(),
        reference: 'AO 99/2030',
        buyerName: 'Office Test',
        object: 'Piste rurale',
        nature: 'travaux',
        cautionCentimes: 300_000,
        submissionDeadline: '2030-12-20T11:00',
      })
    ).id;
    const G = (await data<Page<Row>>('guarantees.list', v, { tenderId: T })).rows[0]!.id as string;
    await data('guarantees.save', v, { clientEventId: randomUUID(), guaranteeId: G, fields: { status: 'active', form: 'depot', issuedOn: '2026-11-16' } });
    await t.asAdmin((q) => q(`UPDATE tenders SET stage = 'depose', submitted_at = now(), submitted_by = $2, submitted_rev = bid_rev WHERE id = $1`, [T, A.userIds.admin]));
    await data('tenders.mark_lost', v, { tenderId: T, winnerName: 'Entreprise X', winningAmountCentimes: 8_000_000, ourRank: 3, reason: 'Prix' });
    const g = await data<Row>('guarantees.get', v, { guaranteeId: G });
    expect(g).toMatchObject({ status: 'a_liberer', checkState: 'none', canManage: true });
    // The chatter RecordType of the contract gains 'tender' with the web step (French label first, as PJ1's
    // 'project_task'): read in the database here.
    const acts = await t.asAdmin((q) => q<{ summary: string }>(`SELECT summary FROM record_activities WHERE record_type = 'tender' AND record_id = $1`, [T]));
    expect(acts.map((a) => a.summary)).toEqual(['Récupérer la caution provisoire']);
    const blocked = (await data<Row>('tenders.aggregate', v)).blockedCentimes as number;
    await data('guarantees.request_release', v, { guaranteeId: G });
    await data('guarantees.mark_released', v, { guaranteeId: G });
    expect((await data<Row>('tenders.aggregate', v)).blockedCentimes).toBe(blocked - 300_000);
    expect(await op('guarantees.mark_called', v, { guaranteeId: G })).toEqual(refused('invalid_transition'));
    const page = await data<Page<Row>>('guarantees.list', v, { filters: ['released'], groupBy: 'status' });
    expect(page.rows.map((r) => r.id)).toContain(G);
    expect(page.groups[0]).toMatchObject({ key: 'liberee' });
  });

  it('qualifications: save, list (expired flag), Checker request; vault.expiring lists the papers by expiry', async () => {
    const v = tok(A, 'ventes');
    const q = (
      await data<{ id: string }>('company_qualifications.save', v, {
        fields: { sectorCode: 'A', sectorLabel: 'Construction', qualificationCode: 'A.2', class: '4', expiresOn: '2020-01-01' },
      })
    ).id;
    const { checkId } = await data<{ checkId: string }>('company_qualifications.request_check', v, { qualificationId: q });
    expect(await data<Row>('checks.get', tok(A, 'checker'), { checkId })).toMatchObject({ subjectType: 'company_qualification' });
    const list = await data<Row[]>('company_qualifications.list', tok(A, 'checker'));
    expect(list.find((x) => x.id === q)).toMatchObject({ expired: true, checkState: 'waiting', class: '4' });
    await paper('attestation_fiscale', '2026-12-01');
    const exp = await data<Row[]>('vault.expiring', v, { withinDays: 366 });
    expect(exp.map((x) => x.docType)).toContain('attestation_fiscale');
    expect(await op('vault.expiring', tok(A, 'worker'), {})).toEqual(refused('forbidden_role', 403));
    await data('company_qualifications.delete', v, { qualificationId: q });
  });

  it('public buyers and paper templates', async () => {
    await data('public_buyers.set', tok(A, 'ventes'), { customerId: pA.customer, isPublicBuyer: true, buyerType: 'etat' });
    expect(await data<Row[]>('public_buyers.list', tok(A, 'ventes'))).toEqual([{ id: pA.customer, name: 'Client 1', buyerType: 'etat', ice: '000000000000002' }]);
    const tpl = await data<Row[]>('tender_templates.list', tok(A, 'checker'), { nature: 'travaux' });
    expect(tpl).toHaveLength(11);
    expect(tpl.every((x) => x.toCheck === true)).toBe(true);
    const id = (await data<{ id: string }>('tender_templates.save', tok(A, 'ventes'), { fields: { nature: 'fournitures', envelope: 'administratif', label: 'Attestation de garantie' } })).id;
    // 0216: the seeded fournitures papers (10) plus the one just added
    const four = await data<Row[]>('tender_templates.list', tok(A, 'ventes'), { nature: 'fournitures' });
    expect(four).toHaveLength(11);
    expect(four.filter((r) => r.id === id)).toEqual([expect.objectContaining({ id, toCheck: false, askedFrom: 'tous' })]);
  });

  it('the bid figure is one rule: list = get = the bid lots of tender_lines.list (two-rate lot counted, lot not bid left out)', async () => {
    const v = tok(A, 'ventes');
    await t.asAdmin((q) => q(`INSERT INTO vat_rates (company_id, rate_bp, label) VALUES ($1, 1000, 'test 10') ON CONFLICT DO NOTHING`, [A.companyId]));
    const T = (await data<{ id: string }>('tenders.create', v, { clientEventId: randomUUID(), reference: 'BID-FIG', buyerName: 'Office Test', object: 'Mixte', nature: 'fournitures' })).id;
    const lot1 = (await data<{ id: string }>('tender_lots.save', v, { tenderId: T, lotNo: 1, object: 'Deux taux' })).id;
    const lot2 = (await data<{ id: string }>('tender_lots.save', v, { tenderId: T, lotNo: 2, object: 'Non soumissionné', weBid: false })).id;
    await data('tender_lines.import', v, {
      tenderId: T,
      lotId: lot1,
      lines: [
        { designation: 'A', quantity: 1, unitPriceCentimes: 1000, vatRateBp: 2000 },
        { designation: 'B', quantity: 1, unitPriceCentimes: 1005, vatRateBp: 1000 },
      ],
    });
    await data('tender_lines.import', v, { tenderId: T, lotId: lot2, lines: [{ designation: 'C', quantity: 3, unitPriceCentimes: 99999, vatRateBp: 2000 }] });
    const lines = await data<{ totals: Row[] }>('tender_lines.list', v, { tenderId: T });
    const lot1Ttc = lines.totals.find((x) => x.lotId === lot1)!.ttcCentimes;
    expect(lot1Ttc).toBe(2005 + 200 + 101);
    const row = (await data<Page<Row>>('tenders.list', v, { search: { field: 'reference', text: 'BID-FIG' } })).rows[0]!;
    const got = await data<Row>('tenders.get', v, { tenderId: T });
    expect([row.bidTtcCentimes, got.bidTtcCentimes, got.bidHtCentimes, got.bidVatCentimes]).toEqual([lot1Ttc, lot1Ttc, 2005, 301]);
  });

  it('the shop phone is refused every tender op; B sees none of A', async () => {
    expect(await op('tenders.list', 'shop', {})).toEqual(refused('forbidden_role', 403));
    expect(await op('guarantees.list', 'shop', {})).toEqual(refused('forbidden_role', 403));
    expect((await data<Page<Row>>('tenders.list', tok(B, 'owner'), {})).rows.every((r) => r.reference === 'B')).toBe(true);
    expect((await data<Page<Row>>('guarantees.list', tok(B, 'owner'), {})).total).toBe(0);
  });
});
