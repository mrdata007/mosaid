// "Code PIN personnel": whether the signed-in staff member has a PIN, whether it was typed in this session (and
// until when), and the button to create or change it (asks the current password). For the Équipe page or the menu.
import { useCallback, useEffect, useState } from 'react';
import { useToast } from '../../views/states/states';
import { PinCancelled, clock, usePinGate } from './PinGate';
import { getPinStatus, type PinStatus } from './staffClient';
import { useT } from './t';
import './security.css';

export function PinSettings() {
  const t = useT();
  const toast = useToast();
  const { openSetup } = usePinGate();
  const [status, setStatus] = useState<PinStatus | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    getPinStatus().then(
      (s) => {
        setStatus(s);
        setFailed(false);
      },
      () => setFailed(true),
    );
  }, []);
  useEffect(load, [load]);

  async function edit() {
    try {
      await openSetup(status?.hasPin === true);
      toast.success(t('setup.saved'));
      load();
    } catch (e) {
      if (!(e instanceof PinCancelled)) toast.warning(t('pin.generic'));
    }
  }

  return (
    <section className="mo-pin-card" aria-labelledby="mo-pin-card-title" data-testid="pin-settings">
      <div>
        <h2 id="mo-pin-card-title" className="mo-pin-card__title">
          {t('settings.title')}
        </h2>
        {failed ? (
          <p className="mo-pin-card__line">{t('pin.generic')}</p>
        ) : !status ? (
          <p className="mo-pin-card__line" aria-busy="true">
            <span className="o-skeleton" />
          </p>
        ) : (
          <>
            <p className="mo-pin-card__line">
              <span className="o-badge" data-tone={status.hasPin ? 'success' : 'warning'}>
                {status.hasPin ? t('settings.defined') : t('settings.none')}
              </span>
            </p>
            <p className="mo-pin-card__line">
              {!status.hasPin
                ? t('settings.noneHelp')
                : status.lockedUntil
                  ? t('settings.locked', { time: clock(status.lockedUntil) })
                  : status.verifiedUntil
                    ? t('settings.sitting', { time: clock(status.verifiedUntil) })
                    : t('settings.noSitting')}
            </p>
          </>
        )}
      </div>
      <button type="button" className="o-btn o-btn--secondary" disabled={!status} onClick={() => void edit()}>
        {status?.hasPin ? t('settings.change') : t('settings.set')}
      </button>
    </section>
  );
}
