// Marchés › Paiements (M-MP-50, spec 2026-11-19 "Payment clock"): the décomptes with a payment clock, most late
// first (public_payments.list): deposited on, service fait (typed or deemed day 31), due on, paid on, the server's
// days late and its interest estimate, or "Taux du trimestre manquant" when a quarter of the late days has no
// moratory rate yet. A private contract has no legal clock: its row shows no clock columns. The holdbacks (retenues
// withheld on the invoices, holdbacks.list) are listed apart. Every figure, date and day count is the server's.
import { contractsHoldbackRelease, holdbacksList, publicPaymentsList, type OpOutput } from '@erp/contract';
import { useMediaQuery } from '../../styles/useMediaQuery';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { showStubs } from '../../views/replica';
import { Dialog } from '../../views/dialog/Dialog';
import { dateText, parseDateText } from '../../views/form/parse';
import { InfoLabel } from '../../views/info/InfoHint';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { hasPaymentClock, interestCell, paymentState, type PaymentRow } from './contract-logic';
import { CONTENT_EVENT_MS, contentKey, withTenderEvent } from './events';
import { mk, mt, Refusal, Row, useWrite } from './ui';

const STATES = ['all', 'waiting', 'late', 'paid'] as const;
type State = (typeof STATES)[number];
const STATE_TONE = { paid: 'green', late: 'red', waiting: 'neutral' } as const;

function InterestCell({ r }: { r: PaymentRow }) {
  const label = useLabel();
  const c = interestCell(r);
  if (c.kind === 'amount') return <Money centimes={c.centimes} />;
  if (c.kind === 'missing')
    return (
      <span className="o-mp-chip" data-tone="orange" title={mt('pay.missingRateHint', { quarters: c.quarters.join(', ') })}>
        {label(mk('pay.missingRate'))}
      </span>
    );
  return null;
}

