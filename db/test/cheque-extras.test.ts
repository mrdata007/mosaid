// W4-7b DB acceptance & regression tests:
// 1. Structured rejection reasons (BAM circular 5/G/97 + LCN + 'autre' with required detail)
// 2. Guided CGNC categories for non-supplier cheques + DB-enforced RH/payroll AI wall
// 3. Alerts (LCN falling due this week + issued cheques in circulation vs available bank balance)
// 4. PR #292 guard preserved: set_payment_status_once still refuses cancel/bounce on handed-over cheques (issued_paper_managed)
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, ledgerOn, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { instrumentAccount, instrumentBill } from './fixtures/issued-instruments.js';

let db: TestDb;
let a: InvoicingCo;
let bankAccountId: string;
const day = '2026-09-10';
const pinHashOwner = 'a'.repeat(64);
const pinHashAchats = 'b'.repeat(64);

const query = <T>(who: UserCtx, sql: string, args: unknown[] = []) => db.asUser(who, (q) => q<T>(sql, args));
async function val<T>(who: UserCtx, sql: string, args: unknown[] = []): Promise<T> {
  return (await query<{ v: T }>(who, sql, args))[0]!.v;
}

const asOwnerPin = <T>(sql: string, args: unknown[] = []) =>
  db.asUser({ ...a.as('owner'), deviceId: a.co.deviceId }, async (q) => {
    await q("SELECT set_config('app.cheque_session_hash',$1,true)", [pinHashOwner]);
    return q<T>(sql, args);
  });

const asAchatsPin = <T>(sql: string, args: unknown[] = []) =>
  db.asUser({ ...a.as('achats'), deviceId: a.co.deviceId }, async (q) => {
    await q("SELECT set_config('app.cheque_session_hash',$1,true)", [pinHashAchats]);
    return q<T>(sql, args);
  });

const asAi = <T>(who: UserCtx, sql: string, args: unknown[] = []) =>
  db.asUser(who, async (q) => {
    await q("SELECT set_config('app.ai_channel','1',true)");
    return q<T>(sql, args);
  });

async function createBook(kind: 'cheque' | 'lcn', series: string, first: string, last: string) {
  return val<string>(a.as('owner'), 'SELECT app.instrument_book_create($1::jsonb) AS v', [
    JSON.stringify({
      client_event_id: randomUUID(),
      bank_account_id: bankAccountId,
      kind,
      series,
      first_number: first,
      last_number: last,
    }),
  ]);
}

beforeAll(async () => {
  db = await createTestDb();
  a = await seedInvoicing(db, 'Cheque Extras SARL');
  await ledgerOn(db, a.co.companyId);
  bankAccountId = await instrumentAccount(db, a);
  await db.asAdmin((q) =>
    q(
      `INSERT INTO auth.sessions(token_hash,company_id,user_id,device_id,expires_at,pin_verified_at)
       VALUES ($1,$2,$3,$4,now()+interval '1 hour',now()),
              ($5,$2,$6,$4,now()+interval '1 hour',now())`,
      [pinHashOwner, a.co.companyId, a.co.userIds.owner, a.co.deviceId, pinHashAchats, a.co.userIds.achats],
    ),
  );
}, 240_000);

afterAll(async () => {
  await db?.db.close();
});

