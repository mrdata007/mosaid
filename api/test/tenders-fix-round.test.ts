// Real-tenders test fixes through the API (2026-11-20).
// - checks.waiting / checks.get no longer answer 500 once a contract_terms or decompte_approved check waits (the
//   contract's CheckSubjectType lacked them: the strict output turned the owner's whole "À vérifier" list blank);
//   every subject type the database accepts is in the contract enum (read from the live CHECK constraint).
// - tenders.set_buyer (0214) and the new tenders.get fields (buyerCustomerName, contractId, openingPlace, agrements,
//   variant). The figures and rules in detail: db/test/tenders-fix-round.test.ts.
// Made-up test values only.
import { CheckSubjectType } from '@erp/contract';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role, SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { createContract, seedContractsCo, type ContractsCo } from '../../db/test/fixtures/contracts.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let c: ContractsCo;
let A: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const x = contexts.get(token);
  return x ? { ...x, pinVerifiedAt: new Date() } : null;
};
const tok = (role: Role) => {
  const k = `${A.companyId}.${role}`;
  contexts.set(k, { userId: A.userIds[role], companyId: A.companyId, deviceId: A.deviceId, isShop: false });
  return k;
};
async function call(op: string, token: string, payload: unknown): Promise<{ status: number; body: { data?: unknown; code?: string } }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${op}`, headers: bearer(token), payload: payload as Record<string, unknown> });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}

beforeAll(async () => {
  t = await createTestDb();
  c = await seedContractsCo(t, 'Fix round API');
  A = c.co;
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('the Checker list with Marchés MP3 subjects', () => {
  it('every subject type of the text_checks CHECK constraint is in the contract CheckSubjectType', async () => {
    const r = await t.asAdmin((q) =>
      q<{ def: string }>(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'text_checks_subject_type_check'`),
    );
    expect(r).toHaveLength(1);
    const inDb = [...r[0]!.def.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!).sort();
    expect(inDb.length).toBeGreaterThanOrEqual(11);
    expect([...CheckSubjectType.options].sort()).toEqual(inDb);
  });

  it('a waiting contract_terms and decompte_approved check: checks.waiting 200 lists them, checks.get 200', async () => {
    const K = await createContract(t, c);
    const termsCheck = await c.val<string>(c.as('ventes'), 'SELECT app.contract_request_terms_check($1)::text AS v', [K]);
    // A décompte check row as 0132 writes it (the décompte itself is not needed by the list).
    const dc = await t.asAdmin((q) =>
      q<{ id: string }>(
        `INSERT INTO text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, requested_by)
         VALUES ($1, 'decompte_approved', $2, 1, '{}'::jsonb, $3) RETURNING id::text AS id`,
        [A.companyId, randomUUID(), A.userIds.ventes],
      ),
    );
    for (const role of ['checker', 'owner'] as const) {
      const w = await call('checks.waiting', tok(role), {});
      expect(w.status).toBe(200);
      const rows = w.body.data as { id: string; subjectType: string }[];
      expect(rows.find((x) => x.id === termsCheck)?.subjectType).toBe('contract_terms');
      expect(rows.find((x) => x.id === dc[0]!.id)?.subjectType).toBe('decompte_approved');
    }
    const g = await call('checks.get', tok('checker'), { checkId: termsCheck });
    expect(g.status).toBe(200);
    expect((g.body.data as { subjectType: string; subjectId: string }).subjectType).toBe('contract_terms');
    // And it can be approved through the API (by someone other than the asker).
    expect((await call('checks.decide', tok('checker'), { checkId: termsCheck, approve: true })).status).toBe(200);
    const k = await call('contracts.get', tok('checker'), { contractId: K });
    expect((k.body.data as { termsCheckState: string }).termsCheckState).toBe('approved');
  });
});

describe('tenders.set_buyer and the tender header', () => {
  it('link, read back with the name; contractId null; opening place / agréments / variante round-trip; refusals', async () => {
    const ventes = tok('ventes');
    const created = await call('tenders.create', ventes, {
      clientEventId: randomUUID(),
      reference: 'AO-FX-API',
      buyerName: 'Commune Test',
      object: 'Mur',
      nature: 'fournitures',
      openingPlace: 'Salle des fêtes',
      agrements: 'D18',
      variant: true,
    });
    expect(created.status).toBe(200);
    const T = (created.body.data as { id: string }).id;
    expect(await call('tenders.set_buyer', ventes, { tenderId: T, customerId: c.p.customer })).toEqual({ status: 200, body: { data: { ok: true } } });
    const g = (await call('tenders.get', ventes, { tenderId: T })).body.data as Record<string, unknown>;
    expect(g).toMatchObject({
      buyerCustomerId: c.p.customer,
      buyerCustomerName: expect.any(String),
      contractId: null,
      openingPlace: 'Salle des fêtes',
      agrements: 'D18',
      variant: true,
      papersTotal: expect.any(Number),
    });
    // 0216: a supplies tender gets the fournitures papers.
    const papers = (await call('tender_requirements.list', ventes, { tenderId: T })).body.data as { rows: unknown[] };
    expect(papers.rows).toHaveLength(10);
    expect((await call('tenders.set_buyer', ventes, { tenderId: T, customerId: randomUUID() })).body).toEqual({ code: 'not_found' });
    expect((await call('tenders.set_buyer', tok('checker'), { tenderId: T, customerId: null })).body).toEqual({ code: 'forbidden_role' });
    expect((await call('tenders.set_buyer', ventes, { tenderId: T, customerId: null })).status).toBe(200);
  });
});

