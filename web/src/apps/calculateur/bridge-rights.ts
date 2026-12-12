import { usePlan } from '../../plan/context';
import { usePermissions } from '../../shell/context';

export function useBridgeRights() {
  const perms = usePermissions();
  // plan.status reports the signed-in member. The device owner hint is only for PIN recovery.
  const plan = usePlan();
  const tier = plan?.tier;
  const owner = plan?.isOwner === true && perms.has('costs.view') && perms.has('calc.price');
  return { perms, owner, pro: tier === 'pro' || tier === 'marches', marches: tier === 'marches' };
}

export function useCalcTenderPricing() {
  const r = useBridgeRights();
  return r.owner && r.marches && r.perms.has('tenders.manage');
}