describe('1. Structured rejection reasons (BAM 5/G/97 + LCN + autre)', () => {
  it('lists cheque reasons (BAM 5/G/97) and LCN reasons separately, both including autre with requiresDetail', async () => {
    const chequeReasons = await val<Array<{ code: string; appliesTo: string; requiresDetail: boolean }>>(
      a.as('owner'),
      `SELECT app.instrument_rejection_reasons_list('cheque') AS v`,
    );
    const lcnReasons = await val<Array<{ code: string; appliesTo: string; requiresDetail: boolean }>>(
      a.as('owner'),
      `SELECT app.instrument_rejection_reasons_list('lcn') AS v`,
    );
    const chequeCodes = chequeReasons.map((r) => r.code);
    const lcnCodes = lcnReasons.map((r) => r.code);

    expect(chequeCodes).toEqual(
      expect.arrayContaining([
        'absence_ou_insuffisance_provision',
        'compte_cloture',
        'opposition_perte',
        'opposition_vol',
        'signature_non_conforme',
        'prescrit',
        'autre',
      ]),
    );
    expect(chequeCodes).not.toContain('lcn_provision_insuffisante');
    expect(lcnCodes).toEqual(
      expect.arrayContaining(['lcn_provision_insuffisante', 'lcn_ordre_non_payer', 'compte_cloture', 'autre']),
    );
    expect(lcnCodes).not.toContain('absence_ou_insuffisance_provision');
    expect(chequeReasons.find((r) => r.code === 'autre')?.requiresDetail).toBe(true);
    expect(chequeReasons.find((r) => r.code === 'absence_ou_insuffisance_provision')?.requiresDetail).toBe(false);
  });

  it('stores structured rejection reason on received cheque/LCN payments, enforces autre detail and kind match', async () => {
    const chqPay = await val<string>(
      a.as('owner'),
      `SELECT app.record_customer_payment_once($1,$2,'cheque',100000,$3,'{"number":"CHQ-REJ-1","bank_name":"CIH"}'::jsonb,NULL,'[]'::jsonb) AS v`,
      [randomUUID(), a.p.customer, day],
    );
    const lcnPay = await val<string>(
      a.as('owner'),
      `SELECT app.record_customer_payment_once($1,$2,'lcn',150000,$3,'{"number":"LCN-REJ-1","bank_name":"BMCE","due_date":"2026-09-20"}'::jsonb,NULL,'[]'::jsonb) AS v`,
      [randomUUID(), a.p.customer, day],
    );

    // Mismatched kind (LCN code on cheque) -> refused
    await expect(
      query(a.as('owner'), `SELECT app.set_payment_status_once($1,$2,'in','bounced',$3,'lcn_ordre_non_payer',NULL)`, [
        randomUUID(),
        chqPay,
        day,
      ]),
    ).rejects.toThrow('invalid_event');

    // 'autre' without detail -> refused
    await expect(
      query(a.as('owner'), `SELECT app.set_payment_status_once($1,$2,'in','bounced',$3,'autre','   ')`, [
        randomUUID(),
        chqPay,
        day,
      ]),
    ).rejects.toThrow('invalid_event');

    // Reason code on non-bounced status -> refused
    await expect(
      query(
        a.as('owner'),
        `SELECT app.set_payment_status_once($1,$2,'in','cleared',$3,'absence_ou_insuffisance_provision',NULL)`,
        [randomUUID(), chqPay, day],
      ),
    ).rejects.toThrow('invalid_event');

    // Valid BAM cheque rejection code with optional note
    await query(
      a.as('owner'),
      `SELECT app.set_payment_status_once($1,$2,'in','bounced',$3,'absence_ou_insuffisance_provision','Relance prévue')`,
      [randomUUID(), chqPay, day],
    );
    // Valid LCN 'autre' rejection with required detail
    await query(
      a.as('owner'),
      `SELECT app.set_payment_status_once($1,$2,'in','bounced',$3,'autre','Litige qualité marchandises')`,
      [randomUUID(), lcnPay, day],
    );

    const rows = await query<{ payment_id: string; reject_reason_code: string | null; reject_reason: string | null }>(
      a.as('owner'),
      `SELECT payment_id, reject_reason_code, reject_reason FROM app.instruments_portfolio($1::jsonb)`,
      [JSON.stringify({ direction: 'in', statuses: ['bounced'], as_of: day })],
    );
    const chqRow = rows.find((r) => r.payment_id === chqPay);
    const lcnRow = rows.find((r) => r.payment_id === lcnPay);
    expect(chqRow).toEqual({
      payment_id: chqPay,
      reject_reason_code: 'absence_ou_insuffisance_provision',
      reject_reason: 'Absence ou insuffisance de provision — Relance prévue',
    });
    expect(lcnRow).toEqual({
      payment_id: lcnPay,
      reject_reason_code: 'autre',
      reject_reason: 'Litige qualité marchandises',
    });
  });
});

