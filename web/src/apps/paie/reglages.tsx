// Paie › Paramètres paie (0974): the hours of a normal day and the company's CIMR contract from a month on (the two rates of the adhesion contract and
// its product: Al Kamil on the whole taxable salary, Al Mounassib on the part above the CNSS ceiling), and the pay
// rubrics read-only, with what each one does (exempt allowance and its exempt code, health insurance share). Reads need
// payroll.view; the save (payroll.settings_set) needs payroll.prepare and changes nothing but the CIMR contract.
import { payrollRubricsList, payrollSettingsList, payrollSettingsSet } from '@erp/contract';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../../api/query';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { MonthInput } from '../../views/form/MonthInput';
import { ErrorState, Loading } from '../../views/states/states';
import { useEventFor, useWrite } from './fill';
import {
  cimrDraftOf,
  cimrSettingsBody,
  hoursPerDayText,
  hoursSettingsBody,
  monthAt,
  monthInputOf,
  parseMonthInput,
  ratePercentText,
  refusalOf,
  settingsInEffect,
  simtSettingsBody,
  type CimrDraft,
  type CimrProblem,
  type CimrProductCode,
  type Rubric,
  type SettingsRow,
} from './logic';
import { RefusalLine, useMonthName } from './ui';
import './paie.css';

const PRODUCTS: readonly CimrProductCode[] = ['al_kamil', 'al_mounassib'];

function Card({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="o-pa-card" aria-labelledby={id}>
      <h2 id={id} className="o-pa-card__title">
        {title}
      </h2>
      {children}
    </section>
  );
}

