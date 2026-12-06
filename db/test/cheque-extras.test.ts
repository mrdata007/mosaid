// W4-7b DB acceptance & regression tests:
// 1. Structured rejection reasons (BAM circular 5/G/97 + LCN + 'autre' with required detail)
// 2. Guided CGNC categories for non-supplier cheques + DB-enforced RH/payroll AI wall
// 3. Alerts (LCN falling due this week + issued cheques in circulation vs available bank balance)
// 4. PR #292 guard preserved: set_payment_status_once still refuses cancel/bounce on handed-over cheques (issued_paper_managed)
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, ledgerOn, lockPeriodForTest, type TestDb, type UserCtx } from '../src/testing.js';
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

    // Hand over with PIN -> posts Dr 4456 / Cr 51419 under source_type = 'issued_instrument' (routed via 51419 per 1189)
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
      { code: '51419', debit: '0', credit: '350000', source_type: 'issued_instrument' },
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
      { journal: target2!.journal_code, code: '51419', debit: '0', credit: '250000' },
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
      { journal: target2!.journal_code, code: '51419', debit: '250000', credit: '0' },
      { journal: target2!.journal_code, code: '6131', debit: '0', credit: '250000' },
    ]);

    // 2. Payroll category (salaires 4432) on bank2: handover posts Dr 4432 / Cr 51419 on BQ2, rejection reverses 51419 -> 4432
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
      { source_type: 'pay_run', journal: target2!.journal_code, code: '51419', debit: '0', credit: '310000' },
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
      { source_type: 'pay_run', journal: target2!.journal_code, code: '51419', debit: '310000', credit: '0' },
      { source_type: 'pay_run', journal: target2!.journal_code, code: '4432', debit: '0', credit: '310000' },
    ]);

    const checks = await query<{ code: string; diff_centimes: string }>(
      multi.as('owner'),
      `SELECT code, diff_centimes::text FROM app.ledger_checks() WHERE code IN ('payroll_net_due', 'cheques_issued')`,
    );
    expect(checks.length).toBeGreaterThanOrEqual(2);
    for (const c of checks) expect(Number(c.diff_centimes)).toBe(0);

    // 3. Verify composite FKs (company_id, ledger_entry_id) and (company_id, clearing_ledger_entry_id)
    const fks = await db.asAdmin((q) =>
      q<{ def: string }>(
        `SELECT pg_get_constraintdef(c.oid) AS def
           FROM pg_constraint c
          WHERE c.conrelid = 'public.issued_instruments'::regclass AND c.contype = 'f'
            AND pg_get_constraintdef(c.oid) LIKE '%ledger_entry_id%'`,
      ),
    );
    const defs = fks.map((r) => r.def);
    expect(defs).toEqual(
      expect.arrayContaining([
        expect.stringContaining('FOREIGN KEY (company_id, ledger_entry_id) REFERENCES ledger_entries(company_id, id)'),
        expect.stringContaining('FOREIGN KEY (company_id, clearing_ledger_entry_id) REFERENCES ledger_entries(company_id, id)'),
      ]),
    );
  });
});

