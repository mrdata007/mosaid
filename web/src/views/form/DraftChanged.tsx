// 1608: the write was refused because the draft changed since this person opened it. What was typed stays on the screen; the
// latest version opens beside it, and only the person's own click gives the typed text up.
import '../../i18n/ns/views';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Shape } from '../../mosaid/Shape';

/** `to` = the record's own address. `typed` = there is unsaved text on the screen. `onReload` shows the latest version here. */
export function DraftChanged({ to, typed, busy = false, onReload }: { to: string; typed: boolean; busy?: boolean; onReload: () => void }) {
  const { t } = useTranslation('views');
  const box = useRef<HTMLDivElement>(null);
  // braces: in a recent Chrome scrollIntoView returns a Promise, and React would call it when the box goes away
  useEffect(() => {
    box.current?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  return (
    <div className="o-state o-state--error" role="alert" ref={box}>
      <Shape s="warn" className="o-state__shape" />
      <p className="o-state__title">{t('refusals.draft_changed')}</p>
      {typed && <p className="o-state__help">{t('draftChanged.kept')}</p>}
      {typed && <Link className="o-btn o-btn--secondary" to={to} target="_blank" rel="noopener">{t('draftChanged.see')}</Link>}
      <button type="button" className={typed ? 'o-btn o-btn--link' : 'o-btn o-btn--secondary'} disabled={busy} onClick={onReload}>
        {t(typed ? 'draftChanged.reload' : 'draftChanged.see')}
      </button>
    </div>
  );
}