describe('2. Guided CGNC non-supplier categories & DB-enforced RH/payroll AI wall', () => {
  it('filters payroll categories by role and blocks AI channel completely', async () => {
    const ownerCats = await val<Array<{ code: string; accountCode: string; isPayroll: boolean }>>(
      a.as('owner'),
      `SELECT app.cheque_non_supplier_categories_list() AS v`,
    );
    expect(ownerCats.find((c) => c.code === 'salaires')).toMatchObject({ accountCode: '4432', isPayroll: true });
    expect(ownerCats.find((c) => c.code === 'cnss')).toMatchObject({ accountCode: '4441', isPayroll: true });
    expect(ownerCats.find((c) => c.code === 'ir')).toMatchObject({ accountCode: '44525', isPayroll: true });
    expect(ownerCats.find((c) => c.code === 'tva')).toMatchObject({ accountCode: '4456', isPayroll: false });

    const achatsCats = await val<Array<{ code: string; isPayroll: boolean }>>(
      a.as('achats'),
      `SELECT app.cheque_non_supplier_categories_list() AS v`,
    );
    expect(achatsCats.some((c) => c.isPayroll)).toBe(false);
    expect(achatsCats.some((c) => c.code === 'tva')).toBe(true);

    // AI channel blocked at DB layer
    await expect(asAi(a.as('owner'), `SELECT app.cheque_non_supplier_categories_list()`)).rejects.toThrow(
      'forbidden_role',
    );
  });

  it('posts non-payroll category cheque to CGNC 4456, reverses on rejection, and never mutates posted entry', async () => {
    const bookId = await createBook('cheque', 'CAT-NP', '0002001', '0002005');
    const paperId = await val<string>(a.as('achats'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        book_id: bookId,
        non_supplier_category: 'tva',
        payee_name: 'Trésorerie Générale du Royaume',
        amount_centimes: 350_000,
        words_lang: 'fr',
        place: 'Casablanca',
        issue_date: day,
      }),
    ]);

    const saved = await val<{ nonSupplierCategory: string; accountCode: string }>(
      a.as('achats'),
      'SELECT app.issued_get($1) AS v',
      [paperId],
    );
    expect(saved.nonSupplierCategory).toBe('tva');
    expect(saved.accountCode).toBe('4456');

    // Hand over with PIN -> posts Dr 4456 / Cr 5141 under source_type = 'issued_instrument'
    await asAchatsPin(`SELECT app.instrument_give($1,$2,'0002001',true,$3,NULL)`, [randomUUID(), paperId, 'Percepteur']);
    const afterGive = await val<{ ledgerEntryId: string | null }>(a.as('owner'), 'SELECT app.issued_get($1) AS v', [
      paperId,
    ]);
    expect(afterGive.ledgerEntryId).toBeTruthy();

    const lines = await db.asAdmin((q) =>
      q<{ code: string; debit: string; credit: string; source_type: string }>(
        `SELECT la.code, ll.debit_centimes::text AS debit, ll.credit_centimes::text AS credit, le.source_type
           FROM ledger_entries le
           JOIN ledger_lines ll ON ll.entry_id = le.id
           JOIN ledger_accounts la ON la.id = ll.account_id
          WHERE le.id = $1
          ORDER BY ll.debit_centimes DESC`,
        [afterGive.ledgerEntryId],
      ),
    );
    expect(lines).toEqual([
      { code: '4456', debit: '350000', credit: '0', source_type: 'issued_instrument' },
      { code: '5141', debit: '0', credit: '350000', source_type: 'issued_instrument' },
    ]);

    // Reject with structured BAM reason -> creates reversal entry (never mutates original)
    const todayIso = await val<string>(a.as('owner'), `SELECT app.today()::text AS v`);
    await asAchatsPin(`SELECT app.instrument_outcome($1,$2,'rejected',$3,NULL,NULL,'signature_non_conforme')`, [
      randomUUID(),
      paperId,
      todayIso,
    ]);
    const afterRej = await val<{ outcome: string; rejectReasonCode: string; rejectReason: string }>(
      a.as('owner'),
      'SELECT app.issued_get($1) AS v',
      [paperId],
    );
    expect(afterRej.outcome).toBe('rejected');
    expect(afterRej.rejectReasonCode).toBe('signature_non_conforme');
    expect(afterRej.rejectReason).toBe('Signature non conforme ou absente');

    const reversals = await db.asAdmin((q) =>
      q<{ id: string; source_type: string }>(
        `SELECT id, source_type FROM ledger_entries WHERE reverses_id = $1`,
        [afterGive.ledgerEntryId],
      ),
    );
    expect(reversals).toHaveLength(1);
    expect(reversals[0]!.source_type).toBe('issued_instrument');
  });

  it('enforces DB RH/payroll AI wall on salaires (4432), cnss (4441), ir (44525) cheques', async () => {
    const bookId = await createBook('cheque', 'CAT-PAY', '0003001', '0003005');

    // Non-payroll role (achats) CANNOT save a payroll-category cheque
    await expect(
      val(a.as('achats'), 'SELECT app.issued_save($1::jsonb) AS v', [
        JSON.stringify({
          client_event_id: randomUUID(),
          book_id: bookId,
          non_supplier_category: 'salaires',
          payee_name: 'Employé Confidentiel',
          amount_centimes: 700_000,
          words_lang: 'fr',
          place: 'Rabat',
          issue_date: day,
        }),
      ]),
    ).rejects.toThrow('forbidden_role');

    // AI channel CANNOT save a payroll cheque
    await expect(
      asAi(a.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
        JSON.stringify({
          client_event_id: randomUUID(),
          book_id: bookId,
          non_supplier_category: 'salaires',
          payee_name: 'Employé Confidentiel',
          amount_centimes: 700_000,
          words_lang: 'fr',
          place: 'Rabat',
          issue_date: day,
        }),
      ]),
    ).rejects.toThrow('forbidden_role');

    // Owner saves and hands over a salaires (4432) cheque
    const salPaper = await val<string>(a.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        book_id: bookId,
        non_supplier_category: 'salaires',
        payee_name: 'Employé Confidentiel',
        amount_centimes: 700_000,
        words_lang: 'fr',
        place: 'Rabat',
        issue_date: day,
      }),
    ]);

    // Non-payroll role cannot see it in issued_list or issued_get
    const achatsList = await val<Array<{ id: string }>>(a.as('achats'), 'SELECT app.issued_list() AS v');
    expect(achatsList.some((p) => p.id === salPaper)).toBe(false);
    await expect(query(a.as('achats'), 'SELECT app.issued_get($1)', [salPaper])).rejects.toThrow('not_found');

    // AI channel blocked on issued_list and issued_get
    await expect(asAi(a.as('owner'), 'SELECT app.issued_list()')).rejects.toThrow('forbidden_role');
    await expect(asAi(a.as('owner'), 'SELECT app.issued_get($1)', [salPaper])).rejects.toThrow('forbidden_role');

    // Hand over with owner PIN -> posts under source_type = 'pay_run' with neutral label (no employee name!)
    await asOwnerPin(`SELECT app.instrument_give($1,$2,'0003001',true,NULL,NULL)`, [randomUUID(), salPaper]);
    const salDetail = await val<{ ledgerEntryId: string }>(a.as('owner'), 'SELECT app.issued_get($1) AS v', [salPaper]);
    expect(salDetail.ledgerEntryId).toBeTruthy();

    const entry = await db.asAdmin((q) =>
      q<{ source_type: string; label: string }>(
        `SELECT source_type, label FROM ledger_entries WHERE id = $1`,
        [salDetail.ledgerEntryId],
      ),
    );
    expect(entry[0]!.source_type).toBe('pay_run');
    expect(entry[0]!.label).not.toContain('Employé Confidentiel');

    // DB AI ledger wall MUST hide this entry when app.ai_channel = '1'
    const hiddenUnderAi = (
      await asAi<{ ids: string[] }>(a.as('owner'), `SELECT app._ledger_ai_hidden_entries($1) AS ids`, [a.co.companyId])
    )[0]!.ids;
    expect(hiddenUnderAi).toContain(salDetail.ledgerEntryId);

    // Rejecting reverses under source_type = 'pay_run' and the reversal is ALSO hidden from AI!
    const todayIso = await val<string>(a.as('owner'), `SELECT app.today()::text AS v`);
    await asOwnerPin(`SELECT app.instrument_outcome($1,$2,'rejected',$3,NULL,NULL,'absence_ou_insuffisance_provision')`, [
      randomUUID(),
      salPaper,
      todayIso,
    ]);
    const [rev] = await db.asAdmin((q) =>
      q<{ id: string; source_type: string }>(`SELECT id, source_type FROM ledger_entries WHERE reverses_id = $1`, [
        salDetail.ledgerEntryId,
      ]),
    );
    expect(rev!.source_type).toBe('pay_run');
    const hiddenAfterRev = (
      await asAi<{ ids: string[] }>(a.as('owner'), `SELECT app._ledger_ai_hidden_entries($1) AS ids`, [a.co.companyId])
    )[0]!.ids;
    expect(hiddenAfterRev).toContain(rev!.id);
  });
});

