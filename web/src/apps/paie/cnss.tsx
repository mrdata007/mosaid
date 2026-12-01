// CNSS e-BDS (1120) Déclaration CNSS (Paie): the month's préétabli from Damancom in, the BDS file out. Phone width
// first, French and Arabic.
//   /a/paie/cnss?m=2026-11   the month: its préétabli (upload, payroll.prepare), who matches by CNSS number (and who
//                            does not, both ways), what blocks the file (each reason named), the totals, the download.
// What blocks is the contract's planBds over payroll.cnss_month, the same function the server runs before it writes the
// file. Pay data never goes to the assistant (assistant/page-context.ts drops /a/paie/*); the file is streamed, never
// stored.
import { payrollCnssMonth, payrollCnssPreetabliImport, planBds, type BdsRefusal, type OpOutput, type PreetabliError } from '@erp/contract';
import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { ApiFailure, failureFromAnswer } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { apiBase } from '../../api/transport';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import {
  bdsFileNameOf, cnssMonthOf, cnssMonthParam, cnssRefusalOf, isoOfCnssDate, preetabliMonthOk, readPreetabli, shiftMonth, type CnssRefusal,
  type YearMonth,
} from './cnss-logic';
import { useEventFor, useWrite } from './fill';
import { AmountRow, Chip, useMonthName, useWhen } from './ui';
import './paie.css';
import './occasionnels.css';

type Month = OpOutput<typeof payrollCnssMonth>;

function Note({ tone, children, alert }: { tone: 'danger' | 'warning' | 'info'; children: ReactNode; alert?: boolean }) {
  return (
    <p className="o-pa-note" data-tone={tone} role={alert ? 'alert' : 'status'}>
      {children}
    </p>
  );
}

/** Downloads the BDS (POST, the server writes it from the same data and refuses the same way; nothing is stored). */
async function downloadBds(ym: YearMonth): Promise<void> {
  const res = await fetch(`${apiBase()}/v1/payroll/cnss/bds`, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'X-Mosaid-Web': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(ym),
  });
  if (!res.ok) throw failureFromAnswer(res.status, await res.json().catch(() => null));
  const name = bdsFileNameOf(res.headers.get('Content-Disposition'));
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

function Upload({ ym, replacing }: { ym: YearMonth; replacing: boolean }) {
  const { t } = useTranslation('paie');
  const id = useId();
  const client = useApiClient();
  const event = useEventFor();
  const write = useWrite();
  const [parseError, setParseError] = useState<{ error: PreetabliError | 'other_month'; line: number | null } | null>(null);
  const [refusal, setRefusal] = useState<CnssRefusal | null>(null);
  const monthName = useMonthName();

  async function pick(file: File | undefined) {
    if (!file) return;
    setParseError(null);
    setRefusal(null);
    const parsed = await readPreetabli(file);
    if (!parsed.ok) return setParseError({ error: parsed.error, line: parsed.line });
    if (!preetabliMonthOk(parsed, ym)) return setParseError({ error: 'other_month', line: null });
    const body = { year: ym.year, month: ym.month, fileName: file.name.slice(0, 200) || 'preetabli.txt', lines: parsed.value.lines };
    await write.run(async () => {
      try {
        return await client.callOp(payrollCnssPreetabliImport, { ...body, clientEventId: event(body) });
      } catch (e) {
        setRefusal(cnssRefusalOf(e));
        throw e;
      }
    }, t('cnss.imported'), () => undefined);
  }

  return (
    <div className="o-field o-pa-field">
      <label className="o-field__label" htmlFor={id}>
        {t(replacing ? 'cnss.replace' : 'cnss.upload')}
      </label>
      <input
        id={id}
        type="file"
        className="o-field__input"
        accept=".txt,text/plain"
        disabled={write.busy}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          void pick(f);
        }}
      />
      <p className="o-pa-help">{t('cnss.uploadHelp', { month: monthName(ym.year, ym.month) })}</p>
      {parseError && (
        <Note tone="danger" alert>
          {parseError.line === null ? t(`cnss.parse.${parseError.error}`) : t('cnss.parseAt', { line: parseError.line, why: t(`cnss.parse.${parseError.error}`) })}
        </Note>
      )}
      {refusal && (
        <Note tone="danger" alert>
          {t(`cnss.errors.${refusal}`)}
        </Note>
      )}
    </div>
  );
}

