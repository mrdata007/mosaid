// W4-4 Paiements occasionnels (Paie): a person who is NOT staff, paid once for a service; the IR is withheld at the flat
// legal rate on the gross (CGI art. 58-II-C / 73-II-G-1°, the dated row payroll.occasional_withholding) and posted as
// owed to the DGI. Phone width first, French and Arabic.
//   /a/paie/occasionnels?y=2026          the year's payments, the legal rate, the yearly list per payee (CSV / PDF)
//   ...&p=<paymentId>                    one payment: amounts, payee, voucher (PDF), confirm (PIN) / discard / reverse
// Every figure is the server's (the preview before "Préparer" uses the same golden rule and says so). Pay data never
// goes to the assistant (assistant/page-context.ts drops /a/paie/*); the PDF / CSV are streamed, never stored.
import {
  meCompany,
  payrollOccasionalConfirm,
  payrollOccasionalCreate,
  payrollOccasionalDiscard,
  payrollOccasionalGet,
  payrollOccasionalList,
  payrollOccasionalPayeeSave,
  payrollOccasionalPayeesList,
  payrollOccasionalRate,
  payrollOccasionalReverse,
  payrollOccasionalYear,
  payrollPaymentSources,
  type OpOutput,
} from '@erp/contract';
import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ApiFailure, failureFromAnswer } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { apiBase } from '../../api/transport';
import { currentLanguage } from '../../i18n';
import { Money } from '../../i18n/Money';
import { DateInput } from '../../views/form/DateInput';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel, NewLabel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { dateText, parseMoney } from '../../views/form/parse';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { InfoHint } from '../../views/info/InfoHint';
import { useEventFor, useWrite } from './fill';
import { casablancaToday, cinOf, fileNameOf, occasionalRateKey, occRefusalOf, previewOf, rateDayOf, ratePercent, yearOf, type OccRefusal } from './occasional-logic';
import { Shape, type Status } from '../../mosaid/Shape';
import { AmountRow, BigMoney, Chip } from './ui';
import './paie.css';
import './occasionnels.css';

type Row = OpOutput<typeof payrollOccasionalList>[number];
type Method = Row['method'];

const LOOK: Record<Row['status'], { tone: string; s: Status }> = {
  brouillon: { tone: 'primary', s: 'draft' },
  valide: { tone: 'success', s: 'ok' },
  annule: { tone: 'danger', s: 'danger' },
};

function StatusBadge({ status }: { status: Row['status'] }) {
  const { t } = useTranslation('paie');
  return (
    <span className="o-badge o-pa-badge" data-tone={LOOK[status].tone} data-status={status}>
      <Shape s={LOOK[status].s} />
      {t(`occ.status.${status}`)}
    </span>
  );
}

function OccRefusalLine({ code }: { code: OccRefusal | null }) {
  const { t } = useTranslation('paie');
  if (!code) return null;
  return (
    <p className="o-pa-note" data-tone="danger" role="alert">
      {t(`occ.errors.${code}`)}
    </p>
  );
}

/** The write helper of Paie, its refusal said with this screen's words. */
function useOccWrite() {
  const w = useWrite();
  const [code, setCode] = useState<OccRefusal | null>(null);
  async function run(write: () => Promise<unknown>, done: string | null, onDone: () => void) {
    setCode(null);
    await w.run(async () => {
      try {
        return await write();
      } catch (e) {
        setCode(occRefusalOf(e));
        throw e;
      }
    }, done, onDone);
  }
  return { busy: w.busy, refusal: code, run };
}

