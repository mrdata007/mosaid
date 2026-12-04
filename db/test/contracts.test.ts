// 0130 / 0131 (MP3a): contracts — creation (frozen amounts, terms from the CCAG-T set, définitive
// caution rounded UP to the dirham, project + Drive folder), made from a won tender, frozen price
// lines, the terms check (self-approval refused), rights per role, the company wall, the deadline
// (hand-checked 2026-05-09), statuses from the orders of service, avenants and the current amount,
// receptions and the release of guarantees. Made-up figures only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';
import { approveTerms, createContract, M001_LINES, seedContractsCo, type ContractsCo } from './fixtures/contracts.js';

let t: TestDb;
let A: ContractsCo;
let B: ContractsCo;

const admin = <R>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R & Record<string, unknown>>(sql, params));
const contractRow = async (id: string) =>
  (
    await admin<{ status: string; ht: string; vat: string; ttc: string; terms_rev: number; project_id: string; drive_folder_id: string | null }>(
      `SELECT status, initial_ht_centimes::text AS ht, initial_vat_centimes::text AS vat, initial_ttc_centimes::text AS ttc, terms_rev,
              project_id::text, drive_folder_id::text
         FROM contracts WHERE id = $1`,
      [id],
    )
  )[0]!;
const guarantees = (contract: string) =>
  admin<{ id: string; kind: string; status: string; amount: string; setup: string | null; rel: string | null }>(
    `SELECT id::text, kind, status, amount_centimes::text AS amount, expected_setup_on::text AS setup, expected_release_on::text AS rel
       FROM guarantees WHERE contract_id = $1 ORDER BY kind`,
    [contract],
  );
const so = (contract: string, fields: object, id: string | null = null) =>
  A.val<string>(A.as('ventes'), 'SELECT app.service_order_save($1, $2, $3::jsonb)::text AS v', [contract, id, JSON.stringify(fields)]);
const deadline = (contract: string, asOf: string | null) =>
  t.asUser(A.as('checker'), (q) =>
    q<{ start_on: string; stopped_days: number; extension_days: number; planned_end: string; days_late: number }>(
      `SELECT start_on::text, stopped_days, extension_days, planned_end::text, days_late FROM app.contract_deadline($1, $2::date)`,
      [contract, asOf],
    ),
  );

beforeAll(async () => {
  t = await createTestDb();
  A = await seedContractsCo(t, 'MP3K A');
  B = await seedContractsCo(t, 'MP3K B');
});

afterAll(async () => {
  await t.db.close();
});

