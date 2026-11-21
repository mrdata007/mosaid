// 0103 (MP1b): amounts in French words (edge values hand-written: 21 / 71 / 80 / 81 / 91, "cents" /
// "quatre-vingts" plural only at the end or before million / milliard, "mille" invariable, "de dirhams"
// after million(s) / milliard(s)), the tender / guarantee list clock (app.record_activity_states),
// "vérification à refaire" (app.marches_check_redo) and Drive links to a tender / a guarantee (record
// rule: tenders.view; company wall). Test values only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
const admin = <R>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R & Record<string, unknown>>(sql, params));
const call = (c: UserCtx, sql: string, params: unknown[] = []) => t.asUser(c, (q) => q(sql, params));
const create = (c: UserCtx, fields: object) =>
  val<string>(c, 'SELECT app.tender_create_once($1, $2::jsonb)::text AS v', [crypto.randomUUID(), JSON.stringify(fields)]);
const line = (c: UserCtx, tender: string, fields: object, id: string | null = null) =>
  val<string>(c, 'SELECT app.tender_line_save($1, $2, $3::jsonb)::text AS v', [tender, id, JSON.stringify(fields)]);
const words = (n: number | bigint) => val<string>(as(A, 'worker'), 'SELECT app.number_in_words($1::bigint) AS v', [String(n)]);
const amount = (c: number | bigint) => val<string>(as(A, 'worker'), 'SELECT app.amount_in_words($1::bigint) AS v', [String(c)]);
async function doc(folderKey: string | null, folderId: string | null = null, co: SeededCompany = A): Promise<string> {
  const r = await admin<{ id: string }>(
    `INSERT INTO drive_documents (company_id, folder_id, name, owner_id)
     SELECT $1, f.id, $2, $3 FROM drive_folders f WHERE f.company_id = $1 AND (f.system_key = $4 OR f.id = $5::uuid) LIMIT 1
     RETURNING id::text AS id`,
    [co.companyId, `Récépissé ${crypto.randomUUID().slice(0, 8)}`, co.userIds.owner, folderKey, folderId],
  );
  return r[0]!.id;
}
const sees = async (c: UserCtx, d: string) => (await val<number>(c, 'SELECT count(*)::int AS v FROM drive_documents WHERE id = $1', [d])) === 1;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'BTP A');
  B = await seedCompany(t, 'BTP B');
  await seedPartners(t, A);
  await seedPartners(t, B);
});
afterAll(async () => {
  await t.db.close();
});

describe('number_in_words: French words, Moroccan papers (traditional spelling)', () => {
  const cases: [number | bigint, string][] = [
    [0, 'zéro'],
    [1, 'un'],
    [10, 'dix'],
    [16, 'seize'],
    [17, 'dix-sept'],
    [20, 'vingt'],
    [21, 'vingt et un'],
    [22, 'vingt-deux'],
    [31, 'trente et un'],
    [41, 'quarante et un'],
    [51, 'cinquante et un'],
    [61, 'soixante et un'],
    [69, 'soixante-neuf'],
    [70, 'soixante-dix'],
    [71, 'soixante et onze'],
    [72, 'soixante-douze'],
    [77, 'soixante-dix-sept'],
    [79, 'soixante-dix-neuf'],
    [80, 'quatre-vingts'],
    [81, 'quatre-vingt-un'],
    [88, 'quatre-vingt-huit'],
    [90, 'quatre-vingt-dix'],
    [91, 'quatre-vingt-onze'],
    [97, 'quatre-vingt-dix-sept'],
    [99, 'quatre-vingt-dix-neuf'],
    [100, 'cent'],
    [101, 'cent un'],
    [121, 'cent vingt et un'],
    [180, 'cent quatre-vingts'],
    [200, 'deux cents'],
    [201, 'deux cent un'],
    [280, 'deux cent quatre-vingts'],
    [371, 'trois cent soixante et onze'],
    [999, 'neuf cent quatre-vingt-dix-neuf'],
    [1000, 'mille'],
    [1001, 'mille un'],
    [1100, 'mille cent'],
    [1980, 'mille neuf cent quatre-vingts'],
    [2000, 'deux mille'],
    [21000, 'vingt et un mille'],
    [71000, 'soixante et onze mille'],
    [80000, 'quatre-vingt mille'],
    [81000, 'quatre-vingt-un mille'],
    [200000, 'deux cent mille'],
    [300080, 'trois cent mille quatre-vingts'],
    [1000000, 'un million'],
    [1000001, 'un million un'],
    [2000000, 'deux millions'],
    [21000000, 'vingt et un millions'],
    [80000000, 'quatre-vingts millions'],
    [200000000, 'deux cents millions'],
    [280000000, 'deux cent quatre-vingts millions'],
    [1000000000, 'un milliard'],
    [1001001001, 'un milliard un million mille un'],
    [3200000000, 'trois milliards deux cents millions'],
    [1000000000000n, 'mille milliards'],
    [
      999999999999999n,
      'neuf cent quatre-vingt-dix-neuf mille neuf cent quatre-vingt-dix-neuf milliards neuf cent quatre-vingt-dix-neuf millions ' +
        'neuf cent quatre-vingt-dix-neuf mille neuf cent quatre-vingt-dix-neuf',
    ],
  ];
  it(`${cases.length} edge values`, async () => {
    const got: [string, string][] = [];
    for (const [n] of cases) got.push([String(n), await words(n)]);
    expect(got).toEqual(cases.map(([n, w]) => [String(n), w]));
  });

  it('out of range -> invalid_amount; NULL -> NULL; any member may call it (no table read)', async () => {
    await expect(words(-1)).rejects.toThrow('invalid_amount');
    await expect(words(1000000000000000n)).rejects.toThrow('invalid_amount');
    expect(await val<string | null>(as(B, 'worker'), 'SELECT app.number_in_words(NULL) AS v')).toBeNull();
  });
});

