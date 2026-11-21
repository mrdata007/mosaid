// Ledger Task 11 (0239): manual entries, reversal, opening balance, per-partner check.
// Plan: docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md (Task 11, D5 "Manual entries and partner accounts").
// Made-up amounts, fixed past dates. Company A is live; B is another live company (isolation); O is off.
// The receivables / payables rows already count manual partner lines on the expected side (0243 as of this branch):
// the bad-debt and supplier cases below assert it ("0243 manual-partner effect").
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type Role, type SeededCompany, type SeededPartners } from '../src/seed.js';
import { createTestDb, expectLedgerClean, ledgerOn, lockPeriodForTest, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let O: SeededCompany;
let PA: SeededPartners;
let PB: SeededPartners;

const as = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId });

interface L {
  account: string;
  debit?: number;
  credit?: number;
  customer_id?: string;
  supplier_id?: string;
  label?: string;
}
const dr = (account: string, debit: number, extra: Partial<L> = {}): L => ({ account, debit, ...extra });
const cr = (account: string, credit: number, extra: Partial<L> = {}): L => ({ account, credit, ...extra });

async function post(ctx: UserCtx, event: string, journal: string, date: string, lines: L[], label = 'Test', ref = ''): Promise<string> {
  const r = await t.asUser(ctx, (q) =>
    q<{ id: string }>(`SELECT app.post_ledger_entry_once($1, $2, $3::date, $4, $5, $6::jsonb)::text AS id`, [
      event, journal, date, label, ref, JSON.stringify(lines),
    ]),
  );
  return r[0]!.id;
}
async function reverse(ctx: UserCtx, event: string, entryId: string, date: string, reason = 'Erreur'): Promise<string> {
  const r = await t.asUser(ctx, (q) =>
    q<{ id: string }>(`SELECT app.reverse_ledger_entry_once($1, $2, $3::date, $4)::text AS id`, [event, entryId, date, reason]),
  );
  return r[0]!.id;
}
async function rows<T extends object>(sql: string, params: unknown[] = []): Promise<T[]> {
  return t.asAdmin((q) => q<T>(sql, params));
}
async function lines(entryId: string): Promise<string[]> {
  const r = await rows<{ dr: string; cr: string; code: string }>(
    `SELECT l.debit_centimes::text AS dr, l.credit_centimes::text AS cr, a.code
       FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY l.line_no`,
    [entryId],
  );
  return r.map((x) => (Number(x.dr) > 0 ? `Dr ${x.code} ${x.dr}` : `Cr ${x.code} ${x.cr}`)).sort();
}
async function entry(id: string) {
  return (
    await rows<{ origin: string; journal: string; reverses_id: string | null; entry_date: string; label: string; source_type: string }>(
      `SELECT e.origin, j.code AS journal, e.reverses_id::text, e.entry_date::text, e.label, e.source_type
         FROM ledger_entries e JOIN ledger_journals j ON j.id = e.journal_id WHERE e.id = $1`,
      [id],
    )
  )[0]!;
}
async function check(ctx: UserCtx, code: string): Promise<{ expected: number; actual: number; diff: number }> {
  const r = await t.asUser(ctx, (q) =>
    q<{ e: string; a: string; d: string }>(
      `SELECT expected_centimes::text AS e, actual_centimes::text AS a, diff_centimes::text AS d FROM app.ledger_checks() WHERE code = $1`,
      [code],
    ),
  );
  return { expected: Number(r[0]!.e), actual: Number(r[0]!.a), diff: Number(r[0]!.d) };
}
async function fails(p: Promise<unknown>, code: string): Promise<void> {
  await expect(p).rejects.toThrow(new RegExp(code));
}
const countEntries = async (company: string): Promise<number> =>
  Number((await rows<{ n: string }>('SELECT count(*)::text AS n FROM ledger_entries WHERE company_id = $1', [company]))[0]!.n);

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Manual A');
  B = await seedCompany(t, 'Manual B');
  O = await seedCompany(t, 'Manual Off');
  PA = await seedPartners(t, A);
  PB = await seedPartners(t, B);
  await ledgerOn(t, A.companyId);
  await ledgerOn(t, B.companyId);
}, 300_000);