describe('tenders.calendar (Échéances)', () => {
  it('open tenders keep their dates; a cancelled (no-go) one drops out; a filed one keeps only its opening', async () => {
    const ventes = tok('ventes');
    const mk = async (reference: string) =>
      ((await call('tenders.create', ventes, {
        clientEventId: randomUUID(),
        reference,
        buyerName: 'Commune Test',
        object: 'Mur',
        nature: 'travaux',
        submissionDeadline: '2031-03-10T10:00',
        openingAt: '2031-03-12T10:00',
      })).body.data as { id: string }).id;
    const open = await mk('AO-CAL-1');
    const dead = await mk('AO-CAL-2');
    const filed = await mk('AO-CAL-3');
    expect((await call('tenders.cancel', ventes, { tenderId: dead, reason: 'No-go' })).status).toBe(200);
    await t.asAdmin((q) => q(`UPDATE tenders SET stage = 'depose', submitted_at = now(), submitted_by = $2, submitted_rev = bid_rev WHERE id = $1`, [filed, A.userIds.owner]));
    const r = await call('tenders.calendar', ventes, { from: '2031-03-01', to: '2031-03-31' });
    expect(r.status).toBe(200);
    const ev = (r.body.data as { kind: string; tenderId: string }[]).map((e) => `${e.tenderId === open ? 'open' : e.tenderId === dead ? 'dead' : 'filed'}:${e.kind}`);
    expect(ev.sort()).toEqual(['filed:opening', 'open:opening', 'open:submission_deadline']);
  });

  it('G9: every event carries the J-n rule of the tenders (app.deadline_chip, Casablanca day); a date-only release counts until its day ends', async () => {
    const ventes = tok('ventes');
    const T = ((await call('tenders.create', ventes, {
      clientEventId: randomUUID(),
      reference: 'AO-CAL-G9',
      buyerName: 'Commune Test',
      object: 'Mur',
      nature: 'travaux',
      submissionDeadline: '2031-03-10T10:00',
    })).body.data as { id: string }).id;
    // a deadline in 5 days, a site visit a minute ago, a caution released today (date only)
    await t.asAdmin((q) => q(`UPDATE tenders SET submission_deadline = now() + interval '5 days', site_visit_at = now() - interval '1 minute' WHERE id = $1`, [T]));
    await t.asAdmin((q) =>
      q(
        `INSERT INTO guarantees (company_id, tender_id, kind, form, amount_centimes, status, issued_on, expected_release_on, created_by)
         VALUES ($1, $2, 'autre', 'depot', 100000, 'active', (now() AT TIME ZONE 'Africa/Casablanca')::date, (now() AT TIME ZONE 'Africa/Casablanca')::date, $3)`,
        [A.companyId, T, A.userIds.owner],
      ),
    );
    // the database's own rule on the same instants
    const [want] = await t.asAdmin((q) =>
      q<{ dl: number; dc: string; vl: number; vc: string; today: string; from: string; to: string }>(
        `SELECT d.days_left AS dl, d.chip AS dc, v.days_left AS vl, v.chip AS vc,
                (now() AT TIME ZONE 'Africa/Casablanca')::date::text AS today,
                ((now() AT TIME ZONE 'Africa/Casablanca')::date - 1)::text AS "from",
                ((now() AT TIME ZONE 'Africa/Casablanca')::date + 10)::text AS "to"
           FROM tenders x CROSS JOIN LATERAL app.deadline_chip(x.submission_deadline, true) d
                CROSS JOIN LATERAL app.deadline_chip(x.site_visit_at, true) v
          WHERE x.id = $1`,
        [T],
      ),
    );
    const r = await call('tenders.calendar', ventes, { from: want!.from, to: want!.to });
    expect(r.status).toBe(200);
    const mine = (r.body.data as { kind: string; tenderId: string; day: string; daysLeft: number; chip: string }[]).filter((e) => e.tenderId === T);
    const by = (kind: string) => mine.find((e) => e.kind === kind);
    expect(by('submission_deadline')).toMatchObject({ daysLeft: want!.dl, chip: want!.dc });
    expect(want!.dc).toBe('orange');
    expect(by('site_visit')).toMatchObject({ daysLeft: want!.vl, chip: 'grey' });
    expect(by('guarantee_release')).toMatchObject({ day: want!.today, daysLeft: 0, chip: 'red' });
  });
});
