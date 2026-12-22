// Customer refunds (1601, REVIEW STOP: money): the customer gets back the credit of a credit note or an overpayment, in
// cash or by transfer; a refund is cancelled with a reason, never deleted. Every amount shown is the server's
// (customer_refunds.options / list) and every rule is the database's. The method and the cash box or bank account start
// empty, also when there is only one: where the money left from is a fact only the person knows.
// Recording and cancelling need payments.record and supplier_payments.record (money out); without them nothing is offered.
import { customerRefundsCancel, customerRefundsList, customerRefundsOptions, customerRefundsRecord, type CustomerRefundRow, type OpOutput } from '@erp/contract';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../../api/query';
import { formatMoney } from '../../i18n/format';
import { Money } from '../../i18n/Money';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { moneyInput, parseMoney } from '../../views/form/parse';
import { formatDateValue } from '../../views/list/widgets';
import { ErrorState, Loading } from '../../views/states/states';
import { RefusalLine, Row, todayIso, useMoneyWrite } from '../comptabilite/money';
import { grants } from '../permissions';
import '../comptabilite/money.css';
import './refund.css';

type Options = OpOutput<typeof customerRefundsOptions>;
interface Source {
  customerId: string;
  /** The credit note it is given back for (then only the credit of the invoice it corrects); null = any credit of the customer. */
  creditNoteId: string | null;
}

/** 20 000 DH: from there the tax code limits cash settlements (CGI art. 193). An advice, never a refusal. */
const CASH_ADVICE = 2_000_000;
/** The newest refunds shown on a card. */
const SHOWN = 50;

/** May this person give money back (and take a refund back)? The same two rights as the operations. */
export const useMayRefund = (): boolean => grants(usePermissions(), ['payments.record', 'supplier_payments.record']);

/** What the person should know before giving money back: only the lines that say something. */
function Facts({ o }: { o: Options }) {
  const { t } = useTranslation('ventes');
  return (
    <>
      {o.creditCentimes <= 0 && o.owedCentimes === 0 && <p>{t('refund.nothing')}</p>}
      {o.waitingCentimes > 0 && <p>{t('refund.notYet', { amount: formatMoney(o.waitingCentimes) })}</p>}
      {o.owedCentimes > 0 && <p>{t('refund.owed', { amount: formatMoney(o.owedCentimes) })}</p>}
      {o.openCentimes > 0 && o.refundableCentimes > 0 && <p>{t('refund.otherInvoices', { amount: formatMoney(o.openCentimes) })}</p>}
    </>
  );
}

export function RefundDialog({ customerId, creditNoteId, onClose }: Source & { onClose: () => void }) {
  const { t } = useTranslation('ventes');
  const label = useLabel();
  const q = useOp(customerRefundsOptions, { customerId, creditNoteId });
  // held here, so the form stays in place while its own write refreshes the figures under it; a refresh that fails (back
  // from the bank's app without network) does not take away what was typed: the server checks the amount again anyway
  const w = useMoneyWrite();
  if (q.data && (w.busy || q.data.refundableCentimes > 0)) return <RefundForm o={q.data} creditNoteId={creditNoteId} w={w} onClose={onClose} />;
  return (
    <Dialog title={t('refund.title')} onClose={onClose} buttons={[{ label: label('compta:money.close'), onClick: onClose }]}>
      {q.isPending ? <Loading rows={3} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <Facts o={q.data} />}
    </Dialog>
  );
}

type Missing = 'method' | 'box' | 'bank' | 'amount' | 'tooMuch' | 'date';

