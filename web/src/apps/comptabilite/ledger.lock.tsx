// Comptabilité › Actions › Dates de verrouillage (ledger.periods, .checks, .close_checklist, .settings, .rules and the
// period / activation writes). Months with Verrouiller / Déverrouiller, the year close with its checklist, the checks
// (green = equal, red = a difference that blocks, grey = information), the activation wizard (books start, stock mode,
// VAT, the default expense account, a dry run that shows the carry-in per account and every check, then go live), pause
// and resume, and the key choices (VAT regime and period, stock mode, the account rules).
//
// Rights: ledger.view reads; periods.close locks / closes; ledger.setup changes the choices; the OWNER alone sees unlock,
// reopen, activation, pause and resume (the database refuses anyone else too). Every write asks the PIN (the API client).
// A refusal says why in French: ledger_mismatch lists WHICH checks differ, period_locked on an old date is said once
// (nothing retries it), a company too big for the API's 15 s answers that the activation is done from the server.
import {
  ledgerAccounts,
  ledgerActivate,
  ledgerActivateCheck,
  ledgerChecks,
  ledgerCloseChecklist,
  ledgerPartnerChecks,
  ledgerPause,
  ledgerPeriodLock,
  ledgerPeriods,
  ledgerPeriodUnlock,
  ledgerResume,
  ledgerRules,
  ledgerRuleSave,
  ledgerSettings,
  ledgerSettingsSave,
  ledgerYearClose,
  ledgerYearReopen,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { useId, useMemo, useState, type ReactNode } from 'react';
import { useApiClient, useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { formatDateValue } from '../../views/list/widgets';
import type { LabelKey } from '../registry';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { cat, ConfirmDialog, isFirstOfMonth, parsePercentBp, percentText, LedgerPage, QueryBody, Field, RefusalBox, lk, refusalFrom, useIsOwner, useLedgerWrite, type LedgerRefusal } from './ledger.shared';
import './ledger.css';
import '../../views/form/form.css';
import '../../views/list/list.css';
import './portfolio.css';

type Period = OpOutput<typeof ledgerPeriods>[number];
type Settings = OpOutput<typeof ledgerSettings>;
type Check = OpOutput<typeof ledgerChecks>[number];
type Activation = OpOutput<typeof ledgerActivateCheck>;
type Account = OpOutput<typeof ledgerAccounts>[number];

// ---- pure helpers (tested) ----------------------------------------------------------------------------

/** The month number (1..12) and year of a period row (its start date, not the fiscal numbering). */
export const monthOfPeriod = (p: Pick<Period, 'startDate'>) => ({ year: Number(p.startDate.slice(0, 4)), month: Number(p.startDate.slice(5, 7)) });

/** Unlock needs every later month open (the database refuses otherwise): the later locked months, earliest first. */
export function laterLocked(periods: Period[], p: Period): Period[] {
  return periods.filter((x) => x.status === 'locked' && x.startDate > p.startDate).sort((a, b) => a.startDate.localeCompare(b.startDate));
}

export type CheckTone = 'ok' | 'bad' | 'info';
/** green = equal; red = a difference on a check that blocks; grey = information (a difference that blocks nothing, or a row that is information). */
export function checkTone(c: Pick<Check, 'diffCentimes' | 'blocking'>): CheckTone {
  if (!c.blocking) return 'info';
  return c.diffCentimes === 0 ? 'ok' : 'bad';
}

/** The settings keys of a draft that differ from what is saved (ledger.settings_save sends only those). */
export function settingsPatch(current: Settings, draft: Partial<Settings>): OpInput<typeof ledgerSettingsSave>['fields'] {
  const out: Record<string, unknown> = {};
  for (const key of ['stockPosting', 'vatRegime', 'vatPeriod', 'instrumentVatDate', 'vatProrataBp', 'advanceVatRateBp', 'penaltyVatDue'] as const) {
    if (draft[key] !== undefined && draft[key] !== current[key]) out[key] = draft[key];
  }
  return out;
}


// ---- year close ---------------------------------------------------------------------------------------------

function YearCloseDialog({ yearId, onClose }: { yearId: string; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const q = useOp(ledgerCloseChecklist, { fiscalYearId: yearId });
  return (
    <ConfirmDialog
      title={label(lk('year.closeTitle'))}
      body={label(lk('year.closeBody'))}
      confirm={label(lk('year.close'))}
      call={(clientEventId) => client.callOp(ledgerYearClose, { clientEventId, fiscalYearId: yearId })}
      onClose={onClose}
    >
      {q.isPending && <Loading rows={3} />}
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && (
        <ul className="o-lg-checklist" aria-label={label(lk('year.checklist'))}>
          {q.data.map((c) => (
            <li key={c.code} data-done={c.done}>
              <span aria-hidden="true">{c.done ? '✓' : '○'}</span> {c.label}
              {c.valueCentimes !== 0 && (
                <>
                  {cat(' : ')}
                  <Money centimes={c.valueCentimes} />
                </>
              )}
              <span className="o-lg-sr">{cat(' (', label(lk(c.done ? 'year.done' : 'year.todo')), ')')}</span>
            </li>
          ))}
        </ul>
      )}
    </ConfirmDialog>
  );
}

// ---- months and years --------------------------------------------------------------------------------------------

type Dlg =
  | { kind: 'lock'; p: Period }
  | { kind: 'unlock'; p: Period }
  | { kind: 'close'; yearId: string }
  | { kind: 'reopen'; yearId: string; start: string }
  | { kind: 'pause' }
  | { kind: 'resume' }
  | { kind: 'activate' }
  | { kind: 'settings' }
  | { kind: 'rule'; ruleId: string };

function PeriodsSection({ periods, paused, onDialog }: { periods: Period[]; paused: boolean; onDialog: (d: Dlg) => void }) {
  const label = useLabel();
  const granted = usePermissions();
  const owner = useIsOwner();
  const mayClose = granted.has('periods.close');
  const years = useMemo(() => {
    const m = new Map<string, { id: string; start: string; end: string; status: 'open' | 'closed'; rows: Period[] }>();
    for (const p of periods) {
      const y = m.get(p.fiscalYearId) ?? { id: p.fiscalYearId, start: p.yearStart, end: p.yearEnd, status: p.yearStatus, rows: [] };
      y.rows.push(p);
      m.set(p.fiscalYearId, y);
    }
    return [...m.values()].sort((a, b) => b.start.localeCompare(a.start));
  }, [periods]);
  return (
    <>
      {years.map((y) => (
        <section key={y.id} className="o-pf-band" aria-label={`${label(lk('year.title'))} ${formatDateValue(y.start)}`}>
          <h2 className="o-pf-band__title">
            {cat(label(lk('year.title')), ' ', formatDateValue(y.start), ' → ', formatDateValue(y.end), ' ')}
            <span className="o-lg-tag" data-tone={y.status === 'closed' ? 'info' : 'ok'}>
              {label(lk(`year.status.${y.status}`))}
            </span>
          </h2>
          <div className="o-lg-yearbar">
            {y.status === 'open' && mayClose && (
              <button type="button" className="o-btn o-btn--secondary" onClick={() => onDialog({ kind: 'close', yearId: y.id })}>
                {label(lk('year.close'))}
              </button>
            )}
            {y.status === 'closed' && owner && (
              <>
                <button type="button" className="o-btn o-btn--secondary" onClick={() => onDialog({ kind: 'reopen', yearId: y.id, start: y.start })}>
                  {label(lk('year.reopen'))}
                </button>
                <span className="o-pf-note">{label(lk('year.reopenHint'))}</span>
              </>
            )}
          </div>
          <div className="o-pf-scroll">
            <table className="o-list o-pf-table" aria-label={`${label(lk('periods.title'))} ${formatDateValue(y.start)}`}>
              <thead>
                <tr>
                  <th>{label(lk('periods.month'))}</th>
                  <th>{label(lk('periods.status'))}</th>
                  <th data-num>{label(lk('periods.entries'))}</th>
                  <th data-num>{label(lk('periods.unnumbered'))}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {y.rows
                  .sort((a, b) => a.startDate.localeCompare(b.startDate))
                  .map((p) => {
                    const m = monthOfPeriod(p);
                    const later = p.status === 'locked' ? laterLocked(periods, p) : [];
                    return (
                      <tr key={p.periodId} data-locked={p.status === 'locked' || undefined}>
                        <td>
                          {label(`compta:rapports.vat.months.${m.month}` as LabelKey)} {m.year}
                        </td>
                        <td>{label(lk(`periods.${p.status}`))}</td>
                        <td data-num>{p.entries}</td>
                        <td data-num>{p.unnumbered}</td>
                        <td>
                          {p.status === 'open' && mayClose && y.status === 'open' && (
                            <button type="button" className="o-btn o-btn--secondary" onClick={() => onDialog({ kind: 'lock', p })}>
                              {label(lk('periods.lock'))}
                            </button>
                          )}
                          {p.status === 'locked' && owner && y.status === 'open' && (
                            <>
                              <button type="button" className="o-btn o-btn--secondary" disabled={later.length > 0 || paused} onClick={() => onDialog({ kind: 'unlock', p })}>
                                {label(lk('periods.unlock'))}
                              </button>
                              {later.length > 0 && <span className="o-pf-note"> {label(lk('periods.unlockLater'))}</span>}
                              {paused && later.length === 0 && <span className="o-pf-note"> {label(lk('periods.unlockPaused'))}</span>}
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </>
  );
}

// ---- checks ------------------------------------------------------------------------------------------------------

function PartnerChecks({ kind }: { kind: 'customer' | 'supplier' }) {
  const label = useLabel();
  const q = useOp(ledgerPartnerChecks, { kind, asOf: null });
  const rows = (q.data ?? []).filter((r) => r.diffCentimes !== 0);
  return (
    <div className="o-lg-drill">
      {q.isPending && <Loading rows={2} />}
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && rows.length === 0 && <p className="o-pf-note">{label(lk('checks.partnersClean'))}</p>}
      {rows.length > 0 && (
        <table className="o-list o-pf-table" aria-label={label(lk(`checks.partners.${kind}`))}>
          <thead>
            <tr>
              <th>{label(lk(`checks.partners.${kind}`))}</th>
              <th data-num>{label(lk('checks.expected'))}</th>
              <th data-num>{label(lk('checks.actual'))}</th>
              <th data-num>{label(lk('checks.diff'))}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.partnerId}>
                <td>{r.partnerName}</td>
                <td data-num>
                  <Money centimes={r.expectedCentimes} />
                </td>
                <td data-num>
                  <Money centimes={r.actualCentimes} />
                </td>
                <td data-num data-strong>
                  <Money centimes={r.diffCentimes} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function CheckRows({ checks }: { checks: Pick<Check, 'code' | 'label' | 'expectedCentimes' | 'actualCentimes' | 'diffCentimes' | 'blocking'>[] }) {
  const label = useLabel();
  return (
    <table className="o-list o-pf-table o-lg-checks" aria-label={label(lk('checks.title'))}>
      <thead>
        <tr>
          <th>{label(lk('checks.check'))}</th>
          <th data-num>{label(lk('checks.expected'))}</th>
          <th data-num>{label(lk('checks.actual'))}</th>
          <th data-num>{label(lk('checks.diff'))}</th>
          <th>{label(lk('checks.state'))}</th>
        </tr>
      </thead>
      <tbody>
        {checks.map((c) => {
          const tone = checkTone(c);
          return (
            <tr key={c.code} data-tone={tone}>
              <td>{c.label}</td>
              <td data-num>
                <Money centimes={c.expectedCentimes} />
              </td>
              <td data-num>
                <Money centimes={c.actualCentimes} />
              </td>
              <td data-num data-strong={c.diffCentimes !== 0 || undefined}>
                <Money centimes={c.diffCentimes} />
              </td>
              <td>
                <span className="o-lg-tag" data-tone={tone}>
                  {label(lk(`checks.tone.${tone}`))}
                </span>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function ChecksSection() {
  const label = useLabel();
  // today only: a check "as of the end of a closed year" is red by design (the year-end zeroing), so no date is offered
  const q = useOp(ledgerChecks, { asOf: null });
  const [drill, setDrill] = useState<'customer' | 'supplier' | null>(null);
  const bad = (q.data ?? []).filter((c) => checkTone(c) === 'bad').length;
  return (
    <section className="o-pf-band" aria-label={label(lk('checks.title'))}>
      <h2 className="o-pf-band__title">{label(lk('checks.title'))}</h2>
      <p className="o-pf-note" role="status">
        {q.data ? label(lk(bad === 0 ? 'checks.allGood' : 'checks.someBad')) : ''}
        {q.data && bad > 0 ? ` (${bad})` : ''}
      </p>
      <QueryBody q={q} empty={label(lk('checks.empty'))}>
        <div className="o-pf-scroll">
          <CheckRows checks={q.data ?? []} />
        </div>
        <div className="o-lg-yearbar">
          {(['customer', 'supplier'] as const).map((kind) => (
            <button key={kind} type="button" className="o-btn o-btn--secondary" aria-pressed={drill === kind} onClick={() => setDrill(drill === kind ? null : kind)}>
              {label(lk(`checks.partners.${kind}`))}
            </button>
          ))}
        </div>
        {drill && <PartnerChecks kind={drill} />}
      </QueryBody>
    </section>
  );
}

// ---- account picker (by code) -------------------------------------------------------------------------------------

function AccountCode({ id, value, onChange, accounts, invalid, classes }: { id: string; value: string; onChange: (code: string) => void; accounts: Account[]; invalid?: boolean; classes?: string }) {
  return (
    <>
      <input id={id} className="o-field__input" list={`${id}-l`} dir="ltr" aria-invalid={invalid || undefined} value={value} onChange={(e) => onChange(e.target.value.trim())} />
      <datalist id={`${id}-l`}>
        {accounts
          .filter((a) => !a.isGroup && a.active && (!classes || classes.includes(a.code[0]!)))
          .map((a) => (
            <option key={a.id} value={a.code}>
              {a.name}
            </option>
          ))}
      </datalist>
    </>
  );
}

// ---- activation wizard --------------------------------------------------------------------------------------------

const STEPS = ['start', 'modes', 'accounts', 'dryrun', 'live'] as const;
type Step = (typeof STEPS)[number];

function ActivationDialog({ settings, onClose }: { settings: Settings; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useLedgerWrite();
  const ids = useId();
  const accountsQ = useOp(ledgerAccounts, {});
  const rulesQ = useOp(ledgerRules, {});
  const [step, setStep] = useState<Step>('start');
  const [booksStart, setBooksStart] = useState<string | null>(settings.booksStart);
  const [recoversVat, setRecoversVat] = useState<boolean | null>(null);
  const [stock, setStock] = useState(settings.stockPosting);
  const [regime, setRegime] = useState(settings.vatRegime);
  const [period, setPeriod] = useState(settings.vatPeriod);
  const [expenseCode, setExpenseCode] = useState('');
  const [deductible, setDeductible] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const [dry, setDry] = useState<{ busy: boolean; result: Activation | null; refusal: LedgerRefusal | null; key: string | null }>({ busy: false, result: null, refusal: null, key: null });
  const accounts = useMemo(() => accountsQ.data ?? [], [accountsQ.data]);
  const rule = (rulesQ.data ?? []).find((r) => r.key === 'expense_default' && r.scopeType === null);
  const paramKey = `${booksStart}|${recoversVat}|${stock}|${regime}|${period}`;
  const dryOk = dry.result?.ok === true && dry.key === paramKey;
  const idx = STEPS.indexOf(step);

  async function next() {
    setProblem(null);
    if (step === 'start') {
      if (!isFirstOfMonth(booksStart)) return setProblem('booksStart');
      if (recoversVat === null) return setProblem('recoversVat');
      return setStep('modes');
    }
    if (step === 'modes') {
      const fields = settingsPatch(settings, { stockPosting: stock, vatRegime: regime, vatPeriod: period });
      if (Object.keys(fields).length > 0) {
        const ok = await w.run(() => client.callOp(ledgerSettingsSave, { fields }), undefined, lk('wizard.saved'));
        if (!ok) return;
      }
      return setStep('accounts');
    }
    if (step === 'accounts') {
      if (expenseCode) {
        const a = accounts.find((x) => x.code === expenseCode);
        if (!a || a.isGroup || !a.active) return setProblem('account');
        const ok = await w.run(() => client.callOp(ledgerRuleSave, { key: 'expense_default', scopeType: null, scopeId: null, vatRateBp: null, accountId: a.id, vatDeductible: deductible }), undefined, lk('wizard.saved'));
        if (!ok) return;
      }
      return setStep('dryrun');
    }
    if (step === 'dryrun') setStep('live');
  }

  async function runDry() {
    if (!isFirstOfMonth(booksStart) || recoversVat === null || dry.busy) return;
    const key = paramKey;
    setDry({ busy: true, result: null, refusal: null, key: null });
    try {
      const result = await client.callOp(ledgerActivateCheck, { booksStart, recoversVat });
      setDry({ busy: false, result, refusal: null, key });
    } catch (e) {
      setDry({ busy: false, result: null, refusal: refusalFrom(e), key: null });
    }
  }

  function goLive() {
    if (!isFirstOfMonth(booksStart) || recoversVat === null || !dryOk) return;
    void w.run((clientEventId) => client.callOp(ledgerActivate, { clientEventId, booksStart, recoversVat }), onClose, lk('wizard.liveDone'));
  }

  const last = step === 'live';
  return (
    <Dialog
      title={label(lk('wizard.title'))}
      onClose={w.busy ? () => undefined : onClose}
      buttons={[
        ...(last ? [{ label: w.retryable ? label(lk('retry')) : label(lk('wizard.goLive')), primary: true, disabled: w.locked || !dryOk || w.refusal?.code === 'ledger_cli_required', onClick: goLive }] : [{ label: label(lk('wizard.next')), primary: true, disabled: w.locked || dry.busy || (step === 'dryrun' && !dryOk), onClick: () => void next() }]),
        ...(idx > 0 ? [{ label: label(lk('wizard.back')), disabled: w.locked || dry.busy, onClick: () => setStep(STEPS[idx - 1]!) }] : []),
        { label: label(lk('cancel')), disabled: w.busy, onClick: onClose },
      ]}
    >
      <div className="o-money o-lg-wizard">
        <ol className="o-lg-steps" aria-label={label(lk('wizard.steps'))}>
          {STEPS.map((s, i) => (
            <li key={s} aria-current={s === step ? 'step' : undefined} data-done={i < idx || undefined}>
              {cat(i + 1, '. ', label(lk(`wizard.step.${s}`)))}
            </li>
          ))}
        </ol>
        {step === 'start' && (
          <>
            <p className="o-dialog__text">{label(lk('wizard.startBody'))}</p>
            <Field id={`${ids}-b`} labelKey={lk('wizard.booksStart')}>
              <DateInput id={`${ids}-b`} value={booksStart} onChange={setBooksStart} invalid={problem === 'booksStart'} required />
            </Field>
            <fieldset className="o-lg-radios" aria-invalid={problem === 'recoversVat' || undefined}>
              <legend>{label(lk('wizard.recoversVat'))}</legend>
              {[true, false].map((v) => (
                <label key={String(v)}>
                  <input type="radio" name={`${ids}-v`} checked={recoversVat === v} onChange={() => setRecoversVat(v)} /> {label(lk(v ? 'yes' : 'no'))}
                </label>
              ))}
            </fieldset>
          </>
        )}
        {step === 'modes' && (
          <>
            <Field id={`${ids}-s`} labelKey={lk('settings.stockPosting')}>
              <select id={`${ids}-s`} className="o-field__input" value={stock} onChange={(e) => setStock(e.target.value as Settings['stockPosting'])}>
                {(['monthly', 'per_move'] as const).map((v) => (
                  <option key={v} value={v}>
                    {label(lk(`settings.stockPostingValue.${v}`))}
                  </option>
                ))}
              </select>
            </Field>
            <Field id={`${ids}-r`} labelKey={lk('settings.vatRegime')}>
              <select id={`${ids}-r`} className="o-field__input" value={regime} onChange={(e) => setRegime(e.target.value as Settings['vatRegime'])}>
                {(['encaissement', 'debit'] as const).map((v) => (
                  <option key={v} value={v}>
                    {label(lk(`settings.vatRegimeValue.${v}`))}
                  </option>
                ))}
              </select>
            </Field>
            <Field id={`${ids}-p`} labelKey={lk('settings.vatPeriod')}>
              <select id={`${ids}-p`} className="o-field__input" value={period} onChange={(e) => setPeriod(e.target.value as Settings['vatPeriod'])}>
                {(['monthly', 'quarterly'] as const).map((v) => (
                  <option key={v} value={v}>
                    {label(lk(`settings.vatPeriodValue.${v}`))}
                  </option>
                ))}
              </select>
            </Field>
          </>
        )}
        {step === 'accounts' && (
          <>
            <p className="o-dialog__text">{label(lk('wizard.accountsBody'))}</p>
            <Field id={`${ids}-e`} labelKey={lk('wizard.expenseAccount')}>
              <AccountCode id={`${ids}-e`} value={expenseCode} onChange={setExpenseCode} accounts={accounts} classes="6" invalid={problem === 'account'} />
            </Field>
            {rule && (
              <p className="o-pf-note">
                {label(lk('wizard.expenseCurrent'))} <span dir="ltr">{rule.accountCode}</span>
              </p>
            )}
            <label className="o-lg-check">
              <input type="checkbox" checked={!deductible} onChange={(e) => setDeductible(!e.target.checked)} /> {label(lk('wizard.vatNotDeductible'))}
            </label>
            <p className="o-pf-note">{label(lk('wizard.perCategoryLater'))}</p>
          </>
        )}
        {step === 'dryrun' && (
          <>
            <p className="o-dialog__text">{label(lk('wizard.dryBody'))}</p>
            {dry.refusal?.code !== 'ledger_cli_required' && (
              <button type="button" className="o-btn o-btn--secondary" disabled={dry.busy} onClick={() => void runDry()}>
                {label(lk(dry.result ? 'wizard.dryAgain' : 'wizard.dryRun'))}
              </button>
            )}
            {dry.busy && <p role="status">{label(lk('wizard.dryWorking'))}</p>}
            <RefusalBox refusal={dry.refusal} />
            {dry.result && <DryResult r={dry.result} stale={dry.key !== paramKey} />}
          </>
        )}
        {step === 'live' && (
          <>
            <p className="o-dialog__text">{label(lk('wizard.liveBody'))}</p>
            {dry.result && !dryOk && <p className="o-money__refusal">{label(lk('wizard.dryNotOk'))}</p>}
          </>
        )}
        {problem && (
          <p className="o-money__refusal" role="alert">
            {label(lk(`wizard.problem.${problem}`))}
          </p>
        )}
        {w.busy && <p role="status">{label(lk('working'))}</p>}
        <RefusalBox refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

function DryResult({ r, stale }: { r: Activation; stale: boolean }) {
  const label = useLabel();
  const checks = r.checks.length ? r.checks.map((c) => ({ code: c.code, label: c.label, expectedCentimes: c.expected, actualCentimes: c.actual, diffCentimes: c.diff, blocking: c.blocking ?? true })) : [];
  return (
    <div className="o-lg-dry" data-ok={r.ok} data-stale={stale || undefined}>
      <p role="status" className={r.ok ? 'o-lg-ok' : 'o-money__refusal'}>
        {label(lk(r.ok ? 'wizard.dryOk' : 'wizard.dryBad'))}
        {stale ? ` ${label(lk('wizard.dryStale'))}` : ''}
      </p>
      <dl className="o-lg-facts">
        <dt>{label(lk('wizard.booksStart'))}</dt>
        <dd>{formatDateValue(r.booksStart)}</dd>
        <dt>{label(lk('wizard.carryEntries'))}</dt>
        <dd>{r.carryInEntries}</dd>
        <dt>{label(lk('wizard.replayed'))}</dt>
        <dd>{r.eventsReplayed}</dd>
      </dl>
      <h3>{label(lk('wizard.carryTitle'))}</h3>
      {r.carryInTotals.length === 0 ? (
        <Empty help={label(lk('wizard.carryEmpty'))} />
      ) : (
        <div className="o-pf-scroll">
          <table className="o-list o-pf-table" aria-label={label(lk('wizard.carryTitle'))}>
            <thead>
              <tr>
                <th>{label(lk('balance.account'))}</th>
                <th data-num>{label(lk('entries.debit'))}</th>
                <th data-num>{label(lk('entries.credit'))}</th>
              </tr>
            </thead>
            <tbody>
              {r.carryInTotals.map((t) => (
                <tr key={t.account}>
                  <td>
                    <span dir="ltr">{t.account}</span> {t.name}
                  </td>
                  <td data-num>{t.debit !== 0 && <Money centimes={t.debit} />}</td>
                  <td data-num>{t.credit !== 0 && <Money centimes={t.credit} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h3>{label(lk('checks.title'))}</h3>
      <div className="o-pf-scroll">
        <CheckRows checks={checks} />
      </div>
    </div>
  );
}

// ---- key choices (settings and rules) -----------------------------------------------------------------------------

function SettingsDialog({ settings, onClose }: { settings: Settings; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useLedgerWrite();
  const ids = useId();
  const [d, setD] = useState({
    stockPosting: settings.stockPosting,
    vatRegime: settings.vatRegime,
    vatPeriod: settings.vatPeriod,
    instrumentVatDate: settings.instrumentVatDate,
    prorata: percentText(settings.vatProrataBp),
    advance: percentText(settings.advanceVatRateBp),
    penalty: settings.penaltyVatDue,
  });
  const [bad, setBad] = useState<string | null>(null);
  function submit() {
    const prorata = parsePercentBp(d.prorata);
    const advance = parsePercentBp(d.advance);
    if (prorata === null) return setBad('prorata');
    if (advance === null) return setBad('advance');
    setBad(null);
    const fields = settingsPatch(settings, { stockPosting: d.stockPosting, vatRegime: d.vatRegime, vatPeriod: d.vatPeriod, instrumentVatDate: d.instrumentVatDate, vatProrataBp: prorata, advanceVatRateBp: advance, penaltyVatDue: d.penalty });
    if (Object.keys(fields).length === 0) return onClose();
    void w.run(() => client.callOp(ledgerSettingsSave, { fields }), onClose);
  }
  const select = <K extends 'stockPosting' | 'vatRegime' | 'vatPeriod' | 'instrumentVatDate'>(key: K, values: readonly Settings[K][]) => (
    <Field id={`${ids}-${key}`} labelKey={lk(`settings.${key}`)}>
      <select id={`${ids}-${key}`} className="o-field__input" value={d[key]} onChange={(e) => setD((x) => ({ ...x, [key]: e.target.value }))}>
        {values.map((v) => (
          <option key={v} value={v}>
            {label(lk(`settings.${key}Value.${v}`))}
          </option>
        ))}
      </select>
    </Field>
  );
  return (
    <Dialog
      title={label(lk('settings.editTitle'))}
      onClose={w.busy ? () => undefined : onClose}
      buttons={[
        { label: label(w.retryable ? lk('retry') : lk('save')), primary: true, disabled: w.locked, onClick: submit },
        { label: label(lk('cancel')), disabled: w.busy, onClick: onClose },
      ]}
    >
      <div className="o-money">
        {select('stockPosting', ['monthly', 'per_move'])}
        {select('vatRegime', ['encaissement', 'debit'])}
        {select('vatPeriod', ['monthly', 'quarterly'])}
        {select('instrumentVatDate', ['cleared', 'recorded'])}
        <Field id={`${ids}-pr`} labelKey={lk('settings.prorata')}>
          <input id={`${ids}-pr`} className="o-field__input" inputMode="decimal" dir="ltr" aria-invalid={bad === 'prorata' || undefined} value={d.prorata} onChange={(e) => setD((x) => ({ ...x, prorata: e.target.value }))} />
        </Field>
        <Field id={`${ids}-ad`} labelKey={lk('settings.advance')}>
          <input id={`${ids}-ad`} className="o-field__input" inputMode="decimal" dir="ltr" aria-invalid={bad === 'advance' || undefined} value={d.advance} onChange={(e) => setD((x) => ({ ...x, advance: e.target.value }))} />
        </Field>
        <label className="o-lg-check">
          <input type="checkbox" checked={d.penalty} onChange={(e) => setD((x) => ({ ...x, penalty: e.target.checked }))} /> {label(lk('settings.penalty'))}
        </label>
        {bad && (
          <p className="o-money__refusal" role="alert">
            {label(lk(`settings.invalid.${bad}`))}
          </p>
        )}
        {w.busy && <p role="status">{label(lk('working'))}</p>}
        <RefusalBox refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

type Rule = OpOutput<typeof ledgerRules>[number];
function RuleDialog({ rule, onClose }: { rule: Rule; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useLedgerWrite();
  const ids = useId();
  const accountsQ = useOp(ledgerAccounts, {});
  const [code, setCode] = useState(rule.accountCode);
  const [deductible, setDeductible] = useState(rule.vatDeductible);
  const [bad, setBad] = useState(false);
  const accounts = accountsQ.data ?? [];
  function submit() {
    const a = accounts.find((x) => x.code === code);
    if (!a || a.isGroup || !a.active) return setBad(true);
    setBad(false);
    void w.run(() => client.callOp(ledgerRuleSave, { key: rule.key, scopeType: rule.scopeType, scopeId: rule.scopeId, vatRateBp: rule.vatRateBp, accountId: a.id, vatDeductible: deductible }), onClose);
  }
  return (
    <Dialog
      title={label(lk('rules.editTitle'))}
      onClose={w.busy ? () => undefined : onClose}
      centered
      buttons={[
        { label: label(w.retryable ? lk('retry') : lk('save')), primary: true, disabled: w.locked || accountsQ.isPending, onClick: submit },
        { label: label(lk('cancel')), disabled: w.busy, onClick: onClose },
      ]}
    >
      <div className="o-money">
        <p className="o-dialog__text" dir="ltr">
          {rule.key}
        </p>
        <Field id={`${ids}-a`} labelKey={lk('rules.account')}>
          <AccountCode id={`${ids}-a`} value={code} onChange={setCode} accounts={accounts} invalid={bad} />
        </Field>
        {(rule.key.startsWith('purchase_') || rule.key === 'expense_default') && (
          <label className="o-lg-check">
            <input type="checkbox" checked={!deductible} onChange={(e) => setDeductible(!e.target.checked)} /> {label(lk('wizard.vatNotDeductible'))}
          </label>
        )}
        {bad && (
          <p className="o-money__refusal" role="alert">
            {label(lk('wizard.problem.account'))}
          </p>
        )}
        {w.busy && <p role="status">{label(lk('working'))}</p>}
        <RefusalBox refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

function ChoicesSection({ settings, onDialog }: { settings: Settings; onDialog: (d: Dlg) => void }) {
  const label = useLabel();
  const granted = usePermissions();
  const setup = granted.has('ledger.setup');
  const rules = useOp(ledgerRules, {});
  const rows: [string, string][] = [
    ['stockPosting', label(lk(`settings.stockPostingValue.${settings.stockPosting}`))],
    ['vatRegime', label(lk(`settings.vatRegimeValue.${settings.vatRegime}`))],
    ['vatPeriod', label(lk(`settings.vatPeriodValue.${settings.vatPeriod}`))],
    ['instrumentVatDate', label(lk(`settings.instrumentVatDateValue.${settings.instrumentVatDate}`))],
    ['prorata', `${percentText(settings.vatProrataBp)} %`],
    ['advance', `${percentText(settings.advanceVatRateBp)} %`],
  ];
  return (
    <section className="o-pf-band" aria-label={label(lk('settings.title'))}>
      <h2 className="o-pf-band__title">{label(lk('settings.title'))}</h2>
      <dl className="o-lg-facts">
        {rows.flatMap(([k, v]) => [<dt key={`${k}-t`}>{label(lk(`settings.${k}`))}</dt>, <dd key={`${k}-d`}>{v}</dd>])}
      </dl>
      {setup && (
        <button type="button" className="o-btn o-btn--secondary" onClick={() => onDialog({ kind: 'settings' })}>
          {label(lk('settings.edit'))}
        </button>
      )}
      <h3>{label(lk('rules.title'))}</h3>
      <QueryBody q={rules} empty={label(lk('rules.empty'))}>
        <div className="o-pf-scroll">
          <table className="o-list o-pf-table" aria-label={label(lk('rules.title'))}>
            <thead>
              <tr>
                <th>{label(lk('rules.key'))}</th>
                <th>{label(lk('rules.account'))}</th>
                <th>{label(lk('rules.vat'))}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(rules.data ?? []).map((r) => (
                <tr key={r.id}>
                  <td dir="ltr">{r.key}</td>
                  <td dir="ltr">{r.accountCode}</td>
                  <td>{r.vatDeductible ? '' : label(lk('rules.notDeductible'))}</td>
                  <td>
                    {setup && (
                      <button type="button" className="o-btn o-btn--link" aria-label={`${label(lk('chart.edit'))} ${r.key}`} onClick={() => onDialog({ kind: 'rule', ruleId: r.id })}>
                        {label(lk('chart.edit'))}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </QueryBody>
    </section>
  );
}

// ---- the page --------------------------------------------------------------------------------------------------------

export function Verrouillage() {
  const label = useLabel();
  const client = useApiClient();
  const owner = useIsOwner();
  const settings = useOp(ledgerSettings, {});
  const live = settings.data?.live === true;
  const paused = settings.data?.paused === true;
  const periods = useOp(ledgerPeriods, {}, { enabled: live || paused });
  const rules = useOp(ledgerRules, {});
  const [dialog, setDialog] = useState<Dlg | null>(null);
  const close = () => setDialog(null);
  const s = settings.data;

  let state: ReactNode = null;
  if (s) {
    const key = live ? 'status.live' : paused ? 'status.paused' : 'status.off';
    state = (
      <div className="o-lg-state" data-state={live ? 'live' : paused ? 'paused' : 'off'} role="status">
        <p>
          {label(lk(key))}
          {s.booksStart ? ` ${label(lk('status.since'))} ${formatDateValue(s.booksStart)}` : ''}
        </p>
        <div className="o-lg-yearbar">
          {live && owner && (
            <button type="button" className="o-btn o-btn--secondary" onClick={() => setDialog({ kind: 'pause' })}>
              {label(lk('pause.action'))}
            </button>
          )}
          {paused && owner && (
            <button type="button" className="o-btn o-btn--primary" onClick={() => setDialog({ kind: 'resume' })}>
              {label(lk('resume.action'))}
            </button>
          )}
          {!live && !paused && owner && (
            <button type="button" className="o-btn o-btn--primary" onClick={() => setDialog({ kind: 'activate' })}>
              {label(lk('wizard.open'))}
            </button>
          )}
        </div>
        {!owner && !live && <p className="o-pf-note">{label(lk(paused ? 'resume.ownerOnly' : 'wizard.ownerOnly'))}</p>}
      </div>
    );
  }

  const dlg = (() => {
    if (!dialog || !s) return null;
    switch (dialog.kind) {
      case 'lock': {
        const m = monthOfPeriod(dialog.p);
        const name = `${label(`compta:rapports.vat.months.${m.month}` as LabelKey)} ${m.year}`;
        return <ConfirmDialog title={label(lk('periods.lockTitle'))} body={`${label(lk('periods.lockBody'))} (${name})`} confirm={label(lk('periods.lock'))} call={(clientEventId) => client.callOp(ledgerPeriodLock, { clientEventId, year: m.year, month: m.month })} onClose={close} />;
      }
      case 'unlock': {
        const m = monthOfPeriod(dialog.p);
        const name = `${label(`compta:rapports.vat.months.${m.month}` as LabelKey)} ${m.year}`;
        return (
          <ConfirmDialog
            title={label(lk('periods.unlockTitle'))}
            body={`${label(lk('periods.unlockBody'))} (${name})`}
            confirm={label(lk('periods.unlock'))}
            reason
            call={(clientEventId, reason) => client.callOp(ledgerPeriodUnlock, { clientEventId, year: m.year, month: m.month, reason })}
            onClose={close}
          />
        );
      }
      case 'close':
        return <YearCloseDialog yearId={dialog.yearId} onClose={close} />;
      case 'reopen':
        return (
          <ConfirmDialog
            title={label(lk('year.reopenTitle'))}
            body={label(lk('year.reopenBody'))}
            confirm={label(lk('year.reopen'))}
            reason
            call={(clientEventId, reason) => client.callOp(ledgerYearReopen, { clientEventId, fiscalYearId: dialog.yearId, reason })}
            onClose={close}
          />
        );
      case 'pause':
        return <ConfirmDialog title={label(lk('pause.title'))} body={label(lk('pause.body'))} confirm={label(lk('pause.action'))} call={() => client.callOp(ledgerPause, {})} onClose={close} />;
      case 'resume':
        return <ConfirmDialog title={label(lk('resume.title'))} body={label(lk('resume.body'))} confirm={label(lk('resume.action'))} call={(clientEventId) => client.callOp(ledgerResume, { clientEventId })} onClose={close} />;
      case 'activate':
        return <ActivationDialog settings={s} onClose={close} />;
      case 'settings':
        return <SettingsDialog settings={s} onClose={close} />;
      case 'rule': {
        const r = (rules.data ?? []).find((x) => x.id === dialog.ruleId);
        return r ? <RuleDialog rule={r} onClose={close} /> : null;
      }
    }
  })();

  return (
    <LedgerPage note={lk('lock.note')}>
      {settings.isPending && <Loading rows={3} />}
      {settings.isError && <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />}
      {state}
      {s && (live || paused) && (
        <>
          <QueryBody q={periods} empty={label(lk('periods.empty'))}>
            <PeriodsSection periods={periods.data ?? []} paused={paused} onDialog={setDialog} />
          </QueryBody>
          <ChecksSection />
        </>
      )}
      {s && <ChoicesSection settings={s} onDialog={setDialog} />}
      {dlg}
    </LedgerPage>
  );
}