afterAll(async () => {
  await t.db.close();
});

describe('post_ledger_entry_once', () => {
  it('bank fees: Dr 6147 / Cr 5141 in BQ -> 1 entry, origin manual; same event again -> same id; other amount -> invalid_event', async () => {
    const ctx = as(A, 'owner');
    const ev = randomUUID();
    const before = await countEntries(A.companyId);
    const id = await post(ctx, ev, 'BQ', '2025-03-10', [dr('6147', 1500), cr('5141', 1500)], 'Frais bancaires mars', 'RL-03');
    expect(await lines(id)).toEqual(['Cr 5141 1500', 'Dr 6147 1500']);
    const e = await entry(id);
    expect(e).toMatchObject({ origin: 'manual', journal: 'BQ', entry_date: '2025-03-10', source_type: 'ledger_manual' });
    expect(e.label).toContain('Frais bancaires mars');
    expect(e.label).toContain('RL-03');
    expect(await post(ctx, ev, 'BQ', '2025-03-10', [dr('6147', 1500), cr('5141', 1500)], 'Frais bancaires mars', 'RL-03')).toBe(id);
    await fails(post(ctx, ev, 'BQ', '2025-03-10', [dr('6147', 1600), cr('5141', 1600)], 'Frais bancaires mars', 'RL-03'), 'invalid_event');
    expect(await countEntries(A.companyId)).toBe(before + 1);
    await expectLedgerClean(t, ctx);
  });

  it('opening balance in AN: 2340 / 5141 / 1111 / 8900 -> posted, origin opening', async () => {
    const ctx = as(A, 'owner');
    const id = await post(ctx, randomUUID(), 'AN', '2025-01-02', [dr('2340', 500000), dr('5141', 120000), cr('1111', 300000), cr('8900', 320000)], "Bilan d'ouverture");
    expect((await entry(id)).origin).toBe('opening');
    expect((await entry(id)).journal).toBe('AN');
    expect(await lines(id)).toEqual(['Cr 1111 300000', 'Cr 8900 320000', 'Dr 2340 500000', 'Dr 5141 120000']);
  });

  it('a line on a control account (3111 stock, 5161 cash, 51111 cheques, 3425 notes) -> control_account, nothing written', async () => {
    const ctx = as(A, 'owner');
    const before = await countEntries(A.companyId);
    for (const code of ['3111', '5161', '51111', '3425']) {
      await fails(
        post(ctx, randomUUID(), 'OD', '2025-03-11', [dr(code, 1000, code === '3425' ? { customer_id: PA.customer } : {}), cr('7111', 1000)]),
        'control_account',
      );
    }
    expect(await countEntries(A.companyId)).toBe(before);
  });

  it('bad debt: Dr 6182 / Cr 3421 with the customer -> posted; receivables check stays 0 (0243 manual-partner effect); by_partner shows the line', async () => {
    const ctx = as(A, 'owner');
    const id = await post(ctx, randomUUID(), 'OD', '2025-03-12', [dr('6182', 50000), cr('3421', 50000, { customer_id: PA.customer })], 'Créance irrécouvrable');
    expect(await lines(id)).toEqual(['Cr 3421 50000', 'Dr 6182 50000']);
    expect(await check(ctx, 'receivables')).toEqual({ expected: -50000, actual: -50000, diff: 0 });
    const bp = await t.asUser(ctx, (q) =>
      q<{ partner_kind: string; partner_id: string; ledger_centimes: string; manual_centimes: string; documents_centimes: string }>(
        `SELECT partner_kind, partner_id::text, ledger_centimes::text, manual_centimes::text, documents_centimes::text
           FROM app.ledger_checks_by_partner() WHERE partner_id = $1`,
        [PA.customer],
      ),
    );
    expect(bp).toEqual([
      { partner_kind: 'customer', partner_id: PA.customer, ledger_centimes: '-50000', manual_centimes: '-50000', documents_centimes: '0' },
    ]);
    await fails(post(ctx, randomUUID(), 'OD', '2025-03-12', [dr('6182', 50000), cr('3421', 50000)], 'Sans client'), 'invalid_event');
    await expectLedgerClean(t, ctx);
  });

  it('a supplier line on 4411 with the supplier -> posted; payables check stays 0 (0243 manual-partner effect); a customer on a supplier account -> invalid_event', async () => {
    const ctx = as(A, 'owner');
    await post(ctx, randomUUID(), 'OD', '2025-03-13', [dr('4411', 20000, { supplier_id: PA.supplier }), cr('7181', 20000)], 'Abandon de dette fournisseur');
    expect(await check(ctx, 'payables')).toEqual({ expected: -20000, actual: -20000, diff: 0 });
    const bp = await t.asUser(ctx, (q) =>
      q<{ partner_kind: string; ledger_centimes: string; manual_centimes: string }>(
        `SELECT partner_kind, ledger_centimes::text, manual_centimes::text FROM app.ledger_checks_by_partner() WHERE partner_id = $1`,
        [PA.supplier],
      ),
    );
    expect(bp).toEqual([{ partner_kind: 'supplier', ledger_centimes: '-20000', manual_centimes: '-20000' }]);
    await fails(post(ctx, randomUUID(), 'OD', '2025-03-13', [dr('4411', 20000, { customer_id: PA.customer }), cr('7181', 20000)]), 'invalid_event');
    await expectLedgerClean(t, ctx);
  });

  it('a partner of another company -> not_found; a partner account in AN -> invalid_event (open items are opened through documents)', async () => {
    const ctx = as(A, 'owner');
    await fails(post(ctx, randomUUID(), 'OD', '2025-03-14', [dr('6182', 100), cr('3421', 100, { customer_id: PB.customer })]), 'not_found');
    await fails(post(ctx, randomUUID(), 'AN', '2025-03-14', [dr('3421', 100, { customer_id: PA.customer }), cr('8900', 100)]), 'invalid_event');
  });

  it('work in progress: Dr 3131 / Cr 7131 -> posted', async () => {
    const id = await post(as(A, 'owner'), randomUUID(), 'OD', '2025-03-15', [dr('3131', 7000), cr('7131', 7000)], 'Variation en cours');
    expect(await lines(id)).toEqual(['Cr 7131 7000', 'Dr 3131 7000']);
  });

  it('unbalanced -> unbalanced_entry; journal VT -> invalid_event; missing label / one line / future date -> invalid_event; bad amounts -> invalid_amount', async () => {
    const ctx = as(A, 'owner');
    await fails(post(ctx, randomUUID(), 'OD', '2025-03-16', [dr('6147', 1000), cr('5141', 900)]), 'unbalanced_entry');
    for (const j of ['VT', 'AC', 'CS', 'ST']) {
      await fails(post(ctx, randomUUID(), j, '2025-03-16', [dr('6147', 1000), cr('5141', 1000)]), 'invalid_event');
    }
    await fails(post(ctx, randomUUID(), 'OD', '2025-03-16', [dr('6147', 1000), cr('5141', 1000)], '  '), 'invalid_event');
    await fails(post(ctx, randomUUID(), 'OD', '2025-03-16', [dr('6147', 1000)]), 'invalid_event');
    await fails(post(ctx, randomUUID(), 'OD', '2099-01-01', [dr('6147', 1000), cr('5141', 1000)]), 'invalid_event');
    await fails(post(ctx, randomUUID(), 'OD', '2025-03-16', [dr('6147', 1000, { credit: 1000 }), cr('5141', 0)]), 'invalid_amount');
    await fails(post(ctx, randomUUID(), 'OD', '2025-03-16', [dr('6147', 1000), cr('5141', 1000), { account: '6147', debit: -5, credit: 0 }]), 'invalid_amount');
  });

  it('a date before books_start or in a locked month -> period_locked; a group account -> account_not_postable', async () => {
    const ctx = as(A, 'owner');
    await fails(post(ctx, randomUUID(), 'OD', '2024-12-31', [dr('6147', 1000), cr('5141', 1000)]), 'period_locked');
    await lockPeriodForTest(t, A.companyId, 2025, 6);
    await fails(post(ctx, randomUUID(), 'OD', '2025-06-10', [dr('6147', 1000), cr('5141', 1000)]), 'period_locked');
    await fails(post(ctx, randomUUID(), 'OD', '2025-07-10', [dr('614', 1000), cr('5141', 1000)]), 'account_not_postable');
  });

  it('office -> forbidden_role; the finance role may post; ledger off -> ledger_not_live', async () => {
    await fails(post(as(A, 'office'), randomUUID(), 'OD', '2025-03-17', [dr('6147', 1000), cr('5141', 1000)]), 'forbidden_role');
    const id = await post(as(A, 'finance'), randomUUID(), 'OD', '2025-03-17', [dr('6147', 1000), cr('5141', 1000)]);
    expect(id).toBeTruthy();
    await fails(post(as(O, 'owner'), randomUUID(), 'OD', '2025-03-17', [dr('6147', 1000), cr('5141', 1000)]), 'ledger_not_live');
  });

  it('no direct insert on ledger_entries for the app role', async () => {
    await expect(t.asUser(as(A, 'owner'), (q) => q(`INSERT INTO ledger_entries (company_id) VALUES ($1)`, [A.companyId]))).rejects.toThrow();
  });
});

