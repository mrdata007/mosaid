// PIN reduction (2026-12-04, the lead's final PIN list, section 2). ONE list below copies the decision of every op that
// asked a PIN before the reduction; the registry must match it exactly, both ways, so a PIN can neither appear nor
// disappear silently. Behaviour per op: the KEEP ops through the executor (here and setup-ops.test.ts), the AMOUNT /
// ONCE / WHEN ops through the database gates (pin-reduction-ops.test.ts, db/test/pin-gates.test.ts).
import { defineOp, PIN_OPS_FROZEN, z } from '@erp/contract';
import { describe, expect, it } from 'vitest';
import { ACCOUNT_STEP_UP_OPS, checkCaller, type Session } from '../src/executor.js';
import { pinOp } from '../src/mcp/run.js';
import type { RegistryEntry } from '../src/op-registry.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';

type Decision = 'KEEP' | 'KEEP5m' | 'DROP' | 'AMOUNT' | 'ONCE' | 'WHEN';

// Section 2 of the review, row by row (#1 .. #142), plus ai_drafts.accept_transfer (added on main after the review by
// 1310, a stepUp op: left untouched = KEEP).
const PIN_DECISIONS: Readonly<Record<string, Decision>> = {
  'cash.create_register': 'DROP', 'cash.set_default_register': 'DROP', 'cash.move': 'AMOUNT', 'cash.count': 'AMOUNT',
  'cash.bank_balance_set': 'DROP', 'attendance.sheet_sign': 'DROP', 'attendance.day_correct': 'DROP', 'devices.revoke': 'KEEP5m',
  'enrolments.cancel': 'DROP', 'bank_accounts.add': 'KEEP', 'bank_accounts.edit': 'KEEP', 'bank_accounts.deactivate': 'DROP',
  'bank_accounts.set_default': 'DROP', 'bank_statements.confirm': 'DROP', 'bank_statements.undo': 'DROP', 'bank_statements.void': 'KEEP',
  'bank_statements.accountant': 'DROP', 'bank_statements.window': 'KEEP', 'checks.decide_many': 'KEEP', 'company.set_ai_connectors': 'KEEP5m',
  'company.set_ai_drafts': 'KEEP5m', 'amendments.approve': 'KEEP', 'decomptes.record_approved': 'DROP', 'decomptes.create_invoice': 'DROP',
  'contracts.holdback_release': 'KEEP', 'company.set_cost_basis': 'KEEP', 'company.switch_cost_basis': 'KEEP', 'company.set_invoicing_live': 'KEEP5m',
  'company.set_invoice_number_format': 'KEEP', 'company.set_invoice_start_number': 'KEEP', 'company.set_legal_details': 'KEEP',
  'company.set_customer_portal': 'KEEP', 'customers.set_credit': 'AMOUNT', 'company.set_credit_warn_pct': 'DROP', 'customers.set_credit_hold': 'WHEN',
  'drive_documents.delete_permanently': 'KEEP', 'drive.set_retention': 'KEEP', 'company.enable_finance_agent': 'KEEP', 'deliveries.post': 'DROP',
  'deliveries.cancel': 'WHEN', 'leaves.void': 'KEEP', 'issued.link_bank_line': 'DROP', 'issued.unlink_bank_line': 'DROP',
  'ledger.account_save': 'KEEP', 'ledger.rule_save': 'KEEP', 'ledger.settings_save': 'KEEP', 'ledger.item_nature_set': 'DROP',
  'ledger.bill_line_account_set': 'DROP', 'ledger.document_option_set': 'DROP', 'ledger.vat_withholding_record': 'KEEP',
  'ledger.vat_withholding_cancel': 'KEEP', 'ledger.post_manual': 'KEEP', 'ledger.reverse': 'KEEP', 'ledger.period_lock': 'KEEP',
  'ledger.period_unlock': 'KEEP', 'ledger.year_close': 'KEEP', 'ledger.year_reopen': 'KEEP', 'ledger.activate_check': 'DROP',
  'ledger.activate': 'KEEP', 'ledger.pause': 'KEEP', 'ledger.resume': 'KEEP', 'ledger.vat_declare': 'KEEP', 'ledger.opening_vat_set': 'ONCE',
  'fiscal.set_company': 'KEEP', 'fiscal.set_customer': 'KEEP', 'fiscal.set_supplier': 'KEEP', 'payments.record': 'DROP',
  'supplier_payments.record': 'AMOUNT', 'credit_notes.create': 'DROP', 'bills.confirm': 'DROP', 'credit_notes.post': 'AMOUNT',
  'payments.set_status': 'AMOUNT', 'supplier_payments.set_status': 'AMOUNT', 'payments.allocate': 'DROP', 'supplier_payments.allocate': 'DROP',
  'payments.release_allocation': 'DROP', 'supplier_payments.release_allocation': 'DROP', 'expenses.confirm': 'AMOUNT', 'expenses.reject': 'DROP',
  'expenses.cancel': 'KEEP', 'company.set_construction_pack': 'DROP', 'checks.decide_company_legal': 'KEEP',
  'payroll.occasional_payee_rib_set': 'KEEP', 'payroll.occasional_confirm': 'KEEP', 'payroll.occasional_reverse': 'KEEP', 'payroll.rib_set': 'KEEP',
  'payroll.run_post': 'KEEP', 'payroll.run_reverse': 'KEEP', 'payroll.advance_give': 'AMOUNT', 'payroll.run_pay': 'KEEP', 'payroll.run_payment_cancel': 'KEEP',
  'payroll.transfer_batch_void': 'KEEP', 'people.create': 'KEEP5m', 'people.create_shop': 'KEEP5m', 'people.set_active': 'KEEP5m',
  'people.set_role': 'KEEP5m', 'people.reset_pin': 'KEEP5m', 'people.unlock': 'KEEP5m', 'people.unlock_now': 'KEEP5m',
  'people.unlock_password': 'KEEP5m', 'recovery.set_channel': 'KEEP5m', 'recovery.set_email': 'KEEP5m', 'people.rename': 'DROP',
  'people.set_face': 'KEEP5m', 'company.owner_transfer_request': 'KEEP5m', 'company.owner_transfer_confirm': 'KEEP5m',
  'company.owner_transfer_cancel': 'DROP', 'roles.create': 'KEEP5m', 'roles.rename': 'DROP', 'roles.set_permissions': 'KEEP5m',
  'roles.set_active': 'KEEP5m', 'employees.set_wage': 'KEEP', 'bank_deposits.done': 'DROP', 'receipts.post': 'DROP', 'receipts.cancel': 'WHEN',
  'delivery_returns.post': 'DROP', 'vat.save_rate': 'KEEP', 'invoices.post': 'DROP', 'site_requests.to_transfer': 'DROP', 'site_stock.use': 'DROP',
  'site_stock.count': 'AMOUNT', 'site_stock.cancel_direct_receipt': 'KEEP', 'stock_counts.post': 'AMOUNT', 'stock.transfer': 'DROP',
  'stock.transfer_batch': 'DROP', 'stock.scrap': 'AMOUNT', 'stock.revalue': 'KEEP', 'stock.reverse': 'KEEP', 'stock.count': 'AMOUNT',
  'tenders.mark_submitted': 'DROP', 'guarantees.mark_released': 'DROP', 'guarantees.mark_called': 'KEEP', 'company.enable_text_chat': 'KEEP',
  'company.enable_voice_chat': 'KEEP', 'discount_limits.set': 'KEEP', 'enrolments.create': 'KEEP5m', 'people.issue_credentials': 'KEEP5m',
  'connectors.approve': 'KEEP5m', 'payroll._transfer_data': 'KEEP', 'payroll._transfer_batch_record': 'KEEP',
  'customer_open_items.add': 'ONCE', 'supplier_open_items.add': 'ONCE', 'payments.confirm_proposal': 'DROP',
  'ai_drafts.accept_transfer': 'KEEP',
  // 1485: a received cheque / LCN handed on to a supplier pays that supplier: the supplier-payment line (10 000 DH).
  'payments.endorse': 'AMOUNT',
  // 1485: giving an endorsement back (reverses that supplier payment): the same supplier-payment line as endorsing.
  'payments.return_endorsement': 'AMOUNT',
  // 1594 (Ali 2026-12-21): a stock write-off (negative adjustment) above 5 000 DH at cost, the stock count line.
  'stock.post': 'AMOUNT',
  // 1601 (new ops, 2026-12-22): money given back to a customer and its cancellation, above 5 000 DH (stricter than a supplier payment).
  'customer_refunds.record': 'AMOUNT', 'customer_refunds.cancel': 'AMOUNT',
};

