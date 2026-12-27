// CNSS e-BDS (1120) Déclaration CNSS (Paie): the month's préétabli from Damancom in, the BDS file out. Phone width
// first, French and Arabic.
//   /a/paie/cnss?m=2026-11   the month: its préétabli (upload, payroll.prepare), who matches by CNSS number (and who
//                            does not, both ways), what blocks the file (each reason named), the totals, the download.
// What blocks is the contract's planBds over payroll.cnss_month, the same function the server runs before it writes the
// file. Pay data never goes to the assistant (assistant/page-context.ts drops /a/paie/*); the file is streamed, never
// stored.
import { payrollCnssMonth, planBds, type BdsRefusal, type OpOutput, type PreetabliError } from '@erp/contract';
import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { ApiFailure, failureFromAnswer } from '../../api/errors';
import { useOp } from '../../api/query';
import { apiBase } from '../../api/transport';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { FilePicker } from '../../views/form/FilePicker';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { InfoHint } from '../../views/info/InfoHint';
import {
  bdsFileNameOf, cnssMonthOf, cnssMonthParam, cnssRefusalOf, isoOfCnssDate, preetabliMonthOk, preetabliTooLarge, readPreetabli, shiftMonth, type CnssRefusal,
  type YearMonth,
} from './cnss-logic';
import { useEventFor, useWrite } from './fill';
import { AmountRow, Chip, useMonthName, useMonthTitle, useWhen } from './ui';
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
async function downloadBds(ym: YearMonth, afConfirmed: boolean): Promise<void> {
  const res = await fetch(`${apiBase()}/v1/payroll/cnss/bds`, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'X-Mosaid-Web': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ year: ym.year, month: ym.month, afConfirmed }),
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

/** Sends the file's own bytes to the upload route (1 MiB; the server reads, hashes and checks them again). */
async function uploadPreetabli(ym: YearMonth, file: File, event: string): Promise<void> {
  const q = new URLSearchParams({ year: String(ym.year), month: String(ym.month), event, name: file.name.slice(0, 200) || 'preetabli.txt' });
  const res = await fetch(`${apiBase()}/v1/payroll/cnss/preetabli?${q.toString()}`, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'X-Mosaid-Web': '1', 'Content-Type': 'application/octet-stream' },
    body: file,
  });
  if (!res.ok) throw failureFromAnswer(res.status, await res.json().catch(() => null));
}

function Upload({ ym, replacing }: { ym: YearMonth; replacing: boolean }) {
  const { t } = useTranslation('paie');
  const id = useId();
  const event = useEventFor();
  const write = useWrite();
  const [parseError, setParseError] = useState<{ error: PreetabliError | 'other_month' | 'too_large'; line: number | null } | null>(null);
  const [refusal, setRefusal] = useState<CnssRefusal | null>(null);
  const [pickedName, setPickedName] = useState<string | null>(null);
  const monthName = useMonthName();

  async function pick(file: File | undefined) {
    if (!file) return;
    setParseError(null);
    setRefusal(null);
    if (preetabliTooLarge(file)) return setParseError({ error: 'too_large', line: null });
    const parsed = await readPreetabli(file);
    if (!parsed.ok) return setParseError({ error: parsed.error, line: parsed.line });
    if (!preetabliMonthOk(parsed, ym)) return setParseError({ error: 'other_month', line: null });
    const key = { year: ym.year, month: ym.month, name: file.name, size: file.size, modified: file.lastModified };
    await write.run(async () => {
      try {
        return await uploadPreetabli(ym, file, event(key));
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
      <div className="o-field__value">
        <FilePicker
          id={id}
          accept=".txt,text/plain"
          disabled={write.busy}
          fileName={pickedName}
          onChange={(e) => {
            const f = e.target.files?.[0];
            setPickedName(f?.name ?? null);
            e.target.value = '';
            void pick(f);
          }}
        />
      </div>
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
  const [afConfirmed, setAfConfirmed] = useState(false);
  const plan = planBds({ ...data, afConfirmed });
  const afTotal = plan.rows.reduce((s, r) => s + r.afReverseCentimes, 0);
  // The AF confirmation is asked by its own box below, not in the list of what blocks.
  const blocking = plan.refusals.filter((r) => r.code !== 'af_unconfirmed');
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
      await downloadBds(ym, afConfirmed);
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
        {blocking.length > 0 ? (
          <>
            <Note tone="danger">{t('cnss.blocked', { count: blocking.length })}</Note>
            <ul className="o-pa-cnss-refusals" aria-label={t('cnss.blockedList')}>
              {blocking.map((r, i) => (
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
        {afTotal > 0 && (
          <>
            <Note tone="warning">
              {t('cnss.afWarning')} <Money centimes={afTotal} />
            </Note>
            <label className="o-pa-help">
              <input type="checkbox" checked={afConfirmed} onChange={(e) => setAfConfirmed(e.target.checked)} /> {t('cnss.afConfirm')}
            </label>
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

function MonthChevron({ dir }: { dir: 'prev' | 'next' }) {
  return (
    <svg className="o-pa-cnss-chevron" data-dir={dir} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d={dir === 'prev' ? 'M10 3.5L5.5 8 10 12.5' : 'M6 3.5L10.5 8 6 12.5'}
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function CnssPage() {
  const { t } = useTranslation('paie');
  const a = useAction();
  const label = useLabel();
  const monthName = useMonthName();
  const monthTitle = useMonthTitle();
  const [params, setParams] = useSearchParams();
  const ym = cnssMonthOf(params.get('m'));
  const q = useOp(payrollCnssMonth, ym);
  const setMonth = (m: YearMonth) => setParams({ m: cnssMonthParam(m) });

  let body: ReactNode;
  if (q.isPending) body = <Loading rows={3} />;
  else if (q.isError) body = <ErrorState error={q.error} message={t(`cnss.errors.${cnssRefusalOf(q.error)}`)} onRetry={() => void q.refetch()} />;
  else body = <MonthView data={q.data} ym={ym} />;

  return (
    <div className="o-list-view o-pa o-pa-occ" data-bureau="payroll">
      <ControlPanel start={<Breadcrumbs crumbs={[{ label: label(a.action.titleKey) }]} />} />
      <div className="o-content">
        <ol className="o-pa-help o-pa-intro">
          <li>{t('cnssFirst')}</li>
          <li>{t('cnssSecond', { month: monthName(ym.year, ym.month) })}</li>
          <li>{t('cnssThird')}</li>
        </ol>
        <Note tone="warning">
          {t('cnss.verify')}
          <InfoHint label={t('dts.verifyLabel')}>{t('cnss.verifyInfo')}</InfoHint>
        </Note>
        <nav className="o-pa-occ-years" aria-label={t('cnss.month')}>
          <button type="button" className="o-btn o-btn--secondary" aria-label={t('cnss.monthPrev')} disabled={ym.year <= 2000 && ym.month === 1} onClick={() => setMonth(shiftMonth(ym, -1))}>
            <MonthChevron dir="prev" />
          </button>
          <span className="o-pa-occ-years__now" aria-current="date">
            {monthTitle(ym.year, ym.month)}
          </span>
          <button type="button" className="o-btn o-btn--secondary" aria-label={t('cnss.monthNext')} disabled={ym.year >= 2100 && ym.month === 12} onClick={() => setMonth(shiftMonth(ym, 1))}>
            <MonthChevron dir="next" />
          </button>
        </nav>
        {body}
      </div>
    </div>
  );
}