describe('3. Alerts (LCN due this week + cheques in circulation vs bank balance)', () => {
  it('detects LCN due this week, compares circulation vs bank balance without double-counting, and respects AI/payroll walls', async () => {
    // Seed an outgoing LCN due within 3 days of `day` (2026-09-13) and one outside week (2026-09-30)
    await val<string>(
      a.as('owner'),
      `SELECT app.record_supplier_payment_once($1,$2,'lcn',220000,$3,'{"number":"LCN-DUE-W","bank_name":"CIH","due_date":"2026-09-13"}'::jsonb,NULL,'[]'::jsonb) AS v`,
      [randomUUID(), a.p.supplier, day],
    );
    await val<string>(
      a.as('owner'),
      `SELECT app.record_supplier_payment_once($1,$2,'lcn',90000,$3,'{"number":"LCN-LATER","bank_name":"CIH","due_date":"2026-09-30"}'::jsonb,NULL,'[]'::jsonb) AS v`,
      [randomUUID(), a.p.supplier, day],
    );
    // Seed an incoming LCN due in 5 days (2026-09-15)
    await val<string>(
      a.as('owner'),
      `SELECT app.record_customer_payment_once($1,$2,'lcn',180000,$3,'{"number":"LCN-IN-W","bank_name":"BMCE","due_date":"2026-09-15"}'::jsonb,NULL,'[]'::jsonb) AS v`,
      [randomUUID(), a.p.customer, day],
    );

    // Seed an outgoing uncashed cheque payment (500 000 centimes)
    await val<string>(
      a.as('owner'),
      `SELECT app.record_supplier_payment_once($1,$2,'cheque',500000,$3,'{"number":"CHQ-CIRC-1","bank_name":"CIH"}'::jsonb,NULL,'[]'::jsonb) AS v`,
      [randomUUID(), a.p.supplier, day],
    );

    // Also hand over a standalone payroll-category cheque (400 000) so we verify non-payroll role does NOT see its amount
    const bookId = await createBook('cheque', 'CIRC', '0004001', '0004005');
    const payChq = await val<string>(a.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        book_id: bookId,
        non_supplier_category: 'cnss',
        payee_name: 'CNSS',
        amount_centimes: 400_000,
        words_lang: 'fr',
        place: 'Rabat',
        issue_date: day,
      }),
    ]);
    await asOwnerPin(`SELECT app.instrument_give($1,$2,'0004001',true,NULL,NULL)`, [randomUUID(), payChq]);

    // Record bank balance of 600 000 centimes (less than owner's 900 000 circulation -> danger!)
    await query(a.as('owner'), `SELECT app.set_bank_balance_once($1,$2,600000)`, [randomUUID(), day]);

    const ownerAlerts = await val<{
      lcnDueThisWeek: {
        outgoing: { count: number; totalCentimes: number; items: Array<{ instrumentNumber: string }> };
        incoming: { count: number; totalCentimes: number; items: Array<{ instrumentNumber: string }> };
      };
      circulationVsBalance: {
        inCirculationCount: number;
        inCirculationCentimes: number;
        bankBalanceCentimes: number;
        projectedBalanceCentimes: number;
        alertLevel: string;
      };
    }>(a.as('owner'), 'SELECT app.cheques_alerts($1) AS v', [day]);

    expect(ownerAlerts.lcnDueThisWeek.outgoing.count).toBe(1);
    expect(ownerAlerts.lcnDueThisWeek.outgoing.totalCentimes).toBe(220_000);
    expect(ownerAlerts.lcnDueThisWeek.outgoing.items[0]!.instrumentNumber).toBe('LCN-DUE-W');

    expect(ownerAlerts.lcnDueThisWeek.incoming.count).toBe(1);
    expect(ownerAlerts.lcnDueThisWeek.incoming.totalCentimes).toBe(180_000);
    expect(ownerAlerts.lcnDueThisWeek.incoming.items[0]!.instrumentNumber).toBe('LCN-IN-W');

    expect(ownerAlerts.circulationVsBalance.inCirculationCentimes).toBe(900_000);
    expect(ownerAlerts.circulationVsBalance.bankBalanceCentimes).toBe(600_000);
    expect(ownerAlerts.circulationVsBalance.projectedBalanceCentimes).toBe(-300_000);
    expect(ownerAlerts.circulationVsBalance.alertLevel).toBe('danger');

    // Non-payroll role (achats) does NOT get the 400 000 payroll cheque leaked into circulation sum!
    const achatsAlerts = await val<{ circulationVsBalance: { inCirculationCentimes: number } }>(
      a.as('achats'),
      'SELECT app.cheques_alerts($1) AS v',
      [day],
    );
    expect(achatsAlerts.circulationVsBalance.inCirculationCentimes).toBe(500_000);

    // AI channel blocked at DB layer
    await expect(asAi(a.as('owner'), 'SELECT app.cheques_alerts($1)', [day])).rejects.toThrow('forbidden_role');
  });
});