describe('create', () => {
  let K = '';

  it('M-001: initial HT 29 000 000 / VAT 5 800 000 / TTC 34 800 000, public, notifie, CCAG-T terms', async () => {
    const ev = crypto.randomUUID();
    K = await createContract(t, A, { number: 'M-001' }, A.as('ventes'), ev);
    expect(await createContract(t, A, { number: 'M-001' }, A.as('ventes'), ev)).toBe(K);
    await expect(createContract(t, A, { number: 'M-002' }, A.as('ventes'), ev)).rejects.toThrow('invalid_event');
    const k = await contractRow(K);
    expect(k).toMatchObject({ status: 'notifie', ht: '29000000', vat: '5800000', ttc: '34800000', terms_rev: 1 });
    const terms = await admin<Record<string, unknown>>(
      `SELECT client_kind, term_set, caution_definitive_bp, caution_definitive_days, retenue_bp, retenue_cap_bp, retenue_basis,
              penalty_per_day_millionths, penalty_cap_bp, payment_days, guarantee_months, payment_decree, revision_vat_rate_bp
         FROM contracts WHERE id = $1`,
      [K],
    );
    expect(terms[0]).toEqual({
      client_kind: 'public', term_set: 'travaux_ccag_t_2016', caution_definitive_bp: 300, caution_definitive_days: 20, retenue_bp: 1000,
      retenue_cap_bp: 700, retenue_basis: 'ttc', penalty_per_day_millionths: 1000, penalty_cap_bp: 800, payment_days: 60, guarantee_months: 12,
      payment_decree: true, revision_vat_rate_bp: 2000,
    });
  });

  it('caution définitive prepared a_constituer: 3 % of 34 800 000 = 1 044 000, set up by 2026-01-25', async () => {
    expect(await guarantees(K)).toEqual([expect.objectContaining({ kind: 'definitive', status: 'a_constituer', amount: '1044000', setup: '2026-01-25' })]);
  });

  it('the définitive is rounded UP to the dirham (3 % of 34 799 990 c = 1 043 999,7 c -> 1 044 000 c)', async () => {
    // 1 line 1 x 28 999 992 c HT at 20 % -> TTC 34 799 990; 3 % = 1 043 999.7 c -> up to 1 044 000 (10 440 DH).
    const K2 = await createContract(t, A, { lines: [{ designation: 'Forfait', quantity: 1, unit_price_centimes: 28_999_992, vat_rate_bp: 2000 }] });
    expect((await contractRow(K2)).ttc).toBe('34799990');
    expect((await guarantees(K2))[0]!.amount).toBe('1044000');
    // 1 x 1 000 c TTC 1 200 -> 36 c -> 100 c (one dirham).
    const K3 = await createContract(t, A, { lines: [{ designation: 'Petit', quantity: 1, unit_price_centimes: 1000, vat_rate_bp: 2000 }] });
    expect((await guarantees(K3))[0]!.amount).toBe('100');
  });

  it('owns a new project (its customer) and a Drive folder Marchés publics / 2026 / Marché M-001 with 7 sub-folders', async () => {
    const k = await contractRow(K);
    const p = await admin<{ name: string; customer: string }>('SELECT name, customer_id::text AS customer FROM projects WHERE id = $1', [k.project_id]);
    expect(p[0]).toEqual({ name: 'Marché M-001', customer: A.p.customer });
    const f = await admin<{ name: string; n: number }>(
      'SELECT f.name, (SELECT count(*)::int FROM drive_folders s WHERE s.parent_id = f.id) AS n FROM drive_folders f WHERE f.id = $1',
      [k.drive_folder_id],
    );
    expect(f[0]).toEqual({ name: 'Marché M-001', n: 7 });
  });

  it('the price lines are frozen for every role (immutable_row), the admin included', async () => {
    await expect(admin(`UPDATE contract_price_lines SET quantity = 1 WHERE contract_id = $1 AND kind = 'prix'`, [K])).rejects.toThrow('immutable_row');
    await expect(admin(`DELETE FROM contract_price_lines WHERE contract_id = $1`, [K])).rejects.toThrow('immutable_row');
    await expect(t.asUser(A.as('owner'), (q) => q(`UPDATE contract_price_lines SET designation = 'x'`))).rejects.toThrow(/permission denied/);
  });

  it('same number twice -> duplicate_document; no prix line -> invalid_event; a private customer -> private, no decree', async () => {
    await expect(createContract(t, A, { number: 'M-001' })).rejects.toThrow('duplicate_document');
    await expect(createContract(t, A, { lines: [{ kind: 'section', designation: 'S' }] })).rejects.toThrow('invalid_event');
    const P = await createContract(t, A, { client_kind: 'private' });
    const r = await admin<{ term_set: string; payment_decree: boolean | null }>('SELECT term_set, payment_decree FROM contracts WHERE id = $1', [P]);
    expect(r[0]).toEqual({ term_set: 'prive', payment_decree: null });
    await A.call(A.as('ventes'), `SELECT app.contract_update_terms($1, '{"payment_decree": true}'::jsonb)`, [P]);
    expect((await admin<{ d: boolean }>('SELECT payment_decree AS d FROM contracts WHERE id = $1', [P]))[0]!.d).toBe(false);
  });
});

