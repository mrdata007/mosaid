import { moneyTaxSocial, type TaxSocialReport } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { formatBigIntMoney } from '../../i18n/format';
import { formatDateValue } from '../../views/list/widgets';
import { Loading } from '../../views/states/states';
import { InfoHint } from '../../views/info/InfoHint';
import '../../i18n/ns/accueil';
import './tax-social.css';

const sep = ' · ';
const range = ' – ';
function Amount({ value }: { value: string }) {
  return <bdi dir="ltr">{formatBigIntMoney(value)}</bdi>;
}

function Vat({ vat }: Pick<TaxSocialReport, 'vat'>) {
  const { t } = useTranslation('accueil');
  if (!vat) return <p>{t('taxSocial.unconfirmed')}</p>;
  const filed = vat.declaration;
  return (
    <>
      <p>{t(`taxSocial.${vat.period}`)}{sep}{t(`taxSocial.${vat.regime}`)}</p>
      <strong><bdi dir="ltr">{formatDateValue(vat.start)}{range}{formatDateValue(vat.end)}</bdi></strong>
      <p>
        {t('taxSocial.base')}{sep}<bdi dir="ltr">{formatDateValue(vat.baseDate)}</bdi>
        <InfoHint label={t('taxSocial.base')}>{t('taxSocial.calendarInfo')}</InfoHint>
      </p>
      <small>{t('taxSocial.calendar')}</small>
      {vat.estimate === null ? <p>{t('taxSocial.missing')}</p> : (
        <details>
          <summary>{t('taxSocial.net')}{sep}<Amount value={vat.estimate} /></summary>
          <small>{t('taxSocial.formula')}</small>
          <ul>
            {vat.rows.map(row => (
              <li key={row.side + sep + row.rateBp}>
                {t(`taxSocial.${row.side}`)}
                {row.rateBp !== null && <>{sep}<bdi dir="ltr">{t('taxSocial.rate', { rate: row.rateBp / 100 })}</bdi></>}
                {sep}<Amount value={row.centimes} />
              </li>
            ))}
          </ul>
        </details>
      )}
      {filed && (
        <details>
          <summary>{t('taxSocial.declared')}</summary>
          <small><bdi dir="ltr">{filed.id}</bdi></small>
          <p>{t('taxSocial.due')}{sep}<Amount value={filed.due} /></p>
          <p>{t('taxSocial.credit')}{sep}<Amount value={filed.credit} /></p>
        </details>
      )}
      <small>{t('taxSocial.unlinked')}</small>
    </>
  );
}

function Contributions({ cnss }: { cnss: NonNullable<TaxSocialReport['cnss']> }) {
  const { t } = useTranslation('accueil');
  return (
    <section>
      <h3>
        {t('taxSocial.cnss')}
        <InfoHint label={t('taxSocial.cnss')}>{t('taxSocial.noDateInfo')}</InfoHint>
      </h3>
      <small>{t('taxSocial.noDate')}</small>
      {!cnss.length && <p>{t('taxSocial.empty')}</p>}
      {cnss.map(run => (
        <details key={run.id}>
          <summary>
            <bdi dir="ltr">{run.month.slice(0, 7)}</bdi>{sep}
            {run.remaining === null ? t('taxSocial.unknown') : <>{t('taxSocial.remaining')}{sep}<Amount value={run.remaining} /></>}
          </summary>
          <small>{t('taxSocial.run')}{sep}<bdi dir="ltr">{run.id}</bdi></small>
          {run.contribution === null ? <p>{t('taxSocial.noLine')}</p> : (
            <p>{t('taxSocial.contribution')}{sep}<Amount value={run.contribution} /></p>
          )}
          {run.transfers.length === 0 && <p>{t('taxSocial.noTransfer')}</p>}
          {run.transfers.map(p => (
            <div key={p.id}>
              <p>{t('taxSocial.transfer')}{sep}<bdi dir="ltr">{formatDateValue(p.date)}</bdi>{sep}<Amount value={p.centimes} /></p>
              <small><bdi dir="ltr">{p.id}</bdi></small>
            </div>
          ))}
          {run.checkCheques && <small>{t('taxSocial.cheque')}</small>}
        </details>
      ))}
    </section>
  );
}

export function TaxSocial() {
  const { t } = useTranslation('accueil');
  const { data, error, isFetching, isPaused, refetch } = useOp(moneyTaxSocial, {}, { retry: false });
  if (error?.status === 403 || data?.state === 'off') return <p role="status">{t('finance.pageUnavailable')}</p>;
  if (isFetching) return <Loading rows={2} />;
  if (isPaused || error || !data) return (
    <p className="o-finance-retry">{t('taxSocial.error')}
      <button type="button" className="o-btn o-btn--secondary" onClick={() => void refetch()}>{t('taxSocial.retry')}</button>
    </p>
  );
  if (data.state !== 'ready') return <p>{t('taxSocial.restricted')}</p>;
  return (
    <div className="o-tax-social">
      <header>
        <h2>{t('taxSocial.title')}</h2>
        <button type="button" className="o-btn o-btn--secondary" onClick={() => void refetch()}>{t('cashWeeks.refresh')}</button>
      </header>
      <p>{t('taxSocial.status')}{sep}<bdi dir="ltr">{formatDateValue(data.today)}</bdi></p>
      <section>
        <h3>{t('taxSocial.vat')}</h3>
        <Vat vat={data.vat} />
      </section>
      {data.cnss && <Contributions cnss={data.cnss} />}
    </div>
  );
}