describe('reverse_ledger_entry_once', () => {
  it('reverse the bank-fee entry -> mirror entry, reverses_id set, same journal; again -> already_reversed; a reversal cannot be reversed', async () => {
    const ctx = as(A, 'owner');
    const orig = await post(ctx, randomUUID(), 'BQ', '2025-04-02', [dr('6147', 2500), cr('5141', 2500)], 'Frais avril');
    const ev = randomUUID();
    const rev = await reverse(ctx, ev, orig, '2025-04-05', 'Saisie en double');
    expect(await lines(rev)).toEqual(['Cr 6147 2500', 'Dr 5141 2500']);
    const e = await entry(rev);
    expect(e).toMatchObject({ reverses_id: orig, journal: 'BQ', origin: 'manual', entry_date: '2025-04-05', source_type: 'ledger_reversal' });
    expect(e.label).toContain('Saisie en double');
    expect(await reverse(ctx, ev, orig, '2025-04-05', 'Saisie en double')).toBe(rev); // same event
    await fails(reverse(ctx, randomUUID(), orig, '2025-04-06', 'Encore'), 'already_reversed');
    await fails(reverse(ctx, randomUUID(), rev, '2025-04-06', "Annuler l'annulation"), 'invalid_event');
    await expectLedgerClean(t, ctx);
  });

  it('reversing a bad-debt entry keeps the partner tag and the receivables check at 0', async () => {
    const ctx = as(A, 'owner');
    const before = await check(ctx, 'receivables');
    const orig = await post(ctx, randomUUID(), 'OD', '2025-04-08', [dr('6182', 3000), cr('3421', 3000, { customer_id: PA.customer })], 'Créance');
    const rev = await reverse(ctx, randomUUID(), orig, '2025-04-09', 'Client a payé');
    const tags = await rows<{ customer: string | null }>(`SELECT customer_id::text AS customer FROM ledger_lines WHERE entry_id = $1 AND customer_id IS NOT NULL`, [rev]);
    expect(tags).toEqual([{ customer: PA.customer }]);
    const after = await check(ctx, 'receivables');
    expect(after.expected - before.expected).toBe(0);
    expect(after.diff).toBe(0);
  });

  it('an automatic entry is refused (invalid_event); an opening entry made by hand can be reversed', async () => {
    const ctx = as(A, 'owner');
    const ids = await rows<{ a: string; b: string }>(
      `SELECT (SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = '6147') AS a,
              (SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = '5141') AS b`,
      [A.companyId],
    );
    const auto = await rows<{ id: string }>(
      `SELECT app._ledger_post($1, 'OD', '2025-04-10'::date, '2025-04-10'::date, 'auto', 'test', $2::uuid, 'post', 'auto', $3::jsonb, 'refuse')::text AS id`,
      [A.companyId, randomUUID(), JSON.stringify([{ account_id: ids[0]!.a, debit: 100 }, { account_id: ids[0]!.b, credit: 100 }])],
    );
    await fails(reverse(ctx, randomUUID(), auto[0]!.id, '2025-04-11'), 'invalid_event');
    const opening = await post(ctx, randomUUID(), 'AN', '2025-04-12', [dr('2340', 1000), cr('8900', 1000)], 'Ouverture');
    const rev = await reverse(ctx, randomUUID(), opening, '2025-04-13', 'Mauvais montant');
    expect((await entry(rev)).origin).toBe('opening');
  });

  it('rules: reason required, date not before the entry nor in the future, locked month refused, unknown entry -> not_found', async () => {
    const ctx = as(A, 'owner');
    const orig = await post(ctx, randomUUID(), 'OD', '2025-05-02', [dr('6147', 400), cr('5141', 400)], 'Frais mai');
    await fails(reverse(ctx, randomUUID(), orig, '2025-05-03', '  '), 'invalid_event');
    await fails(reverse(ctx, randomUUID(), orig, '2025-05-01', 'Avant'), 'invalid_event');
    await fails(reverse(ctx, randomUUID(), orig, '2099-01-01', 'Futur'), 'invalid_event');
    await fails(reverse(ctx, randomUUID(), orig, '2025-06-03', 'Mois verrouillé'), 'period_locked');
    await fails(reverse(ctx, randomUUID(), randomUUID(), '2025-05-03', 'Inconnue'), 'not_found');
    // the failures wrote nothing: the entry can still be reversed
    expect(await reverse(ctx, randomUUID(), orig, '2025-05-03', 'Bon')).toBeTruthy();
  });

  it("office -> forbidden_role; B's owner on A's entry -> not_found; ledger off -> ledger_not_live", async () => {
    const orig = await post(as(A, 'owner'), randomUUID(), 'OD', '2025-05-05', [dr('6147', 400), cr('5141', 400)], 'Frais');
    await fails(reverse(as(A, 'office'), randomUUID(), orig, '2025-05-06'), 'forbidden_role');
    await fails(reverse(as(B, 'owner'), randomUUID(), orig, '2025-05-06'), 'not_found');
    await fails(reverse(as(O, 'owner'), randomUUID(), orig, '2025-05-06'), 'ledger_not_live');
  });

  it('reverses_id cannot be forged by a plain insert: only the reversal function sets it', async () => {
    const orig = await post(as(A, 'owner'), randomUUID(), 'OD', '2025-05-07', [dr('6147', 400), cr('5141', 400)], 'Frais');
    const jr = (await rows<{ id: string }>(`SELECT id::text FROM ledger_journals WHERE company_id = $1 AND code = 'OD'`, [A.companyId]))[0]!.id;
    await expect(
      rows(
        `INSERT INTO ledger_entries (company_id, journal_id, entry_date, doc_date, origin, source_type, source_id, source_event, label, total_centimes, reverses_id)
         VALUES ($1, $2, '2025-05-08', '2025-05-08', 'manual', 'ledger_reversal', $3, 'reverse', 'forged', 1, $4)`,
        [A.companyId, jr, randomUUID(), orig],
      ),
    ).rejects.toThrow(/invalid_event/);
  });
});

