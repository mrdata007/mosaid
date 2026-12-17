import type { AiCreditStatus } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { CreditPacks, CreditUpgrades } from './CreditChoices';
import CreditDialog from './CreditDialog';
import { PlanContact } from './PlanControls';

interface Props {
  status: AiCreditStatus | undefined;
  canManage: boolean;
  pending: boolean;
  onClose: () => void;
}

/** The assistant only loads the pack and upgrade choices after a confirmed credit refusal. */
export default function CreditLimit({ status, canManage, pending, onClose }: Props) {
  const { t } = useTranslation('plan');
  return (
    <CreditDialog onClose={onClose}>
      {canManage ? (
        status ? (
          <>
            <CreditPacks available={status.topupPacks} />
            <CreditUpgrades tiers={status.upgradeOptions} />
          </>
        ) : pending ? (
          <p role="status">{t('credits.loading')}</p>
        ) : (
          <>
            <p role="status">{t('credits.unavailable')}</p>
            <PlanContact name={t('pricing.packs')} />
          </>
        )
      ) : <p>{t('blocked.other')}</p>}
    </CreditDialog>
  );
}
