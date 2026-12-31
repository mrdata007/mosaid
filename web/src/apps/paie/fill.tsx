// Paie › "Saisir" one person's month (payroll.run_fill, payroll.prepare, no PIN). What the dialog offers follows how
// the person is paid in the run month (payroll.employee_profile: the pay terms in effect on the 1st) and where the
// run reads the time: Pointage, the validated timesheets, or typed here. RH may switch one person to typed time
// for this month (a reason is required and logged), split overtime by premium, type paid days, bonuses, refunds
// and advances taken back, the employee share of a health insurance (0974), and acknowledge the warnings that need
// it. A fill replaces the whole object: what the dialog sends is everything RH means for the person, plus every typed
// field it does not show, sent back as it was (FillDraft.kept). Nothing is computed here: Calculer does it.
import { isPayrollOp, payrollAdvancesList, payrollEmployeeProfile, payrollRubricsList, payrollRunFill } from '@erp/contract';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../../api/query';
import { formatMoney } from '../../i18n/format';
import { Dialog } from '../../views/dialog/Dialog';
import { parseMoney } from '../../views/form/parse';
import { ErrorState, Loading, useToast } from '../../views/states/states';
import { InfoHint } from '../../views/info/InfoHint';
import {
  draftOf,
  fillShape,
  OVERTIME_BUCKETS,
  partialMonth,
  refusalOf,
  RELOAD_AFTER,
  timeRead,
  typedOf,
  typedRubrics,
  type FillDraft,
  type FillProblem,
  type PayBasis,
  type Person,
  type RefusalCode,
  type Rubric,
  type Run,
  type TimeSource,
  type Typed,
  looksAbsentAllMonth,
} from './logic';
import { formatQty, RefusalLine, useCount, useHours } from './ui';

/**
 * One event id per body: a lost answer sent again with the same body reuses the id (the server answers the first
 * result), a changed body gets a new one.
 */
export function useEventFor() {
  const last = useRef<{ body: string; id: string } | null>(null);
  return (body: object): string => {
    const key = JSON.stringify(body);
    if (last.current?.body !== key) last.current = { body: key, id: crypto.randomUUID() };
    return last.current.id;
  };
}

/**
 * Reads again only what a payroll write can change: the payroll.* queries (runs, the run, the person's pay profile,
 * the rubrics), never the rest of the cache.
 */
export function invalidatePayroll(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && isPayrollOp(q.queryKey[0]) });
}

/** A write of this app: busy guard, refusal kept on screen, toast and reload on success. */
export function useWrite() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<RefusalCode | null>(null);
  async function run(write: () => Promise<unknown>, done: string | null, onDone: () => void) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      await write();
      await invalidatePayroll(queryClient);
      if (done) toast.success(done);
      onDone();
    } catch (e) {
      const r = refusalOf(e);
      setRefusal(r);
      if (RELOAD_AFTER.includes(r)) await invalidatePayroll(queryClient);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return { busy, refusal, run, clear: () => setRefusal(null) };
}

/** The first day of the run month, as the pay terms' valid_from compares. */
const monthStart = (run: Pick<Run, 'year' | 'month'>) => `${run.year}-${String(run.month).padStart(2, '0')}-01`;

/** `help` stays written (an instruction, a limit); `info`, a pure explanation, opens from the "i" (2026-12-18). */
function Field({ id, label, help, info, children, bad }: { id: string; label: string; help?: string; info?: string; children: ReactNode; bad?: boolean }) {
  const name = (
    <label className="o-field__label" htmlFor={id}>
      {label}
    </label>
  );
  return (
    <div className="o-field o-pa-field" data-bad={bad || undefined}>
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

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="o-pa-fieldset">
      <legend className="o-pa-fieldset__title">{title}</legend>
      {children}
    </fieldset>
  );
}

/** A short text input for numbers (left to right in Arabic too). */
function NumberInput({ id, value, onChange, bad, mode = 'decimal' }: { id: string; value: string; onChange: (v: string) => void; bad?: boolean; mode?: 'decimal' | 'numeric' }) {
  return <input id={id} className="o-field__input o-pa-num-input" dir="ltr" inputMode={mode} autoComplete="off" aria-invalid={bad || undefined} value={value} onChange={(e) => onChange(e.target.value)} />;
}