describe('AN date rule (verdict)', () => {
  it('AN in the first fiscal year posts and shows in the trial balance; AN from the start of year 2 on -> invalid_event; so does its reversal date', async () => {
    const ctx = as(A, 'owner');
    const id = await post(ctx, randomUUID(), 'AN', '2025-12-31', [dr('2340', 777), cr('8900', 777)], 'Ouverture tardive');
    const tb = await t.asUser(ctx, (q) =>
      q<{ account_code: string; closing_debit: string }>(
        `SELECT account_code, closing_debit::text FROM app.ledger_trial_balance('2025-01-01'::date, '2025-12-31'::date, NULL) WHERE account_code = '2340'`,
      ),
    );
    expect(tb.length).toBe(1);
    expect(Number(tb[0]!.closing_debit)).toBeGreaterThanOrEqual(777);
    await fails(post(ctx, randomUUID(), 'AN', '2026-01-01', [dr('2340', 5), cr('8900', 5)]), 'invalid_event');
    await fails(post(ctx, randomUUID(), 'AN', '2026-03-10', [dr('2340', 5), cr('8900', 5)]), 'invalid_event');
    await fails(reverse(ctx, randomUUID(), id, '2026-01-01', 'Trop tard'), 'invalid_event');
    expect(await reverse(ctx, randomUUID(), id, '2025-12-31', 'Dans l annee')).toBeTruthy();
  });
});

