// "Use the phone app" hint, one component for every place: a feature that is hidden or fails on a computer (the
// scan buttons, the photos, the voice button) says so and links to the install guide; a field screen opened on a
// computer gets a small closable "Plus pratique sur le téléphone" note (closing is remembered per screen).
// Shown nothing when Mosaid already runs installed. The entrance and the soft pulse are CSS (install.css), off
// under prefers-reduced-motion.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { readPref, writePref, isBooleanPref } from '../lib/prefs';
import { useMediaQuery } from '../styles/useMediaQuery';
import { INSTALL_PATH } from './install';
import { isStandalone } from './platform';
import './install.css';

const CLOSE_MARK = '×';

export function PhoneIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect x="7" y="2.5" width="10" height="19" rx="2.4" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path d="M10.5 18.5h3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

/**
 * A screen that works as it is on a computer (the stock list): one small line, itself the link to the install guide,
 * instead of the banner and its button.
 */
export function PhoneAlsoHint() {
  const { t } = useTranslation('shell');
  if (isStandalone()) return null;
  return (
    <Link className="o-link mo-phone-also" to={INSTALL_PATH} data-phone-hint="also">
      <PhoneIcon className="mo-phone-also__icon" />
      <span>{t('phoneHint.also')}</span>
    </Link>
  );
}

/** A computer or tablet-like pointer: no coarse (touch) pointer. */
export function useIsComputer(): boolean {
  return !useMediaQuery('(pointer: coarse)');
}


export const isNoteDismissed = (id: string): boolean => readPref(`phoneHint.${id}.noticeSeen`, false, isBooleanPref);

interface Props {
  /** 'unavailable': the feature is not here on this device (never closable); 'note': a closable tip for the screen `id`. */
  variant?: 'unavailable' | 'note';
  /** the screen's name, to remember its closing (note) */
  id?: string;
  className?: string;
}

export function PhoneHint({ variant = 'unavailable', id = 'screen', className }: Props) {
  const { t } = useTranslation('shell');
  const [closed, setClosed] = useState(() => variant === 'note' && isNoteDismissed(id));
  if (isStandalone() || closed) return null;
  const note = variant === 'note';
  return (
    <div className={`mo-phone-hint${note ? ' mo-phone-hint--note' : ''}${className ? ` ${className}` : ''}`} role="note" data-phone-hint={variant}>
      <PhoneIcon className="mo-phone-hint__icon" />
      <span className="mo-phone-hint__text">{note ? t('phoneHint.note') : t('phoneHint.unavailable')}</span>
      {/* never solid: the hint sits inside screens and windows that have their own next step */}
      <Link className="o-btn o-btn--secondary" to={INSTALL_PATH}>
        {note ? t('phoneHint.how') : t('phoneHint.install')}
      </Link>
      {note && (
        <button
          type="button"
          className="mo-phone-hint__close"
          aria-label={t('phoneHint.dismiss')}
          onClick={() => {
            writePref(`phoneHint.${id}.noticeSeen`, true);
            setClosed(true);
          }}
        >
          {CLOSE_MARK}
        </button>
      )}
    </div>
  );
}

/** The "unavailable here" hint, only on a computer (a photo that a phone takes at once). */
export function PhoneOnlyHint({ className }: { className?: string }) {
  const computer = useIsComputer();
  return computer ? <PhoneHint className={className} /> : null;
}

/** A "note" hint only on a computer (a phone needs no "better on the phone"). */
export function PhoneNote({ id, className }: { id: string; className?: string }) {
  const computer = useIsComputer();
  return computer ? <PhoneHint variant="note" id={id} className={className} /> : null;
}