describe('amount_in_words: dirhams and centimes', () => {
  const cases: [number | bigint, string][] = [
    [0, 'zéro dirham'],
    [1, 'un centime'],
    [40, 'quarante centimes'],
    [100, 'un dirham'],
    [101, 'un dirham et un centime'],
    [200, 'deux dirhams'],
    [8501, 'quatre-vingt-cinq dirhams et un centime'],
    [7180, 'soixante et onze dirhams et quatre-vingts centimes'],
    [8000080, 'quatre-vingt mille dirhams et quatre-vingts centimes'],
    [100000000, 'un million de dirhams'],
    [100000100, 'un million un dirhams'],
    [250000000, 'deux millions cinq cent mille dirhams'],
    [200000000000n, 'deux milliards de dirhams'],
    [123456789, 'un million deux cent trente-quatre mille cinq cent soixante-sept dirhams et quatre-vingt-neuf centimes'],
    // The hand-checked F1 case of 0068: TTC 85.01.
    [8501, 'quatre-vingt-cinq dirhams et un centime'],
    // 0068's lot: 13 957.49 DH TTC.
    [1395749, 'treize mille neuf cent cinquante-sept dirhams et quarante-neuf centimes'],
  ];
  it(`${cases.length} amounts`, async () => {
    const got: [string, string][] = [];
    for (const [c] of cases) got.push([String(c), await amount(c)]);
    expect(got).toEqual(cases.map(([c, w]) => [String(c), w]));
  });
  it('negative -> invalid_amount; above the words range -> invalid_amount', async () => {
    await expect(amount(-1)).rejects.toThrow('invalid_amount');
    await expect(amount(100000000000000000n)).rejects.toThrow('invalid_amount');
  });
});

