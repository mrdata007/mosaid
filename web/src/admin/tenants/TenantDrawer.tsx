// The slide-over of one company: profile, seats, modules, billing timeline and (admin) « Activer un virement ». It sits on top of the
// list (same page, same state): closing it leaves the list, its filters and its scroll position exactly as they were, with no reload.
// role=dialog, aria-modal, focus goes in and comes back, Tab stays inside, Esc and the backdrop close.
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { CloseIcon } from '../../views/icons-shell';
import { ErrorState } from '../../views/states/states';
import { adminErrorKey } from '../api';
import { formatCount, formatDh } from '../format';
import { formatDateTime } from '../i18n';
import { formatDay } from '../format';
import { useTranslation } from 'react-i18next';
import { useAdminSession } from '../session';
import { useAdminGet } from '../useAdminGet';
import { ActivationForm } from './ActivationForm';
import type { TenantOverview } from './model';
import { TenantPill, useLabels, useTn, type PillKind } from './parts';

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled):not([readonly]), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])';

function DrawerSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className="mo-tn-drawer__body">
      {[0, 1, 2].map((i) => (
        <div key={i} className="mo-tn-sec" aria-hidden="true">
          <span className="mo-tn-skel" data-w="md" />
          <div style={{ display: 'grid', gap: 8, marginBlockStart: 12 }}>
            <span className="mo-tn-skel" data-w="lg" />
            <span className="mo-tn-skel" data-w="md" />
            <span className="mo-tn-skel" data-w="lg" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function TenantDrawer({ id, name, activate, onActivate, onClose, onChanged }: { id: string; name: string; activate: boolean; onActivate: (on: boolean) => void; onClose: () => void; onChanged: () => void }) {
  const { t } = useTn();
  const { t: ta } = useTranslation('admin');
  const labels = useLabels();
  const s = useAdminSession();
  const q = useAdminGet<TenantOverview>(`/tenants/${id}/overview`);
  const box = useRef<HTMLDivElement>(null);
  const before = useRef<Element | null>(null);
  const titleId = useId();
  const [announce, setAnnounce] = useState('');

  useEffect(() => {
    before.current = document.activeElement;
    box.current?.focus();
    return () => {
      if (before.current instanceof HTMLElement && before.current.isConnected) before.current.focus();
    };
  }, []);

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab' || !box.current) return;
    const items = Array.from(box.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    if (e.shiftKey && (document.activeElement === first || document.activeElement === box.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  const o = q.data;
  const title = o?.name ?? name;
  const kind: PillKind | null = o ? (o.status as PillKind) : null;

  return (
    <div className="mo-tn-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} className="mo-tn-drawer" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onKeyDown={onKey}>
        <header className="mo-tn-drawer__head">
          <div>
            <h2 id={titleId} className="mo-tn-drawer__title">
              {t('drawer.title', { name: title })}
            </h2>
            {kind && (
              <span className="mo-tn-pills" style={{ marginBlockStart: 6 }}>
                <TenantPill kind={kind} />
                {o?.billing === 'overdue' && <TenantPill kind="overdue" />}
              </span>
            )}
          </div>
          <button type="button" className="mo-tn-drawer__close" aria-label={t('drawer.close')} onClick={onClose}>
            <CloseIcon />
          </button>
        </header>
        <div className="mo-sr-only" role="status" aria-live="polite">
          {announce}
        </div>

        {q.loading && !o ? (
          <DrawerSkeleton label={t('common.loading')} />
        ) : q.error || !o ? (
          <div className="mo-tn-drawer__body">
            <ErrorState error={q.error} message={ta(adminErrorKey(q.error))} onRetry={q.reload} />
          </div>
        ) : (
          <div className="mo-tn-drawer__body" aria-busy={q.loading || undefined}>
            <section className="mo-tn-sec" aria-labelledby={`${titleId}-profile`}>
              <h3 id={`${titleId}-profile`}>{t('drawer.profile')}</h3>
              <dl className="mo-tn-dl">
                <dt>{t('drawer.owner')}</dt>
                <dd>{o.ownerName ? `${o.ownerName}${o.ownerEmailMasked ? ` (${o.ownerEmailMasked})` : ''}` : t('common.unknown')}</dd>
                <dt>{t('drawer.city')}</dt>
                <dd>{o.city ?? t('common.unknown')}</dd>
                <dt>{t('drawer.ice')}</dt>
                <dd>{o.hasIce ? t('drawer.iceYes') : t('drawer.iceNo')}</dd>
                <dt>{t('drawer.createdAt')}</dt>
                <dd>{formatDateTime(o.createdAt)}</dd>
                <dt>{t('drawer.lastActivity')}</dt>
                <dd>{o.lastActivityDay ? formatDay(o.lastActivityDay) : t('common.never')}</dd>
              </dl>
            </section>

            <section className="mo-tn-sec" aria-labelledby={`${titleId}-seats`}>
              <h3 id={`${titleId}-seats`}>{t('drawer.seats')}</h3>
              <p style={{ margin: 0 }} className="mo-tn-num">
                {t('drawer.seatsLine', { count: o.seats.activeLogins, n: formatCount(o.seats.activeLogins), max: o.seats.maxLogins === null ? '∞' : formatCount(o.seats.maxLogins) })}
              </p>
              {o.seats.maxLogins !== null && <div
                className="mo-tn-meter"
                role="meter"
                aria-valuemin={0}
                aria-valuemax={o.seats.maxLogins}
                aria-valuenow={Math.min(o.seats.activeLogins, o.seats.maxLogins)}
                aria-label={t('drawer.seats')}
                data-full={o.seats.activeLogins >= o.seats.maxLogins || undefined}
              >
                <span style={{ inlineSize: `${o.seats.maxLogins > 0 ? Math.min(100, Math.round((o.seats.activeLogins / o.seats.maxLogins) * 100)) : 0}%` }} />
              </div>}
              <p className="mo-tn-hint" style={{ margin: 0 }}>
                {t('drawer.activeUsers', { count: o.seats.activeUsers, total: o.seats.totalUsers })}
              </p>
              {o.seats.byRole.length > 0 && (
                <dl className="mo-tn-dl" style={{ marginBlockStart: 8 }}>
                  {o.seats.byRole.map((r) => (
                    <div key={r.role} style={{ display: 'contents' }}>
                      <dt>{r.role}</dt>
                      <dd>{formatCount(r.active)}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </section>

            <section className="mo-tn-sec" aria-labelledby={`${titleId}-modules`}>
              <h3 id={`${titleId}-modules`}>{t('drawer.modules')}</h3>
              <dl className="mo-tn-dl">
                <dt>{t('drawer.plan')}</dt>
                <dd>{o.planLabel}</dd>
                <dt>{t('drawer.sectors')}</dt>
                <dd>{o.modules.sectors.length ? o.modules.sectors.map(labels.sector).join(', ') : t('common.none')}</dd>
                <dt>{t('drawer.industries')}</dt>
                <dd>{o.modules.industries.length ? o.modules.industries.join(', ') : t('common.none')}</dd>
                <dt>{t('drawer.constructionPack')}</dt>
                <dd>{o.modules.constructionPack ? t('common.yes') : t('common.no')}</dd>
                <dt>{t('drawer.aiDocs')}</dt>
                <dd>{t('drawer.aiDocsValue', { used: formatCount(o.modules.usedAiDocs), limit: formatCount(o.modules.monthlyAiDocs + o.modules.extraAiDocs) })}</dd>
                <dt>{t('drawer.aiSwitches')}</dt>
                <dd>{t('drawer.aiSwitchesValue', { on: o.modules.aiSwitchesOn, total: o.modules.aiSwitchesTotal })}</dd>
              </dl>
            </section>

            <section className="mo-tn-sec" aria-labelledby={`${titleId}-billing`}>
              <h3 id={`${titleId}-billing`}>{t('drawer.billing')}</h3>
              <dl className="mo-tn-dl">
                <dt>{t('drawer.subscription')}</dt>
                <dd>
                  {!o.subscription
                    ? t('drawer.noSubscription')
                    : o.subscription.monthlyClosed && o.subscription.nextOptions && o.subscription.nextOptions.length === 2
                      ? // review C of #646: an old monthly choice: never its monthly amount, the next payment instead
                        t('drawer.subscriptionMonthlyClosed', {
                          plan: labels.plan(o.subscription.planTier),
                          quarter: formatDh(o.subscription.nextOptions[0]!.amountTtcCentimes),
                          year: formatDh(o.subscription.nextOptions[1]!.amountTtcCentimes),
                        })
                      : t('drawer.subscriptionValue', { plan: labels.plan(o.subscription.planTier), period: labels.period(o.subscription.period), amount: formatDh(o.subscription.amountTtcCentimes) })}
                </dd>
                {o.subscription && (
                  <>
                    <dt>{t('drawer.reference')}</dt>
                    <dd>{o.subscription.paymentRef}</dd>
                  </>
                )}
                {o.planState === 'trial' && o.trialEndsOn && (
                  <>
                    <dt>{t('drawer.trialEnds')}</dt>
                    <dd>{formatDay(o.trialEndsOn)}</dd>
                  </>
                )}
                <dt>{t('drawer.paidUntil')}</dt>
                <dd>{o.paidUntil ? formatDay(o.paidUntil) : t('common.none')}</dd>
                {o.graceUntil && (
                  <>
                    <dt>{t('drawer.graceUntil')}</dt>
                    <dd>{formatDay(o.graceUntil)}</dd>
                  </>
                )}
              </dl>

              {s.isAdmin ? (
                activate ? (
                  <div style={{ marginBlockStart: 12 }}>
                    <ActivationForm
                      overview={o}
                      onCancel={() => onActivate(false)}
                      onRecheck={q.reload}
                      onDone={() => {
                        setAnnounce(t('activate.submit'));
                        onActivate(false);
                        q.reload();
                        onChanged();
                      }}
                    />
                  </div>
                ) : (
                  <div style={{ marginBlockStart: 12 }}>
                    <button type="button" className="o-btn o-btn--primary" onClick={() => onActivate(true)} disabled={o.testCompany || o.status === 'suspended'}>
                      {t('activate.title')}
                    </button>
                    {o.testCompany && <p className="mo-tn-hint">{t('drawer.testCompany')}</p>}
                    {o.status === 'suspended' && <p className="mo-tn-hint">{t('activate.suspended')}</p>}
                  </div>
                )
              ) : (
                <p className="mo-tn-hint" style={{ marginBlockStart: 12 }}>
                  {t('activate.adminOnly')}
                </p>
              )}

              <h3 style={{ marginBlockStart: 20 }}>{t('drawer.timeline')}</h3>
              {o.payments.length === 0 && o.planEvents.length === 0 ? (
                <p className="mo-tn-hint" style={{ margin: 0 }}>
                  {t('drawer.timelineEmpty')}
                </p>
              ) : (
                <ol className="mo-tn-timeline">
                  {o.payments.map((p) => (
                    <li key={p.id}>
                      <strong>{t('drawer.payment', { date: formatDay(p.receivedOn) })}</strong>
                      <span>
                        {t('drawer.paymentLine', {
                          amount: formatDh(p.ttcCentimes),
                          start: formatDay(p.periodStart),
                          end: formatDay(p.periodEnd),
                          invoice: p.invoiceNumber,
                          reference: p.reference,
                        })}
                      </span>
                    </li>
                  ))}
                  {o.planEvents.map((e) => (
                    <li key={`${e.at}-${e.toState}`}>
                      <strong>{formatDateTime(e.at)}</strong>
                      <span>
                        {t('drawer.planEventLine', { from: ta(`plan.${e.fromState}`, e.fromState), to: ta(`plan.${e.toState}`, e.toState) })}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
