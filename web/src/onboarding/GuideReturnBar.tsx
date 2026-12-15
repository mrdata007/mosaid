// "Retour aux premiers pas": a slim bar at the top of a step's screen opened from the guide (guide-return.ts). In the
// page flow above the screen (never over its buttons nor the Mosaid IA bubble), a real link (keyboard, screen reader).
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { inAppBack } from '../shell/in-app-history';
import { ArrowStartIcon } from '../views/icons';
import { clearGuideReturn, GUIDE_PATH, guideReturnState, readGuideReturn } from './guide-return';
import './guide-return.css';

export function GuideReturnBar() {
  const { t } = useTranslation('shell');
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const state = guideReturnState(pathname, readGuideReturn());
  const onGuide = pathname === GUIDE_PATH;
  useEffect(() => {
    // elsewhere on his own: drop the marker; on the guide itself GuidePage drops it when it opens
    if (state === 'clear' && !onGuide) clearGuideReturn();
  }, [state, onGuide]);
  if (state !== 'show') return null;
  return (
    <nav className="mo-guide-return" aria-label={t('guideReturn.label')} data-testid="guide-return">
      <Link
        className="mo-guide-return__link"
        to={GUIDE_PATH}
        onClick={(event) => {
          // the guide right behind: step back to it (history keeps its scroll), else open it
          if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          if (inAppBack()?.path !== GUIDE_PATH) return;
          event.preventDefault();
          void navigate(-1);
        }}
      >
        <ArrowStartIcon />
        <span>{t('guideReturn.link')}</span>
      </Link>
    </nav>
  );
}
