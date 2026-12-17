import { moneyBankGaps, type BankGapBucket, type BankGapReport } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { formatBigIntMoney } from '../../i18n/format';
import { formatDateValue } from '../../views/list/widgets';
import { Loading } from '../../views/states/states';
import '../../i18n/ns/accueil';
import './bank-gaps.css';

const sep = ' · ';
const space = ' ';
const range = ' – ';

function Amount({ value }: { value: string }) {
  return <bdi dir="ltr">{formatBigIntMoney(value)}</bdi>;
}

function Proof({ data, page, count, move }: { data: BankGapReport; page: number; count: number; move: (page: number) => void }) {
  const { t } = useTranslation('accueil');
  return (
    <>
      <ul>
        {data.rows.map(r => (
          <li key={r.id}>
            <div>
              <bdi>{r.bank ?? t('bankGaps.unassigned')}</bdi>{sep}<bdi dir="ltr">{formatDateValue(r.day)}</bdi>
              <small>
                {r.statementEnd ? <>{t('bankGaps.statement')}{space}<bdi dir="ltr">{formatDateValue(r.statementEnd)}</bdi>{sep}{t('bankGaps.line')}</>
                  : t('bankGaps.payment')}
                {space}<bdi dir="ltr">{r.reference}</bdi>{r.status && <>{sep}{t(`bankGaps.${r.status}`)}</>}
              </small>
              {r.original !== r.centimes && <small>{t('bankGaps.original')}{space}<Amount value={r.original} /></small>}
            </div>
            <strong><Amount value={r.centimes} /></strong>
          </li>
        ))}
      </ul>
      <div className="o-bank-pages">
        {page > 1 && <button type="button" className="o-btn o-btn--secondary" onClick={() => move(page - 1)}>{t('weekly.previous')}</button>}
        {page > 1 && !data.rows.length && <small>{t('bankGaps.changed')}</small>}
        {page < Math.ceil(count / 25) &&
          <button type="button" className="o-btn o-btn--secondary" onClick={() => move(page + 1)}>{t('weekly.next')}</button>}
      </div>
    </>
  );
}

function Account({ account }: { account: BankGapReport['accounts'][number] }) {
  const { t } = useTranslation('accueil');
  const { statement, lastReconciled } = account;
  return (
    <article>
      <h3><bdi>{account.label}</bdi>{!account.active && <>{sep}{t('bankGaps.inactive')}</>}</h3>
      <p>{lastReconciled ? <>{t('bankGaps.last')}{space}<bdi dir="ltr">{formatDateValue(lastReconciled)}</bdi></> : t('bankGaps.noLast')}</p>
      {account.ledgerGap && <p>{t('bankGaps.ledgerGap')}</p>}
      {statement ? (
        <details>
          <summary>
            {statement.stale && <strong>{t('bankGaps.stale')}{sep}</strong>}
            {t('bankGaps.statement')}{space}<bdi dir="ltr">{formatDateValue(statement.to)}</bdi>
          </summary>
          <small><bdi dir="ltr">{formatDateValue(statement.from)}{range}{formatDateValue(statement.to)}</bdi>{sep}{t(`bankGaps.${statement.status}`)}</small>
          <p>{t('bankGaps.closing')}{space}<Amount value={statement.closing} /></p>
        </details>
      ) : <small>{t('bankGaps.missing')}</small>}
    </article>
  );
}

export function BankGaps() {
  const { t } = useTranslation('accueil');
  const [selection, select] = useState<{ bucket?: BankGapBucket; page: number; revision?: string }>({ page: 1 });
  const { bucket, page } = selection;
  const { data, isFetching, error, isPaused, refetch } = useOp(moneyBankGaps, selection, { retry: false });
  if (error?.status === 403 || data?.state === 'off') return <p role="status">{t('finance.pageUnavailable')}</p>;
  if (isFetching) return <Loading rows={3} />;
  if (error || isPaused || !data) return (
    <div role="alert" className="o-finance-retry">
      {t('bankGaps.error')}
      <button type="button" className="o-btn o-btn--secondary" onClick={() => void refetch()}>{t('retry')}</button>
    </div>
  );
  if (data.state === 'changed') return (
    <div role="status">
      <p>{t('bankGaps.changed')}</p>
      <button type="button" className="o-btn o-btn--secondary" onClick={() => select({ page: 1 })}>{t('weekly.refresh')}</button>
    </div>
  );
  if (data.state !== 'ready') return <p>{t('bankGaps.restricted')}</p>;
  return (
    <section className="o-bank-gaps" aria-label={t('bankGaps.title')}>
      <header>
        <h2>{t('bankGaps.title')}</h2>
        <button type="button" className="o-btn o-btn--secondary" onClick={() => void refetch()}>{t('weekly.refresh')}</button>
      </header>
      <p>{t('bankGaps.scope')}{space}<bdi dir="ltr">{formatDateValue(data.today)}</bdi></p>
      {!data.sales && <small>{t('bankGaps.noSales')}</small>}
      {!data.ledgerLive && <small>{t('bankGaps.noLedger')}</small>}
      {!data.accounts.some(a => a.statement) && <p>{t('bankGaps.missing')}</p>}
      {data.totals.length > 0 && <small>{t('bankGaps.overlap')}</small>}
      {data.totals.map(g => (
        <div key={g.bucket}>
          <button type="button" className="o-bank-total" aria-expanded={bucket === g.bucket}
            onClick={() => select(bucket === g.bucket ? { page: 1 } : { bucket: g.bucket, page: 1, revision: g.revision })}>
            <span>{t(`bankGaps.${g.bucket}`)}<small>{t('bankGaps.proof', { count: g.count })}</small></span>
            <strong><Amount value={g.centimes} /></strong>
          </button>
          {bucket === g.bucket && <Proof data={data} page={page} count={g.count} move={p => select({ bucket: g.bucket, page: p, revision: g.revision })} />}
        </div>
      ))}
      {bucket && !data.totals.some(g => g.bucket === bucket) && <p>{t('bankGaps.changed')}</p>}
      {!data.totals.length && data.accounts.length > 0 && data.sales && data.ledgerLive &&
        data.accounts.every(a => a.statement && !a.ledgerGap) && <p>{t('bankGaps.empty')}</p>}
      {data.accounts.map(account => <Account key={account.id} account={account} />)}
    </section>
  );
}
