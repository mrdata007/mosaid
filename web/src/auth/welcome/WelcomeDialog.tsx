import { useId, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Mascot } from '../../mosaid/Mascot';
import type { WelcomeProps } from './welcome';
import { welcomeMessages } from './messages';
import './welcome.css';

const motionQuery = '(prefers-reduced-motion: reduce)';
const prefersStill = () => window.matchMedia?.(motionQuery).matches ?? false;

function subscribeToMotion(notify: () => void) {
  const media = window.matchMedia?.(motionQuery);
  media?.addEventListener('change', notify);
  return () => media?.removeEventListener('change', notify);
}

export function WelcomeDialog({ displayName, role, onDismiss }: WelcomeProps) {
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage === 'ar' ? 'ar' : 'fr';
  const copy = welcomeMessages[language];
  const firstName = displayName?.split(/\s+/u).find((part) => /\p{L}/u.test(part));
  const title = useId();
  const description = useId();
  const reduced = useSyncExternalStore(subscribeToMotion, prefersStill);
  const dialog = useRef<HTMLDialogElement>(null);
  const action = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    const previous = document.activeElement;
    modal.showModal();
    action.current?.focus();
    return () => {
      modal.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  useLayoutEffect(() => {
    if (reduced) return;
    const timer = window.setTimeout(onDismiss, 5000);
    return () => window.clearTimeout(timer);
  }, [onDismiss, reduced]);

  return (
    <dialog
      ref={dialog}
      className="mo-welcome"
      aria-labelledby={title}
      aria-describedby={description}
      lang={language}
      dir={language === 'ar' ? 'rtl' : document.documentElement.dir || 'ltr'}
      onCancel={(e) => { e.preventDefault(); onDismiss(); }}
      onKeyDown={(e) => {
        if (e.key === 'Tab' || e.key === 'Escape') e.preventDefault();
        if (e.key === 'Escape') { e.stopPropagation(); onDismiss(); }
      }}
    >
      <div className="mo-welcome__intro">
        <Mascot tone="onBrand" size={120} />
        <h1 id={title}>{copy.greeting}{firstName && <>{copy.separator}<bdi>{firstName}</bdi></>}</h1>
        <p id={description}>{copy[role]}</p>
      </div>
      <button ref={action} type="button" onClick={onDismiss} className="mo-welcome__action">
        {reduced ? copy.continue : copy.skip}
      </button>
    </dialog>
  );
}