describe('terms and their check', () => {
  it('any terms edit bumps terms_rev and supersedes the waiting check; the asker cannot approve his own', async () => {
    const K = await createContract(t, A);
    const c1 = await A.val<string>(A.as('admin'), 'SELECT app.contract_request_terms_check($1)::text AS v', [K]);
    await expect(A.call(A.as('admin'), 'SELECT app.decide_text_check($1, true)', [c1])).rejects.toThrow('forbidden_role');
    await A.call(A.as('ventes'), `SELECT app.contract_update_terms($1, '{"payment_days": 45}'::jsonb)`, [K]);
    expect((await contractRow(K)).terms_rev).toBe(2);
    const st = await admin<{ s: string }>('SELECT status::text AS s FROM text_checks WHERE id = $1', [c1]);
    expect(st[0]!.s).toBe('superseded');
    expect(await A.val<string>(A.as('checker'), `SELECT app.contract_check_state('contract_terms', $1) AS v`, [K])).toBe('none');
    await approveTerms(t, A, K);
    expect(await A.val<string>(A.as('checker'), `SELECT app.contract_check_state('contract_terms', $1) AS v`, [K])).toBe('approved');
    // The owner may approve his own (app._owner_may_self_approve).
    await A.call(A.as('ventes'), `SELECT app.contract_update_terms($1, '{"payment_days": 60}'::jsonb)`, [K]);
    const c2 = await A.val<string>(A.as('owner'), 'SELECT app.contract_request_terms_check($1)::text AS v', [K]);
    await A.call(A.as('owner'), 'SELECT app.decide_text_check($1, true)', [c2]);
  });

  it('a term set edit (contracts.manage) clears to_check; the checker cannot', async () => {
    await A.call(A.as('ventes'), `SELECT app.contract_term_set_save('fournitures', '{"payment_days": 60, "retenue_bp": 1000}'::jsonb)`);
    const r = await t.asUser(A.as('checker'), (q) =>
      q<{ payment_days: number; to_check: boolean }>(`SELECT payment_days, to_check FROM contract_term_sets WHERE key = 'fournitures'`),
    );
    expect(r[0]).toEqual({ payment_days: 60, to_check: false });
    await expect(A.call(A.as('checker'), `SELECT app.contract_term_set_save('services', '{"payment_days": 1}'::jsonb)`)).rejects.toThrow('forbidden_role');
  });
});

it('holds the independent service-order number of a restored contract', async () => {
  const contract = await createContract(t, A);
  const fields = { kind: 'approbation', notified_on: '2026-01-05' };
  await t.db.exec('CREATE SCHEMA numbering_recovery_hold');
  try {
    await expect(so(contract, fields)).rejects.toThrow('recovery_numbering_hold');
    expect(await admin('SELECT number FROM service_orders WHERE contract_id = $1', [contract])).toEqual([]);
  } finally {
    await t.db.exec('DROP SCHEMA numbering_recovery_hold');
  }
  const id = await so(contract, fields);
  expect(await admin('SELECT number FROM service_orders WHERE id = $1', [id])).toEqual([{ number: 1 }]);
});

