// A card of figures under an answer: a margin, the 13-week cash forecast, the period's VAT. The assistant only named the card;
// the figures are read here, with the person's own session and rights, and never go to the AI (the text history leaves them out).
import { moneyCashThirteenWeeks, moneyMargins, moneyTaxSocial, type MarginDetail, type OpOutput, type TextChatCard } from '@erp/contract';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../api/query';
import { formatBigIntMoney } from '../i18n/format';
import { ArrowRightIcon } from '../views/icons';
import { formatDateValue } from '../views/list/widgets';
import { Loading } from '../views/states/states';

const SEP = ' · ';
const RANGE = ' – ';
/** Weeks shown on the forecast card: about one month, two months, the end. */
const WEEKS = [4, 8, 13] as const;
const MAX_CHOICES = 5;

function Amount({ value }: { value: string | null }) {
  const { t } = useTranslation('accueil');
  return value === null ? <span>{t('margins.missing')}</span> : <bdi dir="ltr" data-negative={value.startsWith('-')}>{formatBigIntMoney(value)}</bdi>;
}

function Day({ value }: { value: string }) {
  return <bdi dir="ltr">{formatDateValue(value)}</bdi>;
}

function Row({ label, children, strong }: { label: ReactNode; children: ReactNode; strong?: boolean }) {
  return (
    <div className={strong ? 'mo-asst-money__row mo-asst-money__row--main' : 'mo-asst-money__row'}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

interface Read {
  data: unknown;
  error: { status?: number } | null;
  isPending: boolean;
  isPaused: boolean;
  refetch: () => unknown;
}

/** Loading, no access, failed: the same three sentences for every card. Null = the figures are there. */
function useWaiting(q: Read): ReactNode {
  const { t } = useTranslation('assistant');
  const { t: tA } = useTranslation('accueil');
  if (q.error?.status === 403) return <p>{t('money.closed')}</p>;
  if (q.error || (q.isPaused && !q.data)) {
    return (
      <div role="alert">
        <p>{t('money.error')}</p>
        <button type="button" className="mo-asst-link" onClick={() => void q.refetch()}>{tA('retry')}</button>
      </div>
    );
  }
  return q.isPending ? <Loading rows={2} /> : null;
}

function MarginFigures({ data }: { data: MarginDetail }) {
  const { t } = useTranslation('accueil');
  return (
    <>
      <p className="mo-asst-money__name"><bdi>{data.name}</bdi></p>
      <dl>
        <Row label={t('margins.margin')} strong><Amount value={data.margin} /></Row>
        <Row label={t('margins.sales')}><Amount value={data.sales} /></Row>
        <Row label={t('margins.costs')}><Amount value={data.costs} /></Row>
      </dl>
      <p>{t('margins.hint')}{SEP}{t(`margins.basis.${data.basis}`)}</p>
      {data.issues.map((k) => <p key={k}>{t(`margins.issue.${k}`)}</p>)}
    </>
  );
}

function MarginCard({ scope, search }: Omit<Extract<TextChatCard, { kind: 'margins' }>, 'kind'>) {
  const { t } = useTranslation('assistant');
  const [picked, setPicked] = useState<string | null>(null);
  const found = useOp(moneyMargins, { scope, id: null, search }, { retry: false });
  const list = found.data?.state === 'list' ? found.data : null;
  // The name the assistant understood may not be the name typed in Mosaid: nothing found = the first names to pick from.
  const missed = search !== '' && list?.items.length === 0;
  const all = useOp(moneyMargins, { scope, id: null, search: '' }, { retry: false, enabled: missed });
  const only = list?.items.length === 1 && search !== '' ? list.items[0]!.id : null;
  const id = picked ?? only;
  const detail = useOp(moneyMargins, { scope, id, search: '' }, { retry: false, enabled: id !== null });
  const waiting = useWaiting(id !== null ? detail : missed ? all : found);
  if (waiting) return waiting;
  if (id !== null) return detail.data?.state === 'detail' ? <MarginFigures data={detail.data} /> : <p>{t('money.closed')}</p>;
  const shown = missed ? all.data : found.data;
  if (shown?.state !== 'list') return <p>{t('money.closed')}</p>;
  if (shown.items.length === 0) return <p>{t('money.none')}</p>;
  return (
    <>
      <p>{missed ? <>{t('money.notFound')}{SEP}<bdi>{search}</bdi></> : t('money.pick')}</p>
      <div className="mo-asst-msg__links">
        {shown.items.slice(0, MAX_CHOICES).map((x) => (
          <button key={x.id} type="button" className="mo-asst-link" onClick={() => setPicked(x.id)}><bdi>{x.name}</bdi></button>
        ))}
      </div>
      {(shown.more || shown.items.length > MAX_CHOICES) && <p>{t('money.more')}</p>}
    </>
  );
}

function CashFigures({ data }: { data: Extract<OpOutput<typeof moneyCashThirteenWeeks>, { state: 'ready' }> }) {
  const { t } = useTranslation('accueil');
  return (
    <>
      {data.opening && (
        <>
          <dl><Row label={t('cashWeeks.opening')} strong><Amount value={data.opening.centimes} /></Row></dl>
          {(['with', 'without'] as const).map((k) => {
            const zero = k === 'with' ? data.firstWith : data.firstWithout;
            return (
              <div key={k}>
                <p className="mo-asst-money__name">{t(`cashWeeks.${k}`)}</p>
                <dl>
                {WEEKS.map((n) => {
                  const w = data.weeks[n - 1]!;
                  return w[k] !== null && (
                    <Row key={n} label={<>{t('cashWeeks.week', { number: String(n) })}{SEP}<Day value={w.to} /></>}><Amount value={w[k]} /></Row>
                  );
                })}
                <Row label={t('cashWeeks.first')}>{zero ? <strong data-negative="true"><Day value={zero} /></strong> : t('cashWeeks.none')}</Row>
                </dl>
              </div>
            );
          })}
        </>
      )}
      {(data.basis === 'bank' || data.basis === 'paper' || data.basis === 'partial' || data.basis === 'empty') && <p>{t(`cashWeeks.${data.basis}`)}</p>}
      {!data.payroll && <p>{t('cashWeeks.payroll')}</p>}
      {!data.vat && <p>{t('cashWeeks.vat')}</p>}
    </>
  );
}

function CashCard() {
  const { t } = useTranslation('assistant');
  const { t: tA } = useTranslation('accueil');
  const q = useOp(moneyCashThirteenWeeks, {}, { retry: false });
  const waiting = useWaiting(q);
  if (waiting) return waiting;
  if (q.data?.state === 'disabled') return <p>{tA('cashWeeks.disabled')}</p>;
  return q.data?.state === 'ready' ? <CashFigures data={q.data} /> : <p>{t('money.closed')}</p>;
}

function VatCard() {
  const { t } = useTranslation('assistant');
  const { t: tA } = useTranslation('accueil');
  const q = useOp(moneyTaxSocial, {}, { retry: false });
  const waiting = useWaiting(q);
  if (waiting) return waiting;
  if (q.data?.state === 'restricted') return <p>{tA('taxSocial.restricted')}</p>;
  if (q.data?.state !== 'ready') return <p>{t('money.closed')}</p>;
  const { vat } = q.data;
  if (!vat) return <p>{tA('taxSocial.unconfirmed')}</p>;
  return (
    <>
      <p className="mo-asst-money__name"><Day value={vat.start} />{RANGE}<Day value={vat.end} /></p>
      {vat.estimate === null ? <p>{tA('taxSocial.missing')}</p> : (
        <dl>
          <Row label={tA('taxSocial.net')} strong><Amount value={vat.estimate} /></Row>
          {vat.rows.map((r) => (
            <Row key={r.side + String(r.rateBp)} label={<>
              {tA(`taxSocial.${r.side}`)}
              {r.rateBp !== null && <>{SEP}<bdi dir="ltr">{tA('taxSocial.rate', { rate: r.rateBp / 100 })}</bdi></>}
            </>}><Amount value={r.centimes} /></Row>
          ))}
        </dl>
      )}
      {vat.declaration && (
        <dl>
          <Row label={tA('taxSocial.due')}><Amount value={vat.declaration.due} /></Row>
          <Row label={tA('taxSocial.credit')}><Amount value={vat.declaration.credit} /></Row>
        </dl>
      )}
      <p>{tA('taxSocial.base')}{SEP}<Day value={vat.baseDate} /></p>
      {vat.estimate !== null && <p>{tA('taxSocial.formula')}</p>}
    </>
  );
}

/** Where the whole detail is; the page keeps its own rules on who opens it. */
export const CARD_SCREENS = { margins: '/a/finance/marges', cash: '/a/finance/tresorerie', vat: '/a/finance/fiscalite' } as const;

export function MoneyCard({ card, onLink }: { card: TextChatCard; onLink: () => void }) {
  const { t } = useTranslation('assistant');
  const title = t(`money.title.${card.kind}`);
  return (
    <section className="mo-asst-money" aria-label={title}>
      <h3>{title}</h3>
      {card.kind === 'margins' ? <MarginCard scope={card.scope} search={card.search} /> : card.kind === 'cash' ? <CashCard /> : <VatCard />}
      <Link className="mo-asst-link" to={CARD_SCREENS[card.kind]} onClick={onLink}>
        {t('money.open')}
        <ArrowRightIcon className="mo-asst-link__arrow" />
      </Link>
    </section>
  );
}
