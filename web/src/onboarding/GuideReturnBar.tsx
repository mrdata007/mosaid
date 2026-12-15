// "Retour aux premiers pas": a slim bar at the top of a step's screen opened from the guide (guide-return.ts). In the
// page flow above the screen (never over its buttons nor the Mosaid IA bubble), a real link (keyboard, screen reader).
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { ArrowStartIcon } from '../views/icons';
import { clearGuideReturn, GUIDE_PATH, guideReturnState, readGuideReturn } from './guide-return';
import './guide-return.css';

export function GuideReturnBar() {
  const { t } = useTranslation('shell');
  const { pathname } = useLocation();
  const state = guideReturnState(pathname, readGuideReturn());
  useEffect(() => {
    if (state === 'clear') clearGuideReturn();
  }, [state]);
  if (state !== 'show') return null;
  return (
    <nav className="mo-guide-return" aria-label={t('guideReturn.label')} data-testid="guide-return">
      <Link className="mo-guide-return__link" to={GUIDE_PATH}>
        <ArrowStartIcon />
        <span>{t('guideReturn.link')}</span>
      </Link>
    </nav>
  );
}
