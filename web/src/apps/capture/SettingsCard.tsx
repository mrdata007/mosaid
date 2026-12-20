// Owner toggle card for Mosaid Capture inside Settings (calls company.set_capture),
// plus read-only accuracy counter summary for inbox.view callers when Capture is ON.
// Loaded lazily from parametres/general.tsx so Capture copy stays out of the first-load bundle.
import '../../i18n/ns/capture';
import './capture.css';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { opKey, useOp, useOpMutation } from '../../api/query';
import { usePermissions } from '../../shell/context';
import { useToast } from '../../views/states/states';
import { captureAccuracy, captureStatus, companySetCapture, type CaptureAccuracyBucket } from './ops';
import { WhatsAppLinkCard } from './WhatsAppLinkCard';

function AccuracyBucketCard({ title, bucket, testId }: { title: string; bucket: CaptureAccuracyBucket; testId: string }) {
  const { t } = useTranslation('capture');
  const pctText =
    bucket.unchangedPct === null
      ? t('settings.accuracy.emptyPct')
      : t('settings.accuracy.pct', { pct: bucket.unchangedPct });
  return (
    <div className="mo-cap-acc__group" data-testid={testId}>
      <div className="mo-cap-acc__ghead">
        <h4 className="mo-cap-acc__gtitle">{title}</h4>
        <div className="mo-cap-acc__pctbox">
          <span className="mo-cap-acc__pct" data-testid={`${testId}-pct`}>
            {pctText}
          </span>
          <span className="mo-cap-acc__pctlabel">{t('settings.accuracy.unchangedLabel')}</span>
        </div>
      </div>
      <dl className="mo-cap-acc__grid">
        <div className="mo-cap-acc__stat mo-cap-acc__stat--ok">
          <dt>{t('settings.accuracy.approvedUnchanged')}</dt>
          <dd data-testid={`${testId}-unchanged`}>{bucket.approvedUnchanged}</dd>
        </div>
        <div className="mo-cap-acc__stat mo-cap-acc__stat--warn">
          <dt>{t('settings.accuracy.approvedEdited')}</dt>
          <dd data-testid={`${testId}-edited`}>{bucket.approvedEdited}</dd>
        </div>
        <div className="mo-cap-acc__stat mo-cap-acc__stat--danger">
          <dt>{t('settings.accuracy.rejected')}</dt>
          <dd data-testid={`${testId}-rejected`}>{bucket.rejected}</dd>
        </div>
        <div className="mo-cap-acc__stat">
          <dt>{t('settings.accuracy.pendingDraft')}</dt>
          <dd data-testid={`${testId}-pending`}>{bucket.pendingDraft}</dd>
        </div>
      </dl>
      <p className="mo-cap-acc__foot">{t('settings.accuracy.decidedCount', { count: bucket.totalDecided })}</p>
    </div>
  );
}

function CaptureAccuracyPanel() {
  const { t } = useTranslation('capture');
  const [windowDays, setWindowDays] = useState<30 | null>(30);
  const query = useOp(captureAccuracy, windowDays === null ? {} : { days: windowDays }, { retry: false });

  if (query.isError) return null;

  return (
    <div className="mo-cap-acc" data-testid="capture-accuracy-card">
      <div className="mo-cap-acc__head">
        <div>
          <h3 className="mo-cap-acc__title">{t('settings.accuracy.title')}</h3>
          <p className="mo-cap-acc__sub">{t('settings.accuracy.subtitle')}</p>
        </div>
        <div className="mo-cap-acc__toggle" role="group" aria-label={t('settings.accuracy.windowLabel')}>
          <button
            type="button"
            className="mo-cap-acc__win"
            aria-pressed={windowDays === 30}
            onClick={() => setWindowDays(30)}
          >
            {t('settings.accuracy.window30')}
          </button>
          <button
            type="button"
            className="mo-cap-acc__win"
            aria-pressed={windowDays === null}
            onClick={() => setWindowDays(null)}
          >
            {t('settings.accuracy.windowAll')}
          </button>
        </div>
      </div>
      {query.isPending || !query.data ? (
        <p className="mo-cap-acc__loading">{t('settings.accuracy.loading')}</p>
      ) : (
        <div className="mo-cap-acc__groups">
          <AccuracyBucketCard
            title={t('settings.accuracy.invoicesTitle')}
            bucket={query.data.supplierInvoices}
            testId="capture-acc-invoices"
          />
          <AccuracyBucketCard
            title={t('settings.accuracy.totalTitle')}
            bucket={query.data.total}
            testId="capture-acc-total"
          />
        </div>
      )}
    </div>
  );
}

export function CaptureSettingsCard() {
  const { t } = useTranslation('capture');
  const toast = useToast();
  const qc = useQueryClient();
  const permissions = usePermissions();
  const checkId = useId();
  const status = useOp(captureStatus, {}, { retry: false });
  const toggle = useOpMutation(companySetCapture);

  // If the backend does not expose capture.status yet (or errors out), fail quietly without breaking Settings.
  if (status.isPending || status.isError || !status.data) return null;

  const { on, isOwner } = status.data;
  const canViewAccuracy = on && permissions.has('inbox.view');

  function onToggle() {
    if (!isOwner || toggle.isPending) return;
    const next = !on;
    toggle.mutate(
      { on: next },
      {
        onSuccess: () => {
          void qc.invalidateQueries({ queryKey: opKey(captureStatus, {}) });
          toast.success(t(next ? 'settings.savedOn' : 'settings.savedOff'));
        },
      },
    );
  }

  return (
    <section className="o-settings__section" data-section="capture" aria-labelledby="settings-capture">
      <h2 className="o-settings__h2" id="settings-capture">
        {t('settings.sectionTitle')}
      </h2>
      <div className="o-settings__boxes">
        <div className="o-settings__box">
          <div className="o-settings__left">
            <input
              id={checkId}
              type="checkbox"
              className="o-check o-settings__check"
              checked={on}
              disabled={!isOwner}
              aria-disabled={toggle.isPending || undefined}
              onChange={onToggle}
            />
          </div>
          <div className="o-settings__right">
            <div className="o-settings__head">
              <label className="o-settings__title" htmlFor={checkId}>
                {t('settings.title')}
              </label>
              <span className={on ? 'mo-cap-pill mo-cap-pill--ok' : 'mo-cap-pill mo-cap-pill--neutral'}>
                {t(on ? 'settings.enabled' : 'settings.disabled')}
              </span>
            </div>
            <div className="o-settings__desc">{t('settings.description')}</div>
            {!isOwner && <div className="o-settings__desc o-settings__note">{t('settings.ownerOnly')}</div>}
            {on && (
              <div className="mo-cap-settings-row">
                <Link className="o-settings__link mo-admin__go" to="/a/capture/capturer">
                  {t('settings.openCapture')}
                </Link>
              </div>
            )}
            {toggle.isError && (
              <div className="o-field__error" role="alert">
                {t('settings.error')}
              </div>
            )}
          </div>
        </div>
      </div>
      {canViewAccuracy && <CaptureAccuracyPanel />}
      {on && <WhatsAppLinkCard />}
    </section>
  );
}