/** The payment clock rows of one contract (or all). Private rows keep their place without the clock cells. */
export function PaymentsTable({ contractId, state }: { contractId: string | null; state: State }) {
  const label = useLabel();
  const phone = useMediaQuery('(width < 48em)');
  const q = useOp(publicPaymentsList, { contractId, state, offset: 0, limit: 80 });
  if (q.isPending) return <Loading rows={3} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.rows.length === 0) return <Empty title={label(mk('pay.emptyTitle'))} help={label(mk('pay.emptyHelp'))} />;
  if (phone) return (
    <div className="o-list__scroll">
      {q.data.rows.map(r => {
        const st = paymentState(r);
        const clock = hasPaymentClock(r.clientKind);
        return (
          <article key={r.decompteId} className="o-mp-payment">
            <header>
              <Link to={`/a/marches/contrats/${r.contractId}`}>{r.contractNumber}</Link>
              {clock && <Money centimes={r.baseCentimes} />}
            </header>
            <p><span className="o-mp-chip" data-tone={STATE_TONE[st]}>{mt(`pay.states.${st}`)}</span></p>
            <p>{mt('pay.dueOn')} <bdi dir="ltr">{dateText(r.dueOn) || '—'}</bdi></p>
            <Link to={`/a/marches/decomptes/${r.decompteId}`}>{mt(clock ? 'decompte.noPublic' : 'decompte.noPrivate', { no: r.decompteNumber })}</Link>
            <details>
              <summary>{mt('paymentDetail')}</summary>
              {r.invoiceId && <p>{mt('pay.invoice')} <bdi>{r.invoiceNumber ?? mt('pay.draftInvoice')}</bdi></p>}
              {clock && <p>{mt('pay.filedOn')} <bdi dir="ltr">{dateText(r.filedOn) || '—'}</bdi></p>}
              {clock && <p>{mt('pay.serviceFaitOn')} <bdi dir="ltr">{dateText(r.serviceFaitOn) || '—'}</bdi></p>}
              <p>{mt('pay.paidOn')} <bdi dir="ltr">{dateText(r.paidOn) || '—'}</bdi></p>
              {clock && <p>{mt('pay.daysLate')} <bdi>{r.daysLate}</bdi></p>}
              {clock ? <div>{mt('pay.interest')} <InterestCell r={r} /></div> : mt('pay.private')}
            </details>
          </article>
        );
      })}
    </div>
  );
  return (
    <div className="o-list__scroll">
      <table className="o-list o-mp-pay" aria-label={label(mk('pay.title'))}>
        <thead>
          <tr>
            <th className="o-list__head" data-col="contract">{label(mk('pay.contract'))}</th>
            <th className="o-list__head">{label(mk('pay.decompte'))}</th>
            <th className="o-list__head">{label(mk('pay.invoice'))}</th>
            <th className="o-list__head o-mp-num" data-col="base">{label(mk('pay.base'))}</th>
            <th className="o-list__head" data-col="date">{label(mk('pay.filedOn'))}</th>
            <th className="o-list__head" data-col="date">{label(mk('pay.serviceFaitOn'))}</th>
            <th className="o-list__head" data-col="date">{label(mk('pay.dueOn'))}</th>
            <th className="o-list__head" data-col="date">{label(mk('pay.paidOn'))}</th>
            <th className="o-list__head o-mp-num" data-col="daysLate">{label(mk('pay.daysLate'))}</th>
            <th className="o-list__head o-mp-num" data-col="interest">{label(mk('pay.interest'))}</th>
            <th className="o-list__head">{label(mk('pay.state'))}</th>
          </tr>
        </thead>
        <tbody>
          {q.data.rows.map((r) => {
            const st = paymentState(r);
            const clock = hasPaymentClock(r.clientKind);
            return (
              <tr key={r.decompteId} className="o-list__row" data-state={st} data-private={!clock || undefined}>
                <td className="o-list__cell">
                  <Link to={`/a/marches/contrats/${r.contractId}`}>{r.contractNumber}</Link>
                </td>
                <td className="o-list__cell">
                  <Link to={`/a/marches/decomptes/${r.decompteId}`}>{mt(clock ? 'decompte.noPublic' : 'decompte.noPrivate', { no: r.decompteNumber })}</Link>
                </td>
                <td className="o-list__cell">{r.invoiceId ? r.invoiceNumber ?? label(mk('pay.draftInvoice')) : ''}</td>
                <td className="o-list__cell o-mp-num">{clock && <Money centimes={r.baseCentimes} />}</td>
                <td className="o-list__cell o-mp-date" dir="ltr">
                  {clock ? dateText(r.filedOn) : ''}
                </td>
                <td className="o-list__cell o-mp-date" dir="ltr">
                  {clock ? dateText(r.serviceFaitOn) : ''}
                </td>
                <td className="o-list__cell o-mp-date" dir="ltr">
                  {dateText(r.dueOn)}
                </td>
                <td className="o-list__cell o-mp-date" dir="ltr">
                  {dateText(r.paidOn)}
                </td>
                <td className="o-list__cell o-mp-num" data-tone={r.daysLate > 0 ? 'red' : undefined}>
                  {clock ? r.daysLate : ''}
                </td>
                <td className="o-list__cell o-mp-num">{clock ? <InterestCell r={r} /> : <span className="o-mp-muted">{label(mk('pay.private'))}</span>}</td>
                <td className="o-list__cell">
                  <span className="o-mp-chip" data-tone={STATE_TONE[st]}>
                    {label(mk(`pay.states.${st}`))}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

type Holdback = OpOutput<typeof holdbacksList>['rows'][number];

function isReleasable(h: Holdback): boolean {
  // holdbacks.list exposes the invoice's printed number once it is posted.
  return h.kind === 'retenue_garantie' && h.amountCentimes > 0 && h.invoiceNumber !== null && h.releasedOn === null;
}

function ReleaseHoldbackDialog({ holdback, available, onClose }: { holdback: Holdback; available: boolean; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [date, setDate] = useState('');
  const [invalid, setInvalid] = useState(false);
  const submit = () => {
    if (!available) return;
    const releasedOn = parseDateText(date);
    if (!releasedOn || releasedOn === 'invalid') {
      setInvalid(true);
      return;
    }
    const payload = { holdbackId: holdback.id, releasedOn };
    void w.run(() => withTenderEvent(
      contentKey(contractsHoldbackRelease.name, holdback.id, releasedOn),
      (clientEventId) => client.callOp(contractsHoldbackRelease, { clientEventId, ...payload }),
      CONTENT_EVENT_MS,
    ), onClose, mk('hb.releaseDone'));
  };
  const close = () => {
    if (!w.busy) onClose();
  };

  return (
    <Dialog
      title={label(mk('hb.releaseTitle'))}
      onClose={close}
      buttons={[
        { label: label(mk('hb.release')), primary: true, onClick: submit, disabled: !available || w.busy },
        { label: label('views:dialog.cancel'), onClick: close, disabled: w.busy },
      ]}
    >
      <p className="o-mp-dialog__text">
        {label(mk('hb.releaseAmount'))} <Money centimes={holdback.amountCentimes} />
      </p>
      <Row labelKey={mk('hb.releaseDate')}>
        {(id) => (
          <input id={id} className="o-field__input" dir="ltr" inputMode="numeric" placeholder={label(mk('dates.placeholder'))}
            aria-invalid={invalid || undefined} value={date} disabled={w.busy}
            onChange={(e) => { setDate(e.target.value); setInvalid(false); }} />
        )}
      </Row>
      {invalid && <p className="o-field__error" role="alert">{label(mk('dates.invalid'))}</p>}
      <Refusal error={w.error} keys={{
        already_decided: mk('hb.alreadyReleased'),
        invalid_transition: mk('hb.invoiceNotPosted'),
        invalid_date: mk('hb.invalidReleaseDate'),
        not_found: mk('hb.releaseNotFound'),
        period_locked: mk('hb.releasePeriodLocked'),
      }} />
    </Dialog>
  );
}

/** Retenues and penalties withheld on the décompte invoices (apart from the invoice aging). */
export function HoldbacksTable({ contractId }: { contractId: string | null }) {
  const label = useLabel();
  const canPost = usePermissions().has('contracts.post');
  const [selected, setSelected] = useState<Holdback | null>(null);
  const q = useOp(holdbacksList, { contractId, state: 'all', offset: 0, limit: 80 });
  if (q.isPending) return <Loading rows={2} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const current = selected && q.data.rows.find((h) => h.id === selected.id);
  const dialog = selected && (
    <ReleaseHoldbackDialog holdback={current ?? selected} available={canPost && !!current && isReleasable(current)}
      onClose={() => setSelected(null)} />
  );
  if (q.data.rows.length === 0) return <><Empty help={label(mk('hb.none'))} />{dialog}</>;
  return (
    <>
      <p className="o-mp-hint" role="note">{label(mk('dInvoice.holdbackWarning'))}</p>
      <p className="o-mp-hb-open">
        {label(mk('hb.open'))} <Money centimes={q.data.openCentimes} />
      </p>
      <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk('hb.title'))}>
        <table data-mobile-rows="holdback" className="o-mp-table" aria-label={label(mk('hb.title'))}>
          <thead>
            <tr>
              <th>{label(mk('pay.contract'))}</th>
              <th>{label(mk('pay.decompte'))}</th>
              <th>{label(mk('pay.invoice'))}</th>
              <th>{label(mk('hb.kind'))}</th>
              <th className="o-mp-num">{label(mk('hb.amount'))}</th>
              <th>{label(mk('hb.expected'))}</th>
              <th>{label(mk('hb.released'))}</th>
            </tr>
          </thead>
          <tbody>
            {q.data.rows.map((h) => (
              <tr key={h.id}>
                <td data-rank="1" data-caption={label(mk('pay.contract'))}>{h.contractNumber}</td>
                <td data-rank="4" data-caption={label(mk('pay.decompte'))}>
                  <Link to={`/a/marches/decomptes/${h.decompteId}`}>{h.decompteNumber}</Link>
                </td>
                <td data-rank="5" data-caption={label(mk('pay.invoice'))}>{h.invoiceNumber ?? label(mk('pay.draftInvoice'))}</td>
                <td data-rank="3" data-caption={label(mk('hb.kind'))}>{mt(`adjustment.${h.kind}`)}</td>
                <td data-rank="2" data-caption={label(mk('hb.amount'))} className="o-mp-num">
                  <Money centimes={h.amountCentimes} />
                </td>
                <td data-rank="6" data-caption={label(mk('hb.expected'))} dir="ltr">{h.expectedReleaseOn ? dateText(h.expectedReleaseOn) : label(mk('hb.atDefinitive'))}</td>
                <td data-rank="7" data-caption={label(mk('hb.released'))}>
                  {canPost && isReleasable(h) ? (
                    <button type="button" className="o-btn o-btn--secondary" onClick={() => setSelected(h)}>
                      {label(mk('hb.release'))}
                    </button>
                  ) : <span dir="ltr">{dateText(h.releasedOn)}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {dialog}
    </>
  );
}

/** M-MP-50 Paiements: the clock list with its state filter, then the holdbacks. ?contract=<id> (the Dossier's link) narrows both. */
export function PaiementsPage() {
  const label = useLabel();
  const a = useAction();
  const [params] = useSearchParams();
  const contractId = params.get('contract');
  const title = label(a.action.titleKey);
  const [state, setState] = useState<State>('all');
  return (
    <div className="o-list-view o-mp-page" data-bureau={showStubs() ? undefined : 'page'}>
      <ControlPanel
        start={<Breadcrumbs crumbs={[{ label: title }]} />}
        end={
          <label className="o-mp-within">
            <span>{label(mk('pay.show'))}</span>
            <select className="o-field__input" value={state} onChange={(e) => setState(e.target.value as State)}>
              {STATES.map((s) => (
                <option key={s} value={s}>
                  {label(mk(`pay.filter.${s}`))}
                </option>
              ))}
            </select>
          </label>
        }
      />
      <div className="o-content">
        <p className="o-mp-muted o-mp-pay__help">
          <InfoLabel text={label(mk('pay.helpLabel'))} info={label(mk('pay.help'))} />
        </p>
        <PaymentsTable contractId={contractId} state={state} />
        <h2 className="o-mp-h3">{label(mk('hb.title'))}</h2>
        <HoldbacksTable contractId={contractId} />
      </div>
    </div>
  );
}