function CimrCard({ rows }: { rows: SettingsRow[] }) {
  const { t } = useTranslation('paie');
  const client = useApiClient();
  const eventFor = useEventFor();
  const write = useWrite();
  const monthName = useMonthName();
  const canEdit = usePermissions().has('payroll.prepare');
  const [today] = useState(() => new Date());
  const [d, setD] = useState<CimrDraft>(() => cimrDraftOf(rows, today));
  const [problem, setProblem] = useState<CimrProblem | null>(null);
  const set = (patch: Partial<CimrDraft>) => (setD((x) => ({ ...x, ...patch })), setProblem(null), write.clear());
  const cur = settingsInEffect(rows, monthAt(today));
  const from = cur ? parseMonthInput(cur.validFrom.slice(0, 7)) : null;

  function submit() {
    const body = cimrSettingsBody(rows, d);
    if (typeof body === 'string') return setProblem(body);
    void write.run(() => client.callOp(payrollSettingsSet, { ...body, clientEventId: eventFor(body) }), t('reglages.saved'), () => undefined);
  }

  return (
    <Card id="pa-cimr" title={t('reglages.cimr')}>
      <p className="o-pa-help">
        {cur && cur.cimrEmployeeBp !== null && from
          ? t('reglages.current', {
            month: monthName(from.year, from.month),
            product: t(`reglages.product.${cur.cimrProduct ?? 'al_kamil'}`),
            employee: ratePercentText(cur.cimrEmployeeBp),
            employer: ratePercentText(cur.cimrEmployerBp),
          })
          : t('reglages.none')}
      </p>
      {canEdit && (
        <div className="o-pa-form">
          <div className="o-field o-pa-field" data-bad={problem === 'month' || undefined}>
            <label className="o-field__label" htmlFor="pa-cimr-month">
              {t('reglages.from')}
            </label>
            <div className="o-field__value">
              <MonthInput id="pa-cimr-month" invalid={problem === 'month'} value={d.month} onChange={(month) => set({ month })} />
            </div>
          </div>
          <div className="o-pa-pair">
            {(['employee', 'employer'] as const).map((k) => (
              <div key={k} className="o-field o-pa-field" data-bad={problem === k || problem === 'pair' || undefined}>
                <label className="o-field__label" htmlFor={`pa-cimr-${k}`}>
                  {t(`reglages.${k}`)}
                </label>
                <div className="o-field__value">
                  <input id={`pa-cimr-${k}`} className="o-field__input o-pa-num-input" dir="ltr" inputMode="decimal" autoComplete="off"
                    aria-invalid={problem === k || problem === 'pair' || undefined} value={d[k]} onChange={(e) => set({ [k]: e.target.value })} />
                </div>
              </div>
            ))}
          </div>
          <p className="o-pa-help">{t('reglages.ratesHelp')}</p>
          <p className="o-pa-note" data-tone="info">
            {t('reglages.laterRowsNote')}
          </p>
          <fieldset className="o-pa-fieldset">
            <legend className="o-pa-fieldset__title">{t('reglages.productTitle')}</legend>
            {PRODUCTS.map((p) => (
              <label key={p} className="o-pa-check">
                <input type="radio" name="pa-cimr-product" value={p} checked={d.product === p} onChange={() => set({ product: p })} />
                <span>
                  {t(`reglages.product.${p}`)}
                  <span className="o-pa-help">{t(`reglages.productHelp.${p}`)}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {problem && (
            <p className="o-pa-note" data-tone="danger" role="alert">
              {t(`reglages.problem.${problem}`)}
            </p>
          )}
          <RefusalLine code={write.refusal} />
          <div className="o-pa-actions">
            <button type="button" className="o-btn o-btn--primary" disabled={write.busy} onClick={submit}>
              {t('reglages.save')}
            </button>
          </div>
        </div>
      )}
    </Card>
  );
}

function HoursCard({ rows }: { rows: SettingsRow[] }) {
  const { t } = useTranslation('paie');
  const client = useApiClient();
  const eventFor = useEventFor();
  const write = useWrite();
  const canEdit = usePermissions().has('payroll.prepare');
  const [today] = useState(() => new Date());
  const current = hoursPerDayText(settingsInEffect(rows, monthAt(today))?.hoursPerDay);
  const [d, setD] = useState(() => ({ month: monthInputOf(monthAt(today)), hours: current }));
  const [problem, setProblem] = useState<'month' | 'hours' | null>(null);
  const set = (patch: Partial<typeof d>) => (setD((x) => ({ ...x, ...patch })), setProblem(null), write.clear());

  function submit() {
    const body = hoursSettingsBody(rows, d);
    if (typeof body === 'string') return setProblem(body);
    void write.run(() => client.callOp(payrollSettingsSet, { ...body, clientEventId: eventFor(body) }), t('reglages.hoursSaved'), () => undefined);
  }

  return (
    <Card id="pa-hours" title={t('reglages.hoursTitle')}>
      <p className="o-pa-help">{t('reglages.hoursCurrent', { hours: current || '8' })}</p>
      {canEdit && (
        <div className="o-pa-form">
          <div className="o-field o-pa-field" data-bad={problem === 'month' || undefined}>
            <label className="o-field__label" htmlFor="pa-hours-month">
              {t('reglages.from')}
            </label>
            <div className="o-field__value">
              <MonthInput id="pa-hours-month" invalid={problem === 'month'} value={d.month} onChange={(month) => set({ month })} />
            </div>
          </div>
          <div className="o-field o-pa-field" data-bad={problem === 'hours' || undefined}>
            <label className="o-field__label" htmlFor="pa-hours-day">
              {t('reglages.hoursLabel')}
            </label>
            <div className="o-field__value">
              <input id="pa-hours-day" className="o-field__input o-pa-num-input" dir="ltr" inputMode="decimal" autoComplete="off"
                aria-invalid={problem === 'hours' || undefined} value={d.hours} onChange={(e) => set({ hours: e.target.value })} />
            </div>
            <p className="o-pa-help">{t('reglages.hoursHelp')}</p>
          </div>
          <p className="o-pa-note" data-tone="info">
            {t('reglages.laterRowsNote')}
          </p>
          {problem && (
            <p className="o-pa-note" data-tone="danger" role="alert">
              {t(problem === 'month' ? 'reglages.hoursMonthBad' : 'reglages.hoursBad')}
            </p>
          )}
          <RefusalLine code={write.refusal} />
          <div className="o-pa-actions">
            <button type="button" className="o-btn o-btn--primary" disabled={write.busy} onClick={submit}>
              {t('reglages.hoursSave')}
            </button>
          </div>
        </div>
      )}
    </Card>
  );
}

function SimtCard({ rows }: { rows: SettingsRow[] }) {
  const { t } = useTranslation('paie');
  const client = useApiClient();
  const eventFor = useEventFor();
  const write = useWrite();
  const canEdit = usePermissions().has('payroll.prepare');
  const [today] = useState(() => new Date());
  const cur = settingsInEffect(rows, monthAt(today));
  const currentCode = cur?.simtEmitterCode ?? '';
  const [code, setCode] = useState(currentCode);
  const [bad, setBad] = useState(false);

  function saveSimt() {
    const body = simtSettingsBody(rows, code, today);
    if (body === 'simt_code') return setBad(true);
    setBad(false);
    void write.run(() => client.callOp(payrollSettingsSet, { ...body, clientEventId: eventFor(body) }), t('reglages.simtSaved'), () => undefined);
  }

  return (
    <Card id="pa-simt" title={t('reglages.simtTitle')}>
      <p className="o-pa-help">
        {currentCode ? t('reglages.simtCurrent', { code: currentCode }) : t('reglages.simtNone')}
      </p>
      {canEdit && (
        <div className="o-pa-form">
          <div className="o-field o-pa-field" data-bad={bad || undefined}>
            <label className="o-field__label" htmlFor="pa-simt-code">
              {t('reglages.simtCode')}
            </label>
            <div className="o-field__value">
              <input id="pa-simt-code" className="o-field__input o-pa-num-input" dir="ltr" maxLength={6} autoComplete="off"
                aria-invalid={bad || undefined} value={code} onChange={(e) => (setCode(e.target.value), setBad(false), write.clear())} />
            </div>
            <p className="o-pa-help">{t('reglages.simtHelp')}</p>
          </div>
          {bad && (
            <p className="o-pa-note" data-tone="danger" role="alert">
              {t('reglages.simtBad')}
            </p>
          )}
          <RefusalLine code={write.refusal} />
          <div className="o-pa-actions">
            <button type="button" className="o-btn o-btn--primary" disabled={write.busy} onClick={saveSimt}>
              {t('reglages.simtSave')}
            </button>
          </div>
        </div>
      )}
    </Card>
  );
}

function RubricsCard({ rubrics }: { rubrics: Rubric[] }) {
  const { t, i18n } = useTranslation('paie');
  const label = (r: Rubric) => (i18n.language === 'ar' && r.labelAr ? r.labelAr : r.labelFr);
  return (
    <Card id="pa-rubrics" title={t('reglages.rubrics')}>
      <p className="o-pa-help">{t('reglages.rubricsHelp')}</p>
      <ul className="o-pa-rows" aria-label={t('reglages.rubrics')}>
        {rubrics.map((r) => (
          <li key={r.id} className="o-pa-row" data-active={r.active || undefined}>
            <span className="o-pa-row__label">{label(r)}</span>
            <span className="o-pa-row__detail">
              {[
                t(`reglages.kind.${r.kind}`),
                r.behaviour ? t(`reglages.behaviour.${r.behaviour}`, { code: r.exemptCode ?? '' }) : null,
                r.active ? null : t('reglages.inactive'),
              ].filter(Boolean).join(' · ')}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function PaieSettingsPage() {
  const { t } = useTranslation('paie');
  const a = useAction();
  const label = useLabel();
  const settingsQ = useOp(payrollSettingsList, {});
  const rubricsQ = useOp(payrollRubricsList, {});
  let body: ReactNode;
  if (settingsQ.isPending || rubricsQ.isPending) body = <Loading rows={4} />;
  else if (settingsQ.isError) body = <ErrorState error={settingsQ.error} message={t(`errors.${refusalOf(settingsQ.error)}`)} onRetry={() => void settingsQ.refetch()} />;
  else if (rubricsQ.isError) body = <ErrorState error={rubricsQ.error} message={t(`errors.${refusalOf(rubricsQ.error)}`)} onRetry={() => void rubricsQ.refetch()} />;
  else
    body = (
      <>
        <CimrCard rows={settingsQ.data} />
        <HoursCard rows={settingsQ.data} />
        <SimtCard rows={settingsQ.data} />
        <RubricsCard rubrics={rubricsQ.data} />
      </>
    );
  return (
    <div className="o-list-view o-pa" data-bureau="payroll">
      <ControlPanel start={<Breadcrumbs crumbs={[{ label: label(a.action.titleKey) }]} />} />
      <div className="o-content">
        <p className="o-pa-help o-pa-intro">{t('reglages.intro')}</p>
        {body}
      </div>
    </div>
  );
}
