// Comptabilité › Analyse › Lettres (spec §10): phone-first 375 px one column (figures >= 28 px),
// desktop 2-column (letter left, source links right), full Arabic RTL, Copy & Web Share (no wa.me URL).
import {
  financeAgentStatus,
  financeLettersGenerateNow,
  financeLettersList,
  financeLettersMarkShared,
  type FinanceLetter,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Availability } from './Availability';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ApiFailure } from '../../../api/errors';
import { refreshAfterWrite, useApiClient, useOp } from '../../../api/query';
import { Money } from '../../../i18n/Money';
import { formatDateValue } from '../../../views/list/widgets';
import { Empty, ErrorState, Loading } from '../../../views/states/states';
import './finance.css';
import { PageTitle } from '../../page-title';

const SP = ' ';

type LetterErrKey =
  | 'financeAgent.errors.finance_agent_off'
  | 'financeAgent.errors.quota_exceeded'
  | 'financeAgent.errors.generic';

function errorKey(err: unknown): LetterErrKey {
  if (err instanceof ApiFailure) {
    if (err.code === 'finance_agent_off') return 'financeAgent.errors.finance_agent_off';
    if (err.code === 'quota_exceeded') return 'financeAgent.errors.quota_exceeded';
  }
  return 'financeAgent.errors.generic';
}

type VatReasonKey =
  | 'financeAgent.vatReasons.vat_not_confirmed'
  | 'financeAgent.vatReasons.cost_basis_ttc_with_vat'
  | 'financeAgent.vatReasons.prorata_without_ledger'
  | 'financeAgent.vatReasons.retired_vat_rate'
  | 'financeAgent.vatReasons.pending_documents'
  | 'financeAgent.vatReasons.pending_instruments'
  | 'financeAgent.vatReasons.cash_limit_without_ledger'
  | 'financeAgent.vatReasons.vat_permission_required'
  | 'financeAgent.vatReasons.ledger_permission_required';

function vatReasonKey(reason: string | undefined): VatReasonKey {
  switch (reason) {
    case 'cost_basis_ttc_with_vat':
      return 'financeAgent.vatReasons.cost_basis_ttc_with_vat';
    case 'prorata_without_ledger':
      return 'financeAgent.vatReasons.prorata_without_ledger';
    case 'retired_vat_rate':
      return 'financeAgent.vatReasons.retired_vat_rate';
    case 'pending_documents':
      return 'financeAgent.vatReasons.pending_documents';
    case 'pending_instruments':
      return 'financeAgent.vatReasons.pending_instruments';
    case 'cash_limit_without_ledger':
      return 'financeAgent.vatReasons.cash_limit_without_ledger';
    case 'vat_permission_required':
      return 'financeAgent.vatReasons.vat_permission_required';
    case 'ledger_permission_required':
      return 'financeAgent.vatReasons.ledger_permission_required';
    default:
      return 'financeAgent.vatReasons.vat_not_confirmed';
  }
}

