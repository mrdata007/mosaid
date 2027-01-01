// Payroll C11 (1110-1111): the annual salary declaration (DGI état 9421, Simpl-IR EDI v5.1). Invented company and
// people only. The year read counts POSTED payroll only (a draft month and a reversed month are left out), its sums
// equal the posted payslips, every person's columns add up (brut - exonéré = brut imposable, brut imposable - total
// déductions = net imposable), the missing data is named (company, then each person) and blocks, the warnings do not;
// the new tables are walled like the pay tables; the IR payments are append-only (cancel, never delete).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

type Json = Record<string, any>;
let t: TestDb;
let a: SeededCompany;
let salma: string;
let karim: string;
let draftRun: string;

const as = (role: Role): UserCtx => ({ companyId: a.companyId, userId: a.userIds[role], deviceId: a.deviceId });
const q = <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, (x) => x<T & Json>(sql, args));
const one = async <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => (await q<T>(ctx, sql, args))[0]!;
const admin = <T = Json>(sql: string, args: unknown[] = []) => t.asAdmin((x) => x<T & Json>(sql, args));
const ai = (ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, async (x) => {
  await x("SELECT set_config('app.ai_channel', '1', true)");
  return x(sql, args);
});

const YEAR = 'SELECT app.payroll_dts_year($1) AS y';
const year = (role: Role = 'rh') => one<{ y: Json }>(as(role), YEAR, [2026]).then((r) => r.y);
const IDENTITY = 'SELECT app.payroll_dts_identity_set_once($1, $2, $3, $4, $5, $6, $7, $8)::text AS id';
const DECLARANT = 'SELECT app.payroll_dts_declarant_set_once($1, $2, $3, $4, $5, $6, $7)::text AS id';
const REMIT = 'SELECT app.payroll_ir_remittance_add_once($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)::text AS id';
const CANCEL = 'SELECT app.payroll_ir_remittance_cancel_once($1, $2)::text AS id';

async function employee(name: string, cnss: string | null): Promise<string> {
  const [row] = await admin<{ id: string }>(
    `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state, hired_on, trade)
     VALUES ($1, $2, 'p/face.jpg', 0, 'permanent', $3, CASE WHEN $3::text IS NULL THEN 'a_immatriculer' ELSE 'immatricule' END, '2024-01-01', 'Ouvrier')
     RETURNING id::text AS id`, [a.companyId, name, cnss]);
  return row!.id;
}

async function postMonth(month: number, typed: Record<string, Json> = {}): Promise<string> {
  const run = (await one<{ id: string }>(as('rh'), 'SELECT app.payroll_run_open_once($1, $2, $3)::text AS id', [randomUUID(), 2026, month])).id;
  for (const [emp, value] of Object.entries(typed)) {
    await q(as('rh'), 'SELECT app.payroll_run_fill_once($1, $2, $3, $4::jsonb)', [randomUUID(), run, emp, JSON.stringify(value)]);
  }
  await q(as('rh'), 'SELECT app.payroll_run_compute($1)', [run]);
  await q(as('owner'), 'SELECT app.payroll_run_check_once($1, $2)', [randomUUID(), run]);
  await q(as('owner'), 'SELECT app.payroll_run_post_once($1, $2)', [randomUUID(), run]);
  return run;
}