describe('4. PR #292 guard preserved (issued_paper_managed)', () => {
  it('still refuses cancel and bounce via generic set_payment_status_once on a handed-over supplier cheque', async () => {
    const bookId = await createBook('cheque', 'PR292', '0005001', '0005005');
    const billId = await instrumentBill(db, a, 120_000, 0);
    const paperId = await val<string>(a.as('achats'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        book_id: bookId,
        supplier_id: a.p.supplier,
        amount_centimes: 120_000,
        words_lang: 'fr',
        place: 'Rabat',
        issue_date: day,
        allocations: [{ document_id: billId, amount_centimes: 120_000 }],
      }),
    ]);

    await asAchatsPin(`SELECT app.instrument_give($1,$2,'0005001',true,NULL,NULL)`, [randomUUID(), paperId]);
    const detail = await val<{ paymentId: string }>(a.as('achats'), 'SELECT app.issued_get($1) AS v', [paperId]);
    expect(detail.paymentId).toBeTruthy();

    const todayIso = await val<string>(a.as('owner'), `SELECT app.today()::text AS v`);
    // Generic payment status op MUST still refuse 'cancelled' AND 'bounced' (even with structured reason code!)
    await expect(
      query(a.as('owner'), `SELECT app.set_payment_status_once($1,$2,'out','cancelled',$3)`, [
        randomUUID(),
        detail.paymentId,
        todayIso,
      ]),
    ).rejects.toThrow('issued_paper_managed');

    await expect(
      query(
        a.as('owner'),
        `SELECT app.set_payment_status_once($1,$2,'out','bounced',$3,'absence_ou_insuffisance_provision',NULL)`,
        [randomUUID(), detail.paymentId, todayIso],
      ),
    ).rejects.toThrow('issued_paper_managed');
  });
});

