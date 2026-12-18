import {
  ledgerActivate, ledgerActivateCheck, ledgerChecks, ledgerPeriodLock, ledgerPeriods, ledgerPeriodUnlock,
  ledgerResume, ledgerSettings, type OpOutput,
} from '@erp/contract';
import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useOp, useOpMutation } from '../../../api/query';
import { i18n } from '../../../i18n';
import { formatBigIntMoney } from '../../../i18n/format';
import { frDay, usePlan } from '../../../plan/context';
import { Breadcrumbs, useAction } from '../../../shell/ActionPage';
import { useLabel, usePermissions } from '../../../shell/context';
import { ControlPanel } from '../../../views/ControlPanel';
import { DateInput } from '../../../views/form/DateInput';
import { ErrorState, Loading } from '../../../views/states/states';
import { InfoHint } from '../../../views/info/InfoHint';
import { useOpenable } from '../../links';
import { todayIso } from '../money';
import { closeKey as k, messageKey, useLedgerCommand } from './commands';
import { base, reportUrl } from './model';
import { calendar, monthAction, monthInput, type MonthRights, type Period, type TimeSlot } from './periods';
import './ledger.css';
import './month-end.css';

type Settings = OpOutput<typeof ledgerSettings>;
type Check = { code: string; label: string; diffCentimes: string; blocking: boolean };
const divider = ' · ';
const counts = new Set(['unbalanced_entries', 'purchase_vat_docs', 'events_posted', 'number_gaps', 'unnumbered_locked', 'vat_returns_entry']);

function Failure({ error }: { error: unknown }) {
  const label = useLabel();
  if (!error) return null;
  const message = messageKey(error);
  return message ? <p role="alert" className="o-pf-legal">{label(message)}</p> : <ErrorState error={error} />;
}