function RefundForm({ o, creditNoteId, w, onClose }: { o: Options; creditNoteId: string | null; w: ReturnType<typeof useMoneyWrite>; onClose: () => void }) {
  const { t } = useTranslation('ventes');
  const label = useLabel();
  const client = useApiClient();
  const ids = useId();
  const [method, setMethod] = useState<'' | 'cash' | 'transfer'>('');
  const [place, setPlace] = useState('');
  const [amount, setAmount] = useState(() => moneyInput(o.refundableCentimes));
  const [on, setOn] = useState<string | null>(todayIso());
  const [missing, setMissing] = useState<Missing | null>(null);
  const cents = parseMoney(amount);

  function submit() {
    const first: Missing | null =
      method === '' ? 'method'
      : method === 'cash' && place === '' ? 'box'
      : method === 'transfer' && place === '' && o.bankAccounts.length > 0 ? 'bank'
      : cents === null || cents < 1 ? 'amount'
      : cents > o.refundableCentimes ? 'tooMuch'
      : on === null ? 'date'
      : null;
    setMissing(first);
    if (first || method === '' || cents === null || on === null) return;
    void w.run(
      (clientEventId) => client.callOp(customerRefundsRecord, {
        clientEventId, customerId: o.customerId, creditNoteId, method, amountCentimes: cents, refundedOn: on,
        cashRegisterId: method === 'cash' ? place : null, bankAccountId: method === 'transfer' && place !== '' ? place : null,
      }),
      onClose,
      'ventes:refund.done',
    );
  }

  return (
    <Dialog
      title={t('refund.title')}
      onClose={onClose}
      busy={w.busy}
      buttons={[
        { label: w.retryable ? label('compta:money.retry') : t('refund.confirm'), primary: true, disabled: w.blocked, onClick: submit },
        { label: label('compta:money.cancel'), onClick: onClose },
      ]}
    >
      <div className="o-money">
        <p className="o-dialog__text o-refunds__intro">
          <strong><bdi>{o.customerName}</bdi></strong><br />
          {/* the whole credit, as on the customer's page; what cannot be given back yet follows, and the rest is filled in */}
          {t('refund.credit')} <strong><Money centimes={o.creditCentimes} /></strong>
        </p>
        <Facts o={o} />
        <Row labelKey="compta:money.register.method" id={`${ids}-m`}>
          <select id={`${ids}-m`} className="o-field__input" aria-invalid={missing === 'method' || undefined} value={method}
            onChange={(e) => (setMethod(e.target.value as typeof method), setPlace(''))}>
            <option value="">{t('refund.choose')}</option>
            <option value="cash">{label('compta:money.method.cash')}</option>
            <option value="transfer">{label('compta:money.method.transfer')}</option>
          </select>
        </Row>
        {method === 'cash' && (o.cashRegisters.length === 0 ? <p className="o-dialog__text">{t('refund.noBox')}</p> : (
          <Row labelKey="compta:money.register.register" id={`${ids}-p`}>
            <select id={`${ids}-p`} className="o-field__input" aria-invalid={missing === 'box' || undefined} value={place} onChange={(e) => setPlace(e.target.value)}>
              <option value="">{label('compta:money.register.chooseRegister')}</option>
              {o.cashRegisters.map((b) => (
                <option key={b.id} value={b.id}>{b.balanceCentimes === null ? b.name : t('refund.boxWith', { name: b.name, amount: formatMoney(b.balanceCentimes) })}</option>
              ))}
            </select>
          </Row>
        ))}
        {method === 'transfer' && (o.bankAccounts.length === 0 ? <p className="o-dialog__text">{t('refund.noBank')}</p> : (
          <Row labelKey="compta:money.register.bankAccount" id={`${ids}-p`}>
            <select id={`${ids}-p`} className="o-field__input" aria-invalid={missing === 'bank' || undefined} value={place} onChange={(e) => setPlace(e.target.value)}>
              <option value="">{label('compta:money.register.chooseBankAccount')}</option>
              {o.bankAccounts.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
            </select>
          </Row>
        ))}
        <Row labelKey="compta:money.register.amount" id={`${ids}-a`}>
          <input id={`${ids}-a`} className="o-field__input" inputMode="decimal" autoComplete="off" aria-invalid={missing === 'amount' || missing === 'tooMuch' || undefined}
            value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Row>
        <Row labelKey="ventes:refund.date" id={`${ids}-d`}>
          <DateInput id={`${ids}-d`} value={on} onChange={setOn} invalid={missing === 'date'} required />
        </Row>
        {on !== null && o.since !== null && on < o.since && <p className="o-dialog__text">{t('refund.since', { date: formatDateValue(o.since) })}</p>}
        {method === 'cash' && cents !== null && cents >= CASH_ADVICE && <p className="o-money__warning">{t('refund.cashAdvice')}</p>}
        {missing && <p className="o-money__refusal" role="alert">{t(`refund.invalid.${missing}`, { amount: formatMoney(o.refundableCentimes) })}</p>}
        {w.busy && <p role="status">{label('compta:money.working')}</p>}
        <RefusalLine refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

/** Takes a refund back, with a reason: the money and the credit return on the day given. */
export function CancelRefundDialog({ refund, onClose }: { refund: CustomerRefundRow; onClose: () => void }) {
  const { t } = useTranslation('ventes');
  const label = useLabel();
  const client = useApiClient();
  const w = useMoneyWrite();
  const ids = useId();
  const [on, setOn] = useState<string | null>(todayIso());
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);
  const place = refund.cashRegisterName ?? refund.bankAccountLabel;
  const amount = formatMoney(refund.amountCentimes);

  function submit() {
    const why = reason.trim();
    setMissing(on === null || why === '');
    if (on === null || why === '') return;
    void w.run((clientEventId) => client.callOp(customerRefundsCancel, { clientEventId, refundId: refund.id, cancelledOn: on, reason: why }), onClose, 'ventes:refund.cancel.done');
  }

  return (
    <Dialog
      title={t('refund.cancel.title', { number: refund.number })}
      onClose={onClose}
      busy={w.busy}
      buttons={[
        { label: w.retryable ? label('compta:money.retry') : t('refund.cancel.confirm'), primary: true, disabled: w.blocked, onClick: submit },
        { label: t('refund.cancel.back'), onClick: onClose },
      ]}
    >
      <div className="o-money">
        <p className="o-dialog__text o-refunds__intro">{place === null ? t('refund.cancel.toUnknown', { amount }) : t('refund.cancel.to', { amount, place })}</p>
        <Row labelKey="ventes:refund.cancel.reason" id={`${ids}-r`}>
          <input id={`${ids}-r`} className="o-field__input" maxLength={300} placeholder={t('refund.cancel.example')} aria-invalid={(missing && reason.trim() === '') || undefined}
            value={reason} onChange={(e) => setReason(e.target.value)} />
        </Row>
        <Row labelKey="ventes:refund.cancel.date" id={`${ids}-d`}>
          <DateInput id={`${ids}-d`} value={on} onChange={setOn} invalid={missing && on === null} required />
        </Row>
        {missing && <p className="o-money__refusal" role="alert">{t('refund.cancel.missing')}</p>}
        {w.busy && <p role="status">{label('compta:money.working')}</p>}
        <RefusalLine refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

/** The refunds already made, newest first, each with « Annuler » for who may; nothing at all when there is none. */
export function RefundList({ customerId, creditNoteId, onCancel }: Source & { onCancel: (refund: CustomerRefundRow) => void }) {
  const { t } = useTranslation('ventes');
  const label = useLabel();
  const may = useMayRefund();
  const id = useId();
  const q = useOp(customerRefundsList, { customerId, ...(creditNoteId ? { creditNoteId } : {}), offset: 0, limit: SHOWN });
  if (q.isPending) return <Loading rows={1} />;
  if (q.error) return (
    <p role="alert" className="o-money__refusal">
      {t('refund.list.failed')} <button type="button" className="o-btn o-btn--secondary" onClick={() => void q.refetch()}>{t('refund.list.retry')}</button>
    </p>
  );
  if (q.data.length === 0) return null;
  return (
    <section className="o-refunds" aria-labelledby={id}>
      <h3 id={id} className="o-refunds__title">{t('refund.list.title')}</h3>
      <ul className="o-refunds__list">
        {q.data.map((r) => (
          <li key={r.id} className="o-refunds__row" data-cancelled={r.cancelledOn !== null || undefined}>
            <Money centimes={r.amountCentimes} />
            <span className="o-refunds__what">
              {[formatDateValue(r.refundedOn), label(`compta:money.method.${r.method}`), r.cashRegisterName ?? r.bankAccountLabel, r.number].filter((x) => x !== null).map((x) => <bdi key={x}>{x}</bdi>)}
            </span>
            {r.cancelledOn !== null
              ? <span className="o-refunds__cancelled">{t('refund.list.cancelled', { date: formatDateValue(r.cancelledOn), reason: r.cancelReason ?? '' })}</span>
              : may && <button type="button" className="o-btn o-btn--secondary" aria-label={t('refund.cancel.title', { number: r.number })} onClick={() => onCancel(r)}>{t('refund.cancel.action')}</button>}
          </li>
        ))}
      </ul>
      {q.data.length === SHOWN && <p className="o-dialog__text">{t('refund.list.last', { count: SHOWN })}</p>}
    </section>
  );
}

/** The customer's page, tab Comptabilité: the credit that can be given back and the refunds made. Nothing when neither exists. */
export function CustomerRefunds({ customerId }: { customerId: string }) {
  const { t } = useTranslation('ventes');
  const may = useMayRefund();
  const q = useOp(customerRefundsOptions, { customerId, creditNoteId: null });
  const [open, setOpen] = useState(false);
  const [cancelling, setCancelling] = useState<CustomerRefundRow | null>(null);
  const o = q.data;
  return (
    <>
      {q.isPending ? <Loading rows={1} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : o && (o.creditCentimes > 0 || o.owedCentimes > 0) && (
        <section className="o-refunds">
          <p className="o-refunds__credit">{t('refund.credit')} <strong><Money centimes={o.creditCentimes} /></strong></p>
          <Facts o={o} />
          {may && o.refundableCentimes > 0 && <button type="button" className="o-btn o-btn--secondary" onClick={() => setOpen(true)}>{t('refund.action')}</button>}
        </section>
      )}
      <RefundList customerId={customerId} creditNoteId={null} onCancel={setCancelling} />
      {open && <RefundDialog customerId={customerId} creditNoteId={null} onClose={() => setOpen(false)} />}
      {cancelling && <CancelRefundDialog refund={cancelling} onClose={() => setCancelling(null)} />}
    </>
  );
}