/** Downloads a voucher or the yearly list (POST, the server streams the file; nothing is stored). */
async function download(kind: 'voucher' | 'year', body: object): Promise<void> {
  const res = await fetch(`${apiBase()}/v1/payroll/occasional/${kind}`, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'X-Mosaid-Web': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw failureFromAnswer(res.status, await res.json().catch(() => null));
  const name = fileNameOf(res.headers.get('Content-Disposition'));
  if (!name) throw new ApiFailure(res.status, 'bad_answer');
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}

function DownloadButton({ label, kind, body }: { label: string; kind: 'voucher' | 'year'; body: object }) {
  const { t } = useTranslation('paie');
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState<OccRefusal | null>(null);
  async function go() {
    if (busy) return;
    setBusy(true);
    setCode(null);
    try {
      await download(kind, { ...body, lang: currentLanguage() });
    } catch (e) {
      setCode(occRefusalOf(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button type="button" className="o-btn o-btn--secondary" disabled={busy} aria-busy={busy || undefined} onClick={() => void go()}>
        {busy ? t('occ.downloading') : label}
      </button>
      <OccRefusalLine code={code} />
    </>
  );
}

/** `help` stays written (a refusal); `info`, a pure explanation, opens from the "i" (2026-12-17). */
function Field({ id, label, help, info, children }: { id: string; label: string; help?: string; info?: string; children: ReactNode }) {
  const name = (
    <label className="o-field__label" htmlFor={id}>
      {label}
    </label>
  );
  return (
    <div className="o-field o-pa-field">
      {info ? (
        <div className="o-field__head">
          {name}
          <InfoHint label={label}>{info}</InfoHint>
        </div>
      ) : (
        name
      )}
      <div className="o-field__value">{children}</div>
      {help && <p className="o-pa-help">{help}</p>}
    </div>
  );
}

// ---- new payment -------------------------------------------------------------------------------------------------

function NewPaymentDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { t } = useTranslation('paie');
  const id = useId();
  const client = useApiClient();
  const payeeEvent = useEventFor();
  const createEvent = useEventFor();
  const write = useOccWrite();
  const payees = useOp(payrollOccasionalPayeesList, {});
  const sources = useOp(payrollPaymentSources, {}, { retry: false });
  const banks = sources.data?.bankAccounts ?? [];
  const showBankPicker = banks.length > 1;
  const defaultBankId = sources.data?.defaultBankAccountId ?? '';
  const [payeeId, setPayeeId] = useState('');
  const [name, setName] = useState('');
  const [cin, setCin] = useState('');
  const [address, setAddress] = useState('');
  const [paidOn, setPaidOn] = useState(() => casablancaToday());
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [bankAccountId, setBankAccountId] = useState('');
  const method: Method = 'virement';
  const [tried, setTried] = useState(false);
  const chosenBank = bankAccountId || defaultBankId;
  const isNew = payeeId === 'new' || (payees.data !== undefined && payees.data.length === 0);
  const gross = parseMoney(amount);
  const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(paidOn);
  const rate = useOp(payrollOccasionalRate, { on: dateOk ? paidOn : '2000-01-01' }, { enabled: dateOk, retry: false });
  const preview = previewOf(gross, rate.data?.rateBp ?? null);
  const cinValue = cinOf(cin);
  const bad = {
    payee: !isNew && !payeeId,
    name: isNew && name.trim() === '',
    cin: isNew && cinValue === null,
    address: isNew && address.trim() === '',
    amount: preview === null && (gross === null || gross < 1 || gross > 100_000_000),
    description: description.trim() === '',
    date: !dateOk,
    bankAccount: showBankPicker && !chosenBank,
  };
  const invalid = Object.values(bad).some(Boolean);

  function save() {
    setTried(true);
    if (invalid || gross === null) return;
    void write.run(async () => {
      let who = payeeId;
      if (isNew) {
        const body = { payeeId: null, fullName: name.trim(), cin: cinValue!, address: address.trim() };
        who = (await client.callOp(payrollOccasionalPayeeSave, { ...body, clientEventId: payeeEvent(body) })).id;
      }
      const body = {
        payeeId: who,
        paidOn,
        grossCentimes: gross,
        description: description.trim(),
        method,
        ...(showBankPicker && chosenBank ? { bankAccountId: chosenBank } : {}),
      };
      const created = await client.callOp(payrollOccasionalCreate, { ...body, clientEventId: createEvent(body) });
      onCreated(created.id);
    }, t('occ.saved'), () => undefined);
  }

  return (
    <Dialog
      title={t('occ.new')}
      onClose={onClose}
      buttons={[
        { label: t('occ.close'), onClick: onClose },
        { label: t('occ.save'), onClick: save, primary: true, disabled: write.busy },
      ]}
    >
      <div className="o-pa-occ-form">
        {payees.isPending ? (
          <Loading rows={1} />
        ) : payees.isError ? (
          <ErrorState error={payees.error} message={t(`occ.errors.${occRefusalOf(payees.error)}`)} onRetry={() => void payees.refetch()} />
        ) : (
          payees.data.length > 0 && (
            <Field id={`${id}-payee`} label={t('occ.payee')}>
              <select id={`${id}-payee`} className="o-field__input" aria-invalid={(tried && bad.payee) || undefined} value={payeeId} onChange={(e) => setPayeeId(e.target.value)}>
                <option value="">{t('occ.choosePayee')}</option>
                {payees.data.map((p) => (
                  <option key={p.id} value={p.id}>
                    {t('occ.payeeOption', { name: p.fullName, cin: p.cin })}
                  </option>
                ))}
                <option value="new">{t('occ.newPayee')}</option>
              </select>
            </Field>
          )
        )}
        {isNew && (
          <fieldset className="o-pa-fieldset">
            <legend className="o-pa-fieldset__title">{t('occ.newPayee')}</legend>
            <Field id={`${id}-name`} label={t('occ.fullName')}>
              <input id={`${id}-name`} className="o-field__input" autoComplete="off" aria-invalid={(tried && bad.name) || undefined} value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field id={`${id}-cin`} label={t('occ.cin')} info={t('occ.cinHelp')}>
              <input id={`${id}-cin`} className="o-field__input" dir="ltr" autoComplete="off" aria-invalid={(tried && bad.cin) || undefined} value={cin} onChange={(e) => setCin(e.target.value)} />
            </Field>
            <Field id={`${id}-address`} label={t('occ.address')}>
              <input id={`${id}-address`} className="o-field__input" autoComplete="off" aria-invalid={(tried && bad.address) || undefined} value={address} onChange={(e) => setAddress(e.target.value)} />
            </Field>
          </fieldset>
        )}
        <Field id={`${id}-date`} label={t('occ.paidOn')}>
          <DateInput id={`${id}-date`} invalid={Boolean(tried && bad.date)} value={paidOn || null} onChange={(v) => setPaidOn(v ?? '')} formatHint />
        </Field>
        <Field id={`${id}-desc`} label={t('occ.description')}>
          <input id={`${id}-desc`} className="o-field__input" autoComplete="off" aria-invalid={(tried && bad.description) || undefined} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field id={`${id}-amount`} label={t('occ.amount')} help={tried && bad.amount ? t('occ.amountBad') : undefined}>
          <input id={`${id}-amount`} className="o-field__input o-pa-num-input" dir="ltr" inputMode="decimal" autoComplete="off" aria-invalid={(tried && bad.amount) || undefined} value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <fieldset className="o-pa-fieldset">
          <legend className="o-pa-fieldset__title">{t('occ.methodLabel')}</legend>
          {/* Virement only for now (Fable W4-4 review): a cheque must go through the cheque register first. */}
          <p className="o-pa-occ-method">{t('occ.method.virement')}</p>
          <p className="o-pa-help">{t('occ.cashNote')}</p>
          {showBankPicker && (
            <Field id={`${id}-bank`} label={t('occ.bankAccount')}>
              <select
                id={`${id}-bank`}
                className="o-field__input"
                aria-invalid={(tried && bad.bankAccount) || undefined}
                value={chosenBank}
                onChange={(e) => setBankAccountId(e.target.value)}
              >
                {!defaultBankId && <option value="">{t('occ.chooseBankAccount')}</option>}
                {banks.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.ribLast4 ? `${b.label} (···· ${b.ribLast4})` : b.label}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </fieldset>
        <div className="o-pa-occ-preview" aria-live="polite">
          {rate.isError ? (
            <OccRefusalLine code={occRefusalOf(rate.error)} />
          ) : (
            rate.data &&
            preview && (
              <>
                <AmountRow label={t('occ.gross')} centimes={gross!} />
                <AmountRow label={t('occ.withholding', { rate: ratePercent(rate.data.rateBp) })} centimes={preview.withholdingCentimes} />
                <AmountRow label={t('occ.net')} centimes={preview.netCentimes} strong />
                <p className="o-pa-help">{t('occ.previewNote')}</p>
              </>
            )
          )}
        </div>
        <OccRefusalLine code={write.refusal} />
      </div>
    </Dialog>
  );
}

// ---- one payment ---------------------------------------------------------------------------------------------------

// Both actions retain history. A discarded draft was never confirmed or numbered.
const discardedDraft = (p: Row) => p.status === 'annule' && p.number === null && p.confirmedAt === null;
function netLabel(p: Row) {
  if (p.status === 'annule') return discardedDraft(p) ? 'occ.netDiscarded' : 'occ.netCancelled';
  return p.status === 'valide' ? 'occ.netPaid' : 'occ.net';
}

function PaymentView({ id, listTo }: { id: string; listTo: string }) {
  const { t } = useTranslation('paie');
  const navigate = useNavigate();
  const a = useAction();
  const label = useLabel();
  const granted = usePermissions();
  const company = useOp(meCompany, {});
  const client = useApiClient();
  const eventFor = useEventFor();
  const write = useOccWrite();
  const q = useOp(payrollOccasionalGet, { paymentId: id });
  const [dialog, setDialog] = useState<'confirm' | 'discard' | 'reverse' | null>(null);
  const [reason, setReason] = useState('');
  const crumbs = [{ label: label(a.action.titleKey), to: listTo }, { label: q.data?.number ?? t('occ.detail') }];

  let body: ReactNode;
  if (q.isPending) body = <Loading rows={4} />;
  else if (q.isError) body = <ErrorState error={q.error} message={t(`occ.errors.${occRefusalOf(q.error)}`)} onRetry={() => void q.refetch()} />;
  else {
    const p = q.data;
    const go = (op: 'confirm' | 'discard' | 'reverse') => {
      const close = () => setDialog(null);
      if (op === 'confirm') {
        const b = { paymentId: p.id };
        void write.run(() => client.callOp(payrollOccasionalConfirm, { ...b, clientEventId: eventFor(b) }), t('occ.confirmed'), close);
      } else if (op === 'discard') {
        const b = { paymentId: p.id };
        void write.run(() => client.callOp(payrollOccasionalDiscard, { ...b, clientEventId: eventFor(b) }), t('occ.discarded'), () => {
          close();
          navigate(listTo, { replace: true });
        });
      } else {
        const b = { paymentId: p.id, reason: reason.trim() };
        void write.run(() => client.callOp(payrollOccasionalReverse, { ...b, clientEventId: eventFor(b) }), t('occ.reversed'), close);
      }
    };
    body = (
      <div className="o-pa-occ-detail">
        <div className="o-pa-occ-head">
          <StatusBadge status={p.status} />
          {p.number && <span className="o-pa-occ-number" dir="ltr">{p.number}</span>}
          <span className="o-pa-occ-date" dir="ltr">{dateText(p.paidOn)}</span>
        </div>
        {p.status === 'brouillon' && <p className="o-pa-help">{t('occ.draftNote')}</p>}
        <BigMoney centimes={p.netCentimes} label={t(netLabel(p))} />
        <section className="o-pa-card" aria-label={t('occ.amounts')}>
          <AmountRow label={t('occ.gross')} centimes={p.grossCentimes} />
          <AmountRow label={t('occ.withholding', { rate: ratePercent(p.rateBp) })} centimes={p.withholdingCentimes} />
          <AmountRow label={t(netLabel(p))} centimes={p.netCentimes} strong />
        </section>
        <section className="o-pa-card" aria-label={t('occ.payee')}>
          <dl className="o-pa-occ-facts">
            <dt>{t('occ.fullName')}</dt>
            <dd dir="auto">{p.payee.fullName}</dd>
            <dt>{t('occ.cin')}</dt>
            <dd dir="ltr">{p.payee.cin}</dd>
            <dt>{t('occ.address')}</dt>
            <dd dir="auto">{p.payee.address}</dd>
            {p.payee.ribLast4 && (
              <>
                <dt>{t('occ.rib')}</dt>
                <dd dir="ltr">{t('occ.ribEnding', { last4: p.payee.ribLast4 })}</dd>
              </>
            )}
            <dt>{t('occ.description')}</dt>
            <dd dir="auto">{p.description}</dd>
            <dt>{t('occ.methodLabel')}</dt>
            <dd>{t(`occ.method.${p.method}`)}</dd>
            {p.cancelReason && (
              <>
                <dt>{t('occ.reason')}</dt>
                <dd dir="auto">{p.cancelReason}</dd>
              </>
            )}
          </dl>
        </section>
        <div className="o-pa-occ-actions">
          {p.status === 'brouillon' && granted.has('payroll.pay') && (
            <button type="button" className="o-btn o-btn--primary" onClick={() => setDialog('confirm')}>
              {t('occ.confirm')}
            </button>
          )}
          {p.status === 'brouillon' && granted.has('payroll.prepare') && (
            <button type="button" className="o-btn o-btn--secondary" onClick={() => setDialog('discard')}>
              {t('occ.discard')}
            </button>
          )}
          {p.status === 'valide' && company.data?.isOwner && (
            <button type="button" className="o-btn o-btn--secondary" onClick={() => setDialog('reverse')}>
              {t('occ.reverse')}
            </button>
          )}
          {p.status !== 'annule' || p.number ? <DownloadButton label={t('occ.voucher')} kind="voucher" body={{ paymentId: p.id }} /> : null}
        </div>
        {dialog === 'confirm' && (
          <Dialog title={t('occ.confirm')} onClose={() => setDialog(null)} buttons={[
            { label: t('occ.close'), onClick: () => setDialog(null) },
            { label: t('occ.confirm'), onClick: () => go('confirm'), primary: true, disabled: write.busy },
          ]}>
            <p>{t('occ.confirmHelp')}</p>
            <OccRefusalLine code={write.refusal} />
          </Dialog>
        )}
        {dialog === 'discard' && (
          <Dialog title={t('occ.discard')} onClose={() => setDialog(null)} buttons={[
            { label: t('occ.close'), onClick: () => setDialog(null) },
            { label: t('occ.discard'), onClick: () => go('discard'), destructive: true, disabled: write.busy },
          ]}>
            <p>{t('occ.discardHelp')}</p>
            <OccRefusalLine code={write.refusal} />
          </Dialog>
        )}
        {dialog === 'reverse' && (
          <Dialog title={t('occ.reverse')} onClose={() => setDialog(null)} buttons={[
            { label: t('occ.close'), onClick: () => setDialog(null) },
            { label: t('occ.reverse'), onClick: () => go('reverse'), destructive: true, disabled: write.busy || reason.trim() === '' },
          ]}>
            <p>{t('occ.reverseHelp')}</p>
            <Field id={`occ-reason-${p.id}`} label={t('occ.reason')}>
              <textarea id={`occ-reason-${p.id}`} className="o-field__input" rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
            <OccRefusalLine code={write.refusal} />
          </Dialog>
        )}
      </div>
    );
  }

  return (
    <div className="o-list-view o-pa o-pa-occ" data-bureau="payroll">
      <ControlPanel start={<Breadcrumbs crumbs={crumbs} />} />
      <div className="o-content">
        <Link className="o-pa-back" to={listTo}>
          {t('occ.back')}
        </Link>
        {body}
      </div>
    </div>
  );
}

// ---- the year ------------------------------------------------------------------------------------------------------

function PaymentCard({ row, to }: { row: Row; to: string }) {
  const { t } = useTranslation('paie');
  const day = dateText(row.paidOn);
  return (
    <li>
      <Link className="o-pa-run o-pa-occ-card" to={to} data-status={row.status}>
        <span className="o-pa-run__head">
          <span className="o-pa-run__month" dir="auto">{row.payeeName}</span>
          <StatusBadge status={row.status} />
        </span>
        <span className="o-pa-run__people" dir="ltr">
          {row.number ? t('occ.cardLine', { date: day, number: row.number }) : day}
        </span>
        <span className="o-pa-run__figures">
          <span className="o-pa-run__fig">
            <span className="o-pa-run__fig-label">{t('occ.gross')}</span>
            <span className="o-pa-run__fig-main">
              <Money centimes={row.grossCentimes} wrapCurrency />
            </span>
          </span>
          <span className="o-pa-run__fig">
            <span className="o-pa-run__fig-label">{t('occ.withholdingShort')}</span>
            <span className="o-pa-run__fig-main">
              <Money centimes={row.withholdingCentimes} wrapCurrency />
            </span>
          </span>
          <span className="o-pa-run__fig">
            <span className="o-pa-run__fig-label">{t(netLabel(row))}</span>
            <span className="o-pa-run__fig-main">
              <Money centimes={row.netCentimes} wrapCurrency />
            </span>
          </span>
        </span>
      </Link>
    </li>
  );
}

function YearSummary({ year }: { year: number }) {
  const { t } = useTranslation('paie');
  const q = useOp(payrollOccasionalYear, { year });
  let body: ReactNode;
  if (q.isPending) body = <Loading rows={2} />;
  else if (q.isError) body = <ErrorState error={q.error} message={t(`occ.errors.${occRefusalOf(q.error)}`)} onRetry={() => void q.refetch()} />;
  else if (q.data.rows.length === 0) body = <p className="o-pa-help">{t('occ.yearEmpty')}</p>;
  else
    body = (
      <ul className="o-pa-occ-year" aria-label={t('occ.yearList')}>
        {q.data.rows.map((r) => (
          <li key={r.payeeId} className="o-pa-occ-year__row">
            <span className="o-pa-occ-year__who">
              {t('occ.payeeOption', { name: r.fullName, cin: r.cin })}
            </span>
            <span className="o-pa-help">{t('occ.paymentsCount', { n: r.payments })}</span>
            <AmountRow label={t('occ.gross')} centimes={r.grossCentimes} />
            <AmountRow label={t('occ.withholdingShort')} centimes={r.withholdingCentimes} />
          </li>
        ))}
      </ul>
    );
  return (
    <section className="o-pa-card o-pa-occ-yearbox" aria-labelledby="occ-year-title">
      <h2 id="occ-year-title" className="o-pa-occ-h2">
        {t('occ.yearList')}
      </h2>
      <p className="o-pa-help">{t('occ.yearListHelp')}</p>
      {body}
      {q.data && q.data.rows.length > 0 && (
        <div className="o-pa-occ-actions">
          <DownloadButton label={t('occ.csv')} kind="year" body={{ year, format: 'csv' }} />
          <DownloadButton label={t('occ.pdf')} kind="year" body={{ year, format: 'pdf' }} />
        </div>
      )}
    </section>
  );
}

function YearList() {
  const { t } = useTranslation('paie');
  const a = useAction();
  const label = useLabel();
  const granted = usePermissions();
  const [params, setParams] = useSearchParams();
  const year = yearOf(params.get('y'));
  const q = useOp(payrollOccasionalList, { year });
  const visible = (q.data ?? []).filter((p) => !discardedDraft(p));
  const rate = useOp(payrollOccasionalRate, { on: rateDayOf(year) }, { retry: false });
  const [creating, setCreating] = useState(false);
  const canPrepare = granted.has('payroll.prepare');
  const base = `/a/${a.app.id}/${a.actionId}`;
  const to = (extra: Record<string, string>) => `${base}?${new URLSearchParams({ y: String(year), ...extra }).toString()}`;
  const setYear = (y: number) => setParams({ y: String(y) });

  let rateLine: ReactNode = null;
  if (rate.isError) {
    const code = occRefusalOf(rate.error);
    rateLine = (
      <p className="o-pa-note" data-tone="warning" role="status">
        {code === 'parameter_missing' ? t('occ.rateMissing', { year }) : t(`occ.errors.${code}`)}
      </p>
    );
  } else if (rate.data) {
    rateLine = (
      <p className="o-pa-occ-rate">
        {t(occasionalRateKey(year), { year, rate: ratePercent(rate.data.rateBp) })}
        {!rate.data.verified && <Chip tone="warning">{t('occ.rateUnsigned')}</Chip>}
        {rate.data.verified && <span className="o-pa-help">{t('occ.rateNotice')}</span>}
      </p>
    );
  }

  let body: ReactNode;
  if (q.isPending) body = <Loading rows={3} />;
  else if (q.isError) body = <ErrorState error={q.error} message={t(`occ.errors.${occRefusalOf(q.error)}`)} onRetry={() => void q.refetch()} />;
  else if (visible.length === 0) body = <Empty title={t('occ.empty')} help={t(canPrepare ? 'occ.emptyHelp' : 'occ.emptyHelpView')} action={canPrepare ? { label: t('occ.new'), onClick: () => setCreating(true) } : undefined} />;
  else
    body = (
      <ul className="o-pa-runs" aria-label={t('occ.listLabel')}>
        {visible.map((r) => (
          <PaymentCard key={r.id} row={r} to={to({ p: r.id })} />
        ))}
      </ul>
    );

  return (
    <div className="o-list-view o-pa o-pa-occ" data-bureau="payroll">
      <ControlPanel
        start={<Breadcrumbs crumbs={[{ label: label(a.action.titleKey) }]} />}
        create={
          canPrepare && (
            <button type="button" className="o-btn o-btn--primary" onClick={() => setCreating(true)}>
              <NewLabel>{t('occ.new')}</NewLabel>
            </button>
          )
        }
      />
      <div className="o-content">
        <p className="o-pa-help o-pa-intro">
          {t('occ.intro')}
          <InfoHint label={label(a.action.titleKey)}>{t('occ.introInfo')}</InfoHint>
        </p>
        <details className="o-pa-help"><summary>{t('occWho')}</summary><p>{t('occExceptions')}</p></details>
        <nav className="o-pa-occ-years" aria-label={t('occ.year')}>
          <button type="button" className="o-btn o-btn--secondary" aria-label={t('occ.yearPrev')} disabled={year <= 2000} onClick={() => setYear(year - 1)}>
            <span aria-hidden="true">{t('occ.prevSign')}</span>
          </button>
          <span className="o-pa-occ-years__now" aria-current="date">
            {year}
          </span>
          <button type="button" className="o-btn o-btn--secondary" aria-label={t('occ.yearNext')} disabled={year >= 2100} onClick={() => setYear(year + 1)}>
            <span aria-hidden="true">{t('occ.nextSign')}</span>
          </button>
        </nav>
        {rateLine}
        {body}
        {visible.length > 0 && <YearSummary year={year} />}
      </div>
      {creating && (
        <NewPaymentDialog
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            setParams({ y: String(year), p: id });
          }}
        />
      )}
    </div>
  );
}

export function OccasionalPage() {
  const [params] = useSearchParams();
  const a = useAction();
  const id = params.get('p');
  const listTo = `/a/${a.app.id}/${a.actionId}?${new URLSearchParams({ y: String(yearOf(params.get('y'))) }).toString()}`;
  return id ? <PaymentView key={id} id={id} listTo={listTo} /> : <YearList />;
}
