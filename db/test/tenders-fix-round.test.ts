// 0214-0216: fixes from the real-tenders test (25 portal notices typed by hand, 2026-11-20).
// 0214 tender_set_buyer: the buyer customer at any stage until a contract exists, marked public buyer, no new bid
//      revision; then "Créer le marché" works. service_order_save: an empty effective date = the notification day.
// 0215 opening place / agréments / variante (typed, and carried from a notice); the opening date may still move
//      after filing; won / lost refused while the opening is in the future. Qualification text up to 2000.
// 0216 fournitures / services paper templates (new and existing companies; a company's own templates kept);
//      hand-typed paper types back to the vault codes.
// Made-up test values only (invented buyers, references and notices).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { createContract, M001_LINES, seedContractsCo, type ContractsCo } from './fixtures/contracts.js';

let t: TestDb;
let A: ContractsCo;
let B: ContractsCo;

const admin = <R>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R & Record<string, unknown>>(sql, params));

async function tender(fields: object = {}): Promise<string> {
  return A.val<string>(A.as('ventes'), 'SELECT app.tender_create_once($1, $2::jsonb)::text AS v', [
    crypto.randomUUID(),
    JSON.stringify({ reference: `AO-${crypto.randomUUID().slice(0, 6)}`, buyer_name: 'Commune Test', object: 'Mur', nature: 'travaux', ...fields }),
  ]);
}
const setBuyer = (tenderId: string, customer: string | null, role: 'ventes' | 'checker' | 'magasin' = 'ventes', co: ContractsCo = A) =>
  co.call(co.as(role), 'SELECT app.tender_set_buyer($1, $2)', [tenderId, customer]);
const row = async (id: string) =>
  (
    await admin<{ stage: string; buyer: string | null; rev: number; opening_place: string | null; agrements: string | null; variant: boolean | null; opening: string | null }>(
      `SELECT stage, buyer_customer_id::text AS buyer, bid_rev AS rev, opening_place, agrements, variant, app.casablanca_local(opening_at) AS opening
         FROM tenders WHERE id = $1`,
      [id],
    )
  )[0]!;
async function newCustomer(name: string, co: ContractsCo = A): Promise<string> {
  const r = await admin<{ id: string }>(`INSERT INTO customers (company_id, name, photo_path, created_by) VALUES ($1, $2, 'test/c.jpg', $3) RETURNING id::text AS id`, [co.co.companyId, name, co.co.userIds.owner]);
  return r[0]!.id;
}
/** Filed with an opening date, then the stage set as the flow would leave it. */
async function filed(T: string, openingAt: string | null): Promise<void> {
  await admin(
    `UPDATE tenders SET stage = 'depose', submitted_at = now(), submitted_by = $2, submitted_rev = bid_rev, go_decision = 'go',
            go_decided_by = $2, go_decided_at = now(), opening_at = app._casablanca_ts($3) WHERE id = $1`,
    [T, A.co.userIds.owner, openingAt],
  );
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedContractsCo(t, 'Fix round A');
  B = await seedContractsCo(t, 'Fix round B');
});

afterAll(async () => {
  await t.db.close();
});

