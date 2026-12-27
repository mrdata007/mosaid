// The link to the password reset, apart from its page: the page is its own chunk (bundle budget).
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from './session';

/**
 * "Mot de passe oublié ?" under the password login. Hidden unless the server says it can send e-mail codes
 * (default hidden; an error, an odd answer or a slow network keep it hidden).
 */
export function ForgotPasswordLink() {
  const { t } = useTranslation('auth');
  const s = useSession();
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let live = true;
    void s.auth.mailAvailable().then((ok) => {
      if (live) setAvailable(ok === true);
    });
    return () => {
      live = false;
    };
  }, [s.auth]);
  if (!available) return null;
  // only under the password sign-in (split screen): a quiet text link under the one main button
  return (
    <button className="mo-auth__textlink mo-auth__forgot" type="button" onClick={() => s.go('reset')}>
      {t('reset.link')}
    </button>
  );
}
