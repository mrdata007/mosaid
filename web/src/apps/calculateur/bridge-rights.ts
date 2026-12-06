import { useOptionalSession } from '../../auth/session';
import { usePlan } from '../../plan/context';
import { usePermissions } from '../../shell/context';

export function useBridgeRights() {
  const perms = usePermissions();
  const tier = usePlan()?.tier;
  const owner = useOptionalSession()?.isOwner === true && perms.has('costs.view') && perms.has('calc.price');
  return { perms, owner, pro: tier === 'pro' || tier === 'marches', marches: tier === 'marches' };
}

export function useCalcTenderPricing() {
  const r = useBridgeRights();
  return r.owner && r.marches && r.perms.has('tenders.manage');
}