describe('0214 tender_set_buyer', () => {
  it('a won tender with a free-text buyer: link a customer -> marked public buyer only with partners.edit, no new revision; then the contract is made', async () => {
    const T = await tender();
    for (const l of M001_LINES) await A.call(A.as('ventes'), 'SELECT app.tender_line_save($1, NULL, $2::jsonb)', [T, JSON.stringify(l)]);
    await filed(T, '2026-01-02T10:00');
    await A.call(A.as('ventes'), 'SELECT app.tender_mark_won($1, NULL, NULL)', [T]);
    // No customer: the contract cannot be made (the screen now asks for one first).
    await expect(
      A.call(A.as('ventes'), 'SELECT app.contract_create_from_tender_once($1, $2, $3::jsonb)', [crypto.randomUUID(), T, '{"number": "M-FX0", "execution_days": 90, "approval_notified_on": "2026-01-05"}']),
    ).rejects.toThrow('invalid_event');
    const cust = await newCustomer('Commune de Test (client)');
    const rev = (await row(T)).rev;
    const flag = async () => (await admin<{ p: boolean; ty: string | null }>('SELECT is_public_buyer AS p, buyer_type AS ty FROM customers WHERE id = $1', [cust]))[0];
    // ventes without partners.edit (taken from this company's role here): linked, the customer card untouched.
    await admin(
      `DELETE FROM role_permissions rp USING company_roles r
        WHERE rp.role_id = r.id AND r.company_id = $1 AND r.template_key = 'ventes' AND rp.permission_code = 'partners.edit'`,
      [A.co.companyId],
    );
    await setBuyer(T, cust);
    expect(await row(T)).toMatchObject({ stage: 'gagne', buyer: cust, rev });
    expect(await flag()).toEqual({ p: false, ty: null });
    // admin (partners.edit too): the same link marks the customer a public buyer; nothing else changes.
    await A.call(A.as('admin'), 'SELECT app.tender_set_buyer($1, $2)', [T, cust]);
    expect(await flag()).toEqual({ p: true, ty: null });
    expect(await row(T)).toMatchObject({ buyer: cust, rev });
    const K = await A.val<string>(A.as('ventes'), 'SELECT app.contract_create_from_tender_once($1, $2, $3::jsonb)::text AS v', [
      crypto.randomUUID(),
      T,
      JSON.stringify({ number: 'M-FX1', execution_days: 90, approval_notified_on: '2026-01-05' }),
    ]);
    expect((await admin<{ c: string; k: string }>('SELECT customer_id::text AS c, client_kind AS k FROM contracts WHERE id = $1', [K]))[0]).toEqual({ c: cust, k: 'public' });
    // Once the contract exists the link is fixed (the contract holds its own customer), even unlinking.
    await expect(setBuyer(T, A.p.customer)).rejects.toThrow('already_decided');
    await expect(setBuyer(T, null)).rejects.toThrow('already_decided');
  });

  it('open, filed and lost stages: set, change and unlink; a type already set is kept', async () => {
    await admin(`UPDATE customers SET is_public_buyer = true, buyer_type = 'etat' WHERE id = $1`, [A.p.customer]);
    const T = await tender();
    await setBuyer(T, A.p.customer);
    expect((await row(T)).buyer).toBe(A.p.customer);
    expect((await admin<{ ty: string }>('SELECT buyer_type AS ty FROM customers WHERE id = $1', [A.p.customer]))[0]!.ty).toBe('etat');
    await setBuyer(T, null);
    expect((await row(T)).buyer).toBeNull();
    await filed(T, null);
    await setBuyer(T, A.p.customer);
    await A.call(A.as('ventes'), `SELECT app.tender_mark_lost($1, 'X', NULL, 2, NULL)`, [T]);
    await setBuyer(T, null);
    expect((await row(T)).buyer).toBeNull();
  });

  it('refusals: inactive / unknown / other company customer -> not_found; other company tender -> not_found; no tenders.manage -> forbidden_role', async () => {
    const T = await tender();
    const gone = await newCustomer('Ancien client');
    await admin('UPDATE customers SET active = false WHERE id = $1', [gone]);
    await expect(setBuyer(T, gone)).rejects.toThrow('not_found');
    await expect(setBuyer(T, crypto.randomUUID())).rejects.toThrow('not_found');
    await expect(setBuyer(T, B.p.customer)).rejects.toThrow('not_found');
    await expect(setBuyer(T, B.p.customer, 'ventes', B)).rejects.toThrow('not_found');
    await expect(setBuyer(T, A.p.customer, 'checker')).rejects.toThrow('forbidden_role');
    expect((await row(T)).buyer).toBeNull();
    expect((await admin<{ p: boolean }>('SELECT is_public_buyer AS p FROM customers WHERE id = $1', [gone]))[0]!.p).toBe(false);
  });
});