const ALL: [string, RegistryEntry][] = [...REGISTRY.entries(), ...INTERNAL_REGISTRY.entries()];
const byName = new Map(ALL);
const names = (d: Decision | Decision[]) =>
  Object.entries(PIN_DECISIONS).filter(([, v]) => (Array.isArray(d) ? d.includes(v) : v === d)).map(([k]) => k).sort();

describe('the PIN list (one table, both ways)', () => {
  it('counts: 149 = KEEP 84 (81 always, 23 of them the 5-minute account PIN, + 3 WHEN) / DROP 44 / AMOUNT 18 / ONCE 3', () => {
    const count = (d: Decision) => names(d).length;
    expect(Object.keys(PIN_DECISIONS)).toHaveLength(149);
    expect({ keep: count('KEEP') + count('KEEP5m') + count('WHEN'), always: count('KEEP') + count('KEEP5m'), fiveMin: count('KEEP5m'),
      when: count('WHEN'), drop: count('DROP'), amount: count('AMOUNT'), once: count('ONCE') })
      .toEqual({ keep: 84, always: 81, fiveMin: 23, when: 3, drop: 44, amount: 18, once: 3 });
    // the review's 142 (82 / 44 / 13 / 3) + ai_drafts.accept_transfer, payroll.run_payment_cancel (1641)
    expect(count('KEEP') + count('KEEP5m') + count('WHEN') - 2).toBe(82);
  });

  it('every registry op with a PIN (stepUp or pinGate) is on the list, and every op on the list exists', () => {
    const withPin = ALL.filter(([, e]) => e.op.stepUp || e.op.pinGate !== undefined).map(([n]) => n).sort();
    expect(withPin.filter((n) => !(n in PIN_DECISIONS))).toEqual([]);
    expect(Object.keys(PIN_DECISIONS).filter((n) => !byName.has(n))).toEqual([]);
  });

  it('each op carries exactly its decision', () => {
    const got: Record<string, string> = {};
    const want: Record<string, string> = {};
    for (const [name, d] of Object.entries(PIN_DECISIONS)) {
      const op = byName.get(name)!.op;
      got[name] = `stepUp=${op.stepUp} pinGate=${op.pinGate ?? '-'} account=${ACCOUNT_STEP_UP_OPS.has(name)}`;
      want[name] = {
        KEEP: 'stepUp=true pinGate=- account=false',
        KEEP5m: 'stepUp=true pinGate=- account=true',
        DROP: 'stepUp=false pinGate=- account=false',
        AMOUNT: 'stepUp=false pinGate=amount account=false',
        ONCE: 'stepUp=false pinGate=once account=false',
        WHEN: 'stepUp=false pinGate=when account=false',
      }[d];
    }
    expect(got).toEqual(want);
  });

  it('the 5-minute account PIN is exactly the KEEP5m ops (enrolments.cancel and owner_transfer_cancel left it)', () => {
    expect([...ACCOUNT_STEP_UP_OPS].sort()).toEqual(names('KEEP5m'));
  });

  it('PIN_OPS_FROZEN is the whole list: never shrinks, refused to every connector / voice / AI tool', () => {
    expect([...PIN_OPS_FROZEN].sort()).toEqual(Object.keys(PIN_DECISIONS).sort());
    for (const name of PIN_OPS_FROZEN) expect([name, pinOp(name, byName.get(name)!)]).toEqual([name, true]);
    // a DROP op is still refused by name, not only by its (now absent) PIN flag
    expect(byName.get('payments.record')!.op.stepUp).toBe(false);
    expect(pinOp('payments.record', byName.get('payments.record')!)).toBe(true);
  });

  it('defineOp refuses stepUp and pinGate together', () => {
    expect(() => defineOp({ name: 'x.y', input: z.object({}), output: z.object({}), stepUp: true, pinGate: 'amount' })).toThrow(/both set/);
  });
});

