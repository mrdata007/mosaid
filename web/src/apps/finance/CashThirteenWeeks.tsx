import { moneyCashThirteenWeeks, type CashProjection } from '@erp/contract';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { formatBigIntMoney } from '../../i18n/format';
import { formatDateValue } from '../../views/list/widgets';
import { Loading } from '../../views/states/states';
import { InfoHint } from '../../views/info/InfoHint';
import '../../i18n/ns/accueil';
import { Amount, Proof, Opening } from './CashProof';
import { CashSimulation } from './CashSimulation';
import './cash-thirteen-weeks.css';

const separator = ' · ';
const range = ' – ';
const space = ' ';

type Balance = { with: string | null; without: string | null };
function Balances({ values }: { values: Balance }) {
  const { t } = useTranslation('accueil');
  return (
    <span className="cash-weeks-pair">
      {(['with', 'without'] as const).map(k => values[k] !== null && (
        <span key={k}>{t(`cashWeeks.${k}`)}{space}<Amount value={values[k]} /></span>
      ))}
    </span>
  );
}

function Projection({ data }: { data: CashProjection }) {
  const { t } = useTranslation('accueil');
  const details = useRef<HTMLDetailsElement>(null);
  const hasFlows = data.weeks.some(w => w.in || w.out);
  const weekLabel = (i: number) => t('cashWeeks.week', { number: String(i + 1) });
  function reveal(date: string) {
    const list = details.current;
    const day = list?.querySelector<HTMLElement>(`[data-day="${date}"]`);
    const week = day?.closest('details');
    if (!list || !day || !week) return;
    list.open = week.open = true;
    day.focus();
    day.scrollIntoView?.({ block: 'center' });
  }
  return (
    <>
      {data.opening && (
        <>
          <h3>{t('cashWeeks.first')}</h3>
          <div className="cash-weeks-pair">
            {(['with', 'without'] as const).map(k => {
              const date = k === 'with' ? data.firstWith : data.firstWithout;
              const i = data.weeks.findIndex(w => date && w.from <= date && w.to >= date);
              const close = data.weeks[i]?.days.find(x => x.day === date)?.[k];
              return (
                <div key={k}>
                  {t(`cashWeeks.${k}`)}
                  {date && close ? (
                    <button type="button" className="o-btn o-btn--secondary" onClick={() => reveal(date)}
                      aria-label={[t(`cashWeeks.${k}`), weekLabel(i), formatDateValue(date), formatBigIntMoney(close)].join(separator)}>
                      {weekLabel(i)}{separator}<bdi dir="ltr">{formatDateValue(date)}</bdi>{separator}<Amount value={close} />
                    </button>
                  ) : <small>{t('cashWeeks.none')}</small>}
                </div>
              );
            })}
          </div>
          <Opening opening={data.opening} />
        </>
      )}
      {data.basis === 'bank' && <p>{t('cashWeeks.bank')}</p>}
      {data.basis === 'paper' && <p>{t('cashWeeks.paper')}</p>}
      {data.basis === 'partial' && <p>{t('cashWeeks.partial')}</p>}
      {data.bankDay && <small>{t('cashWeeks.bankDay')}{space}<bdi dir="ltr">{formatDateValue(data.bankDay)}</bdi></small>}
      {!hasFlows && <p>{t('cashWeeks.empty')}</p>}
      <small>
        {t('cashWeeks.scope')}{space}
        {!data.payroll && t('cashWeeks.payroll')}{space}{!data.vat && t('cashWeeks.vat')}
        <InfoHint label={t('cashWeeks.title')}>{t('cashWeeks.scopeInfo')}</InfoHint>
      </small>
      {(['late', 'undated'] as const).map(key => {
        const rows = data.excluded.filter(r => key === 'late' ? r.due !== null : r.due === null);
        return rows.length > 0 && (
          <details key={key}>
            <summary>{t(`cashWeeks.${key}`)}</summary>
            <Proof rows={rows} />
          </details>
        );
      })}
      <CashSimulation data={data} />
      {hasFlows && (
        <details ref={details}>
          <summary>{t('cashWeeks.details')}</summary>
          {data.weeks.map((w, i) => (
            <details key={w.from}>
              <summary>
                {weekLabel(i)}{separator}<bdi dir="ltr">{formatDateValue(w.from)}{range}{formatDateValue(w.to)}</bdi>
                {w.in && <small>{t('cashWeeks.income')}{space}<Amount value={w.in} /></small>}
                {w.out && <small>{t('cashWeeks.expense')}{space}<Amount value={w.out} /></small>}
                {!w.in && !w.out && <small>{t('cashWeeks.noFlows')}</small>}
                {w.with !== null && <><small>{t('cashWeeks.closing')}</small><Balances values={w} /></>}
              </summary>
              {w.days.map(x => (
                <div className="cash-weeks-day" key={x.day} tabIndex={-1} data-day={x.day}>
                  <strong><bdi dir="ltr">{formatDateValue(x.day)}</bdi></strong>
                  {x.rows.length ? <Proof rows={x.rows} /> : <small>{t('cashWeeks.noFlows')}</small>}
                  {x.with !== null && <Balances values={x} />}
                </div>
              ))}
            </details>
          ))}
        </details>
      )}
    </>
  );
}

export function CashThirteenWeeks() {
  const { t } = useTranslation('accueil');
  const { data, error, isFetching, isPaused, refetch } = useOp(moneyCashThirteenWeeks, {}, { retry: false });
  if (error?.status === 403 || data?.state === 'off') return <p role="status">{t('finance.pageUnavailable')}</p>;
  if (isFetching) return <Loading rows={2} />;
  if (error || isPaused || !data) return (
    <div role="alert" className="o-finance-retry">
      {t('cashWeeks.error')}
      <button type="button" className="o-btn o-btn--secondary" onClick={() => void refetch()}>{t('retry')}</button>
    </div>
  );
  return (
    <section className="cash-weeks" aria-label={t('cashWeeks.title')}>
      <header>
        <h2>{t('cashWeeks.title')}</h2>
        <button type="button" className="o-btn o-btn--secondary" onClick={() => void refetch()}>{t('cashWeeks.refresh')}</button>
      </header>
      {data.state === 'ready' ? <Projection data={data} /> : <p>{t('cashWeeks.disabled')}</p>}
    </section>
  );
}