describe('reverses_id token (security read M1)', () => {
  it('no session variable has any effect; app_user cannot touch the token table', async () => {
    const ctx = as(A, 'owner');
    const orig = await post(ctx, randomUUID(), 'OD', '2025-05-09', [dr('6147', 400), cr('5141', 400)], 'Frais');
    const ev = randomUUID();
    const r = await t.asUser(ctx, async (q) => {
      await q(`SELECT set_config('app.ledger_reverses', $1, true)`, [`${orig}:1`]);
      return q<{ id: string }>(`SELECT app.post_ledger_entry_once($1, 'OD', '2025-05-09'::date, 'Autre', '', $2::jsonb)::text AS id`, [
        ev, JSON.stringify([dr('6147', 5), cr('5141', 5)]),
      ]);
    });
    expect((await entry(r[0]!.id)).reverses_id).toBeNull();
    await expect(t.asUser(ctx, (q) => q(`SELECT * FROM app.ledger_reversal_tokens`))).rejects.toThrow();
    await expect(t.asUser(ctx, (q) => q(`INSERT INTO app.ledger_reversal_tokens VALUES (1, gen_random_uuid(), $1)`, [orig]))).rejects.toThrow();
    expect(await rows(`SELECT 1 FROM app.ledger_reversal_tokens`)).toEqual([]); // consumed / never left behind
  });
});

describe('ledger_checks_by_partner', () => {
  it("needs ledger.view and returns only the caller's company", async () => {
    await expect(t.asUser(as(A, 'office'), (q) => q(`SELECT * FROM app.ledger_checks_by_partner()`))).rejects.toThrow(/forbidden_role/);
    const b = await t.asUser(as(B, 'owner'), (q) => q<{ partner_id: string }>(`SELECT partner_id::text FROM app.ledger_checks_by_partner()`));
    expect(b).toEqual([]);
  });

  it('as of a date: a manual line dated after it is not counted', async () => {
    const r = await t.asUser(as(A, 'owner'), (q) =>
      q<{ ledger_centimes: string }>(`SELECT ledger_centimes::text FROM app.ledger_checks_by_partner('2025-03-11') WHERE partner_id = $1`, [PA.customer]),
    );
    expect(r).toEqual([]);
  });
});
