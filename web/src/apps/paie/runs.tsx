// Paie (payroll C5, spec 2026-11-30 §3.4 / §7): the month list and a run's three steps, phone width first.
//   /a/paie/mois                       the runs, newest first (payroll.runs_list); "Ouvrir un mois" (run_open)
//   ?run=<id>&step=saisie|calcul|controle   the wizard: 1 time and what RH types per person (run_fill, fill.tsx),
//                                      2 compute (run_compute) and each person's net, 3 the check (run_check,
//                                      payroll.check, never the preparer unless owner) with the run's blocking points
//                                      and what changed since last month
//   &p=<employeeId>                    one person's card (person.tsx)
// "Annuler ce brouillon" = run_cancel. A checked run shows "Valider la paie" to payroll.post holders (payroll.run_post,
// PIN asked by the API client). C7: a posted run lists its payslips, each with "Bulletin de paie (PDF)"
// (payslip.tsx). Every figure is the database's; pay data never goes to the assistant (assistant/page-context.ts
// drops /a/paie/*).
import { payrollRunCancel, payrollRunCheck, payrollRunCompute, payrollRunGet, payrollRunOpen, payrollRunPost, payrollRunsList } from '@erp/contract';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction, type Crumb } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { ArrowRightIcon, CalendarViewIcon, PlusIcon } from '../../views/icons';
import { Dialog } from '../../views/dialog/Dialog';
import { MonthInput } from '../../views/form/MonthInput';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import MissingRecord from '../../shell/MissingRecord';
import { InfoHint } from '../../views/info/InfoHint';
import { AckExcludedDialog, FillDialog, useEventFor, usePartialMonthText, useTimeReadText, useWrite } from './fill';
import {
  blockingOf,
  changesSince,
  defaultStep,
  hasTyped,
  monthInputOf,
  parseMonthInput,
  parseStep,
  previousMonth,
  refusalOf,
  runBlocked,
  runOfMonth,
  sourceLabelKey,
  sourceTerms,
  staleKey,
  STEPS,
  suggestedMonth,
  totalOf,
  type Change,
  type Person,
  type Run,
  type RunRow,
  type Step,
} from './logic';
import { PayslipsCard } from './payslip';
import { ChangeText, PersonCard } from './person';
import { PostedRunSettlements } from './payments';
import { AmountRow, BigMoney, Chip, RefusalLine, StatusBadge, useMonthName, useMonthTitle, useRateName, useWarningText, useWhen, WarningList } from './ui';
import '../../views/bureau/bureau.css';
import './paie.css';

/** A query key that never matches a real run (the previous month's read is off when there is none). */
const NO_RUN = '00000000-0000-4000-8000-000000000000';

const runPath = (base: string, runId: string, extra: Record<string, string> = {}) => {
  const q = new URLSearchParams({ run: runId, ...extra });
  return `${base}?${q.toString()}`;
};

// ---- month list ---------------------------------------------------------------------------------------------

function RunCard({ row, to }: { row: RunRow; to: string }) {
  const { t } = useTranslation('paie');
  const monthTitle = useMonthTitle();
  return (
    <li>
      <Link className="o-pa-run" to={to} data-status={row.status}>
        <span className="o-pa-run__head">
          <span className="o-pa-run__month"><CalendarViewIcon />{monthTitle(row.year, row.month)}</span>
          <StatusBadge status={row.status} />
          {row.kind === 'complementaire' && <Chip tone="neutral">{t('list.complementary')}</Chip>}
          {row.status === 'brouillon' && row.stale && row.computedAt && <Chip tone="warning">{t('list.toRecompute')}</Chip>}
          {!row.computedAt && row.status === 'brouillon' && <Chip tone="neutral">{t('list.notComputed')}</Chip>}
        </span>
        <ArrowRightIcon className="o-pa-run__arrow" />
        <span className="o-pa-run__people">{t('list.people', { count: row.included, excluded: row.people - row.included })}</span>
        {row.computedAt && (
          <span className="o-pa-run__figures">
            <span className="o-pa-run__fig">
              <span className="o-pa-run__fig-label">{t('totals.net_to_pay')}</span>
              <span className="o-pa-run__fig-main">
                <Money centimes={row.netToPayCentimes} wrapCurrency />
              </span>
            </span>
            <span className="o-pa-run__fig">
              <span className="o-pa-run__fig-label">{t('totals.gross')}</span>
              <Money centimes={row.grossCentimes} wrapCurrency />
            </span>
            <span className="o-pa-run__fig">
              <span className="o-pa-run__fig-label">{t('totals.employer_total')}</span>
              <Money centimes={row.employerTotalCentimes} wrapCurrency />
            </span>
          </span>
        )}
      </Link>
    </li>
  );
}

