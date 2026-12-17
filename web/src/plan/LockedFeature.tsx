import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LockIcon } from '../views/icons-shell';
import './locked-feature.css';

/** A plan comparison hint. It never changes the user's permissions. */
export function LockedFeature({ label }: { label: string }) {
  const { t } = useTranslation('plan');
  const hint = useId();
  const [tip, setTip] = useState<'visible' | 'pinned' | null>(null);
  return (
    <span
      className="mo-locked-feature"
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') setTip((prev) => prev ?? 'visible');
      }}
      onPointerLeave={(e) => {
        if (!e.currentTarget.contains(document.activeElement)) setTip(null);
      }}
    >
      <button
        type="button"
        aria-label={t('credits.locked', { feature: label })}
        aria-describedby={hint}
        onFocus={() => setTip('visible')}
        onBlur={() => setTip(null)}
        onClick={() => setTip((prev) => prev === 'pinned' ? null : 'pinned')}
        onKeyDown={(e) => {
          if (tip && e.key === 'Escape') {
            e.stopPropagation();
            e.preventDefault();
            setTip(null);
          }
        }}
      >
        <LockIcon />
        {label}
      </button>
      <span id={hint} role="tooltip" hidden={!tip}>{t('credits.upgradeTip')}</span>
    </span>
  );
}