describe('0214 service orders: empty effective date', () => {
  it('commencement with no effective date takes the notification day; given, it is kept', async () => {
    const K = await createContract(t, A);
    const so = (fields: object) => A.val<string>(A.as('ventes'), 'SELECT app.service_order_save($1, NULL, $2::jsonb)::text AS v', [K, JSON.stringify(fields)]);
    const id = await so({ kind: 'commencement', notified_on: '2026-01-15' });
    const eff = async (x: string) => (await admin<{ e: string }>('SELECT effective_on::text AS e FROM service_orders WHERE id = $1', [x]))[0]!.e;
    expect(await eff(id)).toBe('2026-01-15');
    expect((await admin<{ s: string }>('SELECT status AS s FROM contracts WHERE id = $1', [K]))[0]!.s).toBe('en_cours');
    const arret = await so({ kind: 'arret', notified_on: '2026-02-01', effective_on: null });
    expect(await eff(arret)).toBe('2026-02-01');
    const reprise = await so({ kind: 'reprise', notified_on: '2026-02-05', effective_on: '2026-02-11' });
    expect(await eff(reprise)).toBe('2026-02-11');
    // Other kinds keep no effective date.
    const other = await so({ kind: 'autre', notified_on: '2026-02-06' });
    expect((await admin<{ e: string | null }>('SELECT effective_on::text AS e FROM service_orders WHERE id = $1', [other]))[0]!.e).toBeNull();
  });
});

describe('0215 header fields and results', () => {
  it('opening place, agréments, variante typed; qualification up to 2000; opening date and place still move after filing, nothing else', async () => {
    const long = 'Q'.repeat(2000);
    const T = await tender({ opening_place: 'Salle de réunion, siège', agrements: 'D18', variant: false, qualification_text: long });
    expect(await row(T)).toMatchObject({ opening_place: 'Salle de réunion, siège', agrements: 'D18', variant: false });
    await expect(A.call(A.as('ventes'), `SELECT app.tender_update($1, $2::jsonb)`, [T, JSON.stringify({ qualification_text: 'Q'.repeat(2001) })])).rejects.toThrow('invalid_event');
    await expect(A.call(A.as('ventes'), `SELECT app.tender_update($1, '{"variant": "oui"}'::jsonb)`, [T])).rejects.toThrow('invalid_event');
    await A.call(A.as('ventes'), `SELECT app.tender_update($1, '{"variant": null, "agrements": null}'::jsonb)`, [T]);
    expect(await row(T)).toMatchObject({ variant: null, agrements: null });
    await filed(T, '2030-03-01T10:00');
    const rev = (await row(T)).rev;
    await A.call(A.as('ventes'), `SELECT app.tender_update($1, '{"opening_at": "2030-03-15T11:00", "opening_place": "Préfecture"}'::jsonb)`, [T]);
    expect(await row(T)).toMatchObject({ opening: '2030-03-15T11:00', opening_place: 'Préfecture', rev });
    await expect(A.call(A.as('ventes'), `SELECT app.tender_update($1, '{"agrements": "D19"}'::jsonb)`, [T])).rejects.toThrow('already_decided');
  });

  it('won / lost refused (invalid_date) while the opening is in the future; allowed once it is past or when there is none', async () => {
    const T = await tender();
    await filed(T, '2099-01-07T10:00');
    await expect(A.call(A.as('ventes'), 'SELECT app.tender_mark_won($1, NULL, NULL)', [T])).rejects.toThrow('invalid_date');
    await expect(A.call(A.as('ventes'), `SELECT app.tender_mark_lost($1, 'X', NULL, 2, NULL)`, [T])).rejects.toThrow('invalid_date');
    expect((await row(T)).stage).toBe('depose');
    // Cancelling (no-go after filing) is not a result: still allowed.
    const T2 = await tender();
    await filed(T2, '2099-01-07T10:00');
    await A.call(A.as('ventes'), `SELECT app.tender_cancel($1, 'Annulé par l''acheteur')`, [T2]);
    // The buyer opened earlier: the date is moved back, then the result is recorded.
    await A.call(A.as('ventes'), `SELECT app.tender_update($1, '{"opening_at": "2026-01-02T10:00"}'::jsonb)`, [T]);
    await A.call(A.as('ventes'), `SELECT app.tender_mark_lost($1, 'X', NULL, 2, NULL)`, [T]);
    const T3 = await tender();
    await filed(T3, null);
    await A.call(A.as('ventes'), 'SELECT app.tender_mark_won($1, NULL, NULL)', [T3]);
    expect((await row(T3)).stage).toBe('gagne');
  });

  it('from a notice: opening place, agréments and variante carried; a 1 500-character qualification is followed', async () => {
    const n = await admin<{ id: string }>(
      `INSERT INTO tender_notices (portal_org, portal_ref, official_url, reference, object, buyer_name, place, nature, procedure,
                                   submission_deadline, opening_at, qualification_text, opening_place, agrements, variant, estimate_centimes, parse_status)
       VALUES ('FXR', '990001', 'https://www.marchespublics.gov.ma/index.php?page=entreprise.EntrepriseDetailsConsultation&refConsultation=990001&orgAcronyme=FXR',
               '01/2099', 'Électrification de douars', 'Commune Test', 'Douar Test', 'travaux', 'aoo',
               '2099-01-07 09:00+00', '2099-01-07 10:00+00', $1, 'Siège de la commune', 'D18', true, 500000000, 'ok')
       RETURNING id::text AS id`,
      ['Q'.repeat(1500)],
    );
    const r = await t.asUser(A.as('ventes'), (q) =>
      q<{ tender_id: string; created: boolean }>('SELECT tender_id::text, created FROM app.tender_create_from_notice_once($1, $2, NULL)', [crypto.randomUUID(), n[0]!.id]),
    );
    expect(r[0]!.created).toBe(true);
    expect(await row(r[0]!.tender_id)).toMatchObject({ opening_place: 'Siège de la commune', agrements: 'D18', variant: true });
  });
});