function OpenMonthDialog({ rows, onClose, onOpened }: { rows: RunRow[]; onClose: () => void; onOpened: (id: string) => void }) {
  const { t } = useTranslation('paie');
  const client = useApiClient();
  const eventFor = useEventFor();
  const write = useWrite();
  const [text, setText] = useState(() => monthInputOf(suggestedMonth(rows, new Date())));
  const [bad, setBad] = useState(false);
  const ym = parseMonthInput(text);
  const existing = ym ? runOfMonth(rows, ym) : null;
  function submit() {
    if (!ym) return setBad(true);
    const body = { year: ym.year, month: ym.month };
    let id = '';
    void write.run(
      async () => {
        id = (await client.callOp(payrollRunOpen, { ...body, clientEventId: eventFor(body) })).id;
      },
      t('open.done'),
      () => onOpened(id),
    );
  }
  return (
    <Dialog
      title={t('open.title')}
      onClose={onClose}
      buttons={[
        { label: t('open.confirm'), primary: true, disabled: write.busy, onClick: submit },
        { label: t('fill.cancel'), disabled: write.busy, onClick: onClose },
      ]}
    >
      <div className="o-pa-form">
        <div className="o-field o-pa-field">
          <div className="o-field__head">
            <label className="o-field__label" htmlFor="pa-open-month">
              {t('open.month')}
            </label>
            <InfoHint label={t('open.month')}>{t('open.help')}</InfoHint>
          </div>
          <div className="o-field__value">
            <MonthInput id="pa-open-month" invalid={bad} value={text} onChange={(v) => (setText(v), setBad(false), write.clear())} />
          </div>
        </div>
        {bad && (
          <p className="o-pa-note" data-tone="danger" role="alert">
            {t('open.badMonth')}
          </p>
        )}
        <RefusalLine code={write.refusal} />
        {existing && (
          <button type="button" className="o-btn o-btn--secondary" onClick={() => onOpened(existing.id)}>
            {t('open.goExisting')}
          </button>
        )}
      </div>
    </Dialog>
  );
}

function MonthList() {
  const { t } = useTranslation('paie');
  const a = useAction();
  const label = useLabel();
  const granted = usePermissions();
  const navigate = useNavigate();
  const q = useOp(payrollRunsList, {});
  const [opening, setOpening] = useState(false);
  const base = `/a/${a.app.id}/${a.actionId}`;
  const canOpen = granted.has('payroll.prepare');

  let body: ReactNode;
  if (q.isPending) body = <Loading rows={4} />;
  else if (q.isError) body = <ErrorState error={q.error} message={t(`errors.${refusalOf(q.error)}`)} onRetry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = <Empty title={t('list.empty')} help={t(canOpen ? 'list.emptyHelp' : 'list.emptyHelpView')} />;
  else
    body = (
      <ul className="o-pa-runs" aria-label={t('list.title')}>
        {q.data.map((r) => (
          <RunCard key={r.id} row={r} to={runPath(base, r.id)} />
        ))}
      </ul>
    );

  return (
    <div className="o-list-view o-pa o-pa-months" data-bureau="list">
      <ControlPanel
        start={<>
          <Breadcrumbs crumbs={[{ label: label(a.action.titleKey) }]} />
          {canOpen && (
            <button type="button" className="o-btn o-btn--primary" disabled={!q.data} onClick={() => setOpening(true)}>
              <PlusIcon />{t('list.open')}
            </button>
          )}
        </>}
      />
      <div className="o-content">
        <p className="o-pa-help o-pa-intro">{t('list.intro')}</p>
        {body}
      </div>
      {opening && q.data && <OpenMonthDialog rows={q.data} onClose={() => setOpening(false)} onOpened={(id) => (setOpening(false), navigate(runPath(base, id)))} />}
    </div>
  );
}