describe('tender list clock, "vérification à refaire", Drive links', () => {
  let T = '';
  let G = '';
  let L = '';

  beforeAll(async () => {
    T = await create(as(A, 'ventes'), { reference: 'MP1B-1', buyer_name: 'Commune Test', object: 'O', nature: 'travaux', caution_centimes: 50000, submission_deadline: '2030-01-01T10:00' });
    L = await line(as(A, 'ventes'), T, { designation: 'F', quantity: 1, unit_price_centimes: 100, vat_rate_bp: 2000 });
    G = (await admin<{ id: string }>('SELECT id::text FROM guarantees WHERE tender_id = $1', [T]))[0]!.id;
  });

  it('record_activity_states: tender (planned activity) and guarantee under tenders.view; achats refused; B sees no A id', async () => {
    const type = (await admin<{ id: string }>(`SELECT id::text FROM activity_types WHERE company_id = $1 ORDER BY sort, key LIMIT 1`, [A.companyId]))[0]!.id;
    await call(as(A, 'ventes'), `SELECT app.plan_activity('tender', $1, $2, 'Relancer', '', current_date - 1, $3, gen_random_uuid())`, [T, type, A.userIds.ventes]);
    const st = (c: UserCtx, ty: string, ids: string[]) =>
      t.asUser(c, (q) => q<{ id: string; s: string }>(`SELECT record_id::text AS id, activity_state AS s FROM app.record_activity_states($1, $2::uuid[])`, [ty, ids]));
    expect(await st(as(A, 'checker'), 'tender', [T])).toEqual([{ id: T, s: 'overdue' }]);
    expect(await st(as(A, 'ventes'), 'guarantee', [G])).toEqual([{ id: G, s: 'none' }]);
    await expect(st(as(A, 'achats'), 'tender', [T])).rejects.toThrow('forbidden_role');
    expect(await st(as(B, 'owner'), 'tender', [T])).toEqual([]);
    // The 0057 types are unchanged.
    await expect(st(as(A, 'owner'), 'opportunity', [T])).rejects.toThrow('invalid_event');
  });

  it('marches_check_redo: never asked -> false; waiting -> false; approved -> false; edited after approval -> true; asked again -> false', async () => {
    const redo = (ty: string, id: string) => val<boolean | null>(as(A, 'ventes'), 'SELECT app.marches_check_redo($1, $2) AS v', [ty, id]);
    expect(await redo('tender_bid', T)).toBe(false);
    const c = await val<string>(as(A, 'ventes'), 'SELECT app.tender_request_check($1)::text AS v', [T]);
    expect(await redo('tender_bid', T)).toBe(false);
    await call(as(A, 'checker'), 'SELECT app.decide_text_check($1, true, NULL)', [c]);
    expect(await redo('tender_bid', T)).toBe(false);
    await line(as(A, 'ventes'), T, { unit_price_centimes: 120 }, L);
    expect([await val<string>(as(A, 'ventes'), 'SELECT app.tender_check_state($1) AS v', [T]), await redo('tender_bid', T)]).toEqual(['none', true]);
    await val<string>(as(A, 'ventes'), 'SELECT app.tender_request_check($1)::text AS v', [T]);
    expect(await redo('tender_bid', T)).toBe(false);
    // A rejected older revision is not "à refaire" (only an approval is).
    const T2 = await create(as(A, 'ventes'), { reference: 'MP1B-2', buyer_name: 'B', object: 'O', nature: 'travaux', submission_deadline: '2030-01-01T10:00' });
    const L2 = await line(as(A, 'ventes'), T2, { designation: 'F', quantity: 1, unit_price_centimes: 100, vat_rate_bp: 2000 });
    const c2 = await val<string>(as(A, 'ventes'), 'SELECT app.tender_request_check($1)::text AS v', [T2]);
    await call(as(A, 'checker'), 'SELECT app.decide_text_check($1, false, $2)', [c2, 'Prix à revoir']);
    await line(as(A, 'ventes'), T2, { unit_price_centimes: 110 }, L2);
    expect(await redo('tender_bid', T2)).toBe(false);
    // A guarantee: approved, then its amount edited -> true.
    await call(as(A, 'ventes'), 'SELECT app.guarantee_save($1, $2::jsonb)', [G, JSON.stringify({ status: 'active', bank: 'BT', reference: 'R1', issued_on: '2026-11-02' })]);
    const gc = await val<string>(as(A, 'ventes'), 'SELECT app.guarantee_request_check($1)::text AS v', [G]);
    await call(as(A, 'checker'), 'SELECT app.decide_text_check($1, true, NULL)', [gc]);
    expect(await redo('guarantee', G)).toBe(false);
    await call(as(A, 'ventes'), 'SELECT app.guarantee_save($1, $2::jsonb)', [G, JSON.stringify({ amount_centimes: 51000, amount_reason: 'Arrondi banque' })]);
    expect(await redo('guarantee', G)).toBe(true);
    // Rights and the wall.
    await expect(val(as(A, 'achats'), 'SELECT app.marches_check_redo($1, $2) AS v', ['tender_bid', T])).rejects.toThrow('forbidden_role');
    expect(await val<boolean | null>(as(B, 'owner'), 'SELECT app.marches_check_redo($1, $2) AS v', ['tender_bid', T])).toBeNull();
    await expect(redo('invoice', T)).rejects.toThrow('invalid_event');
  });

  it('Drive: a document links to a tender and to a guarantee (tenders.view); only tenders.view holders see it then; B -> not_found', async () => {
    const folder = (await admin<{ f: string }>('SELECT drive_folder_id::text AS f FROM tenders WHERE id = $1', [T]))[0]!.f;
    const receipt = await doc(null, folder);
    await call(as(A, 'ventes'), `SELECT app.drive_link_document($1, 'tender', $2)`, [receipt, T]);
    expect(await admin<{ ty: string; id: string }>('SELECT linked_type::text AS ty, linked_id::text AS id FROM drive_documents WHERE id = $1', [receipt])).toEqual([
      { ty: 'tender', id: T },
    ]);
    const gdoc = await doc(null, folder);
    await call(as(A, 'ventes'), `SELECT app.drive_link_document($1, 'guarantee', $2)`, [gdoc, G]);
    // A document in an open root linked to a tender: the record rule hides it from roles without tenders.view.
    const open = await doc('societe');
    expect(await sees(as(A, 'achats'), open)).toBe(true);
    await call(as(A, 'owner'), `SELECT app.drive_link_document($1, 'tender', $2)`, [open, T]);
    expect([await sees(as(A, 'achats'), open), await sees(as(A, 'ventes'), open), await sees(as(A, 'checker'), open)]).toEqual([false, true, true]);
    // A caller without tenders.view cannot link to a tender; another company's tender -> not_found.
    const other = await doc('societe');
    await expect(call(as(A, 'achats'), `SELECT app.drive_link_document($1, 'tender', $2)`, [other, T])).rejects.toThrow(/forbidden_role|not_found/);
    const bDoc = await doc('societe', null, B);
    await expect(call(as(B, 'owner'), `SELECT app.drive_link_document($1, 'tender', $2)`, [bDoc, T])).rejects.toThrow('not_found');
    await expect(call(as(B, 'owner'), `SELECT app.drive_link_document($1, 'guarantee', $2)`, [bDoc, G])).rejects.toThrow('not_found');
    // The types without a table stay refused.
    for (const ty of ['opportunity', 'public_contract', 'decompte', 'inbox_item', 'drive_document', 'project_task']) {
      await expect(call(as(A, 'owner'), 'SELECT app.drive_link_document($1, $2::app.chatter_record_type, $3)', [other, ty, T]), ty).rejects.toThrow('invalid_event');
    }
    // The bin refuses a document linked to a Marchés record (0064 rule, unchanged).
    await expect(call(as(A, 'owner'), 'SELECT app.drive_trash_document($1)', [receipt])).rejects.toThrow('document_linked');
  });

  it('the portal receipt of a late filing can be a document linked to the tender', async () => {
    const T3 = await create(as(A, 'ventes'), { reference: 'MP1B-3', buyer_name: 'B', object: 'O', nature: 'travaux', submission_deadline: '2030-01-01T10:00' });
    await line(as(A, 'ventes'), T3, { designation: 'F', quantity: 1, unit_price_centimes: 100, vat_rate_bp: 2000 });
    await call(as(A, 'admin'), 'SELECT app.tender_decide_go($1, true, NULL)', [T3]);
    for (const r of await admin<{ id: string; a: string }>('SELECT id::text, asked_from AS a FROM tender_requirements WHERE tender_id = $1', [T3])) {
      if (r.a === 'tous') await call(as(A, 'ventes'), `SELECT app.tender_requirement_save($1, $2, '{"not_applicable": true}'::jsonb)`, [T3, r.id]);
    }
    const c = await val<string>(as(A, 'ventes'), 'SELECT app.tender_request_check($1)::text AS v', [T3]);
    await call(as(A, 'checker'), 'SELECT app.decide_text_check($1, true, NULL)', [c]);
    const folder = (await admin<{ f: string }>('SELECT drive_folder_id::text AS f FROM tenders WHERE id = $1', [T3]))[0]!.f;
    const receipt = await doc(null, folder);
    await call(as(A, 'ventes'), `SELECT app.drive_link_document($1, 'tender', $2)`, [receipt, T3]);
    // Deadline moved into the past (as time passing would).
    await admin(`UPDATE tenders SET submission_deadline = now() - interval '2 hours' WHERE id = $1`, [T3]);
    const local = await val<string>(as(A, 'ventes'), `SELECT app.casablanca_local(now() - interval '3 hours') AS v`);
    await call(as(A, 'admin'), 'SELECT app.tender_mark_submitted($1, $2, $3, $4)', [T3, local, 'Déposé sur le portail le matin', receipt]);
    expect(await admin<{ s: string; late: boolean; r: string }>('SELECT stage AS s, submitted_late_entry AS late, portal_receipt_document_id::text AS r FROM tenders WHERE id = $1', [T3])).toEqual([
      { s: 'depose', late: true, r: receipt },
    ]);
  });
});