describe('deadline (hand-checked)', () => {
  it('commencement 2026-01-15, 90 days -> 2026-04-14; arret 02-01 / reprise 02-11 (+10); prolongation 15 -> 2026-05-09', async () => {
    const K = await createContract(t, A);
    await so(K, { kind: 'approbation', notified_on: '2026-01-05' });
    expect((await contractRow(K)).status).toBe('notifie');
    await so(K, { kind: 'commencement', notified_on: '2026-01-05', effective_on: '2026-01-15' });
    expect((await contractRow(K)).status).toBe('en_cours');
    expect((await deadline(K, '2026-03-01'))[0]).toMatchObject({ start_on: '2026-01-15', planned_end: '2026-04-14', days_late: 0 });
    await so(K, { kind: 'arret', notified_on: '2026-02-01', effective_on: '2026-02-01' });
    expect((await contractRow(K)).status).toBe('ajourne');
    // Still stopped on 2026-02-05: 4 days so far.
    expect((await deadline(K, '2026-02-05'))[0]).toMatchObject({ stopped_days: 4, planned_end: '2026-04-18' });
    const rep = await so(K, { kind: 'reprise', notified_on: '2026-02-11', effective_on: '2026-02-11' });
    expect((await contractRow(K)).status).toBe('en_cours');
    await so(K, { kind: 'prolongation', notified_on: '2026-03-01', days: 15 });
    expect((await deadline(K, '2026-05-19'))[0]).toEqual({
      start_on: '2026-01-15', stopped_days: 10, extension_days: 15, planned_end: '2026-05-09', days_late: 10,
    });
    // An approved avenant adds its days.
    const av = await A.val<string>(A.as('ventes'), 'SELECT app.amendment_save($1, NULL, $2::jsonb)::text AS v', [
      K,
      JSON.stringify({ reason: 'Travaux en plus', amount_change_ht_centimes: 1_000_000, days_change: 5 }),
    ]);
    expect((await deadline(K, '2026-05-19'))[0]!.planned_end).toBe('2026-05-09');
    await A.call(A.as('ventes'), 'SELECT app.amendment_approve($1, $2::date)', [av, '2026-04-01']);
    expect((await deadline(K, '2026-05-19'))[0]!.planned_end).toBe('2026-05-14');
    // Removing the reprise puts the contract back to ajourne.
    await A.call(A.as('ventes'), 'SELECT app.service_order_delete($1)', [rep]);
    expect((await contractRow(K)).status).toBe('ajourne');
  });

  it('LOW 7: a provisional reception after as_of does not end the clock', async () => {
    const K = await createContract(t, A);
    await so(K, { kind: 'commencement', notified_on: '2026-01-05', effective_on: '2026-01-15' });
    await A.call(A.as('ventes'), `SELECT app.reception_save($1, 'provisoire', '{"reception_on": "2026-06-01"}'::jsonb)`, [K]);
    const ends = await t.asUser(A.as('checker'), (q) =>
      q<{ a: string; b: string }>(
        `SELECT (SELECT end_on::text FROM app.contract_deadline($1, '2026-03-01')) AS a, (SELECT end_on::text FROM app.contract_deadline($1, '2026-07-01')) AS b`,
        [K],
      ),
    );
    expect(ends[0]).toEqual({ a: '2026-03-01', b: '2026-06-01' });
  });

  it('machine checks: prolongation needs days, arret needs a commencement before it, no future notification', async () => {
    const K = await createContract(t, A);
    await expect(so(K, { kind: 'prolongation', notified_on: '2026-02-01' })).rejects.toThrow('invalid_event');
    await expect(so(K, { kind: 'arret', notified_on: '2026-02-01', effective_on: '2026-02-01' })).rejects.toThrow('invalid_date');
    await expect(so(K, { kind: 'autre', notified_on: '2099-01-01' })).rejects.toThrow('invalid_date');
    await expect(so(K, { kind: 'autre', notified_on: '2026-01-01' })).rejects.toThrow('invalid_date'); // before approval 2026-01-05
  });
});