// ---- the run ------------------------------------------------------------------------------------------------

function Steps({ step, reviewNext, onStep }: { step: Step; reviewNext: boolean; onStep: (s: Step) => void }) {
  const { t } = useTranslation('paie');
  return (
    <nav className="o-pa-steps" aria-label={t('steps.label')}>
      <ol>
        {STEPS.map((s, i) => (
          <li key={s}>
            <button type="button" className="o-pa-step" data-next={reviewNext && s === 'controle' ? true : undefined} aria-current={s === step ? 'step' : undefined} onClick={() => onStep(s)}>
              <span className="o-pa-step__n" aria-hidden="true">
                {i + 1}
              </span>
              <span className="o-pa-step__label">{t(`steps.${s}`)}</span>
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** One person's line in a step list: name, how paid, what was read / typed, warnings, and the net once computed. */
function PersonRow({ person, to, showNet, onFill }: { person: Person; to: string; showNet: boolean; onFill: (() => void) | null }) {
  const { t } = useTranslation('paie');
  const readText = useTimeReadText();
  const partialText = usePartialMonthText();
  const terms = sourceTerms(person);
  const blocking = blockingOf(person.warnings).length;
  const notices = person.warnings.length - blocking;
  const read = readText(person);
  const partial = partialText(person);
  const net = totalOf(person, 'net_to_pay_centimes');
  return (
    <li className="o-pa-person-row" data-blocked={blocking > 0 || undefined}>
      <Link className="o-pa-person-row__main" to={to}>
        <span className="o-pa-person-row__name">{person.displayName}</span>
        <span className="o-pa-chips">
          {terms && <Chip tone="info">{t(`basis.${terms.payBasis}`)}</Chip>}
          {terms && <Chip tone="neutral">{t(`source.${sourceLabelKey(terms, person.typed)}`)}</Chip>}
          {hasTyped(person.typed) && <Chip tone="success">{t('saisie.typed')}</Chip>}
          {blocking > 0 && <Chip tone="danger">{t('saisie.blocking', { count: blocking })}</Chip>}
          {notices > 0 && <Chip tone="warning">{t('saisie.notices', { count: notices })}</Chip>}
        </span>
        {read && <span className="o-pa-person-row__read">{read}</span>}
        {partial && <span className="o-pa-person-row__read">{partial}</span>}
        {showNet && net !== null && (
          <span className="o-pa-person-row__net">
            <span className="o-pa-run__fig-label">{t('totals.net_to_pay')}</span>
            <Money centimes={net} wrapCurrency />
          </span>
        )}
      </Link>
      {onFill && (
        <button type="button" className="o-btn o-btn--secondary o-pa-person-row__fill" aria-label={t('saisie.fillFor', { name: person.displayName })} onClick={onFill}>
          {t('saisie.fill')}
        </button>
      )}
    </li>
  );
}

function ExcludedList({ run, people, personTo, canAck, onAck }: { run: Run; people: Person[]; personTo: (p: Person) => string; canAck: boolean; onAck: (p: Person) => void }) {
  const { t } = useTranslation('paie');
  const text = useWarningText();
  if (people.length === 0) return null;
  return (
    <section className="o-pa-card" aria-labelledby="pa-excluded">
      <h3 id="pa-excluded" className="o-pa-card__title">
        {t('excluded.title', { count: people.length })}
      </h3>
      <ul className="o-pa-excluded">
        {people.map((p) => {
          const worked = p.warnings.find((w) => w.code === 'excluded_has_time');
          return (
            <li key={p.id}>
              <Link to={personTo(p)} className="o-pa-excluded__name">
                {p.displayName}
              </Link>
              <span className="o-pa-help">{t(`excluded.reason.${p.excludedReason!}`)}</span>
              {worked && (
                <span className="o-pa-excluded__worked">
                  <Chip tone={worked.blocking ? 'danger' : 'neutral'}>{text(worked, 'person')}</Chip>
                  {p.typed.excludedTimeAck === true && worked.blocking && <Chip tone="success">{t('excluded.acked')}</Chip>}
                  {worked.blocking && !p.typed.excludedTimeAck && canAck && run.status !== 'valide' && run.status !== 'annule' && (
                    <button type="button" className="o-btn o-btn--secondary" onClick={() => onAck(p)}>
                      {t('excluded.ack')}
                    </button>
                  )}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function CancelDialog({ run, onClose, onDone }: { run: Run; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation('paie');
  const client = useApiClient();
  const eventFor = useEventFor();
  const write = useWrite();
  const monthName = useMonthName();
  function submit() {
    const body = { runId: run.id };
    void write.run(() => client.callOp(payrollRunCancel, { ...body, clientEventId: eventFor(body) }), t('cancel.done'), onDone);
  }
  return (
    <Dialog
      title={t('cancel.title', { month: monthName(run.year, run.month) })}
      onClose={onClose}
      buttons={[
        { label: t('cancel.confirm'), destructive: true, disabled: write.busy, onClick: submit },
        { label: t('cancel.keep'), disabled: write.busy, onClick: onClose },
      ]}
    >
      <div className="o-pa-form">
        <p>{t('cancel.text')}</p>
        <RefusalLine code={write.refusal} />
      </div>
    </Dialog>
  );
}

/** The run totals as payroll.runs_list sums them in the database. */
function RunTotals({ row }: { row: RunRow | null }) {
  const { t } = useTranslation('paie');
  if (!row || !row.computedAt) return null;
  return (
    <section className="o-pa-card o-pa-totals" aria-labelledby="pa-run-totals">
      <h3 id="pa-run-totals" className="o-pa-card__title">
        {t('calcul.totals')}
      </h3>
      <BigMoney centimes={row.netToPayCentimes} label={t('totals.net_to_pay')} />
      <AmountRow label={t('totals.gross')} centimes={row.grossCentimes} />
      <AmountRow label={t('totals.employer_total')} centimes={row.employerTotalCentimes} />
    </section>
  );
}

function StaleNote({ run }: { run: Run }) {
  const { t } = useTranslation('paie');
  if (!run.computedAt || run.fresh || run.status === 'valide' || run.status === 'annule') return null;
  return (
    <p className="o-pa-note" data-tone="warning" role="status">
      {t('calcul.stale', { why: t(staleKey(run.staleReason)) })}
    </p>
  );
}

function ComputeButton({ run, label, secondary }: { run: Run; label: string; secondary?: boolean }) {
  const { t } = useTranslation('paie');
  const client = useApiClient();
  const write = useWrite();
  const [summary, setSummary] = useState<{ included: number; excluded: number; blocking: number } | null>(null);
  function submit() {
    setSummary(null);
    void write.run(
      async () => setSummary(await client.callOp(payrollRunCompute, { runId: run.id })),
      t('calcul.done'),
      () => undefined,
    );
  }
  return (
    <div className="o-pa-compute">
      <button type="button" className={secondary ? "o-btn o-btn--secondary o-pa-big-btn o-pa-recompute" : "o-btn o-btn--primary o-pa-big-btn"} disabled={write.busy} aria-busy={write.busy || undefined} onClick={submit}>
        {write.busy ? t('calcul.running') : label}
      </button>
      {summary && (
        <p className="o-pa-note" data-tone={summary.blocking > 0 ? 'warning' : 'success'} role="status">
          {t('calcul.summary', { count: summary.included, excluded: summary.excluded, blocking: summary.blocking })}
        </p>
      )}
      <RefusalLine code={write.refusal} />
    </div>
  );
}

function SaisieStep({ run, editable, personTo, onFill, onAck }: { run: Run; editable: boolean; personTo: (p: Person) => string; onFill: (p: Person) => void; onAck: (p: Person) => void }) {
  const { t } = useTranslation('paie');
  const paid = run.people.filter((p) => p.excludedReason === null);
  const excluded = run.people.filter((p) => p.excludedReason !== null);
  return (
    <div className="o-pa-step-body">
      <p className="o-pa-help">
        {t(run.computedAt ? 'saisie.introComputed' : 'saisie.intro')}
        <InfoHint label={t('saisie.people')}>{t('saisie.introInfo')}</InfoHint>
      </p>
      <StaleNote run={run} />
      {editable && <ComputeButton run={run} label={t(run.computedAt ? 'calcul.again' : 'saisie.readNow')} />}
      {paid.length === 0 ? (
        <Empty title={t('saisie.empty')} help={t('saisie.emptyHelp')} />
      ) : (
        <ul className="o-pa-people" aria-label={t('saisie.people')}>
          {paid.map((p) => (
            <PersonRow key={p.id} person={p} to={personTo(p)} showNet={false} onFill={editable ? () => onFill(p) : null} />
          ))}
        </ul>
      )}
      <ExcludedList run={run} people={excluded} personTo={personTo} canAck={editable} onAck={onAck} />
    </div>
  );
}

function CalculStep({ run, row, editable, reviewNext, personTo }: { run: Run; reviewNext: boolean; row: RunRow | null; editable: boolean; personTo: (p: Person) => string }) {
  const { t } = useTranslation('paie');
  const when = useWhen();
  const paid = run.people.filter((p) => p.excludedReason === null);
  return (
    <div className="o-pa-step-body">
      <StaleNote run={run} />
      {(run.computedAt || editable) && (
        <div className="o-pa-refresh">
          {run.computedAt && <p className="o-pa-help">{t('calcul.lastRun', { when: when(run.computedAt) })}</p>}
          {editable && <ComputeButton run={run} secondary={reviewNext} label={t(run.computedAt ? 'calcul.again' : 'calcul.run')} />}
        </div>
      )}
      {!run.computedAt ? (
        <Empty title={t('calcul.none')} help={t(editable ? 'calcul.noneHelp' : 'calcul.noneHelpView')} />
      ) : (
        <>
          <RunTotals row={row} />
          <ul className="o-pa-people" aria-label={t('calcul.people')}>
            {paid.map((p) => (
              <PersonRow key={p.id} person={p} to={personTo(p)} showNet onFill={null} />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function ChangesCard({ changes, hasPrev, prevName, personTo, run }: { changes: Change[]; hasPrev: boolean; prevName: string; personTo: (id: string) => string; run: Run }) {
  const { t } = useTranslation('paie');
  return (
    <section className="o-pa-card" aria-labelledby="pa-changes">
      <h3 className="o-pa-card__title">
        <span id="pa-changes">{t('changes.title')}</span>
        {hasPrev && run.computedAt && changes.length > 0 && <InfoHint label={t('changes.title')}>{t('changes.ribHint')}</InfoHint>}
      </h3>
      {!hasPrev ? (
        <p className="o-pa-help">{t('changes.first')}</p>
      ) : !run.computedAt ? (
        <p className="o-pa-help">{t('changes.notComputed')}</p>
      ) : changes.length === 0 ? (
        <p className="o-pa-help">{t('changes.none', { month: prevName })}</p>
      ) : (
        <>
          <p className="o-pa-help">{t('changes.since', { month: prevName })}</p>
          <ul className="o-pa-change-list">
            {changes.map((c, i) => (
              <li key={`${c.employeeId}-${c.kind}-${i}`}>
                <Link to={personTo(c.employeeId)} className="o-pa-change__who">
                  {c.name}
                </Link>
                <ChangeText c={c} />
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** "Valider la paie": the month, the head count and the net as the database sums them (never added up here). The PIN is
 * asked by the API client (pin_required, one PIN per 60 minutes); the same event id is sent again on a retry or a double tap. */
function PostDialog({ run, row, eventFor, onClose }: { run: Run; row: RunRow; eventFor: (body: object) => string; onClose: () => void }) {
  const { t } = useTranslation('paie');
  const client = useApiClient();
  const write = useWrite();
  const monthName = useMonthName();
  function submit() {
    const body = { runId: run.id };
    void write.run(() => client.callOp(payrollRunPost, { ...body, clientEventId: eventFor(body) }), t('controle.postDone'), onClose);
  }
  return (
    <Dialog
      title={t('post.title', { month: monthName(run.year, run.month) })}
      onClose={onClose}
      buttons={[
        { label: t('post.confirm'), primary: true, disabled: write.busy, onClick: submit },
        { label: t('post.cancel'), disabled: write.busy, onClick: onClose },
      ]}
    >
      <div className="o-pa-form">
        <p>{t('post.text', { count: row.included })}</p>
        <BigMoney centimes={row.netToPayCentimes} label={t('totals.net_to_pay')} />
        <p className="o-pa-help">{t('post.pin')}</p>
        <RefusalLine validating code={write.refusal} />
      </div>
    </Dialog>
  );
}

function ControleStep({ run, row, changes, hasPrev, prevName, personTo, personToId }: { run: Run; row: RunRow | null; changes: Change[]; hasPrev: boolean; prevName: string; personTo: (p: Person) => string; personToId: (id: string) => string }) {
  const { t } = useTranslation('paie');
  const granted = usePermissions();
  const client = useApiClient();
  const eventFor = useEventFor();
  const write = useWrite();
  const when = useWhen();
  const blocked = runBlocked(run);
  const canCheck = granted.has('payroll.check');
  const canPost = granted.has('payroll.post');
  const [posting, setPosting] = useState(false);
  const postEventFor = useEventFor(); // per run (not per dialog opening): a close and reopen after a lost answer sends the same id
  const unverified = run.warnings.filter((w) => w.code === 'rate_unverified');
  const otherWarnings = run.warnings.filter((w) => w.code !== 'rate_unverified');
  const rateName = useRateName();
  const monthName = useMonthName();
  const codes = new Set(unverified.flatMap((w) => (Array.isArray(w.detail) ? w.detail : [w.detail])).map(String));
  if (unverified.length && !codes.size) codes.add('unknown');
  const rules = [...codes].map(rateName);
  const period = monthName(run.year, run.month);
  // Only public rule names and the payroll month belong in a support draft.
  const subject = t('controle.reviewSubject', { period });
  const body = t('controle.reviewMessage', { period, rules: rules.join('\n') });
  const peopleBlocked = run.people.filter((p) => p.excludedReason === null && blockingOf(p.warnings).length > 0);
  function check() {
    const body = { runId: run.id };
    void write.run(() => client.callOp(payrollRunCheck, { ...body, clientEventId: eventFor(body) }), t('controle.done'), () => undefined);
  }
  return (
    <div className="o-pa-step-body">
      <StaleNote run={run} />
      {unverified.length > 0 && (
        <section className="o-pa-note o-pa-rates" data-tone="danger" role="status" aria-labelledby="pa-rates">
          <strong id="pa-rates">{t('controle.ratesTitle')}</strong>
          <span>{t('controle.ratesText')}</span>
          <ul className="o-pa-codes">
            {[...codes].map((code) => <li key={code}>{rateName(code)}</li>)}
          </ul>
          <a href={`mailto:contact@mosaid.ma?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`}>
            {t('controle.reviewDraft')}
          </a>
          <span>{t('controle.afterReview')}</span>
          {granted.has('payroll.prepare') && (run.status === 'brouillon' || run.status === 'verifie') && (
            <Link to={runPath('', run.id, { step: 'calcul' })}>{t('controle.backToCalculation')}</Link>
          )}
        </section>
      )}
      {/* 1640: payroll is open without an accountant's signature. Say it until one has signed the rates. */}
      {!unverified.length && (run.status === 'brouillon' || run.status === 'verifie') && (
        <p className="o-pa-note" data-tone="info">{t('controle.ratesNotice')}</p>
      )}
      {(!unverified.length || otherWarnings.length > 0 || peopleBlocked.length > 0) && (
      <section className="o-pa-card" aria-labelledby="pa-blocking">
        <h3 id="pa-blocking" className="o-pa-card__title">
          {t('controle.points')}
        </h3>
        {run.warnings.length === 0 ? <p className="o-pa-help">{t('controle.noPoints')}</p> : <WarningList warnings={otherWarnings} scope="run" />}
        {peopleBlocked.length > 0 && (
          <ul className="o-pa-blocked-people">
            {peopleBlocked.map((p) => (
              <li key={p.id}>
                <Link to={personTo(p)}>{p.displayName}</Link>
                <WarningList warnings={blockingOf(p.warnings)} />
              </li>
            ))}
          </ul>
        )}
      </section>
      )}
      <ChangesCard changes={changes} hasPrev={hasPrev} prevName={prevName} personTo={personToId} run={run} />

      <section className="o-pa-card o-pa-decide" aria-labelledby="pa-decide">
        <h3 id="pa-decide" className="o-pa-card__title">
          {t('controle.decide')}
        </h3>
        {run.status === 'brouillon' && (
          <>
            {canCheck ? (
              <>
                <button type="button" className="o-btn o-btn--primary o-pa-big-btn" disabled={blocked || write.busy} aria-describedby="pa-check-why" onClick={check}>
                  {t('controle.check')}
                </button>
                <p id="pa-check-why" className="o-pa-help">
                  {t(blocked ? 'controle.checkBlocked' : 'controle.checkHelp')}
                </p>
              </>
            ) : (
              <p className="o-pa-help">{t('controle.noRight')}</p>
            )}
            <RefusalLine code={write.refusal} />
          </>
        )}
        {run.status === 'verifie' && (
          <>
            <p className="o-pa-note" data-tone="success" role="status">
              {run.checkedAt ? t(run.selfChecked ? 'controle.checkedSelf' : 'controle.checkedOn', { when: when(run.checkedAt) }) : t('controle.checked')}
            </p>
            {canPost ? (
              <>
                <button type="button" className="o-btn o-btn--primary o-pa-big-btn" disabled={!row} aria-describedby="pa-post-next" onClick={() => setPosting(true)}>
                  {t('controle.post')}
                </button>
                <p id="pa-post-next" className="o-pa-help">
                  {t('controle.postHelp')}
                </p>
              </>
            ) : (
              <p className="o-pa-help">{t('controle.postNoRight')}</p>
            )}
            {posting && row && <PostDialog run={run} row={row} eventFor={postEventFor} onClose={() => setPosting(false)} />}
          </>
        )}
        {run.status === 'valide' && (
          <>
            <p className="o-pa-note" data-tone="success" role="status">{t('controle.posted')}</p>
            <p className="o-pa-help">{t('controle.postedNext')}</p>
          </>
        )}
        {run.status === 'annule' && <p className="o-pa-note" data-tone="neutral">{t('controle.cancelled')}</p>}
      </section>
      {/* the payments are cards of their own, under the decision */}
      {run.status === 'valide' && <PostedRunSettlements run={run} />}
      {/* C7: a posted run (or one reversed after posting) has its payslips, each with its PDF. */}
      {(run.status === 'valide' || Boolean(run.postedAt)) && <PayslipsCard run={run} />}
    </div>
  );
}

function RunPage({ runId }: { runId: string }) {
  const { t } = useTranslation('paie');
  const a = useAction();
  const label = useLabel();
  const granted = usePermissions();
  const navigate = useNavigate();
  const monthName = useMonthName();
  const monthTitle = useMonthTitle();
  const [params, setParams] = useSearchParams();
  const q = useOp(payrollRunGet, { runId });
  const rows = useOp(payrollRunsList, {});
  const [filling, setFilling] = useState<Person | null>(null);
  const [acking, setAcking] = useState<Person | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const base = `/a/${a.app.id}/${a.actionId}`;
  const run = q.data;
  const prevRow = run && rows.data ? runOfMonth(rows.data, previousMonth(run)) : null;
  const prev = useOp(payrollRunGet, { runId: prevRow?.id ?? NO_RUN }, { enabled: prevRow !== null });
  const title = label(a.action.titleKey);

  if (q.isPending) {
    return (
      <div className="o-list-view o-pa" data-bureau="payroll">
        <ControlPanel start={<Breadcrumbs crumbs={[{ label: title, to: base }]} />} />
        <div className="o-content">
          <Loading rows={6} />
        </div>
      </div>
    );
  }
  if (q.isError && q.error instanceof ApiFailure && q.error.code === 'not_found') {
    return (
      <div className="o-list-view o-pa" data-bureau="payroll">
        <MissingRecord to={base} message={t(`errors.${refusalOf(q.error)}`)} />
      </div>
    );
  }
  if (q.isError) {
    return (
      <div className="o-list-view o-pa" data-bureau="payroll">
        <ControlPanel start={<Breadcrumbs crumbs={[{ label: title, to: base }]} />} />
        <div className="o-content">
          <ErrorState error={q.error} message={t(`errors.${refusalOf(q.error)}`)} onRetry={() => void q.refetch()} />
        </div>
      </div>
    );
  }

  const r = q.data;
  const row = rows.data?.find((x) => x.id === r.id) ?? null;
  const editable = granted.has('payroll.prepare') && (r.status === 'brouillon' || r.status === 'verifie');
  const step = parseStep(params.get('step')) ?? defaultStep(r);
  const personId = params.get('p');
  const person = personId ? (r.people.find((p) => p.employeeId === personId) ?? null) : null;
  const changes = prev.data && prevRow ? changesSince(prev.data, r) : [];
  const prevName = prevRow ? monthName(prevRow.year, prevRow.month) : '';
  const personToId = (employeeId: string) => runPath(base, r.id, { step, p: employeeId });
  const personTo = (p: Person) => personToId(p.employeeId);
  const runCrumb: Crumb = { label: monthTitle(r.year, r.month), to: runPath(base, r.id, { step }) };
  const crumbs: Crumb[] = person ? [{ label: title, to: base }, runCrumb, { label: person.displayName }] : [{ label: title, to: base }, { label: runCrumb.label }];
  const reviewNext = step === 'calcul' && editable && !!r.computedAt && r.fresh;
  const setStep = (s: Step) => {
    const p = new URLSearchParams(params);
    p.set('step', s);
    p.delete('p');
    setParams(p);
  };

  return (
    <div className="o-list-view o-pa" data-bureau="payroll">
      <ControlPanel
        start={<Breadcrumbs crumbs={crumbs} heading={!person} />}
        end={
          granted.has('payroll.prepare') &&
          r.status === 'brouillon' && (
            <button type="button" className="o-btn o-btn--secondary" onClick={() => setCancelling(true)}>
              {t('cancel.open')}
            </button>
          )
        }
      />
      <div className="o-content o-pa-run-page">
        <header className="o-pa-run-head">
          <h2 className="o-pa-run-head__title">{t('run.title', { month: monthName(r.year, r.month) })}</h2>
          <StatusBadge status={r.status} />
          {r.kind === 'complementaire' && <Chip tone="neutral">{t('list.complementary')}</Chip>}
        </header>
        {person ? (
          <PersonCard run={r} person={person} changes={changes} prev={prevRow} />
        ) : personId ? (
          <Empty title={t('person.missing')} />
        ) : (
          <>
            <Steps step={step} reviewNext={reviewNext} onStep={setStep} />
            {step === 'saisie' && <SaisieStep run={r} editable={editable} personTo={personTo} onFill={setFilling} onAck={setAcking} />}
            {step === 'calcul' && <CalculStep run={r} row={row} reviewNext={reviewNext} editable={editable} personTo={personTo} />}
            {step === 'controle' && <ControleStep run={r} row={row} changes={changes} hasPrev={prevRow !== null} prevName={prevName} personTo={personTo} personToId={personToId} />}
          </>
        )}
      </div>
      {filling && <FillDialog run={r} person={filling} onClose={() => setFilling(null)} />}
      {acking && <AckExcludedDialog run={r} person={acking} onClose={() => setAcking(null)} />}
      {cancelling && <CancelDialog run={r} onClose={() => setCancelling(false)} onDone={() => (setCancelling(false), navigate(base))} />}
    </div>
  );
}

/** The Paie screen: the month list, or one run (?run=). */
export function PaiePage() {
  const [params] = useSearchParams();
  const runId = params.get('run');
  return runId ? <RunPage key={runId} runId={runId} /> : <MonthList />;
}