describe('decide_text_check_at: the revision the Checker saw (stale)', () => {
  const decide = (c: UserCtx, check: string, approve: boolean, rev: number | null) =>
    call(c, 'SELECT app.decide_text_check_at($1, $2, $3, $4)', [check, approve, approve ? null : 'Non', rev]);
  const status = async (check: string) => (await admin<{ s: string }>('SELECT status::text AS s FROM text_checks WHERE id = $1', [check]))[0]!.s;

  it('tender bid: an expectedRev that is not the current revision -> stale, nothing written; the current one approves', async () => {
    const T = await create(as(A, 'ventes'), { reference: 'STALE-1', buyer_name: 'B', object: 'O', nature: 'travaux', submission_deadline: '2030-01-01T10:00' });
    const L = await line(as(A, 'ventes'), T, { designation: 'F', quantity: 1, unit_price_centimes: 100, vat_rate_bp: 2000 });
    const c = await val<string>(as(A, 'ventes'), 'SELECT app.tender_request_check($1)::text AS v', [T]);
    const rev = (await admin<{ r: number }>('SELECT bid_rev AS r FROM tenders WHERE id = $1', [T]))[0]!.r;
    await expect(decide(as(A, 'checker'), c, true, rev + 1)).rejects.toThrow('stale');
    await expect(decide(as(A, 'checker'), c, true, rev - 1)).rejects.toThrow('stale');
    expect(await status(c)).toBe('waiting');
    await decide(as(A, 'checker'), c, true, rev);
    expect(await status(c)).toBe('approved');
    // A page left open on the next check: the bid edited after it was asked -> stale.
    await line(as(A, 'ventes'), T, { unit_price_centimes: 130 }, L);
    const c2 = await val<string>(as(A, 'ventes'), 'SELECT app.tender_request_check($1)::text AS v', [T]);
    const seen = (await admin<{ r: number }>('SELECT subject_rev AS r FROM text_checks WHERE id = $1', [c2]))[0]!.r;
    await admin(`UPDATE tenders SET bid_rev = bid_rev + 1 WHERE id = $1`, [T]); // an edit that did not supersede the check
    await expect(decide(as(A, 'checker'), c2, true, seen)).rejects.toThrow('stale');
    expect(await status(c2)).toBe('waiting');
  });

  it('guarantee and qualification: compared to their live rev; absent expectedRev = the old behaviour; self-approval still refused', async () => {
    const T = await create(as(A, 'ventes'), { reference: 'STALE-2', buyer_name: 'B', object: 'O', nature: 'travaux', caution_centimes: 30000 });
    const G = (await admin<{ id: string }>('SELECT id::text FROM guarantees WHERE tender_id = $1', [T]))[0]!.id;
    await call(as(A, 'ventes'), 'SELECT app.guarantee_save($1, $2::jsonb)', [G, JSON.stringify({ status: 'active', bank: 'BT', reference: 'R9', issued_on: '2026-11-02' })]);
    const gc = await val<string>(as(A, 'ventes'), 'SELECT app.guarantee_request_check($1)::text AS v', [G]);
    const grev = (await admin<{ r: number }>('SELECT rev AS r FROM guarantees WHERE id = $1', [G]))[0]!.r;
    await expect(decide(as(A, 'checker'), gc, true, grev + 1)).rejects.toThrow('stale');
    await decide(as(A, 'checker'), gc, true, grev);
    expect(await status(gc)).toBe('approved');
    const q = await val<string>(as(A, 'ventes'), 'SELECT app.company_qualification_save(NULL, $1::jsonb)::text AS v', [JSON.stringify({ sector_code: 'S', class: '2' })]);
    const qc = await val<string>(as(A, 'ventes'), 'SELECT app.company_qualification_request_check($1)::text AS v', [q]);
    const qrev = (await admin<{ r: number }>('SELECT rev AS r FROM company_qualifications WHERE id = $1', [q]))[0]!.r;
    await expect(decide(as(A, 'checker'), qc, false, qrev + 5)).rejects.toThrow('stale');
    // Absent: as before (here a rejection with its note).
    await decide(as(A, 'checker'), qc, false, null);
    expect(await status(qc)).toBe('rejected');
    // F3 still holds: the requester (admin) cannot approve his own check even with the right revision.
    const T3 = await create(as(A, 'admin'), { reference: 'STALE-3', buyer_name: 'B', object: 'O', nature: 'travaux', submission_deadline: '2030-01-01T10:00' });
    await line(as(A, 'admin'), T3, { designation: 'F', quantity: 1, unit_price_centimes: 100, vat_rate_bp: 2000 });
    const c3 = await val<string>(as(A, 'admin'), 'SELECT app.tender_request_check($1)::text AS v', [T3]);
    const r3 = (await admin<{ r: number }>('SELECT bid_rev AS r FROM tenders WHERE id = $1', [T3]))[0]!.r;
    await expect(decide(as(A, 'admin'), c3, true, r3)).rejects.toThrow('forbidden_role');
    // No text.check -> forbidden_role; another company's check -> not_found.
    await expect(decide(as(A, 'ventes'), c3, true, r3)).rejects.toThrow('forbidden_role');
    await expect(decide(as(B, 'owner'), c3, true, r3)).rejects.toThrow('not_found');
    expect(await status(c3)).toBe('waiting');
  });

  it('R2-T15-001: stale tender_bid, guarantee, and company_qualification approvals without expectedRev (or via direct decide_text_check) -> stale; rejecting without expectedRev still works', async () => {
    const directDecide = (c: UserCtx, check: string, approve: boolean) =>
      call(c, 'SELECT app.decide_text_check($1, $2, $3)', [check, approve, approve ? null : 'Non']);

    // 1. tender_bid
    const T = await create(as(A, 'ventes'), { reference: 'STALE-NORV-1', buyer_name: 'B', object: 'O', nature: 'travaux', submission_deadline: '2030-01-01T10:00', caution_centimes: 20000 });
    await line(as(A, 'ventes'), T, { designation: 'F', quantity: 1, unit_price_centimes: 100, vat_rate_bp: 2000 });
    const tc = await val<string>(as(A, 'ventes'), 'SELECT app.tender_request_check($1)::text AS v', [T]);
    await admin(`UPDATE tenders SET bid_rev = bid_rev + 1 WHERE id = $1`, [T]);
    await expect(decide(as(A, 'checker'), tc, true, null)).rejects.toThrow('stale');
    await expect(directDecide(as(A, 'checker'), tc, true)).rejects.toThrow('stale');
    expect(await status(tc)).toBe('waiting');
    await decide(as(A, 'checker'), tc, false, null);
    expect(await status(tc)).toBe('rejected');

    // 2. guarantee
    const G = (await admin<{ id: string }>('SELECT id::text FROM guarantees WHERE tender_id = $1', [T]))[0]!.id;
    await call(as(A, 'ventes'), 'SELECT app.guarantee_save($1, $2::jsonb)', [G, JSON.stringify({ status: 'active', bank: 'BT', reference: 'R10', issued_on: '2026-11-02' })]);
    const gc = await val<string>(as(A, 'ventes'), 'SELECT app.guarantee_request_check($1)::text AS v', [G]);
    await admin(`UPDATE guarantees SET rev = rev + 1 WHERE id = $1`, [G]);
    await expect(decide(as(A, 'checker'), gc, true, null)).rejects.toThrow('stale');
    await expect(directDecide(as(A, 'checker'), gc, true)).rejects.toThrow('stale');
    expect(await status(gc)).toBe('waiting');
    await decide(as(A, 'checker'), gc, false, null);
    expect(await status(gc)).toBe('rejected');

    // 3. company_qualification
    const Q = await val<string>(as(A, 'ventes'), 'SELECT app.company_qualification_save(NULL, $1::jsonb)::text AS v', [JSON.stringify({ sector_code: 'S2', class: '1' })]);
    const qc = await val<string>(as(A, 'ventes'), 'SELECT app.company_qualification_request_check($1)::text AS v', [Q]);
    await admin(`UPDATE company_qualifications SET rev = rev + 1 WHERE id = $1`, [Q]);
    await expect(decide(as(A, 'checker'), qc, true, null)).rejects.toThrow('stale');
    await expect(directDecide(as(A, 'checker'), qc, true)).rejects.toThrow('stale');
    expect(await status(qc)).toBe('waiting');
    await decide(as(A, 'checker'), qc, false, null);
    expect(await status(qc)).toBe('rejected');
  });
});