beforeAll(async () => {
  t = await createTestDb();
  a = await seedCompany(t, 'Déclaration fictive A');
  await q(as('owner'), 'SELECT app.set_payroll_enabled(true)');
  await admin(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
                 FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`);
  salma = await employee('Salma Fictive', 'TDTS00001');
  karim = await employee('Karim Fictif', null);
  await q(as('rh'), 'SELECT app.employee_pay_terms_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9)', [randomUUID(), salma, '2026-01-01', 'mois', 800000, 'manual', null, false, 'cdi']);
  await q(as('rh'), 'SELECT app.employee_pay_terms_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9)', [randomUUID(), karim, '2026-01-01', 'mois', 450000, 'manual', null, false, 'cdi']);
  await q(as('rh'), 'SELECT app.employee_pay_facts_set_once($1, $2, $3, $4, $5, $6, $7)', [randomUUID(), salma, '2026-01-01', 2, 'marie', '3 rue Imaginaire, Casablanca', 'virement']);
  // Karim: no address, no marital status yet (named in the missing list).
  await q(as('rh'), 'SELECT app.employee_pay_facts_set_once($1, $2, $3, $4, $5, $6, $7)', [randomUUID(), karim, '2026-01-01', 0, null, null, 'virement']);
  const ack = { [karim]: { cnss_missing_ack: true } };
  await postMonth(1, ack);
  await postMonth(2, ack);
  // April posted then reversed: never counted.
  const april = await postMonth(4, ack);
  await q(as('owner'), 'SELECT app.payroll_run_reverse_once($1, $2, $3)', [randomUUID(), april, 'Erreur fictive']);
  // March left as a draft: never counted, named in a warning.
  draftRun = (await one<{ id: string }>(as('rh'), 'SELECT app.payroll_run_open_once($1, $2, $3)::text AS id', [randomUUID(), 2026, 3])).id;
  // An occasional payee paid once in February (30 % withheld).
  const payee = (await one<{ id: string }>(as('rh'), 'SELECT app.payroll_occasional_payee_save_once($1, $2, $3, $4, $5)::text AS id',
    [randomUUID(), null, 'Prestataire Fictif', 'ZX123456', 'Adresse fictive, Rabat'])).id;
  const pay = (await one<{ id: string }>(as('rh'), 'SELECT app.payroll_occasional_create_once($1, $2, $3, $4, $5, $6)::text AS id',
    [randomUUID(), payee, '2026-02-15', 100000, 'Peinture fictive', 'virement'])).id;
  await q(as('rh'), 'SELECT app.payroll_occasional_confirm_once($1, $2)', [randomUUID(), pay]);
}, 300_000);

afterAll(async () => { await t?.db.close(); });

describe('the tables', () => {
  it('the three company tables are walled like the pay tables; the commune list is global and unreadable directly', async () => {
    for (const table of ['payroll_dts_declarants', 'employee_pay_identities', 'payroll_ir_remittances', 'payroll_dts_exports', 'dts_communes']) {
      await expect(q(as('owner'), `SELECT count(*) FROM public.${table}`)).rejects.toMatchObject({ code: '42501' });
    }
    for (const table of ['payroll_dts_declarants', 'employee_pay_identities', 'payroll_ir_remittances', 'payroll_dts_exports']) {
      expect(await admin(`SELECT c.relforcerowsecurity AS forced, c.relrowsecurity AS enabled, pg_get_userbyid(c.relowner) AS owner
                            FROM pg_class c WHERE c.oid = $1::regclass`, [`public.${table}`]))
        .toEqual([{ forced: true, enabled: true, owner: 'app_owner' }]);
      const [pol] = await admin<{ expr: string; roles: string }>(
        `SELECT string_agg(coalesce(qual, '') || ' ' || coalesce(with_check, ''), ' ') AS expr, string_agg(roles::text, ',') AS roles
           FROM pg_policies WHERE schemaname = 'public' AND tablename = $1`, [table]);
      expect(pol!.roles).toBe('{app_owner}');
      expect(pol!.expr).toMatch(/payroll\.view/);
      expect(pol!.expr).toMatch(/_payroll_ai_channel/);
    }
  });

  it('the commune list of Annexe 2: 1 539 codes, the fallback included', async () => {
    const list = (await one<{ l: Json[] }>(as('rh'), 'SELECT app.payroll_dts_communes() AS l')).l;
    expect(list).toHaveLength(1539);
    expect(new Set(list.map((c) => c.code)).size).toBe(1539);
    expect(list).toEqual(expect.arrayContaining([{ code: '000.00.00', label: 'AUTRES VILLES' },
      { code: '141.01.01', label: 'CASABLANCA-ANFA (AR)' }, { code: '001.01.01', label: 'AGADIR (M)' }]));
    expect(list.every((c) => /^[0-9]{3}\.[0-9]{2}\.[0-9]{2}$/.test(c.code))).toBe(true);
  });
});

describe('app.payroll_dts_year', () => {
  it('names what is missing: the company first, then each person, and blocks', async () => {
    const y = await year();
    expect(y.missing).toEqual([
      { code: 'company_tax_id', subject: 'company' },
      { code: 'company_legal_name', subject: 'company' },
      // Every company names its legal representative (header nom, prenom, numeroCIN), as the accepted file does.
      { code: 'company_owner_name', subject: 'company' },
      { code: 'company_owner_id', subject: 'company' },
      { code: 'company_commune', subject: 'company' },
      { code: 'company_address', subject: 'company' },
      { code: 'employee_name', subject: 'employee', id: karim, name: 'Karim Fictif' },
      { code: 'employee_id_number', subject: 'employee', id: karim, name: 'Karim Fictif' },
      { code: 'employee_address', subject: 'employee', id: karim, name: 'Karim Fictif' },
      { code: 'employee_marital_status', subject: 'employee', id: karim, name: 'Karim Fictif' },
      { code: 'employee_name', subject: 'employee', id: salma, name: 'Salma Fictive' },
      { code: 'employee_id_number', subject: 'employee', id: salma, name: 'Salma Fictive' },
    ]);
  });

  it('a natural-person employer is asked for the owner name and identity, and no raison sociale', async () => {
    await admin(`INSERT INTO company_legal_details (company_id, legal_form) VALUES ($1, 'Entreprise individuelle')`, [a.companyId]);
    const codes = (await year()).missing.filter((m: Json) => m.subject === 'company').map((m: Json) => m.code);
    expect(codes).toEqual(['company_tax_id', 'company_owner_name', 'company_owner_id', 'company_commune', 'company_address']);
    await admin(`UPDATE company_legal_details SET legal_form = 'SARL' WHERE company_id = $1`, [a.companyId]);
  });

  it('once filled, nothing is missing and the figures are the posted payslips (draft and reversed months left out)', async () => {
    // An IF typed with spaces is not one Simpl-IR accepts: still named as missing.
    await admin(`UPDATE company_legal_details SET legal_name = 'Atelier Fictif SARL', tax_id = '4040 4040', address = '12 rue des Essais'
                 WHERE company_id = $1`, [a.companyId]);
    expect((await year()).missing.filter((m: Json) => m.subject === 'company').map((m: Json) => m.code)).toEqual(['company_tax_id', 'company_owner_name', 'company_owner_id', 'company_commune']);
    await admin(`UPDATE company_legal_details SET legal_name = 'Atelier Fictif SARL', tax_id = '40404040', address = '12 rue des Essais',
                   city = 'Casablanca', cnss_number = '7654321', trade_register = '99999', phone = '0522000000', email = 'paie@fictif.test'
                 WHERE company_id = $1`, [a.companyId]);
    // A SARL: the gérant is the legal representative named in the header.
    await q(as('rh'), DECLARANT, [randomUUID(), '141.01.01', '0522 00 00 01', 'GERANT', 'FICTIF', 'cin', 'ZT999000']);
    await admin(`UPDATE employees SET id_number = CASE id WHEN $1::uuid THEN 'ZT504048' ELSE 'BE123456' END,
                   hired_on = CASE id WHEN $2::uuid THEN DATE '2026-01-16' ELSE hired_on END,
                   left_on = CASE id WHEN $1::uuid THEN DATE '2026-02-28' ELSE left_on END
                 WHERE id IN ($1::uuid, $2::uuid)`, [salma, karim]);
    await q(as('rh'), IDENTITY, [randomUUID(), salma, 'FICTIVE', 'SALMA', 'cin', null, null, '001']);
    await q(as('rh'), IDENTITY, [randomUUID(), karim, 'FICTIF', 'KARIM', 'carte_sejour', '1000003', null, '002']);
    await q(as('rh'), 'SELECT app.employee_pay_facts_set_once($1, $2, $3, $4, $5, $6, $7)', [randomUUID(), karim, '2026-02-01', 0, 'celibataire', '5 avenue Inventée, Fès', 'virement']);

    const y = await year();
    expect(y.missing).toEqual([]);
    expect(y.declarant).toMatchObject({ tax_id: '40404040', legal_name: 'Atelier Fictif SARL', natural_person: false, commune_code: '141.01.01',
      address: '12 rue des Essais, Casablanca', cnss_number: '7654321', trade_register: '99999', fax: '0522 00 00 01' });
    expect(y.declarant).toMatchObject({ last_name: 'GERANT', first_name: 'FICTIF', id_doc_type: 'cin', id_number: 'ZT999000' });
    // effectifTotal: everyone paid as permanent staff in the year, as in the accepted file (Salma left on 28 February and
    // still counts; the occasional payee never counts).
    expect(y.headcount).toEqual({ permanent: 2, occasional: 1, trainees: 0, total: 2 });

    // The posted payslips of January and February only.
    const [direct] = await admin<Json>(
      `SELECT count(*)::int AS n, sum(gross_centimes)::bigint AS gross, sum(net_taxable_centimes)::bigint AS net, sum(ir_centimes)::bigint AS ir,
              sum((totals ->> 'gross_taxable_centimes')::bigint)::bigint AS taxable, array_agg(DISTINCT month ORDER BY month) AS months
         FROM payslips WHERE company_id = $1 AND status = 'valide'`, [a.companyId]);
    expect(direct!.months).toEqual([1, 2]);
    expect(y.check).toEqual({ payslips: 4, opening_rows: 0, gross_centimes: Number(direct!.gross), net_taxable_centimes: Number(direct!.net),
      ir_centimes: Number(direct!.ir), gross_taxable_centimes: Number(direct!.taxable) });
    expect(y.totals.permanent).toMatchObject({ gross_centimes: y.check.gross_centimes, gross_taxable_centimes: y.check.gross_taxable_centimes,
      net_taxable_centimes: y.check.net_taxable_centimes, ir_centimes: y.check.ir_centimes });
    expect(y.totals.occasional).toEqual({ gross_centimes: 100000, ir_centimes: 30000 });
    expect(y.totals.paid_centimes).toBe(y.check.gross_centimes + 100000);

    for (const p of y.people as Json[]) {
      const [slips] = await admin<Json>(
        `SELECT sum(gross_centimes)::bigint AS gross, sum(ir_centimes)::bigint AS ir, sum(net_taxable_centimes)::bigint AS net,
                sum((totals ->> 'frais_pro_centimes')::bigint)::bigint AS fp, sum(days_declared)::int AS days,
                sum((totals ->> 'cnss_employee_centimes')::bigint + (totals ->> 'amo_employee_centimes')::bigint)::bigint AS cnss_amo
           FROM payslips WHERE company_id = $1 AND employee_id = $2 AND status = 'valide'`, [a.companyId, p.employee_id]);
      expect(p).toMatchObject({ gross_centimes: Number(slips!.gross), ir_centimes: Number(slips!.ir), net_taxable_centimes: Number(slips!.net),
        frais_pro_centimes: Number(slips!.fp), payslips: 2, instalments_centimes: 0, allowances_centimes: 0, benefits_centimes: 0,
        // periode: the CNSS days declared on the payslips; mtCotisationAssur: retirement insurance only (no CIMR here),
        // the employee CNSS and AMO in mtAutresRetenues.
        days: slips!.days, retirement_centimes: 0, other_deductions_centimes: Number(slips!.cnss_amo) });
      expect(p.gross_centimes - p.exempt_centimes).toBe(p.gross_taxable_centimes);
      expect(p.total_deductions_centimes).toBe(p.frais_pro_centimes + p.retirement_centimes + p.other_deductions_centimes + p.instalments_centimes);
      expect(p.gross_taxable_centimes - p.total_deductions_centimes).toBe(p.net_taxable_centimes);
      expect((p.exempt as Json[]).reduce((s, r) => s + r.centimes, 0)).toBe(p.exempt_centimes);
    }
    const s = y.people.find((p: Json) => p.employee_id === salma);
    const k = y.people.find((p: Json) => p.employee_id === karim);
    expect(s).toMatchObject({ last_name: 'FICTIVE', first_name: 'SALMA', id_doc_type: 'cin', id_number: 'ZT504048', cnss_number: 'TDTS00001',
      employee_number: '001', marital_status: 'marie', dependents: 2, reductions: 2, rate_code: 'TPP.25.2009', frais_pro_rate_bp: 2500, days: 26 + 26, address: '3 rue Imaginaire, Casablanca',
      present_at_year_end: false });
    // Karim: the facts in effect at 31 December, a carte de séjour and an IF; two full months declared to the CNSS (26 days
    // each, not calendar days).
    expect(k).toMatchObject({ id_doc_type: 'carte_sejour', id_number: 'BE123456', tax_id: '1000003', cnss_number: null, days: 26 + 26,
      marital_status: 'celibataire', reductions: 0, rate_code: 'TPP.35.2009', frais_pro_rate_bp: 3500, address: '5 avenue Inventée, Fès' });
    // CNSS employee share and AMO are deducted, all in "autres" (mtCotisationAssur is retirement insurance only).
    expect(s.retirement_centimes).toBe(0);
    expect(s.other_deductions_centimes).toBeGreaterThan(0);
    expect(y.occasional).toEqual([{ payee_id: expect.any(String), full_name: 'Prestataire Fictif', cin: 'ZX123456',
      address: 'Adresse fictive, Rabat', payments: 1, gross_centimes: 100000, ir_centimes: 30000 }]);
  });

  it('warnings name the month still open, the IR payments not typed and the person without a CNSS number', async () => {
    const y = await year();
    expect(y.warnings).toEqual([
      { code: 'company_professional_tax', subject: 'company' },
      { code: 'employee_cnss_number', subject: 'employee', id: karim, name: 'Karim Fictif' },
      { code: 'runs_not_posted', subject: 'payroll', months: [3] },
      { code: 'ir_payment_missing', subject: 'payroll', months: [1, 2] },
    ]);
  });

  it('IR payments: typed from the receipt, recapped per month, compared with the IR withheld; cancelled, never deleted', async () => {
    const due = (await one<{ l: Json }>(as('rh'), 'SELECT app.payroll_ir_remittances_list(2026) AS l')).l.months as Json[];
    const jan = due.find((m) => m.month === 1)!.withheld_centimes as number;
    const feb = due.find((m) => m.month === 2)!.withheld_centimes as number;
    expect(feb).toBeGreaterThan(30000); // February holds the occasional withholding too
    await q(as('rh'), REMIT, [randomUUID(), 2026, 1, '2026-02-10', jan, 0, 0, 'SIR', 'REF-FICTIVE-1', 'Q-0001']);
    const wrong = (await one<{ id: string }>(as('rh'), REMIT, [randomUUID(), 2026, 2, '2026-03-20', feb - 100, 1000, 500, 'CH', null, null])).id;
    let y = await year();
    expect(y.warnings.filter((w: Json) => w.subject === 'payroll')).toEqual([
      { code: 'runs_not_posted', subject: 'payroll', months: [3] },
      { code: 'ir_payment_differs', subject: 'payroll', months: [2] },
    ]);
    expect(y.payments).toEqual([
      { month: 1, total_centimes: jan, last_paid_on: '2026-02-10', rows: [{ reference: 'REF-FICTIVE-1', receipt_number: 'Q-0001',
        total_centimes: jan, principal_centimes: jan, penalty_centimes: 0, majoration_centimes: 0, paid_on: '2026-02-10', means: 'SIR' }] },
      { month: 2, total_centimes: feb - 100 + 1500, last_paid_on: '2026-03-20', rows: [{ reference: null, receipt_number: null,
        total_centimes: feb - 100 + 1500, principal_centimes: feb - 100, penalty_centimes: 1000, majoration_centimes: 500, paid_on: '2026-03-20', means: 'CH' }] },
    ]);
    await q(as('rh'), CANCEL, [randomUUID(), wrong]);
    // 1637 (CGI art. 167): a payment rounded up to the dirham is not a difference; a whole dirham too much is.
    const differs = async () => (await year()).warnings.some((w: Json) => w.code === 'ir_payment_differs');
    for (const [amount, expected] of [[feb + 99, false], [feb + 100, true]] as const) {
      const id = (await one<{ id: string }>(as('rh'), REMIT, [randomUUID(), 2026, 2, '2026-03-20', amount, 0, 0, 'SIR', null, null])).id;
      expect(await differs()).toBe(expected);
      await q(as('rh'), CANCEL, [randomUUID(), id]);
    }
    await expect(q(as('rh'), CANCEL, [randomUUID(), wrong])).rejects.toThrow('already_reversed');
    await q(as('rh'), REMIT, [randomUUID(), 2026, 2, '2026-03-05', feb, 0, 0, 'SIR', 'REF-FICTIVE-2', 'Q-0002']);
    y = await year();
    expect(y.warnings.filter((w: Json) => w.subject === 'payroll')).toEqual([{ code: 'runs_not_posted', subject: 'payroll', months: [3] }]);
    expect(y.payments.map((p: Json) => p.total_centimes)).toEqual([jan, feb]);
    await expect(admin('DELETE FROM payroll_ir_remittances WHERE id = $1', [wrong])).rejects.toThrow('immutable_row');
    await expect(admin(`UPDATE payroll_ir_remittances SET principal_centimes = 1 WHERE id = $1`, [wrong])).rejects.toThrow('immutable_row');
    // A payment dated before its month, or in the future, is refused.
    await expect(q(as('rh'), REMIT, [randomUUID(), 2026, 5, '2026-04-30', 100, 0, 0, 'SIR', null, null])).rejects.toThrow('invalid_input');
    await expect(q(as('rh'), REMIT, [randomUUID(), 2026, 5, '2999-05-30', 100, 0, 0, 'SIR', null, null])).rejects.toThrow('invalid_input');
    await expect(q(as('rh'), REMIT, [randomUUID(), 2026, 5, '2026-05-30', 100, 0, 0, 'XX', null, null])).rejects.toThrow('invalid_input');
  });

  it('writes are checked: a known commune only, one matricule per person, a retried event gives the same id', async () => {
    await expect(q(as('rh'), DECLARANT, [randomUUID(), '999.99.99', null, null, null, null, null])).rejects.toThrow('invalid_input');
    await expect(q(as('rh'), DECLARANT, [randomUUID(), '141.01.01', null, 'NOM', null, null, null])).rejects.toThrow('invalid_input');
    await expect(q(as('rh'), IDENTITY, [randomUUID(), karim, 'FICTIF', 'KARIM', 'carte_sejour', null, null, '001'])).rejects.toThrow('code_taken');
    await expect(q(as('rh'), IDENTITY, [randomUUID(), karim, '', 'KARIM', 'cin', null, null, null])).rejects.toThrow('invalid_input');
    // numMatricule: digits only until a file Simpl-IR accepts says otherwise.
    await expect(q(as('rh'), IDENTITY, [randomUUID(), karim, 'FICTIF', 'KARIM', 'carte_sejour', null, null, 'M-002'])).rejects.toThrow('matricule_digits_only');
    await expect(q(as('rh'), IDENTITY, [randomUUID(), karim, 'FICTIF', 'KARIM', 'passeport', null, null, null])).rejects.toThrow('invalid_input');
    const event = randomUUID();
    const args = [event, salma, 'FICTIVE', 'SALMA', 'cin', null, null, '001'];
    expect((await one(as('rh'), IDENTITY, args)).id).toBe(salma);
    expect((await one(as('rh'), IDENTITY, args)).id).toBe(salma);
    const list = (await one<{ l: Json[] }>(as('rh'), 'SELECT app.payroll_dts_identities_list() AS l')).l;
    expect(list.find((r) => r.employee_id === karim)).toMatchObject({ last_name: 'FICTIF', id_doc_type: 'carte_sejour', employee_number: '002' });
    const dec = (await one<{ d: Json }>(as('rh'), 'SELECT app.payroll_dts_declarant_get() AS d')).d;
    expect(dec).toMatchObject({ commune_code: '141.01.01', commune_label: 'CASABLANCA-ANFA (AR)', natural_person: false });
  });

  it('payroll.declare only; refused under the AI channel and with the company switch off', async () => {
    await expect(year('admin')).rejects.toThrow('forbidden_role');
    await expect(ai(as('owner'), YEAR, [2026])).rejects.toThrow('forbidden_role');
    await expect(ai(as('owner'), 'SELECT app.payroll_dts_identities_list()')).rejects.toThrow('forbidden_role');
    await q(as('owner'), 'SELECT app.set_payroll_enabled(false)');
    try {
      await expect(year('owner')).rejects.toThrow('forbidden_role');
      await expect(q(as('owner'), 'SELECT app.payroll_dts_communes()')).rejects.toThrow('forbidden_role');
    } finally {
      await q(as('owner'), 'SELECT app.set_payroll_enabled(true)');
    }
    expect(draftRun).toBeTruthy();
  });
});

describe('app.payroll_dts_file: the export trace', () => {
  const FILE = 'SELECT app.payroll_dts_file($1, $2) AS y';
  const rows = () => admin<Json>(`SELECT year, format, people, occasional, exported_by::text AS by, device_id::text AS device,
                                        to_jsonb(x) - 'company_id' - 'id' - 'year' - 'format' - 'people' - 'occasional' - 'exported_by'
                                          - 'device_id' - 'exported_at' AS rest
                                   FROM payroll_dts_exports x WHERE company_id = $1 ORDER BY exported_at, id`, [a.companyId]);

  it('one row per file handed out: who, device, year, format, people counts; no pay figure, no name', async () => {
    const y = (await one<{ y: Json }>(as('rh'), FILE, [2026, 'zip'])).y;
    expect(y.missing).toEqual([]);
    expect(y.check.payslips).toBe(4);
    expect(await rows()).toEqual([{ year: 2026, format: 'zip', people: 2, occasional: 1, by: a.userIds.rh, device: a.deviceId, rest: {} }]);
    await one(as('owner'), FILE, [2026, 'xml']);
    expect((await rows()).map((r) => [r.format, r.by])).toEqual([['zip', a.userIds.rh], ['xml', a.userIds.owner]]);
  });

  it('a year with something missing writes nothing; a bad format, no right or the AI channel are refused', async () => {
    const before = (await rows()).length;
    const y2025 = (await one<{ y: Json }>(as('rh'), FILE, [2025, 'zip'])).y;
    expect(y2025.missing).toEqual([]);
    // 2025: nothing paid, nothing missing for the company -> still a file (a "néant" declaration), so one more row.
    expect((await rows()).length).toBe(before + 1);
    await admin(`UPDATE company_legal_details SET tax_id = NULL WHERE company_id = $1`, [a.companyId]);
    try {
      expect((await one<{ y: Json }>(as('rh'), FILE, [2026, 'zip'])).y.missing.map((m: Json) => m.code)).toEqual(['company_tax_id']);
      expect((await rows()).length).toBe(before + 1);
    } finally {
      await admin(`UPDATE company_legal_details SET tax_id = '40404040' WHERE company_id = $1`, [a.companyId]);
    }
    await expect(q(as('rh'), FILE, [2026, 'pdf'])).rejects.toThrow('invalid_input');
    await expect(q(as('admin'), FILE, [2026, 'zip'])).rejects.toThrow('forbidden_role');
    await expect(ai(as('owner'), FILE, [2026, 'zip'])).rejects.toThrow('forbidden_role');
    await expect(q(as('owner'), 'SELECT count(*) FROM public.payroll_dts_exports')).rejects.toMatchObject({ code: '42501' });
  });

  it('append-only for every role, the migration login included', async () => {
    await expect(admin('UPDATE payroll_dts_exports SET people = 0')).rejects.toThrow('immutable_row');
    await expect(admin('DELETE FROM payroll_dts_exports')).rejects.toThrow('immutable_row');
    await expect(admin('TRUNCATE payroll_dts_exports')).rejects.toThrow('immutable_row');
  });
});

// Fable review #291, through posted payroll (company b, its own staff): a CIMR member's mtCotisationAssur is the deductible
// CIMR, CNSS + AMO stay in "autres"; three exempt allowances come out in TEXT order of the DTS code (NAT_ELEM_EXO_14, _5,
// _9, as the accepted file); more than 312 declared days in the year is a warning, never a block. The exempt-allowance
// ceilings are the 2026 row of 1175, signed for this test.
describe('app.payroll_dts_year through posted payroll: CIMR, exempt order, days over 312 (company b)', () => {
  it('a CIMR member paid three exempt allowances; declared days above 312 are named, not blocking', async () => {
    const b = await seedCompany(t, 'Déclaration fictive B');
    const asB = (role: Role): UserCtx => ({ companyId: b.companyId, userId: b.userIds[role], deviceId: b.deviceId });
    const qb = <T = Json>(role: Role, sql: string, args: unknown[] = []) => t.asUser(asB(role), (x) => x<T & Json>(sql, args));
    await qb('owner', 'SELECT app.set_payroll_enabled(true)');
    // 1175 loads the 2026 ceilings (unsigned; a legal row cannot be replaced): signed here. 10 000,00 a month: transport
    // 300,00 ≤ 500,00, panier 200,00 ≤ 26 × 35,84, représentation 100,00 ≤ 10 % of the base: all three fully exempt.
    await admin(`SELECT app.admin_verify_legal_parameter('payroll.exempt_allowances', '2026-01-01', 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')`);
    await admin(`UPDATE pay_rubrics SET active = true WHERE company_id = $1 AND code IN ('indemnite_transport', 'prime_panier', 'indemnite_representation')`,
      [b.companyId]);
    // CIMR 6 % / 7,8 % (fictitious), Al Kamil (on the whole taxable gross).
    await qb('rh', 'SELECT app.payroll_settings_set_once($1, $2, NULL, NULL, NULL, NULL, false, 600, 780, NULL, NULL, NULL, $3)',
      [randomUUID(), '2026-01-01', 'al_kamil']);
    const [row] = await admin<{ id: string }>(
      `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state, hired_on, trade)
       VALUES ($1, 'Cadre CIMR fictif', 'p/face.jpg', 0, 'permanent', 'TDTS00009', 'immatricule', '2024-01-01', 'Cadre') RETURNING id::text AS id`,
      [b.companyId]);
    const emp = row!.id;
    await qb('rh', 'SELECT app.employee_pay_terms_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [randomUUID(), emp, '2026-01-01', 'mois', 1000000, 'manual', null, true, 'cdi']);
    await qb('rh', 'SELECT app.employee_pay_facts_set_once($1, $2, $3, $4, $5, $6, $7)',
      [randomUUID(), emp, '2026-01-01', 0, 'celibataire', '9 rue Fictive, Rabat', 'virement']);
    for (let month = 1; month <= 12; month++) {
      const run = (await qb<{ id: string }>('rh', 'SELECT app.payroll_run_open_once($1, $2, $3)::text AS id', [randomUUID(), 2026, month]))[0]!.id;
      if (month === 1) {
        await qb('rh', 'SELECT app.payroll_run_fill_once($1, $2, $3, $4::jsonb)', [randomUUID(), run, emp, JSON.stringify({ variables: [
          { rubric: 'indemnite_transport', amount_centimes: 30000 }, { rubric: 'prime_panier', amount_centimes: 20000 },
          { rubric: 'indemnite_representation', amount_centimes: 10000 }] })]);
      }
      await qb('rh', 'SELECT app.payroll_run_compute($1)', [run]);
      await qb('owner', 'SELECT app.payroll_run_check_once($1, $2)', [randomUUID(), run]);
      await qb('owner', 'SELECT app.payroll_run_post_once($1, $2)', [randomUUID(), run]);
    }
    const y = (await qb<{ y: Json }>('rh', YEAR, [2026]))[0]!.y;
    const p = (y.people as Json[]).find((x) => x.employee_id === emp)!;
    const [slips] = await admin<Json>(
      `SELECT sum((totals ->> 'cimr_deductible_centimes')::bigint)::bigint AS cimr,
              sum((totals ->> 'cnss_employee_centimes')::bigint + (totals ->> 'amo_employee_centimes')::bigint)::bigint AS cnss_amo,
              sum(days_declared)::int AS days
         FROM payslips WHERE company_id = $1 AND employee_id = $2 AND status = 'valide'`, [b.companyId, emp]);
    // mtCotisationAssur = the deductible CIMR (6 % of each month's taxable gross, under the 50 % cap); CNSS + AMO in "autres".
    expect(Number(slips!.cimr)).toBeGreaterThan(0);
    expect(p.retirement_centimes).toBe(Number(slips!.cimr));
    expect(p.other_deductions_centimes).toBe(Number(slips!.cnss_amo));
    expect(p.total_deductions_centimes).toBe(p.frais_pro_centimes + p.retirement_centimes + p.other_deductions_centimes);
    // The exempt rows: panier, transport, représentation, in text order of the code.
    expect(p.exempt).toEqual([{ code: 'NAT_ELEM_EXO_14', centimes: 20000 }, { code: 'NAT_ELEM_EXO_5', centimes: 30000 },
      { code: 'NAT_ELEM_EXO_9', centimes: 10000 }]);
    expect(p.exempt_centimes).toBe(60000);
    // A full year: 26 x 12 = 312 declared days (periode), no warning.
    expect([slips!.days, p.days]).toEqual([312, 312]);
    expect((y.warnings as Json[]).some((w) => w.code === 'employee_days_over')).toBe(false);
    // The run caps declared days at 26 a month (1020), so more than 312 is an anomaly (data put right by hand, an
    // import): simulated on December's posted payslip with its guard lifted for this test. Named, never blocking.
    await t.asAdmin(async (x) => {
      await x('ALTER TABLE payslips DISABLE TRIGGER payslips_guard');
      await x(`UPDATE payslips SET days_declared = 38, totals = jsonb_set(totals, '{days_declared}', '38')
                WHERE company_id = $1 AND employee_id = $2 AND month = 12 AND status = 'valide'`, [b.companyId, emp]);
      await x('ALTER TABLE payslips ENABLE TRIGGER payslips_guard');
    });
    const over = (await qb<{ y: Json }>('rh', YEAR, [2026]))[0]!.y;
    expect((over.people as Json[]).find((x) => x.employee_id === emp)!.days).toBe(324);
    expect((over.warnings as Json[]).filter((w) => w.code === 'employee_days_over'))
      .toEqual([{ code: 'employee_days_over', subject: 'employee', id: emp, name: 'Cadre CIMR fictif' }]);
    expect((over.missing as Json[]).some((m) => m.code === 'employee_days_over')).toBe(false);
  }, 300_000);
});