describe('avenants and the current amount', () => {
  it('VAT computed at the revision rate; only approved ones count; approved = frozen', async () => {
    const K = await createContract(t, A);
    const av = await A.val<string>(A.as('ventes'), 'SELECT app.amendment_save($1, NULL, $2::jsonb)::text AS v', [
      K,
      JSON.stringify({ reason: 'Augmentation', amount_change_ht_centimes: 1_000_003 }),
    ]);
    const r = await admin<{ vat: string; ttc: string }>(
      'SELECT amount_change_vat_centimes::text AS vat, amount_change_ttc_centimes::text AS ttc FROM contract_amendments WHERE id = $1',
      [av],
    );
    expect(r[0]).toEqual({ vat: '200001', ttc: '1200004' });
    const cur = () =>
      t.asUser(A.as('checker'), (q) => q<{ ttc: string }>('SELECT ttc_centimes::text AS ttc FROM app.contract_current_amount($1)', [K]));
    expect((await cur())[0]!.ttc).toBe('34800000');
    await A.call(A.as('ventes'), 'SELECT app.amendment_approve($1, NULL)', [av]);
    expect((await cur())[0]!.ttc).toBe('36000004');
    await expect(A.call(A.as('ventes'), 'SELECT app.amendment_save($1, $2, $3::jsonb)', [K, av, '{"days_change": 1}'])).rejects.toThrow(
      'already_decided',
    );
  });

  it('#97: non-revisable contract with null revision_vat_rate_bp accepts 0 MAD time-extension avenant; non-zero still requires a VAT rate', async () => {
    const K = await createContract(t, A, {
      lines: [
        { price_no: '1', designation: 'Travaux', unit: 'm3', quantity: 100, unit_price_centimes: 5000, vat_rate_bp: 2000 },
        { price_no: '2', designation: 'Fournitures', unit: 'U', quantity: 10, unit_price_centimes: 10000, vat_rate_bp: 1000 },
      ],
    });
    const meta = await admin<{ revisable: boolean; rev_vat: number | null; complete: boolean }>(
      'SELECT revisable, revision_vat_rate_bp AS rev_vat, app._contract_terms_complete(c.*) AS complete FROM contracts c WHERE id = $1',
      [K],
    );
    expect(meta[0]).toEqual({ revisable: false, rev_vat: null, complete: true });
    await so(K, { kind: 'commencement', notified_on: '2026-01-05', effective_on: '2026-01-15' });
    const before = (await deadline(K, '2026-03-01'))[0]!;
    // 0 MAD time extension succeeds without any VAT rate, updates to signe, approves, and extends deadline.
    const av0 = await A.val<string>(A.as('ventes'), 'SELECT app.amendment_save($1, NULL, $2::jsonb)::text AS v', [
      K,
      JSON.stringify({ reason: 'Prolongation sans incidence financière', amount_change_ht_centimes: 0, days_change: 30 }),
    ]);
    const r0 = await admin<{ ht: string; vat: string; ttc: string; rate: number | null; days: number }>(
      'SELECT amount_change_ht_centimes::text AS ht, amount_change_vat_centimes::text AS vat, amount_change_ttc_centimes::text AS ttc, vat_rate_bp AS rate, days_change AS days FROM contract_amendments WHERE id = $1',
      [av0],
    );
    expect(r0[0]).toEqual({ ht: '0', vat: '0', ttc: '0', rate: null, days: 30 });
    await A.call(A.as('ventes'), 'SELECT app.amendment_save($1, $2, $3::jsonb)', [K, av0, JSON.stringify({ status: 'signe' })]);
    await A.call(A.as('ventes'), 'SELECT app.amendment_approve($1, $2::date)', [av0, '2026-02-01']);
    expect((await deadline(K, '2026-03-01'))[0]!.extension_days).toBe(before.extension_days + 30);

    // Non-zero (positive or negative) without vat_rate_bp is still refused (terms_incomplete).
    await expect(
      A.call(A.as('ventes'), 'SELECT app.amendment_save($1, NULL, $2::jsonb)', [
        K,
        JSON.stringify({ reason: 'Travaux en plus', amount_change_ht_centimes: 100_000 }),
      ]),
    ).rejects.toThrow('terms_incomplete');
    await expect(
      A.call(A.as('ventes'), 'SELECT app.amendment_save($1, NULL, $2::jsonb)', [
        K,
        JSON.stringify({ reason: 'Diminution', amount_change_ht_centimes: -50_000 }),
      ]),
    ).rejects.toThrow('terms_incomplete');

    // Non-zero with explicit vat_rate_bp succeeds and computes VAT/TTC.
    const avAmt = await A.val<string>(A.as('ventes'), 'SELECT app.amendment_save($1, NULL, $2::jsonb)::text AS v', [
      K,
      JSON.stringify({ reason: 'Travaux en plus', amount_change_ht_centimes: 100_000, vat_rate_bp: 1000 }),
    ]);
    const rAmt = await admin<{ ht: string; vat: string; ttc: string; rate: number | null }>(
      'SELECT amount_change_ht_centimes::text AS ht, amount_change_vat_centimes::text AS vat, amount_change_ttc_centimes::text AS ttc, vat_rate_bp AS rate FROM contract_amendments WHERE id = $1',
      [avAmt],
    );
    expect(rAmt[0]).toEqual({ ht: '100000', vat: '10000', ttc: '110000', rate: 1000 });

    // Editing a 0 MAD avenant to non-zero without a rate is refused; setting back to 0 zeroes VAT/TTC.
    const avEdit = await A.val<string>(A.as('ventes'), 'SELECT app.amendment_save($1, NULL, $2::jsonb)::text AS v', [
      K,
      JSON.stringify({ reason: 'Avenant éditable', days_change: 5 }),
    ]);
    await expect(
      A.call(A.as('ventes'), 'SELECT app.amendment_save($1, $2, $3::jsonb)', [K, avEdit, JSON.stringify({ amount_change_ht_centimes: 20_000 })]),
    ).rejects.toThrow('terms_incomplete');
    await A.call(A.as('ventes'), 'SELECT app.amendment_save($1, $2, $3::jsonb)', [
      K,
      avEdit,
      JSON.stringify({ amount_change_ht_centimes: 20_000, vat_rate_bp: 2000 }),
    ]);
    await A.call(A.as('ventes'), 'SELECT app.amendment_save($1, $2, $3::jsonb)', [
      K,
      avEdit,
      JSON.stringify({ amount_change_ht_centimes: 0, vat_rate_bp: null }),
    ]);
    const rEdit = await admin<{ ht: string; vat: string; ttc: string; rate: number | null }>(
      'SELECT amount_change_ht_centimes::text AS ht, amount_change_vat_centimes::text AS vat, amount_change_ttc_centimes::text AS ttc, vat_rate_bp AS rate FROM contract_amendments WHERE id = $1',
      [avEdit],
    );
    expect(rEdit[0]).toEqual({ ht: '0', vat: '0', ttc: '0', rate: null });
  });
});

