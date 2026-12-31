// A report put together from one sentence. The assistant only said what to count; the figures are read here with the person's own
// rights (sentence-reports.ts), can be regrouped in one tap, and go out as Excel or PDF through the same read.
import {
  REPORT_GROUP_WORDS, REPORTS, reportFigures, reportHasPeriod, reportRead, reportTitle, type ReportGroup, type ReportRow, type ReportSpec, type ReportSubject,
} from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOp } from '../api/query';
import { formatBigIntMoney } from '../i18n/format';
import { monthLabel } from '../views/analysis/labels';
import { ReportButtons } from '../views/export/ReportButtons';
import { formatDateValue } from '../views/list/widgets';
import { useWaiting } from './waiting';

/** Lines shown on the card; the file holds them all. */
const SHOWN = 8;
const SEP = ' · ';

export const REPORT_SCREENS: Record<ReportSubject, string> = {
  sales: '/a/comptabilite/factures',
  orders: '/a/ventes/commandes',
  quotes: '/a/ventes/devis',
  purchase_orders: '/a/achats/bons',
  bills: '/a/comptabilite/factures-fournisseurs',
  expenses: '/a/finance/depenses',
  unpaid_customers: '/a/comptabilite/balance-clients',
  unpaid_suppliers: '/a/comptabilite/balance-fournisseurs',
};

function Money({ value }: { value: number }) {
  return <bdi dir="ltr" data-negative={value < 0}>{formatBigIntMoney(String(value))}</bdi>;
}

export function ReportCard({ spec }: { spec: ReportSpec }) {
  const { t, i18n } = useTranslation('assistant');
  const lang = i18n.language === 'ar' ? 'ar' : 'fr';
  const [by, setBy] = useState<ReportGroup>(spec.by);
  const shown: ReportSpec = { ...spec, by };
  const { op, input } = reportRead(shown);
  const q = useOp(op, input as never, { retry: false });
  const waiting = useWaiting(q);
  const groups: readonly ReportGroup[] = REPORTS[spec.subject];
  const dated = reportHasPeriod(spec.subject);
  const day = (iso: string) => <bdi dir="ltr">{formatDateValue(iso)}</bdi>;
  const name = (r: ReportRow) => (r.key === null ? t('report.unknown') : by === 'month' ? monthLabel(r.key, lang) : r.label);

  const figures = q.data ? reportFigures(shown, q.data) : null;
  const top = Math.max(...(figures?.rows.map((r) => r.total) ?? []), 1);
  // the months are a story: the last ones; the others, the largest
  const rows = figures ? (by === 'month' ? figures.rows.slice(-SHOWN) : figures.rows.slice(0, SHOWN)) : [];
  const more = (figures?.rows.length ?? 0) - rows.length;

  return (
    <>
      <p className="mo-asst-money__name">{reportTitle(shown, lang)}</p>
      <p>
        {!dated ? t('report.today')
          : spec.from && spec.to ? <>{t('report.from')} {day(spec.from)} {t('report.to')} {day(spec.to)}</>
          : spec.from ? <>{t('report.since')} {day(spec.from)}</>
          : spec.to ? <>{t('report.until')} {day(spec.to)}</> : t('report.always')}
        {spec.name && <>{SEP}<bdi>{spec.name}</bdi></>}
      </p>
      {groups.length > 1 && (
        <div className="mo-asst-msg__links" role="group" aria-label={t('report.by')}>
          {groups.map((g) => (
            <button key={g} type="button" className="mo-asst-link" aria-pressed={g === by} onClick={() => setBy(g)}>{REPORT_GROUP_WORDS[g][lang]}</button>
          ))}
        </div>
      )}
      {waiting ?? (figures && (figures.rows.length === 0 ? <p>{t('report.empty')}</p> : (
        <>
          <dl>
            <div className="mo-asst-money__row mo-asst-money__row--main">
              <dt>{t(dated ? 'report.total' : 'report.owed')}</dt>
              <dd><Money value={figures.sum.total} /></dd>
            </div>
            <div className="mo-asst-money__row">
              <dt>{t(dated ? 'report.ht' : 'report.late')}</dt>
              <dd><Money value={figures.sum.first} /></dd>
            </div>
          </dl>
          <dl>
            {rows.map((r) => (
              <div key={r.key ?? ''} className="mo-asst-money__row mo-asst-money__row--bar">
                <dt><bdi>{name(r)}</bdi></dt>
                <dd><Money value={r.total} /></dd>
                <span aria-hidden="true" style={{ inlineSize: `${Math.max(0, Math.round((r.total / top) * 100))}%` }} />
              </div>
            ))}
          </dl>
          {more > 0 && <p>{t('report.more', { count: more })}</p>}
          <ReportButtons report="assistant" params={shown} />
        </>
      )))}
    </>
  );
}
