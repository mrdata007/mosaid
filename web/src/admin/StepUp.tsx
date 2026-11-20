// The code before a write (plan D1, step-up), drawn like the app's PIN step-up (auth/StepUpDialog). Opened by
// api.write() on step_up_required: normal = a code valid 5 minutes for writes; single = a code typed for this
// one high action (lock, export, staff disable...). Resolves the waiting write with true (retry once) or false.
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AuthError } from '../auth/AuthCard';
import { PIN_LENGTH, PinField } from '../auth/PinField';
import { AdminFailure, adminErrorKey } from './api';
import { useAdminSession } from './session';

export function StepUp() {
  const s = useAdminSession();
  if (!s.stepUp) return null;
  return <StepUpDialog single={s.stepUp.single} />;
}

function StepUpDialog({ single }: { single: boolean }) {
  const { t } = useTranslation('admin');
  const s = useAdminSession();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const before = useRef<Element | null>(null);

  useEffect(() => {
    before.current = document.activeElement;
    input.current?.focus();
    return () => {
      if (before.current instanceof HTMLElement) before.current.focus();
    };
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (code.length !== PIN_LENGTH || busy) return;
    setBusy(true);
    setError(null);
    try {
      await s.api.post('/step-up', single ? { code, single: true } : { code });
      s.finishStepUp(true);
    } catch (err) {
      if (err instanceof AdminFailure && err.code === 'no_session') return;
      setError(t(err instanceof AdminFailure && err.code === 'bad_credentials' ? 'error.bad_code' : adminErrorKey(err)));
      input.current?.focus();
    } finally {
      setCode('');
      setBusy(false);
    }
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') s.finishStepUp(false);
  }

  return (
    <div className="mo-dialog__backdrop">
      <div className="mo-dialog" role="dialog" aria-modal="true" aria-labelledby="mo-adm-stepup-title" onKeyDown={onKeyDown}>
        <h2 id="mo-adm-stepup-title" className="mo-dialog__title">
          {t(single ? 'stepUp.singleTitle' : 'stepUp.title')}
        </h2>
        <p className="mo-auth__help">{t(single ? 'stepUp.singleHelp' : 'stepUp.help')}</p>
        <form onSubmit={submit} noValidate>
          <PinField label={t('stepUp.code')} value={code} onChange={setCode} invalid={error !== null} inputRef={input} />
          <AuthError text={error} />
          <div className="mo-dialog__actions">
            <button className="mo-auth__submit" type="submit" disabled={code.length !== PIN_LENGTH || busy}>
              {t('stepUp.confirm')}
            </button>
            <button className="mo-auth__secondary" type="button" onClick={() => s.finishStepUp(false)}>
              {t('stepUp.cancel')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
