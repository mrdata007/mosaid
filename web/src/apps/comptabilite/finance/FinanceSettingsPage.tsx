// Comptabilité › Analyse › Réglages (spec §10 + builder fix #6):
// Owner switch (PIN on via stepUp, no PIN off), weekday, VAT regime/period confirmation,
// active mutes list with who/when and lift button, and recent runs log.
import {
  companyDisableFinanceAgent,
  companyEnableFinanceAgent,
  FINANCE_AGENT_NOTICE_VERSION,
  financeAgentSettingsSave,
  financeAgentStatus,
  financeAlertsUnmute,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Availability } from './Availability';
import { OwnRulesCard } from './OwnRulesCard';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../../api/errors';
import { refreshAfterWrite, useApiClient, useOp } from '../../../api/query';
import { formatDateValue } from '../../../views/list/widgets';
import { Loading, useToast } from '../../../views/states/states';
import { InfoHint } from '../../../views/info/InfoHint';
import './finance.css';
import { PageTitle } from '../../page-title';

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

type SettingsErrKey = 'financeAgent.errors.finance_agent_off' | 'financeAgent.errors.generic';

function errKey(err: unknown): SettingsErrKey {
  if (err instanceof ApiFailure && err.code === 'finance_agent_off') return 'financeAgent.errors.finance_agent_off';
  return 'financeAgent.errors.generic';
}

