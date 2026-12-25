// W4-7a (B2/B3/B10, MONEY - Fable review): issued cheque & LCN bank-statement link,
// Loi 69-21 effective bank debit date, 51419/4415 -> paying bank 5141x posting, and safe reversal.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, ledgerOn, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let db: TestDb;
let today = '';

beforeAll(async () => {
  db = await createTestDb();
  today = (await db.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
}, 180_000);

afterAll(async () => {
  await db?.db.close();
});

const pinHash = (tag: string) => createHash('sha256').update('w4-7a-' + tag).digest('hex');

function addDays(iso: string, delta: number): string {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

async function setupCo(name: string, banksCount: 1 | 2) {
  const co = await seedInvoicing(db, name, { live: true });
  await ledgerOn(db, co.co.companyId, '2024-01-01');
  const hash = pinHash(name + randomUUID());
  await db.asAdmin((q) =>
    q(
      `INSERT INTO auth.sessions (token_hash, company_id, user_id, device_id, expires_at, pin_verified_at)
       VALUES ($1, $2, $3, $4, now() + interval '2 hours', now())`,
      [hash, co.co.companyId, co.co.userIds.owner, co.co.deviceId],
    ),
  );
  const ownerCtx: UserCtx = { ...co.as('owner'), deviceId: co.co.deviceId };
  const asOwnerPin = async <T>(sql: string, args: unknown[] = []): Promise<T[]> =>
    db.asUser(ownerCtx, async (q) => {
      await q("SELECT set_config('app.cheque_session_hash', $1, true)", [hash]);
      return q<T>(sql, args);
    });

  const keyId = randomUUID();
  const addBank = async (label: string, bankName: string, last4: string) => {
    const [r] = await asOwnerPin<{ id: string }>(
      `SELECT app.bank_account_add_once($1, $2, $3, $4, $5, $6, $7, $8)::text AS id`,
      [
        randomUUID(),
        randomUUID(),
        label,
        bankName,
        keyId,
        Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56)]),
        last4,
        createHash('sha256').update(label + last4).digest('hex'),
      ],
    );
    return r!.id;
  };
  await db.asAdmin((q) =>
    q(`INSERT INTO company_file_keys (company_id, id, wrapped_key) VALUES ($1, $2, $3)`, [
      co.co.companyId,
      keyId,
      'test:' + Buffer.alloc(60).toString('base64'),
    ]),
  );

  const bank1 = await addBank('Banque Principale', 'Attijariwafa', '1111');
  const bank2 = banksCount === 2 ? await addBank('Banque Secondaire', 'BMCE', '2222') : null;
  return { co, ownerCtx, asOwnerPin, bank1, bank2 };
}

async function createBook(
  asOwnerPin: <T>(sql: string, args?: unknown[]) => Promise<T[]>,
  bankId: string,
  kind: 'cheque' | 'lcn',
  first: string,
  last: string,
) {
  const [r] = await asOwnerPin<{ id: string }>(`SELECT app.instrument_book_create($1::jsonb)::text AS id`, [
    JSON.stringify({
      client_event_id: randomUUID(),
      bank_account_id: bankId,
      kind,
      first_number: first,
      last_number: last,
    }),
  ]);
  return r!.id;
}

async function createBill(co: InvoicingCo, ref: string, invoiceDate: string, total = 120000, vat = 20000) {
  const [r] = await db.asUser(co.as('owner'), (q) =>
    q<{ id: string }>(
      `SELECT app.propose_supplier_invoice($1, 'test/f.pdf', NULL, $2::jsonb, $3::jsonb, 'invoice')::text AS id`,
      [
        randomUUID(),
        JSON.stringify({ supplier_id: co.p.supplier, supplier_ref: ref, invoice_date: invoiceDate, total_centimes: total, vat_centimes: vat }),
        JSON.stringify([{ description: 'Fourniture test', line_total_centimes: total, vat_centimes: vat, vat_rate_bp: 2000 }]),
      ],
    ),
  );
  await db.asUser(co.as('owner'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [r!.id]));
  return r!.id;
}

async function createAndGivePaper(
  asOwnerPin: <T>(sql: string, args?: unknown[]) => Promise<T[]>,
  opts: {
    bookId: string;
    supplierId?: string | null;
    expenseId?: string | null;
    payeeName?: string;
    amount: number;
    issueDate: string;
    dueDate?: string | null;
    allocations?: { document_id: string; amount_centimes: number }[];
  },
) {
  const [saved] = await asOwnerPin<{ id: string }>(`SELECT app.issued_save($1::jsonb)::text AS id`, [
    JSON.stringify({
      client_event_id: randomUUID(),
      book_id: opts.bookId,
      ...(opts.supplierId ? { supplier_id: opts.supplierId } : {}),
      ...(opts.expenseId ? { expense_id: opts.expenseId } : {}),
      ...(opts.payeeName ? { payee_name: opts.payeeName } : {}),
      amount_centimes: opts.amount,
      words_lang: 'fr',
      place: 'Casablanca',
      issue_date: opts.issueDate,
      ...(opts.dueDate ? { due_date: opts.dueDate } : {}),
      reserve_leaf: true,
      allocations: opts.allocations ?? [],
    }),
  ]);
  const paperId = saved!.id;
  const [paper] = await asOwnerPin<{ v: { leafNumber: string } }>(`SELECT app.issued_get($1) AS v`, [paperId]);
  const leafNumber = paper!.v.leafNumber;
  await asOwnerPin(`SELECT app.instrument_give($1, $2, $3, true, 'Coursier', NULL)`, [randomUUID(), paperId, leafNumber]);
  const [given] = await asOwnerPin<{ v: { paymentId: string | null; state: string } }>(`SELECT app.issued_get($1) AS v`, [paperId]);
  return { paperId, leafNumber, paymentId: given!.v.paymentId };
}

