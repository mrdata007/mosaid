// Comptabilité › Analyse › Alertes (spec §10): filterable list, overflow "et N autres", detail panel
// with per-row read-time permission check (finance_alerts.get by ?id=...), neutral FR/AR wording,
// Vu / C'est normal / À corriger / Muet / "Demander une vérification" (bills.request_check).
import {
  billsRequestCheck,
  FINANCE_ALERT_RULES,
  FINANCE_ALERT_STATUSES,
  financeAgentStatus,
  financeAlertsDecide,
  financeAlertsGet,
  financeAlertsList,
  financeAlertsMute,
  type FinanceAlertRule,
  type FinanceAlertStatus,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { ApiFailure } from '../../../api/errors';
import { refreshAfterWrite, useApiClient, useOp } from '../../../api/query';
import { Money } from '../../../i18n/Money';
import { formatDateValue } from '../../../views/list/widgets';
import { Empty, ErrorState, Loading } from '../../../views/states/states';
import '../../../views/form/form.css';
import '../../../views/form/formbar.css';
import './finance.css';
import { PageTitle } from '../../page-title';

function linkUrl(type: string, id: string, parentId: string | null): string | null {
  switch (type) {
    case 'supplier_invoice':
      return `/a/comptabilite/factures-fournisseurs/${id}`;
    case 'supplier_invoice_line':
      return parentId ? `/a/comptabilite/factures-fournisseurs/${parentId}` : '/a/comptabilite/factures-fournisseurs';
    case 'invoice':
      return `/a/comptabilite/factures/${id}`;
    case 'invoice_line':
      return parentId ? `/a/comptabilite/factures/${parentId}` : '/a/comptabilite/factures';
    case 'payment':
      return `/a/comptabilite/paiements/${id}`;
    case 'supplier':
      return `/a/comptabilite/fournisseurs/${id}`;
    case 'stock_movement':
      return '/a/inventaire/mouvements';
    case 'cash_movement':
      return '/a/comptabilite/tableau-de-bord';
    default:
      return null;
  }
}

const SP = ' ';

type AlertErrKey =
  | 'financeAgent.errors.self_decision'
  | 'financeAgent.errors.reason_required'
  | 'financeAgent.errors.finance_agent_off'
  | 'financeAgent.errors.generic';

function errKey(err: unknown): AlertErrKey {
  if (err instanceof ApiFailure) {
    if (err.code === 'self_decision') return 'financeAgent.errors.self_decision';
    if (err.code === 'reason_required') return 'financeAgent.errors.reason_required';
    if (err.code === 'finance_agent_off') return 'financeAgent.errors.finance_agent_off';
  }
  return 'financeAgent.errors.generic';
}

export function FinanceAlertsPage() {
  const { t, i18n } = useTranslation('compta');
  const client = useApiClient();
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const paramId = searchParams.get('id');

  const [ruleFilter, setRuleFilter] = useState<FinanceAlertRule | ''>('');
  const [statusFilter, setStatusFilter] = useState<FinanceAlertStatus | ''>('');
  const [reason, setReason] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // G3: while the agent is off its actions (decide, mute) are refused by the server: they are not drawn
  const agent = useOp(financeAgentStatus, {}, { retry: false });
  const agentOff = agent.data !== undefined && !agent.data.enabled;
  const list = useOp(financeAlertsList, {
    rule: ruleFilter || null,
    status: statusFilter || null,
    limit: 50,
    offset: 0,
  });

  const activeId = paramId ?? list.data?.rows[0]?.id ?? null;
  const detail = useOp(
    financeAlertsGet,
    { alertId: activeId ?? '00000000-0000-4000-8000-000000000000' },
    { enabled: activeId !== null, retry: false },
  );

  const lang = i18n.language.startsWith('ar') ? 'ar' : 'fr';

  const selectAlert = (id: string) => {
    setFeedback(null);
    setReason('');
    setSearchParams({ id });
  };

  const decide = async (status: 'vu' | 'normal' | 'a_corriger') => {
    if (!detail.data) return;
    setBusy(true);
    setFeedback(null);
    try {
      await client.callOp(financeAlertsDecide, {
        clientEventId: crypto.randomUUID(),
        alertId: detail.data.id,
        status,
        reason: reason.trim() || null,
      });
      setReason('');
      await refreshAfterWrite(qc, { only: ['finance_alerts.', 'finance_letters.'] });
    } catch (e) {
      setFeedback(t(errKey(e)));
    } finally {
      setBusy(false);
    }
  };

  const mute = async (target: 'supplier' | 'item') => {
    if (!detail.data) return;
    setBusy(true);
    setFeedback(null);
    try {
      await client.callOp(financeAlertsMute, {
        clientEventId: crypto.randomUUID(),
        rule: detail.data.rule,
        supplierId: target === 'supplier' ? detail.data.supplierId : null,
        itemId: target === 'item' ? detail.data.itemId : null,
        reason: reason.trim(),
      });
      setReason('');
      setFeedback(t('financeAgent.mutedDone'));
      await refreshAfterWrite(qc, { only: ['finance_alerts.', 'finance_agent.'] });
    } catch (e) {
      setFeedback(t(errKey(e)));
    } finally {
      setBusy(false);
    }
  };

  const requestBillCheck = async () => {
    if (!detail.data) return;
    const billLink = detail.data.links.find((l) => l.type === 'supplier_invoice' || l.type === 'supplier_invoice_line');
    const billId = billLink?.parentId ?? billLink?.id;
    if (!billId) return;
    setBusy(true);
    setFeedback(null);
    try {
      await client.callOp(billsRequestCheck, { billId });
      setFeedback(t('financeAgent.checkRequested'));
    } catch (e) {
      setFeedback(t(errKey(e)));
    } finally {
      setBusy(false);
    }
  };

  if (list.isPending && !paramId) return <Loading rows={4} />;

  const rows = list.data?.rows ?? [];
  const overflow = list.data?.overflow ?? [];
  const alert = detail.data ?? null;

  return (
    <div className="mo-fin-page" data-bureau="journal" data-finance-alerts="">
      <header className="mo-fin-header">
        <PageTitle>{t('financeAgent.alertsTitle')}</PageTitle>
      </header>

      <div className="mo-fin-filters o-formbar">
        <div className="o-field" data-size="list" data-long>
          <label className="o-field__label" htmlFor="fin-filter-rule">
            {t('financeAgent.filterRule')}
          </label>
          <select id="fin-filter-rule" className="o-field__input" value={ruleFilter} onChange={(e) => setRuleFilter(e.target.value as FinanceAlertRule | '')}>
            <option value="">{t('financeAgent.allRules')}</option>
            {FINANCE_ALERT_RULES.map((r) => (
              <option key={r} value={r}>
                {t(`financeAgent.rules.${r}`)}
              </option>
            ))}
          </select>
        </div>

        <div className="o-field" data-size="list">
          <label className="o-field__label" htmlFor="fin-filter-status">
            {t('financeAgent.filterStatus')}
          </label>
          <select id="fin-filter-status" className="o-field__input" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as FinanceAlertStatus | '')}>
            <option value="">{t('financeAgent.allStatuses')}</option>
            {FINANCE_ALERT_STATUSES.map((st) => (
              <option key={st} value={st}>
                {t(`financeAgent.status.${st}`)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {overflow.length > 0 && (
        <div className="mo-fin-alert-banner" role="status">
          {overflow.map((o) => (
            <span key={`${o.rule}-${o.detectedDay}`}>
              {t(`financeAgent.rules.${o.rule}`)}
              {SP}
              {t('financeAgent.overflowNote', { count: o.extraCount })}
            </span>
          ))}
        </div>
      )}

      <div className="mo-fin-layout">
        <div>
          {list.isError ? (
            <ErrorState error={list.error} onRetry={() => void list.refetch()} />
          ) : rows.length === 0 ? (
            <Empty title={t('financeAgent.noAlerts')} action={ruleFilter || statusFilter ? { label: t('financeClear'), onClick: () => { setRuleFilter(''); setStatusFilter(''); } } : undefined} />
          ) : (
            <ul className="mo-fin-alert-list">
              {rows.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    className="mo-fin-alert-row"
                    data-alert-row={r.id}
                    data-selected={r.id === activeId}
                    onClick={() => selectAlert(r.id)}
                  >
                    <span className="mo-fin-alert-row__top">
                      <span className="mo-fin-badge" data-severity={r.severity}>
                        {t(`financeAgent.rules.${r.rule}`)}
                      </span>
                      <span className="mo-fin-asof">
                        {t(`financeAgent.status.${r.status}`)}
                        {SP}
                        <bdi dir="ltr">{formatDateValue(r.detectedDay)}</bdi>
                      </span>
                    </span>
                    <span>{r.summary[lang]}</span>
                    {r.amountCentimes !== null && (
                      <strong>
                        <Money centimes={r.amountCentimes} />
                      </strong>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {(rows.length > 0 || paramId) && <aside>
          {detail.isError ? (
            <section className="mo-fin-card" data-alert-not-found="" role="alert">
              <p>{t('financeAgent.alertNotFound')}</p>
            </section>
          ) : !alert ? (
            <section className="mo-fin-card">
              <p>{t('financeAgent.selectAlert')}</p>
            </section>
          ) : (
            <section className="mo-fin-card" data-alert-detail={alert.id}>
              <span className="mo-fin-badge" data-severity={alert.severity}>
                {t(`financeAgent.rules.${alert.rule}`)}
              </span>
              <p>{alert.summary[lang]}</p>

              {alert.amountCentimes !== null && (
                <p className="mo-fin-metric__big">
                  <Money centimes={alert.amountCentimes} />
                </p>
              )}

              {alert.links.length > 0 && (
                <ul className="mo-fin-lines">
                  {alert.links.map((lk) => {
                    const url = linkUrl(lk.type, lk.id, lk.parentId);
                    return url ? (
                      <li key={lk.id}>
                        <Link to={url}>{t('financeAgent.actions.openDoc')}</Link>
                      </li>
                    ) : null;
                  })}
                </ul>
              )}

              {alert.isSelfActor && !alert.canDecide && (
                <p className="mo-fin-asof" role="status">
                  {t('financeAgent.selfActorBlocked')}
                </p>
              )}
              {alert.isSelfActor && alert.canDecide && (
                <p className="mo-fin-asof" role="status">
                  {t('financeAgent.selfOwnerNote')}
                </p>
              )}

              {agentOff ? (
                <p className="mo-fin-asof" role="status" data-agent-off="">
                  {t('financeAgent.alertsAgentOff')}
                </p>
              ) : (
              <div className="mo-fin-field">
                <label htmlFor="fin-alert-reason">{t('financeAgent.reasonLabel')}</label>
                <textarea
                  id="fin-alert-reason"
                  className="o-field__input o-field__textarea"
                  rows={2}
                  value={reason}
                  placeholder={t('financeAgent.reasonPlaceholder')}
                  onChange={(e) => setReason(e.target.value)}
                />
              </div>
              )}

              {feedback && (
                <p className="mo-fin-asof" role="alert">
                  {feedback}
                </p>
              )}

              {!agentOff && (
              <div className="mo-fin-btn-group">
                {alert.status === 'nouveau' && alert.canDecide && (
                  <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => void decide('vu')}>
                    {t('financeAgent.actions.markSeen')}
                  </button>
                )}
                {alert.canDecide && (
                  <>
                    <button
                      type="button"
                      className="o-btn o-btn--secondary"
                      disabled={busy}
                      onClick={() => void decide('normal')}
                    >
                      {t('financeAgent.actions.markNormal')}
                    </button>
                    <button
                      type="button"
                      className="o-btn o-btn--primary"
                      disabled={busy}
                      onClick={() => void decide('a_corriger')}
                    >
                      {t('financeAgent.actions.markFix')}
                    </button>
                  </>
                )}
              </div>
              )}

              <div className="mo-fin-btn-group">
                {!agentOff && (alert.canMute ?? alert.canDecide) && alert.supplierId && (
                  <button
                    type="button"
                    className="o-btn o-btn--secondary"
                    disabled={busy}
                    onClick={() => void mute('supplier')}
                  >
                    {t('financeAgent.actions.muteSupplier')}
                  </button>
                )}
                {!agentOff && (alert.canMute ?? alert.canDecide) && alert.itemId && (
                  <button
                    type="button"
                    className="o-btn o-btn--secondary"
                    disabled={busy}
                    onClick={() => void mute('item')}
                  >
                    {t('financeAgent.actions.muteItem')}
                  </button>
                )}
                {alert.canRequestBillCheck && (
                  <button
                    type="button"
                    className="o-btn o-btn--secondary"
                    disabled={busy}
                    onClick={() => void requestBillCheck()}
                  >
                    {t('financeAgent.actions.requestCheck')}
                  </button>
                )}
              </div>
            </section>
          )}
        </aside>}
      </div>
    </div>
  );
}
