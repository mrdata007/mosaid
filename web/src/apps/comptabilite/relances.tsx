// W5-3c Relances queue screen (Comptabilité & Ventes).
// One card per client, biggest debt first: large DH amount, days-late badge (colour + icon),
// last reminder date, Partager (navigator.share with clipboard fallback -> collection.log_share),
// Email (preview dialog -> POST /v1/collection/send-email), Pause / Resume.
// Fixed template only (renderCollectionReminder); zero links, zero penalty wording, zero AI calls.
import {
  CollectionSendEmailOutput,
  collectionLogShare,
  collectionPause,
  collectionPrepare,
  collectionQueue,
  collectionResume,
  collectionSettingsGet,
  renderCollectionReminder,
  type OpOutput,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { refreshAfterWrite, useApiClient, useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { useSession } from '../../auth/session';
import { useAction } from '../../shell/ActionPage';
import { usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { formatDateValue } from '../../views/list/widgets';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { telHref, whatsappHref, whatsappText } from './relances-quick';
import './relances.css';

type QueueRow = OpOutput<typeof collectionQueue>[number];
type Prepared = OpOutput<typeof collectionPrepare>;

const SP = ' ';
const OPENING_FALLBACK = 'Solde antérieur';

function InvoiceReference({ invoice, canOpen }: { invoice: QueueRow['invoices'][number]; canOpen: boolean }) {
  const { t } = useTranslation('compta');
  const opening = invoice.kind === 'opening';
  const hasNumber = invoice.number.trim() !== '' && (!opening || invoice.number.trim() !== OPENING_FALLBACK);
  const label = (
    <>
      {opening && <span>{t('relances.openingBalance')}</span>}
      {hasNumber && <bdi dir="auto">{invoice.number}</bdi>}
    </>
  );
  return canOpen ? (
    <Link className="mo-rel-invoice__source" relative="path" to={`../factures/${invoice.invoiceId}`}>{label}</Link>
  ) : label;
}

function ClockAlertIcon({ urgent }: { urgent: boolean }) {
  return urgent ? (
    <svg className="mo-rel-badge__icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.8" />
      <path d="M10 6v4.5M10 13.8v.4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  ) : (
    <svg className="mo-rel-badge__icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M10 3L18 17H2L10 3Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
      <path d="M10 8v4M10 14.5v.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg className="mo-rel-badge__icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <rect x="5" y="4" width="3.5" height="12" rx="1" fill="currentColor" />
      <rect x="11.5" y="4" width="3.5" height="12" rx="1" fill="currentColor" />
    </svg>
  );
}

function formatLocalStamp(raw: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/.exec(raw);
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}` : raw;
}

function errorKey(err: unknown): string {
  if (err instanceof ApiFailure) {
    if (err.code === 'not_ready') return 'relances.errors.notReady';
    if (err.code === 'quota_exceeded') return 'relances.errors.quotaExceeded';
    if (err.code === 'mail_unavailable') return 'relances.errors.mailUnavailable';
    if (err.code === 'mail_send_failed') return 'relances.errors.mailSendFailed';
    if (err.code === 'invalid_date') return 'relances.errors.invalidDate';
  }
  return 'relances.errors.generic';
}

export function RelancesPage() {
  const journal = useAction().app.id === 'comptabilite' ? 'journal' : undefined;
  const { t } = useTranslation('compta');
  const client = useApiClient();
  const { transport } = useSession();
  const qc = useQueryClient();
  const granted = usePermissions();
  const canSend = granted.has('collection.send');

  const settings = useOp(collectionSettingsGet, {});
  const queue = useOp(collectionQueue, {}, { enabled: Boolean(settings.data?.enabled) });

  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  const [emailPreview, setEmailPreview] = useState<{ prepared: Prepared; subject: string; text: string } | null>(null);
  const [sharePreview, setSharePreview] = useState<{ prepared: Prepared; subject: string; text: string } | null>(null);
  const [sendingEmail, setSendingEmail] = useState(false);
  const [pauseTarget, setPauseTarget] = useState<{ scope: 'customer' | 'invoice'; refId: string; label: string } | null>(null);
  const [pauseReason, setPauseReason] = useState('');
  const [pauseUntil, setPauseUntil] = useState<string | null>(null);
  const [savingPause, setSavingPause] = useState(false);
  /** Customer whose quick action was just used: shows « Fait — suivant » on that card. */
  const [preferred, setPreferred] = useState<Record<string, string>>({});
  const [doneId, setDoneId] = useState<string | null>(null);
  /** Marquer comme relancé writes a reminder that cannot be taken back: it asks first. */
  const [markRow, setMarkRow] = useState<QueueRow | null>(null);

  if (settings.isPending || (settings.data?.enabled && queue.isPending)) {
    return <Loading rows={4} />;
  }
  if (settings.error) {
    return <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />;
  }
  if (!settings.data?.enabled) {
    return (
      <div className="mo-rel-page" data-bureau={journal} data-relances-page="">
        <Empty title={t('relances.offTitle')} help={t('relances.offHelp')} />
        {settings.data?.isOwner && (
          <p>
            <Link className="o-btn o-btn--primary" to="/a/parametres/general?section=emails">
              {t('relances.openSettings')}
            </Link>
          </p>
        )}
      </div>
    );
  }
  if (queue.error) {
    return <ErrorState error={queue.error} onRetry={() => void queue.refetch()} />;
  }

  const rows = queue.data ?? [];

  const invalidate = () => refreshAfterWrite(qc, { only: ['collection.'] });

  const executeShare = async (prepared: Prepared, subject: string, text: string) => {
    const invoiceIds = prepared.invoices.map((inv) => inv.invoiceId);
    if (typeof navigator.share === 'function') {
      await navigator.share({ title: subject, text });
      await client.callOp(collectionLogShare, { customerId: prepared.customerId, channel: 'share', invoiceIds });
      setFeedback({ tone: 'info', text: t('relances.shared') });
    } else {
      await navigator.clipboard.writeText(text);
      await client.callOp(collectionLogShare, { customerId: prepared.customerId, channel: 'copy', invoiceIds });
      setFeedback({ tone: 'info', text: t('relances.copied') });
    }
    await invalidate();
  };

  /** Marquer comme relancé: logs a manual reminder (nothing is sent). */
  const onMark = async (row: QueueRow) => {
    const invoiceIds = row.invoices.filter((i) => !i.paused).map((i) => i.invoiceId);
    if (invoiceIds.length === 0) return;
    // A call or WhatsApp may already have offered Next. Wait for the manual
    // reminder to be recorded so a late reply cannot bring the button back.
    setDoneId(null);
    setBusyId(row.customerId);
    setFeedback(null);
    try {
      await client.callOp(collectionLogShare, { customerId: row.customerId, channel: 'share', invoiceIds });
      setFeedback({ tone: 'info', text: t('relances.marked') });
      setDoneId(row.customerId);
      await invalidate();
    } catch (err) {
      setFeedback({ tone: 'error', text: t(errorKey(err) as never) });
    } finally {
      setBusyId(null);
    }
  };

  /** « Fait — suivant »: moves to the next card still to do (queue order). */
  const onNext = (row: QueueRow) => {
    setDoneId(null);
    const todo = rows.filter((r) => !r.paused && r.unpausedOpenCentimes > 0);
    const at = todo.findIndex((r) => r.customerId === row.customerId);
    const next = at >= 0 ? todo[at + 1] : undefined;
    if (!next) return;
    const el = document.querySelector<HTMLElement>(`[data-testid="relance-card-${next.customerId}"]`);
    el?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
    el?.focus?.();
  };

  const onShare = async (row: QueueRow) => {
    setBusyId(row.customerId);
    setFeedback(null);
    try {
      const prepared = await client.callOp(collectionPrepare, { customerId: row.customerId });
      if (prepared.invoices.length === 0) {
        setFeedback({ tone: 'error', text: t('relances.errors.notReady') });
        await invalidate();
        return;
      }
      const rendered = renderCollectionReminder({
        companyName: prepared.companyName,
        customerName: prepared.customerName,
        invoices: prepared.invoices,
        language: prepared.language,
      });
      if (prepared.onAccountCentimes > 0) {
        setSharePreview({ prepared, subject: rendered.subject, text: rendered.text });
        return;
      }
      await executeShare(prepared, rendered.subject, rendered.text);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setFeedback({ tone: 'error', text: t(errorKey(err) as never) });
    } finally {
      setBusyId(null);
    }
  };

  const onConfirmShare = async () => {
    if (!sharePreview || busyId !== null) return;
    setBusyId(sharePreview.prepared.customerId);
    setFeedback(null);
    try {
      await executeShare(sharePreview.prepared, sharePreview.subject, sharePreview.text);
      setSharePreview(null);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setFeedback({ tone: 'error', text: t(errorKey(err) as never) });
    } finally {
      setBusyId(null);
    }
  };

  const onOpenEmail = async (row: QueueRow) => {
    setBusyId(row.customerId);
    setFeedback(null);
    try {
      const prepared = await client.callOp(collectionPrepare, { customerId: row.customerId });
      if (prepared.invoices.length === 0) {
        setFeedback({ tone: 'error', text: t('relances.errors.notReady') });
        await invalidate();
        return;
      }
      const rendered = renderCollectionReminder({
        companyName: prepared.companyName,
        customerName: prepared.customerName,
        invoices: prepared.invoices,
        language: prepared.language,
      });
      setEmailPreview({ prepared, subject: rendered.subject, text: rendered.text });
    } catch (err) {
      setFeedback({ tone: 'error', text: t(errorKey(err) as never) });
    } finally {
      setBusyId(null);
    }
  };

  const onConfirmEmail = async () => {
    if (!emailPreview || sendingEmail) return;
    setSendingEmail(true);
    setFeedback(null);
    try {
      const invoiceIds = emailPreview.prepared.invoices.map((i) => i.invoiceId);
      await client.route(
        () =>
          transport.post('/v1/collection/send-email', {
            customerId: emailPreview.prepared.customerId,
            invoiceIds,
          }),
        CollectionSendEmailOutput,
      );
      setEmailPreview(null);
      setFeedback({ tone: 'info', text: t('relances.emailSent') });
      await invalidate();
    } catch (err) {
      setFeedback({ tone: 'error', text: t(errorKey(err) as never) });
    } finally {
      setSendingEmail(false);
    }
  };

  const onSavePause = async () => {
    if (!pauseTarget || savingPause) return;
    const reason = pauseReason.trim();
    if (!reason) {
      setFeedback({ tone: 'error', text: t('relances.pause.reasonRequired') });
      return;
    }
    setSavingPause(true);
    setFeedback(null);
    try {
      await client.callOp(collectionPause, {
        scope: pauseTarget.scope,
        refId: pauseTarget.refId,
        reason,
        untilOn: pauseUntil,
      });
      setPauseTarget(null);
      setPauseReason('');
      setPauseUntil(null);
      setFeedback({ tone: 'info', text: t('relances.pause.saved') });
      await invalidate();
    } catch (err) {
      setFeedback({ tone: 'error', text: t(errorKey(err) as never) });
    } finally {
      setSavingPause(false);
    }
  };

  const onResume = async (pauseId: string) => {
    setBusyId(pauseId);
    setFeedback(null);
    try {
      await client.callOp(collectionResume, { pauseId });
      setFeedback({ tone: 'info', text: t('relances.pause.resumed') });
      await invalidate();
    } catch (err) {
      setFeedback({ tone: 'error', text: t(errorKey(err) as never) });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mo-rel-page" data-bureau={journal} data-relances-page="">
      <header className="mo-rel-header">
        <div>
          <h1>{t('relances.title')}</h1>
          <p className="mo-rel-sub">{t('relances.subtitle')}</p>
        </div>
        {settings.data.isOwner && (
          <Link className="o-btn o-btn--secondary" to="/a/parametres/general?section=emails">
            {t('relances.openSettings')}
          </Link>
        )}
      </header>

      {feedback && (
        <p className="mo-rel-status" role={feedback.tone === 'error' ? 'alert' : 'status'} data-tone={feedback.tone}>
          {feedback.text}
        </p>
      )}

      {rows.length === 0 ? (
        <Empty title={t('relances.emptyTitle')} help={t('relances.emptyHelp')} />
      ) : (
        <div className="mo-rel-list">
          {rows.map((row) => {
            const urgent = row.oldestDaysLate >= 30;
            const tone = urgent ? 'red' : 'orange';
            const canEmail = Boolean(row.customerEmail && !row.emailOptedOut && !row.paused && row.unpausedOpenCentimes > 0);
            const canShareRow = Boolean(!row.paused && row.unpausedOpenCentimes > 0);
            const callHref = telHref(row.customerPhone);
            const waHref = whatsappHref(
              row.customerPhone,
              whatsappText({
                customerName: row.customerName,
                lines: row.invoices.filter((i) => !i.paused).map((i) => ({ number: i.number, openCentimes: i.openCentimes })),
                language: row.preferredLanguage,
              }),
            );
            const actions = [
              canShareRow && callHref && { id: 'call', name: t('relances.quick.call'), href: callHref },
              canShareRow && waHref && { id: 'whatsapp', name: t('relances.quick.whatsapp'), href: waHref },
              canEmail && { id: 'email', name: t('relances.actions.email') },
              canShareRow && { id: 'share', name: t('relances.actions.share') },
            ].filter(a => !!a);
            const primary = actions.find(a => a && a.id === preferred[row.customerId]) || actions[0];
            const busy = busyId === row.customerId || (row.pauseId !== null && busyId === row.pauseId);

            const contact = (action: typeof primary, main = false) => {
              if (!action) return null;
              // one card per customer: the way they prefer stands out, but a column of solid indigo would outshout the page
              const cls = main ? 'o-btn o-btn--light-primary mo-rel-quick__btn' : 'o-btn o-btn--secondary';
              return 'href' in action ? (
                <a key={action.id} className={cls} href={action.href} target={action.id === 'whatsapp' ? '_blank' : undefined} rel="noopener noreferrer" onClick={() => setDoneId(row.customerId)}>{action.name}</a>
              ) : (
                <button key={action.id} type="button" className={cls} disabled={busy} onClick={() => action.id === 'email' ? void onOpenEmail(row) : void onShare(row)}>{action.name}</button>
              );
            };
            return (
              <article
                key={row.customerId}
                className="mo-rel-card"
                data-tone={tone}
                data-paused={row.paused ? 'true' : undefined}
                data-testid={`relance-card-${row.customerId}`}
                tabIndex={-1}
              >
                <div className="mo-rel-card__top">
                  <div>
                    <h2 className="mo-rel-card__name">{row.customerName}</h2>
                    <div className="mo-rel-card__meta">
                      <span className="mo-rel-badge" data-tone={tone}>
                        <ClockAlertIcon urgent={urgent} />
                        <span>{t('relances.daysBadge', { count: row.oldestDaysLate })}</span>
                      </span>
                      {row.paused && (
                        <span className="mo-rel-badge" data-tone="paused">
                          <PauseIcon />
                          {row.pauseUntil
                            ? t('relances.pausedUntil', { date: formatDateValue(row.pauseUntil) })
                            : t('relances.paused')}
                        </span>
                      )}
                      <span>
                        {row.lastReminderLocal ? (
                          <>
                            {t('relances.lastReminder')}
                            {SP}
                            <bdi dir="ltr">{formatLocalStamp(row.lastReminderLocal)}</bdi>
                          </>
                        ) : (
                          t('relances.neverReminded')
                        )}
                      </span>
                    </div>
                  </div>
                  <div className="mo-rel-card__amount">
                    <bdi dir="ltr">
                      <Money centimes={row.totalOpenCentimes} />
                    </bdi>
                  </div>
                </div>

                {row.paused && row.pauseReason && (
                  <p className="mo-rel-sub">{t('relances.pauseReasonLine', { reason: row.pauseReason })}</p>
                )}

                {row.onAccountCentimes > 0 && (
                  <div className="mo-rel-on-account" role="alert" data-testid={`relance-on-account-${row.customerId}`}>
                    <ClockAlertIcon urgent={false} />
                    <div>
                      <div>
                        {t('relances.onAccountWarningPrefix')}
                        {SP}
                        <strong>
                          <bdi dir="ltr">
                            <Money centimes={row.onAccountCentimes} />
                          </bdi>
                        </strong>
                      </div>
                      <div>{t('relances.onAccountWarningHint')}</div>
                    </div>
                  </div>
                )}

                <ul className="mo-rel-invoices">
                  {row.invoices.map((inv) => (
                    <li key={inv.invoiceId} className="mo-rel-invoice">
                      <span className="mo-rel-invoice__left">
                        <InvoiceReference invoice={inv} canOpen={granted.has('sales.view')} />
                        <span>
                          {t('relances.dueOn')}
                          {SP}
                          <bdi dir="ltr">{formatDateValue(inv.dueDate)}</bdi>
                        </span>
                        <span className="mo-rel-sub">
                          {t('relances.daysBadge', { count: inv.daysLate })}
                        </span>
                        {inv.paused && (
                          <span className="mo-rel-badge" data-tone="paused">
                            <PauseIcon />
                            {t('relances.paused')}
                          </span>
                        )}
                      </span>
                      <span className="mo-rel-invoice__right">
                        <bdi dir="ltr">
                          <Money centimes={inv.openCentimes} />
                        </bdi>
                        {canSend && inv.paused && inv.pauseId && (
                          <button
                            type="button"
                            className="o-btn o-btn--secondary"
                            disabled={busyId === inv.pauseId}
                            onClick={() => void onResume(inv.pauseId!)}
                          >
                            {t('relances.actions.resume')}
                          </button>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>

                {canSend && canShareRow && (
                  <div className="mo-rel-actions mo-rel-quick" data-testid={`relance-quick-${row.customerId}`}>
                    {contact(primary, true)}
                    <button
                      type="button"
                      className="o-btn o-btn--secondary mo-rel-quick__btn"
                      disabled={busy}
                      onClick={() => setMarkRow(row)}
                    >
                      {t('relances.quick.mark')}
                    </button>
                    {!callHref && <span className="mo-rel-sub">{t('relances.quick.noPhone')}</span>}
                  </div>
                )}
                {canSend && canShareRow && doneId === row.customerId && (
                  <div className="mo-rel-next" role="status">
                    <button type="button" className="o-btn o-btn--secondary mo-rel-quick__btn" onClick={() => onNext(row)}>
                      {t('relances.quick.next')}
                    </button>
                  </div>
                )}

                {canSend && (
                  <details className="mo-rel-other">
                    <summary>{t('otherChannels')}</summary>
                    <div className="mo-rel-actions">
                    {actions.length > 1 && <label>{t('favoriteChannel')}
                      <select className="o-field__input" value={primary ? primary.id : ''} onChange={e => setPreferred({ ...preferred, [row.customerId]: e.target.value })}>
                        {actions.map(a => a && <option key={a.id} value={a.id}>{a.name}</option>)}
                      </select>
                    </label>}
                    {actions.filter(a => a !== primary).map(a => contact(a))}
                    {row.paused && row.pauseId ? (
                      <button
                        type="button"
                        className="o-btn o-btn--secondary"
                        disabled={busy}
                        onClick={() => void onResume(row.pauseId!)}
                      >
                        {t('relances.actions.resume')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="o-btn o-btn--secondary"
                        disabled={busy}
                        onClick={() => {
                          setPauseTarget({ scope: 'customer', refId: row.customerId, label: row.customerName });
                          setPauseReason('');
                          setPauseUntil(null);
                        }}
                      >
                        {t('relances.actions.pause')}
                      </button>
                    )}
                    {!row.customerEmail && <span className="mo-rel-sub">{t('relances.noEmail')}</span>}
                    {row.emailOptedOut && <span className="mo-rel-sub">{t('relances.optedOut')}</span>}
                    </div>
                  </details>
                )}
              </article>
            );
          })}
        </div>
      )}

      {markRow && (
        <Dialog
          title={t('relances.markConfirm.title', { name: markRow.customerName })}
          onClose={() => setMarkRow(null)}
          buttons={[
            {
              label: t('relances.quick.mark'),
              primary: true,
              onClick: () => {
                const row = markRow;
                setMarkRow(null);
                void onMark(row);
              },
            },
            { label: t('relances.pause.cancel'), onClick: () => setMarkRow(null) },
          ]}
        >
          <p>{t('relances.markConfirm.body')}</p>
        </Dialog>
      )}

      {emailPreview && (
        <Dialog
          title={t('relances.emailDialog.title')}
          onClose={() => !sendingEmail && setEmailPreview(null)}
          buttons={[
            {
              label: sendingEmail ? t('relances.emailDialog.sending') : t('relances.emailDialog.send'),
              primary: true,
              disabled: sendingEmail,
              onClick: () => void onConfirmEmail(),
            },
            {
              label: t('relances.emailDialog.cancel'),
              disabled: sendingEmail,
              onClick: () => setEmailPreview(null),
            },
          ]}
        >
          <p className="o-dialog__text">
            <strong>{t('relances.emailDialog.to')}</strong>
            {SP}
            <bdi dir="ltr">{emailPreview.prepared.customerEmail}</bdi>
          </p>
          <p className="o-dialog__text">
            <strong>{t('relances.emailDialog.subject')}</strong>
            {SP}
            {emailPreview.subject}
          </p>
          {emailPreview.prepared.onAccountCentimes > 0 && (
            <div className="mo-rel-on-account" role="alert" data-testid="relance-preview-on-account">
              <ClockAlertIcon urgent={false} />
              <div>
                <div>
                  {t('relances.onAccountWarningPrefix')}
                  {SP}
                  <strong>
                    <bdi dir="ltr">
                      <Money centimes={emailPreview.prepared.onAccountCentimes} />
                    </bdi>
                  </strong>
                </div>
                <div>{t('relances.onAccountWarningHint')}</div>
              </div>
            </div>
          )}
          {emailPreview.prepared.attachPdf && (
            <p className="mo-rel-sub">{t('relances.emailDialog.pdfNote')}</p>
          )}
          <pre className="mo-rel-preview">{emailPreview.text}</pre>
        </Dialog>
      )}

      {sharePreview && (
        <Dialog
          title={t('relances.shareDialog.title')}
          onClose={() => busyId === null && setSharePreview(null)}
          buttons={[
            {
              label: t('relances.shareDialog.confirm'),
              primary: true,
              disabled: busyId !== null,
              onClick: () => void onConfirmShare(),
            },
            {
              label: t('relances.shareDialog.cancel'),
              disabled: busyId !== null,
              onClick: () => setSharePreview(null),
            },
          ]}
        >
          <div className="mo-rel-on-account" role="alert" data-testid="relance-share-on-account">
            <ClockAlertIcon urgent={false} />
            <div>
              <div>
                {t('relances.onAccountWarningPrefix')}
                {SP}
                <strong>
                  <bdi dir="ltr">
                    <Money centimes={sharePreview.prepared.onAccountCentimes} />
                  </bdi>
                </strong>
              </div>
              <div>{t('relances.onAccountWarningHint')}</div>
            </div>
          </div>
          <pre className="mo-rel-preview">{sharePreview.text}</pre>
        </Dialog>
      )}

      {pauseTarget && (
        <Dialog
          title={t('relances.pause.title', { name: pauseTarget.label })}
          onClose={() => !savingPause && setPauseTarget(null)}
          buttons={[
            {
              label: t('relances.pause.confirm'),
              primary: true,
              disabled: savingPause,
              onClick: () => void onSavePause(),
            },
            {
              label: t('relances.pause.cancel'),
              disabled: savingPause,
              onClick: () => setPauseTarget(null),
            },
          ]}
        >
          <div className="mo-rel-field">
            <label htmlFor="mo-rel-pause-reason">{t('relances.pause.reasonLabel')}</label>
            <input
              id="mo-rel-pause-reason"
              className="o-field__input"
              value={pauseReason}
              maxLength={500}
              placeholder={t('relances.pause.reasonPlaceholder')}
              onChange={(e) => setPauseReason(e.target.value)}
            />
          </div>
          <div className="mo-rel-field">
            <label htmlFor="mo-rel-pause-until">{t('relances.pause.untilLabel')}</label>
            <DateInput id="mo-rel-pause-until" value={pauseUntil} onChange={setPauseUntil} />
          </div>
        </Dialog>
      )}
    </div>
  );
}
