// PIN again before an operation that asks for it (posting, payments, people changes): opened by the API
// client on 401 pin_required; resolves the waiting call with true (retry once) or false (cancelled).
import { useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../api/errors';
import { AuthError } from './AuthCard';
import { authErrorKey } from './messages';
import { LockIcon } from '../views/icons-shell';
import { PIN_LENGTH, PinField } from './PinField';
import { useSession } from './session';

export function StepUpDialog() {
  const { t } = useTranslation('auth');
  const s = useSession();
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const before = useRef<Element | null>(null);

  useLayoutEffect(() => {
    before.current = document.activeElement;
    input.current?.focus();
    return () => {
      if (before.current instanceof HTMLElement) before.current.focus();
    };
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pin.length !== PIN_LENGTH || busy) return;
    setBusy(true);
    setError(null);
    try {
      await s.auth.stepUp(pin);
      s.finishStepUp(true);
    } catch (err) {
      if (err instanceof ApiFailure && err.code === 'no_session') {
        s.finishStepUp(false);
        s.onSignedOut();
        return;
      }
      setError(t(authErrorKey(err)));
      input.current?.focus();
    } finally {
      setPin('');
      setBusy(false);
    }
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      s.finishStepUp(false);
    }
    if (e.key !== 'Tab') return;
    const buttons = e.currentTarget.querySelectorAll<HTMLElement>('input, button:not(:disabled)');
    const first = buttons[0];
    const last = buttons[buttons.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last?.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first?.focus();
    }
  }

  return (
    <div className="mo-dialog__backdrop">
      <div className="mo-dialog" role="dialog" aria-modal="true" aria-labelledby="mo-stepup-title" onKeyDown={onKeyDown}>
        <h2 id="mo-stepup-title" className="mo-dialog__title">
          <LockIcon /> {t('stepUp.title')}
        </h2>
        <p className="mo-auth__help">{t('stepUp.help')}</p>
        <form onSubmit={submit} noValidate>
          <PinField label={t('pin.label')} value={pin} onChange={setPin} invalid={error !== null} inputRef={input} />
          <AuthError text={error} />
          <div className="mo-dialog__actions">
            <button className="mo-auth__submit" type="submit" disabled={pin.length !== PIN_LENGTH || busy}>
              {t('pin.confirm')}
            </button>
            <button className="mo-auth__secondary" type="button" onClick={() => s.finishStepUp(false)}>
              {t('pin.cancel')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