const EMPTY_LINE = { rubric: '', amount: '' };

/** Bonuses / refunds: a rubric and an amount per line. */
function Lines({ id, label, rubrics, lines, onChange, bad }: { id: string; label: string; rubrics: { code: string; label: string }[]; lines: FillDraft['variables']; onChange: (l: FillDraft['variables']) => void; bad: boolean }) {
  const { t } = useTranslation('paie');
  const set = (i: number, patch: Partial<FillDraft['variables'][number]>) => onChange(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  return (
    <div className="o-pa-lines">
      {lines.map((l, i) => (
        <div key={i} className="o-pa-lines__row" role="group" aria-label={t('fill.lineN', { label, n: i + 1 })}>
          <select className="o-field__input" aria-label={t('fill.rubric')} aria-invalid={(bad && !l.rubric) || undefined} value={l.rubric} onChange={(e) => set(i, { rubric: e.target.value })}>
            <option value="">{t('fill.pickRubric')}</option>
            {rubrics.map((r) => (
              <option key={r.code} value={r.code}>
                {r.label}
              </option>
            ))}
          </select>
          <input id={`${id}-${i}`} className="o-field__input o-pa-num-input" dir="ltr" inputMode="decimal" aria-label={t('fill.amountDh')} aria-invalid={bad || undefined} value={l.amount} onChange={(e) => set(i, { amount: e.target.value })} />
          <button type="button" className="o-btn o-btn--secondary o-pa-remove" aria-label={t('fill.removeLine', { n: i + 1 })} onClick={() => onChange(lines.filter((_, j) => j !== i))}>
            {t('fill.remove')}
          </button>
        </div>
      ))}
      {rubrics.length > 0 ? (
        <button type="button" className="o-btn o-btn--secondary" onClick={() => onChange([...lines, { ...EMPTY_LINE }])}>
          {t('fill.addLine', { label })}
        </button>
      ) : (
        <p className="o-pa-help">{t('fill.noRubric')}</p>
      )}
    </div>
  );
}

/** What the last compute read from Pointage / the timesheets, in words. */
export function useTimeReadText() {
  const { t } = useTranslation('paie');
  const hours = useHours();
  const some = useCount();
  return (p: Pick<Person, 'source'>): string | null => {
    const r = timeRead(p);
    if (!r) return null;
    if (r.kind === 'attendance') {
      const base = t('read.attendance', { days: some('days', r.fullDays), half: some('halfDays', r.halfDays) });
      return r.overtimeMinutes > 0 ? `${base} ${t('read.overtime', { hours: hours(r.overtimeMinutes) })}` : base;
    }
    if (r.kind === 'presence') {
      const base = t('read.presence', { days: some('days', r.fullDays), half: some('halfDays', r.halfDays) });
      return r.overtimeMinutes > 0 ? `${base} ${t('read.presenceOvertime', { hours: hours(r.overtimeMinutes) })}` : base;
    }
    if (r.kind === 'timesheets') return t('read.timesheets', { hours: hours(r.minutes), days: some('days', r.days) });
    if (r.kind === 'timesheets-ignored') return t('read.timesheetsIgnored');
    return t('read.manual');
  };
}

/** W4-3 (1020, C8/E3): the proration of a partial month, in words ("du 10/04 au 30/04 : 18 jours ouvrables …"). */
export function usePartialMonthText() {
  const { t, i18n } = useTranslation('paie');
  const some = useCount();
  const date = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language === 'ar' ? 'ar-MA' : 'fr-MA', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  return (p: Pick<Person, 'source'>): string | null => {
    const m = partialMonth(p);
    if (!m) return null;
    return t('read.partialMonth', { from: date(m.from), to: date(m.to), working: some('workingDays', m.workingDays), paid: formatQty(m.paidDays),
      month: formatQty(m.monthDays), absence: some('removedDays', m.absenceDays) });
  };
}

const PROBLEM_FIELD: Record<FillProblem, string> = {
  reason: 'reason', fullDays: 'fullDays', halfDays: 'halfDays', worked: 'worked', daysDeclared: 'daysDeclared', absenceDays: 'absenceDays',
  paidLeaveDays: 'paidLeaveDays', paidHolidayDays: 'paidHolidayDays', workedHolidayDays: 'workedHolidayDays', overtime: 'overtime', lineRubric: 'lines', lineAmount: 'lines', advanceRef: 'advances',
};

function FillForm({ run, person, basis, termsSource, onClose }: { run: Run; person: Person; basis: PayBasis; termsSource: TimeSource; onClose: () => void }) {
  const { t, i18n } = useTranslation('paie');
  const client = useApiClient();
  const id = useId();
  const eventFor = useEventFor();
  const write = useWrite();
  const rubricsQ = useOp(payrollRubricsList, {});
  const advancesQ = useOp(payrollAdvancesList, { employeeId: person.employeeId });
  const openAdvances = (advancesQ.data ?? []).filter((a) => a.status === 'active' && a.remainingCentimes > 0);
  const readText = useTimeReadText();
  const partialText = usePartialMonthText();
  const [d, setD] = useState<FillDraft>(() => draftOf(person.typed));
  const [problem, setProblem] = useState<FillProblem | null>(null);
  const set = (patch: Partial<FillDraft>) => (setD((x) => ({ ...x, ...patch })), setProblem(null), write.clear());
  const source = d.manual && termsSource !== 'manual' ? 'manual' : termsSource;
  const shape = fillShape(basis, source, d.dailyPresence);
  const label = (r: { labelFr: string; labelAr: string }) => (i18n.language === 'ar' && r.labelAr ? r.labelAr : r.labelFr);
  // 0974: an exempt allowance says so beside its name (read-only; its ceilings are legal parameters).
  const gainLabel = (r: Rubric) => (r.behaviour === 'exempt_allowance' ? t('fill.exemptTag', { name: label(r) }) : label(r));
  const { gains, refunds, deductions } = typedRubrics(rubricsQ.data ?? []);
  const codes = person.warnings.map((w) => w.code);
  const showCnssAck = codes.includes('no_cnss_number') || d.cnssMissingAck;
  const overtimeKey = shape.presenceSwitch && d.dailyPresence ? 'presence' : source;
  const showPartialAck = basis === 'mois' && (codes.includes('entered_in_month') || codes.includes('left_in_month') || codes.includes('partial_month_divisor') || d.partialMonthAck);
  const read = readText(person);
  const partial = basis === 'mois' ? partialText(person) : null;
  const bad = (f: string) => problem !== null && PROBLEM_FIELD[problem] === f;
  const verified = run.status === 'verifie';
  // C9 (art. 219): a day or hourly worker is paid a public holiday not worked only on a condition; said, never blocked.
  const holidayHint = basis !== 'mois' && d.paidHolidayDays.trim() !== '' && !/^0+([.,]0*)?$/.test(d.paidHolidayDays.trim());

  function submit() {
    const typed = typedOf(d, basis, termsSource, parseMoney);
    if (typeof typed === 'string') return setProblem(typed);
    const body = { runId: run.id, employeeId: person.employeeId, typed };
    void write.run(() => client.callOp(payrollRunFill, { ...body, clientEventId: eventFor(body) }), t('fill.saved'), onClose);
  }

  return (
    <Dialog
      title={t('fill.title', { name: person.displayName })}
      onClose={onClose}
      buttons={[
        { label: t('fill.save'), primary: true, disabled: write.busy, onClick: submit },
        { label: t('fill.cancel'), disabled: write.busy, onClick: onClose },
      ]}
    >
      <div className="o-pa-form">
        <p className="o-pa-note" data-tone="info">
          {t('fill.how', { basis: t(`basis.${basis}`), source: t(`source.${termsSource}`) })}
        </p>
        {verified && (
          <p className="o-pa-note" data-tone="warning">
            {t('fill.backToDraft')}
          </p>
        )}

        <Section title={t('fill.time')}>
          {read && termsSource !== 'manual' && <p className="o-pa-help">{t('fill.readLast', { read })}</p>}
          {termsSource !== 'manual' && (
            <>
              <label className="o-pa-check">
                <input type="checkbox" checked={d.manual} onChange={(e) => set({ manual: e.target.checked })} />
                <span>{t('fill.switchManual')}</span>
              </label>
              {shape.presenceSwitch && !d.manual && (
                <>
                  <label className="o-pa-check">
                    <input type="checkbox" checked={d.dailyPresence} onChange={(e) => set({ dailyPresence: e.target.checked })} />
                    <span>{t('fill.dailyPresence')}</span>
                  </label>
                  <p className="o-pa-help">{t('fill.dailyPresenceHelp')}</p>
                </>
              )}
              {d.manual && (
                <Field id={`${id}-reason`} label={t('fill.reason')} help={t('fill.reasonHelp')} bad={bad('reason')}>
                  <input id={`${id}-reason`} className="o-field__input" maxLength={300} aria-invalid={bad('reason') || undefined} value={d.reason} onChange={(e) => set({ reason: e.target.value })} />
                </Field>
              )}
            </>
          )}
          {shape.fullDays && (
            <div className="o-pa-pair">
              <Field id={`${id}-fd`} label={t('fill.fullDays')} bad={bad('fullDays')}>
                <NumberInput id={`${id}-fd`} mode="numeric" value={d.fullDays} bad={bad('fullDays')} onChange={(v) => set({ fullDays: v })} />
              </Field>
              <Field id={`${id}-hd`} label={t('fill.halfDays')} bad={bad('halfDays')}>
                <NumberInput id={`${id}-hd`} mode="numeric" value={d.halfDays} bad={bad('halfDays')} onChange={(v) => set({ halfDays: v })} />
              </Field>
            </div>
          )}
          {shape.workedMinutes && (
            <Field id={`${id}-wm`} label={t('fill.worked')} help={t('fill.hoursHelp')} bad={bad('worked')}>
              <NumberInput id={`${id}-wm`} value={d.worked} bad={bad('worked')} onChange={(v) => set({ worked: v })} />
            </Field>
          )}
          {shape.absenceDays && (
            <Field id={`${id}-ab`} label={t('fill.absenceDays')} help={t('fill.halfHelp')} bad={bad('absenceDays')}>
              <NumberInput id={`${id}-ab`} value={d.absenceDays} bad={bad('absenceDays')} onChange={(v) => set({ absenceDays: v })} />
              {looksAbsentAllMonth(d.absenceDays) && (
                <p className="o-pa-note" data-tone="info" role="status">
                  {t('fill.absentAllMonth')}
                </p>
              )}
            </Field>
          )}
          {shape.daysDeclared && (
            <Field id={`${id}-dd`} label={t('fill.daysDeclared')} help={t('fill.daysDeclaredHelp')} bad={bad('daysDeclared')}>
              <NumberInput id={`${id}-dd`} mode="numeric" value={d.daysDeclared} bad={bad('daysDeclared')} onChange={(v) => set({ daysDeclared: v })} />
            </Field>
          )}
          {basis === 'mois' && source === 'timesheets' && <p className="o-pa-help">{t('fill.monthlyTimesheets')}</p>}
          {partial && !d.partialMonthAck && <p className="o-pa-note" data-tone="info">{partial}</p>}
        </Section>

        <Section title={t('fill.paidDays')}>
          <div className="o-pa-pair">
            <Field id={`${id}-pl`} label={t('fill.paidLeaveDays')} bad={bad('paidLeaveDays')}>
              <NumberInput id={`${id}-pl`} value={d.paidLeaveDays} bad={bad('paidLeaveDays')} onChange={(v) => set({ paidLeaveDays: v })} />
            </Field>
            <Field id={`${id}-ph`} label={t('fill.paidHolidayDays')} bad={bad('paidHolidayDays')}>
              <NumberInput id={`${id}-ph`} value={d.paidHolidayDays} bad={bad('paidHolidayDays')} onChange={(v) => set({ paidHolidayDays: v })} />
            </Field>
          </div>
          {holidayHint && (
            <p className="o-pa-note" data-tone="warning" role="note">
              {t('fill.holidayEligibility')}
            </p>
          )}
          <Field id={`${id}-wh`} label={t('fill.workedHolidayDays')} help={t('fill.workedHolidayHelp')} info={t('fill.workedHolidayInfo')} bad={bad('workedHolidayDays')}>
            <NumberInput id={`${id}-wh`} value={d.workedHolidayDays} bad={bad('workedHolidayDays')} onChange={(v) => set({ workedHolidayDays: v })} />
          </Field>
          <p className="o-pa-help">{t('fill.halfHelp')}</p>
        </Section>

        <Section title={t('fill.overtime')}>
          <p className="o-pa-help">
            {t(`fill.overtimeHelp.${overtimeKey}`)}
            {(overtimeKey === 'presence' || overtimeKey === 'attendance') && <InfoHint label={t('fill.overtime')}>{t(`fill.overtimeInfo.${overtimeKey}`)}</InfoHint>}
          </p>
          <div className="o-pa-pair">
            {OVERTIME_BUCKETS.filter((b) => shape.overtime.includes(b)).map((b) => (
              <Field key={b} id={`${id}-ot-${b}`} label={t(`fill.bucket.${b}`)} bad={bad('overtime')}>
                <NumberInput id={`${id}-ot-${b}`} value={d.overtime[b]} bad={bad('overtime')} onChange={(v) => set({ overtime: { ...d.overtime, [b]: v } })} />
              </Field>
            ))}
          </div>
          <p className="o-pa-help">{t('fill.hoursHelp')}</p>
        </Section>

        <Section title={t('fill.bonuses')}>
          <Lines id={`${id}-var`} label={t('fill.bonus')} rubrics={gains.map((r) => ({ code: r.code, label: gainLabel(r) }))} lines={d.variables} bad={bad('lines')} onChange={(variables) => set({ variables })} />
          {refunds.length > 0 && (
            <Lines id={`${id}-ref`} label={t('fill.refund')} rubrics={refunds.map((r) => ({ code: r.code, label: label(r) }))} lines={d.refunds} bad={bad('lines')} onChange={(r) => set({ refunds: r })} />
          )}
          {refunds.length > 0 && <p className="o-pa-help">{t('fill.refundHelp')}</p>}
        </Section>

        {(deductions.length > 0 || d.deductions.length > 0) && (
          <Section title={t('fill.insurance')}>
            <Lines id={`${id}-ins`} label={t('fill.insuranceLine')} rubrics={deductions.map((r) => ({ code: r.code, label: label(r) }))} lines={d.deductions} bad={bad('lines')} onChange={(x) => set({ deductions: x })} />
            <p className="o-pa-help">{t('fill.insuranceHelp')}</p>
          </Section>
        )}

        <Section title={t('fill.advances')}>
          {openAdvances.length > 0 && (
            <div className="o-pa-chips">
              <span className="o-pa-help">{t('advances.pickOpen')}</span>
              {openAdvances.map((adv) => {
                const suggested = adv.recoverMode === 'fixed' && adv.recoverCentimes
                  ? Math.min(adv.remainingCentimes, adv.recoverCentimes)
                  : adv.remainingCentimes;
                const amtStr = `${Math.floor(suggested / 100)},${String(suggested % 100).padStart(2, '0')}`;
                const picked = d.advances.some((x) => x.ref === adv.displayNumber);
                const btnLabel = `${adv.displayNumber} (${formatMoney(suggested)})`;
                return (
                  <button
                    key={adv.id}
                    type="button"
                    className="o-btn o-btn--secondary"
                    disabled={picked}
                    onClick={() => set({ advances: [...d.advances, { ref: adv.displayNumber, amount: amtStr }] })}
                  >
                    {btnLabel}
                  </button>
                );
              })}
            </div>
          )}
          <div className="o-pa-lines">
            {d.advances.map((a, i) => (
              <div key={i} className="o-pa-lines__row" role="group" aria-label={t('fill.lineN', { label: t('fill.advance'), n: i + 1 })}>
                <input className="o-field__input" maxLength={60} aria-label={t('fill.advanceRef')} aria-invalid={(bad('advances') && !a.ref.trim()) || undefined} value={a.ref}
                  onChange={(e) => set({ advances: d.advances.map((x, j) => (j === i ? { ...x, ref: e.target.value } : x)) })} />
                <input className="o-field__input o-pa-num-input" dir="ltr" inputMode="decimal" aria-label={t('fill.amountDh')} value={a.amount}
                  onChange={(e) => set({ advances: d.advances.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)) })} />
                <button type="button" className="o-btn o-btn--secondary o-pa-remove" aria-label={t('fill.removeLine', { n: i + 1 })} onClick={() => set({ advances: d.advances.filter((_, j) => j !== i) })}>
                  {t('fill.remove')}
                </button>
              </div>
            ))}
            <button type="button" className="o-btn o-btn--secondary" onClick={() => set({ advances: [...d.advances, { ref: '', amount: '' }] })}>
              {t('fill.addLine', { label: t('fill.advance') })}
            </button>
          </div>
          <p className="o-pa-help">{t('fill.advancesHelp')}</p>
        </Section>

        {(showCnssAck || showPartialAck) && (
          <Section title={t('fill.acks')}>
            {showCnssAck && (
              <label className="o-pa-check">
                <input type="checkbox" checked={d.cnssMissingAck} onChange={(e) => set({ cnssMissingAck: e.target.checked })} />
                <span>{t('fill.cnssMissingAck')}</span>
              </label>
            )}
            {showPartialAck && (
              <label className="o-pa-check">
                <input type="checkbox" checked={d.partialMonthAck} onChange={(e) => set({ partialMonthAck: e.target.checked })} />
                <span>{t('fill.partialMonthAck')}</span>
              </label>
            )}
          </Section>
        )}

        {problem && (
          <p className="o-pa-note" data-tone="danger" role="alert">
            {t(`fill.problem.${problem}`)}
          </p>
        )}
        <RefusalLine code={write.refusal} />
      </div>
    </Dialog>
  );
}