describe('5. Verifier hardening regressions (audit_log wall, live print/leaf/book isolation, ledger_checks_payroll, noticeReceivedOn follow-up)', () => {
  it('masks payroll cheque fields in audit_log and hides payroll cheque audit rows from AI and non-payroll audit.view callers', async () => {
    const bookId = await createBook('cheque', 'AUD-WALL', '0006001', '0006005');
    const salPaper = await val<string>(a.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        book_id: bookId,
        non_supplier_category: 'salaires',
        payee_name: 'Salarié Secret Audit',
        amount_centimes: 812_345,
        words_lang: 'fr',
        place: 'Rabat',
        issue_date: day,
      }),
    ]);
    const tvaPaper = await val<string>(a.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        book_id: bookId,
        non_supplier_category: 'tva',
        payee_name: 'TGR Audit Visible',
        amount_centimes: 123_456,
        words_lang: 'fr',
        place: 'Rabat',
        issue_date: day,
      }),
    ]);

    // Owner sees masked payroll audit row (no plaintext name or amount) and plain non-payroll audit row
    const ownerSalRows = await query<{ new_row: Record<string, unknown> }>(
      a.as('owner'),
      `SELECT new_row FROM audit_log WHERE table_name = 'issued_instruments' AND row_id = $1`,
      [salPaper],
    );
    expect(ownerSalRows.length).toBeGreaterThan(0);
    for (const r of ownerSalRows) {
      expect(JSON.stringify(r.new_row)).not.toContain('Salarié Secret Audit');
      expect(JSON.stringify(r.new_row)).not.toContain('812345');
      expect(r.new_row.payee_name).toBe('[masqué]');
      expect(r.new_row.amount_centimes).toBe('[masqué]');
    }

    const ownerTvaRows = await query<{ new_row: Record<string, unknown> }>(
      a.as('owner'),
      `SELECT new_row FROM audit_log WHERE table_name = 'issued_instruments' AND row_id = $1`,
      [tvaPaper],
    );
    expect(ownerTvaRows.length).toBeGreaterThan(0);
    expect(ownerTvaRows[0]!.new_row.payee_name).toBe('TGR Audit Visible');

    // AI channel (even as owner!) sees ZERO audit_log rows for the payroll cheque
    const aiSalRows = await asAi(
      a.as('owner'),
      `SELECT id FROM audit_log WHERE table_name = 'issued_instruments' AND row_id = $1`,
      [salPaper],
    );
    expect(aiSalRows).toHaveLength(0);

    // Non-payroll role granted audit.view + supplier_payments.view sees the TVA cheque audit row, NEVER the payroll cheque
    await db.asAdmin((q) =>
      q(
        `INSERT INTO public.role_permissions (company_id, role_id, permission_code)
         SELECT m.company_id, m.role_id, 'audit.view'
           FROM public.memberships m
          WHERE m.company_id = $1 AND m.user_id = $2
         ON CONFLICT DO NOTHING`,
        [a.co.companyId, a.co.userIds.achats],
      ),
    );
    const achatsSalAudit = await query(
      a.as('achats'),
      `SELECT id FROM audit_log WHERE table_name = 'issued_instruments' AND row_id = $1`,
      [salPaper],
    );
    const achatsTvaAudit = await query(
      a.as('achats'),
      `SELECT id FROM audit_log WHERE table_name = 'issued_instruments' AND row_id = $1`,
      [tvaPaper],
    );
    expect(achatsSalAudit).toHaveLength(0);
    expect(achatsTvaAudit.length).toBeGreaterThan(0);
  });

  it('blocks non-payroll cheques.issue user from live print, batch lock, print history, leaf void, and book leaf paper ID on payroll cheques', async () => {
    const bookId = await createBook('cheque', 'PRT-WALL', '0007001', '0007005');
    const salPaper = await val<string>(a.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        book_id: bookId,
        non_supplier_category: 'salaires',
        payee_name: 'Salarié Print Lock',
        amount_centimes: 550_000,
        words_lang: 'fr',
        place: 'Rabat',
        issue_date: day,
      }),
    ]);
    const ownerDetail = await val<{ leafId: string; leafNumber: string }>(
      a.as('owner'),
      'SELECT app.issued_get($1) AS v',
      [salPaper],
    );

    // Non-payroll role with valid PIN cannot begin live print or batch-lock or void leaf or inspect history
    await expect(
      asAchatsPin(`SELECT app.instrument_live_begin($1,$2,$3,NULL,NULL)`, [
        salPaper,
        randomUUID(),
        ownerDetail.leafNumber,
      ]),
    ).rejects.toThrow('forbidden_role');

    await expect(
      asAchatsPin(`SELECT app.instrument_live_lock_batch(ARRAY[$1::uuid])`, [salPaper]),
    ).rejects.toThrow('forbidden_role');

    await expect(query(a.as('achats'), `SELECT app.instrument_print_history($1)`, [salPaper])).rejects.toThrow(
      'not_found',
    );

    await expect(
      asAchatsPin(`SELECT app.instrument_leaf_void($1,'spoiled','Tentative annulation',NULL)`, [ownerDetail.leafId]),
    ).rejects.toThrow('forbidden_role');

    // instrument_book_get hides issuedInstrumentId from non-payroll role while owner still sees it
    const achatsBook = await val<{ leaves: Array<{ id: string; issuedInstrumentId: string | null }> }>(
      a.as('achats'),
      'SELECT app.instrument_book_get($1) AS v',
      [bookId],
    );
    const ownerBook = await val<{ leaves: Array<{ id: string; issuedInstrumentId: string | null }> }>(
      a.as('owner'),
      'SELECT app.instrument_book_get($1) AS v',
      [bookId],
    );
    expect(achatsBook.leaves.find((l) => l.id === ownerDetail.leafId)?.issuedInstrumentId).toBeNull();
    expect(ownerBook.leaves.find((l) => l.id === ownerDetail.leafId)?.issuedInstrumentId).toBe(salPaper);
  });

  it('keeps app.ledger_checks() diff_centimes = 0 after giving AND after rejecting salaires and avance_personnel cheques', async () => {
    const bookId = await createBook('cheque', 'CHK-PAY', '0008001', '0008005');
    const salId = await val<string>(a.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        book_id: bookId,
        non_supplier_category: 'salaires',
        payee_name: 'Salarié Check',
        amount_centimes: 400_000,
        words_lang: 'fr',
        place: 'Rabat',
        issue_date: day,
      }),
    ]);
    const advId = await val<string>(a.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        book_id: bookId,
        non_supplier_category: 'avance_personnel',
        payee_name: 'Avance Check',
        amount_centimes: 150_000,
        words_lang: 'fr',
        place: 'Rabat',
        issue_date: day,
      }),
    ]);

    await asOwnerPin(`SELECT app.instrument_give($1,$2,'0008001',true,NULL,NULL)`, [randomUUID(), salId]);
    await asOwnerPin(`SELECT app.instrument_give($1,$2,'0008002',true,NULL,NULL)`, [randomUUID(), advId]);

    const checksAfterGive = await query<{ code: string; diff_centimes: string }>(
      a.as('owner'),
      `SELECT code, diff_centimes::text FROM app.ledger_checks() WHERE code IN ('payroll_net_due', 'payroll_advances_open')`,
    );
    expect(checksAfterGive).toHaveLength(2);
    for (const row of checksAfterGive) {
      expect(Number(row.diff_centimes), `after give ${row.code}`).toBe(0);
    }

    // Now reject both cheques -> ledger entries reverse and ledger_checks() MUST stay at diff_centimes = 0!
    const todayIso = await val<string>(a.as('owner'), `SELECT app.today()::text AS v`);
    await asOwnerPin(`SELECT app.instrument_outcome($1,$2,'rejected',$3,NULL,NULL,'absence_ou_insuffisance_provision')`, [
      randomUUID(),
      salId,
      todayIso,
    ]);
    await asOwnerPin(`SELECT app.instrument_outcome($1,$2,'rejected',$3,NULL,NULL,'signature_non_conforme')`, [
      randomUUID(),
      advId,
      todayIso,
    ]);

    const checksAfterReject = await query<{ code: string; diff_centimes: string }>(
      a.as('owner'),
      `SELECT code, diff_centimes::text FROM app.ledger_checks() WHERE code IN ('payroll_net_due', 'payroll_advances_open')`,
    );
    expect(checksAfterReject).toHaveLength(2);
    for (const row of checksAfterReject) {
      expect(Number(row.diff_centimes), `after reject ${row.code}`).toBe(0);
    }
  });

  it('allows recording follow-up noticeReceivedOn after a structured BAM rejection (with or without p_reason_code)', async () => {
    const bookId = await createBook('cheque', 'NOT-FLW', '0009001', '0009005');
    const paperId = await val<string>(a.as('achats'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        book_id: bookId,
        non_supplier_category: 'loyer',
        payee_name: 'Bailleur Atlas',
        amount_centimes: 200_000,
        words_lang: 'fr',
        place: 'Casablanca',
        issue_date: day,
      }),
    ]);
    await asAchatsPin(`SELECT app.instrument_give($1,$2,'0009001',true,NULL,NULL)`, [randomUUID(), paperId]);

    const todayIso = await val<string>(a.as('owner'), `SELECT app.today()::text AS v`);
    // Initial structured rejection without notice date
    await asAchatsPin(`SELECT app.instrument_outcome($1,$2,'rejected',$3,NULL,NULL,'absence_ou_insuffisance_provision')`, [
      randomUUID(),
      paperId,
      todayIso,
    ]);
    const beforeNotice = await val<{ rejectReason: string; rejectReasonCode: string; noticeReceivedOn: string | null }>(
      a.as('achats'),
      'SELECT app.issued_get($1) AS v',
      [paperId],
    );
    expect(beforeNotice.rejectReasonCode).toBe('absence_ou_insuffisance_provision');
    expect(beforeNotice.noticeReceivedOn).toBeNull();

    // Follow-up recording noticeReceivedOn WITHOUT passing p_reason_code -> succeeds and preserves rejectReasonCode
    await asAchatsPin(`SELECT app.instrument_outcome($1,$2,'rejected',$3,$4,$5,NULL)`, [
      randomUUID(),
      paperId,
      todayIso,
      beforeNotice.rejectReason,
      todayIso,
    ]);
    const afterNotice = await val<{ rejectReason: string; rejectReasonCode: string; noticeReceivedOn: string | null }>(
      a.as('achats'),
      'SELECT app.issued_get($1) AS v',
      [paperId],
    );
    expect(afterNotice.rejectReasonCode).toBe('absence_ou_insuffisance_provision');
    expect(afterNotice.noticeReceivedOn).toBe(todayIso);
  });
});