async function stageStatement(
  asOwnerPin: <T>(sql: string, args?: unknown[]) => Promise<T[]>,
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
  const [st] = await asOwnerPin<{ id: string }>(
    `SELECT app.bank_statement_grid_once($1, $2, $3::date, $4::date, $5::bigint, $6::bigint, $7::jsonb, NULL)::text AS id`,
    [randomUUID(), bankId, start, end, opening, bal, JSON.stringify(formatted)],
  );
  const lines = await asOwnerPin<{ id: string; line_no: number; booked_on: string; amount_centimes: string }>(
    `SELECT id::text, line_no, booked_on::text, amount_centimes::text FROM app.bank_lines($1) ORDER BY line_no`,
    [st!.id],
  );
  return { statementId: st!.id, lines };
}

async function expectChecksClean(co: InvoicingCo, asOf?: string) {
  const rows = await db.asUser(co.as('owner'), (q) =>
    q<{ code: string; diff_centimes: string }>(
      asOf ? 'SELECT code, diff_centimes::text FROM app.ledger_checks($1::date) WHERE blocking' : 'SELECT code, diff_centimes::text FROM app.ledger_checks() WHERE blocking',
      asOf ? [asOf] : [],
    ),
  );
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.filter((r) => Number(r.diff_centimes) !== 0)).toEqual([]);
}

async function accountBalances(companyId: string) {
  const rows = await db.asAdmin((q) =>
    q<{ code: string; net: string }>(
      `SELECT a.code, sum(l.debit_centimes - l.credit_centimes)::text AS net
         FROM ledger_lines l JOIN ledger_accounts a ON (a.company_id, a.id) = (l.company_id, l.account_id)
        WHERE l.company_id = $1
        GROUP BY a.code HAVING sum(l.debit_centimes - l.credit_centimes) <> 0 ORDER BY a.code`,
      [companyId],
    ),
  );
  return Object.fromEntries(rows.map((r) => [r.code, Number(r.net)]));
}

