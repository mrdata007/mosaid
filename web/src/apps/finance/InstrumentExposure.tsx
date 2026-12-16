import { moneyInstrumentExposure, type ExposurePaper, type OpInput } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { formatBigIntMoney, formatNumber0 } from '../../i18n/format';
import { formatDateValue } from '../../views/list/widgets';
import { Loading } from '../../views/states/states';
import './instrument-exposure.css';

const separator = ' · ';

function Amount({ value }: { value: string }) {
  return <bdi dir="ltr">{formatBigIntMoney(value)}</bdi>;
}

function Paper({ paper }: { paper: ExposurePaper }) {
  const { t } = useTranslation('accueil');
  const bounced = paper.status === 'bounced';
  return (
    <details className="o-exposure-paper">
      <summary>
        <span>
          <strong><bdi>{paper.party}</bdi></strong>
          <span>{t(`exposure.${paper.method}`)} <bdi>{paper.reference}</bdi>{separator}{t(`exposure.${paper.status}`)}</span>
          <span>{bounced
            ? t('exposure.rejectedOn', { date: formatDateValue(paper.changedOn) })
            : paper.dueDate ? t('exposure.due', { date: formatDateValue(paper.dueDate) }) : t('exposure.noDate')}</span>
        </span>
        <strong><Amount value={paper.amountCentimes} /></strong>
      </summary>
      <div className="o-exposure-proof">
        {paper.hasReplacement && <p>{t('exposure.replaced')}</p>}
        {paper.invoices.length === 0 ? <p>{t(bounced ? 'exposure.noProof' : 'exposure.noAllocation')}</p> : (
          <>
            {paper.ifUnpaidCentimes !== null ? (
              <p className="o-exposure-scenario">
                {t('exposure.scenario')} <strong><Amount value={paper.ifUnpaidCentimes} /></strong>
              </p>
            ) : <p>{t('exposure.reopened')}</p>}
            {paper.unallocatedCentimes !== null && paper.unallocatedCentimes !== '0' && (
              <p>{t('exposure.unallocated')} <Amount value={paper.unallocatedCentimes} /></p>
            )}
            <ul>
              {paper.invoices.map(i => (
                <li key={i.id}>
                  <strong>{t('exposure.invoice')} <bdi>{i.reference}</bdi></strong>
                  <span>{t(bounced ? 'exposure.released' : 'exposure.applied')} <Amount value={i.appliedCentimes} /></span>
                  <span>{t('exposure.open')} <Amount value={i.openCentimes} /></span>
                  {i.ifUnpaidCentimes !== null && <span>{t('exposure.ifUnpaid')} <Amount value={i.ifUnpaidCentimes} /></span>}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </details>
  );
}

/** One live snapshot per page. Never combine rejected face values and current balances. */
export function InstrumentExposure() {
  const { t } = useTranslation('accueil');
  const [input, setInput] = useState<OpInput<typeof moneyInstrumentExposure>>({});
  const query = useOp(moneyInstrumentExposure, input, { retry: false });
  const { data } = query;
  if (query.error?.status === 403 || data?.state === 'off') return <p role="status">{t('finance.pageUnavailable')}</p>;
  if (query.isError || query.isPaused) {
    return (
      <div role="alert" className="o-exposure">
        {t('exposure.error')}
        <button type="button" className="o-btn o-btn--secondary" onClick={() => void query.refetch()}>{t('retry')}</button>
      </div>
    );
  }
  if (!data || query.isFetching) return <Loading rows={2} />;
  return (
    <section className="o-exposure" aria-label={t('exposure.title')}>
      <header>
        <div>
          <h2>{t('exposure.title')}</h2>
          <span>{t('exposure.today', { date: formatDateValue(data.today) })}</span>
        </div>
        <button type="button" className="o-btn o-btn--secondary" onClick={() => void query.refetch()}>{t('exposure.refresh')}</button>
      </header>
      {data.state === 'empty' ? <p>{t('exposure.empty')}</p> : (
        <>
          <div className="o-exposure-totals">
            {(['pending', 'bounced'] as const).map(bucket => {
              const amount = data[`${bucket}Centimes`];
              return amount !== null && (
                <button type="button" key={bucket} aria-pressed={data.bucket === bucket} onClick={() => setInput({ bucket })}>
                  {t(`exposure.totals.${bucket}`)}{separator}{formatNumber0(data[`${bucket}Count`])}
                  <strong><Amount value={amount} /></strong>
                </button>
              );
            })}
          </div>
          <p>{t(data.bucket === 'pending' ? 'exposure.choose' : 'exposure.history')}</p>
          {data.items.map(paper => <Paper key={paper.id} paper={paper} />)}
          <div className="o-exposure-pages">
            {data.page > 1 && <button type="button" className="o-btn o-btn--secondary" onClick={() => setInput({ bucket: data.bucket, page: data.page - 1 })}>{t('exposure.previous')}</button>}
            {data.page * 50 < data[`${data.bucket}Count`] && <button type="button" className="o-btn o-btn--secondary" onClick={() => setInput({ bucket: data.bucket, page: data.page + 1 })}>{t('exposure.next')}</button>}
          </div>
        </>
      )}
    </section>
  );
}