describe('guarantees and receptions', () => {
  it('définitive active -> the won tender\'s active provisoire goes a_liberer; final reception -> définitive / retenue a_liberer', async () => {
    // A won tender with an active provisoire.
    const ventes = A.as('ventes');
    const T = await A.val<string>(ventes, 'SELECT app.tender_create_once($1, $2::jsonb)::text AS v', [
      crypto.randomUUID(),
      JSON.stringify({ reference: 'AO-K1', buyer_name: 'Commune', buyer_customer_id: A.p.customer, object: 'Mur', nature: 'travaux', caution_centimes: 50_000 }),
    ]);
    for (const l of M001_LINES) await A.call(ventes, 'SELECT app.tender_line_save($1, NULL, $2::jsonb)', [T, JSON.stringify(l)]);
    const prov = (await admin<{ id: string }>(`SELECT id::text FROM guarantees WHERE tender_id = $1`, [T]))[0]!.id;
    await A.call(ventes, 'SELECT app.guarantee_save($1, $2::jsonb)', [
      prov,
      JSON.stringify({ status: 'active', bank: 'Banque', reference: 'CP-1', issued_on: '2026-01-02' }),
    ]);
    await admin(
      `UPDATE tenders SET stage = 'gagne', submitted_at = now(), submitted_by = $2, submitted_rev = bid_rev, result_at = now(), go_decision = 'go',
              go_decided_by = $2, go_decided_at = now() WHERE id = $1`,
      [T, A.co.userIds.owner],
    );
    const K = await A.val<string>(ventes, 'SELECT app.contract_create_from_tender_once($1, $2, $3::jsonb)::text AS v', [
      crypto.randomUUID(),
      T,
      JSON.stringify({ number: 'M-T1', execution_days: 90, approval_notified_on: '2026-01-05' }),
    ]);
    expect((await contractRow(K)).ttc).toBe('34800000');
    const fold = await admin<{ c: string; t: string }>(
      'SELECT k.drive_folder_id::text AS c, t.drive_folder_id::text AS t FROM contracts k JOIN tenders t ON t.id = k.tender_id WHERE k.id = $1',
      [K],
    );
    expect(fold[0]!.c).toBe(fold[0]!.t);
    await expect(
      A.call(ventes, 'SELECT app.contract_create_from_tender_once($1, $2, $3::jsonb)', [crypto.randomUUID(), T, JSON.stringify({ number: 'M-T2', execution_days: 9 })]),
    ).rejects.toThrow('duplicate_document');
    // The définitive set up: amount = rule, else a reason.
    const def = (await guarantees(K))[0]!.id;
    await expect(
      A.call(ventes, 'SELECT app.contract_guarantee_save($1, $2, $3::jsonb)', [K, def, JSON.stringify({ amount_centimes: 1_000_000 })]),
    ).rejects.toThrow('invalid_amount');
    await A.call(ventes, 'SELECT app.contract_guarantee_save($1, $2, $3::jsonb)', [
      K,
      def,
      JSON.stringify({ status: 'active', bank: 'Banque', reference: 'CD-1', issued_on: '2026-01-20' }),
    ]);
    const p = await admin<{ s: string }>('SELECT status AS s FROM guarantees WHERE id = $1', [prov]);
    expect(p[0]!.s).toBe('a_liberer');
    const act = await admin<{ n: number }>(`SELECT count(*)::int AS n FROM record_activities WHERE record_type = 'tender' AND record_id = $1`, [T]);
    expect(act[0]!.n).toBe(1);
    // A retenue caution (retenue replaced): its rule = the cap 2 436 000.
    await A.call(ventes, `SELECT app.contract_update_terms($1, '{"retenue_replaced_by_caution": true}'::jsonb)`, [K]);
    const ret = (await guarantees(K)).find((g) => g.kind === 'retenue')!;
    expect(ret).toMatchObject({ status: 'a_constituer', amount: '2436000' });
    await A.call(ventes, 'SELECT app.contract_guarantee_save($1, $2, $3::jsonb)', [
      K,
      ret.id,
      JSON.stringify({ status: 'active', bank: 'Banque', reference: 'RG-1', issued_on: '2026-02-01' }),
    ]);
    // Receptions: definitive before provisoire refused; dates in order.
    await expect(A.call(ventes, `SELECT app.reception_save($1, 'definitive', '{"reception_on": "2026-06-01"}'::jsonb)`, [K])).rejects.toThrow(
      'invalid_transition',
    );
    await so(K, { kind: 'commencement', notified_on: '2026-01-05', effective_on: '2026-01-15' });
    await A.call(ventes, `SELECT app.reception_save($1, 'provisoire', '{"reception_on": "2026-04-10"}'::jsonb)`, [K]);
    expect((await contractRow(K)).status).toBe('recu_provisoire');
    await expect(A.call(ventes, `SELECT app.reception_save($1, 'definitive', '{"reception_on": "2026-04-01"}'::jsonb)`, [K])).rejects.toThrow(
      'invalid_date',
    );
    await A.call(ventes, `SELECT app.reception_save($1, 'definitive', '{"reception_on": "2026-11-01"}'::jsonb)`, [K]);
    expect((await contractRow(K)).status).toBe('recu_definitif');
    expect((await guarantees(K)).map((g) => [g.kind, g.status, g.rel])).toEqual([
      ['definitive', 'a_liberer', '2026-11-01'],
      ['retenue', 'a_liberer', '2026-11-01'],
    ]);
    const mainlevee = await admin<{ s: string }>(`SELECT summary AS s FROM record_activities WHERE record_type = 'public_contract' AND record_id = $1`, [K]);
    expect(mainlevee.map((r) => r.s)).toEqual(['Demander la mainlevée']);
    // The 0068 status moves work on a contract guarantee (tenders.manage).
    await A.call(ventes, 'SELECT app.guarantee_request_release($1, $2::date)', [def, '2026-11-02']);
    await A.call(ventes, 'SELECT app.guarantee_mark_released($1, $2::date)', [def, '2026-11-10']);
    expect((await guarantees(K))[0]!.status).toBe('liberee');
    // Soldé.
    await A.call(ventes, `SELECT app.contract_set_status($1, 'solde', NULL)`, [K]);
    await expect(A.call(ventes, `SELECT app.contract_update_terms($1, '{"payment_days": 1}'::jsonb)`, [K])).rejects.toThrow('already_decided');
  });

  it('a tender not won -> invalid_transition', async () => {
    const T = await A.val<string>(A.as('ventes'), 'SELECT app.tender_create_once($1, $2::jsonb)::text AS v', [
      crypto.randomUUID(),
      JSON.stringify({ reference: 'AO-K2', buyer_name: 'C', buyer_customer_id: A.p.customer, object: 'O', nature: 'travaux' }),
    ]);
    await expect(
      A.call(A.as('ventes'), 'SELECT app.contract_create_from_tender_once($1, $2, $3::jsonb)', [crypto.randomUUID(), T, JSON.stringify({ number: 'X', execution_days: 9 })]),
    ).rejects.toThrow('invalid_transition');
  });
});