function Checks({ rows }: { rows: Check[] }) {
  const label = useLabel();
  return (
    <details open={rows.some((r) => BigInt(r.diffCentimes) !== 0n)}>
      <summary>{label(k('checks'))}{divider}{rows.length}</summary>
      <ul>
        {rows.map((r) => {
          const [code, suffix] = r.code.split(':');
          const name = i18n.t(`close.check.${code}` as 'close.check.balanced', { ns: 'compta', defaultValue: r.label });
          const value = BigInt(r.diffCentimes);
          return (
            <li key={r.code} data-matched={value === 0n}>
              <bdi>{name}{suffix && /^\d+$/.test(suffix) ? divider + suffix : ''}</bdi>{divider}
              {value === 0n ? label(k('matched')) : <>
                {label(k(r.blocking ? 'blocking' : 'advisory'))}{divider}
                <bdi dir="ltr">{counts.has(code!) ? value.toString() : formatBigIntMoney(value)}</bdi>
              </>}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

function Activation({ paused, allowed }: { paused: boolean; allowed: boolean }) {
  const label = useLabel();
  const [start, setStart] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [vat, setVat] = useState('');
  const preview = useOpMutation(ledgerActivateCheck);
  const cmd = useLedgerCommand();
  const busy = preview.isPending || cmd.busy;
  const valid = start && start === draft && start >= '2000-01-01' && start <= todayIso() && start.endsWith('-01') && vat;
  const recoversVat = vat === 'yes';
  const check = preview.data;
  if (!allowed) return <p className="o-pf-legal">{label(k(paused ? 'pausedOwner' : 'activateOwner'))}</p>;
  if (paused) return (
    <>
      <p>{label(k('paused'))}</p>
      <button className="o-btn o-btn--primary" disabled={busy}
        onClick={() => void cmd.run('resume', k('activated'), (clientEventId) => cmd.client.callOp(ledgerResume, { clientEventId }), true)}>
        {label(k('resume'))}
      </button>
      <Failure error={cmd.error} />
    </>
  );
  return (
    <>
      <div className="o-pf-bar">
        <div className="o-field">
          <label htmlFor="ledger-start">{label(k('start'))}</label>
          <DateInput id="ledger-start" value={start} onChange={setStart} required disabled={busy}
            onDraftChange={(v) => { setDraft(v); preview.reset(); cmd.clearError(); }} />
        </div>
        <label className="o-field">{label(k('vat'))}
          <select className="o-field__input" value={vat} disabled={busy}
            onChange={(e) => { setVat(e.target.value); preview.reset(); cmd.clearError(); }}>
            <option value="">{label(k('choose'))}</option>
            <option value="yes">{label(k('yes'))}</option>
            <option value="no">{label(k('no'))}</option>
          </select>
        </label>
      </div>
      <p className="o-pf-legal">{label(k('explain'))}</p>
      <div>
        <button className="o-btn o-btn--secondary" disabled={busy || !valid}
          onClick={() => start && preview.mutate({ booksStart: start, recoversVat })}>{label(k('preview'))}</button>
      </div>
      {draft && (!draft.endsWith('-01') || draft > todayIso() || draft < '2000-01-01') && <p role="alert">{label(k('invalid_date'))}</p>}
      {preview.isPending && <Loading />}
      <Failure error={preview.error ?? cmd.error} />
      {check && valid && check.dryRun && check.booksStart === start && (
        <>
          <p>{label(k('opening'))}{divider}{check.carryInEntries}{divider}{label(k('replay'))}{divider}{check.eventsReplayed}</p>
          {check.carryInTotals.length > 0 && <ul>{check.carryInTotals.map((a) => (
            <li key={a.account}>
              <bdi>{a.account}{divider}{a.name}</bdi>{divider}
              {label('compta:books.debit')}{divider}<bdi dir="ltr">{formatBigIntMoney(BigInt(a.debit))}</bdi>{divider}
              {label('compta:books.credit')}{divider}<bdi dir="ltr">{formatBigIntMoney(BigInt(a.credit))}</bdi>
            </li>
          ))}</ul>}
          <Checks rows={check.checks.map((c) => ({ ...c, diffCentimes: String(c.diff), blocking: c.blocking ?? true }))} />
          {!check.ok && <p role="alert">{label(k('blocked'))}</p>}
          <button className="o-btn o-btn--primary" disabled={busy || !check.ok}
            onClick={() => void cmd.run('activate-' + start + vat, k('activated'),
              (clientEventId) => cmd.client.callOp(ledgerActivate, { clientEventId, booksStart: start, recoversVat }), true)}>
            {label(k('activate'))}
          </button>
        </>
      )}
    </>
  );
}

function History({ p }: { p: TimeSlot }) {
  const label = useLabel();
  if (!p.history?.length) return null;
  return (
    <section>
      <h2>{label(k('history'))}</h2>
      <ol>{p.history.map((e) => (
        <li key={e.id}>
          <time dateTime={e.at}><bdi dir="ltr">{frDay(todayIso(new Date(e.at)))}</bdi></time>{divider}
          {label(k(e.action === 'unlock' ? 'unlocked' : 'locked'))}{divider}<bdi>{e.actor ?? label(k('former'))}</bdi>
          {e.reason && <p><bdi>{e.reason}</bdi></p>}
        </li>
      ))}</ol>
    </section>
  );
}

function Month({ p, action, vatPeriod }: { p: TimeSlot; action: ReturnType<typeof monthAction>; vatPeriod: Settings['vatPeriod'] }) {
  const label = useLabel();
  const openable = useOpenable();
  const cmd = useLedgerCommand();
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState(false);
  const q = useOp(ledgerChecks, { asOf: p.endDate }, { enabled: action === 'lock' });
  const blocked = q.data?.some((r) => r.blocking && BigInt(r.diffCentimes) !== 0n);
  const range = { from: p.startDate, to: p.endDate };
  const args = monthInput(p.startDate);
  const due = vatPeriod === 'monthly' || args.month % 3 === 0;
  const reconcile = openable(base + 'rapprocher');
  return (
    <>
      <div className="mo-book-period">
        <strong>{label(k(p.status))}</strong>
        <span>{label(k('entries'))}</span>
        <bdi>{p.entries}</bdi>
      </div>
      <h2>{label(k('review'))}</h2>
      <nav className="o-pf-bar mo-close-nav" aria-label={label(k('review'))}>
        {reconcile && <Link className="o-link" to={reconcile}>{label('compta:menu.rapprocher')}</Link>}
        <Link className="o-link" to={base + 'declaration-tva?asOf=' + p.endDate}>{label('compta:menu.declaration-tva')}</Link>
        <Link className="o-link" to={reportUrl('journal-cgnc', range)}>{label('compta:menu.journal-cgnc')}</Link>
        <Link className="o-link" to={reportUrl('balance-cgnc', range)}>{label('compta:menu.balance-cgnc')}</Link>
        <Link className="o-link" to={reportUrl('cpc-cgnc', range)}>{label('compta:menu.cpc-cgnc')}</Link>
        <Link className="o-link" to={reportUrl('bilan-cgnc', range)}>{label('compta:menu.bilan-cgnc')}</Link>
      </nav>
      {action === 'lock' ? (
        q.isPending ? <Loading /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> :
          <>
            <Checks rows={q.data} />
            {blocked ? <p role="alert">{label(k('blocked'))}</p> : <>
              {due && !p.vatDeclared && <p className="o-pf-legal">{label(k('vatFirst'))}</p>}
              <label className="mo-books-confirm">
                <input type="checkbox" checked={confirm} disabled={cmd.busy} onChange={(e) => setConfirm(e.target.checked)} />
                {label(k('confirm'))}
              </label>
              <button className="o-btn o-btn--primary" disabled={!confirm || cmd.busy || q.isFetching}
                onClick={() => void cmd.run('lock-' + p.startDate, k('locked'),
                  (clientEventId) => cmd.client.callOp(ledgerPeriodLock, { ...args, clientEventId }))}>
                {label(k('lock'))}
              </button>
            </>}
          </>
      ) : action === 'unlock' ? (
        <>
          <p>{label(k('reversal'))}</p>
          <label className="o-field mo-books-choice">{label(k('reason'))}
            <textarea className="o-field__input" rows={3} maxLength={300} value={reason} required disabled={cmd.busy}
              onChange={(e) => { setReason(e.target.value); cmd.clearError(); }} />
          </label>
          <button className="o-btn o-btn--secondary" disabled={!reason.trim() || cmd.busy}
            onClick={() => void cmd.run('unlock-' + p.startDate + reason.trim(), k('unlocked'),
              (clientEventId) => cmd.client.callOp(ledgerPeriodUnlock, { ...args, clientEventId, reason: reason.trim() }), true)}>
            {label(k('unlock'))}
          </button>
        </>
      ) : <p role="note">{label(k(action))}</p>}
      <Failure error={cmd.error} />
      <History p={p} />
    </>
  );
}

function Periods({ settings, rights }: { settings: Settings; rights: MonthRights }) {
  const periods = useOp(ledgerPeriods, {});
  if (periods.isPending) return <Loading />;
  if (periods.isError) return <ErrorState error={periods.error} onRetry={() => void periods.refetch()} />;
  return <MonthPicker settings={settings} rights={rights} periods={periods.data} />;
}

function MonthPicker({ settings, rights, periods }: { settings: Settings; rights: MonthRights; periods: Period[] }) {
  const label = useLabel();
  const today = todayIso();
  const calendarRows = calendar(periods, settings.booksStart ?? periods[0]?.startDate ?? '', today);
  // Keep the chosen month on screen after a lock so the user immediately sees the recorded decision.
  const [choice, setChoice] = useState(() => calendarRows.find((r) => r.status === 'open')?.startDate);
  const p = calendarRows.find((r) => r.startDate === choice) ?? calendarRows.at(-1);
  if (!p) return <p>{label(k('empty'))}</p>;
  return (
    <>
      <label className="o-field mo-books-choice">{label(k('period'))}
        <select className="o-field__input" value={p.startDate} onChange={(e) => setChoice(e.target.value)}>
          {calendarRows.map((r) => <option key={r.startDate} value={r.startDate}>
            {frDay(r.startDate)}{divider}{frDay(r.endDate)}{divider}{label(k(r.status))}
          </option>)}
        </select>
      </label>
      <Month key={p.startDate + p.status} p={p} action={monthAction(p, calendarRows, today, rights)} vatPeriod={settings.vatPeriod} />
    </>
  );
}

export function ClosePeriod() {
  const label = useLabel();
  const action = useAction();
  const plan = usePlan();
  const permissions = usePermissions();
  const settings = useOp(ledgerSettings, {});
  const target: unknown = useLocation().state?.report;
  const rights = { owner: plan?.isOwner === true, close: permissions.has('periods.close') && plan?.access === 'full' };
  return (
    <div className="o-pf-view mo-books" data-bureau="books" data-report="close">
      <ControlPanel start={<Breadcrumbs crumbs={action.crumbs} />} />
      <div className="o-content o-pf-content">
        {settings.data?.live && (
          <p className="o-pf-legal">
            {label(k('latePosting'))}
            <InfoHint label={label(k('latePostingLabel'))}>{label(k('latePostingInfo'))}</InfoHint>
          </p>
        )}
        {typeof target === 'string' && target.startsWith('/a/comptabilite/') && <Link className="o-link" to={target}>{label('compta:backReport')}</Link>}
        {settings.isPending ? <Loading /> : settings.isError ? <ErrorState error={settings.error} onRetry={() => void settings.refetch()} /> :
          settings.data.live ? <Periods settings={settings.data} rights={rights} /> :
            <section className="o-setup-panel">
              {!settings.data.paused && <><h2>{label('compta:setupBooks')}</h2><p>{label('compta:setupLater')}</p></>}
              <Activation paused={settings.data.paused} allowed={rights.owner && rights.close} />
            </section>}
      </div>
    </div>
  );
}
