// The way into « Tout activer en une fois »: on Accueil for a company whose guide is finished or put away, and at the
// top of Premiers pas.
import '../../i18n/ns/onboarding';
import { companyTeamChat, financeAgentStatus, installAppStatus, meCompany } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { usePlan } from '../../plan/context';
import { StarIcon } from '../../views/icons';
import { finishSetup, SETUP_PATH, setupFinished } from './finished';
import '../onboarding.css';
import './setup.css';

export function SetupLink() {
  const { t } = useTranslation('onboarding');
  return (
    <Link className="mo-onboarding__card mo-setup__card" to={SETUP_PATH}>
      <span className="mo-onboarding__icon"><StarIcon /></span>
      <span className="mo-onboarding__card-text">
        <strong>{t('setup.name')}</strong>
        <span>{t('setup.cardText')}</span>
      </span>
    </Link>
  );
}

/** Owner, full access, not been through it on this browser, and something is really still off. */
export function AccueilSetupCard() {
  const { t } = useTranslation('onboarding');
  const plan = usePlan();
  const may = plan?.isOwner === true && plan.access === 'full';
  const company = useOp(meCompany, {}, { enabled: may });
  const id = company.data?.id;
  const [away, setAway] = useState(false);
  const ask = may && id !== undefined && !away && !setupFinished(id);
  const read = { enabled: ask, retry: false } as const;
  const messages = useOp(companyTeamChat, {}, read);
  const offline = useOp(installAppStatus, {}, read);
  const finance = useOp(financeAgentStatus, {}, read);
  const off = messages.data?.on === false || (offline.data?.available && !offline.data.on) || (finance.data?.available && !finance.data.enabled);
  // wait for the three answers: a card that appears, then goes, moves the page under the finger
  if (!ask || !off || messages.isPending || offline.isPending || finance.isPending) return null;
  return (
    <div className="mo-setup__invite">
      <SetupLink />
      <button type="button" className="o-btn o-btn--outline mo-onboarding__button" onClick={() => { finishSetup(id); setAway(true); }}>{t('hide')}</button>
    </div>
  );
}