describe('the executor gate for the KEEP / DROP / database-gated ops (no database)', () => {
  const NOW = new Date('2026-12-04T10:00:00Z');
  const ago = (m: number | null) => (m === null ? null : new Date(NOW.getTime() - m * 60_000));
  const s = (pin: number | null, renewed: number | null = null): Session => ({
    userId: 'u', companyId: 'c', deviceId: 'd', isShop: false, pinVerifiedAt: ago(pin), stepUpRenewedAt: ago(renewed),
  });
  const gate = (session: Session, name: string) => {
    try {
      checkCaller(session, byName.get(name)!.op, NOW);
      return 'ok';
    } catch (e) {
      return (e as { code?: string }).code;
    }
  };

  it('never typed a PIN: every KEEP op -> pin_required; every DROP / AMOUNT / ONCE / WHEN op passes the executor', () => {
    for (const name of names(['KEEP', 'KEEP5m'])) expect([name, gate(s(null), name)]).toEqual([name, 'pin_required']);
    for (const name of names(['DROP', 'AMOUNT', 'ONCE', 'WHEN'])) expect([name, gate(s(null), name)]).toEqual([name, 'ok']);
  });

  it('a PIN typed 6 minutes ago: the KEEP5m ops ask again, a renewal a minute ago does not count; the other KEEP ops pass', () => {
    for (const name of names('KEEP5m')) {
      expect([name, gate(s(6), name)]).toEqual([name, 'pin_required']);
      expect([name, gate(s(30, 1), name)]).toEqual([name, 'pin_required']);
      expect([name, gate(s(4), name)]).toEqual([name, 'ok']);
    }
    for (const name of names('KEEP')) {
      expect([name, gate(s(6), name)]).toEqual([name, 'ok']);
      expect([name, gate(s(90, 59), name)]).toEqual([name, 'ok']);
      expect([name, gate(s(90, 61), name)]).toEqual([name, 'pin_required']);
    }
  });
});
