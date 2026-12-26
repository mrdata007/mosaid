import { meCompany, moneyMargins, type MarginDetail, type MarginScope } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { formatBigIntMoney } from '../../i18n/format';
import { formatDateValue } from '../../views/list/widgets';
import { Loading } from '../../views/states/states';
import { InfoHint } from '../../views/info/InfoHint';
import '../../i18n/ns/accueil';
import './margins.css';

const dot = ' · ';
const space = ' ';
type Line = MarginDetail['rows'][number];

function Amount({ value }: { value: string | null }) {
  const { t } = useTranslation('accueil');
  return value === null ? <span>{t('margins.missing')}</span>
    : <bdi dir="ltr" data-negative={value.startsWith('-')}>{formatBigIntMoney(value)}</bdi>;
}

function Time({ minutes }: { minutes: string }) {
  const { t } = useTranslation('accueil');
  const [whole, fraction] = minutes.split('.');
  const count = BigInt(whole!);
  const rest = String(count % 60n) + (fraction ? ',' + fraction : '');
  return <span>{count >= 60n && <><bdi dir="ltr">{String(count / 60n)}</bdi>{space}{t('margins.hours')}{space}</>}
    <bdi dir="ltr">{rest}</bdi>{space}{t('margins.minutes')}</span>;
}

function Rows({ rows, unit }: { rows: Line[]; unit: string | null }) {
  const { t } = useTranslation('accueil');
  if (!rows.length) return <p>{t('margins.none')}</p>;
  return (
    <ul>{rows.map((row, i) => (
      <li key={i}>
        <span>{t(`margins.kind.${row.kind}`)}
          {row.reference && <>{dot}<bdi>{row.reference}</bdi></>}
          {row.date && <>{dot}<bdi dir="ltr">{formatDateValue(row.date)}</bdi></>}
        </span>
        {row.minutes !== null && <Time minutes={row.minutes} />}
        {row.quantity !== null && <span><bdi dir="ltr">{row.quantity}</bdi>{space}<bdi>{unit}</bdi></span>}
        {row.amount !== null && <span>{t('margins.lineTotal')}{space}<Amount value={row.amount} /></span>}
        {row.kind !== 'days' && row.kind !== 'steps' && row.kind !== 'sheets' && <strong><Amount value={row.centimes} /></strong>}
      </li>
    ))}</ul>
  );
}

function ProjectCosts({ rows }: { rows: Line[] }) {
  const { t } = useTranslation('accueil');
  return (
    <>
      {(['material','labour','subcontract','other'] as const).map(kind => {
        const parts = rows.filter(r => r.kind === kind);
        const total = parts.reduce<bigint | null>((sum, r) =>
          sum === null || r.centimes === null ? null : sum + BigInt(r.centimes), 0n);
        const logs = kind === 'labour' ? rows.filter(r => ['steps','sheets','days'].includes(r.kind)) : [];
        if (!parts.length) return <p key={kind}>{t(`margins.kind.${kind}`)}{dot}{t('margins.none')}</p>;
        return (
          <details key={kind}>
            <summary>{t(`margins.kind.${kind}`)}{dot}<Amount value={total === null ? null : String(total)} /></summary>
            {kind === 'labour' && <p>{t('margins.time')}</p>}
            <Rows rows={[...parts, ...logs]} unit={null} />
          </details>
        );
      })}
    </>
  );
}

function Detail({ data, scope }: { data: MarginDetail; scope: MarginScope }) {
  const { t } = useTranslation('accueil');
  const sales = data.rows.filter(r => r.kind === 'sale' || r.kind === 'credit');
  const runs = data.rows.filter(r => r.kind === 'runTime' || r.kind === 'runMaterial');
  const costs = data.rows.filter(r => !['sale', 'credit', 'runTime', 'runMaterial'].includes(r.kind));
  const product = scope === 'product';
  return (
    <>
      <h3><bdi>{data.name}</bdi></h3>
      <p>
        {t(scope === 'price' ? 'margins.price' : 'margins.hint')}{dot}{t(`margins.basis.${data.basis}`)}
        <InfoHint label={t(scope === 'price' ? 'margins.scope.price' : 'margins.margin')}>
          {t(scope === 'price' ? 'margins.priceInfo' : 'margins.hintInfo')}
          {product && <><br />{t('margins.product')}</>}
        </InfoHint>
      </p>
      {data.issues.map(k => <p key={k}>{t(`margins.issue.${k}`)}</p>)}
      {scope === 'price' ? (
        <Rows rows={data.rows} unit={data.unit} />
      ) : <>
        {product && <p>{t('margins.productNote')}</p>}
        <details open>
          <summary>{t('margins.margin')}{dot}<Amount value={data.margin} /></summary>
          <details>
            <summary>{t('margins.sales')}{dot}<Amount value={data.sales} /></summary>
            <Rows rows={sales} unit={data.unit} />
          </details>
          <details>
            <summary>{t('margins.costs')}{dot}<Amount value={data.costs} /></summary>
            {product ? <Rows rows={costs} unit={data.unit} /> : <ProjectCosts rows={costs} />}
          </details>
        </details>
        {product && <details>
          <summary>{t('margins.run')}</summary>
          <Rows rows={runs} unit={null} />
        </details>}
      </>}
    </>
  );
}

export function Margins() {
  const { t } = useTranslation('accueil');
  const [picked, setScope] = useState<MarginScope | null>(null);
  // Construction pack off (0175): no chantier tab, the margins open on products.
  const sites = useOp(meCompany, {}).data?.constructionPack !== false;
  const scope = picked ?? (sites ? 'site' : 'product');
  const [id, setId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [text, setText] = useState('');
  const query = useOp(moneyMargins, { scope, id, search }, { retry: false });
  const { data } = query;
  if (query.error?.status === 403 || data?.state === 'off') return <p role="status">{t('finance.pageUnavailable')}</p>;
  return (
    <section className="o-margins" aria-label={t('margins.title')}>
      {id && <button className="o-btn o-btn--secondary" type="button" onClick={() => setId(null)}>{t('margins.back')}</button>}
      {query.isFetching ? <Loading rows={2} /> : query.isPaused || query.error ?
        <div role="alert" className="o-finance-retry">
          {t('margins.error')}
          <button className="o-btn o-btn--secondary" type="button" onClick={() => void query.refetch()}>{t('retry')}</button>
        </div>
        : data?.state === 'detail' ? <Detail data={data} scope={scope} /> : data?.state === 'list' && <>
          <nav aria-label={t('margins.title')}>
            {data.scopes.filter(k => sites || k !== 'site').map(k => <button key={k} type="button" aria-pressed={scope === k}
              className={scope === k ? 'o-btn o-btn--primary' : 'o-btn o-btn--secondary'}
              onClick={() => { setScope(k); setSearch(''); setText(''); }}>{t(`margins.scope.${k}`)}</button>)}
          </nav>
          <form onSubmit={e => { e.preventDefault(); setSearch(text.trim()); }}>
            <input className="o-field__input" type="search" maxLength={100} value={text} onChange={e => setText(e.target.value)}
              aria-label={t('margins.filter')} placeholder={t('margins.filter')} />
            <button className="o-btn o-btn--secondary" type="submit">{t('margins.go')}</button>
          </form>
          {!data.items.length && <p>{t('margins.empty')}</p>}
          {data.items.map(x => <button type="button" className="o-btn o-btn--secondary" key={x.id}
            onClick={() => setId(x.id)}><bdi>{x.name}</bdi></button>)}
          {data.more && <p>{t('margins.more')}</p>}
        </>}
    </section>
  );
}
