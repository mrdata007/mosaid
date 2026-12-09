// W4-7b: Treasury alerts for cheques & LCN (issued cheques / LCN to be debited within 3 days, LCN falling due this week + issued cheques in circulation
// vs available bank balance). Server computes every figure (instruments.alerts); FR + AR RTL, 375 px.
import { instrumentsAlerts, type OpOutput } from '@erp/contract';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { useLabel, usePermissions } from '../../shell/context';
import { formatDateValue } from '../../views/list/widgets';
import type { LabelKey } from '../registry';

const ak = (s: string) => `compta:portefeuille.alerts.${s}` as LabelKey;
type AlertsData = OpOutput<typeof instrumentsAlerts>;
type LcnGroup = NonNullable<AlertsData['lcnDueThisWeek']['outgoing']>;
type IssuedDue = NonNullable<NonNullable<AlertsData['issuedFollowup']>['dueSoon']>;

function dueText(days: number): string {
  if (days <= 0) return i18n.t('portefeuille.alerts.lcnDueToday', { ns: 'compta' });
  return i18n.t('portefeuille.alerts.lcnDueInDays', { ns: 'compta', count: days });
}

function LcnCard({ group, titleKey }: { group: LcnGroup; titleKey: 'lcnOutTitle' | 'lcnInTitle' }) {
  const label = useLabel();
  if (group.count === 0) return null;
  return (
    <section className="o-cheque-alert o-cheque-alert--warning" role="status">
      <header className="o-cheque-alert__head">
        <strong className="o-cheque-alert__title">
          {i18n.t(`portefeuille.alerts.${titleKey}`, { ns: 'compta', count: group.count })}
        </strong>
        <span className="o-cheque-alert__total">
          {label(ak('lcnDueTotal'))} <Money centimes={group.totalCentimes} />
        </span>
      </header>
      <ul className="o-cheque-alert__list">
        {group.items.slice(0, 5).map((item) => (
          <li key={item.id} className="o-cheque-alert__item">
            <span className="o-cheque-alert__partner">{item.partnerName}</span>
            <span className="o-cheque-alert__meta">
              {item.instrumentNumber && <bdi>{item.instrumentNumber}</bdi>}
              <span>{formatDateValue(item.dueDate)}</span>
              <span>{dueText(item.daysUntilDue)}</span>
            </span>
            <span className="o-cheque-alert__amount">
              <Money centimes={item.amountCentimes} />
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Issued cheques / LCN to be debited within 3 days (server: instruments.alerts issuedFollowup.dueSoon), with the amount. */
export function IssuedDueCard({ group }: { group: IssuedDue }) {
  const label = useLabel();
  if (group.count === 0) return null;
  return (
    <section className="o-cheque-alert o-cheque-alert--warning" role="status" data-testid="issued-due-alert">
      <header className="o-cheque-alert__head">
        <strong className="o-cheque-alert__title">{i18n.t('portefeuille.alerts.issuedDueTitle', { ns: 'compta', count: group.count })}</strong>
        <span className="o-cheque-alert__total">
          {label(ak('lcnDueTotal'))} <Money centimes={group.totalCentimes} />
        </span>
      </header>
      <ul className="o-cheque-alert__list">
        {group.items.slice(0, 5).map((item) => (
          <li key={item.id} className="o-cheque-alert__item">
            <span className="o-cheque-alert__partner">{item.payeeName}</span>
            <span className="o-cheque-alert__meta">
              {item.instrumentNumber && <bdi>{item.instrumentNumber}</bdi>}
              <span>{formatDateValue(item.dueDate)}</span>
              <span>{dueText(item.daysUntilDue)}</span>
            </span>
            <span className="o-cheque-alert__amount">
              <Money centimes={item.amountCentimes} />
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function withColon(text: string): string {
  return `${text} : `;
}

function balanceHeading(base: string, asOf: string | null): string {
  if (!asOf) return withColon(base);
  const dated = i18n.t('portefeuille.alerts.bankBalanceAsOf', { ns: 'compta', date: formatDateValue(asOf) });
  return withColon(`${base} (${dated})`);
}

function circulationHeading(count: number): string {
  return `${i18n.t('portefeuille.alerts.circulationCount', { ns: 'compta', count })} · `;
}

/** Compact or full circulation-vs-bank-balance alert (also usable inside NewChequeDialog). */
export function CirculationAlertCard({
  circ,
  onlyWarning = false,
}: {
  circ: NonNullable<AlertsData['circulationVsBalance']>;
  onlyWarning?: boolean;
}) {
  const label = useLabel();
  if (circ.inCirculationCount === 0) return null;
  if (onlyWarning && circ.alertLevel === 'ok') return null;

  const tone = circ.alertLevel === 'danger' ? 'danger' : circ.alertLevel === 'ok' ? 'info' : 'warning';
  const msgKey =
    circ.alertLevel === 'danger'
      ? ak('dangerText')
      : circ.alertLevel === 'warning'
        ? ak('warningText')
        : circ.alertLevel === 'unknown_balance'
          ? ak('unknownBalanceText')
          : null;

  return (
    <section
      className={`o-cheque-alert o-cheque-alert--${tone}`}
      role={circ.alertLevel === 'danger' ? 'alert' : 'status'}
      data-testid="cheque-circulation-alert"
    >
      <header className="o-cheque-alert__head">
        <strong className="o-cheque-alert__title">{label(ak('circulationTitle'))}</strong>
        <span className="o-cheque-alert__total">
          {circulationHeading(circ.inCirculationCount)}
          <Money centimes={circ.inCirculationCentimes} />
        </span>
      </header>
      {msgKey && <p className="o-cheque-alert__msg">{label(msgKey)}</p>}
      {circ.bankBalanceCentimes !== null && (
        <div className="o-cheque-alert__stats">
          <span className="o-cheque-alert__stat">
            {balanceHeading(label(ak('bankBalance')), circ.bankBalanceAsOf)}
            <Money centimes={circ.bankBalanceCentimes} />
          </span>
          {circ.projectedBalanceCentimes !== null && (
            <span className="o-cheque-alert__stat">
              {withColon(label(ak('projectedBalance')))}
              <Money centimes={circ.projectedBalanceCentimes} />
            </span>
          )}
        </div>
      )}
    </section>
  );
}

/** Banner rendered on Portefeuille (list + kanban) when any LCN-due or circulation alert is active. */
export function ChequeAlertsBanner() {
  const permissions = usePermissions();
  const label = useLabel();
  const allowed = permissions.has('payments.view') || permissions.has('supplier_payments.view');
  const q = useOp(instrumentsAlerts, { asOf: null }, { enabled: allowed, retry: false });
  if (!allowed || !q.data) return null;

  const outLcn = q.data.lcnDueThisWeek.outgoing;
  const inLcn = q.data.lcnDueThisWeek.incoming;
  const circ = q.data.circulationVsBalance;
  const hasLcn = (outLcn?.count ?? 0) > 0 || (inLcn?.count ?? 0) > 0;
  const hasCirc = (circ?.inCirculationCount ?? 0) > 0;
  const issuedDue = q.data.issuedFollowup?.dueSoon ?? null;
  const hasIssuedDue = (issuedDue?.count ?? 0) > 0;
  if (!hasLcn && !hasCirc && !hasIssuedDue) return null;

  return (
    <div className="o-cheque-alerts" aria-label={label(ak('title'))}>
      {issuedDue && <IssuedDueCard group={issuedDue} />}
      {outLcn && <LcnCard group={outLcn} titleKey="lcnOutTitle" />}
      {inLcn && <LcnCard group={inLcn} titleKey="lcnInTitle" />}
      {circ && <CirculationAlertCard circ={circ} />}
    </div>
  );
}