describe('rights per role', () => {
  it('view / manage / post: ventes manages, checker reads only, roles without contracts.view get forbidden_role', async () => {
    const K = await createContract(t, A);
    // checker: reads, cannot write.
    const rows = await t.asUser(A.as('checker'), (q) => q<{ id: string }>('SELECT id::text FROM contracts WHERE id = $1', [K]));
    expect(rows).toHaveLength(1);
    await expect(createContract(t, A, {}, A.as('checker'))).rejects.toThrow('forbidden_role');
    await expect(A.call(A.as('checker'), `SELECT app.contract_update($1, '{"object": "x"}'::jsonb)`, [K])).rejects.toThrow('forbidden_role');
    await expect(A.call(A.as('checker'), 'SELECT app.service_order_save($1, NULL, $2::jsonb)', [K, '{}'])).rejects.toThrow('forbidden_role');
    // Without contracts.view: forbidden_role on reads, nothing through RLS.
    for (const role of ['achats', 'finance', 'production', 'worker'] as const) {
      await expect(A.call(A.as(role), 'SELECT * FROM app.contract_deadline($1, NULL)', [K])).rejects.toThrow('forbidden_role');
      await expect(A.call(A.as(role), 'SELECT * FROM app.public_payments()')).rejects.toThrow('forbidden_role');
      await expect(A.call(A.as(role), `SELECT app.chatter_require('public_contract', $1, false)`, [K])).rejects.toThrow('forbidden_role');
      expect(await t.asUser(A.as(role), (q) => q('SELECT id FROM contracts'))).toEqual([]);
    }
    // contracts.post is admin's (and the owner's), not ventes'.
    const has = (role: 'admin' | 'ventes' | 'checker', code: string) =>
      A.val<boolean>(A.as(role), 'SELECT app.has_permission($1) AS v', [code]);
    expect([await has('admin', 'contracts.post'), await has('ventes', 'contracts.post'), await has('ventes', 'contracts.manage'), await has('checker', 'contracts.manage')]).toEqual([
      true,
      false,
      true,
      false,
    ]);
    // Chatter on a contract: readable with contracts.view.
    await A.call(A.as('checker'), `SELECT app.chatter_require('public_contract', $1, false)`, [K]);
  });
});

