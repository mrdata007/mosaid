// Invented customer refunds (1601) for tests and Playwright: the server's figures are imitated only so the screens can be
// driven. One credit: a refund takes it down, its cancellation brings it back; replay-safe as the API (the same
// clientEventId answers the same refund). Nothing by default, no credit and no refund: what most screens show.
import {
  customerRefundsCancel, customerRefundsList, customerRefundsOptions, customerRefundsRecord, type CustomerRefundRow, type OpInput, type OpOutput,
} from '@erp/contract';
import { fixture, type Answer, type FixtureEntry } from '../../api/transport';

export type RefundOptions = OpOutput<typeof customerRefundsOptions>;

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const REFUND_BOX = { id: uuid(4500), name: 'Caisse atelier', balanceCentimes: 500_000 };
export const REFUND_BANK = { id: uuid(4501), label: 'Compte courant' };

/** A refund already made: 300,00 DH in cash. */
export const demoRefund = (patch: Partial<CustomerRefundRow> = {}): CustomerRefundRow => ({
  id: uuid(4600), number: '2026/0001', customerId: uuid(4502), customerName: 'Hôtel Atlas (exemple)', creditNoteId: null, creditNoteNumber: null,
  method: 'cash', amountCentimes: 30_000, refundedOn: '2026-11-20', cashRegisterName: REFUND_BOX.name, bankAccountLabel: null, note: null,
  cancelledOn: null, cancelReason: null, ...patch,
});

export function refundsServer(start: Partial<RefundOptions> = {}, refunds: CustomerRefundRow[] = []) {
  const o: RefundOptions = {
    customerId: uuid(4502), customerName: 'Hôtel Atlas (exemple)', creditCentimes: 0, refundableCentimes: 0, waitingCentimes: 0, owedCentimes: 0,
    since: null, openCentimes: 0, cashRegisters: [REFUND_BOX], bankAccounts: [REFUND_BANK], ...start,
  };
  const events = new Map<string, string>();
  const move = (by: number) => Object.assign(o, { creditCentimes: o.creditCentimes + by, refundableCentimes: o.refundableCentimes + by });
  const once = (eventId: string, write: () => string | Answer): Answer => {
    const done = events.get(eventId) ?? write();
    if (typeof done !== 'string') return done;
    events.set(eventId, done);
    return { status: 200, body: { data: { id: done } } };
  };
  const entries: FixtureEntry[] = [
    fixture(customerRefundsOptions, (i) => ({ ...o, customerId: i.customerId })),
    fixture(customerRefundsList, () => refunds.map((r) => ({ ...r }))),
    { op: customerRefundsRecord, answer: (input) => {
      const i = input as OpInput<typeof customerRefundsRecord>;
      return once(i.clientEventId, () => {
        if (i.amountCentimes > o.refundableCentimes) return { status: 409, body: { code: 'refund_above_credit' } };
        const n = refunds.length + 1;
        refunds.unshift(demoRefund({
          id: uuid(4600 + n), number: `2026/${String(n).padStart(4, '0')}`, customerId: i.customerId, creditNoteId: i.creditNoteId, method: i.method,
          amountCentimes: i.amountCentimes, refundedOn: i.refundedOn, cashRegisterName: o.cashRegisters.find((x) => x.id === i.cashRegisterId)?.name ?? null,
          bankAccountLabel: o.bankAccounts.find((x) => x.id === i.bankAccountId)?.label ?? null,
        }));
        move(-i.amountCentimes);
        return refunds[0]!.id;
      });
    } },
    { op: customerRefundsCancel, answer: (input) => {
      const i = input as OpInput<typeof customerRefundsCancel>;
      return once(i.clientEventId, () => {
        const r = refunds.find((x) => x.id === i.refundId);
        if (!r) return { status: 404, body: { code: 'not_found' } };
        if (r.cancelledOn !== null) return { status: 409, body: { code: 'already_decided' } };
        Object.assign(r, { cancelledOn: i.cancelledOn, cancelReason: i.reason });
        move(r.amountCentimes);
        return r.id;
      });
    } },
  ];
  return { entries, refunds, options: o };
}