/** Someone left out of the run who worked this month: RH says it is known (excluded_time_ack), nothing else typed. */
export function AckExcludedDialog({ run, person, onClose }: { run: Run; person: Person; onClose: () => void }) {
  const { t } = useTranslation('paie');
  const client = useApiClient();
  const eventFor = useEventFor();
  const write = useWrite();
  function submit() {
    const typed: Typed = { ...pickAcks(person.typed), excludedTimeAck: true };
    const body = { runId: run.id, employeeId: person.employeeId, typed };
    void write.run(() => client.callOp(payrollRunFill, { ...body, clientEventId: eventFor(body) }), t('fill.saved'), onClose);
  }
  return (
    <Dialog
      title={t('excluded.ackTitle', { name: person.displayName })}
      onClose={onClose}
      buttons={[
        { label: t('excluded.ackConfirm'), primary: true, disabled: write.busy, onClick: submit },
        { label: t('fill.cancel'), disabled: write.busy, onClick: onClose },
      ]}
    >
      <div className="o-pa-form">
        <p>{t('excluded.ackText')}</p>
        <RefusalLine code={write.refusal} />
      </div>
    </Dialog>
  );
}

/** The acknowledgements only: what a person without pay terms may carry (0957 _payroll_typed_misfits). */
function pickAcks(t: Typed): Typed {
  const out: Typed = {};
  if (t.cnssMissingAck) out.cnssMissingAck = true;
  if (t.partialMonthAck) out.partialMonthAck = true;
  return out;
}

/** The dialog: reads how the person is paid in the run month first. */
export function FillDialog({ run, person, onClose }: { run: Run; person: Person; onClose: () => void }) {
  const { t } = useTranslation('paie');
  const q = useOp(payrollEmployeeProfile, { employeeId: person.employeeId });
  const wrap = (body: ReactNode) => (
    <Dialog title={t('fill.title', { name: person.displayName })} onClose={onClose} buttons={[{ label: t('fill.cancel'), onClick: onClose }]}>
      {body}
    </Dialog>
  );
  if (q.isPending) return wrap(<Loading rows={4} />);
  if (q.isError) return wrap(<ErrorState error={q.error} message={t(`errors.${refusalOf(q.error)}`)} onRetry={() => void q.refetch()} />);
  const terms = q.data.terms.find((r) => r.validFrom <= monthStart(run)) ?? null;
  if (!terms) return wrap(<p className="o-pa-note" data-tone="warning">{t('fill.noTerms')}</p>);
  return <FillForm run={run} person={person} basis={terms.payBasis} termsSource={terms.timeSource} onClose={onClose} />;
}