export function FinanceSettingsPage() {
  const { t } = useTranslation('compta');
  const { t: tv } = useTranslation('views');
  const client = useApiClient();
  const qc = useQueryClient();
  const toast = useToast();
  const status = useOp(financeAgentStatus, {});

  const [weekdayDraft, setWeekdayDraft] = useState<number | null>(null);
  const [vatRegimeDraft, setVatRegimeDraft] = useState<'encaissement' | 'debit' | null>(null);
  const [vatPeriodDraft, setVatPeriodDraft] = useState<'monthly' | 'quarterly' | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  if (status.isPending) return <Loading rows={4} />;
  if (!status.data?.available) return <Availability title={t('financeAgent.settingsTitle')} reason={t('financeAgent.unavailableTitle')} />;
  if (!status.data.isOwner) return <Availability title={t('financeAgent.settingsTitle')} reason={t('financeAgent.ownerOnly')} />;

  const d = status.data;
  const weekday = weekdayDraft ?? d.letterWeekday;
  const vatRegime = vatRegimeDraft ?? d.vatRegime ?? 'encaissement';
  const vatPeriod = vatPeriodDraft ?? d.vatPeriod ?? 'monthly';

  const toggle = async (turnOn: boolean) => {
    setBusy(true);
    setMessage(null);
    try {
      if (turnOn) {
        await client.callOp(companyEnableFinanceAgent, { noticeVersion: FINANCE_AGENT_NOTICE_VERSION });
      } else {
        await client.callOp(companyDisableFinanceAgent, {});
      }
      await refreshAfterWrite(qc, { only: ['finance_agent.', 'finance_letters.', 'finance_alerts.'] });
      setMessage(t('financeAgent.settings.saved'));
      toast.success(tv('form.saved'));
    } catch (e) {
      setMessage(t(errKey(e)));
    } finally {
      setBusy(false);
    }
  };

  const saveSettings = async (confirmVat: boolean) => {
    setBusy(true);
    setMessage(null);
    try {
      await client.callOp(financeAgentSettingsSave, {
        letterWeekday: weekday,
        vatRegime,
        vatPeriod,
        confirmVat,
      });
      await refreshAfterWrite(qc, { only: ['finance_agent.', 'finance_letters.'] });
      setMessage(t('financeAgent.settings.saved'));
      toast.success(tv('form.saved'));
    } catch (e) {
      setMessage(t(errKey(e)));
    } finally {
      setBusy(false);
    }
  };

  const liftMute = async (muteId: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await client.callOp(financeAlertsUnmute, { clientEventId: crypto.randomUUID(), muteId });
      await refreshAfterWrite(qc, { only: ['finance_agent.', 'finance_alerts.'] });
    } catch (e) {
      setMessage(t(errKey(e)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mo-fin-page" data-bureau="journal" data-finance-settings="">
      <header className="mo-fin-header">
        <PageTitle>{t('financeAgent.settingsTitle')}</PageTitle>
      </header>

      {d.paused && (
        <div className="mo-fin-alert-banner" role="alert">
          <span>{t('financeAgent.paused')}</span>
          <button type="button" className="o-btn o-btn--primary" disabled={busy} onClick={() => void toggle(true)}>
            {t('financeAgent.settings.enable')}
          </button>
        </div>
      )}

      {message && (
        <p className="mo-fin-asof" role="status">
          {message}
        </p>
      )}

      <section className="mo-fin-card">
        <h2>
          {t('financeAgent.settings.switchLabel')}
          <InfoHint label={t('financeAgent.settings.switchLabel')}>{t('financeAgent.settings.switchInfo')}</InfoHint>
        </h2>
        <p className="mo-fin-asof">{t('financeAgent.settings.switchHelp')}</p>
        <div className="mo-fin-btn-group">
          {!d.enabled ? (
            <button type="button" className={d.paused ? 'o-btn o-btn--secondary' : 'o-btn o-btn--primary'} disabled={busy} onClick={() => void toggle(true)}>
              {t('financeAgent.settings.enable')}
            </button>
          ) : (
            <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => void toggle(false)}>
              {t('financeAgent.settings.disable')}
            </button>
          )}
        </div>
      </section>

      <OwnRulesCard enabled={d.enabled} />

      <section className="mo-fin-card">
        <div className="mo-fin-field">
          <label htmlFor="fin-weekday">{t('financeAgent.settings.weekday')}</label>
          <select id="fin-weekday" value={weekday} onChange={(e) => setWeekdayDraft(Number(e.target.value))}>
            {WEEKDAYS.map((day) => (
              <option key={day} value={day}>
                {t(`financeAgent.settings.weekdays.${day}`)}
              </option>
            ))}
          </select>
        </div>

        <div className="mo-fin-field">
          <label htmlFor="fin-vat-regime">{t('financeAgent.settings.vatRegime')}</label>
          <select
            id="fin-vat-regime"
            value={vatRegime}
            onChange={(e) => setVatRegimeDraft(e.target.value as 'encaissement' | 'debit')}
          >
            <option value="encaissement">{t('financeAgent.settings.encaissement')}</option>
            <option value="debit">{t('financeAgent.settings.debit')}</option>
          </select>
        </div>

        <div className="mo-fin-field">
          <label htmlFor="fin-vat-period">{t('financeAgent.settings.vatPeriod')}</label>
          <select
            id="fin-vat-period"
            value={vatPeriod}
            onChange={(e) => setVatPeriodDraft(e.target.value as 'monthly' | 'quarterly')}
          >
            <option value="monthly">{t('financeAgent.settings.monthly')}</option>
            <option value="quarterly">{t('financeAgent.settings.quarterly')}</option>
          </select>
        </div>

        <p className="mo-fin-asof">
          {t('financeAgent.settings.vatConfirmPrompt', {
            regime: t(`financeAgent.settings.${vatRegime}`),
            period: t(`financeAgent.settings.${vatPeriod}`),
          })}
        </p>
        {d.vatConfirmedAt && (
          <p className="mo-fin-asof">
            {t('financeAgent.settings.vatConfirmedOn', { date: formatDateValue(d.vatConfirmedAt.slice(0, 10)) })}
          </p>
        )}

        <div className="mo-fin-btn-group">
          <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => void saveSettings(false)}>
            {t('financeAgent.settings.save')}
          </button>
          <button type="button" className="o-btn o-btn--primary" disabled={busy} onClick={() => void saveSettings(true)}>
            {t('financeAgent.settings.vatConfirmBtn')}
          </button>
        </div>
      </section>

      <section className="mo-fin-card">
        <h2>{t('financeAgent.settings.mutesTitle')}</h2>
        {d.mutes.length === 0 ? (
          <p className="mo-fin-asof">{t('financeAgent.settings.noMutes')}</p>
        ) : (
          <table className="mo-fin-table">
            <tbody>
              {d.mutes.map((m) => (
                <tr key={m.id}>
                  <td>{t(`financeAgent.rules.${m.rule}`)}</td>
                  <td>{m.supplierName ?? m.itemName ?? ''}</td>
                  <td>{m.mutedByName}</td>
                  <td>
                    <bdi dir="ltr">{formatDateValue(m.mutedAt.slice(0, 10))}</bdi>
                  </td>
                  <td>{m.reason}</td>
                  <td>
                    <button
                      type="button"
                      className="o-btn o-btn--secondary"
                      disabled={busy}
                      onClick={() => void liftMute(m.id)}
                    >
                      {t('financeAgent.settings.liftMute')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="mo-fin-card">
        <h2>{t('financeAgent.settings.runsTitle')}</h2>
        {d.runs.length === 0 ? (
          <p className="mo-fin-asof">{t('financeAgent.settings.noRuns')}</p>
        ) : (
          <table className="mo-fin-table">
            <tbody>
              {d.runs.map((r) => (
                <tr key={r.id}>
                  <td>{t(`financeAgent.settings.runKind.${r.kind}`)}</td>
                  <td>
                    <bdi dir="ltr">{r.periodKey}</bdi>
                  </td>
                  <td>{t(`financeAgent.settings.runStatus.${r.status}`)}</td>
                  <td>
                    <bdi dir="ltr">{formatDateValue(r.startedAt.slice(0, 10))}</bdi>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