describe('0216 papers', () => {
  it('a new company gets travaux, fournitures and services templates; apply on a supplies tender adds them', async () => {
    const co = await seedCompany(t, 'Fix round C');
    const n = await admin<{ nature: string; n: number }>(
      'SELECT nature, count(*)::int AS n FROM tender_requirement_templates WHERE company_id = $1 GROUP BY nature ORDER BY nature',
      [co.companyId],
    );
    expect(n).toEqual([
      { nature: 'fournitures', n: 10 },
      { nature: 'services', n: 11 },
      { nature: 'travaux', n: 11 },
    ]);
    const T = await tender({ nature: 'fournitures' });
    const papers = await admin<{ label: string; doc_type: string | null }>('SELECT label, doc_type FROM tender_requirements WHERE tender_id = $1 ORDER BY position', [T]);
    expect(papers).toHaveLength(10);
    expect(papers.map((p) => p.doc_type).filter(Boolean)).toEqual(['pouvoirs', 'attestation_fiscale', 'attestation_cnss', 'registre_commerce', 'references']);
    expect(await A.val<number>(A.as('ventes'), 'SELECT app.tender_apply_template($1) AS v', [T])).toBe(0);
  });

  it("a company's own fournitures templates are left as they are when the seed runs again", async () => {
    await admin(`DELETE FROM tender_requirement_templates WHERE company_id = $1 AND nature = 'services'`, [B.co.companyId]);
    await admin(
      `INSERT INTO tender_requirement_templates (company_id, nature, envelope, label, asked_from, doc_type, position)
       VALUES ($1, 'services', 'administratif', 'Ma pièce à moi', 'tous', NULL, 1)`,
      [B.co.companyId],
    );
    await admin('SELECT app._seed_tender_templates($1)', [B.co.companyId]);
    const rows = await admin<{ label: string }>(`SELECT label FROM tender_requirement_templates WHERE company_id = $1 AND nature = 'services'`, [B.co.companyId]);
    expect(rows.map((r) => r.label)).toEqual(['Ma pièce à moi']);
  });
});