describe('6. Multi-bank-account ledger routing (1165 integration) & ledger_entry_id FK', () => {
  it('routes non-payroll and payroll category cheques (give + rejection reversal) to the cheque book bank sub-account 5141x / BQn', async () => {
    const multi = await seedInvoicing(db, 'Multi Bank Cheques SARL');
    await ledgerOn(db, multi.co.companyId);
    const pinMulti = 'c'.repeat(64);
    await db.asAdmin((q) =>
      q(
        `INSERT INTO auth.sessions(token_hash,company_id,user_id,device_id,expires_at,pin_verified_at)
         VALUES ($1,$2,$3,$4,now()+interval '1 hour',now())`,
        [pinMulti, multi.co.companyId, multi.co.userIds.owner, multi.co.deviceId],
      ),
    );
    const asMultiPin = <T>(sql: string, args: unknown[] = []) =>
      db.asUser({ ...multi.as('owner'), deviceId: multi.co.deviceId }, async (q) => {
        await q("SELECT set_config('app.cheque_session_hash',$1,true)", [pinMulti]);
        return q<T>(sql, args);
      });

    // Provision 2 bank accounts -> 1165 creates 51411/BQ1 and 51412/BQ2
    const keyId = randomUUID();
    const wrapped = 'test:' + Buffer.alloc(60, 65).toString('base64');
    const enc = Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56, 70)]);
    await db.asAdmin((q) =>
      q('INSERT INTO public.company_file_keys (id, company_id, wrapped_key) VALUES ($1, $2, $3)', [
        keyId,
        multi.co.companyId,
        wrapped,
      ]),
    );
    const bank1 = randomUUID();
    const bank2 = randomUUID();
    await query(multi.as('owner'), 'SELECT app.bank_account_add_once($1,$2,$3,$4,$5,$6,$7,$8)', [
      randomUUID(),
      bank1,
      'Banque Principale',
      'Attijariwafa',
      keyId,
      enc,
      '1111',
      randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, ''),
    ]);
    await query(multi.as('owner'), 'SELECT app.bank_account_add_once($1,$2,$3,$4,$5,$6,$7,$8)', [
      randomUUID(),
      bank2,
      'Banque Secondaire',
      'CIH Bank',
      keyId,
      enc,
      '2222',
      randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, ''),
    ]);

    const [target2] = await db.asAdmin((q) =>
      q<{ account_code: string; journal_code: string }>(
        `SELECT a.code AS account_code, j.code AS journal_code
           FROM public.ledger_journals j
           JOIN public.ledger_account_rules r
             ON r.company_id = j.company_id AND r.key = 'bank'
            AND r.scope_type = 'bank_account' AND r.scope_id = j.bank_account_id
           JOIN public.ledger_accounts a
             ON a.company_id = r.company_id AND a.id = r.account_id
          WHERE j.company_id = $1 AND j.bank_account_id = $2`,
        [multi.co.companyId, bank2],
      ),
    );
    expect(target2!.account_code).toMatch(/^5141[1-9]$/);
    expect(target2!.journal_code).toMatch(/^BQ[1-9]$/);

    const book2 = await val<string>(multi.as('owner'), 'SELECT app.instrument_book_create($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        bank_account_id: bank2,
        kind: 'cheque',
        series: 'B2',
        first_number: '0010001',
        last_number: '0010005',
      }),
    ]);

    // 1. Non-payroll category (loyer 6131) on bank2
    const npPaper = await val<string>(multi.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        book_id: book2,
        non_supplier_category: 'loyer',
        payee_name: 'Bailleur B2',
        amount_centimes: 250_000,
        words_lang: 'fr',
        place: 'Casablanca',
        issue_date: day,
      }),
    ]);
    await asMultiPin(`SELECT app.instrument_give($1,$2,'0010001',true,NULL,NULL)`, [randomUUID(), npPaper]);
    const npGive = await val<{ ledgerEntryId: string }>(multi.as('owner'), 'SELECT app.issued_get($1) AS v', [npPaper]);

    const npGiveLines = await db.asAdmin((q) =>
      q<{ journal: string; code: string; debit: string; credit: string }>(
        `SELECT j.code AS journal, a.code, l.debit_centimes::text AS debit, l.credit_centimes::text AS credit
           FROM public.ledger_entries e
           JOIN public.ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
           JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
           JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
          WHERE e.id = $1
          ORDER BY l.debit_centimes DESC`,
        [npGive.ledgerEntryId],
      ),
    );
    expect(npGiveLines).toEqual([
      { journal: target2!.journal_code, code: '6131', debit: '250000', credit: '0' },
      { journal: target2!.journal_code, code: target2!.account_code, debit: '0', credit: '250000' },
    ]);

    const todayIso = await val<string>(multi.as('owner'), `SELECT app.today()::text AS v`);
    await asMultiPin(`SELECT app.instrument_outcome($1,$2,'rejected',$3,NULL,NULL,'signature_non_conforme')`, [
      randomUUID(),
      npPaper,
      todayIso,
    ]);
    const npRevLines = await db.asAdmin((q) =>
      q<{ journal: string; code: string; debit: string; credit: string }>(
        `SELECT j.code AS journal, a.code, l.debit_centimes::text AS debit, l.credit_centimes::text AS credit
           FROM public.ledger_entries e
           JOIN public.ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
           JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
           JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
          WHERE e.reverses_id = $1
          ORDER BY l.debit_centimes DESC`,
        [npGive.ledgerEntryId],
      ),
    );
    expect(npRevLines).toEqual([
      { journal: target2!.journal_code, code: target2!.account_code, debit: '250000', credit: '0' },
      { journal: target2!.journal_code, code: '6131', debit: '0', credit: '250000' },
    ]);

    // 2. Payroll category (salaires 4432) on bank2
    const payPaper = await val<string>(multi.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        book_id: book2,
        non_supplier_category: 'salaires',
        payee_name: 'Salarié B2',
        amount_centimes: 310_000,
        words_lang: 'fr',
        place: 'Casablanca',
        issue_date: day,
      }),
    ]);
    await asMultiPin(`SELECT app.instrument_give($1,$2,'0010002',true,NULL,NULL)`, [randomUUID(), payPaper]);
    const payGive = await val<{ ledgerEntryId: string }>(multi.as('owner'), 'SELECT app.issued_get($1) AS v', [
      payPaper,
    ]);

    const payGiveLines = await db.asAdmin((q) =>
      q<{ source_type: string; journal: string; code: string; debit: string; credit: string }>(
        `SELECT e.source_type, j.code AS journal, a.code, l.debit_centimes::text AS debit, l.credit_centimes::text AS credit
           FROM public.ledger_entries e
           JOIN public.ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
           JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
           JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
          WHERE e.id = $1
          ORDER BY l.debit_centimes DESC`,
        [payGive.ledgerEntryId],
      ),
    );
    expect(payGiveLines).toEqual([
      { source_type: 'pay_run', journal: target2!.journal_code, code: '4432', debit: '310000', credit: '0' },
      { source_type: 'pay_run', journal: target2!.journal_code, code: target2!.account_code, debit: '0', credit: '310000' },
    ]);

    await asMultiPin(`SELECT app.instrument_outcome($1,$2,'rejected',$3,NULL,NULL,'absence_ou_insuffisance_provision')`, [
      randomUUID(),
      payPaper,
      todayIso,
    ]);
    const payRevLines = await db.asAdmin((q) =>
      q<{ source_type: string; journal: string; code: string; debit: string; credit: string }>(
        `SELECT e.source_type, j.code AS journal, a.code, l.debit_centimes::text AS debit, l.credit_centimes::text AS credit
           FROM public.ledger_entries e
           JOIN public.ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
           JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
           JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
          WHERE e.reverses_id = $1
          ORDER BY l.debit_centimes DESC`,
        [payGive.ledgerEntryId],
      ),
    );
    expect(payRevLines).toEqual([
      { source_type: 'pay_run', journal: target2!.journal_code, code: target2!.account_code, debit: '310000', credit: '0' },
      { source_type: 'pay_run', journal: target2!.journal_code, code: '4432', debit: '0', credit: '310000' },
    ]);

    const checks = await query<{ code: string; diff_centimes: string }>(
      multi.as('owner'),
      `SELECT code, diff_centimes::text FROM app.ledger_checks() WHERE code = 'payroll_net_due'`,
    );
    expect(checks).toHaveLength(1);
    expect(Number(checks[0]!.diff_centimes)).toBe(0);

    // 3. Verify composite FK (company_id, ledger_entry_id) -> ledger_entries(company_id, id)
    const fks = await db.asAdmin((q) =>
      q<{ def: string }>(
        `SELECT pg_get_constraintdef(c.oid) AS def
           FROM pg_constraint c
          WHERE c.conrelid = 'public.issued_instruments'::regclass AND c.contype = 'f'
            AND pg_get_constraintdef(c.oid) LIKE '%ledger_entry_id%'`,
      ),
    );
    expect(fks).toHaveLength(1);
    expect(fks[0]!.def).toContain('FOREIGN KEY (company_id, ledger_entry_id) REFERENCES ledger_entries(company_id, id)');
  });
});