describe('W4-7a: issued cheque/LCN bank-statement link, 51419 -> 5141x, and safe reversal', () => {
  it('multi-bank: posts 4411 -> 51419 at handover, 51419 -> paying bank 5141x at debit, reverses via _ledger_reverse_entry, and keeps ledger_checks clean', async () => {
    const { co, asOwnerPin, bank1, bank2 } = await setupCo('MultiBanque W47a SARL', 2);
    const companyId = co.co.companyId;
    const book2 = await createBook(asOwnerPin, bank2!, 'cheque', '0001001', '0001010');
    const billId = await createBill(co, 'FAC-MB-01', today, 120000, 20000);

    // Handover on bank2 -> 4411 / 51419 in bank2's journal.
    const { paperId, leafNumber, paymentId } = await createAndGivePaper(asOwnerPin, {
      bookId: book2,
      supplierId: co.p.supplier,
      amount: 120000,
      issueDate: today,
      allocations: [{ document_id: billId, amount_centimes: 120000 }],
    });
    expect(paymentId).toBeTruthy();
    await expectChecksClean(co);

    // Look up bank2's 5141x account code and journal code.
    const [b2Target] = await db.asAdmin((q) =>
      q<{ code: string; jcode: string }>(
        `SELECT a.code, j.code AS jcode
           FROM ledger_account_rules r
           JOIN ledger_accounts a ON (a.company_id, a.id) = (r.company_id, r.account_id)
           JOIN ledger_journals j ON j.company_id = r.company_id AND j.bank_account_id = r.scope_id
          WHERE r.company_id = $1 AND r.key = 'bank' AND r.scope_type = 'bank_account' AND r.scope_id = $2`,
        [companyId, bank2],
      ),
    );
    expect(b2Target!.code).toMatch(/^5141[0-8]$/);
    expect(b2Target!.jcode).toMatch(/^BQ\d+$/);

    // Before debit: 51419 holds -120000, bank2 5141x is 0.
    const balBefore = await accountBalances(companyId);
    expect(balBefore['51419']).toBe(-120000);
    expect(balBefore[b2Target!.code]).toBeUndefined();

    // Stage statements on BOTH bank1 (wrong bank!) and bank2 (right bank!).
    const st1 = await stageStatement(asOwnerPin, bank1, today, today, 500000, [[today, `CHQ ${leafNumber}`, -120000]]);
    const st2 = await stageStatement(asOwnerPin, bank2!, today, today, 500000, [
      [today, `DEBIT CHQ ${leafNumber} FOURNISSEUR`, -120000],
      [today, `CREDIT AUTRE`, 120000],
      [today, `DEBIT MONTANT DIFF`, -119999],
    ]);

    // Candidates only include exact debit line on bank2 with reference_hit=true.
    const cands = await asOwnerPin<{ line_id: string; reference_hit: boolean }>(
      `SELECT line_id::text, reference_hit FROM app.issued_bank_line_candidates($1)`,
      [paperId],
    );
    expect(cands).toEqual([{ line_id: st2.lines[0]!.id, reference_hit: true }]);

    // Validation refusals: wrong bank account, credit direction, wrong amount.
    await expect(asOwnerPin(`SELECT app.issued_link_bank_line_once($1, $2, $3)`, [randomUUID(), paperId, st1.lines[0]!.id])).rejects.toThrow('invalid_input');
    await expect(asOwnerPin(`SELECT app.issued_link_bank_line_once($1, $2, $3)`, [randomUUID(), paperId, st2.lines[1]!.id])).rejects.toThrow('invalid_amount');
    await expect(asOwnerPin(`SELECT app.issued_link_bank_line_once($1, $2, $3)`, [randomUUID(), paperId, st2.lines[2]!.id])).rejects.toThrow('invalid_amount');

    // Idempotent link on bank2's matching debit line.
    const linkEv = randomUUID();
    const [link1] = await asOwnerPin<{ id: string }>(`SELECT app.issued_link_bank_line_once($1, $2, $3)::text AS id`, [linkEv, paperId, st2.lines[0]!.id]);
    const [linkReplay] = await asOwnerPin<{ id: string }>(`SELECT app.issued_link_bank_line_once($1, $2, $3)::text AS id`, [linkEv, paperId, st2.lines[0]!.id]);
    expect(linkReplay!.id).toBe(link1!.id);
    // Double-linking with a new event is refused.
    await expect(asOwnerPin(`SELECT app.issued_link_bank_line_once($1, $2, $3)`, [randomUUID(), paperId, st2.lines[0]!.id])).rejects.toThrow('already_decided');

    // After debit: 51419 cleared to 0, paying bank2 5141x credited -120000 in bank2's journal.
    const balAfter = await accountBalances(companyId);
    expect(balAfter['51419']).toBeUndefined();
    expect(balAfter[b2Target!.code]).toBe(-120000);
    await expectChecksClean(co);

    const [detail] = await asOwnerPin<{ v: { outcome: string; outcomeOn: string; bankLink: { linkId: string; lineId: string; effectiveDebitDate: string; ledgerEntryId: string } } }>(
      `SELECT app.issued_get($1) AS v`,
      [paperId],
    );
    expect(detail!.v).toMatchObject({
      outcome: 'cashed',
      outcomeOn: today,
      bankLink: { linkId: link1!.id, lineId: st2.lines[0]!.id, effectiveDebitDate: today },
    });
    const clearEntryId = detail!.v.bankLink.ledgerEntryId;
    expect(clearEntryId).toBeTruthy();

    // PR #292 guard remains intact: generic payment cancel/bounce still refused with issued_paper_managed.
    await expect(
      db.asUser(co.as('owner'), (q) => q(`SELECT app.set_payment_status_once($1, $2, 'out', 'bounced', $3::date)`, [randomUUID(), paymentId, today])),
    ).rejects.toThrow('issued_paper_managed');

    // Safe unlink: reverses clearing entry via _ledger_reverse_entry (reverses_id = clearEntryId), restores 51419.
    const unlinkEv = randomUUID();
    const [unlinked] = await asOwnerPin<{ id: string }>(
      `SELECT app.issued_unlink_bank_line_once($1, $2, 'Mauvaise ligne de relevé')::text AS id`,
      [unlinkEv, paperId],
    );
    expect(unlinked!.id).toBe(link1!.id);
    // Idempotent unlink replay returns same link id.
    const [unlinkedReplay] = await asOwnerPin<{ id: string }>(
      `SELECT app.issued_unlink_bank_line_once($1, $2, 'Mauvaise ligne de relevé')::text AS id`,
      [unlinkEv, paperId],
    );
    expect(unlinkedReplay!.id).toBe(link1!.id);

    const [revRow] = await db.asAdmin((q) =>
      q<{ id: string; reverses_id: string }>(
        `SELECT id::text, reverses_id::text FROM ledger_entries WHERE company_id = $1 AND reverses_id = $2`,
        [companyId, clearEntryId],
      ),
    );
    expect(revRow!.reverses_id).toBe(clearEntryId);
    const [linkRev] = await db.asAdmin((q) =>
      q<{ reversal_entry_id: string | null }>(
        `SELECT reversal_entry_id::text FROM issued_instrument_bank_links WHERE company_id = $1 AND id = $2`,
        [companyId, link1!.id],
      ),
    );
    expect(linkRev!.reversal_entry_id).toBe(revRow!.id);
    const balUnlinked = await accountBalances(companyId);
    expect(balUnlinked['51419']).toBe(-120000);
    expect(balUnlinked[b2Target!.code]).toBeUndefined();
    await expectChecksClean(co);
    await expectChecksClean(co, today);

    // Re-link to bank2 debit line cleanly posts again and keeps ledger_checks green.
    await asOwnerPin(`SELECT app.issued_link_bank_line_once($1, $2, $3)`, [randomUUID(), paperId, st2.lines[0]!.id]);
    const balRelinked = await accountBalances(companyId);
    expect(balRelinked['51419']).toBeUndefined();
    expect(balRelinked[b2Target!.code]).toBe(-120000);
    await expectChecksClean(co);
  });

  it('single-bank fallback & LCN (4415 -> 5141) + no-payment free-beneficiary cheque via bank_confirm_once', async () => {
    const { co, asOwnerPin, bank1 } = await setupCo('MonoBanque W47a SARL', 1);
    const companyId = co.co.companyId;
    const lcnBook = await createBook(asOwnerPin, bank1, 'lcn', '10001', '10005');
    const chqBook = await createBook(asOwnerPin, bank1, 'cheque', '0002001', '0002005');
    const billId = await createBill(co, 'FAC-LCN-01', today, 90000, 15000);

    const lcn = await createAndGivePaper(asOwnerPin, {
      bookId: lcnBook,
      supplierId: co.p.supplier,
      amount: 90000,
      issueDate: today,
      dueDate: addDays(today, 30),
      allocations: [{ document_id: billId, amount_centimes: 90000 }],
    });
    const freePaper = await createAndGivePaper(asOwnerPin, {
      bookId: chqBook,
      payeeName: 'Administration Fiscale Fictive',
      amount: 50000,
      issueDate: today,
    });

    // Before debit: LCN sits on 4415.
    expect((await accountBalances(companyId))['4415']).toBe(-90000);
    await expectChecksClean(co);

    const st = await stageStatement(asOwnerPin, bank1, today, today, 0, [
      [today, `EFFET ${lcn.leafNumber}`, -90000],
      [today, `CHQ ${freePaper.leafNumber}`, -50000],
    ]);

    // LCN linked via Rapprochement bancaire (bank_confirm_once on payment) -> 4415 -> 5141 in BQ!
    await asOwnerPin(`SELECT app.bank_confirm_once($1, $2, $3::jsonb)`, [
      randomUUID(),
      st.lines[0]!.id,
      JSON.stringify([{ kind: 'payment', id: lcn.paymentId, amount: '90000', action: 'clear' }]),
    ]);
    const balAfterLcn = await accountBalances(companyId);
    expect(balAfterLcn['4415']).toBeUndefined();
    expect(balAfterLcn['5141']).toBe(-90000);
    await expectChecksClean(co);

    // Free-beneficiary cheque is proposed by bank_line_choices as target_kind='issued_instrument'.
    const choices = await asOwnerPin<{ target_kind: string; target_id: string; action: string }>(
      `SELECT target_kind, target_id::text, action FROM app.bank_line_choices($1)`,
      [st.lines[1]!.id],
    );
    expect(choices).toContainEqual({ target_kind: 'issued_instrument', target_id: freePaper.paperId, action: 'clear' });

    // Confirm free-beneficiary cheque -> outcome='cashed', statement becomes 'reconciled',
    // and S2 invariant holds: because a free-beneficiary cheque has no book entry yet, its bank line
    // stays counted in unreconciledStatementNetCentimes so ledgerBalance + unreconciledNet === statementBalance.
    await asOwnerPin(`SELECT app.bank_confirm_once($1, $2, $3::jsonb)`, [
      randomUUID(),
      st.lines[1]!.id,
      JSON.stringify([{ kind: 'issued_instrument', id: freePaper.paperId, amount: '50000', action: 'clear' }]),
    ]);
    const [freeView] = await asOwnerPin<{ v: { outcome: string; outcomeOn: string; bankLineId: string } }>(
      `SELECT app.issued_get($1) AS v`,
      [freePaper.paperId],
    );
    expect(freeView!.v).toMatchObject({ outcome: 'cashed', outcomeOn: today, bankLineId: st.lines[1]!.id });
    const [rec] = await db.asUser(co.as('owner'), (q) =>
      q<{
        v: {
          accounts: Array<{
            ledgerBalanceCentimes: string;
            statementBalanceCentimes: string;
            unreconciledStatementLinesCount: number;
            unreconciledStatementNetCentimes: string;
          }>;
          total: {
            ledgerBalanceCentimes: string;
            statementBalanceCentimes: string;
            unreconciledStatementLinesCount: number;
            unreconciledStatementNetCentimes: string;
          };
        };
      }>(`SELECT app.ledger_bank_reconciliation($1::date) AS v`, [today]),
    );
    expect(rec!.v.total.unreconciledStatementLinesCount).toBe(1);
    expect(rec!.v.total.unreconciledStatementNetCentimes).toBe('-50000');
    expect(BigInt(rec!.v.total.ledgerBalanceCentimes) + BigInt(rec!.v.total.unreconciledStatementNetCentimes)).toBe(
      BigInt(rec!.v.total.statementBalanceCentimes),
    );
    const acct = rec!.v.accounts[0]!;
    expect(BigInt(acct.ledgerBalanceCentimes) + BigInt(acct.unreconciledStatementNetCentimes)).toBe(
      BigInt(acct.statementBalanceCentimes),
    );
    // Statement void is blocked while free-beneficiary link is active.
    await expect(asOwnerPin(`SELECT app.bank_void_once($1, $2)`, [randomUUID(), st.statementId])).rejects.toThrow('invalid_transition');

    // Unlink free-beneficiary cheque -> outcome reverts to NULL, statement reopens to 'balanced'.
    await asOwnerPin(`SELECT app.issued_unlink_bank_line_once($1, $2, 'Correction test')`, [randomUUID(), freePaper.paperId]);
    const [freeAfterUnlink] = await asOwnerPin<{ v: { outcome: string | null; bankLineId: string | null } }>(
      `SELECT app.issued_get($1) AS v`,
      [freePaper.paperId],
    );
    expect(freeAfterUnlink!.v).toMatchObject({ outcome: null, bankLineId: null });
    await expectChecksClean(co);
  });

  it('Loi 69-21: payment date of issued cheque/LCN = effective bank debit date, uncashed remains open, reversal restores open', async () => {
    const { co, asOwnerPin, bank1 } = await setupCo('Loi6921 W47a SARL', 1);
    const chqBook = await createBook(asOwnerPin, bank1, 'cheque', '0003001', '0003010');
    const lcnBook = await createBook(asOwnerPin, bank1, 'lcn', '20001', '20005');

    // Invoice dated 90 days ago; handover was 60 days ago (day 30 — under 60d!), bank debit is 15 days ago (day 75 — OVER 60d!).
    const invDay = addDays(today, -90);
    const handoverDay = addDays(today, -60);
    const beforeDebitDay = addDays(today, -25); // day 65 (uncashed!)
    const debitDay = addDays(today, -15); // day 75 (> 60!)
    const afterDebitDay = addDays(today, -5); // day 85

    const billChq = await createBill(co, 'FAC-6921-CHQ', invDay, 100000, 0);
    const billLcn = await createBill(co, 'FAC-6921-LCN', invDay, 80000, 0);
    const billEarly = await createBill(co, 'FAC-6921-EARLY', invDay, 50000, 0);

    // Create & give papers, then backdate payment paid_on + initial status_history to handoverDay (simulating historical handover).
    const chq = await createAndGivePaper(asOwnerPin, {
      bookId: chqBook,
      supplierId: co.p.supplier,
      amount: 100000,
      issueDate: handoverDay,
      allocations: [{ document_id: billChq, amount_centimes: 100000 }],
    });
    const lcn = await createAndGivePaper(asOwnerPin, {
      bookId: lcnBook,
      supplierId: co.p.supplier,
      amount: 80000,
      issueDate: handoverDay,
      dueDate: today,
      allocations: [{ document_id: billLcn, amount_centimes: 80000 }],
    });
    const chqEarly = await createAndGivePaper(asOwnerPin, {
      bookId: chqBook,
      supplierId: co.p.supplier,
      amount: 50000,
      issueDate: handoverDay,
      allocations: [{ document_id: billEarly, amount_centimes: 50000 }],
    });

    // Backdate the three payments' handover day to handoverDay so we can test 60-day thresholds deterministically.
    await db.asAdmin(async (q) => {
      await q('ALTER TABLE payments DISABLE TRIGGER payments_immutable');
      await q('ALTER TABLE payment_status_history DISABLE TRIGGER payment_status_history_immutable');
      for (const pid of [chq.paymentId, lcn.paymentId, chqEarly.paymentId]) {
        await q('UPDATE payments SET paid_on = $2::date, status_changed_on = $2::date WHERE id = $1', [pid, handoverDay]);
        await q('UPDATE payment_status_history SET on_day = $2::date WHERE payment_id = $1', [pid, handoverDay]);
      }
      await q('ALTER TABLE payments ENABLE TRIGGER payments_immutable');
      await q('ALTER TABLE payment_status_history ENABLE TRIGGER payment_status_history_immutable');
    });

    const lateOn = (asOf: string) =>
      db.asUser(co.as('owner'), (q) =>
        q<{ bill_id: string; settled_on: string | null; days_to_pay: number; open_centimes: string; band: string }>(
          `SELECT bill_id::text, settled_on::text, days_to_pay, open_centimes::text, band
             FROM app.late_supplier_bills($1::date)`,
          [asOf],
        ),
      );

    // BEFORE bank debit (asOf = day 65): uncashed cheques & LCN do NOT close the Loi 69-21 clock!
    const beforeRows = Object.fromEntries((await lateOn(beforeDebitDay)).map((r) => [r.bill_id, r]));
    expect(beforeRows[billChq]).toMatchObject({ settled_on: null, days_to_pay: 65, open_centimes: '100000', band: 'over_first' });
    expect(beforeRows[billLcn]).toMatchObject({ settled_on: null, days_to_pay: 65, open_centimes: '80000', band: 'over_first' });

    // Bank statement debits chqEarly on day 45 (<= 60d), and debits chq + lcn on day 75 (> 60d!).
    const earlyDebitDay = addDays(invDay, 45);
    const st = await stageStatement(asOwnerPin, bank1, earlyDebitDay, debitDay, 500000, [
      [earlyDebitDay, `CHQ ${chqEarly.leafNumber}`, -50000],
      [debitDay, `CHQ ${chq.leafNumber}`, -100000],
      [debitDay, `LCN ${lcn.leafNumber}`, -80000],
    ]);

    await asOwnerPin(`SELECT app.issued_link_bank_line_once($1, $2, $3)`, [randomUUID(), chqEarly.paperId, st.lines[0]!.id]);
    await asOwnerPin(`SELECT app.issued_link_bank_line_once($1, $2, $3)`, [randomUUID(), chq.paperId, st.lines[1]!.id]);
    await asOwnerPin(`SELECT app.issued_link_bank_line_once($1, $2, $3)`, [randomUUID(), lcn.paperId, st.lines[2]!.id]);

    // AFTER bank debit (asOf = day 85):
    //   - billEarly (debited day 45 <= 60): NOT late!
    //   - billChq (handed over day 30, debited day 75): settled_on = debitDay (day 75), days_to_pay = 75, open = 0!
    //   - billLcn (handed over day 30, debited day 75): settled_on = debitDay (day 75), days_to_pay = 75, open = 0!
    const afterRows = Object.fromEntries((await lateOn(afterDebitDay)).map((r) => [r.bill_id, r]));
    expect(afterRows[billEarly]).toBeUndefined();
    expect(afterRows[billChq]).toMatchObject({ settled_on: debitDay, days_to_pay: 75, open_centimes: '0', band: 'over_first' });
    expect(afterRows[billLcn]).toMatchObject({ settled_on: debitDay, days_to_pay: 75, open_centimes: '0', band: 'over_first' });

    // As of day 65 (BEFORE debitDay): still open historically!
    const histRows = Object.fromEntries((await lateOn(beforeDebitDay)).map((r) => [r.bill_id, r]));
    expect(histRows[billChq]).toMatchObject({ settled_on: null, days_to_pay: 65, open_centimes: '100000' });
    expect(histRows[billEarly]).toBeUndefined();

    // Unlink billChq -> Loi 69-21 reverts to open (settled_on = NULL, days_to_pay = 85)!
    await asOwnerPin(`SELECT app.issued_unlink_bank_line_once($1, $2, 'Erreur de relevé')`, [randomUUID(), chq.paperId]);
    const unlinkedRows = Object.fromEntries((await lateOn(afterDebitDay)).map((r) => [r.bill_id, r]));
    expect(unlinkedRows[billChq]).toMatchObject({ settled_on: null, days_to_pay: 85, open_centimes: '100000', band: 'over_first' });
    expect(unlinkedRows[billLcn]).toMatchObject({ settled_on: debitDay, days_to_pay: 75, open_centimes: '0', band: 'over_first' });
  });

  it('enforces company isolation, role permissions, AI payroll wall, and period lock on unlink', async () => {
    const A = await setupCo('IsoA W47a SARL', 1);
    const B = await setupCo('IsoB W47a SARL', 1);
    const bookA = await createBook(A.asOwnerPin, A.bank1, 'cheque', '0004001', '0004005');
    const billA = await createBill(A.co, 'FAC-ISO-01', today, 70000, 0);
    const paperA = await createAndGivePaper(A.asOwnerPin, {
      bookId: bookA,
      supplierId: A.co.p.supplier,
      amount: 70000,
      issueDate: today,
      allocations: [{ document_id: billA, amount_centimes: 70000 }],
    });
    const stA = await stageStatement(A.asOwnerPin, A.bank1, today, today, 200000, [[today, `CHQ ${paperA.leafNumber}`, -70000]]);

    // Cross-company access refused.
    await expect(B.asOwnerPin(`SELECT app.issued_link_bank_line_once($1, $2, $3)`, [randomUUID(), paperA.paperId, stA.lines[0]!.id])).rejects.toThrow('not_found');
    await expect(B.asOwnerPin(`SELECT * FROM app.issued_bank_line_candidates($1)`, [paperA.paperId])).rejects.toThrow('not_found');

    // Role without bank.reconcile / cheques.issue refused.
    await expect(
      db.asUser(A.co.as('ventes'), (q) => q(`SELECT app.issued_link_bank_line_once($1, $2, $3)`, [randomUUID(), paperA.paperId, stA.lines[0]!.id])),
    ).rejects.toThrow('forbidden_role');

    // AI channel refused on issued_bank_line_candidates and issued_link_bank_line_once.
    await expect(
      db.asUser(A.ownerCtx, async (q) => {
        await q("SELECT set_config('app.ai_channel', '1', true)");
        return q(`SELECT * FROM app.issued_bank_line_candidates($1)`, [paperA.paperId]);
      }),
    ).rejects.toThrow('forbidden_role');

    // Link, then lock the fiscal period, then verify unlink refuses with period_locked!
    await A.asOwnerPin(`SELECT app.issued_link_bank_line_once($1, $2, $3)`, [randomUUID(), paperA.paperId, stA.lines[0]!.id]);
    await db.asAdmin((q) =>
      q(
        `UPDATE fiscal_periods SET status = 'locked', locked_at = now(), locked_by = $2
          WHERE company_id = $1 AND $3::date BETWEEN start_date AND end_date`,
        [A.co.co.companyId, A.co.co.userIds.owner, today],
      ),
    );
    await expect(
      A.asOwnerPin(`SELECT app.issued_unlink_bank_line_once($1, $2, 'Test période clôturée')`, [randomUUID(), paperA.paperId]),
    ).rejects.toThrow('period_locked');
    // Link stays intact after rollback!
    const [stillLinked] = await A.asOwnerPin<{ v: { bankLineId: string } }>(`SELECT app.issued_get($1) AS v`, [paperA.paperId]);
    expect(stillLinked!.v.bankLineId).toBe(stA.lines[0]!.id);
  });

  it('security regression: caller-writable GUC cannot trigger a reversal on recorded -> deposited', async () => {
    const { co, asOwnerPin, bank1 } = await setupCo('GucGuard W47a SARL', 1);
    const companyId = co.co.companyId;
    const book = await createBook(asOwnerPin, bank1, 'cheque', '0006001', '0006005');
    const billId = await createBill(co, 'FAC-GUC-01', today, 60000, 0);
    const paper = await createAndGivePaper(asOwnerPin, {
      bookId: book,
      supplierId: co.p.supplier,
      amount: 60000,
      issueDate: today,
      allocations: [{ document_id: billId, amount_centimes: 60000 }],
    });
    const [handoverEntry] = await db.asAdmin((q) =>
      q<{ id: string }>(
        `SELECT id::text FROM ledger_entries WHERE company_id = $1 AND source_type = 'payment' AND source_id = $2 ORDER BY seq DESC LIMIT 1`,
        [companyId, paper.paymentId],
      ),
    );
    expect(handoverEntry!.id).toBeTruthy();

    // Caller tries to abuse old GUC name while calling recorded -> deposited via set_payment_status.
    await db.asUser(co.as('finance'), async (q) => {
      await q("SELECT set_config('app.payment_status_reversed_entry_id', $1, true)", [handoverEntry!.id]);
      await q(`SELECT app.set_payment_status($1, 'deposited', $2::date)`, [paper.paymentId, today]);
    });

    // No reversal entry was created, 51419 still holds -60000, and ledger_checks() stays 100% green.
    const reversals = await db.asAdmin((q) =>
      q<{ id: string }>(`SELECT id::text FROM ledger_entries WHERE company_id = $1 AND reverses_id IS NOT NULL`, [companyId]),
    );
    expect(reversals).toEqual([]);
    expect((await accountBalances(companyId))['51419']).toBe(-60000);
    await expectChecksClean(co);
  });

  it('S1 VAT reverted clear + declared-VAT unlink refusal + S3 outcomeOn when outcome is not cashed', async () => {
    const { co, asOwnerPin, bank1 } = await setupCo('VatRevert W47a SARL', 1);
    const companyId = co.co.companyId;
    const chqBook = await createBook(asOwnerPin, bank1, 'cheque', '0007001', '0007010');

    // Pick two completed calendar months strictly before today: M1 = today - 2 months, M2 = today - 1 month.
    const base = new Date(today + 'T00:00:00Z');
    const m1Date = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() - 2, 1));
    const m2Date = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() - 1, 1));
    const m1 = { y: m1Date.getUTCFullYear(), m: m1Date.getUTCMonth() + 1 };
    const m2 = { y: m2Date.getUTCFullYear(), m: m2Date.getUTCMonth() + 1 };
    const pad = (n: number) => String(n).padStart(2, '0');
    const m1Start = `${m1.y}-${pad(m1.m)}-01`;
    const m1End = new Date(Date.UTC(m1.y, m1.m, 0)).toISOString().slice(0, 10);
    const m2Start = `${m2.y}-${pad(m2.m)}-01`;
    const m2End = new Date(Date.UTC(m2.y, m2.m, 0)).toISOString().slice(0, 10);
    const m1BillDay = `${m1.y}-${pad(m1.m)}-05`;
    const m1DebitDay = `${m1.y}-${pad(m1.m)}-12`;
    const m2DebitDay = `${m2.y}-${pad(m2.m)}-10`;

    // Align books_start to m1Start so M1 is the first VAT period, and give the supplier ICE + IF.
    await db.asAdmin(async (q) => {
      await q(`UPDATE ledger_settings SET books_start = $2::date, vat_period = 'monthly' WHERE company_id = $1`, [companyId, m1Start]);
      await q(`UPDATE suppliers SET ice = '001234567000089', tax_id = '12345678' WHERE company_id = $1 AND id = $2`, [
        companyId,
        co.p.supplier,
      ]);
    });

    const billId = await createBill(co, 'FAC-VAT-REV-01', m1BillDay, 120000, 20000);
    const chq = await createAndGivePaper(asOwnerPin, {
      bookId: chqBook,
      supplierId: co.p.supplier,
      amount: 120000,
      issueDate: m1BillDay,
      allocations: [{ document_id: billId, amount_centimes: 120000 }],
    });

    // Backdate handover (payment + status_history + handover ledger entry) to m1BillDay so M1 VAT & ledger_checks(m1End) match.
    await db.asAdmin(async (q) => {
      await q('ALTER TABLE payments DISABLE TRIGGER payments_immutable');
      await q('ALTER TABLE payment_status_history DISABLE TRIGGER payment_status_history_immutable');
      await q('ALTER TABLE ledger_entries DISABLE TRIGGER ledger_entries_update');
      await q('ALTER TABLE ledger_lines DISABLE TRIGGER ledger_lines_immutable');
      await q('UPDATE payments SET paid_on = $2::date, status_changed_on = $2::date WHERE id = $1', [chq.paymentId, m1BillDay]);
      await q('UPDATE payment_status_history SET on_day = $2::date WHERE payment_id = $1', [chq.paymentId, m1BillDay]);
      await q(
        `UPDATE ledger_lines SET entry_date = $2::date
          WHERE company_id = $1 AND entry_id IN (
            SELECT id FROM ledger_entries WHERE company_id = $1 AND source_type = 'payment' AND source_id = $3
          )`,
        [companyId, m1BillDay, chq.paymentId],
      );
      await q(
        `UPDATE ledger_entries SET entry_date = $2::date
          WHERE company_id = $1 AND source_type = 'payment' AND source_id = $3`,
        [companyId, m1BillDay, chq.paymentId],
      );
      await q('ALTER TABLE ledger_lines ENABLE TRIGGER ledger_lines_immutable');
      await q('ALTER TABLE ledger_entries ENABLE TRIGGER ledger_entries_update');
      await q('ALTER TABLE payment_status_history ENABLE TRIGGER payment_status_history_immutable');
      await q('ALTER TABLE payments ENABLE TRIGGER payments_immutable');
    });

    const st1 = await stageStatement(asOwnerPin, bank1, m1Start, m1End, 500000, [[m1DebitDay, `CHQ ${chq.leafNumber}`, -120000]]);
    const st2 = await stageStatement(asOwnerPin, bank1, m2Start, m2End, 380000, [[m2DebitDay, `CHQ ${chq.leafNumber}`, -120000]]);

    const vatDeductibleDraft = async (y: number, m: number) => {
      const rows = await db.asUser(co.as('owner'), (q) =>
        q<{ side: string; vat_centimes: string }>(
          `SELECT side, vat_centimes::text FROM app.ledger_vat_return($1, $2)`,
          [y, m],
        ),
      );
      return rows.filter((r) => r.side === 'deductible').reduce((s, r) => s + BigInt(r.vat_centimes), 0n);
    };
    const vatSettledDeductible = async (from: string, to: string) => {
      const rows = await db.asUser(co.as('owner'), (q) =>
        q<{ side: string; vat_centimes: string }>(
          `SELECT side, vat_centimes::text FROM app.vat_settled_summary_range($1::date, $2::date)`,
          [from, to],
        ),
      );
      return rows.filter((r) => r.side === 'deductible').reduce((s, r) => s + BigInt(r.vat_centimes), 0n);
    };

    // 1. Link in M1 -> deductible VAT = 20000 in M1.
    await asOwnerPin(`SELECT app.issued_link_bank_line_once($1, $2, $3)`, [randomUUID(), chq.paperId, st1.lines[0]!.id]);
    expect(await vatDeductibleDraft(m1.y, m1.m)).toBe(20000n);
    expect(await vatSettledDeductible(m1Start, m1End)).toBe(20000n);
    const [effLinked] = await db.asAdmin((q) =>
      q<{ d: string | null }>(`SELECT app._ledger_vat_pay_eff($1, $2)::text AS d`, [companyId, chq.paymentId]),
    );
    expect(effLinked!.d).toBe(m1DebitDay);

    // 2. Unlink -> VAT draft & settled summary in M1 show ZERO deductible VAT, _ledger_vat_pay_eff is NULL.
    await asOwnerPin(`SELECT app.issued_unlink_bank_line_once($1, $2, 'Erreur de mois')`, [randomUUID(), chq.paperId]);
    expect(await vatDeductibleDraft(m1.y, m1.m)).toBe(0n);
    expect(await vatSettledDeductible(m1Start, m1End)).toBe(0n);
    const [effUnlinked] = await db.asAdmin((q) =>
      q<{ d: string | null }>(`SELECT app._ledger_vat_pay_eff($1, $2)::text AS d`, [companyId, chq.paymentId]),
    );
    expect(effUnlinked!.d).toBeNull();

    // 3. Re-link in M2 -> VAT lands in M2 (20000), NOT M1 (0).
    await asOwnerPin(`SELECT app.issued_link_bank_line_once($1, $2, $3)`, [randomUUID(), chq.paperId, st2.lines[0]!.id]);
    expect(await vatDeductibleDraft(m1.y, m1.m)).toBe(0n);
    expect(await vatSettledDeductible(m1Start, m1End)).toBe(0n);
    expect(await vatDeductibleDraft(m2.y, m2.m)).toBe(20000n);
    expect(await vatSettledDeductible(m2Start, m2End)).toBe(20000n);

    // 4. Declare M1 then M2 -> unlink is refused with document_linked because VAT is declared through m2DebitDay.
    await db.asUser(co.as('owner'), (q) => q(`SELECT app.declare_vat_return_once($1, $2, $3)`, [randomUUID(), m1.y, m1.m]));
    await db.asUser(co.as('owner'), (q) => q(`SELECT app.declare_vat_return_once($1, $2, $3)`, [randomUUID(), m2.y, m2.m]));
    await expect(
      asOwnerPin(`SELECT app.issued_unlink_bank_line_once($1, $2, 'Tentative après TVA')`, [randomUUID(), chq.paperId]),
    ).rejects.toThrow('document_linked');
    await expectChecksClean(co);

    // 5. S3: _issued_summary outcomeOn uses bounce date (NOT bl.effective_debit_date) when outcome is rejected.
    const bounceDay = today;
    await asOwnerPin(`SELECT app.instrument_outcome($1, $2, 'rejected', $3::date, 'Provision insuffisante', $3::date)`, [
      randomUUID(),
      chq.paperId,
      bounceDay,
    ]);
    const [bouncedView] = await asOwnerPin<{ v: { outcome: string; outcomeOn: string; bankDebitDate: string } }>(
      `SELECT app.issued_get($1) AS v`,
      [chq.paperId],
    );
    expect(bouncedView!.v.outcome).toBe('rejected');
    expect(bouncedView!.v.outcomeOn).toBe(bounceDay);
    expect(bouncedView!.v.bankDebitDate).toBe(m2DebitDay);
  });

  /** A cheque handed over today with two bank lines of today at its amount. */
  async function twoLines(name: string, number: number) {
    const x = await setupCo(name, 1);
    const book = await createBook(x.asOwnerPin, x.bank1, 'cheque', String(number).padStart(7, '0'), String(number + 4).padStart(7, '0'));
    const bill = await createBill(x.co, `FAC-${number}`, today, 90_000, 15_000);
    const chq = await createAndGivePaper(x.asOwnerPin, { bookId: book, supplierId: x.co.p.supplier, amount: 90_000, issueDate: today, allocations: [{ document_id: bill, amount_centimes: 90_000 }] });
    const st = await stageStatement(x.asOwnerPin, x.bank1, today, today, 500_000, [[today, `CHQ ${chq.leafNumber}`, -90_000], [today, `CHQ ${chq.leafNumber} B`, -90_000]]);
    const link = (l: number) => x.asOwnerPin('SELECT app.issued_link_bank_line_once($1,$2,$3)', [randomUUID(), chq.paperId, st.lines[l]!.id]);
    const unlink = () => x.asOwnerPin("SELECT app.issued_unlink_bank_line_once($1,$2,'Mauvaise ligne')", [randomUUID(), chq.paperId]);
    return { ...x, chq, st, link, unlink };
  }

  it('1622: a cheque whose payment kept a later day after an undone clearing is offered on its true line and linked to it', async () => {
    const x = await twoLines('Ancienne date SARL', 4101);
    await x.link(1);
    await x.unlink();
    await db.asAdmin((q) => q('UPDATE payments SET status_changed_on=$2 WHERE id=$1', [x.chq.paymentId, addDays(today, 1)]));
    const offered = await x.asOwnerPin<{ id: string }>('SELECT line_id::text AS id FROM app.issued_bank_line_candidates($1)', [x.chq.paperId]);
    expect(offered.map((r) => r.id).sort()).toEqual(x.st.lines.map((l) => l.id).sort());
    await x.link(0);
    const [p] = await db.asAdmin((q) => q<{ s: string; d: string }>('SELECT status::text AS s, status_changed_on::text AS d FROM payments WHERE id=$1', [x.chq.paymentId]));
    expect(p).toEqual({ s: 'cleared', d: today });
    await expectChecksClean(x.co);
  });

  it('1622: taking a cheque that came back unpaid off its line says so, as the bank page does, and changes nothing', async () => {
    const x = await twoLines('Cheque revenu SARL', 4201);
    await x.link(0);
    await x.asOwnerPin("SELECT app.instrument_outcome($1,$2,'rejected',$3::date,'Provision insuffisante',NULL)", [randomUUID(), x.chq.paperId, today]);
    await expect(x.unlink()).rejects.toThrow('instrument_bounced');
    const [kept] = await db.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM issued_instrument_bank_links WHERE issued_instrument_id=$1 AND unlinked_at IS NULL', [x.chq.paperId]));
    expect(kept!.n).toBe(1);
    await expectChecksClean(x.co);
  });
});