function RefusalItem({ r }: { r: BdsRefusal }) {
  const { t } = useTranslation('paie');
  return (
    <li className="o-pa-cnss-refusal">
      <span>{t(`cnss.refusal.${r.code}`)}</span> {r.name !== undefined && <strong>{r.name}</strong>} {r.number !== undefined && <bdi dir="ltr">{r.number}</bdi>}
    </li>
  );
}

function MonthView({ data, ym }: { data: Month; ym: YearMonth }) {
  const { t, i18n } = useTranslation('paie');
  const granted = usePermissions();
  const when = useWhen();
  const canPrepare = granted.has('payroll.prepare');
  const plan = planBds(data);
  const [busy, setBusy] = useState(false);
  const [dlError, setDlError] = useState<CnssRefusal | null>(null);
  const due = data.preetabli ? isoOfCnssDate(data.preetabli.dueDate) : null;
  const dueText = due
    ? new Intl.DateTimeFormat(i18n.language === 'ar' ? 'ar-MA' : 'fr-MA', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${due}T00:00:00Z`))
    : null;
  const matched = plan.rows.filter((r) => r.kind === 'preetabli').length;

  async function go() {
    if (busy) return;
    setBusy(true);
    setDlError(null);
    try {
      await downloadBds(ym);
    } catch (e) {
      setDlError(cnssRefusalOf(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section className="o-pa-card" aria-labelledby="cnss-pre-title">
        <h2 id="cnss-pre-title" className="o-pa-occ-h2">
          {t('cnss.preetabli')}
        </h2>
        {data.preetabli ? (
          <>
            <p className="o-pa-help">
              <bdi dir="ltr">{data.preetabli.fileName}</bdi>
            </p>
            <p className="o-pa-help">{t('cnss.uploadedAt', { when: when(data.preetabli.uploadedAt) })}</p>
            {dueText && <p className="o-pa-help">{t('cnss.dueDate', { date: dueText })}</p>}
          </>
        ) : (
          <Empty title={t('cnss.noPreetabli')} help={t(canPrepare ? 'cnss.noPreetabliHelp' : 'cnss.noPreetabliHelpView')} />
        )}
        {canPrepare && <Upload ym={ym} replacing={data.preetabli !== null} />}
      </section>

      {data.preetabli && (
        <section className="o-pa-card" aria-labelledby="cnss-match-title">
          <h2 id="cnss-match-title" className="o-pa-occ-h2">
            {t('cnss.matching')}
          </h2>
          <p className="o-pa-help">{t('cnss.matched', { n: matched })}</p>
          {plan.unmatched.preetabli.length > 0 && (
            <>
              <h3 className="o-pa-help">{t('cnss.unmatchedPreetabli')}</h3>
              <ul aria-label={t('cnss.unmatchedPreetabli')}>
                {plan.unmatched.preetabli.map((p) => (
                  <li key={p.number}>
                    <bdi dir="ltr">{p.number}</bdi> {p.name}
                  </li>
                ))}
              </ul>
            </>
          )}
          {plan.unmatched.employees.length > 0 && (
            <>
              <h3 className="o-pa-help">{t('cnss.unmatchedEmployees')}</h3>
              <ul aria-label={t('cnss.unmatchedEmployees')}>
                {plan.unmatched.employees.map((p) => (
                  <li key={p.employeeId}>
                    {p.name} {p.cnssNumber ? <bdi dir="ltr">{p.cnssNumber}</bdi> : <Chip tone="danger">{t('cnss.noNumber')}</Chip>}
                  </li>
                ))}
              </ul>
            </>
          )}
          {plan.unmatched.preetabli.length === 0 && plan.unmatched.employees.length === 0 && <p className="o-pa-help">{t('cnss.allMatched')}</p>}
        </section>
      )}

      <section className="o-pa-card" aria-labelledby="cnss-file-title">
        <h2 id="cnss-file-title" className="o-pa-occ-h2">
          {t('cnss.file')}
        </h2>
        {plan.refusals.length > 0 ? (
          <>
            <Note tone="danger">{t('cnss.blocked', { n: plan.refusals.length })}</Note>
            <ul className="o-pa-cnss-refusals" aria-label={t('cnss.blockedList')}>
              {plan.refusals.map((r, i) => (
                <RefusalItem key={`${r.code}-${r.number ?? ''}-${i}`} r={r} />
              ))}
            </ul>
          </>
        ) : (
          <>
            <p className="o-pa-help">{t('cnss.counts', { b02: plan.totals.b02, b04: plan.totals.b04, days: plan.totals.days })}</p>
            <AmountRow label={t('cnss.real')} centimes={plan.totals.realCentimes} />
            <AmountRow label={t('cnss.capped')} centimes={plan.totals.cappedCentimes} strong />
            <AmountRow label={t('cnss.afReverse')} centimes={plan.totals.afReverseCentimes} />
          </>
        )}
        <div className="o-pa-occ-actions">
          <button type="button" className="o-btn o-btn--primary" disabled={busy || plan.content === null} aria-busy={busy || undefined} onClick={() => void go()}>
            {busy ? t('cnss.downloading') : t('cnss.download')}
          </button>
        </div>
        {dlError && (
          <Note tone="danger" alert>
            {t(`cnss.errors.${dlError}`)}
          </Note>
        )}
      </section>
    </>
  );
}

export function CnssPage() {
  const { t } = useTranslation('paie');
  const a = useAction();
  const label = useLabel();
  const monthName = useMonthName();
  const [params, setParams] = useSearchParams();
  const ym = cnssMonthOf(params.get('m'));
  const q = useOp(payrollCnssMonth, ym);
  const setMonth = (m: YearMonth) => setParams({ m: cnssMonthParam(m) });

  let body: ReactNode;
  if (q.isPending) body = <Loading rows={3} />;
  else if (q.isError) body = <ErrorState error={q.error} message={t(`cnss.errors.${cnssRefusalOf(q.error)}`)} onRetry={() => void q.refetch()} />;
  else body = <MonthView data={q.data} ym={ym} />;

  return (
    <div className="o-list-view o-pa o-pa-occ">
      <ControlPanel start={<Breadcrumbs crumbs={[{ label: label(a.action.titleKey) }]} />} />
      <div className="o-content">
        <p className="o-pa-help o-pa-intro">{t('cnss.intro')}</p>
        <Note tone="warning">{t('cnss.verify')}</Note>
        <nav className="o-pa-occ-years" aria-label={t('cnss.month')}>
          <button type="button" className="o-btn o-btn--secondary" aria-label={t('cnss.monthPrev')} disabled={ym.year <= 2000 && ym.month === 1} onClick={() => setMonth(shiftMonth(ym, -1))}>
            <span aria-hidden="true">{t('occ.prevSign')}</span>
          </button>
          <span className="o-pa-occ-years__now" aria-current="date">
            {monthName(ym.year, ym.month)}
          </span>
          <button type="button" className="o-btn o-btn--secondary" aria-label={t('cnss.monthNext')} disabled={ym.year >= 2100 && ym.month === 12} onClick={() => setMonth(shiftMonth(ym, 1))}>
            <span aria-hidden="true">{t('occ.nextSign')}</span>
          </button>
        </nav>
        {body}
      </div>
    </div>
  );
}