describe('7. Post-#303 integration (1189): merged summary/get, payroll bank filters, reconciliation, 1241 carry-in, and 51419 -> 5141x', () => {
  async function stageBalancedStmt(
    asPin: <T>(sql: string, args?: unknown[]) => Promise<T[]>,
    bankId: string,
    start: string,
    end: string,
    opening: number,
    rows: [string, string, number][],
  ) {
    let bal = opening;
    const formatted = rows.map(([d, label, amt]) => {
      bal += amt;
      return [d, label, String(amt), String(bal)];
    });
    const [st] = await asPin<{ id: string }>(
      `SELECT app.bank_statement_grid_once($1, $2, $3::date, $4::date, $5::bigint, $6::bigint, $7::jsonb, NULL)::text AS id`,
      [randomUUID(), bankId, start, end, opening, bal, JSON.stringify(formatted)],
    );
    const lines = await asPin<{ id: string; line_no: number; booked_on: string; amount_centimes: string }>(
      `SELECT id::text, line_no, booked_on::text, amount_centimes::text FROM app.bank_lines($1) ORDER BY line_no`,
      [st!.id],
    );
    return { statementId: st!.id, lines };
  }

  async function setupMultiBankCompany(name: string, liveLedger: boolean) {
    const co = await seedInvoicing(db, name);
    if (liveLedger) await ledgerOn(db, co.co.companyId, '2025-01-01');
    const pinOwner = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '');
    await db.asAdmin((q) =>
      q(
        `INSERT INTO auth.sessions(token_hash,company_id,user_id,device_id,expires_at,pin_verified_at)
         VALUES ($1,$2,$3,$4,now()+interval '2 hours',now())`,
        [pinOwner, co.co.companyId, co.co.userIds.owner, co.co.deviceId],
      ),
    );
    const asPin = <T>(sql: string, args: unknown[] = []) =>
      db.asUser({ ...co.as('owner'), deviceId: co.co.deviceId }, async (q) => {
        await q("SELECT set_config('app.cheque_session_hash',$1,true)", [pinOwner]);
        return q<T>(sql, args);
      });
    const keyId = randomUUID();
    const wrapped = 'test:' + Buffer.alloc(60, 65).toString('base64');
    const enc = Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56, 70)]);
    await db.asAdmin((q) =>
      q('INSERT INTO public.company_file_keys (id, company_id, wrapped_key) VALUES ($1, $2, $3)', [
        keyId,
        co.co.companyId,
        wrapped,
      ]),
    );
    const bank1 = randomUUID();
    const bank2 = randomUUID();
    for (const [bid, label, bankName, last4] of [
      [bank1, 'Banque A', 'Attijariwafa', '1111'],
      [bank2, 'Banque B', 'BMCE Bank', '2222'],
    ] as const) {
      await query(co.as('owner'), 'SELECT app.bank_account_add_once($1,$2,$3,$4,$5,$6,$7,$8)', [
        randomUUID(),
        bid,
        label,
        bankName,
        keyId,
        enc,
        last4,
        randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, ''),
      ]);
    }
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
        [co.co.companyId, bank2],
      ),
    );
    const book2 = await val<string>(co.as('owner'), 'SELECT app.instrument_book_create($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        bank_account_id: bank2,
        kind: 'cheque',
        series: 'INT',
        first_number: '0020001',
        last_number: '0020010',
      }),
    ]);
    return { co, asPin, bank1, bank2, target2: target2!, book2 };
  }

  it('(a, c, e) routes non-payroll & payroll cheques via 51419 -> 5141x on bank link, exposes BOTH category + bankLink, fixes bank reconciliation double-count, and reverses cleanly on unlink', async () => {
    const { co, asPin, bank2, target2, book2 } = await setupMultiBankCompany('Integration 1189 SARL', true);
    const todayIso = await val<string>(co.as('owner'), 'SELECT app.today()::text AS v');

    // 1. Hand over a non-payroll category cheque (loyer 6131) on bank2 -> Dr 6131 / Cr 51419 on BQ2
    const loyerId = await val<string>(co.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        book_id: book2,
        non_supplier_category: 'loyer',
        payee_name: 'Bailleur Integration',
        amount_centimes: 180_000,
        words_lang: 'fr',
        place: 'Casablanca',
        issue_date: todayIso,
      }),
    ]);
    await asPin(`SELECT app.instrument_give($1,$2,'0020001',true,NULL,NULL)`, [randomUUID(), loyerId]);

    // 2. Hand over a payroll category cheque (salaires 4432) on bank2 -> Dr 4432 / Cr 51419 on BQ2 (source_type 'pay_run')
    const salId = await val<string>(co.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        book_id: book2,
        non_supplier_category: 'salaires',
        payee_name: 'Salarié Secret 1189',
        amount_centimes: 420_000,
        words_lang: 'fr',
        place: 'Casablanca',
        issue_date: todayIso,
      }),
    ]);
    await asPin(`SELECT app.instrument_give($1,$2,'0020002',true,NULL,NULL)`, [randomUUID(), salId]);

    // 3. Hand over a truly free-beneficiary cheque (no category, no ledger entry) to prove #303 S2 is preserved
    const freeId = await val<string>(co.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        book_id: book2,
        payee_name: 'Bénéficiaire Libre',
        amount_centimes: 50_000,
        words_lang: 'fr',
        place: 'Casablanca',
        issue_date: todayIso,
      }),
    ]);
    await asPin(`SELECT app.instrument_give($1,$2,'0020003',true,NULL,NULL)`, [randomUUID(), freeId]);

    // At handover: cheques_issued (51419) = 180_000 + 420_000 = 600_000, diff_centimes = 0!
    const checksAfterGive = await query<{ code: string; expected_centimes: string; actual_centimes: string; diff_centimes: string }>(
      co.as('owner'),
      `SELECT code, expected_centimes::text, actual_centimes::text, diff_centimes::text FROM app.ledger_checks()`,
    );
    expect(checksAfterGive.filter((r) => Number(r.diff_centimes) !== 0)).toEqual([]);
    const chqIssuedGive = checksAfterGive.find((r) => r.code === 'cheques_issued');
    expect(Number(chqIssuedGive!.expected_centimes)).toBe(600_000);
    expect(Number(chqIssuedGive!.actual_centimes)).toBe(600_000);

    // Under AI channel: cheques_issued MUST hide the 420_000 payroll cheque and show ONLY the 180_000 non-payroll cheque (diff = 0)!
    const aiChecksGive = await asAi<{ code: string; expected_centimes: string; actual_centimes: string; diff_centimes: string }>(
      co.as('owner'),
      `SELECT code, expected_centimes::text, actual_centimes::text, diff_centimes::text FROM app.ledger_checks() WHERE code = 'cheques_issued'`,
    );
    expect(Number(aiChecksGive[0]!.expected_centimes)).toBe(180_000);
    expect(Number(aiChecksGive[0]!.actual_centimes)).toBe(180_000);
    expect(Number(aiChecksGive[0]!.diff_centimes)).toBe(0);

    // Import balanced bank statement on bank2 with 3 debit lines for loyer, salaires, and free cheque
    const stmt = await stageBalancedStmt(asPin, bank2, todayIso, todayIso, 0, [
      [todayIso, 'CHQ 0020001 BAILLEUR', -180_000],
      [todayIso, 'CHQ 0020002', -420_000],
      [todayIso, 'CHQ 0020003 LIBRE', -50_000],
    ]);

    // Link loyer & salaires cheques -> posts Dr 51419 / Cr 51412 on BQ2 for each
    await asPin(`SELECT app.issued_link_bank_line_once($1, $2, $3)`, [randomUUID(), loyerId, stmt.lines[0]!.id]);
    await asPin(`SELECT app.issued_link_bank_line_once($1, $2, $3)`, [randomUUID(), salId, stmt.lines[1]!.id]);

    // (a) Verify issued_get & issued_list return BOTH #300 category fields AND #303 bankLink / bankLineId / bankDebitDate!
    const loyerDetail = await val<{
      nonSupplierCategory: string;
      accountCode: string;
      outcome: string;
      outcomeOn: string;
      bankLineId: string;
      bankDebitDate: string;
      bankLink: { lineId: string; ledgerEntryId: string; clearedOnLink: boolean } | null;
    }>(co.as('owner'), 'SELECT app.issued_get($1) AS v', [loyerId]);
    expect(loyerDetail.nonSupplierCategory).toBe('loyer');
    expect(loyerDetail.accountCode).toBe('6131');
    expect(loyerDetail.outcome).toBe('cashed');
    expect(loyerDetail.outcomeOn).toBe(todayIso);
    expect(loyerDetail.bankLineId).toBe(stmt.lines[0]!.id);
    expect(loyerDetail.bankDebitDate).toBe(todayIso);
    expect(loyerDetail.bankLink).toMatchObject({
      lineId: stmt.lines[0]!.id,
      clearedOnLink: true,
    });
    expect(loyerDetail.bankLink!.ledgerEntryId).toBeTruthy();

    const salDetail = await val<{
      nonSupplierCategory: string;
      accountCode: string;
      bankLineId: string;
      bankLink: { ledgerEntryId: string } | null;
    }>(co.as('owner'), 'SELECT app.issued_get($1) AS v', [salId]);
    expect(salDetail.nonSupplierCategory).toBe('salaires');
    expect(salDetail.accountCode).toBe('4432');
    expect(salDetail.bankLineId).toBe(stmt.lines[1]!.id);
    expect(salDetail.bankLink!.ledgerEntryId).toBeTruthy();

    // Verify clearing entries posted Dr 51419 / Cr 51412 on BQ2, and salaires clearing is source_type='pay_run' & AI-hidden!
    const salClearLines = await db.asAdmin((q) =>
      q<{ source_type: string; label: string; journal: string; code: string; debit: string; credit: string }>(
        `SELECT e.source_type, e.label, j.code AS journal, a.code, l.debit_centimes::text AS debit, l.credit_centimes::text AS credit
           FROM public.ledger_entries e
           JOIN public.ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
           JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
           JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
          WHERE e.id = $1
          ORDER BY l.debit_centimes DESC`,
        [salDetail.bankLink!.ledgerEntryId],
      ),
    );
    expect(salClearLines).toEqual([
      { source_type: 'pay_run', label: expect.not.stringContaining('Salarié Secret'), journal: target2.journal_code, code: '51419', debit: '420000', credit: '0' },
      { source_type: 'pay_run', label: expect.not.stringContaining('Salarié Secret'), journal: target2.journal_code, code: target2.account_code, debit: '0', credit: '420000' },
    ]);
    const hiddenUnderAi = (
      await asAi<{ ids: string[] }>(co.as('owner'), `SELECT app._ledger_ai_hidden_entries($1) AS ids`, [co.co.companyId])
    )[0]!.ids;
    expect(hiddenUnderAi).toContain(salDetail.bankLink!.ledgerEntryId);

    // After linking loyer & salaires: cheques_issued (51419) = 0, ALL ledger_checks diff_centimes = 0!
    const checksAfterLink = await query<{ code: string; expected_centimes: string; actual_centimes: string; diff_centimes: string }>(
      co.as('owner'),
      `SELECT code, expected_centimes::text, actual_centimes::text, diff_centimes::text FROM app.ledger_checks()`,
    );
    expect(checksAfterLink.filter((r) => Number(r.diff_centimes) !== 0)).toEqual([]);
    expect(Number(checksAfterLink.find((r) => r.code === 'cheques_issued')!.actual_centimes)).toBe(0);

    // (c) Link the truly unbooked free cheque too, and verify bank reconciliation:
    //     loyer (-180k) & salaires (-420k) are booked in ledger (-600k) -> excluded from unreconciled!
    //     free cheque (-50k) has NO ledger entry -> stays unreconciled (-50k)!
    //     Identity: ledgerBalance (-600k) + unreconciledStatementNet (-50k) === statementBalance (-650k)!
    await asPin(`SELECT app.issued_link_bank_line_once($1, $2, $3)`, [randomUUID(), freeId, stmt.lines[2]!.id]);
    const recon = await val<{
      accounts: Array<{
        bankAccountId: string;
        ledgerBalanceCentimes: string;
        statementBalanceCentimes: string;
        unreconciledStatementLinesCount: number;
        unreconciledStatementNetCentimes: string;
      }>;
    }>(co.as('owner'), `SELECT app.ledger_bank_reconciliation($1::date) AS v`, [todayIso]);
    const recB2 = recon.accounts.find((x) => x.bankAccountId === bank2)!;
    expect(Number(recB2.ledgerBalanceCentimes)).toBe(-600_000);
    expect(Number(recB2.statementBalanceCentimes)).toBe(-650_000);
    expect(recB2.unreconciledStatementLinesCount).toBe(1);
    expect(Number(recB2.unreconciledStatementNetCentimes)).toBe(-50_000);
    expect(Number(recB2.ledgerBalanceCentimes) + Number(recB2.unreconciledStatementNetCentimes)).toBe(
      Number(recB2.statementBalanceCentimes),
    );

    // Unlink loyer cheque -> reverses Dr 51419 / Cr 51412, restores 51419 = 180k, restores recon identity!
    await asPin(`SELECT app.issued_unlink_bank_line_once($1, $2, $3)`, [randomUUID(), loyerId, 'Mauvaise ligne']);
    const checksAfterUnlink = await query<{ code: string; actual_centimes: string; diff_centimes: string }>(
      co.as('owner'),
      `SELECT code, actual_centimes::text, diff_centimes::text FROM app.ledger_checks()`,
    );
    expect(checksAfterUnlink.filter((r) => Number(r.diff_centimes) !== 0)).toEqual([]);
    expect(Number(checksAfterUnlink.find((r) => r.code === 'cheques_issued')!.actual_centimes)).toBe(180_000);

    const reconAfterUnlink = await val<{
      accounts: Array<{
        bankAccountId: string;
        ledgerBalanceCentimes: string;
        statementBalanceCentimes: string;
        unreconciledStatementLinesCount: number;
        unreconciledStatementNetCentimes: string;
      }>;
    }>(co.as('owner'), `SELECT app.ledger_bank_reconciliation($1::date) AS v`, [todayIso]);
    const recB2After = reconAfterUnlink.accounts.find((x) => x.bankAccountId === bank2)!;
    expect(Number(recB2After.ledgerBalanceCentimes)).toBe(-420_000);
    expect(recB2After.unreconciledStatementLinesCount).toBe(2);
    expect(Number(recB2After.unreconciledStatementNetCentimes)).toBe(-230_000);
    expect(Number(recB2After.ledgerBalanceCentimes) + Number(recB2After.unreconciledStatementNetCentimes)).toBe(
      Number(recB2After.statementBalanceCentimes),
    );

    // Manual outcome 'cashed' on loyer cheque -> posts Dr 51419 / Cr 51412 and keeps ledger_checks() = 0!
    await asPin(`SELECT app.instrument_outcome($1,$2,'cashed',$3,NULL,NULL,NULL)`, [randomUUID(), loyerId, todayIso]);
    const checksAfterManualCash = await query<{ code: string; actual_centimes: string; diff_centimes: string }>(
      co.as('owner'),
      `SELECT code, actual_centimes::text, diff_centimes::text FROM app.ledger_checks()`,
    );
    expect(checksAfterManualCash.filter((r) => Number(r.diff_centimes) !== 0)).toEqual([]);
    expect(Number(checksAfterManualCash.find((r) => r.code === 'cheques_issued')!.actual_centimes)).toBe(0);
  });

  it('(b) hides payroll cheques from bank users without payroll.view in all 4 #303 bank functions (and blocks link/unlink)', async () => {
    const { co, asPin, bank2, book2 } = await setupMultiBankCompany('Payroll Bank Wall SARL', true);
    const todayIso = await val<string>(co.as('owner'), 'SELECT app.today()::text AS v');

    // Finance template role holds bank.view + bank.reconcile + cash.manage + supplier_payments.view + cheques.issue
    // and holds NO payroll.view / payroll.pay.
    const bankNoPayroll: UserCtx = { ...co.as('finance'), deviceId: co.co.deviceId };

    // Hand over a salaires cheque (4432) and a non-payroll loyer cheque (6131) on bank2
    const salId = await val<string>(co.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        book_id: book2,
        non_supplier_category: 'salaires',
        payee_name: 'Salarié Confidentiel Banque',
        amount_centimes: 330_000,
        words_lang: 'fr',
        place: 'Casablanca',
        issue_date: todayIso,
      }),
    ]);
    await asPin(`SELECT app.instrument_give($1,$2,'0020001',true,NULL,NULL)`, [randomUUID(), salId]);

    const loyerId = await val<string>(co.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        book_id: book2,
        non_supplier_category: 'loyer',
        payee_name: 'Bailleur Visible',
        amount_centimes: 125_000,
        words_lang: 'fr',
        place: 'Casablanca',
        issue_date: todayIso,
      }),
    ]);
    await asPin(`SELECT app.instrument_give($1,$2,'0020002',true,NULL,NULL)`, [randomUUID(), loyerId]);

    const stmt = await stageBalancedStmt(asPin, bank2, todayIso, todayIso, 0, [
      [todayIso, 'CHQ 0020001', -330_000],
      [todayIso, 'CHQ 0020002', -125_000],
    ]);
    const salLineId = stmt.lines[0]!.id;
    const loyerLineId = stmt.lines[1]!.id;

    // 1. issued_bank_line_candidates: non-payroll bank user refused ('not_found') on salId, sees loyerId!
    await expect(query(bankNoPayroll, `SELECT * FROM app.issued_bank_line_candidates($1)`, [salId])).rejects.toThrow('not_found');
    const loyerCands = await query<{ line_id: string }>(bankNoPayroll, `SELECT line_id::text FROM app.issued_bank_line_candidates($1)`, [loyerId]);
    expect(loyerCands.map((r) => r.line_id)).toEqual([loyerLineId]);

    // 2. bank_proposals (internal definer helper called by bank_line_choices): non-payroll bank user sees ZERO proposals for salLineId, owner sees salId!
    const asContext = <T>(ctx: UserCtx, sql: string, args: unknown[] = []) =>
      db.asAdmin(async (q) => {
        await q("SELECT set_config('app.company_id',$1,true)", [ctx.companyId]);
        await q("SELECT set_config('app.user_id',$1,true)", [ctx.userId]);
        await q("SELECT set_config('app.device_id',$1,true)", [ctx.deviceId ?? '']);
        return q<T>(sql, args);
      });
    const noPayProps = await asContext<{ target_id: string }>(bankNoPayroll, `SELECT target_id::text FROM app.bank_proposals($1)`, [salLineId]);
    expect(noPayProps).toEqual([]);
    const ownerProps = await asContext<{ target_id: string }>(co.as('owner'), `SELECT target_id::text FROM app.bank_proposals($1)`, [salLineId]);
    expect(ownerProps.map((r) => r.target_id)).toEqual([salId]);

    // 3. bank_line_choices: non-payroll bank user sees ZERO choices for salLineId, sees loyerId for loyerLineId; owner sees salId!
    const noPayChoices = await query<{ target_id: string }>(bankNoPayroll, `SELECT target_id::text FROM app.bank_line_choices($1)`, [salLineId]);
    expect(noPayChoices).toEqual([]);
    const loyerChoices = await query<{ target_id: string }>(bankNoPayroll, `SELECT target_id::text FROM app.bank_line_choices($1)`, [loyerLineId]);
    expect(loyerChoices.map((r) => r.target_id)).toEqual([loyerId]);
    const ownerChoices = await query<{ target_id: string }>(co.as('owner'), `SELECT target_id::text FROM app.bank_line_choices($1)`, [salLineId]);
    expect(ownerChoices.map((r) => r.target_id)).toEqual([salId]);

    // Write guard: non-payroll bank user CANNOT link salId directly
    await expect(
      query(bankNoPayroll, `SELECT app.issued_link_bank_line_once($1, $2, $3)`, [randomUUID(), salId, salLineId]),
    ).rejects.toThrow('forbidden_role');

    // Owner links salId and loyerId
    await asPin(`SELECT app.issued_link_bank_line_once($1, $2, $3)`, [randomUUID(), salId, salLineId]);
    await asPin(`SELECT app.issued_link_bank_line_once($1, $2, $3)`, [randomUUID(), loyerId, loyerLineId]);

    // 4. bank_line_matches: non-payroll bank user sees ZERO matches on salLineId, sees loyerId on loyerLineId; owner sees salId!
    const noPayMatches = await query<{ target_id: string }>(bankNoPayroll, `SELECT target_id::text FROM app.bank_line_matches($1)`, [salLineId]);
    expect(noPayMatches).toEqual([]);
    const loyerMatches = await query<{ target_id: string }>(bankNoPayroll, `SELECT target_id::text FROM app.bank_line_matches($1)`, [loyerLineId]);
    expect(loyerMatches.map((r) => r.target_id)).toEqual([loyerId]);
    const ownerMatches = await query<{ target_id: string }>(co.as('owner'), `SELECT target_id::text FROM app.bank_line_matches($1)`, [salLineId]);
    expect(ownerMatches.map((r) => r.target_id)).toEqual([salId]);

    // Write guard: non-payroll bank user CANNOT unlink salId
    await expect(
      query(bankNoPayroll, `SELECT app.issued_unlink_bank_line_once($1, $2, $3)`, [randomUUID(), salId, 'Tentative']),
    ).rejects.toThrow('forbidden_role');
  });

  it('(d) always writes ledger_payroll_settlement_events even with ledger OFF and handles 1241 payroll carry-in + pre/post activation rejection', async () => {
    const { co, asPin, book2 } = await setupMultiBankCompany('CarryIn 1241 Cheques SARL', false);
    const todayIso = await val<string>(co.as('owner'), 'SELECT app.today()::text AS v');
    const preStartDay = '2026-01-15';
    const booksStart = '2026-02-01';

    // 1. Hand over 2 payroll cheques while ledger is OFF!
    const chqCarryId = await val<string>(co.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        book_id: book2,
        non_supplier_category: 'salaires',
        payee_name: 'Salarié Pré-Start 1',
        amount_centimes: 500_000,
        words_lang: 'fr',
        place: 'Casablanca',
        issue_date: preStartDay,
      }),
    ]);
    await asPin(`SELECT app.instrument_give($1,$2,'0020001',true,NULL,NULL)`, [randomUUID(), chqCarryId]);

    const chqRejBeforeId = await val<string>(co.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        book_id: book2,
        non_supplier_category: 'salaires',
        payee_name: 'Salarié Pré-Start Rejeté',
        amount_centimes: 200_000,
        words_lang: 'fr',
        place: 'Casablanca',
        issue_date: preStartDay,
      }),
    ]);
    await asPin(`SELECT app.instrument_give($1,$2,'0020002',true,NULL,NULL)`, [randomUUID(), chqRejBeforeId]);

    // Both MUST have written rows into public.ledger_payroll_settlement_events even though ledger is OFF!
    const seRowsBefore = await db.asAdmin((q) =>
      q<{ source_id: string; source_event: string; total_centimes: string }>(
        `SELECT source_id::text, source_event, total_centimes::text
           FROM public.ledger_payroll_settlement_events
          WHERE company_id = $1
          ORDER BY source_id, source_event`,
        [co.co.companyId],
      ),
    );
    expect(seRowsBefore).toHaveLength(2);

    // Reject chqRejBeforeId while ledger is STILL OFF -> writes offsetting settlement row so 1241 carries 0 for it!
    await asPin(`SELECT app.instrument_outcome($1,$2,'rejected',$3,NULL,NULL,'signature_non_conforme')`, [
      randomUUID(),
      chqRejBeforeId,
      todayIso,
    ]);

    // Backdate those pre-start settlement events + given_at before booksStart so 1241 carry-in processes them
    await db.asAdmin(async (q) => {
      await q(`ALTER TABLE public.ledger_payroll_settlement_events DISABLE TRIGGER ledger_payroll_settlement_events_immutable`);
      await q(
        `UPDATE public.ledger_payroll_settlement_events SET event_date = $2::date WHERE company_id = $1`,
        [co.co.companyId, preStartDay],
      );
      await q(`ALTER TABLE public.ledger_payroll_settlement_events ENABLE TRIGGER ledger_payroll_settlement_events_immutable`);
      await q(`ALTER TABLE public.issued_instruments DISABLE TRIGGER USER`);
      await q(
        `UPDATE public.issued_instruments SET given_at = ($2::date + time '10:00') AT TIME ZONE 'Africa/Casablanca' WHERE company_id = $1`,
        [co.co.companyId, preStartDay],
      );
      await q(`ALTER TABLE public.issued_instruments ENABLE TRIGGER USER`);
    });

    // Activate ledger at booksStart = 2026-02-01 (triggers 1241 carry_in:payroll!)
    await query(co.as('owner'), `SELECT app.ledger_activate_once($1, $2::date, true)`, [randomUUID(), booksStart]);

    // Carry-in MUST reflect ONLY chqCarryId (-500_000 on 4432 against opening_account 8900; chqRejBeforeId netted to 0!), and every other check diff = 0!
    const checksAfterActivate = await query<{ code: string; expected_centimes: string; actual_centimes: string; diff_centimes: string }>(
      co.as('owner'),
      `SELECT code, expected_centimes::text, actual_centimes::text, diff_centimes::text FROM app.ledger_checks()`,
    );
    expect(checksAfterActivate.filter((r) => r.code !== 'opening_account' && Number(r.diff_centimes) !== 0)).toEqual([]);
    expect(Number(checksAfterActivate.find((r) => r.code === 'opening_account')!.actual_centimes)).toBe(-500_000);
    const payCheckAct = checksAfterActivate.find((r) => r.code === 'payroll_net_due');
    expect(Number(payCheckAct!.expected_centimes)).toBe(-500_000);
    expect(Number(payCheckAct!.actual_centimes)).toBe(-500_000);

    // Now reject chqCarryId AFTER booksStart -> posts carry_in:payroll_reverse (Dr 8900 / Cr 4432), bringing 4432 back to 0!
    await asPin(`SELECT app.instrument_outcome($1,$2,'rejected',$3,NULL,NULL,'absence_ou_insuffisance_provision')`, [
      randomUUID(),
      chqCarryId,
      todayIso,
    ]);

    const carryRev = await db.asAdmin((q) =>
      q<{ id: string; source_type: string; source_event: string }>(
        `SELECT id::text, source_type, source_event
           FROM public.ledger_entries
          WHERE company_id = $1 AND source_type = 'ledger_carry_in' AND source_id = $2`,
        [co.co.companyId, chqCarryId],
      ),
    );
    expect(carryRev).toHaveLength(1);
    expect(carryRev[0]!.source_event).toBe('carry_in:payroll_reverse');

    // carry_in:payroll_reverse MUST be hidden from AI!
    const hiddenCarry = (
      await asAi<{ ids: string[] }>(co.as('owner'), `SELECT app._ledger_ai_hidden_entries($1) AS ids`, [co.co.companyId])
    )[0]!.ids;
    expect(hiddenCarry).toContain(carryRev[0]!.id);

    // Every single ledger check (including payroll_net_due, cheques_issued, events_posted) MUST have diff_centimes = 0!
    const checksAfterCarryRev = await query<{ code: string; expected_centimes: string; actual_centimes: string; diff_centimes: string }>(
      co.as('owner'),
      `SELECT code, expected_centimes::text, actual_centimes::text, diff_centimes::text FROM app.ledger_checks()`,
    );
    expect(checksAfterCarryRev.filter((r) => Number(r.diff_centimes) !== 0)).toEqual([]);
    const payCheckFinal = checksAfterCarryRev.find((r) => r.code === 'payroll_net_due');
    expect(Number(payCheckFinal!.expected_centimes)).toBe(0);
    expect(Number(payCheckFinal!.actual_centimes)).toBe(0);
  });

  // ---------------------------------------------------------------------------------------------
  // Fable re-check 2026-12-04 (PR #300): books off or paused at the handover, LCN category, PIN rule.
  // ---------------------------------------------------------------------------------------------
  type Check = { code: string; expected_centimes: string; actual_centimes: string; diff_centimes: string };
  type Co = Awaited<ReturnType<typeof setupMultiBankCompany>>;
  type Line = { entry: string; source_type: string; source_event: string; reverses: string | null; code: string; d: number; c: number };

  async function checks(c: Co) {
    return query<Check>(c.co.as('owner'), 'SELECT code, expected_centimes::text, actual_centimes::text, diff_centimes::text FROM app.ledger_checks()');
  }
  async function expectAllZero(c: Co) {
    const rows = await checks(c);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((r) => Number(r.diff_centimes) !== 0)).toEqual([]);
    return rows;
  }
  async function activateThisMonth(c: Co) {
    const start = await val<string>(c.co.as('owner'), "SELECT date_trunc('month', app.today())::date::text AS v");
    await query(c.co.as('owner'), 'SELECT app.ledger_activate_once($1, $2::date, true)', [randomUUID(), start]);
    return start;
  }
  async function saveCategory(c: Co, category: string, amount: number, payee: string, issueDate: string) {
    return val<string>(c.co.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        book_id: c.book2,
        non_supplier_category: category,
        payee_name: payee,
        amount_centimes: amount,
        words_lang: 'fr',
        place: 'Casablanca',
        issue_date: issueDate,
      }),
    ]);
  }
  async function give(c: Co, paper: string, leaf: string) {
    await c.asPin(`SELECT app.instrument_give($1,$2,$3,true,NULL,NULL)`, [randomUUID(), paper, leaf]);
  }
  // The outcome day is the database's own app.today(), read in the same statement as the check, never a day
  // read earlier by the test: a test that straddles the day change (00:00 UTC in PGlite) would otherwise
  // reject on a day before the handover (given_at is stamped by the database at the give).
  async function reject(c: Co, paper: string) {
    await c.asPin(`SELECT app.instrument_outcome($1,$2,'rejected',app.today(),NULL,NULL,'signature_non_conforme')`, [randomUUID(), paper]);
  }
  async function linesOf(c: Co, paper: string) {
    const rows = await db.asAdmin((q) =>
      q<Line>(
        `SELECT e.id::text AS entry, e.source_type, e.source_event, e.reverses_id::text AS reverses, a.code,
                l.debit_centimes::int AS d, l.credit_centimes::int AS c
           FROM public.ledger_entries e
           JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
           JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
          WHERE e.company_id = $1 AND e.source_id = $2
          ORDER BY e.created_at, e.id, l.line_no`,
        [c.co.co.companyId, paper],
      ),
    );
    return rows.map((r) => ({ ...r, d: Number(r.d), c: Number(r.c) }));
  }
  async function balanceOfKey(c: Co, key: string) {
    return Number(
      await val<string>(
        c.co.as('owner'),
        `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::text AS v FROM public.ledger_lines l
          WHERE l.company_id = app.current_company_id()
            AND l.account_id IN (SELECT r.account_id FROM public.ledger_account_rules r WHERE r.company_id = l.company_id AND r.key = $1)`,
        [key],
      ),
    );
  }
  async function hiddenFromAi(c: Co) {
    return (await asAi<{ ids: string[] }>(c.co.as('owner'), 'SELECT app._ledger_ai_hidden_entries($1) AS ids', [c.co.co.companyId]))[0]!.ids;
  }

  it('(Fable 2026-12-04 items 1-2) books off: payroll cheques given then cashed / rejected are replayed at the activation (start before the handover) to Dr 4432 / Cr 5141x, the rejected one reversed, nothing left on 51419, every check 0, hidden from AI', async () => {
    const c = await setupMultiBankCompany('Books Off Payroll Replay SARL', false);
    const todayIso = await val<string>(c.co.as('owner'), 'SELECT app.today()::text AS v');

    const cashed = await saveCategory(c, 'salaires', 500_000, 'Salarié Encaissé', todayIso);
    await give(c, cashed, '0020001');
    await c.asPin(`SELECT app.instrument_outcome($1,$2,'cashed',app.today(),NULL,NULL)`, [randomUUID(), cashed]);
    const rejected = await saveCategory(c, 'salaires', 200_000, 'Salarié Rejeté', todayIso);
    await give(c, rejected, '0020002');
    await reject(c, rejected);

    // The stored handover rows credit the bank itself (books off), the mirror is the handover row swapped.
    const stored = await db.asAdmin((q) =>
      q<{ source_id: string; source_event: string; lines: Array<{ key: string; debit: number; credit: number; bank_account_id?: string }> }>(
        `SELECT source_id::text, source_event, lines FROM public.ledger_payroll_settlement_events WHERE company_id = $1 ORDER BY created_at`,
        [c.co.co.companyId],
      ),
    );
    expect(stored.map((s) => s.source_event)).toEqual(['pay', 'pay', 'cheque_rejected']);
    expect(stored.flatMap((s) => s.lines.map((l) => l.key))).not.toContain('cheques_issued');
    const rejPay = stored.find((s) => s.source_id === rejected && s.source_event === 'pay')!;
    const rejMirror = stored.find((s) => s.source_id === rejected && s.source_event === 'cheque_rejected')!;
    expect(rejMirror.lines).toEqual(rejPay.lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit })));

    // Activation with the start (1st of this month) on or before the handover: the replay posts both (no invalid_event).
    await activateThisMonth(c);
    await expectAllZero(c);

    const cashedLines = await linesOf(c, cashed);
    expect(cashedLines.map(({ source_type, source_event, code, d, c: cr }) => ({ source_type, source_event, code, d, c: cr }))).toEqual([
      { source_type: 'pay_run', source_event: 'pay', code: '4432', d: 500_000, c: 0 },
      { source_type: 'pay_run', source_event: 'pay', code: c.target2.account_code, d: 0, c: 500_000 },
    ]);
    const rejectedLines = await linesOf(c, rejected);
    const payEntry = rejectedLines.find((l) => l.source_event === 'pay')!.entry;
    expect(rejectedLines.filter((l) => l.source_event === 'cheque_rejected').every((l) => l.reverses === payEntry)).toBe(true);
    expect(rejectedLines.filter((l) => l.code === '4432').reduce((s, l) => s + l.d - l.c, 0)).toBe(0);
    expect(await balanceOfKey(c, 'cheques_issued')).toBe(0);
    expect(await balanceOfKey(c, 'payroll_net')).toBe(500_000);

    // Payroll stays behind its wall: every replayed entry is hidden from the AI channel.
    const hidden = await hiddenFromAi(c);
    for (const id of new Set([...cashedLines, ...rejectedLines].map((l) => l.entry))) expect(hidden).toContain(id);
  });

  it('(Fable 2026-12-04 items 1-2) pause: payroll cheques given (one also rejected) during a pause are replayed by the resume to 5141x; a rejection after the resume reverses the replayed entry; every check 0 at each stage', async () => {
    const c = await setupMultiBankCompany('Paused Payroll Replay SARL', false);
    const todayIso = await val<string>(c.co.as('owner'), 'SELECT app.today()::text AS v');
    await activateThisMonth(c);
    await expectAllZero(c);
    await query(c.co.as('owner'), 'SELECT app.ledger_pause()');

    const later = await saveCategory(c, 'salaires', 300_000, 'Salarié Pause', todayIso);
    await give(c, later, '0020001');
    const during = await saveCategory(c, 'avance_personnel', 100_000, 'Avance Pause', todayIso);
    await give(c, during, '0020002');
    await reject(c, during);

    await query(c.co.as('owner'), 'SELECT app.ledger_resume_once($1)', [randomUUID()]);
    await expectAllZero(c);
    expect(await balanceOfKey(c, 'cheques_issued')).toBe(0);
    const duringLines = await linesOf(c, during);
    const duringPay = duringLines.find((l) => l.source_event === 'advance')!.entry;
    expect(duringLines.some((l) => l.source_event === 'cheque_rejected' && l.reverses === duringPay)).toBe(true);
    expect(await balanceOfKey(c, 'payroll_advances')).toBe(0);

    const laterBefore = await linesOf(c, later);
    expect(laterBefore.map(({ source_event, code, d, c: cr }) => ({ source_event, code, d, c: cr }))).toEqual([
      { source_event: 'pay', code: '4432', d: 300_000, c: 0 },
      { source_event: 'pay', code: c.target2.account_code, d: 0, c: 300_000 },
    ]);

    // Rejected once the books are back on: the replayed handover entry (found by its source event) is reversed.
    await reject(c, later);
    const laterAfter = await linesOf(c, later);
    const laterPay = laterBefore[0]!.entry;
    expect(laterAfter.filter((l) => l.source_event === 'cheque_rejected').map((l) => l.reverses)).toEqual([laterPay, laterPay]);
    expect(await balanceOfKey(c, 'payroll_net')).toBe(0);
    const mirror = await db.asAdmin((q) =>
      q<{ n: string }>(
        `SELECT count(*)::text AS n FROM public.ledger_payroll_settlement_events WHERE company_id = $1 AND source_id = $2 AND source_event = 'cheque_rejected'`,
        [c.co.co.companyId, later],
      ),
    );
    expect(mirror[0]!.n).toBe('1');
    await expectAllZero(c);
    const hidden = await hiddenFromAi(c);
    for (const id of new Set([...laterAfter, ...duringLines].map((l) => l.entry))) expect(hidden).toContain(id);
  });

  it('(Fable 2026-12-04 item 4) non-payroll category cheques handed over with the books off or paused reach the books at the activation / resume (Dr category / Cr 5141x), rejections reversed, a pre-start one skipped; every check 0', async () => {
    const c = await setupMultiBankCompany('Books Off Category Replay SARL', false);
    const todayIso = await val<string>(c.co.as('owner'), 'SELECT app.today()::text AS v');

    // Before the start (handed over last month), rejected after the activation: nothing to post, nothing left pending.
    const old = await saveCategory(c, 'assurances', 40_000, 'Assureur Ancien', todayIso);
    await give(c, old, '0020001');
    // Books off, after the start: one kept, one rejected.
    const kept = await saveCategory(c, 'loyer', 180_000, 'Bailleur Off', todayIso);
    await give(c, kept, '0020002');
    const rejected = await saveCategory(c, 'tva', 60_000, 'DGI Off', todayIso);
    await give(c, rejected, '0020003');
    await reject(c, rejected);
    await db.asAdmin(async (q) => {
      await q(`ALTER TABLE public.issued_instruments DISABLE TRIGGER USER`);
      await q(
        `UPDATE public.issued_instruments
            SET given_at = ((date_trunc('month', app.today())::date - 1) + time '10:00') AT TIME ZONE 'Africa/Casablanca',
                issue_date = date_trunc('month', app.today())::date - 1
          WHERE id = $1`,
        [old],
      );
      await q(`ALTER TABLE public.issued_instruments ENABLE TRIGGER USER`);
    });

    await activateThisMonth(c);
    await expectAllZero(c);
    const keptLines = await linesOf(c, kept);
    expect(keptLines.map(({ source_type, source_event, code, d, c: cr }) => ({ source_type, source_event, code, d, c: cr }))).toEqual([
      { source_type: 'issued_instrument', source_event: 'give', code: '6131', d: 180_000, c: 0 },
      { source_type: 'issued_instrument', source_event: 'give', code: c.target2.account_code, d: 0, c: 180_000 },
    ]);
    const rejectedLines = await linesOf(c, rejected);
    const rejGive = rejectedLines.find((l) => l.source_event === 'give')!.entry;
    expect(rejectedLines.filter((l) => l.source_event === 'cheque_rejected').map((l) => l.reverses)).toEqual([rejGive, rejGive]);
    expect(await linesOf(c, old)).toEqual([]);
    expect(await balanceOfKey(c, 'cheques_issued')).toBe(0);

    await reject(c, old);
    const events = await checks(c);
    expect(events.find((r) => r.code === 'events_posted')!.actual_centimes).toBe('0');
    await expectAllZero(c);

    // Pause: handed over during the pause, replayed by the resume, rejected after it (reversal of the replayed entry).
    await query(c.co.as('owner'), 'SELECT app.ledger_pause()');
    const paused = await saveCategory(c, 'loyer', 90_000, 'Bailleur Pause', todayIso);
    await give(c, paused, '0020004');
    expect(await linesOf(c, paused)).toEqual([]);
    await query(c.co.as('owner'), 'SELECT app.ledger_resume_once($1)', [randomUUID()]);
    await expectAllZero(c);
    const pausedLines = await linesOf(c, paused);
    expect(pausedLines.map(({ code, d, c: cr }) => ({ code, d, c: cr }))).toEqual([
      { code: '6131', d: 90_000, c: 0 },
      { code: c.target2.account_code, d: 0, c: 90_000 },
    ]);
    await reject(c, paused);
    const pausedAfter = await linesOf(c, paused);
    expect(pausedAfter.filter((l) => l.source_event === 'cheque_rejected').map((l) => l.reverses)).toEqual([
      pausedLines[0]!.entry,
      pausedLines[0]!.entry,
    ]);
    await expectAllZero(c);
  });

  it('(lead follow-up 2026-12-04) category cheques handed over live (51419), then bank-linked or cashed during a pause, get their 51419 -> 5141x clearing at the resume; unlink reverses it; every check 0, payroll hidden from AI', async () => {
    const c = await setupMultiBankCompany('Paused Clearing Replay SARL', false);
    const todayIso = await val<string>(c.co.as('owner'), 'SELECT app.today()::text AS v');
    await activateThisMonth(c);

    const linked = await saveCategory(c, 'loyer', 150_000, 'Bailleur Lien Pause', todayIso);
    await give(c, linked, '0020001');
    const payroll = await saveCategory(c, 'salaires', 250_000, 'Salarié Lien Pause', todayIso);
    await give(c, payroll, '0020002');
    const manual = await saveCategory(c, 'tva', 30_000, 'DGI Manuel Pause', todayIso);
    await give(c, manual, '0020003');
    await expectAllZero(c);
    expect(await balanceOfKey(c, 'cheques_issued')).toBe(-430_000);

    await query(c.co.as('owner'), 'SELECT app.ledger_pause()');
    // Read after the gives: a line day on or after the handover day and not after today, whatever the clock.
    const lineDay = await val<string>(c.co.as('owner'), 'SELECT app.today()::text AS v');
    const stmt = await stageBalancedStmt(c.asPin, c.bank2, lineDay, lineDay, 1_000_000, [
      [lineDay, 'CHQ 0020001 BAILLEUR', -150_000],
      [lineDay, 'CHQ 0020002', -250_000],
    ]);
    await c.asPin('SELECT app.issued_link_bank_line_once($1, $2, $3)', [randomUUID(), linked, stmt.lines[0]!.id]);
    await c.asPin('SELECT app.issued_link_bank_line_once($1, $2, $3)', [randomUUID(), payroll, stmt.lines[1]!.id]);
    await c.asPin(`SELECT app.instrument_outcome($1,$2,'cashed',app.today(),NULL,NULL)`, [randomUUID(), manual]);

    await query(c.co.as('owner'), 'SELECT app.ledger_resume_once($1)', [randomUUID()]);
    await expectAllZero(c);
    expect(await balanceOfKey(c, 'cheques_issued')).toBe(0);
    const bankBalance = async () =>
      Number(
        await val<string>(
          c.co.as('owner'),
          `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::text AS v FROM public.ledger_lines l
             JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
            WHERE l.company_id = app.current_company_id() AND a.code = $1`,
          [c.target2.account_code],
        ),
      );
    expect(await bankBalance()).toBe(-430_000);
    for (const [paper, type] of [[linked, 'issued_instrument'], [payroll, 'pay_run'], [manual, 'issued_instrument']] as const) {
      const clear = (await linesOf(c, paper)).filter((l) => l.source_event.startsWith('cheque_clear:'));
      expect(clear.map((l) => l.source_type)).toEqual([type, type]);
      expect(clear.map((l) => l.code)).toEqual(['51419', c.target2.account_code]);
    }
    const payrollClear = (await linesOf(c, payroll)).find((l) => l.source_event.startsWith('cheque_clear:'))!.entry;
    expect(await hiddenFromAi(c)).toContain(payrollClear);

    // Unlink after the resume: the replayed clearing is found and reversed; the cheque is back on 51419.
    await c.asPin('SELECT app.issued_unlink_bank_line_once($1, $2, $3)', [randomUUID(), linked, 'Mauvaise ligne']);
    expect(await balanceOfKey(c, 'cheques_issued')).toBe(-150_000);
    expect(await bankBalance()).toBe(-280_000);
    await expectAllZero(c);
  });

  it('(Fable re-check eacc930f) paused: cashing or bank-linking a live-handed category cheque on a day of a locked month is refused (period_locked) like the live posting, so the resume never fails', async () => {
    const c = await setupMultiBankCompany('Paused Locked Clearing SARL', false);
    const todayIso = await val<string>(c.co.as('owner'), 'SELECT app.today()::text AS v');
    await activateThisMonth(c);
    const manual = await saveCategory(c, 'loyer', 70_000, 'Bailleur Mois Verrouillé', todayIso);
    await give(c, manual, '0020001');
    const linked = await saveCategory(c, 'salaires', 80_000, 'Salarié Mois Verrouillé', todayIso);
    await give(c, linked, '0020002');
    await query(c.co.as('owner'), 'SELECT app.ledger_pause()');
    const [y, m] = todayIso.split('-').map(Number) as [number, number];
    await lockPeriodForTest(db, c.co.co.companyId, y, m);

    await expect(
      c.asPin(`SELECT app.instrument_outcome($1,$2,'cashed',app.today(),NULL,NULL)`, [randomUUID(), manual]),
    ).rejects.toThrow('period_locked');
    const lineDay = await val<string>(c.co.as('owner'), 'SELECT app.today()::text AS v');
    const stmt = await stageBalancedStmt(c.asPin, c.bank2, lineDay, lineDay, 1_000_000, [[lineDay, 'CHQ 0020002', -80_000]]);
    await expect(
      c.asPin('SELECT app.issued_link_bank_line_once($1, $2, $3)', [randomUUID(), linked, stmt.lines[0]!.id]),
    ).rejects.toThrow('period_locked');
    expect(
      await db.asAdmin((q) => q<{ outcome: string | null }>('SELECT outcome FROM public.issued_instruments WHERE id = ANY($1::uuid[]) ORDER BY id', [[manual, linked]])),
    ).toEqual([{ outcome: null }, { outcome: null }]);

    // Nothing waits on a locked day: the resume goes through, both cheques still on 51419, every check 0 (the only
    // non-zero row is the information unnumbered_locked: the test helper locks the month without numbering it).
    await query(c.co.as('owner'), 'SELECT app.ledger_resume_once($1)', [randomUUID()]);
    expect(await balanceOfKey(c, 'cheques_issued')).toBe(-150_000);
    expect((await checks(c)).filter((r) => Number(r.diff_centimes) !== 0).map((r) => r.code)).toEqual(['unnumbered_locked']);
  });

  it('(Fable 2026-12-04 item 3) refuses a category paper on an LCN book with category_not_on_lcn (nothing written)', async () => {
    const c = await setupMultiBankCompany('LCN Category SARL', true);
    const todayIso = await val<string>(c.co.as('owner'), 'SELECT app.today()::text AS v');
    const lcnBook = await val<string>(c.co.as('owner'), 'SELECT app.instrument_book_create($1::jsonb) AS v', [
      JSON.stringify({ client_event_id: randomUUID(), bank_account_id: c.bank2, kind: 'lcn', series: 'LCX', first_number: '0030001', last_number: '0030010' }),
    ]);
    await expect(
      query(c.co.as('owner'), 'SELECT app.issued_save($1::jsonb)', [
        JSON.stringify({
          client_event_id: randomUUID(),
          book_id: lcnBook,
          non_supplier_category: 'loyer',
          payee_name: 'Bailleur LCN',
          amount_centimes: 70_000,
          words_lang: 'fr',
          place: 'Casablanca',
          issue_date: todayIso,
          due_date: '2099-01-31',
        }),
      ]),
    ).rejects.toThrow('category_not_on_lcn');
    const rows = await db.asAdmin((q) =>
      q(`SELECT 1 FROM public.issued_instruments WHERE company_id = $1 AND payee_name = 'Bailleur LCN'`, [c.co.co.companyId]),
    );
    expect(rows).toEqual([]);
  });

  it('(Fable 2026-12-04 item 6) asks the PIN only for a printed, supplier or category paper: a handwritten free cheque is handed over without it', async () => {
    const c = await setupMultiBankCompany('PIN Rule SARL', true);
    const todayIso = await val<string>(c.co.as('owner'), 'SELECT app.today()::text AS v');
    const free = await val<string>(c.co.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({ client_event_id: randomUUID(), book_id: c.book2, payee_name: 'Libre Sans PIN', amount_centimes: 10_000, words_lang: 'fr', place: 'Casablanca', issue_date: todayIso }),
    ]);
    await query(c.co.as('owner'), `SELECT app.instrument_give($1,$2,'0020001',true,NULL,NULL)`, [randomUUID(), free]);
    expect(await db.asAdmin((q) => q<{ state: string }>('SELECT state FROM public.issued_instruments WHERE id = $1', [free]))).toEqual([
      { state: 'given' },
    ]);

    const cat = await saveCategory(c, 'loyer', 20_000, 'Bailleur PIN', todayIso);
    await expect(query(c.co.as('owner'), `SELECT app.instrument_give($1,$2,'0020002',true,NULL,NULL)`, [randomUUID(), cat])).rejects.toThrow(
      'pin_required',
    );
    await give(c, cat, '0020002');
  });
});
