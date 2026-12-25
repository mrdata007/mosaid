// An existing screen this person may not open: its name, the true reason (a switch of the company, its plan, or a
// right the account does not hold) and the way out. The owner is sent to the switch, never to someone else.
// Lazy: nobody needs it in the first load.
import { CONSTRUCTION_PACK_CODES, meCompany } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../api/query';
import '../i18n/ns/views';
import '../views/controlpanel.css';
import { PageTitle } from '../apps/page-title';
import type { ActionDef, AppDef } from '../apps/registry';
import { sectionHref } from '../apps/parametres/sections';
import { Empty, Loading } from '../views/states/states';
import { useLabel } from './context';

export type NoAccessReason = 'pack' | 'payroll' | 'plan' | 'right';

export function noAccessReason(
  app: Pick<AppDef, 'needs' | 'capability'>,
  action: Pick<ActionDef, 'needs' | 'capability' | 'plan' | 'forecast'>,
  company: { constructionPack?: boolean; payrollEnabled?: boolean; isOwner?: boolean } | undefined,
): NoAccessReason {
  const needs = [...app.needs, ...action.needs];
  if (company?.constructionPack === false && needs.some((c) => CONSTRUCTION_PACK_CODES.includes(c))) return 'pack';
  if (company?.payrollEnabled === false && needs.some((c) => c.startsWith('payroll.'))) return 'payroll';
  const planned = Boolean(app.capability ?? action.capability ?? action.plan ?? action.forecast);
  // the owner holds every right: what is closed to him is closed by the plan or by a feature not switched on
  return company?.isOwner && planned ? 'plan' : 'right';
}

export default function NoAccess({ app, action }: { app: AppDef; action: ActionDef }) {
  const { t } = useTranslation('views');
  const label = useLabel();
  const company = useOp(meCompany, {});
  const reason = noAccessReason(app, action, company.data);
  const owner = company.data?.isOwner === true;
  const where = !owner ? null : reason === 'pack' || reason === 'payroll' ? sectionHref('metiers') : reason === 'plan' ? sectionHref('formule') : null;
  return (
    <div className="o-content" data-no-access="">
      <PageTitle>{label(action.titleKey)}</PageTitle>
      {company.isPending ? <Loading rows={1} /> : <Empty title={t(`noAccess.${reason}.title`)} help={t(`noAccess.${reason}.${owner ? 'owner' : 'other'}`)} />}
      <p className="o-state">
        {where && <><Link to={where}>{t(`noAccess.${reason as 'pack' | 'payroll' | 'plan'}.link`)}</Link></>}
        <Link to="/">{t('noAccess.home')}</Link>
      </p>
    </div>
  );
}
