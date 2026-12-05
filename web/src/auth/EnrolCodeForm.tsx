// #372: the typed 12-digit enrolment code (PWA pairing, 0791), for a browser that is not enrolled yet. Shown only when the
// server says the installable app is on. Digits may be typed Arabic-Indic or Persian (and with spaces or hyphens): the
// client reads them as Western ones (normaliseShortCode) and the contract does the same. Nothing is stored.
import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../api/errors';
import { AuthError } from './AuthCard';
import { authErrorKey } from './messages';
import { useSession } from './session';
import { normaliseShortCode } from './web-api';

export function EnrolCodeForm() {
  const { t } = useTranslation('auth');
  const s = useSession();
  const id = useId();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ready = /^[0-9]{12}$/.test(normaliseShortCode(code));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await s.auth.enrolShort(code);
      // no PIN to choose: a personal browser asks its PIN, a shared device shows its faces (0155)
      if (r.needsPin) s.go('choose_pin');
      else await s.refresh();
    } catch (err) {
      if (err instanceof ApiFailure && (err.code === 'invalid_code' || err.code === 'invalid_input')) setError(t('enrol.codeInvalid'));
      else if (err instanceof ApiFailure && err.code === 'short_code_paused') setError(t('enrol.codePaused'));
      else setError(t(authErrorKey(err)));
    } finally {
      setCode('');
      setBusy(false);
    }
  }

  return (
    <form className="mo-auth__form" onSubmit={submit} noValidate aria-busy={busy}>
      <div className="mo-auth__field">
        <label htmlFor={id}>{t('enrol.codeLabel')}</label>
        <input
          id={id}
          className="mo-auth__input"
          type="text"
          dir="ltr"
          inputMode="numeric"
          autoComplete="one-time-code"
          autoCorrect="off"
          spellCheck={false}
          maxLength={32}
          value={code}
          disabled={busy}
          onChange={(e) => setCode(e.target.value)}
          aria-invalid={error !== null}
          aria-describedby={`${id}-help`}
        />
        <p id={`${id}-help`} className="mo-auth__hint">
          {t('enrol.codeHelp')}
        </p>
      </div>
      {error && <AuthError text={error} />}
      <button className="mo-auth__submit" type="submit" disabled={!ready || busy}>
        {t('enrol.codeSubmit')}
      </button>
    </form>
  );
}
