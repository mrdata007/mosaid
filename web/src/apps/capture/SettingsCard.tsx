// Owner toggle card for Mosaid Capture inside Settings (calls company.set_capture).
// Loaded lazily from parametres/general.tsx so Capture copy stays out of the first-load bundle.
import '../../i18n/ns/capture';
import './capture.css';
import { useQueryClient } from '@tanstack/react-query';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { opKey, useOp, useOpMutation } from '../../api/query';
import { useToast } from '../../views/states/states';
import { captureStatus, companySetCapture } from './ops';

export function CaptureSettingsCard() {
  const { t } = useTranslation('capture');
  const toast = useToast();
  const qc = useQueryClient();
  const checkId = useId();
  const status = useOp(captureStatus, {}, { retry: false });
  const toggle = useOpMutation(companySetCapture);

  // If the backend does not expose capture.status yet (or errors out), fail quietly without breaking Settings.
  if (status.isPending || status.isError || !status.data) return null;

  const { on, isOwner } = status.data;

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
    </section>
  );
}