export function FinanceLettersPage() {
  const { t, i18n } = useTranslation('compta');
  const client = useApiClient();
  const qc = useQueryClient();
  const status = useOp(financeAgentStatus, {});
  const canRead = Boolean(status.data?.available && status.data.enabled && status.data.isOwner);
  const list = useOp(financeLettersList, { limit: 20, offset: 0 }, { enabled: canRead });

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (status.isPending || (canRead && list.isPending)) return <Loading rows={4} />;

  if (status.isError) {
    return (
      <div className="mo-fin-page" data-bureau="journal">
        <ErrorState error={status.error} onRetry={() => void status.refetch()} />
      </div>
    );
  }

  if (!status.data?.available) {
    return (
      <Availability title={t('financeAgent.lettersTitle')} reason={t('financeAgent.unavailableTitle')} />
    );
  }

  if (!status.data.enabled) {
    return (
      <div className="mo-fin-page" data-bureau="journal">
        <Empty title={t('financeAgent.offTitle')} help={t('financeAgent.offHelp')} />
        {status.data.isOwner && (
          <p>
            <Link className="o-btn o-btn--primary" to="/a/comptabilite/reglages-finance">
              {t('menu.reglages-finance')}
            </Link>
          </p>
        )}
      </div>
    );
  }

  if (!status.data.isOwner) {
    return (
      <Availability title={t('financeAgent.lettersTitle')} reason={t('financeAgent.ownerOnly')} />
    );
  }

  const rows = list.data?.rows ?? [];
  const letter: FinanceLetter | null = rows.find((r) => r.id === selectedId) ?? rows[0] ?? null;
  const lang = i18n.language.startsWith('ar') ? 'ar' : 'fr';

  const onCopy = async () => {
    if (!letter) return;
    try {
      await navigator.clipboard.writeText(letter.rendered[lang].shareText);
      await client.callOp(financeLettersMarkShared, { letterId: letter.id, channel: 'copy' });
      setFeedback(t('financeAgent.copied'));
    } catch (e) {
      setFeedback(t(errorKey(e)));
    }
  };

  const onShare = async () => {
    if (!letter) return;
    const text = letter.rendered[lang].shareText;
    try {
      if (typeof navigator.share === 'function') {
        await navigator.share({ title: letter.rendered[lang].title, text });
        await client.callOp(financeLettersMarkShared, { letterId: letter.id, channel: 'share' });
        setFeedback(t('financeAgent.shared'));
      } else {
        await navigator.clipboard.writeText(text);
        await client.callOp(financeLettersMarkShared, { letterId: letter.id, channel: 'copy' });
        setFeedback(t('financeAgent.copied'));
      }
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') return;
      setFeedback(t(errorKey(e)));
    }
  };

  const onGenerate = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await client.callOp(financeLettersGenerateNow, {});
      setSelectedId(res.id);
      await refreshAfterWrite(qc, { only: ['finance_letters.', 'finance_agent.'] });
    } catch (e) {
      setFeedback(t(errorKey(e)));
    } finally {
      setBusy(false);
    }
  };

  const rendered = letter?.rendered[lang];
  const s = letter?.sections;

  return (
    <div className="mo-fin-page" data-bureau="journal" data-finance-letters="">
      <header className="mo-fin-header">
        <div>
          <PageTitle>{t('financeAgent.lettersTitle')}</PageTitle>
          {rendered && <p className="mo-fin-asof" data-letter-asof="">{rendered.asOfLine}</p>}
        </div>
        <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => void onGenerate()}>
          {busy ? t('financeAgent.generating') : t('financeAgent.generateNow')}
        </button>
      </header>

      {status.data.paused && (
        <div className="mo-fin-alert-banner" role="alert">
          <span>{t('financeAgent.paused')}</span>
          <Link className="o-btn o-btn--secondary" to="/a/comptabilite/reglages-finance">
            {t('menu.reglages-finance')}
          </Link>
        </div>
      )}

      {feedback && (
        <p className="mo-fin-asof" role="status">
          {feedback}
        </p>
      )}

      {list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : !letter || !rendered || !s ? (
        <Empty title={t('financeAgent.noLetter')} />
      ) : (
        <div className="mo-fin-layout">
          <div>
            {letter.notEnoughData ? (
              <section className="mo-fin-card">
                <p>{t('financeAgent.notEnoughData')}</p>
              </section>
            ) : (
              <>
                {s.cashFlow && (
                  <section className="mo-fin-card">
                    <div className="mo-fin-figures">
                      <Link className="mo-fin-metric" to="/a/comptabilite/paiements">
                        <span className="mo-fin-metric__label">{t('financeAgent.cashIn')}</span>
                        <span className="mo-fin-metric__big">
                          <Money centimes={s.cashFlow.inTotalCentimes} />
                        </span>
                      </Link>
                      <Link className="mo-fin-metric" to="/a/comptabilite/paiements-fournisseurs">
                        <span className="mo-fin-metric__label">{t('financeAgent.cashOut')}</span>
                        <span className="mo-fin-metric__big">
                          <Money centimes={s.cashFlow.outTotalCentimes} />
                        </span>
                      </Link>
                    </div>
                  </section>
                )}

                {s.cashPosition && (
                  <section className="mo-fin-card">
                    <h2>{t('financeAgent.cashPosition')}</h2>
                    <div className="mo-fin-figures">
                      <Link className="mo-fin-metric" to="/a/comptabilite/tableau-de-bord">
                        <span className="mo-fin-metric__label">{t('financeAgent.cashBox')}</span>
                        <span className="mo-fin-metric__big">
                          <Money centimes={s.cashPosition.cashCentimes} />
                        </span>
                      </Link>
                      <Link className="mo-fin-metric" to="/a/comptabilite/tableau-de-bord">
                        <span className="mo-fin-metric__label">{t('financeAgent.bank')}</span>
                        <span className="mo-fin-metric__big">
                          {s.cashPosition.bankCentimes !== null ? (
                            <Money centimes={s.cashPosition.bankCentimes} />
                          ) : (
                            t('financeAgent.bankMissing')
                          )}
                        </span>
                      </Link>
                    </div>
                    {s.cashPosition.bankAsOf && (
                      <p className="mo-fin-asof" data-bank-stale={s.cashPosition.bankStale || undefined}>
                        {s.cashPosition.bankStale
                          ? t('financeAgent.bankStale', { date: formatDateValue(s.cashPosition.bankAsOf) })
                          : t('financeAgent.bankAsOf', { date: formatDateValue(s.cashPosition.bankAsOf) })}
                      </p>
                    )}
                  </section>
                )}

                {s.lateCustomers && (
                  <section className="mo-fin-card">
                    <h2>{t('financeAgent.lateCustomers')}</h2>
                    {s.lateCustomers.totalCount === 0 ? (
                      <p>{t('financeAgent.noLateCustomers')}</p>
                    ) : (
                      <>
                        <Link className="mo-fin-metric" to="/a/comptabilite/factures?f=overdue">
                          <span className="mo-fin-metric__big" data-danger="true">
                            <Money centimes={s.lateCustomers.totalCentimes} />
                          </span>
                          {s.lateCustomers.visibleForYou && (
                            <span className="mo-fin-asof">{t('financeAgent.visibleForYou')}</span>
                          )}
                        </Link>
                        <ul className="mo-fin-lines">
                          {s.lateCustomers.top.map((c) => (
                            <li key={c.customerId}>
                              <Link to="/a/comptabilite/factures?f=overdue">
                                <span>{c.customerName ?? c.customerId}</span>
                              </Link>
                              {SP}
                              <Money centimes={c.openCentimes} />
                            </li>
                          ))}
                          {s.lateCustomers.moreCount > 0 && (
                            <li>{t('financeAgent.moreOthers', { count: s.lateCustomers.moreCount })}</li>
                          )}
                        </ul>
                      </>
                    )}
                  </section>
                )}

                {s.billsDue && (
                  <section className="mo-fin-card">
                    <h2>{t('financeAgent.billsDue')}</h2>
                    {s.billsDue.count === 0 ? (
                      <p>{t('financeAgent.noBillsDue')}</p>
                    ) : (
                      <>
                        <Link className="mo-fin-metric" to="/a/comptabilite/factures-fournisseurs?f=unpaid">
                          <span className="mo-fin-metric__big">
                            <Money centimes={s.billsDue.totalCentimes} />
                          </span>
                        </Link>
                        <ul className="mo-fin-lines">
                          {s.billsDue.top.map((b) => (
                            <li key={b.billId}>
                              <Link to={`/a/comptabilite/factures-fournisseurs/${b.billId}`}>
                                <span>{b.supplierName ?? b.supplierRef ?? b.billId}</span>
                              </Link>
                              {SP}
                              <Money centimes={b.openCentimes} />
                              {SP}
                              <bdi dir="ltr">{formatDateValue(b.dueDate)}</bdi>
                            </li>
                          ))}
                          {s.billsDue.moreCount > 0 && (
                            <li>{t('financeAgent.moreOthers', { count: s.billsDue.moreCount })}</li>
                          )}
                        </ul>
                      </>
                    )}
                  </section>
                )}

                {s.vat && (
                  <section className="mo-fin-card" data-vat-section="">
                    <h2>
                      {s.vat.source === 'ledger_vat_return'
                        ? t('financeAgent.vatTitleDeclared')
                        : t('financeAgent.vatTitleEstimate')}
                    </h2>
                    {s.vat.computed ? (
                      <>
                        <div className="mo-fin-figures">
                          <Link className="mo-fin-metric" to="/a/comptabilite/rapport-taxes">
                            <span className="mo-fin-metric__label">{t('financeAgent.vatCollected')}</span>
                            <span className="mo-fin-metric__big">
                              <Money centimes={s.vat.collectedCentimes ?? 0} />
                            </span>
                          </Link>
                          <Link className="mo-fin-metric" to="/a/comptabilite/rapport-taxes">
                            <span className="mo-fin-metric__label">{t('financeAgent.vatDeductible')}</span>
                            <span className="mo-fin-metric__big">
                              <Money centimes={s.vat.deductibleCentimes ?? 0} />
                            </span>
                          </Link>
                        </div>
                        <p className="mo-fin-asof">{t('financeAgent.vatNoCarry')}</p>
                        {s.vat.deadline && (
                          <p className="mo-fin-asof">
                            {t('financeAgent.vatDeadline', { date: formatDateValue(s.vat.deadline) })}
                          </p>
                        )}
                        {s.vat.reminderDate && (
                          <p className="mo-fin-asof">
                            {t('financeAgent.vatReminder', { date: formatDateValue(s.vat.reminderDate) })}
                          </p>
                        )}
                      </>
                    ) : (
                      <>
                        <p className="mo-fin-metric__big">{t('financeAgent.vatNotComputed')}</p>
                        <p className="mo-fin-asof">
                          {t(vatReasonKey(s.vat.reason), {
                            count: s.vat.pendingCount ?? 0,
                          })}
                        </p>
                        <p>
                          <Link
                            className="o-btn o-btn--secondary"
                            to={
                              s.vat.reason === 'pending_documents'
                                ? '/a/comptabilite/factures-fournisseurs?f=proposed,needs_check'
                                : '/a/comptabilite/reglages-finance'
                            }
                          >
                            {s.vat.reason === 'pending_documents'
                              ? t('financeAgent.openPendingBills')
                              : t('financeAgent.openVatSettings')}
                          </Link>
                        </p>
                      </>
                    )}
                  </section>
                )}

                <section className="mo-fin-card">
                  <ul className="mo-fin-lines">
                    {rendered.lines.map((line, idx) => (
                      <li key={idx}>{line}</li>
                    ))}
                  </ul>
                </section>
              </>
            )}

            <div className="mo-fin-actions">
              <button type="button" className="o-btn o-btn--primary" onClick={() => void onShare()}>
                {t('financeAgent.share')}
              </button>
              <button type="button" className="o-btn o-btn--secondary" onClick={() => void onCopy()}>
                {t('financeAgent.copy')}
              </button>
            </div>
          </div>

          <aside>
            <section className="mo-fin-card">
              <h2>{t('financeAgent.sources')}</h2>
              <ul className="mo-fin-lines">
                <li>
                  <Link to="/a/comptabilite/paiements">{t('financeAgent.openPaymentsList')}</Link>
                </li>
                <li>
                  <Link to="/a/comptabilite/factures?f=overdue">{t('financeAgent.openLateList')}</Link>
                </li>
                <li>
                  <Link to="/a/comptabilite/factures-fournisseurs?f=unpaid">{t('financeAgent.openBillsList')}</Link>
                </li>
                <li>
                  <Link to="/a/comptabilite/tableau-de-bord">{t('financeAgent.openCash')}</Link>
                </li>
                <li>
                  <Link to="/a/comptabilite/alertes-finance">{t('financeAgent.openAlerts')}</Link>
                </li>
              </ul>
            </section>

            {rows.length > 1 && (
              <section className="mo-fin-card">
                <h2>{t('financeAgent.history')}</h2>
                <ul className="mo-fin-alert-list">
                  {rows.map((r) => (
                    <li key={r.id}>
                      <button
                        type="button"
                        className="mo-fin-alert-row"
                        data-selected={r.id === letter.id}
                        onClick={() => setSelectedId(r.id)}
                      >
                        <bdi dir="ltr">{formatDateValue(r.weekEnd)}</bdi>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