describe('company wall', () => {
  it("B sees none of A's contract rows and gets not_found on A's ids", async () => {
    const K = await createContract(t, A);
    await so(K, { kind: 'commencement', notified_on: '2026-01-05', effective_on: '2026-01-15' });
    await A.call(A.as('ventes'), 'SELECT app.amendment_save($1, NULL, $2::jsonb)', [K, JSON.stringify({ reason: 'R' })]);
    for (const table of ['contracts', 'contract_price_lines', 'contract_term_sets', 'service_orders', 'contract_amendments', 'contract_receptions',
                         'payment_clocks', 'payment_clock_suspensions']) {
      const rows = await t.asUser(B.as('owner'), (q) =>
        q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE company_id = $1`, [A.co.companyId]),
      );
      expect([table, rows[0]!.n]).toEqual([table, 0]);
    }
    const ownSets = await t.asUser(B.as('owner'), (q) => q<{ n: number }>('SELECT count(*)::int AS n FROM contract_term_sets'));
    expect(ownSets[0]!.n).toBe(4);
    const own = B.as('owner');
    await expect(B.call(own, `SELECT app.contract_update($1, '{"object": "x"}'::jsonb)`, [K])).rejects.toThrow('not_found');
    await expect(B.call(own, `SELECT app.contract_update_terms($1, '{}'::jsonb)`, [K])).rejects.toThrow('not_found');
    await expect(B.call(own, 'SELECT app.contract_request_terms_check($1)', [K])).rejects.toThrow('not_found');
    await expect(B.call(own, 'SELECT app.service_order_save($1, NULL, $2::jsonb)', [K, '{}'])).rejects.toThrow('not_found');
    await expect(B.call(own, `SELECT app.reception_save($1, 'provisoire', '{}'::jsonb)`, [K])).rejects.toThrow('not_found');
    await expect(B.call(own, `SELECT app.chatter_require('public_contract', $1, false)`, [K])).rejects.toThrow('not_found');
    expect(await t.asUser(own, (q) => q('SELECT * FROM app.contract_deadline($1, NULL)', [K]))).toEqual([]);
    expect(await t.asUser(own, (q) => q('SELECT * FROM app.contract_current_amount($1)', [K]))).toEqual([]);
    // A's customer cannot be used by B.
    await expect(createContract(t, B, { customer_id: A.p.customer }, B.as('owner'))).rejects.toThrow('not_found');
  });
});
